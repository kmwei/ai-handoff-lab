"""Orchestrate read-only comparisons. Outputs are always placed under a fresh run ID."""

from __future__ import annotations
from pathlib import Path
import tempfile

from .evidence import Plan, digest, native_checks, load_manifest, check
from .store import Store
from .ocr import text_check
from .drafts import inspect_draft, compare_drafts


def plan_from_srt(a: str, b: str, roi=(0, 0.55, 1, 1)):
    import pysubs2

    if len(a) > 2_000_000 or len(b) > 2_000_000:
        raise ValueError("SRT 文件不能超过 2 MB")
    data = [pysubs2.SSAFile.from_string(text.lstrip("\ufeff"), format_="srt") for text in (a, b)]
    if not data[0] or len(data[0]) != len(data[1]):
        raise ValueError("两版 SRT 需要条目数量一致，且至少包含一条有效字幕")
    modified = []
    for old, new in zip(*data):
        if old.start != new.start or old.end != new.end:
            raise ValueError("字幕时间轴发生变化，本次仅验收文字替换")
        if old.plaintext != new.plaintext:
            modified.append(old)
            plan = Plan(old.start / 1000, old.end / 1000, roi, old.plaintext, new.plaintext)
    if len(modified) != 1:
        raise ValueError(f"预期仅改动一条字幕，实际发现 {len(modified)} 条")
    if any(
        row is not modified[0] and row.start < modified[0].end and row.end > modified[0].start
        for row in data[0]
    ):
        raise ValueError("目标时间有重叠字幕，请拆分后再验收")
    return plan


def _media_input(path):
    path = Path(path)
    if path.suffix.lower() not in {".mov", ".mp4", ".m4v"} or not path.is_file():
        raise ValueError("请选择本地 MP4、MOV 或 M4V 文件")
    if path.stat().st_size > 2 * 1024**3:
        raise ValueError("单份视频超过 2 GiB")
    with path.open("rb") as f:
        if f.read(12)[4:8] not in (b"ftyp", b"moov", b"mdat", b"wide", b"free"):
            raise ValueError("文件不是支持的视频容器")
    return path.resolve(strict=True)


def _preview(before, after, directory, when):
    import cv2
    import numpy as np

    files = []
    previews = []
    for name, source in [("before.jpg", before), ("after.jpg", after)]:
        cap = cv2.VideoCapture(str(source), cv2.CAP_FFMPEG)
        try:
            if not cap.isOpened() or not cap.set(cv2.CAP_PROP_POS_MSEC, when * 1000):
                return []
            ok, frame = cap.read()
            if not ok:
                return []
            h, w = frame.shape[:2]
            scale = min(1, 1200 / w, 900 / h)
            frame = cv2.resize(frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
            previews.append(frame)
            (directory / name).write_bytes(
                cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 95])[1].tobytes()
            )
            files.append(name)
        finally:
            cap.release()
    if previews[0].shape == previews[1].shape:
        a, b = previews
        delta = cv2.absdiff(a, b).max(axis=2)
        hot = np.maximum(delta.astype("float32") - 14, 0) / 60
        alpha = np.minimum(hot, 1)[:, :, None]
        gray = cv2.cvtColor(a, cv2.COLOR_BGR2GRAY)[:, :, None]
        overlay = np.clip(gray * 0.34 * (1 - alpha) + np.array([50, 104, 255]) * alpha, 0, 255).astype(
            "uint8"
        )
        (directory / "difference.jpg").write_bytes(
            cv2.imencode(".jpg", overlay, [cv2.IMWRITE_JPEG_QUALITY, 95])[1].tobytes()
        )
        files.append("difference.jpg")
    return files


def _session_meta(data):
    if not data:
        return {}
    meta = {k: str(data[k])[:100] for k in ("project", "version", "method") if k in data}
    meta["observations"] = {
        s["id"]: str(s["observed"])[:50]
        for s in data["steps"]
        if isinstance(s, dict) and isinstance(s.get("id"), str) and "observed" in s
    }
    return meta


def _screens(data, root, run):
    """Copy only named, fingerprinted observation crops inside the trial."""
    from .evidence import STEPS
    from PIL import Image
    import re

    root = root.resolve()
    saved = {}
    invalid = 0
    for row in data["steps"]:
        if not isinstance(row, dict) or "artifact" not in row:
            continue
        step = row.get("id")
        if not isinstance(step, str) or step not in STEPS:
            continue
        name = str(row["artifact"])
        try:
            if not re.fullmatch(r"[a-zA-Z0-9_-]{1,60}\.png", name):
                raise ValueError
            source = root / name
            if (
                source.is_symlink()
                or source.resolve().parent != root
                or source.stat().st_size > 12 * 1024**2
                or digest(source) != row.get("artifact_sha256")
            ):
                raise ValueError
            dest = run / ("step-" + step + ".png")
            with Image.open(source) as im:
                if im.format != "PNG" or im.width * im.height > 12000000:
                    raise ValueError
                im.convert("RGB").save(dest)
            saved[step] = dest.name
        except (ValueError, OSError, Image.DecompressionBombError):
            invalid += 1
    return saved, invalid


def verify_pair(
    store: Store,
    before: Path,
    after: Path,
    plan: Plan,
    *,
    title="单条字幕替换",
    manifest=None,
    control=False,
    progress=lambda *_: None,
):
    from .media import compare_exports

    if control and manifest is not None:
        raise ValueError("合成对照不可作为剪映实测")
    before, after = map(_media_input, (before, after))
    progress("记录导出物指纹", 8)
    files = {"before": before, "after": after}
    hashes = {k: digest(p) for k, p in files.items()}
    run = store.create()
    progress("比对视频、时序与音轨", 23)
    result = compare_exports(
        before, after, run, start=plan.start, end=plan.end, roi=plan.roi, max_samples=3600
    )
    rows = list(result["checks"])
    progress("离线识别两版字幕", 65)
    rows.append(
        text_check(
            before,
            after,
            start=plan.start,
            end=plan.end,
            roi=plan.roi,
            old_text=plan.old,
            new_text=plan.new,
        )
    )
    progress("生成对照帧", 86)
    assets = list(result.get("artifacts", []))
    if result.get("before") and result.get("after") and result.get("samples"):
        assets.extend(_preview(before, after, run, (plan.start + plan.end) / 2))
    data = {}
    screens = {}
    scope = "control" if control else "pair"
    if manifest is not None:
        scope = "native"
        data = load_manifest(Path(manifest))
        rows += native_checks(data, hashes)
        screens, invalid = _screens(data, Path(manifest).parent, run)
        assets.extend(screens.values())
        if invalid:
            rows.append(
                check(
                    "native.artifacts",
                    "现场截图完整性",
                    "fail",
                    "现场记录中的截图丢失、已更改或无法读取。",
                )
            )
        rows.append(
            check(
                "native.distinct",
                "导出物独立性",
                "pass" if hashes["before"] != hashes["after"] else "fail",
                "两次导出文件不同。" if hashes["before"] != hashes["after"] else "两份视频完全一致。",
            )
        )
    for k, path in files.items():
        if digest(path) != hashes[k]:
            raise ValueError("验收期间输入文件发生变化，请等导出结束后重试")
    progress("封存本地证据", 95)
    return store.save(
        run,
        scope,
        title,
        rows,
        artifacts=assets,
        plan=plan.public(),
        media={k: result.get(k) for k in ("before", "after")},
        hashes=hashes,
        native=_session_meta(data),
        screens=screens,
        samples=result.get("samples", []),
    )


def control_run(store, *, negative=False, progress=lambda *_: None, directory=None):
    from .fixture import make_fixture

    progress("生成 6 秒校准片", 3)
    if directory is not None:
        path = Path(directory)
        path.mkdir(exist_ok=False, parents=True)
        material = make_fixture(path)
        return _control(store, material, negative, progress)
    with tempfile.TemporaryDirectory(prefix="editproof-control-") as tmp:
        return _control(store, make_fixture(Path(tmp)), negative, progress)


def _control(store, material, negative, progress):
    return verify_pair(
        store,
        material["before"],
        material["before" if negative else "after"],
        Plan(),
        title="漏改对照 · 保留原价" if negative else "校准片 · 单条字幕替换",
        control=True,
        progress=progress,
    )


def preflight(
    store: Store, path: Path, *, title="剪映草稿预检", asset_roots=(), second=None, old="", new=""
):
    result = inspect_draft(path, asset_roots=asset_roots, include_private=second is not None)
    scope = "draft"
    if second is not None:
        rhs = inspect_draft(second, asset_roots=asset_roots, include_private=True)
        diff = compare_drafts(result, rhs, old, new)
        diff["checks"] += [
            dict(c, id="first." + c["id"], label="原稿 · " + c["label"]) for c in result["checks"]
        ]
        diff["checks"] += [
            dict(c, id="second." + c["id"], label="新稿 · " + c["label"]) for c in rhs["checks"]
        ]
        result = diff
        scope = "draft-diff"
    return store.save(
        store.create(),
        scope,
        title,
        result["checks"],
        stats=result.get("stats", {}),
        source=result.get("source"),
    )


def partial(store: Store, manifest: Path):
    data = load_manifest(manifest)
    run = store.create()
    rows = native_checks(data, {})
    screens, invalid = _screens(data, Path(manifest).parent, run)
    if invalid:
        rows.append(
            check(
                "native.artifacts", "现场截图完整性", "fail", "现场记录中的截图丢失、已更改或无法读取。"
            )
        )
    return store.save(
        run,
        "session",
        "剪映现场 · 未完成的验收",
        rows,
        native=_session_meta(data),
        screens=screens,
        artifacts=list(screens.values()),
    )
