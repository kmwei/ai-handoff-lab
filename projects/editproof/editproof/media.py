"""Local A/B export checks. A regional pixel change never establishes text identity."""

from functools import lru_cache
import math
from pathlib import Path
import subprocess

import cv2
import imageio_ffmpeg
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps


def _check(key, label, status, message, **metrics):
    return dict(id="media." + key, label=label, status=status, message=message, metrics=metrics)


def _metadata(cap):
    if not cap.isOpened():
        raise ValueError("无法打开视频")
    width, height, frames = [
        int(cap.get(k))
        for k in (cv2.CAP_PROP_FRAME_WIDTH, cv2.CAP_PROP_FRAME_HEIGHT, cv2.CAP_PROP_FRAME_COUNT)
    ]
    fps = float(cap.get(cv2.CAP_PROP_FPS))
    if min(width, height, frames) < 1 or not 0.1 < fps <= 480:
        raise ValueError("视频帧率或尺寸无效")
    return dict(
        width=width, height=height, frames=frames, fps=round(fps, 6), duration=round(frames / fps, 6)
    )


def _read(cap, index, size):
    cursor = round(cap.get(cv2.CAP_PROP_POS_FRAMES))
    if index < cursor or index - cursor > 15:
        if not cap.set(cv2.CAP_PROP_POS_FRAMES, index):
            raise ValueError("无法定位视频帧")
    else:
        for _ in range(index - cursor):
            if not cap.grab():
                raise ValueError("无法跳至指定帧")
    ok, frame = cap.read()
    if not ok:
        raise ValueError("视频帧解码失败")
    return cv2.resize(frame, size, interpolation=cv2.INTER_AREA)


def _samples(meta, duration, start, end, budget):
    # Uniform stride for motion checks, plus denser probes in the expected
    # edit window if a long video would otherwise miss it.
    fps = meta["fps"]
    n = min(meta["frames"], int(round(duration * fps)))
    if n <= budget:
        return list(range(n)), 1
    stride = math.ceil(n / (budget - 21))
    base = set(range(0, n, stride))
    base.add(n - 1)
    base.update(int(i) for i in np.linspace(start * fps, end * fps, 20) if 0 <= i < n)
    return sorted(base), stride


def _delta(a, b):
    channels = cv2.split(cv2.absdiff(a, b))
    return cv2.max(cv2.max(channels[0], channels[1]), channels[2])


def _inspect_frames(caps, metas, start, end, roi, threshold, budget):
    before, after = metas
    fps = before["fps"]
    scale = 1 / max(1, math.ceil(before["width"] / 720), math.ceil(before["height"] / 540))
    width, height = [round(before[k] * scale) for k in ("width", "height")]
    if min(width, height) < 32:
        raise ValueError("画幅过小，无法可靠比较")
    x1, y1, x2, y2 = [round(v * d) for v, d in zip(roi, [width, height, width, height])]
    if min(x2 - x1, y2 - y1) < 3:
        raise ValueError("字幕范围过小")
    area = width * height
    region = np.s_[y1:y2, x1:x2]
    region_size = (x2 - x1) * (y2 - y1)
    sample_frames, stride = _samples(
        before, min(before["duration"], after["duration"]), start, end, budget
    )
    frames = []
    signatures = [[], []]
    activity = np.zeros((height, width), np.uint16)
    overreach = np.zeros_like(activity)
    pad = 1.01 / min(fps, after["fps"])
    for index in sample_frames:
        t = index / fps
        pair = []
        indexes = (index, min(after["frames"] - 1, round(t * after["fps"])))
        for k, cap in enumerate(caps):
            frame = _read(cap, indexes[k], (width, height))
            pair.append(cv2.GaussianBlur(frame, (3, 3), 0.65))
            if index % stride == 0:
                # Mask the whole subtitle region, even outside the edit, so a
                # changed caption cannot manufacture motion or a timing offset.
                gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                gray[region] = 0
                signatures[k].append(cv2.resize(gray, (120, 68), interpolation=cv2.INTER_AREA))
        delta = _delta(*pair)
        signal = delta >= threshold
        expected = start + pad <= t < end - pad
        allow = start - pad <= t < end + pad
        inside = int(np.count_nonzero(signal[region]))
        if expected:
            activity[region] += signal[region]
        if allow:
            signal[region] = False
            delta[region] = 0
        overreach += signal
        outside = int(np.count_nonzero(signal))
        protected = area - (region_size if allow else 0)
        frames.append(
            dict(
                time=round(t, 5),
                index=index,
                expected=expected,
                allow=allow,
                inside=round(inside / region_size, 7),
                outside=round(outside / area, 7),
                protected_mae=round(float(delta.sum()) / max(1, protected), 4),
            )
        )
    if not frames:
        raise ValueError("没有可比较的帧")
    target = [sample for sample in frames if sample["expected"]]
    cut = max(8, round(region_size * 0.00012))
    positives = sum(f["inside"] * region_size >= cut - 0.05 for f in target)
    hit = positives / max(1, len(target))
    persistent = int(np.count_nonzero(activity >= max(1, len(target) * 0.60)))
    if len(target) < 3 or end > min(before["duration"], after["duration"]) + pad:
        status, message = "unknown", "目标时段不完整或可用帧不足，无法确认字幕区域变化。"
    elif hit >= 0.75 and persistent >= cut:
        status, message = "pass", "目标区域出现持续变化。像素检查不判断具体文字。"
    elif hit < 0.20:
        status, message = "fail", "目标区域几乎未改变，请检查字幕是否已修改并导出。"
    else:
        status, message = "warn", "目标变化短暂或位置不稳定，请核对字幕时间和位置。"
    checks = [
        _check(
            "region",
            "目标区域变化",
            status,
            message,
            samples=len(target),
            changed=positives,
            fraction=round(hit, 4),
            persistent_pixels=persistent,
            pixel_floor=cut,
        )
    ]

    peak = max(s["outside"] for s in frames)
    max_mae = max(s["protected_mae"] for s in frames)
    suspicious = [s for s in frames if s["outside"] >= 0.0005 or s["protected_mae"] >= 5]
    stable = int(np.count_nonzero(overreach >= max(2, len(frames) * 0.20)))
    worst = max(frames, key=lambda f: f["outside"] + f["protected_mae"] / 1000)
    if len(suspicious) >= 2 or peak > 0.005 or stable >= max(12, round(area * 0.00006)):
        status = "fail"
        message = f"在 {worst['time']:.3f} 秒附近检测到授权范围外的变化，请核对画面和字幕。"
    elif suspicious or max_mae > 2.5 or peak > 0.00025:
        status = "warn"
        message = f"在 {worst['time']:.3f} 秒附近发现少量差异，可能来自重编码。"
    else:
        status, message = "pass", "抽检帧中，其他时段和画面区域的差异均在容差内。"
    checks.append(
        _check(
            "outside",
            "非目标画面保护",
            status,
            message,
            samples=len(frames),
            suspicious=len(suspicious),
            peak_fraction=peak,
            peak_mae=max_mae,
            worst_time=worst["time"],
            persistent_pixels=stable,
        )
    )
    if stride > 1:
        checks.append(
            _check(
                "coverage",
                "抽样范围",
                "warn",
                "长视频采用间隔抽样，短时变化可能漏检。",
                stride=stride,
                samples=len(frames),
            )
        )
    checks.extend(_motion(signatures, stride / fps))
    return checks, frames, (width, height)


def _motion(signatures, interval):
    a, b = [np.stack(seq).reshape(len(seq), -1) for seq in signatures]

    def distances(x, y):
        return cv2.absdiff(x, y).mean(axis=1)

    if len(a) < 6 or interval > 0.15:
        movement = np.array([])
    else:
        movement = distances(a[:-1], a[1:])
    if np.count_nonzero(movement > 0.40) < 3:
        return [
            _check(k, label, "unknown", "受保护区域可见运动不足，无法可靠判断。")
            for k, label in (("drift", "画面同步"), ("freeze", "新增卡帧"))
        ]
    max_lag = min(round(0.40 / interval), len(a) // 4, 15)

    # Compare the same base frames at every lag. A positive lag means B is late.
    def cost(lag):
        start, stop = max_lag, len(a) - max_lag
        return float(distances(a[start:stop], b[start + lag : stop + lag]).mean())

    costs = {lag: cost(lag) for lag in range(-max_lag, max_lag + 1)}
    best = min(costs, key=lambda lag: (costs[lag], abs(lag)))
    delayed = bool(best and costs[0] > 0.4 and costs[best] < 0.55 * costs[0])
    status, message = "pass", "运动轨迹未显示明显的整体偏移。"
    if delayed:
        status, message = "fail", f"运动轨迹显示 B 相对 A 偏移约 {best * interval:+.3f} 秒。"
    elif costs[0] > 2:
        status, message = "warn", "参考画面变化较大，无法排除时间偏移。"
    drift = _check(
        "drift",
        "画面同步",
        status,
        message,
        offset_seconds=round(best * interval, 5) if delayed else 0,
        aligned_mae=round(costs[0], 4),
        best_mae=round(costs[best], 4),
    )
    after_motion = distances(b[:-1], b[1:])
    run = longest = endpoint = 0
    for i, static in enumerate(
        (movement > 0.4) & (after_motion < 0.28) & (after_motion < movement * 0.25)
    ):
        run = run + 1 if static else 0
        if run > longest:
            longest, endpoint = run, i + 1
    seconds = round(longest * interval, 4)
    frozen = seconds >= 0.20
    message = (
        f"B 出现约 {seconds:.2f} 秒的新增停帧。"
        if frozen
        else "在参考画面运动期间未检出连续 0.20 秒的新增停帧。"
    )
    freeze = _check(
        "freeze",
        "新增卡帧",
        "fail" if frozen else "pass",
        message,
        seconds=seconds,
        start=round((endpoint - longest) * interval, 4),
    )
    return [drift, freeze]


def _pcm(path):
    args = [
        imageio_ffmpeg.get_ffmpeg_exe(),
        "-nostdin",
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        str(Path(path).resolve()),
        "-map",
        "0:a:0",
        "-vn",
        "-t",
        "600",
        "-ac",
        "1",
        "-ar",
        "8000",
        "-f",
        "f32le",
        "pipe:1",
    ]
    result = subprocess.run(
        args, capture_output=True, timeout=60, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)
    )
    if result.returncode:
        if b"matches no streams" in result.stderr:
            return None
        raise ValueError("音轨解码失败")
    data = np.frombuffer(result.stdout, dtype="<f4")
    if not data.size or not np.isfinite(data).all():
        raise ValueError("音轨采样数据无效")
    return data


def _audio(before, after, duration):
    def result(status, message, **metrics):
        return _check("audio", "音轨保留", status, message, **metrics)

    try:
        a, b = _pcm(before), _pcm(after)
    except (ValueError, OSError, subprocess.SubprocessError):
        return result("unknown", "音轨无法可靠解码。")
    if a is None and b is None:
        return result("unknown", "两份视频都没有音轨，无可比音频。")
    if a is None or b is None:
        return result("fail", "B 丢失了音轨。" if b is None else "B 新增了音轨。")
    if abs(len(a) - len(b)) > 800:
        return result(
            "fail", "两份音轨的时长相差超过 0.1 秒。", delta=round((len(b) - len(a)) / 8000, 4)
        )
    n = min(len(a), len(b))
    a, b = a[:n], b[:n]

    def rms(x):
        return float(np.sqrt(np.mean(x**2)))

    ar, br = rms(a), rms(b)
    if max(ar, br) < 0.0001:
        return result("unknown", "两份音轨均接近静音，无法核对内容。")
    if min(ar, br) < 0.0001 or n < 800:
        return result("fail", "一份音轨接近静音或过短。")
    gain = 20 * math.log10(br / ar)
    # The waveform catches a frequency change even if the loudness envelope
    # is identical. Allow a few samples of decoder rounding at packet starts.
    wave = float(cv2.matchTemplate(b.reshape(1, -1), a[4:-4].reshape(1, -1), cv2.TM_CCORR_NORMED).max())

    def envelope(pcm):
        return np.sqrt((pcm[: n // 80 * 80].reshape(-1, 80) ** 2).mean(axis=1))

    ea, eb = envelope(a), envelope(b)
    shape = float(np.dot(ea, eb) / max(np.linalg.norm(ea) * np.linalg.norm(eb), 1e-9))
    if abs(gain) > 3 or shape < 0.90 or wave < 0.70:
        status, message = "fail", "检测到音量、波形或声音位置明显变化。"
    elif duration > 600 or abs(gain) > 1 or shape < 0.97 or wave < 0.92:
        status, message = "warn", "音频有轻微差异或超过十分钟的检查上限，请复听。"
    else:
        status, message = "pass", "音轨时长、整体音量和单声道波形在容差内。"
    return result(
        status,
        message,
        gain_db=round(gain, 3),
        waveform=round(wave, 5),
        envelope=round(shape, 5),
        seconds=round(n / 8000, 4),
    )


# Evidence is composed from matched frame pairs. Never rescale one crop
# differently from its counterpart or put labels over a changed glyph.
_BG, _PANEL, _WHITE = "#0e1621", "#172231", "#f2f6f7"
_MINT, _ORANGE, _MUTED = "#72f6c5", "#ffa26d", "#a4b6c9"


@lru_cache(maxsize=32)
def _font(size, bold):
    for name in ("segoeuib.ttf", "DejaVuSans-Bold.ttf") if bold else ("segoeui.ttf", "DejaVuSans.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default(size=size)


def _sheet(title, tag, height):
    canvas = Image.new("RGB", (1536, height), _BG)
    draw = ImageDraw.Draw(canvas)

    def text(x, y, label, size=23, color=_WHITE, bold=False, right=False):
        draw.text((x, y), label, font=_font(size, bold), fill=color, anchor="rt" if right else "lt")

    draw.rounded_rectangle((48, 41, 66, 59), radius=4, fill=_MINT)
    text(82, 42, "EDITPROOF    /    EXPORT QA", 19, _MINT, True)
    text(48, 82, title, 38, _WHITE, True)
    text(1488, 94, tag, 21, _MUTED, False, True)
    draw.line((48, 146, 1488, 146), fill="#304256", width=2)
    return canvas, draw, text


def _paste(canvas, image, x, y, w, h):
    copy = ImageOps.contain(image, (w, h), Image.Resampling.LANCZOS)
    canvas.paste(copy, (x + (w - copy.width) // 2, y + (h - copy.height) // 2))


def _pair_images(caps, metas, sample, roi, threshold):
    first, second = metas
    scale = min(1, 1920 / first["width"], 1440 / first["height"])
    size = (round(first["width"] * scale), round(first["height"] * scale))
    images = [
        _read(cap, index, size)
        for cap, index in zip(
            caps, (sample["index"], min(second["frames"] - 1, round(sample["time"] * second["fps"])))
        )
    ]
    delta = _delta(*[cv2.GaussianBlur(image, (5, 5), 1.1) for image in images])
    bound = tuple(round(v * d) for v, d in zip(roi, size * 2))
    mask = np.zeros_like(delta, dtype=bool)
    x1, y1, x2, y2 = bound
    if sample["allow"]:
        mask[y1:y2, x1:x2] = True
    overlay = np.full_like(images[0], (15, 24, 35))
    overlay[(delta >= threshold) & mask] = (114, 246, 197)
    overlay[(delta >= threshold) & ~mask] = (255, 162, 109)
    rendered = [Image.fromarray(cv2.cvtColor(image, cv2.COLOR_BGR2RGB)) for image in images]
    return [*rendered, Image.fromarray(overlay)], bound


def _detail_box(heatmap, bound):
    # Center a common crop on the changed area, leaving surrounding text.
    left, top, right, bottom = bound
    signal = np.asarray(heatmap)[top:bottom, left:right, 1] > 200
    x, y, w, h = cv2.boundingRect(signal.astype("uint8"))
    if not w:  # Keep an unchanged center caption visible on negative controls.
        x, y = (right - left) // 2, (bottom - top) // 2
    width = min(right - left, max(round((right - left) * 0.42), 2 * w, 4 * h))
    height = min(bottom - top, max(round(width / 2.11), 2 * h))
    center_x = left + x + w // 2
    if abs(center_x - (left + right) // 2) + w // 2 < width * 0.44:
        center_x = (left + right) // 2
    a = min(right - width, max(left, center_x - width // 2))
    b = min(bottom - height, max(top, top + y + (h - height) // 2))
    return a, b, a + width, b + height


def _evidence(output, caps, metas, roi, threshold, samples, start, end):
    def near(t):
        return min(samples, key=lambda s: abs(s["time"] - t))

    middle = near((start + end) / 2)
    worst = max(samples, key=lambda s: s["outside"] + s["protected_mae"] / 1000)
    rows = [near(start / 2), middle, near((end + samples[-1]["time"]) / 2)]
    if worst["outside"] > 0 or worst["protected_mae"] > 2.5:
        if worst not in rows:
            rows.append(worst)
    rows.sort(key=lambda s: s["time"])
    timeline, chart, caption = _sheet(
        "Timeline inspection",
        f"{len(samples)} frame pairs    /    {start:.3f} - {end:.3f} s",
        490 + 257 * len(rows),
    )
    x0, x1, y0, y1 = 48, 1488, 180, 283
    chart.rounded_rectangle((x0, y0, x1, y1), radius=8, fill=_PANEL)
    last = max(0.01, samples[-1]["time"])

    def position(sec):
        return x0 + round((x1 - x0) * min(1, sec / last))

    chart.rectangle((position(start), y0, position(end), y1), fill="#1c3d3e")
    peak = max(0.001, max(max(s["inside"], s["outside"]) for s in samples))
    for key, color in [("inside", _MINT), ("outside", _ORANGE)]:
        pts = [(position(s["time"]), y1 - round((y1 - y0 - 8) * s[key] / peak)) for s in samples]
        if len(pts) > 1:
            chart.line(pts, fill=color, width=3)
    caption(48, 306, "ROI change fraction", 19, _MINT, True)
    caption(280, 306, "Protected change fraction", 19, _ORANGE, True)
    caption(
        1488,
        306,
        f"Peak scale  {peak * 100:.3f}%    /    Shaded interval = requested edit",
        19,
        _MUTED,
        False,
        True,
    )
    for i, label in enumerate(("A    ORIGINAL", "B    REVISION", "PIXEL DIFFERENCE")):
        caption(220 + 428 * i, 370, label, 18, _MUTED, True)
    for i, sample in enumerate(rows):
        images, bound = _pair_images(caps, metas, sample, roi, threshold)
        y = 408 + 257 * i
        caption(48, y + 72, f"{sample['time']:.3f} s", 25, _WHITE, True)
        status = "EDIT" if sample["allow"] else "CONTROL"
        if sample is worst and sample["outside"] >= 0.0005:
            status = "REVIEW"
        caption(48, y + 118, status, 17, _ORANGE if status == "REVIEW" else _MUTED, True)
        for j, image in enumerate(images):
            _paste(timeline, image, 220 + 428 * j, y, 412, 232)
        if sample is middle:
            sheet, draw, label = _sheet(
                "Edit region", f"Frame {sample['index']}    /    {sample['time']:.3f} s", 1040
            )
            for j, name in enumerate(("A    ORIGINAL", "B    REVISION")):
                x = 48 + 732 * j
                label(x, 180, name, 19, _MUTED, True)
                annotated = images[j].copy()
                ImageDraw.Draw(annotated).rectangle(
                    tuple(min(p, d - 1) for p, d in zip(bound, annotated.size * 2)),
                    outline=_MINT,
                    width=max(2, annotated.width // 550),
                )
                _paste(sheet, annotated, x, 218, 708, 398)
            box = _detail_box(images[2], bound)
            for j, name in enumerate(("A    CROP", "B    CROP", "DIFFERENCE")):
                x = 48 + j * 486
                label(x, 656, name, 19, _MINT if j == 2 else _MUTED, True)
                draw.rounded_rectangle((x, 696, x + 468, 918), radius=6, fill=_PANEL)
                _paste(sheet, images[j].crop(box), x, 696, 468, 222)
            label(
                48,
                962,
                "Green marks the allowed region. A visual difference does not verify the words.",
                22,
                _MUTED,
            )
            sheet.save(output / "comparison.jpg", quality=94, subsampling=0)
    caption(
        48,
        414 + 257 * len(rows),
        "Green = inside allowed area and time. Orange = protected pixels. Images are illustrative.",
        20,
        _MUTED,
    )
    timeline.save(output / "timeline.jpg", quality=93, subsampling=0)
    return ["comparison.jpg", "timeline.jpg"]


def compare_exports(
    before: Path,
    after: Path,
    output: Path,
    *,
    start=2.2,
    end=3.8,
    roi=(0.0, 0.55, 1.0, 1.0),
    pixel_threshold=28,
    max_samples=900,
):
    """Compare local constant-frame-rate exports in presentation order.

    ROI is normalized (left, top, right, bottom). Sample times use zero-based
    frame positions. A positive region check alone does not confirm the text.
    """
    if not (0 <= start < end and math.isfinite(end)):
        raise ValueError("字幕时间必须满足 0 ≤ 开始 < 结束")
    if len(roi) != 4 or not (0 <= roi[0] < roi[2] <= 1 and 0 <= roi[1] < roi[3] <= 1):
        raise ValueError("字幕范围必须是归一化的左、上、右、下坐标")
    if (
        not isinstance(max_samples, int)
        or not 40 <= max_samples <= 3600
        or not 1 <= pixel_threshold <= 255
    ):
        raise ValueError("抽样上限须在 40 到 3600 之间，像素阈值须在 1 到 255 之间")
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    paths = [Path(p).resolve() for p in (before, after)]
    if any(not path.is_file() for path in paths):
        raise FileNotFoundError("找不到待比较的本地视频")
    caps = [cv2.VideoCapture(str(path), cv2.CAP_FFMPEG) for path in paths]
    checks = []
    result = dict(
        checks=checks,
        artifacts=[],
        samples=[],
        start=start,
        end=end,
        roi=list(roi),
        pixel_threshold=pixel_threshold,
    )
    try:
        metas = [_metadata(cap) for cap in caps]
        a, b = metas
        result.update(before=a, after=b)
        different = [key for key in ("width", "height", "frames") if a[key] != b[key]]
        if abs(a["fps"] - b["fps"]) > 0.001:
            different.append("fps")
        checks.append(
            _check(
                "metadata",
                "视频规格",
                "fail" if different else "pass",
                "导出尺寸、帧数或帧率发生变化。" if different else "两份视频尺寸、帧数和帧率一致。",
                differences=different,
                before=a,
                after=b,
            )
        )
        frame_checks, samples, size = _inspect_frames(
            caps, metas, start, end, roi, pixel_threshold, max_samples
        )
        checks.extend(frame_checks)
        result.update(samples=samples, analysis_size=list(size))
        checks.append(_audio(*paths, max(a["duration"], b["duration"])))
        result["artifacts"] = _evidence(output, caps, metas, roi, pixel_threshold, samples, start, end)
    except (ValueError, cv2.error, OverflowError) as error:
        checks.append(
            _check(
                "decode",
                "画面解码",
                "fail",
                str(error) if isinstance(error, ValueError) else "视频帧无法可靠解码。",
            )
        )
    finally:
        for cap in caps:
            cap.release()
    return result
