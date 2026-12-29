"""Persist isolated, operator-observed native trials between local console restarts."""

from __future__ import annotations

from threading import RLock
import re
import secrets
import json

from .evidence import load_manifest, Plan, STEPS, digest
from .native import initialize, record, MANIFEST
from .engine import verify_pair, partial

INSTRUCTIONS = {
    "opened": "在剪映中新建空白工程，使用上方专用名称。将 editproof-sample.mp4 从 0 秒放入主轨，导入 editproof.srt 作为独立字幕。确认中间字幕是 PRICE 120。",
    "edited": "先把未修改的工程导出到下方目录，文件名 original.mp4。导出结束后，在剪映中仅将中间字幕改为 PRICE 980，其他内容不动。",
    "saved": "等剪映保存完成，返回剪映首页。确认专用工程仍在列表中。",
    "reopened": "重新打开上方同名工程。在 3 秒处选中字幕，确认它仍是可以编辑的文字，内容为 PRICE 980。",
    "exported": "以相同的分辨率、帧率和音频设置导出到同一目录，文件名 edited.mp4。等导出结束再确认。",
}


def _custom(path):
    """Private operator instructions never go into report JSON or its ZIP."""
    source = path / "edit-request.json"
    if source.is_symlink() or source.resolve().parent != path:
        raise ValueError("记录文件位置异常")
    if not source.exists():
        return None
    if not source.is_file() or source.stat().st_size > 4096:
        raise ValueError("请检查自定义修改记录")
    return Plan(**json.loads(source.read_text("utf-8")))


def _instruction(step, plan):
    if not plan:
        return INSTRUCTIONS.get(step)
    return {
        **INSTRUCTIONS,
        "opened": f"先在剪映首页复制待验草稿，仅将副本重命名为上方专用名称。打开副本，确认 {plan.start:g} 至 {plan.end:g} 秒的独立字幕为「{plan.old}」。无法安全复制时请结束。",
        "edited": f"将副本原样导出到本次目录，命名为 original.mp4。只将目标字幕改成「{plan.new}」，不改时间、样式和其他轨道。",
        "reopened": f"在首页重开同名副本，选中 {plan.start:g} 秒处的字幕，确认仍可编辑，内容为「{plan.new}」。",
    }.get(step)


def _capture(folder, step, file):
    """Accept an optional operator-provided PNG crop; strip metadata."""
    import io
    from PIL import Image

    raw = file.stream.read(12 * 1024**2 + 1)
    if len(raw) > 12 * 1024**2:
        raise ValueError("请使用 12 MiB 以内的局部 PNG 截图")
    name = step + "-" + secrets.token_hex(6) + ".png"
    try:
        with Image.open(io.BytesIO(raw), formats=["PNG"]) as im:
            if im.width * im.height > 12_000_000 or getattr(im, "n_frames", 1) > 1:
                raise ValueError("请使用不超过 1200 万像素的静态截图")
            clean = im.convert("RGB")
            clean.info.clear()
            image = io.BytesIO()
            clean.save(image, "PNG")
    except (OSError, Image.DecompressionBombError) as exc:
        raise ValueError("请选择有效的 PNG 局部截图") from exc
    if image.tell() > 12 * 1024**2:
        raise ValueError("图片过大，请截取更小的区域")
    with (folder / name).open("xb") as out:
        out.write(image.getvalue())
    return name


class Trials:
    def __init__(self, store):
        self.store = store
        self.root = store.directory.parent / "trials"
        self.lock = RLock()

    def path(self, key):
        if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{16}", key):
            raise ValueError("无效的测试编号")
        path = self.root / key
        if path.resolve() != path or not path.is_dir():
            raise ValueError("未找到本地测试文件夹")
        return path

    def begin(self, version, plan=None):
        from .fixture import make_native

        if not re.fullmatch(r"\d+(?:\.\d+){1,4}", version) or len(version) > 32:
            raise ValueError("请输入剪映的实际数字版本，例如 11.4.2")
        key = secrets.token_hex(8)
        folder = self.root / key
        folder.mkdir(exist_ok=False, parents=True)
        if plan is not None:
            from dataclasses import asdict

            with (folder / "edit-request.json").open("x", encoding="utf-8") as f:
                json.dump(asdict(plan), f, ensure_ascii=False)
        else:
            make_native(folder)
        initialize(folder, version)
        return self.state(key)

    def state(self, key):
        folder = self.path(key)
        data = load_manifest(folder / MANIFEST)
        plan = _custom(folder)
        request_digest = data.get("inputs", {}).get("edit-request.json")
        if (plan is not None) != bool(request_digest) or (
            plan and digest(folder / "edit-request.json") != request_digest
        ):
            raise ValueError("修改要求已变更，请重新开始")
        steps = data["steps"]
        if (
            len(steps) > len(STEPS)
            or any(not isinstance(s, dict) for s in steps)
            or [s.get("id") for s in steps] != list(STEPS)[: len(steps)]
        ):
            raise ValueError("记录顺序异常，无法继续")
        success = all(s["status"] == "pass" for s in steps)
        current = next(iter(list(STEPS)[len(steps) :]), None) if success else None
        return dict(
            id=key,
            project=data["project"],
            version=data["version"],
            folder=str(folder),
            steps=steps,
            complete=success and current is None,
            custom=bool(plan),
            current=current,
            label=STEPS.get(current),
            instruction=_instruction(current, plan),
            titles=list(STEPS.values()),
        )

    def advance(self, key, step, witnessed, status, note, photo=None):
        with self.lock:
            state = self.state(key)
            if step not in STEPS or step != state["current"]:
                raise ValueError("该步骤已经变更，请重新打开复测向导。")
            if not witnessed or status not in ("pass", "fail", "unknown"):
                raise ValueError("请根据剪映里的实际操作确认结果")
            if not note:
                note = {
                    "pass": STEPS[step] + "，操作员确认",
                    "unknown": "无法确认",
                    "fail": "操作员报告此步骤失败",
                }[status]
            folder = self.path(key)
            name = _capture(folder, step, photo) if photo else None
            try:
                record(
                    folder,
                    project=state["project"],
                    step=step,
                    status=status,
                    message=note,
                    witnessed=True,
                    artifact=name,
                )
            except Exception:
                if name:
                    (folder / name).unlink(missing_ok=True)
                raise
            return self.state(key)

    def finish(self, key, progress):
        folder = self.path(key)
        state = self.state(key)
        if state["current"]:
            raise ValueError("尚有未完成的记录步骤")
        if not state["complete"]:
            return partial(self.store, folder / MANIFEST)
        return verify_pair(
            self.store,
            folder / "original.mp4",
            folder / "edited.mp4",
            _custom(folder) or Plan(),
            title="剪映现场 · " + state["project"],
            manifest=folder / MANIFEST,
            progress=progress,
        )
