"""Only synthetic projects under pytest's temporary directory are used here."""

from copy import deepcopy
import json

import pytest

from editproof.drafts import compare_drafts, inspect_draft, public_report


OLD = "价格 120 🟢"
NEW = "价格 99 🟢"


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8-sig")


def caption(value):
    size = len(value.encode("utf-16-le")) // 2
    content = json.dumps({"text": value, "styles": [{"font_size": 25, "range": [0, size]}]})
    return {
        "id": "cap",
        "type": "subtitle",
        "content": content,
        "base_content": content,
        "words": {"text": [value], "start_time": [0], "end_time": [1200]},
    }


def body(value=OLD):
    return {
        "id": "main",
        "duration": 3_000_000,
        "fps": 30,
        "canvas_config": {"width": 1920, "height": 1080},
        "materials": {
            "videos": [{"id": "movie", "path": "素材/银幕.mp4", "duration": 4_000_000}],
            "texts": [caption(value)],
            "speeds": [{"id": "speed", "speed": 1.0}],
        },
        "tracks": [
            {
                "id": "v",
                "type": "video",
                "segments": [
                    {
                        "id": "v1",
                        "material_id": "movie",
                        "extra_material_refs": ["speed"],
                        "source_timerange": {"start": 0, "duration": 3_000_000},
                        "target_timerange": {"start": 0, "duration": 3_000_000},
                        "common_keyframes": [
                            {
                                "property_type": "KFTypePositionX",
                                "keyframe_list": [
                                    {"time_offset": 0, "values": [0]},
                                    {"time_offset": 3_000_000, "values": [1.0]},
                                ],
                            }
                        ],
                    }
                ],
            },
            {
                "id": "t",
                "type": "text",
                "segments": [
                    {
                        "id": "t1",
                        "material_id": "cap",
                        "source_timerange": None,
                        "target_timerange": {"start": 500_000, "duration": 1_500_000},
                    }
                ],
            },
        ],
    }


def save(root, data, filename="draft_content.json", *, media=True):
    write(root / filename, data)
    if media:
        path = root / "素材/银幕.mp4"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"synthetic, never decoded")
    return root


def checks(report):
    results = report["checks"]
    assert len({row["id"] for row in results}) == len(results)
    assert all(
        row["status"] in {"pass", "fail", "warn", "unknown"} and row["label"] and row["message"]
        for row in results
    )
    return {row["id"]: row["status"] for row in results}


def private(root, data):
    return inspect_draft(save(root, data), include_private=True)


@pytest.mark.parametrize("name", ["draft_content.json", "draft_info.json"])
def test_root_is_read_only_and_report_is_redacted(tmp_path, name):
    root = save(tmp_path / "客户甲", body(), name)
    files = {f: (f.read_bytes(), f.stat().st_mtime_ns) for f in root.rglob("*") if f.is_file()}
    report = inspect_draft(root / name)
    assert report["source"] == "root"
    assert report["stats"] == dict(
        tracks=2, segments=2, materials=3, subtitles=1, keyframes=2, duration_us=3_000_000
    )
    assert set(checks(report).values()) == {"pass"}
    assert "_private" not in report
    snapshot = inspect_draft(root, include_private=True)
    assert public_report(snapshot) == report
    for key in (OLD, "客户甲", "银幕.mp4", "KFTypePositionX", str(tmp_path)):
        assert key not in json.dumps(snapshot, ensure_ascii=False)
    assert {f: (f.read_bytes(), f.stat().st_mtime_ns) for f in root.rglob("*") if f.is_file()} == files


def test_main_timeline_selected_instead_of_stale_root(tmp_path):
    save(tmp_path, body())
    directory = tmp_path / "Timelines"
    write(
        directory / "project.json",
        {"main_timeline_id": "main", "timelines": [{"id": "other"}, {"id": "main"}]},
    )
    write(directory / "main/draft_info.json", body(NEW))
    write(directory / "other/draft_content.json", {"tracks": []})
    report = inspect_draft(tmp_path, include_private=True)
    assert report["source"] == "timeline"
    assert checks(report)["draft.mirrors"] == "warn"
    assert checks(report)["draft.assets"] == "pass"
    before = private(tmp_path / "before", body())
    result = compare_drafts(before, report, OLD, NEW)
    assert checks(result)["change.subtitle"] == "pass"
    assert checks(result)["change.preflight"] == "warn"
    write(tmp_path / "draft_content.json", body(NEW))
    assert checks(inspect_draft(directory / "main/draft_info.json"))["draft.mirrors"] == "pass"


@pytest.mark.parametrize(
    "manifest",
    [
        {},
        {"main_timeline_id": "../main"},
        {"main_timeline_id": "A:B"},
        {"main_timeline_id": "missing"},
        {"main_timeline_id": "main", "timelines": [{"id": "other"}]},
        {"main_timeline_id": "main", "timelines": [{"id": "main"}, {"id": "main"}]},
    ],
)
def test_never_guess_timeline_from_invalid_manifest(tmp_path, manifest):
    save(tmp_path, body())
    write(tmp_path / "Timelines/project.json", manifest)
    write(tmp_path / "Timelines/main/draft_content.json", body())
    assert checks(inspect_draft(tmp_path)) == {"draft.body": "unknown"}


@pytest.mark.parametrize(
    "payload",
    [
        b"\x00\x04not-json",
        b"[]",
        b'{"tracks":',
        b'{"a":1,"a":2}',
        b'{"duration":NaN}',
        b"{bad}",
    ],
)
def test_unknown_native_body_never_falls_back_to_root(tmp_path, payload):
    save(tmp_path, body())
    write(tmp_path / "Timelines/project.json", {"main_timeline_id": "main"})
    folder = tmp_path / "Timelines/main"
    folder.mkdir()
    (folder / "draft_content.json").write_bytes(payload)
    result = inspect_draft(tmp_path, include_private=True)
    assert checks(result) == {"draft.body": "unknown"}
    assert "_private" not in result


def test_conflicting_siblings_do_not_choose_by_timestamp(tmp_path):
    save(tmp_path, body())
    write(tmp_path / "draft_info.json", body(NEW))
    assert checks(inspect_draft(tmp_path)) == {"draft.body": "unknown"}


def test_assets_scoped_to_known_local_roots_and_metadata(tmp_path):
    project = tmp_path / "project"
    data = body()
    save(project, data, media=False)
    assert checks(inspect_draft(project))["draft.assets"] == "fail"
    outside = tmp_path / "media"
    outside.mkdir()
    clip = outside / "private.mov"
    clip.write_bytes(b"fixture")
    data["materials"]["videos"][0]["path"] = str(clip)
    write(project / "draft_content.json", data)
    assert checks(inspect_draft(project))["draft.assets"] == "unknown"
    assert checks(inspect_draft(project, asset_roots=[outside]))["draft.assets"] == "pass"
    data["materials"]["videos"][0].update(path="", local_material_id="local")
    write(project / "draft_content.json", data)
    write(
        project / "draft_meta_info.json",
        {
            "tm_duration": 9_000_000,
            "draft_materials": [{"value": [{"id": "local", "file_Path": str(clip)}]}],
        },
    )
    result = inspect_draft(project, asset_roots=[outside])
    assert checks(result)["draft.assets"] == "pass"
    assert checks(result)["draft.duration"] == "warn"
    assert "private.mov" not in json.dumps(result)
    clip.write_bytes(b"")
    assert checks(inspect_draft(project, asset_roots=[outside]))["draft.assets"] == "fail"


@pytest.mark.parametrize(
    "path",
    [
        "../elsewhere.mov",
        "//host/disk/a.mp4",
        "https://invalid.test/a",
        "##_draftpath_placeholder_ABC_##/video.mp4",
        "",
    ],
)
def test_asset_placeholders_and_network_locations_are_unknown(tmp_path, path):
    data = body()
    data["materials"]["videos"][0]["path"] = path
    assert checks(private(tmp_path, data))["draft.assets"] == "unknown"


def test_link_timing_and_keyframe_failures_are_distinct(tmp_path):
    data = body()
    seg = data["tracks"][0]["segments"][0]
    seg["extra_material_refs"] = ["missing"]
    seg["source_timerange"]["start"] = 2_000_000
    seg["common_keyframes"][0]["keyframe_list"][1]["time_offset"] = 3_000_001
    data["tracks"][1]["segments"][0]["target_timerange"]["duration"] = -1
    data["tracks"][1]["segments"][0]["id"] = "v1"
    data["duration"] = 2_800_000
    result = private(tmp_path, data)
    status = checks(result)
    for name in ("duration", "ids", "references", "timing", "keyframes"):
        assert status["draft." + name] == "fail"
    assert status["draft.unused"] == "warn"
    timing = next(c for c in result["checks"] if c["id"] == "draft.timing")
    assert timing["metrics"]["first_bad_track"] == 2
    assert timing["metrics"]["source_overruns"] == 1


def test_bad_object_kinds_and_ambiguous_keyframes_do_not_pass(tmp_path):
    data = body()
    segment = data["tracks"][0]["segments"][0]
    segment["keyframe_refs"] = ["shared"]
    assert checks(private(tmp_path, data))["draft.keyframes"] == "unknown"
    data["keyframes"] = {"videos": [{"id": "shared"}]}
    assert checks(private(tmp_path, data))["draft.keyframes"] == "pass"
    for frame in segment["common_keyframes"][0]["keyframe_list"]:
        frame["id"] = "duplicate"
    segment["material_id"] = "cap"
    status = checks(private(tmp_path, data))
    assert status["draft.ids"] == "fail"
    assert status["draft.references"] == "fail"


def test_duration_allows_one_frame_of_rounding(tmp_path):
    data = body()
    data["duration"] -= 33_333
    assert checks(private(tmp_path, data))["draft.duration"] == "pass"
    data["duration"] -= 100
    assert checks(private(tmp_path, data))["draft.duration"] == "fail"


def test_oversize_body_and_unknown_schema_have_no_snapshot(tmp_path, monkeypatch):
    save(tmp_path, body())
    with monkeypatch.context() as m:
        m.setattr("editproof.drafts._MAX_BYTES", 100)
        assert checks(inspect_draft(tmp_path)) == {"draft.body": "unknown"}
    write(tmp_path / "draft_content.json", {"duration": 50, "platform": "synthetic"})
    report = inspect_draft(tmp_path, include_private=True)
    assert checks(report) == {"draft.body": "unknown"}
    assert "_private" not in report


def test_multiple_uses_of_one_material_do_not_count_as_one_edit(tmp_path):
    def scenario(text):
        data = body(text)
        track = data["tracks"][1]
        track["segments"].append(dict(track["segments"][0], id="t2"))
        return data

    before = private(tmp_path, scenario(OLD))
    after = private(tmp_path, scenario(NEW))
    assert checks(before)["draft.timing"] == "warn"
    result = compare_drafts(before, after, OLD, NEW)
    assert checks(result)["change.subtitle"] == "fail"
    assert result["stats"]["matched_segments"] == 2


def test_nested_subtitle_stale_mirror_bounds_and_words(tmp_path):
    data = body(NEW)
    material = data["materials"]["texts"][0]
    material["base_content"] = caption(OLD)["base_content"]
    assert checks(private(tmp_path, data))["draft.subtitles"] == "fail"
    material.update(caption(NEW))
    material["content"] = {"text": NEW, "styles": [{"range": [0, 5000]}]}
    assert checks(private(tmp_path, data))["draft.subtitles"] == "fail"
    material.update(caption(NEW))
    material["words"]["end_time"][0] = 2_000
    assert checks(private(tmp_path, data))["draft.subtitles"] == "fail"


def test_comparison_survives_json_roundtrip_and_rejects_missing_evidence(tmp_path):
    before = json.loads(json.dumps(private(tmp_path, body())))
    after = private(tmp_path, body(NEW))
    result = compare_drafts(before, after, OLD, NEW)
    assert set(checks(result).values()) == {"pass"}
    assert OLD not in json.dumps(result, ensure_ascii=False)
    assert NEW not in json.dumps(result, ensure_ascii=False)
    assert checks(compare_drafts(before, before, OLD, NEW))["change.subtitle"] == "fail"
    assert checks(compare_drafts(before, after, OLD, OLD))["change.evidence"] == "fail"
    assert checks(compare_drafts(public_report(before), after, OLD, NEW)) == {
        "change.evidence": "unknown"
    }


@pytest.mark.parametrize(
    "case, check",
    [
        ("volume", "change.tracks"),
        ("lost_frame", "change.tracks"),
        ("style", "change.materials"),
        ("fps", "change.timeline"),
        ("media", "change.materials"),
        ("extra_text", "change.subtitle"),
    ],
)
def test_any_unrelated_edit_is_detected(tmp_path, case, check):
    old = body()
    new = body(NEW)
    video = new["tracks"][0]["segments"][0]
    if case == "volume":
        video["volume"] = 0.5
    elif case == "lost_frame":
        video["common_keyframes"] = []
    elif case == "style":
        material = new["materials"]["texts"][0]
        rich = json.loads(material["content"])
        rich["styles"][0]["font_size"] = 20
        material["content"] = json.dumps(rich)
    elif case == "fps":
        new["fps"] = 60
    elif case == "media":
        new["materials"]["videos"][0]["path"] = "other.mov"
    elif case == "extra_text":
        for data, text in ((old, "开场"), (new, "开头")):
            data["materials"]["texts"].append(dict(caption(text), id="extra"))
    result = compare_drafts(private(tmp_path, old), private(tmp_path, new), OLD, NEW)
    assert checks(result)[check] == "fail"


def test_unrecognized_or_malformed_rows_never_become_successful_evidence(tmp_path):
    original = body()
    data = deepcopy(original)
    data["tracks"][0]["segments"].append(None)
    data["materials"]["videos"].append(7)
    result = private(tmp_path, data)
    assert checks(result)["draft.shape"] == "fail"
    assert (
        checks(compare_drafts(result, private(tmp_path, original), OLD, NEW))["change.evidence"]
        == "unknown"
    )
