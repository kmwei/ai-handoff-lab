"""Regression tests for the limits of an editability claim."""

import io
import json
from pathlib import Path

from PIL import Image
import pytest
from werkzeug.datastructures import FileStorage

from editproof import ocr
from editproof.engine import partial, plan_from_srt
from editproof.evidence import Plan, STEPS, check, decide, native_checks, load_manifest
from editproof.native import MANIFEST
from editproof.store import Store
from editproof.wizard import Trials


def _observed():
    return dict(
        project="EditProof-QA-ABCDE",
        version="11.4.2.14459",
        method="operator-observed",
        before_sha256="a" * 64,
        after_sha256="b" * 64,
        steps=[
            dict(id=k, status="pass", message=k, observed=f"2026-08-31T04:10:0{i}+00:00")
            for i, k in enumerate(STEPS)
        ],
    )


def _proof(record):
    checks = native_checks(record, dict(before="a" * 64, after="b" * 64))
    keys = ["media." + k for k in "region outside metadata freeze audio drift".split()]
    return checks + [check(k, k, "pass", "ok") for k in keys + ["ocr.caption", "native.distinct"]]


def test_scope_ceiling_and_missing_check():
    rows = _proof(_observed())
    assert decide("native", rows)["editable_verified"]
    for scope in ("pair", "control", "draft", "draft-diff", "session"):
        assert not decide(scope, rows)["editable_verified"]
    for i in range(len(rows)):
        assert not decide("native", rows[:i] + rows[i + 1 :])["editable_verified"]
    with pytest.raises(ValueError):
        decide("native", rows * 2)


@pytest.mark.parametrize(
    "change", ["reordered", "missing", "repeated", "invalid", "time", "version", "hash", "status"]
)
def test_insufficient_observation_cannot_pass(change):
    d = _observed()
    if change == "reordered":
        d["steps"].reverse()
    elif change == "missing":
        d["steps"].pop(2)
    elif change == "repeated":
        d["steps"].insert(0, d["steps"][0])
    elif change == "invalid":
        d["steps"].append(None)
    elif change == "time":
        d["steps"][2]["observed"] = "2026-08-31T04:10:00"
    elif change == "version":
        d["version"] = "?"
    elif change == "hash":
        d["before_sha256"] = "f" * 64
    else:
        d["steps"][2]["status"] = []
    v = decide("native", _proof(d))
    assert not v["editable_verified"]
    assert v["status"] == ("fail" if change == "hash" else "unknown")


def test_single_srt_delta_only():
    original = "1\n00:00:00,000 --> 00:00:01,000\n你好\n\n2\n00:00:02,100 --> 00:00:03,200\n原价 120\n"
    edited = original.replace("120", "980")
    plan = plan_from_srt("\ufeff" + original, edited)
    assert (plan.start, plan.end, plan.old, plan.new) == (2.1, 3.2, "原价 120", "原价 980")
    assert "原价" not in str(plan.public())
    for invalid in [original, edited.replace("你好", "再见"), edited.replace("02,100", "02,200"), ""]:
        with pytest.raises(ValueError):
            plan_from_srt(original, invalid)
    with pytest.raises(ValueError, match="重叠"):
        plan_from_srt(*(s.replace("01,000", "02,700") for s in (original, edited)))


@pytest.mark.parametrize(
    "bad",
    [
        dict(start=float("nan")),
        dict(end=2.21),
        dict(old="ß", new="ss"),
        dict(old="  ", new="a"),
        dict(roi=(0, 0, 0.009, 1)),
        dict(roi=(1, 1, 0, 0)),
        dict(old="ＰＲＩＣＥ 980"),
        dict(new="a" * 201),
    ],
)
def test_invalid_plan(bad):
    with pytest.raises(ValueError):
        Plan(**bad)


def test_only_complete_line_counts():
    assert ocr.detect(["折扣", "ＰＲＩＣＥ 120"], "price120")
    assert not ocr.detect(["price 1200", "price 120!", "price 12", "price 120 OFF"], "price 120")


def test_ocr_votes_are_per_frame(monkeypatch):
    monkeypatch.setattr(ocr, "_prepare", lambda *args: None)
    lines = {"a0_0": ["120"], "a0_1": ["120"], "b0_0": ["980"], "b1_0": ["980"]}
    monkeypatch.setattr(ocr, "recognize", lambda *args: lines)

    def result():
        return ocr.text_check(None, None, start=0, end=1, roi=Plan().roi, old_text="120", new_text="980")

    assert result()["status"] == "unknown"
    lines["a1_1"] = ["120"]
    assert result()["status"] == "pass"
    lines["b2_0"] = ["120"]
    assert result()["status"] == "unknown"
    lines["b1_1"] = ["120"]
    assert result()["status"] == "fail"


def test_custom_project_screenshot_and_partial_report(tmp_path):
    store = Store(tmp_path / "reports")
    trials = Trials(store)
    s = trials.begin("11.4.2", Plan(1, 2, old="private A", new="private B"))
    key = s["id"]
    folder = Path(s["folder"])
    assert s["custom"] and "private A" in s["instruction"]
    assert not (folder / "editproof-sample.mp4").exists()
    with pytest.raises(ValueError):
        trials.advance(key, "opened", True, "pass", "", FileStorage(io.BytesIO(b"bad"), "not.png"))
    buf = io.BytesIO()
    Image.new("RGB", (100, 40), "white").save(buf, "PNG")
    buf.seek(0)
    state = trials.advance(
        key, "opened", True, "pass", "<private note>", FileStorage(buf, "../../test.png")
    )
    assert state["current"] == "edited"
    assert "private B" in state["instruction"]
    trials.advance(key, "edited", True, "unknown", "")
    report = trials.finish(key, lambda *args: None)
    assert report["scope"] == "session" and report["screens"] == {"opened": "step-opened.png"}
    assert "private A" not in json.dumps(report)
    html = store.page(report["id"])
    assert "data:image/png;base64," in html and "&lt;private note&gt;" in html
    assert "<private note>" not in html and "private B" not in html
    manifest = folder / MANIFEST
    (folder / load_manifest(manifest)["steps"][0]["artifact"]).write_bytes(b"changed")
    assert partial(store, manifest)["verdict"]["status"] == "fail"


def test_custom_plan_change_stops_wizard(tmp_path):
    t = Trials(Store(tmp_path / "reports"))
    s = t.begin("11.4.2", Plan())
    path = Path(s["folder"]) / "edit-request.json"
    path.write_text(path.read_text("utf-8").replace("120", "222"), encoding="utf-8")
    with pytest.raises(ValueError, match="修改要求"):
        t.state(s["id"])
