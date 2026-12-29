"""Immutable, job-scoped report folders. No arbitrary local-file API."""

from __future__ import annotations
import base64
import io
import json
from pathlib import Path
import re
import uuid
from datetime import datetime, timezone
from zipfile import ZipFile, ZIP_DEFLATED

from .evidence import as_plain, decide, digest, SCOPES
from . import __version__

ID = re.compile(r"\d{8}-\d{6}-[a-f0-9]{10}")
ASSET = re.compile(r"[a-zA-Z0-9_-]{1,100}\.(jpg|png|jpeg)")
BASE = Path(__file__).resolve().parents[1]
RUNS = BASE / ".runs"


class Store:
    def __init__(self, directory=RUNS / "reports"):
        self.directory = Path(directory).resolve()
        self.directory.mkdir(parents=True, exist_ok=True)

    def create(self):
        now = datetime.now(timezone.utc)
        key = now.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:10]
        folder = self.directory / key
        folder.mkdir(mode=0o700)
        return folder

    def save(self, folder, scope, title, checks, *, artifacts=(), **extra):
        if folder.parent != self.directory or not ID.fullmatch(folder.name):
            raise ValueError("无效的报告目录")
        assets = {}
        for name in dict.fromkeys(artifacts):
            file = folder / name
            if not ASSET.fullmatch(name) or file.resolve().parent != folder or not file.is_file():
                raise ValueError("无效的证据文件")
            assets[name] = digest(file)
        report = as_plain(
            dict(
                id=folder.name,
                scope=scope,
                scope_name=SCOPES[scope],
                engine=__version__,
                title=str(title).strip()[:90] or SCOPES[scope],
                created=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                verdict=decide(scope, checks),
                checks=checks,
                assets=assets,
                **extra,
            )
        )
        target = folder / "report.json"
        if target.exists():
            raise FileExistsError("已有报告，拒绝覆盖")
        tmp = folder / "pending.json"
        tmp.write_text(
            json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8"
        )
        tmp.replace(target)
        return report

    def path(self, key):
        if not ID.fullmatch(key):
            raise FileNotFoundError
        folder = (self.directory / key).resolve()
        if folder.parent != self.directory or folder.name != key:
            raise FileNotFoundError
        return folder

    def read(self, key):
        folder = self.path(key)
        path = folder / "report.json"
        if (
            path.resolve().parent != folder
            or not path.is_file()
            or path.stat().st_size > 16 * 1024 * 1024
        ):
            raise FileNotFoundError
        data = json.loads(path.read_text("utf-8"))
        if data["id"] != key:
            raise ValueError("报告标识不符")
        return data

    def list(self):
        out = []
        for entry in sorted(self.directory.iterdir(), reverse=True):
            if not ID.fullmatch(entry.name):
                continue
            try:
                report = self.read(entry.name)
                out.append(
                    {k: report[k] for k in ("id", "title", "created", "scope", "scope_name", "verdict")}
                )
            except (OSError, KeyError, ValueError, TypeError):
                continue
        return sorted(out, key=lambda r: r["created"], reverse=True)

    def asset(self, key, name, report=None):
        assets = (report or self.read(key))["assets"]
        if not ASSET.fullmatch(name) or name not in assets:
            raise FileNotFoundError
        folder = self.path(key)
        path = (folder / name).resolve()
        if path.parent != folder or not path.is_file() or path.stat().st_size > 20 * 1024 * 1024:
            raise FileNotFoundError
        if digest(path) != assets[name]:
            raise ValueError("证据图已变更，请重新验收")
        return path

    def page(self, key):
        """A self-contained, script-free HTML report with verified embedded images."""
        report = self.read(key)
        images = {}
        for name in report["assets"]:
            data = self.asset(key, name, report).read_bytes()
            fmt = "png" if name.endswith(".png") else "jpeg"
            images[name] = f"data:image/{fmt};base64," + base64.b64encode(data).decode("ascii")
        return standalone(report, images)

    def bundle(self, key):
        report = self.read(key)
        buf = io.BytesIO()
        with ZipFile(buf, "w", compression=ZIP_DEFLATED) as z:
            for name in report["assets"]:
                z.write(self.asset(key, name, report), name)
            z.write(self.path(key) / "report.json", "report.json")
            z.writestr("index.html", standalone(report))
        return buf.getvalue()


def standalone(report, images=None):
    from jinja2 import Environment, FileSystemLoader

    env = Environment(loader=FileSystemLoader(BASE / "web"), autoescape=True)
    return env.get_template("offline.html").render(report=report, images=images or {})
