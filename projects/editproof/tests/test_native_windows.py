"""No test in this module takes focus, reads screen pixels or injects input."""

import os
from subprocess import CalledProcessError

import pytest

from editproof import native_windows as nw
from editproof.evidence import digest, load_manifest, native_checks
from editproof.native import MANIFEST, initialize, record

PROJECT = "EditProof-QA-123ABC"
VERSION = "11.4.2.14459"


@pytest.fixture()
def trial(tmp_path):
    (tmp_path / "editproof-sample.mp4").write_bytes(b"source")
    (tmp_path / "editproof.srt").write_bytes(b"captions")
    initialize(tmp_path, VERSION, PROJECT)
    return tmp_path


def event(directory, step, **kwargs):
    options = dict(project=PROJECT, step=step, status="pass", message="test only", witnessed=True)
    return record(directory, **(options | kwargs))


def test_artifact_binding_and_observer_ownership(trial):
    path = trial / "isolated.png"
    path.write_bytes(b"\x89PNG\r\n\x1a\ntest")
    for changes in (
        {"artifact": "../isolated.png"},
        {"project": "EditProof-Other"},
        {"witnessed": False},
        {"step": "saved"},
        {"status": "invalid"},
        {"message": ""},
    ):
        with pytest.raises(ValueError):
            action = dict(step="opened") | changes
            event(trial, **action)
    assert load_manifest(trial / MANIFEST)["steps"] == []
    data = event(trial, "opened", artifact=path.name)
    assert data["steps"][0]["artifact_sha256"] == digest(path)
    assert data["inputs"]["editproof.srt"] == digest(trial / "editproof.srt")
    with pytest.raises(FileExistsError):
        initialize(trial, VERSION, PROJECT)
    with pytest.raises(ValueError):
        event(trial, "opened")


def test_partial_run_cannot_be_relabelled(trial):
    manifest = event(trial, "opened", status="unknown", witnessed=False)
    assert manifest["steps"][0]["status"] == "unknown"
    assert any(r["status"] == "unknown" for r in native_checks(manifest, None))
    with pytest.raises(ValueError):
        event(trial, "edited")


def test_never_reuse_an_old_export(tmp_path):
    (tmp_path / "original.mp4").write_bytes(b"old")
    with pytest.raises(ValueError):
        initialize(tmp_path, VERSION, PROJECT)
    assert not (tmp_path / MANIFEST).exists()


def test_region_limits():
    rect = (-8, -8, 2568, 1408)
    assert nw._screen_box(rect, [1160, 10, 156, 32], title=True) == (1152, 2, 1308, 34)
    for bad in (
        (-1, 8, 100, 30),
        (1, 5, 481, 32),
        (1, 0, 100, 81),
        (2500, 0, 100, 30),
        (45, 88, 80, 30),
    ):
        with pytest.raises(ValueError):
            nw._screen_box(rect, bad, title=True)


def test_mismatched_record_rejected_before_probing_the_desktop(trial, monkeypatch):
    monkeypatch.setattr(nw, "_editor", lambda: pytest.fail("unexpected desktop access"))
    with pytest.raises(ValueError):
        nw.capture(trial, "EditProof-Wrong", "opened", (0, 0, 100, 30), (0, 100, 100, 30))
    with pytest.raises(ValueError):
        nw.capture(trial, PROJECT, "reopened", (0, 0, 100, 30), (0, 100, 100, 30))


def test_capture_requires_exact_ocr_and_stable_foreground(trial, monkeypatch):
    pytest.importorskip("PIL")
    from PIL import Image
    from types import SimpleNamespace

    monkeypatch.setattr(nw, "os", SimpleNamespace(name="nt"))
    monkeypatch.setattr(
        nw,
        "ctypes",
        SimpleNamespace(windll=SimpleNamespace(user32=SimpleNamespace(SetProcessDPIAware=lambda: None))),
    )
    editor = (10, 100, 1.1, VERSION, (0, 0, 1200, 900))
    monkeypatch.setattr(nw, "_editor", lambda: editor)
    title = Image.new("RGB", (130, 30), "red")
    caption = Image.new("RGB", (90, 22), "white")
    args = (trial, PROJECT, "opened", (520, 0, 130, 30), (400, 600, 90, 22))
    monkeypatch.setattr(nw, "_read", lambda _, r: title if r[1] == 0 else caption)
    monkeypatch.setattr(nw, "_recognizes", lambda patch, word: word == PROJECT)
    with pytest.raises(ValueError, match="字幕"):
        nw.capture(*args)
    assert not list(trial.glob("*.png"))
    monkeypatch.setattr(nw, "_recognizes", lambda patch, word: word in (PROJECT, "PRICE 120"))
    states = iter([editor, None])
    monkeypatch.setattr(nw, "_editor", lambda: next(states))
    with pytest.raises(ValueError, match="窗口"):
        nw.capture(*args)
    assert not list(trial.glob("*.png"))
    monkeypatch.setattr(nw, "_editor", lambda: editor)
    evidence = nw.capture(*args)
    assert evidence["matched"] == "PRICE 120"
    with Image.open(trial / evidence["artifact"]) as saved:
        assert saved.size == (130, 56)
    assert load_manifest(trial / MANIFEST)["steps"] == []
    with pytest.raises(FileExistsError):
        nw.capture(*args)


@pytest.mark.skipif(os.name != "nt", reason="Requires Windows offline OCR")
def test_live_windows_ocr_matches_only_the_expected_line(monkeypatch):
    """Run the actual Windows OCR adapter on pixels made entirely in memory."""
    from PIL import Image
    import cv2
    import numpy as np

    monkeypatch.setattr(nw, "_editor", lambda: pytest.fail("unexpected desktop access"))
    sample = np.full((40, 210), 25, np.uint8)
    cv2.putText(sample, "PRICE 120", (8, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.75, 251, 2, cv2.LINE_AA)
    text = Image.fromarray(sample)
    try:
        assert nw._recognizes(text, "PRICE 120")
        assert not nw._recognizes(text, "PRICE 980")
    except CalledProcessError as exc:
        if "Missing OCR language pack" in str(exc.stderr):
            pytest.skip("English OCR language pack unavailable")
        raise


@pytest.mark.skipif(os.name != "nt", reason="Requires Windows GDI")
def test_native_crop_only_reads_the_specified_pixels_from_an_in_memory_surface(monkeypatch):
    import win32gui as g

    dc = g.CreateCompatibleDC(0)
    bitmap = g.CreateBitmap(50, 40, 1, 32, None)
    old = g.SelectObject(dc, bitmap)
    try:
        g.SetPixel(dc, 12, 11, 0x112233)
        seen = []
        monkeypatch.setattr(nw, "_visible", lambda *a: seen.append(a))
        monkeypatch.setattr(g, "GetWindowDC", lambda handle: dc)
        monkeypatch.setattr(g, "ReleaseDC", lambda handle, value: None)
        editor = (42, 0, 0, VERSION, (100, 200, 150, 240))
        box = (110, 209, 130, 224)
        img = nw._read(editor, box)
        assert img.size == (20, 15)
        assert img.getpixel((2, 2)) == (0x33, 0x22, 0x11)
        assert seen == [(editor, box), (editor, box)]
    finally:
        g.SelectObject(dc, old)
        g.DeleteObject(bitmap)
        g.DeleteDC(dc)
