"""End-to-end with file-backed H.264/AAC controls, no native editing required."""

import json
from pathlib import Path
import subprocess

import cv2
import imageio_ffmpeg
from PIL import Image
import pytest

from editproof.fixture import make_fixture
from editproof.media import compare_exports


@pytest.fixture(scope="module")
def clips(tmp_path_factory):
    return make_fixture(tmp_path_factory.mktemp("中文 校验片"))


def _variant(tmp_path, source, *filters, audio=True):
    target = tmp_path / "altered.mp4"
    args = [
        imageio_ffmpeg.get_ffmpeg_exe(),
        "-nostdin",
        "-loglevel",
        "error",
        "-i",
        str(source),
        *filters,
        "-c:v",
        "libx264",
        "-threads",
        "2",
        "-preset",
        "veryfast",
        "-crf",
        "16",
    ]
    args += ["-c:a", "copy"] if audio else ["-an"]
    subprocess.run(
        [*args, str(target)],
        check=True,
        timeout=60,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return target


def _rows(report):
    json.dumps(report, allow_nan=False)
    return {item["id"].split(".")[1]: item for item in report["checks"]}


def test_control_content(clips):
    assert clips["before_srt"].read_text(encoding="utf-8").replace("PRICE 120", "PRICE 980") == clips[
        "after_srt"
    ].read_text(encoding="utf-8")
    cap = cv2.VideoCapture(str(clips["clean"]))
    try:
        assert cap.get(cv2.CAP_PROP_FRAME_COUNT) == 180
        assert cap.get(cv2.CAP_PROP_FPS) == 30
        for position in [30, 90, 150]:
            cap.set(cv2.CAP_PROP_POS_FRAMES, position)
            frame = cap.read()[1]
            assert frame.shape == (720, 1280, 3)
            assert frame[515:590, 360:920].max() < 130  # clean caption lane
    finally:
        cap.release()


def test_only_price_changes(clips, tmp_path):
    report = compare_exports(clips["before"], clips["after"], tmp_path)
    rows = _rows(report)
    assert set(rows) == {"metadata", "audio", "region", "outside", "drift", "freeze"}
    assert all(row["status"] == "pass" for row in rows.values()), rows
    assert report["before"] == report["after"]
    assert len(report["samples"]) == 180
    assert rows["region"]["metrics"]["fraction"] > 0.98
    assert rows["audio"]["metrics"]["waveform"] > 0.99
    assert len(report["artifacts"]) == 2
    for name in report["artifacts"]:
        assert Path(name).name == name
        with Image.open(tmp_path / name) as image:
            assert image.width == 1536
            image.verify()


def test_unchanged_caption_cannot_pass(clips, tmp_path):
    rows = _rows(compare_exports(clips["before"], clips["before"], tmp_path))
    assert rows["region"]["status"] == "fail"
    assert rows["outside"]["status"] == "pass"
    assert rows["audio"]["status"] == "pass"


def test_price_change_at_wrong_time_is_out_of_scope(clips, tmp_path):
    rows = _rows(compare_exports(clips["before"], clips["after"], tmp_path, start=0.2, end=1.8))
    assert rows["region"]["status"] == "fail"
    assert rows["outside"]["status"] == "fail"


def test_added_graphic_and_removed_audio(clips, tmp_path):
    damaged = _variant(
        tmp_path,
        clips["after"],
        "-vf",
        "drawbox=x=300:y=50:w=100:h=40:color=white:t=fill:enable='between(t,2.4,3.6)'",
        audio=False,
    )
    rows = _rows(compare_exports(clips["before"], damaged, tmp_path))
    assert rows["region"]["status"] == "pass"
    assert rows["audio"]["status"] == "fail"
    assert rows["outside"]["status"] == "fail"
    assert 2.35 <= rows["outside"]["metrics"]["worst_time"] <= 3.65


def test_three_frame_drift_without_duration_change(clips, tmp_path):
    shifted = _variant(
        tmp_path, clips["after"], "-vf", "tpad=start=3:start_mode=clone,trim=end_frame=180"
    )
    rows = _rows(compare_exports(clips["before"], shifted, tmp_path))
    assert rows["metadata"]["status"] == "pass"
    assert rows["drift"]["status"] == "fail"
    assert rows["drift"]["metrics"]["offset_seconds"] == pytest.approx(0.1)


def test_new_frozen_span_and_changed_resolution(clips, tmp_path):
    damaged = _variant(
        tmp_path,
        clips["after"],
        "-filter_complex",
        "[0:v]split[a][b];[a]trim=end_frame=30,tpad=stop_mode=clone:stop=24[p];"
        "[b]trim=start_frame=54,setpts=PTS-STARTPTS[q];[p][q]concat=n=2:v=1:a=0,scale=640:360",
    )
    rows = _rows(compare_exports(clips["before"], damaged, tmp_path))
    assert rows["metadata"]["status"] == "fail"
    assert rows["freeze"]["status"] == "fail"
    assert rows["freeze"]["metrics"]["seconds"] >= 0.7


def test_short_intervals_and_sparse_sampling_are_not_certified(clips, tmp_path):
    rows = _rows(
        compare_exports(clips["before"], clips["after"], tmp_path, start=2.25, end=2.35, max_samples=50)
    )
    assert rows["region"]["status"] == "unknown"
    assert rows["coverage"]["status"] == "warn"


def test_corrupt_video_and_invalid_plan(tmp_path):
    video = tmp_path / "damaged.mp4"
    video.write_bytes(b"not a video")
    rows = _rows(compare_exports(video, video, tmp_path))
    assert rows["decode"]["status"] == "fail"
    for options in [dict(start=2, end=1), dict(roi=(-1, 0, 1, 1)), dict(pixel_threshold=0)]:
        with pytest.raises(ValueError):
            compare_exports(video, video, tmp_path, **options)
