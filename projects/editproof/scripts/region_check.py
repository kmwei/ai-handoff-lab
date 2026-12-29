"""Headless QA of local subtitle selection, using only a temporary app store."""

import argparse
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright
from PIL import Image, ImageDraw, ImageFont

from browser_check import BASE, QA, Store, capture, prepare, ready, server


def copy_report(store, key):
    source = Store(BASE / ".runs" / "reports")
    report = source.read(key)
    folder = store.directory / key
    if not folder.exists():
        folder.mkdir()
        for name in report["assets"]:
            (folder / name).write_bytes(source.asset(key, name, report).read_bytes())
        (folder / "report.json").write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
    return report


def draw(page, start, end, mobile):
    stage = page.locator(".rp-stage")
    stage.scroll_into_view_if_needed()
    rect = stage.bounding_box()

    def point(position):
        return dict(
            x=rect["x"] + position[0] * rect["width"], y=rect["y"] + position[1] * rect["height"]
        )

    if mobile:
        session = page.context.new_cdp_session(page)
        for event, points in [
            ("touchStart", [point(start)]),
            ("touchMove", [point(end)]),
            ("touchEnd", []),
        ]:
            session.send("Input.dispatchTouchEvent", {"type": event, "touchPoints": points})
        session.detach()
    else:
        page.mouse.move(**point(start))
        page.mouse.down()
        page.mouse.move(**point(end), steps=6)
        page.mouse.up()


def verify(page, controls, mobile):
    def box():
        return page.eval_on_selector_all(".roi .four input", "els=>els.map(e=>e.valueAsNumber)")

    def seek(target):
        page.wait_for_function(
            """t=>{
          const video = document.querySelector('#region video')
          return video && video.readyState>=2 && !video.seeking && Math.abs(video.currentTime-t)<0.02
        }""",
            arg=target,
        )

    page.locator("#new-mobile" if mobile else '#sidebar [data-do="new"]').click()
    page.locator("details.roi > summary").click()
    expect(page.locator(".rp-note")).to_contain_text("视频")
    # A file selected while the other side is empty must be usable.
    page.locator("[name=after]").set_input_files(controls / "control-after.mp4")
    seek(3)
    expect(page.locator("[data-source=after]")).to_have_attribute("aria-pressed", "true")
    assert box() == [0, 55, 100, 100]
    page.locator("[name=before]").set_input_files(controls / "control-before.mp4")
    page.locator("[data-source=before]").click()
    seek(3)
    page.locator("[name=start]").fill("1.2")
    seek(2.5)
    page.locator("[name=start]").fill("2.2")
    seek(3)
    page.locator("[data-rp=play]").click()
    page.wait_for_function("() => document.querySelector('#region video').currentTime > 3.05")
    page.locator("[data-rp=play]").click()
    expect(page.locator("[data-rp=play]")).to_have_text("播放")
    page.locator("[data-rp=seek]").click()
    seek(3)
    draw(page, (0.27, 0.67), (0.73, 0.86), mobile)
    values = box()
    assert all(abs(v - target) < 1 for v, target in zip(values, [27, 67, 73, 86])), values
    encoded = page.locator("#request").evaluate("""form=>{
      const data = new FormData(form)
      return Array.from('xyuv', name=>Number(data.get(name)))
    }""")
    assert encoded == values
    page.locator("[name=old]").fill("PRICE 120")
    page.locator("[name=new]").fill("PRICE 980")
    page.locator("[data-source=after]").click()
    seek(3)
    assert box() == values
    page.locator(".roi").evaluate("el=>el.scrollIntoView({block:'center'})")
    capture(page, "region-mobile" if mobile else "region-desktop")
    draw(page, (0.73, 0.86), (0.84, 0.93), mobile)
    assert abs(box()[2] - 84) < 1 and abs(box()[3] - 93) < 1, box()
    draw(page, (0.555, 0.67), (0.575, 0.59), mobile)
    assert abs(box()[0] - 29) < 1 and abs(box()[1] - 59) < 1, box()
    page.locator("[name=x]").fill("21.5")
    assert page.locator(".rp-box").evaluate("el=>el.style.left") == "21.5%"
    page.locator("[data-rp=reset]").click()
    assert box() == [0, 55, 100, 100]
    page.locator("#srt").check()
    page.locator("[name=srt_a]").set_input_files(controls / "before.srt")
    page.locator("[name=srt_b]").set_input_files(controls / "after.srt")
    expect(page.locator("[data-rp=seek]")).to_be_enabled()
    seek(3)
    page.locator(".roi > summary").click()
    expect(page.locator("#region video")).to_have_count(0)
    page.locator(".roi > summary").click()
    seek(3)
    page.locator("[name=after]").set_input_files(
        dict(name="unsupported.mp4", mimeType="video/mp4", buffer=b"unsupported")
    )
    expect(page.locator(".rp-note")).to_contain_text("无法预览")
    expect(page.locator("[name=x]")).to_be_enabled()
    page.locator("[data-source=before]").click()
    seek(3)
    page.locator("button[data-mode=self]").click()
    expect(page.locator("#region video")).to_have_count(0)
    page.locator("button[data-mode=pair]").click()
    page.locator("[name=before]").set_input_files(controls / "control-before.mp4")
    page.locator(".roi > summary").click()
    seek(3)
    page.keyboard.press("Escape")
    page.wait_for_function("() => window.activeVideoURLs.size===0")


def verify_custom(page, store):
    # Intentionally stop at the first step. This synthetic image must never
    # appear as evidence of a completed edit or a successful native session.
    original = "QA 原字幕 · 401"
    revised = "QA 新字幕 · 509"
    page.locator('#sidebar [data-do="new"]').click()
    page.locator("[data-mode=trial]").click()
    page.locator("#custom").check()
    for key, value in dict(version="11.4.2", old=original, new=revised, start="4.2", end="5.8").items():
        page.locator("#fields [name=" + key + "]").fill(value)
    expect(page.locator("#submit")).to_contain_text("副本")
    capture(page, "custom-request")
    page.locator("#submit").click()
    message = page.locator("#fields .instruction")
    expect(message).to_contain_text("副本")
    expect(message).to_contain_text(original)
    assert "PRICE 120" not in message.inner_text()
    assert "editproof-sample" not in message.inner_text()
    trial_id = page.evaluate("localStorage.getItem('editproof-trial')")
    folder = store.directory.parent / "trials" / trial_id
    assert folder.is_relative_to(store.directory.parent)
    assert not list(folder.glob("*.mp4")) and not list(folder.glob("*.srt"))
    assert (folder / "edit-request.json").is_file()
    page.locator("#fields select[name=status]").select_option("unknown")
    image = Image.new("RGB", (560, 128), "#152434")
    draw = ImageDraw.Draw(image)
    draw.rectangle((25, 24, 31, 103), fill="#60e5b2")
    draw.text((54, 25), "QA SAMPLE", font=ImageFont.load_default(size=26), fill="white")
    draw.text(
        (54, 70), "No native operation performed", font=ImageFont.load_default(size=20), fill="#a3bdce"
    )
    data = BytesIO()
    image.save(data, "PNG")
    page.locator("#fields [name=photo]").set_input_files(
        dict(name="qa-sample.png", mimeType="image/png", buffer=data.getvalue())
    )
    capture(page, "custom-incomplete")
    page.locator("#submit").click()
    expect(page.locator("#submit")).to_have_text("生成报告")
    page.locator("#submit").click()
    expect(page.locator("h1")).to_contain_text("未完成", timeout=30000)
    expect(page.locator(".observations img")).to_have_count(1)
    page.wait_for_function("() => document.querySelector('.observations img')?.naturalWidth===560")
    report = store.read(page.url.split("#")[-1])
    assert report["scope"] == "session"
    assert report["verdict"]["status"] != "pass" and not report["verdict"]["editable_verified"]
    assert next(c for c in report["checks"] if c["id"] == "native.opened")["status"] == "unknown"
    text = json.dumps(report, ensure_ascii=False)
    assert original not in text and revised not in text
    with Image.open(store.asset(report["id"], report["screens"]["opened"])) as attachment:
        assert attachment.convert("RGB").tobytes() == image.tobytes()
    capture(page, "custom-report")
    page.locator(".observations button").click()
    page.wait_for_function("() => document.querySelector('#info .zoom')?.naturalWidth===560")
    page.keyboard.press("Escape")
    print("Custom copy flow: stopped as unknown, QA-only attachment rendered and verified.", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--report", help="Optional local report ID to copy for screenshots")
    parser.add_argument("--custom-only", action="store_true")
    options = parser.parse_args()
    QA.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=QA, prefix="region-") as tmp:
        store, controls, selected = prepare(Path(tmp))
        report = copy_report(store, options.report) if options.report else selected["positive"]
        errors = []
        with server(store) as url, sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            try:
                for mobile in [False] if options.custom_only else [False, True]:
                    screen = dict(width=390, height=844) if mobile else dict(width=1500, height=1060)
                    context = browser.new_context(
                        locale="zh-CN", viewport=screen, is_mobile=mobile, has_touch=mobile
                    )
                    page = context.new_page()
                    page.set_default_timeout(12000)
                    page.on("pageerror", lambda e: errors.append(str(e)))
                    page.add_init_script("""
                    window.activeVideoURLs = new Set()
                    const make = URL.createObjectURL.bind(URL), drop = URL.revokeObjectURL.bind(URL)
                    URL.createObjectURL = file => {
                      const url=make(file)
                      if (file instanceof File) window.activeVideoURLs.add(url)
                      return url
                    }
                    URL.revokeObjectURL = url => {window.activeVideoURLs.delete(url);drop(url)}
                    """)
                    page.goto(url + "#" + report["id"])
                    expect(page.locator("h1")).to_have_text(report["title"])
                    ready(page)
                    if not options.custom_only:
                        capture(page, report["scope"] + ("-mobile" if mobile else "-desktop"))
                        verify(page, controls, mobile)
                    if not mobile:
                        verify_custom(page, store)
                    context.close()
                assert not errors, errors
            finally:
                browser.close()
    print("EditProof headless checks passed.")


if __name__ == "__main__":
    main()
