"""Inspect a local evidence ZIP in place. Never extract or execute its contents."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from .evidence import STEPS, decide, digest
from .store import ASSET, ID, standalone


def audit(path: Path, videos=None):
    """Check transport consistency. This is not a trusted statement of origin."""
    try:
        with ZipFile(path) as bundle:
            return _audit(bundle, videos)
    except (
        BadZipFile,
        EOFError,
        NotImplementedError,
        RuntimeError,
        TypeError,
        AttributeError,
        KeyError,
        RecursionError,
        UnicodeError,
    ) as exc:
        raise ValueError("无法核对该文件，请提供有效的原始 EditProof 证据包") from exc


def _audit(bundle, videos):
    members = bundle.infolist()
    names = {part.filename for part in members}
    if len(members) > 20 or len(names) != len(members):
        raise ValueError("证据包包含过多条目或重名文件")
    for part in members:
        if part.file_size > 20 * 1024**2 or part.flag_bits & 1:
            raise ValueError("证据包含无法检查的文件")
        if part.filename not in ("report.json", "index.html") and not ASSET.fullmatch(part.filename):
            raise ValueError("证据包中发现非预期文件")
    report = json.loads(bundle.read("report.json"))
    if not ID.fullmatch(report["id"]) or names != set(report["assets"]) | {"index.html", "report.json"}:
        raise ValueError("报告标识或证据文件清单不一致")
    if decide(report["scope"], report["checks"]) != report["verdict"]:
        raise ValueError("逐项结果与报告结论不一致")
    for step, name in report.get("screens", {}).items():
        if step not in STEPS or name not in report["assets"] or name != "step-" + step + ".png":
            raise ValueError("现场截图和记录不一致")
    for name, expected in report["assets"].items():
        if not ASSET.fullmatch(name) or hashlib.sha256(bundle.read(name)).hexdigest() != expected:
            raise ValueError("图片与报告指纹不一致")
    if bundle.read("index.html") != standalone(report).encode("utf-8"):
        raise ValueError("离线网页与当前模板重建的结果不同，请核对软件版本和报告来源")
    if videos:
        if len(videos) != 2 or not report.get("hashes"):
            raise ValueError("需提供对应的两次导出物及含视频指纹的报告")
        for key, file in zip(("before", "after"), videos):
            if digest(Path(file)) != report["hashes"][key]:
                raise ValueError("视频与报告指纹不一致，请确认视频版本及顺序")
    return dict(
        id=report["id"],
        images=len(report["assets"]),
        videos=2 if videos else 0,
        verdict=report["verdict"]["title"],
        message="报告、网页及所核对的文件相互一致。此项核对不能证明来源真实性。",
    )
