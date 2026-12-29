"""End-to-end console requests against isolated, synthetic inputs. No desktop or network."""

from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
from pathlib import Path
from threading import Event
import time
from zipfile import ZipFile

import pytest

from editproof import engine, fixture, media, server, store as storage
from editproof.evidence import STEPS, check
from editproof.native import MANIFEST
from editproof.wizard import Trials


HOST = "127.0.0.1:4178"
URL = "http://" + HOST


@pytest.fixture
def web(tmp_path, monkeypatch):
    # Keep upload scratch space next to the isolated store, never in user drafts.
    monkeypatch.setattr(server.tempfile, "tempdir", str(tmp_path))
    drafts = tmp_path / "草稿"
    drafts.mkdir()
    console = server.Console(storage.Store(tmp_path / "runs/reports"), drafts, host=HOST)
    app = server.create_app(console)
    app.config.update(TESTING=True)
    client = app.test_client()
    client.environ_base.update(HTTP_X_EDITPROOF=console.token)
    app.config["SERVER_NAME"] = HOST
    try:
        yield console, client
    finally:
        console.queue.close()


def submit(client, **form):
    response = client.post("/api/run", data=form)
    assert response.status_code == 202, response.get_json()
    return response.get_json()["job"]


def finish(client, key, *, state="done"):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        response = client.get("/api/job/" + key)
        assert response.status_code == 200
        job = response.get_json()
        if job["state"] != "running":
            assert job["state"] == state, job
            if state == "error":
                assert "report" not in job
                return job
            assert job["percent"] == 100
            detail = client.get("/api/runs/" + job["report"])
            assert detail.status_code == 200
            return detail.get_json()
        time.sleep(0.02)
    pytest.fail("Local verification job did not finish")


def media_rows(negative=False):
    names = ("metadata", "region", "outside", "drift", "freeze", "audio")
    return [check("media." + name, name, "pass", "synthetic") for name in names] + [
        check("ocr.caption", "OCR", "fail" if negative else "pass", "synthetic")
    ]


@pytest.mark.parametrize(
    "method, endpoint",
    [
        ("GET", "/api/runs"),
        ("GET", "/api/job/unknown"),
        ("GET", "/api/trials/unknown"),
        ("POST", "/api/drafts"),
        ("POST", "/api/run"),
        ("POST", "/api/trials"),
        ("POST", "/api/stop"),
    ],
)
def test_protected_routes_reject_absent_or_incorrect_session(web, method, endpoint):
    console, authenticated = web
    client = authenticated.application.test_client()
    for headers in ({}, {"X-EditProof": "invalid"}):
        response = client.open(endpoint, method=method, headers=headers)
        assert response.status_code == 403
        assert response.is_json
        assert console.token not in response.get_data(as_text=True)
        assert response.headers["Cache-Control"] == "no-store"
        assert response.headers["Cross-Origin-Resource-Policy"] == "same-origin"
        assert response.headers["X-Content-Type-Options"] == "nosniff"
    assert not console.queue.jobs


def test_session_alone_does_not_override_host_origin_site_or_method(web):
    console, client = web
    for headers in (
        {"Host": "other.invalid"},
        {"Origin": "https://other.invalid"},
        {"Sec-Fetch-Site": "cross-site"},
        {"Sec-Fetch-Site": "same-site"},
    ):
        assert client.get("/api/runs", headers=headers).status_code == 403
    response = client.get("/api/runs", headers={"Origin": URL, "Sec-Fetch-Site": "same-origin"})
    assert response.status_code == 200
    assert response.json["reports"] == [] and response.json["active"] is None
    assert response.json["drafts"] and not response.json["can_stop"]
    assert "frame-ancestors 'none'" in response.headers["Content-Security-Policy"]
    assert client.get("/api/run").status_code == 405
    assert client.post("/api/stop").status_code == 403
    assert client.get("/api/job/not-found").status_code == 404
    assert client.get("/api/runs/not-found").status_code == 404
    assert client.get("/report.json").status_code == 404
    assert client.post("/api/run", data={"mode": "unknown"}).status_code == 400
    console.draft_root = None
    assert client.post("/api/drafts").json["drafts"] == []


def test_home_bootstrap_and_static_assets(web):
    console, authenticated = web
    client = authenticated.application.test_client()
    home = client.get("/")
    assert home.status_code == 200
    assert f'<meta name="session" content="{console.token}">' in home.get_data(as_text=True)
    assert home.headers["Cache-Control"] == "no-store"
    for path in ("/report.js", "/mark.svg"):
        with client.get(path) as asset:
            assert asset.status_code == 200
            assert console.token.encode() not in asset.data
    assert client.get("/offline.html").status_code == 404


def test_store_immutable_report_and_bound_artifacts(web):
    console, client = web
    store = console.store
    folder = store.create()
    image = folder / "sample.png"
    image.write_bytes(b"\x89PNG\r\n\x1a\nsynthetic")
    (folder / "unused.png").write_bytes(b"extra")
    report = store.save(
        folder,
        "pair",
        "测试报告 <local>",
        media_rows(),
        artifacts=[image.name],
        nested={"_private": "internal", "count": 3},
    )
    with pytest.raises(FileExistsError):
        store.save(folder, "pair", "替代报告", media_rows())
    endpoint = "/api/runs/" + report["id"]
    detail = client.get(endpoint).get_json()
    assert detail["title"] == "测试报告 <local>"
    assert detail["nested"] == {"count": 3}
    assert detail["verdict"]["status"] == "pass"
    assert not detail["verdict"]["editable_verified"]
    assert [row["id"] for row in client.get("/api/runs").json["reports"]] == [report["id"]]
    with client.get(endpoint + "/image/sample.png") as response:
        assert response.data == image.read_bytes()
        assert response.mimetype == "image/png"
    for name in ("unused.png", "report.json"):
        assert client.get(endpoint + "/image/" + name).status_code == 404
    with client.get(endpoint + "/download") as response:
        assert response.mimetype == "application/zip"
        assert "attachment" in response.headers["Content-Disposition"]
        with ZipFile(BytesIO(response.data)) as bundle:
            assert set(bundle.namelist()) == {"report.json", "index.html", "sample.png"}
            assert json.loads(bundle.read("report.json")) == detail
            assert bundle.read("sample.png") == image.read_bytes()
            html = bundle.read("index.html").decode()
            assert report["id"] in html and console.token not in html
            assert "&lt;local&gt;" in html and "<local>" not in html
    image.write_bytes(b"changed")
    assert client.get(endpoint + "/image/sample.png").status_code == 400
    assert client.get(endpoint + "/download").status_code == 400
    image.unlink()
    assert client.get(endpoint + "/download").status_code == 404


def test_control_runs_are_serialized_and_never_count_as_native(web, monkeypatch):
    console, client = web
    started, release = Event(), Event()

    def control(store, *, negative, progress):
        progress("模拟处理", 45)
        started.set()
        assert release.wait(10)
        return store.save(store.create(), "control", "对照", media_rows(negative))

    monkeypatch.setattr(server, "control_run", control)
    console.stop = lambda: None
    first = submit(client, mode="positive")
    try:
        assert started.wait(5)
        assert client.get("/api/runs").json["active"] == first
        assert client.get("/api/job/" + first).json["percent"] == 45
        assert client.post("/api/run", data={"mode": "negative"}).status_code == 400
        assert client.post("/api/stop").status_code == 400
    finally:
        release.set()
    good = finish(client, first)
    bad = finish(client, submit(client, mode="negative"))
    assert good["verdict"]["status"] == "pass"
    assert bad["verdict"]["status"] == "fail"
    assert not any(row["verdict"]["editable_verified"] for row in (good, bad))
    assert client.get("/api/runs").json["active"] is None


def test_worker_failure_is_sanitized_and_does_not_publish_report(web, monkeypatch):
    _, client = web

    def failed(*args, **kwargs):
        raise OSError("internal-path-not-for-browser")

    monkeypatch.setattr(server, "control_run", failed)
    error = finish(client, submit(client, mode="positive"), state="error")
    assert "internal-path-not-for-browser" not in error["message"]
    assert client.get("/api/runs").json["reports"] == []


def write_project(directory, text):
    directory.mkdir()
    data = {
        "duration": 1_000_000,
        "materials": {"texts": [{"id": "a", "type": "subtitle", "content": json.dumps({"text": text})}]},
        "tracks": [
            {
                "id": "t",
                "type": "text",
                "segments": [
                    {
                        "id": "s",
                        "material_id": "a",
                        "target_timerange": {"start": 0, "duration": 1_000_000},
                    }
                ],
            }
        ],
    }
    (directory / "draft_content.json").write_text(json.dumps(data), encoding="utf-8")


def test_draft_discovery_and_preflight_only_use_local_selection_ids(web):
    console, client = web
    root = console.draft_root
    write_project(root / "甲", "PRIVATE ORIGINAL")
    write_project(root / "乙", "PRIVATE REPLACEMENT")
    write_project(root / ".ignored", "unused")
    (root / "other").mkdir()
    (root / "opaque").mkdir()
    (root / "opaque/draft_info.json").write_bytes(b"unknown format")
    found = client.post("/api/drafts").json["drafts"]
    ids = {item["name"]: item["id"] for item in found}
    assert set(ids) == {"甲", "乙", "opaque"}
    assert all(set(item) == {"id", "name"} for item in found)
    assert client.post("/api/run", data={"mode": "draft", "draft": str(root / "甲")}).status_code == 400
    args = dict(
        mode="draft-diff",
        draft=ids["甲"],
        second=ids["乙"],
        old="PRIVATE ORIGINAL",
        new="PRIVATE REPLACEMENT",
    )
    for invalid in (dict(second=ids["甲"]), dict(new=""), dict(new=args["old"])):
        assert client.post("/api/run", data=args | invalid).status_code == 400
    report = finish(client, submit(client, **args))
    assert report["scope"] == "draft-diff"
    assert report["verdict"]["status"] == "pass"
    assert not report["verdict"]["editable_verified"]
    assert "PRIVATE" not in json.dumps(report) and "_private" not in json.dumps(report)
    opaque = finish(client, submit(client, mode="draft", draft=ids["opaque"]))
    assert opaque["verdict"]["status"] == "unknown"
    assert not opaque["verdict"]["editable_verified"]


def pair_files():
    return dict(
        mode="pair", before=(BytesIO(b"first"), "原片.mov"), after=(BytesIO(b"second"), "新片.m4v")
    )


def srt(text):
    data = "1\n00:00:01,000 --> 00:00:02,000\n" + text + "\n"
    return BytesIO(data.encode("utf-8-sig")), "示例.srt"


@pytest.mark.parametrize("with_srt", [False, True])
def test_upload_pairs_map_regions_keep_subtitles_private_and_remove_inputs(web, monkeypatch, with_srt):
    _, client = web
    seen = []

    def verify(store, before, after, plan, *, title, progress):
        seen.append((plan, before, after, before.read_bytes(), after.read_bytes()))
        return store.save(store.create(), "pair", title, media_rows(), plan=plan.public())

    monkeypatch.setattr(server, "verify_pair", verify)
    options = (
        dict(srt_a=srt("PRIVATE A"), srt_b=srt("PRIVATE B"))
        if with_srt
        else dict(start="1", end="2", old="PRIVATE A", new="PRIVATE B")
    )
    report = finish(client, submit(client, **pair_files(), **options, x=5, y=50, u=95, v=99))
    plan, before, after, left, right = seen[0]
    assert (plan.start, plan.end, plan.old, plan.new) == (1, 2, "PRIVATE A", "PRIVATE B")
    assert plan.roi == (0.05, 0.5, 0.95, 0.99)
    assert (left, right) == (b"first", b"second")
    assert not before.parent.exists() and not after.parent.exists()
    assert "PRIVATE" not in json.dumps(report)
    assert not report["verdict"]["editable_verified"]


def test_invalid_uploads_do_not_start_jobs(web, tmp_path):
    console, client = web
    manual = dict(start=1, end=2, old="A", new="B")
    for args in (
        dict(srt_a=srt("A")),
        dict(srt_a=srt("A"), srt_b=srt("A")),
        dict(srt_a=(BytesIO(b"\xff\xfe"), "bad.srt"), srt_b=srt("B")),
        manual | dict(start=3),
        manual | dict(y=101),
        manual | dict(after=(BytesIO(b"x"), "other.txt")),
    ):
        response = client.post("/api/run", data=pair_files() | args)
        assert response.status_code == 400 and response.json["error"]
    assert not console.queue.jobs
    assert not list(tmp_path.glob("editproof-local-*"))


def test_srt_limits_bytes_before_decoding(web):
    console, client = web
    # Valid UTF-8 is over the byte limit but below two million characters.
    large = ("字" * 666_667).encode("utf-8")
    response = client.post(
        "/api/run",
        data=pair_files()
        | {
            "srt_a": (BytesIO(large), "large.srt"),
            "srt_b": srt("B"),
        },
    )
    assert response.status_code == 400 and "2 MB" in response.json["error"]
    assert not console.queue.jobs


@pytest.fixture
def trial(web, monkeypatch):
    _, client = web

    def inputs(folder):
        (folder / "editproof-sample.mp4").write_bytes(b"clean input")
        (folder / "editproof.srt").write_bytes(b"input captions")

    monkeypatch.setattr(fixture, "make_native", inputs)
    assert client.post("/api/trials", data={"version": "unknown"}).status_code == 400
    response = client.post("/api/trials", data={"version": "11.4.2"})
    assert response.status_code == 200
    data = response.get_json()
    assert data["current"] == "opened" and not data["complete"]
    assert data["steps"] == []
    return data


def step(client, trial, name, *, status="pass", witnessed="yes", expected=200, note=""):
    response = client.post(
        "/api/trials/" + trial["id"], data=dict(step=name, status=status, witnessed=witnessed, note=note)
    )
    assert response.status_code == expected, response.get_json()
    return response.get_json()


def test_stale_trial_steps_are_rejected_even_across_concurrent_tabs(web, trial):
    console, client = web
    assert client.get("/api/trials/invalid").status_code == 400
    step(client, trial, "saved", expected=400)
    step(client, trial, "opened", witnessed="no", expected=400)
    step(client, trial, "opened", note="x" * 281, expected=400)

    def post_opened(_):
        with client.application.test_client() as tab:
            return tab.post(
                "/api/trials/" + trial["id"],
                headers={"X-EditProof": console.token},
                data=dict(step="opened", status="pass", witnessed="yes"),
            ).status_code

    with ThreadPoolExecutor(max_workers=2) as executor:
        assert sorted(executor.map(post_opened, range(2))) == [200, 400]
    state = client.get("/api/trials/" + trial["id"]).json
    assert state == Trials(console.store).state(trial["id"])
    assert state["current"] == "edited" and [s["id"] for s in state["steps"]] == ["opened"]
    step(client, trial, "opened", expected=400)
    finish(client, submit(client, mode="trial", id=trial["id"]), state="error")
    assert not console.store.list()


def test_reordered_saved_steps_cannot_reappear_as_completed_trial(web, trial):
    console, client = web
    record = Path(trial["folder"]) / MANIFEST
    data = json.loads(record.read_text("utf-8"))
    data["steps"] = [{"id": name, "status": "pass"} for name in reversed(STEPS)]
    record.write_text(json.dumps(data), encoding="utf-8")
    response = client.get("/api/trials/" + trial["id"])
    assert response.status_code == 400 and "complete" not in response.json
    finish(client, submit(client, mode="trial", id=trial["id"]), state="error")
    assert not console.store.list()


@pytest.mark.parametrize("status", ["fail", "unknown"])
def test_unsuccessful_trial_stops_without_certifying_editability(web, trial, status):
    _, client = web
    result = step(client, trial, "opened", status=status)
    assert result["current"] is None and not result["complete"]
    step(client, trial, "edited", expected=400)
    report = finish(client, submit(client, mode="trial", id=trial["id"]))
    assert report["scope"] == "session"
    assert report["verdict"]["status"] == status
    assert not report["verdict"]["editable_verified"]


def container(label):
    # Only the header and file digest are exercised. These bytes are not a playable export.
    return b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00" + label


def test_wizard_rejects_stale_inputs_and_swapped_or_premature_exports(web, trial):
    _, client = web
    folder = Path(trial["folder"])
    source = folder / "editproof.srt"
    source.write_bytes(b"modified captions")
    step(client, trial, "opened", expected=400)
    source.write_bytes(b"input captions")
    step(client, trial, "opened")
    step(client, trial, "edited", expected=400)
    original, edited = folder / "original.mp4", folder / "edited.mp4"
    original.write_bytes(container(b"first"))
    edited.write_bytes(container(b"second"))
    step(client, trial, "edited", expected=400)
    edited.unlink()
    assert step(client, trial, "edited")["current"] == "saved"
    original.write_bytes(container(b"other"))
    step(client, trial, "saved", expected=400)
    original.write_bytes(container(b"first"))
    assert step(client, trial, "saved")["current"] == "reopened"
    assert step(client, trial, "reopened")["current"] == "exported"
    edited.write_bytes(original.read_bytes())
    step(client, trial, "exported", expected=400)
    manifest = json.loads((folder / MANIFEST).read_text("utf-8"))
    assert [item["id"] for item in manifest["steps"]] == list(STEPS)[:-1]
    assert "after_sha256" not in manifest


def test_completed_wizard_still_needs_media_evidence_and_original_fingerprints(web, trial, monkeypatch):
    _, client = web
    folder = Path(trial["folder"])
    step(client, trial, "opened")
    (folder / "original.mp4").write_bytes(container(b"first"))
    for name in ("edited", "saved", "reopened"):
        step(client, trial, name)
    edited = folder / "edited.mp4"
    edited.write_bytes(container(b"second"))
    state = step(client, trial, "exported")
    assert state["complete"] and state["current"] is None
    step(client, trial, "exported", expected=400)
    # Keep the real verdict, digest comparison and persistence. Simulate a
    # detector with no usable media evidence to avoid any native claim.
    monkeypatch.setattr(media, "compare_exports", lambda *a, **k: {"checks": []})
    monkeypatch.setattr(
        engine, "text_check", lambda *a, **k: check("ocr.caption", "OCR", "unknown", "无证据")
    )
    monkeypatch.setattr(engine, "_preview", lambda *a: [])
    saved = finish(client, submit(client, mode="trial", id=trial["id"]))
    assert saved["verdict"]["status"] == "unknown"
    assert not saved["verdict"]["editable_verified"]
    assert {row["id"]: row["status"] for row in saved["checks"]}["native.binding"] == "pass"
    edited.write_bytes(container(b"swapped"))
    replaced = finish(client, submit(client, mode="trial", id=trial["id"]))
    assert replaced["verdict"]["status"] == "fail"
    assert not replaced["verdict"]["editable_verified"]
    assert {row["id"]: row["status"] for row in replaced["checks"]}["native.binding"] == "fail"


def test_console_bundle_intake_keeps_bad_outcome_and_rejects_invalid(web):
    console, client = web
    report = console.store.save(console.store.create(), "control", "未改内容", media_rows(negative=True))
    bundle = console.store.bundle(report["id"])
    response = client.post("/api/audit", data={"evidence": (BytesIO(bundle), "report.zip")})
    assert response.status_code == 200 and response.json["verdict"] == "发现异常"
    for payload in ({}, {"evidence": (BytesIO(b"invalid"), "report.zip")}):
        assert client.post("/api/audit", data=payload).status_code == 400
    assert len(console.store.list()) == 1
