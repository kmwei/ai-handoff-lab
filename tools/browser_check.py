"""Check bundled samples, without credentials or third-party requests.

Install with python -m pip install playwright and python -m playwright install chromium.
After npm run build, run python -B tools/browser_check.py in the repository.
--dist selects a build directory, --url a loopback server, --only allows a partial build.
Outputs are screenshots and a JSON report in .runs. All input is from bundled examples.
"""
import argparse
import json
from pathlib import Path
import re
import sys
from urllib.parse import urljoin, urlsplit

from playwright.sync_api import Error, expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
RUNS = ROOT / ".runs"
VIEWS = [("desktop", 1440, 960), ("mobile", 390, 844)]
NAME = re.compile(r"[a-z][a-z0-9-]*")
EXPECTED = {
    "row-relay", "order-mirror", "frame-vote", "time-weave", "quote-window",
    "step-supply", "subtitle-loom", "pack-math", "cutoff-lab", "fold-line",
}


def options():
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--dist", type=Path, default=ROOT / "dist")
    target.add_argument("--url", help="Loopback HTTP build folder, e.g. http://127.0.0.1:4192/")
    parser.add_argument("--only", nargs="+", choices=sorted(EXPECTED), help="Skip gallery and check selected pages")
    parser.add_argument("--desktop-only", action="store_true")
    parser.add_argument("--skip-layout", action="store_true", help="Skip width checks for an unstyled partial build")
    args = parser.parse_args()
    if args.url:
        parsed = urlsplit(args.url)
        if (parsed.scheme not in {"http", "https"} or parsed.hostname not in {"127.0.0.1", "localhost", "::1"}
                or parsed.username or parsed.password or parsed.query or parsed.fragment):
            parser.error("--url must be a loopback HTTP(S) folder with no query or credentials.")
        args.base = args.url.rstrip("/") + "/"
    else:
        args.base = args.dist.resolve().as_uri().rstrip("/") + "/"
        for name in args.only or [*EXPECTED, "index"]:
            if not (args.dist / (name + ".html")).is_file():
                parser.error("Build first with npm run build. Missing " + name + ".html")
    return args


def button(page, name):
    return page.locator(f'button[data-do="{name}"]').first


def layout(page, label, skip=False):
    if skip:
        return
    # Internal table scrolling is intentional. Whole-page horizontal scrolling
    # and controls hidden beyond a clipped body are both regressions.
    bad = page.evaluate("""() => {
      const width = document.documentElement.clientWidth, issues = [];
      for (const elem of document.querySelectorAll('html,body,#app,main,#work,.source,.review,dialog[open]')) {
        if (elem.scrollWidth > elem.clientWidth+1)
          issues.push([elem.id || elem.className || elem.tagName,elem.clientWidth,elem.scrollWidth]);
      }
      for (const elem of document.querySelectorAll('button,input,textarea,select,a.tile')) {
        const rect = elem.getBoundingClientRect();
        if (rect.width && (rect.right > width+1 || rect.left < -1))
          issues.push([elem.dataset.do || elem.id || elem.tagName,rect.left,rect.right]);
      }
      return issues;
    }""")
    assert not bad, f"{label}: horizontal overflow {bad[:6]}"


def shot(page, name):
    page.mouse.move(0, 0)
    page.evaluate("window.scrollTo({top:0,behavior:'instant'})")
    page.screenshot(path=RUNS / (name + ".png"), full_page=True, animations="disabled")
    print("Screenshot", name, flush=True)


def check_help(page, args):
    button(page, "help").click()
    dialog = page.locator("dialog[open]")
    expect(dialog).to_be_visible()
    expect(dialog).to_contain_text("本机")
    expect(dialog).to_contain_text("示例")
    layout(page, "help", args.skip_layout)
    dialog.locator("[data-do=close]").click()
    expect(dialog).to_have_count(0)


def gallery(page, args, view):
    response = page.goto(args.base if args.url else urljoin(args.base, "index.html"))
    if args.url:
        assert response and response.ok, "Loopback gallery did not load"
    tiles = page.locator("#tiles .tile")
    expect(tiles).to_have_count(len(EXPECTED))
    records = tiles.evaluate_all("""links => links.map(link => ({
      href:link.getAttribute('href'),name:link.querySelector('h2').textContent,
      en:link.querySelector('.names span').textContent,
      group:link.querySelector('.bottom small').textContent
    }))""")
    assert {r["href"] for r in records} == {x + ".html" for x in EXPECTED}
    shot(page, "home" if view == "desktop" else "mobile")
    layout(page, "gallery", args.skip_layout)
    check_help(page, args)
    search = page.locator("#search")
    headings = tiles.locator("h2")
    for query in [records[0]["name"], "  " + records[-1]["en"].upper() + "  "]:
        search.fill(query)
        expect(tiles).to_have_count(1)
        assert query.strip().lower() in tiles.first.inner_text().lower()
    search.fill("no-such-example-93bb")
    expect(tiles).to_have_count(0)
    expect(page.locator("#tiles .empty")).to_be_visible()
    search.fill("")
    filters = page.locator("#filters button")
    groups = [g.strip() for g in filters.all_text_contents()]
    assert len(groups) == 5
    for index, title in enumerate(groups[1:], 1):
        current = filters.nth(index)
        current.click()
        expect(current).to_have_attribute("aria-pressed", "true")
        matched = [r for r in records if r["group"] == title]
        assert matched and headings.all_text_contents() == [r["name"] for r in matched]
        other = next(r for r in records if r["group"] != title)
        search.fill(other["en"])
        expect(tiles).to_have_count(0)
        search.fill("")
    filters.first.click()
    expect(tiles).to_have_count(len(EXPECTED))
    return records


def downloaded(page, control):
    with page.expect_download() as event:
        control.click()
    file = event.value
    assert file.failure() is None
    data = file.path().read_bytes()
    assert data, f"Empty download: {file.suggested_filename}"
    return file.suggested_filename, data


def review(page):
    page.wait_for_selector("#work .review, .error:not(:empty), #toast:not([hidden])")
    errors = page.locator(".error:not(:empty)").all_text_contents()
    assert not errors, errors
    expect(page.locator(".review .flag")).to_contain_text("模拟")
    assert page.locator(".metrics > div").count() >= 2
    assert page.locator(".review .sheet tbody tr").count() > 0
    return page.locator(".review .conclusion h2").inner_text().strip()


def project(page, args, view, record):
    filename = record["href"]
    slug = Path(filename).stem
    assert NAME.fullmatch(slug)
    if args.only:
        page.goto(urljoin(args.base, filename))
    else:
        page.locator(f'#tiles .tile[href="{filename}"]').click()
    expect(button(page, "demo")).to_be_visible()
    heading = page.locator("main h1").inner_text().strip()
    if record.get("name"):
        assert heading == record["name"]
    layout(page, slug + " input", args.skip_layout)
    button(page, "demo").click()
    title = review(page)
    assert title
    if slug == "time-weave" or args.only and slug == args.only[0]:
        shot(page, "result" if view == "desktop" else "mobile-result")
    layout(page, slug + " review", args.skip_layout)
    name, content = downloaded(page, button(page, "export"))
    doc = content.decode("utf-8-sig")
    assert name == slug + "-review.txt", name
    assert all(x in doc for x in (heading, title, "模拟示例", "分享前")), name
    if view == "desktop":
        extras = page.locator("button[data-do=file][data-scope=result]")
        for file in extras.all():
            downloaded(page, file)
    button(page, "back").click()
    reply = page.locator("#reply")
    original = reply.input_value()
    question = page.locator("#question").input_value()
    assert original.strip() and question.strip()
    layout(page, slug + " answer", args.skip_layout)
    switch = page.locator("#switch")
    if switch.count():
        switch.select_option(index=1)
        assert question != page.locator("#question").input_value()
        expect(reply).to_have_value(original)
        switch.select_option(index=0)
        expect(page.locator("#question")).to_have_value(question)
    if view == "desktop":
        details = page.locator("#work .prompt details")
        if details.count():
            details.locator("summary").click()
            layout(page, slug + " preview", args.skip_layout)
        for image in page.locator("#work .downloads img").all():
            assert image.evaluate("async el => {await el.decode(); return el.naturalWidth > 0}")
        reply.fill("")
        button(page, "evaluate").click()
        expect(page.locator("#answerError")).not_to_be_empty()
        button(page, "simulate").click()
        expect(reply).to_have_value(original)
    button(page, "evaluate").click()
    assert review(page) == title
    if not args.only:
        page.locator("a.back").click()
        expect(page.locator("#tiles .tile")).to_have_count(len(EXPECTED))
    print("PASS", view, slug, flush=True)
    return {"view": view, "project": slug, "title": title, "record_bytes": len(content)}


def context_for(browser, args, view, width, height, issues):
    mobile = view == "mobile"
    ctx = browser.new_context(viewport={"width": width, "height": height}, locale="zh-CN",
                              is_mobile=mobile, has_touch=mobile, accept_downloads=True,
                              service_workers="block", offline=not args.url, reduced_motion="reduce")
    allowed = {urljoin(args.base, slug + ".html") for slug in [*EXPECTED, "index"]}
    if args.url:
        allowed.add(args.base)

    def restrict(route):
        url = route.request.url
        if url in allowed and route.request.is_navigation_request():
            route.continue_()
        elif url.startswith(("blob:", "data:")):
            route.continue_()
        else:
            u = urlsplit(url)
            issues.append(f"Unexpected request: {u.scheme}://{u.hostname or 'local'}")
            route.abort()

    ctx.route("**/*", restrict)
    ctx.on("weberror", lambda error: issues.append(str(error.error)[:400]))
    ctx.on("console", lambda msg: issues.append(msg.text[:400]) if msg.type == "error" else None)
    ctx.set_default_timeout(9000)
    return ctx


def run(args):
    RUNS.mkdir(exist_ok=True)
    failures = []
    protocol = "http" if args.url else "offline"
    mode = "-partial" if args.only or args.skip_layout or args.desktop_only else ""
    report_file = RUNS / ("browser-" + protocol + mode + ".json")
    report = {"protocol": protocol, "layout_checked": not args.skip_layout,
              "galleries": [], "projects": [], "failures": failures, "ok": False}
    with sync_playwright() as pw:
        try:
            browser = pw.chromium.launch(headless=True)
        except Error:
            browser = pw.chromium.launch(headless=True, channel="msedge")
        try:
            for view, width, height in VIEWS[:1] if args.desktop_only else VIEWS:
                issues = []
                ctx = context_for(browser, args, view, width, height, issues)
                page = ctx.new_page()
                try:
                    if args.only:
                        records = [{"href": slug + ".html"} for slug in args.only]
                    else:
                        records = gallery(page, args, view)
                        report["galleries"].append(view)
                        print("PASS", view, "gallery", flush=True)
                    for record in records:
                        try:
                            report["projects"].append(project(page, args, view, record))
                        except (AssertionError, Error) as exc:
                            slug = Path(record["href"]).stem
                            failures.append(f"{view} {slug}: {exc}")
                            shot(page, "failure-" + view + "-" + slug)
                            if not args.only:
                                page.goto(urljoin(args.base, "index.html"))
                except (AssertionError, Error) as exc:
                    failures.append(f"{view} navigation: {exc}")
                    shot(page, "failure-" + view + "-navigation")
                finally:
                    ctx.close()
                    failures.extend(f"{view}: {s}" for s in issues)
        finally:
            browser.close()
    report["ok"] = not failures
    report_file.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print("Report:", report_file.name)
    if failures:
        raise AssertionError("\n".join(failures))
    print("PASS all checks, no unexpected requests or browser errors.")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="backslashreplace")
    run(options())
