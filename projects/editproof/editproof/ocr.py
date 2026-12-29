"""Use Windows' installed offline OCR. Never send frames to an online API."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unicodedata

import cv2


def normalize(text: str) -> str:
    return "".join(unicodedata.normalize("NFKC", text).casefold().split())


def detect(lines, expected):
    """Full-line match, including punctuation; 12 is not evidence for 120."""
    goal = normalize(expected)
    return bool(goal) and any(normalize(line) == goal for line in lines)


def recognize(folder: Path, locale: str) -> dict[str, list[str]]:
    if os.name != "nt":
        raise OSError("Windows OCR unavailable")
    exe = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    proc = subprocess.run(
        [
            str(exe),
            "-NoProfile",
            "-NonInteractive",
            "-File",
            str(Path(__file__).with_name("winocr.ps1")),
            "-InputDir",
            str(folder.resolve()),
            "-Locale",
            locale,
        ],
        capture_output=True,
        timeout=45,
        creationflags=subprocess.CREATE_NO_WINDOW,
        check=True,
        encoding="utf-8",
        errors="replace",
    )
    return {r["key"]: r["lines"] for r in json.loads(proc.stdout.lstrip("\ufeff"))}


def _prepare(video, directory, prefix, roi, start, end):
    cap = cv2.VideoCapture(str(video), cv2.CAP_FFMPEG)
    try:
        if not cap.isOpened():
            raise ValueError("无法读取视频")
        for n, ratio in enumerate((0.25, 0.5, 0.75)):
            when = start + (end - start) * ratio
            cap.set(cv2.CAP_PROP_POS_MSEC, when * 1000)
            ok, frame = cap.read()
            if not ok:
                raise ValueError("无法读取目标时段")
            h, w = frame.shape[:2]
            x, y, u, v = roi
            crop = frame[int(h * y) : int(h * v), int(w * x) : int(w * u)]
            if not crop.size:
                raise ValueError("字幕区无效")
            gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
            factor = min(2, 2000 / max(gray.shape))
            gray = cv2.resize(gray, None, fx=factor, fy=factor, interpolation=cv2.INTER_CUBIC)
            # Dark text on white also helps the built-in recognizer with outline captions.
            mask = cv2.threshold(gray, 186, 255, cv2.THRESH_BINARY_INV)[1]
            for i, image in enumerate([gray, mask]):
                encoded, buf = cv2.imencode(".png", image)
                if not encoded:
                    raise ValueError("无法提取字幕图像")
                (directory / f"{prefix}{n}_{i}.png").write_bytes(buf.tobytes())
    finally:
        cap.release()


def text_check(
    before: Path, after: Path, *, start: float, end: float, roi, old_text: str, new_text: str
):
    row = {
        "id": "ocr.caption",
        "label": "字幕内容识别",
        "status": "unknown",
        "message": "未得到可复核的识别结果。请对照样帧检查文字。",
    }
    if not normalize(old_text) or not normalize(new_text) or normalize(old_text) == normalize(new_text):
        row["message"] = "需要提供不同的原字幕和目标字幕。"
        return row
    locale = "zh-CN" if re.search("[\u3400-\u9fff]", old_text + new_text) else "en-US"
    try:
        with tempfile.TemporaryDirectory(prefix="editproof-ocr-") as tmp:
            folder = Path(tmp)
            _prepare(before, folder, "a", roi, start, end)
            _prepare(after, folder, "b", roi, start, end)
            result = recognize(folder, locale)
    except (OSError, subprocess.SubprocessError, ValueError, cv2.error, KeyError):
        row["message"] = "本机 OCR 或目标帧不可用。请核对系统语言包与字幕区域。"
        return row

    def votes(prefix, expected):
        return sum(
            any(detect(result.get(f"{prefix}{i}_{j}", []), expected) for j in range(2)) for i in range(3)
        )

    a, b = votes("a", old_text), votes("b", new_text)
    stale, early = votes("b", old_text), votes("a", new_text)
    row["metrics"] = {
        "before_matches": a,
        "after_matches": b,
        "old_after": stale,
        "new_before": early,
        "samples_each": 3,
        "locale": locale,
    }
    if a >= 2 and b >= 2 and stale == 0 and early == 0:
        row.update(
            status="pass", message=f"原字幕命中 {a}/3 帧，新字幕命中 {b}/3 帧，没有检出新旧字幕混留。"
        )
    elif stale >= 2 and a >= 2:
        row.update(status="fail", message=f"修改后仍在 {stale}/3 帧中识别到原字幕。")
    else:
        row.update(message=f"原字幕命中 {a}/3 帧，新字幕命中 {b}/3 帧。OCR 证据不足，请核对画面。")
    return row
