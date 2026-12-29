"""Offline end-to-end check for the Subtitle Loom standalone page."""
from pathlib import Path
import re

from playwright.sync_api import expect, sync_playwright


HTML = Path(__file__).resolve().parents[2] / "dist" / "subtitle-loom.html"


def run(page):
    page.goto(HTML.as_uri())
    page.locator('[data-do="demo"]').click()
    expect(page.locator('.conclusion.bad')).to_be_visible()
    for issue in ["漏答", "术语未统一", "同号答复冲突", "超速", "误答只读上下文"]:
        expect(page.locator(".review")).to_contain_text(issue)
    expect(page.get_by_role("button", name="subtitle-loom.srt", exact=True)).to_have_count(0)
    follow = page.locator("#follow").input_value()
    tags = re.findall(r"L[A-Z2-9]{4}-\d{4}", follow)
    assert [int(tag[-4:]) for tag in tags] == [1, 2, 4, 5, 6]
    answers = ["欢迎来到灯塔站。", "开灯！", "欢迎来到灯塔站。", "门口见。", "<i>明天见。</i>"]
    page.fill("#add", "\n".join(tag + " | " + answer for tag, answer in zip(tags, answers)))
    page.locator('[data-do="merge"]').click()
    with page.expect_download() as item:
        page.get_by_role("button", name="subtitle-loom.srt", exact=True).click()
    data = item.value.path().read_bytes().decode("utf-8")
    assert data.count("-->") == 6 and "走楼梯。\n跟着蓝线走。" in data
    page.reload()
    source = ("\ufeffWEBVTT\r\n\r\nNOTE private\r\n\r\none\r\n"
              "00:00.800 --> 00:04.200 align:start\r\nMeeting point\r\n")
    page.locator('[name="files"]').set_input_files({
        "name": "demo.vtt", "mimeType": "text/vtt", "buffer": source.encode()
    })
    page.locator('#materials [type="submit"]').click()
    prompt = page.locator("#question").input_value()
    assert "Meeting point" in prompt and "private" not in prompt and "-->" not in prompt
    tag = re.search(r"L[A-Z2-9]{4}-0001", prompt).group(0)
    page.fill("#reply", tag + " | 集合点")
    page.locator('[data-do="evaluate"]').click()
    expect(page.locator('.conclusion.ok')).to_be_visible()
    with page.expect_download() as item:
        page.get_by_role("button", name="subtitle-loom.vtt", exact=True).click()
    assert item.value.path().read_bytes().decode() == source.replace("Meeting point", "集合点")


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            page = browser.new_page(offline=True, accept_downloads=True)
            errors = []
            page.on("pageerror", lambda err: errors.append(str(err)))
            page.on("request", lambda req: errors.append(req.url)
                    if not req.url.startswith(("file:", "blob:", "data:")) else None)
            run(page)
            assert not errors, errors
            print("Subtitle Loom OK: offline demo, targeted repair, SRT export and exact WebVTT round-trip")
        finally:
            browser.close()
