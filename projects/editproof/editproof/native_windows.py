"""Narrow Win32 observation adapter. Never changes focus or sends keystrokes."""

from __future__ import annotations

import ctypes
import os
import tempfile
from pathlib import Path

from .evidence import load_manifest
from .native import MANIFEST, next_step, _safe


def _win32():
    if os.name != "nt":
        raise OSError("原生窗口检查仅支持 Windows")
    try:
        import psutil
        import win32gui
        import win32process
    except ImportError as exc:
        raise OSError("原生检查需要 psutil 与 pywin32") from exc
    return win32gui, win32process, psutil


def _editor():
    g, proc, ps = _win32()
    handle = g.GetForegroundWindow()
    if (
        not handle
        or not g.IsWindowVisible(handle)
        or not g.IsWindowEnabled(handle)
        or g.IsIconic(handle)
    ):
        return None
    if g.GetClassName(handle) != "Qt622QWindowIcon" or g.GetWindowText(handle) != "剪映专业版":
        return None
    try:
        pid = proc.GetWindowThreadProcessId(handle)[1]
        app = ps.Process(pid)
        path = Path(app.exe())
        if path.name.lower() != "jianyingpro.exe":
            return None
        from pywinauto import Desktop

        window = Desktop(backend="uia").window(handle=handle).wrapper_object()
        if not window.class_name().startswith("MainWindow_QMLTYPE_"):
            return None
        return handle, pid, app.create_time(), path.parent.name, g.GetWindowRect(handle)
    except (ps.Error, RuntimeError):
        return None


def status():
    if os.name != "nt":
        return {"windows": False, "editor_foreground": False}
    ctypes.windll.user32.SetProcessDPIAware()
    editor = _editor()
    return {
        "windows": True,
        "editor_foreground": bool(editor),
        "version": editor[3] if editor else None,
        "size": [editor[4][2] - editor[4][0], editor[4][3] - editor[4][1]] if editor else None,
    }


def _screen_box(rect, box, title=False):
    """Use physical pixel coordinates relative to the full application window."""
    left, top, right, bottom = rect
    x, y, width, height = box
    if not (
        0 <= x
        and 0 <= y
        and 16 <= width <= 480
        and 10 <= height <= 80
        and left + x + width <= right
        and top + y + height <= bottom
        and (not title or y + height <= 100)
    ):
        raise ValueError("核验框必须在剪映窗口内，尺寸限 16×10 至 480×80，标题框须在顶部 100 像素内")
    return left + x, top + y, left + x + width, top + y + height


def _visible(editor, box):
    g, _, _ = _win32()
    handle = editor[0]
    if (
        g.GetForegroundWindow() != handle
        or not g.IsWindowEnabled(handle)
        or g.GetWindowRect(handle) != editor[4]
    ):
        raise ValueError("剪映失焦或窗口发生移动，停止取证")
    left, top, right, bottom = box
    if not (
        0 <= left < right <= ctypes.windll.user32.GetSystemMetrics(0)
        and 0 <= top < bottom <= ctypes.windll.user32.GetSystemMetrics(1)
    ):
        raise ValueError("请将剪映核验区域完整显示在主屏幕上")
    # Reject other windows covering any part of the requested region.
    other = g.GetWindow(handle, 3)  # GW_HWNDPREV
    for _ in range(512):
        if not other:
            return
        if g.IsWindowVisible(other) and not g.IsIconic(other):
            l, t, r, b = g.GetWindowRect(other)
            if max(left, l) < min(right, r) and max(top, t) < min(bottom, b):
                raise ValueError("核验区域上方有其他窗口，请移开遮挡后重试")
        other = g.GetWindow(other, 3)
    raise ValueError("无法确认窗口遮挡情况")


def _read(editor, box):
    from PIL import Image
    import win32con

    g, _, _ = _win32()
    _visible(editor, box)
    # Copy only the requested pixels from this window, not the virtual desktop.
    left, top, right, bottom = box
    offset = (left - editor[4][0], top - editor[4][1])
    size = (right - left, bottom - top)
    handle = editor[0]
    dc = g.GetWindowDC(handle)
    target = bitmap = None
    try:
        target = g.CreateCompatibleDC(dc)
        bitmap = g.CreateCompatibleBitmap(dc, *size)
        old = g.SelectObject(target, bitmap)
        g.BitBlt(target, 0, 0, *size, dc, *offset, win32con.SRCCOPY)
        g.SelectObject(target, old)
        pixels = ctypes.create_string_buffer(size[0] * size[1] * 4)
        if ctypes.windll.gdi32.GetBitmapBits(ctypes.c_void_p(int(bitmap)), len(pixels), pixels) != len(
            pixels
        ):
            raise ValueError("无法读取指定窗口的 32 位像素")
        patch = Image.frombytes("RGB", size, pixels.raw, "raw", "BGRX")
    finally:
        if target is not None:
            g.DeleteDC(target)
        if bitmap is not None:
            g.DeleteObject(bitmap)
        g.ReleaseDC(handle, dc)
    _visible(editor, box)
    return patch


def _recognizes(image, expected):
    import cv2
    import numpy as np
    from .ocr import detect, recognize

    with tempfile.TemporaryDirectory(prefix="editproof-title-") as tmp:
        folder = Path(tmp)
        gray = cv2.cvtColor(np.asarray(image.convert("RGB")), cv2.COLOR_RGB2GRAY)
        for scale in (4, 6):
            zoom = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
            mask = cv2.threshold(zoom, 140, 255, cv2.THRESH_BINARY_INV)[1]
            for mode, patch in [("gray", zoom), ("contrast", mask)]:
                (folder / f"{mode}-{scale}.png").write_bytes(cv2.imencode(".png", patch)[1].tobytes())
        lines = recognize(folder, "en-US")
        return all(
            any(detect(lines.get(f"{mode}-{scale}", ()), expected) for mode in ("gray", "contrast"))
            for scale in (4, 6)
        )


def capture(folder: Path, project: str, step: str, title_box, caption_box):
    """Capture just two tiny independently checked text snippets, never the desktop."""
    from PIL import Image, ImageChops

    data = load_manifest(_safe(_safe(folder) / MANIFEST))
    if (
        data["project"] != project
        or step != next_step(data)
        or step not in ("opened", "edited", "reopened")
    ):
        raise ValueError("当前步骤、测试工程或现场记录不匹配")
    if os.name != "nt":
        raise OSError("原生窗口检查仅支持 Windows")
    ctypes.windll.user32.SetProcessDPIAware()
    editor = _editor()
    if not editor or editor[3] != data["version"]:
        raise ValueError("前台不是符合版本的剪映编辑器")
    top = _screen_box(editor[4], title_box, title=True)
    target = _screen_box(editor[4], caption_box)
    if target[1] < top[3]:
        raise ValueError("字幕框应在标题下方")
    title = _read(editor, top)
    if not _recognizes(title, project):
        raise ValueError("未识别出准确的专属工程名，未保存截图")
    if editor != _editor():
        raise ValueError("剪映窗口已变化")
    caption = _read(editor, target)
    expected = "PRICE 120" if step == "opened" else "PRICE 980"
    if not _recognizes(caption, expected):
        raise ValueError("未确认字幕内容，请检查所选文本和核验框")
    if (
        editor != _editor()
        or ImageChops.difference(title, _read(editor, top)).getbbox()
        or ImageChops.difference(caption, _read(editor, target)).getbbox()
    ):
        raise ValueError("核验区域已改变，请将光标移出文本框后重试")
    picture = Image.new("RGB", (max(title.width, caption.width), title.height + caption.height + 4))
    picture.paste(title)
    picture.paste(caption, (0, title.height + 4))
    name = step + "-ocr.png"
    with _safe(folder / name).open("xb") as output:
        picture.save(output, format="PNG")
    return {"artifact": name, "step": step, "project": project, "matched": expected}
