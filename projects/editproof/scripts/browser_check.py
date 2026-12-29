"""Headless Playwright checks using a fresh, synthetic-only EditProof store."""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import hashlib
from http.client import HTTPConnection
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
import zipfile

from playwright.sync_api import expect, sync_playwright

BASE = Path(__file__).resolve().parents[1]
QA = BASE / ".runs" / "qa"
sys.path.insert(0, str(BASE))
from editproof.store import Store


def prepare(directory: Path):
    store = Store(directory / "reports")
    controls = BASE / ".runs" / "controls"
    if not all((controls / ("control-" + name + ".mp4")).is_file() for name in ("before", "after")):
        from editproof.fixture import make_fixture

        controls = directory / "controls"
        make_fixture(controls)
    # Only copy evidence from known synthetic examples. Never attach a draft root.
    selected = {}
    source = BASE / ".runs" / "reports"
    if source.is_dir():
        runs = Store(source)
        for summary in runs.list():
            if summary["scope"] != "control":
                continue
            key = summary["id"]
            report = runs.read(key)
            status = report["verdict"]["status"]
            kind = "negative" if status == "fail" else "positive"
            if kind in selected or "before.jpg" not in report["assets"]:
                continue
            out = store.directory / key
            out.mkdir()
            for name in report["assets"]:
                (out / name).write_bytes(runs.asset(key, name, report).read_bytes())
            (out / "report.json").write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
            selected[kind] = report
    for kind in ("positive", "negative"):
        if kind in selected:
            continue
        from editproof.engine import verify_pair
        from editproof.evidence import Plan

        selected[kind] = verify_pair(
            store,
            controls / "control-before.mp4",
            controls / ("control-before.mp4" if kind == "negative" else "control-after.mp4"),
            Plan(),
            title="漏改对照" if kind == "negative" else "校准片",
            control=True,
        )
    return store, controls, selected


@contextmanager
def server(store):
    code = (
        "import sys; from editproof.store import Store; from editproof.server import serve; "
        "serve(Store(sys.argv[1]),port=0,open_browser=False)"
    )
    log = store.directory.parent / "server.log"
    url = None
    with log.open("wb") as output:
        proc = subprocess.Popen(
            [sys.executable, "-X", "utf8", "-c", code, str(store.directory)],
            cwd=BASE,
            stdout=output,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            deadline = time.monotonic() + 40
            while time.monotonic() < deadline:
                result = log.read_text(encoding="utf-8", errors="replace")
                match = re.search(r"http://127\.0\.0\.1:\d+/", result)
                if match:
                    url = match[0]
                    yield url
                    return
                if proc.poll() is not None:
                    raise RuntimeError(result[-1200:])
                time.sleep(0.1)
            raise TimeoutError("Local test console did not start")
        finally:
            # The Windows venv launcher wraps a child interpreter. Gracefully
            # stop that interpreter before cleaning its isolated test store.
            if proc.poll() is None and url:
                try:
                    conn = HTTPConnection(url.split("/")[2], timeout=5)
                    conn.request("GET", "/")
                    token = re.search(rb'name="session" content="([^"]+)"', conn.getresponse().read())
                    conn.request(
                        "POST", "/api/stop", body=b"", headers={"X-EditProof": token[1].decode()}
                    )
                    conn.getresponse().read()
                    conn.close()
                    proc.wait(timeout=10)
                except (OSError, subprocess.TimeoutExpired):
                    pass
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=15)


def ready(page):
    page.wait_for_function("""() => {
        const imgs = Array.from(document.querySelectorAll('.stills img'));
        return imgs.length>0 && imgs.every(i=>i.complete&&i.naturalWidth>0)
    }""")
    page.evaluate("() => document.fonts.ready")


def capture(page, name):
    path = QA / (name + ".png")
    page.screenshot(path=path, animations="disabled")
    print(name, path, flush=True)
    overflow = page.evaluate("""() => ['html','main','#report','dialog[open]']
      .map(s=>document.querySelector(s)).filter(el=>el&&el.scrollWidth>el.clientWidth+2)
      .map(el=>[el.tagName,el.scrollWidth,el.clientWidth])""")
    assert not overflow, (name, overflow)


def inspect(page, url, selected, desktop):
    source = selected["positive"]
    page.goto(url + "#" + source["id"])
    expect(page.locator("h1")).to_have_text(source["title"])
    ready(page)
    capture(page, "desktop" if desktop else "mobile")
    if desktop:
        page.locator('#sidebar [data-do="trial"]').click()
    else:
        page.locator("#hamburger").click()
        page.locator('#sidebar [data-do="trial"]').click()
    expect(page.locator("input[name=version]")).to_be_visible()
    capture(page, "wizard" if desktop else "mobile-wizard")
    page.locator('#composer .title [data-do="close"]').click()
    if desktop:
        return
    page.locator("#new-mobile").click()
    expect(page.locator("#composer")).to_be_visible()
    capture(page, "mobile-new")
    page.keyboard.press("Escape")
    page.locator("#hamburger").click()
    page.locator('[data-key="' + selected["negative"]["id"] + '"]').click()
    expect(page.locator(".verdict.fail")).to_be_visible()
    ready(page)
    capture(page, "mobile-negative")


def interactions(page, selected):
    def select(kind):
        report = selected[kind]
        page.locator('[data-key="' + report["id"] + '"]').click()
        expect(page.locator("h1")).to_have_text(report["title"])
        expect(page.locator(".verdict." + report["verdict"]["status"])).to_be_visible()
        ready(page)

    page.locator("#search").fill("NO_MATCH_TEST")
    expect(page.locator("#runs .run")).to_have_count(0)
    page.locator("#search").fill("")
    select("negative")
    capture(page, "negative")
    select("positive")
    rows = page.locator("details.decision")
    expect(rows).to_have_count(len(selected["positive"]["checks"]))
    for index, check in enumerate(selected["positive"]["checks"]):
        row = rows.nth(index)
        row.locator("summary").click()
        expect(row.locator(".inset")).to_contain_text(check["id"])
        expect(row.locator(".inset")).to_contain_text(check["message"])
        row.locator("summary").click()
    for mode, file in (
        ("delta", "difference.jpg"),
        ("timeline", "timeline.jpg"),
        ("pair", "before.jpg"),
    ):
        page.locator('[data-visual="' + mode + '"]').click()
        ready(page)
        expect(page.locator('[data-asset="' + file + '"]')).to_be_visible()
        if mode == "delta":
            capture(page, "difference")
    page.locator('[data-image="comparison.jpg"]').click()
    page.wait_for_function("() => document.querySelector('#info .zoom')?.naturalWidth > 0")
    capture(page, "zoom")
    page.keyboard.press("Escape")
    with page.expect_download() as item:
        page.locator("#download").click()
    location = QA / "download.zip"
    item.value.save_as(location)
    source = selected["positive"]
    with zipfile.ZipFile(location) as package:
        assert package.testzip() is None
        assert json.loads(package.read("report.json")) == source
        assert set(package.namelist()) == {"index.html", "report.json", *source["assets"]}
        for name, digest in source["assets"].items():
            assert hashlib.sha256(package.read(name)).hexdigest() == digest
        with TemporaryDirectory(dir=QA, prefix="offline-") as folder:
            for name in ("index.html", "comparison.jpg", "timeline.jpg"):
                (Path(folder) / name).write_bytes(package.read(name))
            offline = page.context.new_page()
            try:
                offline.goto((Path(folder) / "index.html").resolve().as_uri())
                expect(offline.locator("h1")).to_have_text(source["title"])
                expect(offline.locator("article")).to_have_count(len(source["checks"]))
                assert (
                    offline.evaluate(
                        "() => [...document.images].filter(i=>i.complete&&i.naturalWidth).length"
                    )
                    == 2
                )
                capture(offline, "offline")
            finally:
                offline.close()
    print("Selection, details, difference toggle, zoom and downloaded offline ZIP verified", flush=True)


def submit(page, store, mode):
    old_ids = {r["id"] for r in store.list()}
    with page.expect_response(lambda r: r.url.endswith("/api/run")) as response:
        page.locator("#submit").click()
    assert response.value.status == 202, response.value.status
    expect(page.locator("#composer")).not_to_be_visible()
    page.wait_for_function(
        """(previous)=>document.querySelector('#progress').hidden &&
      !previous.includes(location.hash.slice(1)) && document.querySelector('h1')""",
        arg=list(old_ids),
        timeout=180000,
    )
    ready(page)
    report = store.read(page.url.split("#")[-1])
    assert report["scope"] == mode
    assert not report["verdict"]["editable_verified"]
    return report


def jobs(page, store, controls):
    page.locator('#sidebar [data-do="new"]').click()
    for name in ("before", "after"):
        page.locator("input[name=" + name + "]").set_input_files(controls / ("control-" + name + ".mp4"))
    for name, value in {
        "title": "价格字幕 · 成片对比",
        "start": "2.2",
        "end": "3.8",
        "old": "PRICE 120",
        "new": "PRICE 980",
    }.items():
        page.locator("input[name=" + name + "]").fill(value)
    capture(page, "pair-form")
    report = submit(page, store, "pair")
    assert report["plan"]["start"] == 2.2 and report["plan"]["end"] == 3.8
    assert report["title"] == "价格字幕 · 成片对比"
    assert report["verdict"]["status"] in ("pass", "unknown")
    assert all(r["status"] == "pass" for r in report["checks"] if r["id"].startswith("media."))
    capture(page, "pair-result")
    print("Pair upload and real verification", report["verdict"]["status"], flush=True)
    page.locator('#sidebar [data-do="new"]').click()
    page.locator("[data-mode=self]").click()
    page.locator("[value=negative]").check()
    capture(page, "self-test")
    report = submit(page, store, "control")
    assert report["verdict"]["status"] == "fail"
    assert any(r["id"] == "media.region" and r["status"] == "fail" for r in report["checks"])
    print("Self-test correctly detected unchanged caption", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--layout-only", action="store_true")
    args = parser.parse_args()
    QA.mkdir(parents=True, exist_ok=True)
    errors = []
    with TemporaryDirectory(dir=QA, prefix="browser-") as tmp:
        store, controls, selected = prepare(Path(tmp))
        with server(store) as url, sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            try:
                for desktop in (False, True):
                    view = dict(width=1440, height=1000) if desktop else dict(width=390, height=844)
                    context = browser.new_context(
                        viewport=view,
                        is_mobile=not desktop,
                        has_touch=not desktop,
                        locale="zh-CN",
                        accept_downloads=True,
                    )
                    page = context.new_page()
                    page.set_default_timeout(15000)
                    page.on("pageerror", lambda error: errors.append(str(error)))
                    page.on(
                        "console", lambda msg: errors.append(msg.text) if msg.type == "error" else None
                    )
                    inspect(page, url, selected, desktop)
                    if desktop and not args.layout_only:
                        interactions(page, selected)
                        jobs(page, store, controls)
                    context.close()
                assert not errors, errors
            finally:
                browser.close()
    print("EditProof UI checks passed", flush=True)


if __name__ == "__main__":
    main()
