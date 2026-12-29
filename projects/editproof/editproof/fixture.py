"""Deterministic moving test target. No fonts, text or external assets in the source."""

from pathlib import Path
from functools import lru_cache
import math
import subprocess
import tempfile
import wave

import cv2
import imageio_ffmpeg
import numpy as np

W, H, FPS = 1280, 720, 30


def _cue(price: int) -> str:
    return "\n".join(
        f"{i + 1}\n00:00:0{2 * i},200 --> 00:00:0{2 * i + 1},800\n{label}\n"
        for i, label in enumerate(("EDITPROOF", f"PRICE {price}", "END CARD"))
    )


@lru_cache(maxsize=3)
def _grid(bg):
    canvas = np.full((H, W, 3), bg, np.uint8)
    grid = tuple(c + 16 for c in bg)
    aa = cv2.LINE_AA
    white = (248, 244, 237)
    for x in range(80, W, 40):
        for y in range(80, H, 40):
            cv2.circle(canvas, (x, y), 1, grid, -1, aa)
    # Stationary registration crosshairs and fixed grid.
    for x in (62, W - 62):
        for y in (56, H - 56):
            cv2.line(canvas, (x - 12, y), (x + 12, y), white, 2, aa)
            cv2.line(canvas, (x, y - 12), (x, y + 12), white, 2, aa)
    cv2.line(canvas, (108, 56), (1172, 56), grid, 2, aa)
    return canvas


def _frame(index: int) -> np.ndarray:
    scene, step = divmod(index, 60)
    accent = [(228, 212, 96), (80, 151, 255), (136, 221, 144)][scene]
    bg = [(47, 31, 13), (38, 24, 40), (40, 38, 15)][scene]
    canvas = _grid(bg).copy()
    grid = tuple(c + 16 for c in bg)
    aa = cv2.LINE_AA
    white = (248, 244, 237)
    # Moving scan marker and binary frame counter.
    cv2.circle(canvas, (108 + step * 18, 56), 8, accent, -1, aa)
    for bit in range(8):
        # Leave the bottom center clear for the default Jianying SRT position.
        x = 123 + bit * 22
        cv2.rectangle(canvas, (x, 654), (x + 19, 668), accent if (index + 1) & (1 << bit) else grid, -1)
    center = (640, 288)
    phase = step * math.tau / 60
    for j in range(60):
        theta = j * math.tau / 60

        def point(radius):
            return (640 + round(radius * math.sin(theta)), 288 - round(radius * math.cos(theta)))

        cv2.line(
            canvas, point(160 if j % 5 == 0 else 169), point(175), white if j % 5 == 0 else grid, 2, aa
        )
    cv2.circle(canvas, center, 140, grid, 2, aa)
    cv2.ellipse(canvas, center, (140, 140), -90, 0, 6 * step, accent, 5, aa)
    sides = [3, 4, 6][scene]
    vertices = np.array(
        [
            (
                640 + round(104 * math.sin(phase + i * math.tau / sides)),
                288 - round(104 * math.cos(phase + i * math.tau / sides)),
            )
            for i in range(sides)
        ],
        np.int32,
    )
    cv2.fillConvexPoly(canvas, vertices, accent, aa)
    cv2.circle(canvas, center, 23, bg, -1, aa)
    cv2.circle(
        canvas,
        (640 + round(140 * math.sin(phase)), 288 - round(140 * math.cos(phase))),
        11,
        white,
        -1,
        aa,
    )
    for side in (-1, 1):
        for j in range(11):
            x = 640 + side * (262 + j * 22)
            length = 12 + round(65 * (1 + math.cos(j * 0.44 - phase)) / 2)
            cv2.line(canvas, (x, 288 - length), (x, 288 + length), accent, 6, aa)
    return canvas


def _tones(path: Path):
    """Three isolated, identical calibration pulses, not a melody."""
    rate = 48000
    samples = np.zeros(6 * rate, dtype="<i2")
    t = np.arange(rate // 10) / rate
    pulse = 5600 * np.hanning(len(t)) * np.sin(math.tau * 880 * t)
    for start in (0.6, 2.65, 4.7):
        offset = round(start * rate)
        samples[offset : offset + len(t)] = pulse.astype("<i2")
    with wave.open(str(path), "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", ""))
        wav.writeframes(samples.tobytes())


def _encode(path: Path, audio: Path, price=None):
    args = [
        imageio_ffmpeg.get_ffmpeg_exe(),
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{W}x{H}",
        "-r",
        str(FPS),
        "-i",
        "pipe:0",
        "-i",
        str(audio),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "14",
        "-threads",
        "3",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-movflags",
        "+faststart",
        str(path),
    ]
    with subprocess.Popen(
        args, stdin=subprocess.PIPE, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
    ) as proc:
        try:
            for i in range(6 * FPS):
                frame = _frame(i)
                if price is not None and 6 <= i % 60 < 54:
                    label = ["EDITPROOF", f"PRICE {price}", "END CARD"][i // 60]
                    font, scale, thickness = cv2.FONT_HERSHEY_DUPLEX, 2, 4
                    width = cv2.getTextSize(label, font, scale, thickness)[0][0]
                    cv2.putText(
                        frame,
                        label,
                        ((W - width) // 2, 575),
                        font,
                        scale,
                        (250, 250, 250),
                        thickness,
                        cv2.LINE_AA,
                    )
                proc.stdin.write(memoryview(frame))
        finally:
            proc.stdin.close()
        if proc.wait():
            raise RuntimeError("无法编码校验视频")


def make_native(directory: Path):
    """Prepare the clean source and a separate, editable subtitle track once."""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    clip, captions = directory / "editproof-sample.mp4", directory / "editproof.srt"
    if clip.exists() or captions.exists():
        raise FileExistsError("已有剪映源文件，拒绝覆盖")
    with tempfile.TemporaryDirectory(dir=directory) as temp:
        wav = Path(temp) / "signal.wav"
        _tones(wav)
        _encode(clip, wav)
    captions.write_text(_cue(120), encoding="utf-8", newline="\r\n")
    return clip, captions


def make_fixture(directory: Path) -> dict[str, Path]:
    """Generate synthetic controls only. None of these is a native Jianying export."""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    paths = {
        key: directory / name
        for key, name in {
            "clean": "clean.mp4",
            "before_srt": "before.srt",
            "after_srt": "after.srt",
            "before": "control-before.mp4",
            "after": "control-after.mp4",
        }.items()
    }
    with tempfile.TemporaryDirectory(dir=directory) as temp:
        signal = Path(temp) / "signal.wav"
        _tones(signal)
        _encode(paths["clean"], signal)
        for key, price in [("before", 120), ("after", 980)]:
            paths[key + "_srt"].write_text(_cue(price), encoding="utf-8", newline="\r\n")
            _encode(paths[key], signal, price)
    return paths
