"""Offline, operator-witnessed evidence for an isolated Jianying session."""

from __future__ import annotations

import json
import os
import re
import secrets
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from .evidence import STEPS, digest, load_manifest

MANIFEST = "native-evidence.json"
TITLE = re.compile(r"EditProof-[a-zA-Z0-9-]{5,40}")
VERSION = re.compile(r"\d+(?:\.\d+){1,4}")
MEDIA = {"before": "original.mp4", "after": "edited.mp4"}


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _safe(path):
    if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
        raise ValueError("拒绝使用符号链接或联接点")
    return path


def initialize(folder: Path, version: str, project: str | None = None):
    """Create a new recording only; never adopt a previous pair of exports."""
    project = project or "EditProof-QA-" + secrets.token_hex(4).upper()
    if not TITLE.fullmatch(project) or not VERSION.fullmatch(version) or len(version) > 32:
        raise ValueError("请使用 EditProof- 开头的唯一测试名称和数字版本号")
    _safe(folder).mkdir(exist_ok=True, parents=True)
    if any(_safe(folder / name).exists() for name in MEDIA.values()):
        raise ValueError("测试目录已有导出物，请使用新的空目录")
    manifest = {
        "project": project,
        "version": version,
        "steps": [],
        "created": _now(),
        "method": "operator-observed",
        "inputs": {
            name: digest(folder / name)
            for name in ("editproof-sample.mp4", "editproof.srt", "edit-request.json")
            if _safe(folder / name).is_file()
        },
    }
    with _safe(folder / MANIFEST).open("x", encoding="utf-8") as stream:
        json.dump(manifest, stream, ensure_ascii=False, indent=2)
    return manifest


def _media(folder, label):
    item = _safe(folder / MEDIA[label])
    if not item.is_file() or item.stat().st_size < 16:
        raise ValueError("请先完成导出并关闭导出对话框 " + item.name)
    with item.open("rb") as stream:
        if stream.read(8)[4:] != b"ftyp":
            raise ValueError("导出物不是可识别的 MP4 容器")
    before = item.stat()
    fingerprint = digest(item)
    after = item.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise ValueError("导出物仍在写入，请完成后再试")
    return fingerprint


def next_step(data):
    if data.get("method") != "operator-observed" or not TITLE.fullmatch(data.get("project", "")):
        raise ValueError("请选择本工具初始化的独立测试目录")
    steps = data["steps"]
    if (
        any(not isinstance(step, dict) for step in steps)
        or [step.get("id") for step in steps] != list(STEPS)[: len(steps)]
    ):
        raise ValueError("操作记录异常，不能追加")
    if any(step.get("status") != "pass" for step in steps):
        raise ValueError("记录已在异常或无法验证的步骤终止，请另建测试目录")
    if len(steps) == len(STEPS):
        raise ValueError("本次验收已结束")
    return list(STEPS)[len(steps)]


def record(
    folder: Path,
    *,
    project: str,
    step: str,
    status: str,
    message: str,
    artifact: str | None = None,
    witnessed: bool = False,
):
    """Append an operator observation. Unobserved phases are never inferred."""
    path = _safe(_safe(folder) / MANIFEST)
    original = digest(path)
    state = load_manifest(path)
    if state.get("project") != project or next_step(state) != step:
        raise ValueError("测试工程或当前记录步骤不匹配")
    if status not in ("pass", "unknown", "fail") or not message.strip() or len(message) > 280:
        raise ValueError("需要有效的状态和 1 至 280 字的现场说明")
    if status != "unknown" and not witnessed:
        raise ValueError("必须由操作员确认已直接观察到该结果")
    entry = {"id": step, "status": status, "message": message.strip(), "observed": _now()}
    if artifact:
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,60}\.png", artifact):
            raise ValueError("只接受本次目录中的核验截图文件名")
        item = _safe(folder / artifact)
        with item.open("rb") as stream:
            if stream.read(8) != b"\x89PNG\r\n\x1a\n":
                raise ValueError("截图不是 PNG")
        entry.update(artifact=artifact, artifact_sha256=digest(item))
    if status == "pass":
        for name, expected in state["inputs"].items():
            if (
                name not in ("editproof-sample.mp4", "editproof.srt", "edit-request.json")
                or digest(_safe(folder / name)) != expected
            ):
                raise ValueError("原始输入已变化，不可继续本次记录")
        if step != "opened":
            before = _media(folder, "before")
            if step != "edited" and before != state.get("before_sha256"):
                raise ValueError("原版视频已被替换，不能绑定本次记录")
            state["before_sha256"] = before
        if step == "exported":
            after = _media(folder, "after")
            if before == after:
                raise ValueError("两份视频完全相同，请确认修改后重新导出")
            state["after_sha256"] = after
        elif _safe(folder / MEDIA["after"]).exists():
            raise ValueError("提前发现导出物，请勿覆盖或复用其他测试的视频")
    state["steps"].append(entry)
    # Replace only the manifest initialized by this adapter, never project files.
    with tempfile.NamedTemporaryFile(dir=folder, delete=False, mode="w", encoding="utf-8") as stream:
        replacement = Path(stream.name)
        json.dump(state, stream, ensure_ascii=False, indent=2)
    try:
        if digest(path) != original:
            raise ValueError("现场记录已变化，请检查是否有其他记录进程")
        os.replace(replacement, path)
    finally:
        replacement.unlink(missing_ok=True)
    return state
