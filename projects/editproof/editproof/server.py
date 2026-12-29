"""Loopback-only console. No route ever takes a client-selected local path."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import io
import logging
from pathlib import Path
import secrets
import tempfile
import threading

from flask import Flask, request, send_file, abort, jsonify, render_template
from werkzeug.exceptions import HTTPException
from waitress import create_server

from .engine import control_run, plan_from_srt, preflight, verify_pair
from .evidence import Plan
from .store import BASE, Store

log = logging.getLogger(__name__)


class Queue:
    def __init__(self):
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="verification")
        self.lock = threading.RLock()
        self.jobs = {}

    def submit(self, fn):
        with self.lock:
            if any(i["state"] == "running" for i in self.jobs.values()):
                raise ValueError("另一个验收任务正在运行，完成后可继续")
            while len(self.jobs) > 40:
                self.jobs.pop(next(iter(self.jobs)))
            key = secrets.token_hex(10)
            self.jobs[key] = dict(state="running", percent=1, message="准备素材")

            def progress(label, n):
                with self.lock:
                    self.jobs[key].update(message=label, percent=n)

            def run():
                try:
                    result = fn(progress)
                    update = dict(state="done", percent=100, message="已生成报告", report=result["id"])
                except Exception as exc:
                    log.warning("Job did not complete: %s", type(exc).__name__)
                    note = (
                        str(exc)
                        if isinstance(exc, ValueError)
                        else "处理没有完成。请检查素材格式、文件是否可读及本地空间。"
                    )
                    update = dict(state="error", percent=0, message=note[:300])
                with self.lock:
                    self.jobs[key].update(update)

            self.pool.submit(run)
            return key

    def close(self):
        self.pool.shutdown(wait=True)


@dataclass
class Console:
    store: Store
    draft_root: Path | None = None
    host: str = ""
    stop: object = None

    def __post_init__(self):
        self.token = secrets.token_urlsafe(32)
        self.queue = Queue()
        self.drafts = {}
        from .wizard import Trials

        self.trials = Trials(self.store)

    def discover(self):
        if not self.draft_root:
            return []
        root = self.draft_root.resolve(strict=True)
        found = {}
        for child in root.iterdir():
            if (
                child.is_symlink()
                or not child.is_dir()
                or child.name.startswith(".")
                or child.resolve().parent != root
            ):
                continue
            if any(
                (child / name).is_file()
                for name in (
                    "draft_content.json",
                    "draft_info.json",
                    "draft_meta_info.json",
                    "Timelines/project.json",
                )
            ):
                key = secrets.token_hex(10)
                found[key] = child
        if len(self.drafts) > max(500, len(found) * 5):
            self.drafts.clear()
        self.drafts.update(found)
        return [
            {"id": k, "name": p.name}
            for k, p in sorted(found.items(), key=lambda item: item[1].stat().st_mtime, reverse=True)
        ]

    def draft(self, key):
        p = self.drafts.get(key)
        if (
            not p
            or not self.draft_root
            or p.is_symlink()
            or p.resolve() != p
            or p.parent != self.draft_root.resolve()
        ):
            raise ValueError("该草稿不可用，请重新选择")
        return p


def _prepare_upload(console):
    form = request.form
    roi = tuple(float(form.get(k, v)) / 100 for k, v in zip(("x", "y", "u", "v"), (0, 55, 100, 100)))
    subs = [request.files.get(k) for k in ("srt_a", "srt_b")]
    if any(subs):
        if not all(subs):
            raise ValueError("请同时选择两份 SRT")
        raw = [s.read(2_000_001) for s in subs]
        if any(len(s) > 2_000_000 for s in raw):
            raise ValueError("SRT 文件不能超过 2 MB")
        data = [s.decode("utf-8-sig") for s in raw]
        plan = plan_from_srt(*data, roi)
    else:
        plan = Plan(
            float(form.get("start", "")),
            float(form.get("end", "")),
            roi,
            form.get("old", "").strip(),
            form.get("new", "").strip(),
        )
    title = (form.get("title") or "单条字幕替换")[:90]
    tmp = tempfile.TemporaryDirectory(prefix="editproof-local-")
    try:
        paths = []
        for key in ("before", "after"):
            item = request.files.get(key)
            if not item or Path(item.filename or "").suffix.lower() not in {".mp4", ".mov", ".m4v"}:
                raise ValueError("请依次提供原片和修改版视频")
            path = Path(tmp.name) / (key + ".mp4")
            item.save(path)
            paths.append(path)

        def run(progress):
            try:
                return verify_pair(console.store, *paths, plan, title=title, progress=progress)
            finally:
                tmp.cleanup()

        return console.queue.submit(run)
    except Exception:
        tmp.cleanup()
        raise


def create_app(console: Console):
    web = BASE / "web"
    app = Flask(__name__, static_folder=None, template_folder=str(web))
    app.config.update(MAX_CONTENT_LENGTH=1024**3, MAX_FORM_PARTS=25, MAX_FORM_MEMORY_SIZE=512 * 1024)

    @app.before_request
    def guard():
        if request.host != console.host:
            abort(403)
        if request.headers.get("Origin", "http://" + console.host) != "http://" + console.host:
            abort(403)
        site = request.headers.get("Sec-Fetch-Site")
        if (
            site
            and site not in ("same-origin", "none")
            and not (
                request.path == "/"
                and request.method == "GET"
                and request.headers.get("Sec-Fetch-Dest") == "document"
            )
        ):
            abort(403)
        if request.path.startswith("/api/") and not secrets.compare_digest(
            request.headers.get("X-EditProof", "").encode(), console.token.encode()
        ):
            abort(403)

    @app.after_request
    def headers(resp):
        resp.headers.update(
            {
                "Cache-Control": "no-store",
                "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff",
                "Cross-Origin-Resource-Policy": "same-origin",
                "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data:; media-src blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
            }
        )
        return resp

    @app.errorhandler(Exception)
    def caught(err):
        if isinstance(err, HTTPException):
            code = err.code
        elif isinstance(err, FileNotFoundError):
            code = 404
        else:
            code = 400
        text = {
            403: "请求被拒绝，请刷新当前页面",
            404: "未找到该资源",
            413: "两份输入总计需小于 1 GiB，较大文件请用命令行",
        }.get(code, "无法完成请求，请检查输入内容")
        if isinstance(err, ValueError) and not isinstance(err, UnicodeError):
            text = str(err)[:300]
        return jsonify(error=text), code

    @app.get("/")
    def home():
        return render_template("home.html", token=console.token)

    @app.get("/<name>")
    def static_file(name):
        if name not in ("app.js", "app.css", "mark.svg", "report.js", "region.js", "region.css"):
            abort(404)
        return send_file(web / name)

    @app.get("/api/runs")
    def runs():
        with console.queue.lock:
            active = next(
                (key for key, v in console.queue.jobs.items() if v["state"] == "running"), None
            )
        return jsonify(
            reports=console.store.list(),
            active=active,
            drafts=bool(console.draft_root),
            ocr=__import__("os").name == "nt",
            can_stop=console.stop is not None,
        )

    @app.get("/api/runs/<key>")
    def detail(key):
        return jsonify(console.store.read(key))

    @app.get("/api/runs/<key>/image/<name>")
    def image(key, name):
        return send_file(console.store.asset(key, name))

    @app.get("/api/runs/<key>/download")
    def download(key):
        content = console.store.bundle(key)
        return send_file(
            io.BytesIO(content),
            mimetype="application/zip",
            as_attachment=True,
            download_name="EditProof-" + key + ".zip",
        )

    @app.post("/api/audit")
    def verify_bundle():
        from .audit import audit

        package = request.files.get("evidence")
        if not package:
            raise ValueError("请选择证据 ZIP 文件")
        return jsonify(audit(package.stream))

    @app.post("/api/drafts")
    def drafts():
        return jsonify(drafts=console.discover())

    @app.post("/api/trials")
    def begin():
        form = request.form
        plan = None
        if form.get("custom") == "yes":
            roi = tuple(
                float(form.get(k, v)) / 100 for k, v in zip(("x", "y", "u", "v"), (0, 55, 100, 100))
            )
            plan = Plan(
                float(form.get("start", "")),
                float(form.get("end", "")),
                roi,
                form.get("old", "").strip(),
                form.get("new", "").strip(),
            )
        return jsonify(console.trials.begin(form.get("version", "").strip(), plan))

    @app.get("/api/trials/<key>")
    def trial(key):
        return jsonify(console.trials.state(key))

    @app.post("/api/trials/<key>")
    def step(key):
        form = request.form
        return jsonify(
            console.trials.advance(
                key,
                form.get("step"),
                form.get("witnessed") == "yes",
                form.get("status"),
                form.get("note", "").strip(),
                request.files.get("photo"),
            )
        )

    @app.post("/api/run")
    def run():
        form = request.form
        mode = form.get("mode")
        if mode == "trial":
            key = form.get("id")
            job = console.queue.submit(lambda progress: console.trials.finish(key, progress))
        elif mode == "pair":
            job = _prepare_upload(console)
        elif mode in ("draft", "draft-diff"):
            path = console.draft(form.get("draft"))
            second = console.draft(form.get("second")) if mode == "draft-diff" else None
            if second and second == path:
                raise ValueError("请选择不同的原稿和新稿")
            title = (form.get("title") or ("保存前后草稿对比" if second else "剪映草稿预检"))[:90]
            old, new = form.get("old", "").strip(), form.get("new", "").strip()
            if second and (not old or not new or old == new):
                raise ValueError("请填写两条不同的字幕")
            job = console.queue.submit(
                lambda progress: preflight(
                    console.store, path, title=title, second=second, old=old, new=new
                )
            )
        elif mode in ("positive", "negative"):
            job = console.queue.submit(
                lambda progress: control_run(
                    console.store, negative=mode == "negative", progress=progress
                )
            )
        else:
            raise ValueError("请选择验收类型")
        return jsonify(job=job), 202

    @app.get("/api/job/<key>")
    def status(key):
        with console.queue.lock:
            if key not in console.queue.jobs:
                abort(404)
            return jsonify(**console.queue.jobs[key])

    @app.post("/api/stop")
    def stop():
        if not console.stop:
            abort(403)
        with console.queue.lock:
            if any(j["state"] == "running" for j in console.queue.jobs.values()):
                raise ValueError("还有任务在运行，请在结束后关闭")
        threading.Timer(0.4, console.stop).start()
        return jsonify(stopped=True)

    return app


def serve(store, port=4178, draft_root=None, open_browser=False):
    console = Console(store, Path(draft_root).resolve(strict=True) if draft_root else None)
    app = create_app(console)
    runtime = create_server(
        app,
        host="127.0.0.1",
        port=port,
        threads=4,
        max_request_body_size=1024**3,
        channel_timeout=120,
        expose_tracebacks=False,
    )
    console.host = "127.0.0.1:" + str(runtime.effective_port)
    url = "http://" + console.host + "/"
    closed = threading.Event()
    console.stop = closed.set
    print("EditProof · " + url, flush=True)
    if open_browser:
        import webbrowser

        threading.Timer(0.5, webbrowser.open, args=(url,)).start()
    try:
        while not closed.is_set():
            runtime.asyncore.loop(timeout=0.3, map=runtime._map, count=1)
    except KeyboardInterrupt:
        pass
    finally:
        runtime.task_dispatcher.shutdown()
        runtime.close()
        runtime.asyncore.close_all(map=runtime._map, ignore_all=True)
        console.queue.close()
