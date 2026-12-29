"""Check the packaged HTML with locally generated fixtures in offline Chromium."""
from io import BytesIO
from pathlib import Path
import re
from zipfile import ZipFile

from PIL import Image, PngImagePlugin
from playwright.sync_api import expect, sync_playwright


HTML = Path(__file__).resolve().parents[2] / "dist" / "frame-vote.html"
COLOURS = [(210, 63, 36), (190, 79, 200), (16, 151, 54), (85, 64, 237), (231, 195, 30)]


def input_files():
    files = []
    for i, colour in enumerate(COLOURS):
        out = BytesIO()
        metadata = PngImagePlugin.PngInfo()
        metadata.add_text("Comment", "SECRET fixture EXIF " + str(i))
        image = Image.new("RGB", (200, 250) if i % 2 else (300, 160), colour)
        image.save(out, format="PNG", pnginfo=metadata)
        files.append({"name": "PRIVATE.png", "mimeType": "image/png", "buffer": out.getvalue()})
    return files


def download(page, name):
    with page.expect_download() as item:
        page.get_by_role("button", name=name, exact=True).click()
    return item.value.path().read_bytes()


def run(page):
    page.goto(HTML.as_uri())
    page.locator('[data-do="demo"]').click()
    expect(page.locator(".review")).to_contain_text("换位后结论相反")
    expect(page.locator(".review")).to_contain_text("示例")
    page.locator('[data-do="back"]').click()
    expect(page.locator(".downloads img")).to_have_count(4)

    fixtures = input_files()
    page.locator('input[name="files"]').set_input_files(fixtures)
    page.locator('select[name="capacity"]').select_option("4")
    page.locator('#materials [type="submit"]').click()
    expect(page.locator(".downloads img")).to_have_count(4)
    expect(page.locator(".prompt")).not_to_contain_text("示例模式")
    replies, seen = [], {}
    for i in range(2):
        page.select_option("#switch", str(i))
        prompt = page.locator("#question").input_value()
        assert "PRIVATE" not in prompt
        for name, tags in re.findall(r"^(vote-.-\d+\.jpg)\s+(.+)$", prompt, re.M):
            data = download(page, name)
            assert b"SECRET" not in data and b"PRIVATE" not in data
            sheet = Image.open(BytesIO(data))
            assert not sheet.getexif()
            for pos, tag in enumerate(tags.split("、")):
                pixel = sheet.getpixel((306 + (pos % 2) * 588, 219 + (pos // 2) * 456))
                distances = [sum(abs(a-b) for a, b in zip(pixel, c)) for c in COLOURS]
                index = distances.index(min(distances))
                assert distances[index] < 10
                seen.setdefault(index, []).append(pos)
                status = "留" if index in (0, 2) else "弃"
                replies.append(f"{tag} | {status} | 色彩判断")
    assert len(seen) == len(fixtures)
    assert all(len(set(v)) == len(v) == 2 for v in seen.values())
    page.fill("#reply", "\n".join(replies[:-1]))
    page.locator('[data-do="evaluate"]').click()
    expect(page.locator(".review")).to_contain_text("漏答")
    expect(page.locator("#follow")).to_have_value(re.compile(replies[-1].split()[0]))
    page.fill("#add", replies[-1])
    page.locator('[data-do="merge"]').click()
    expect(page.locator(".conclusion.ok")).to_be_visible()
    with ZipFile(BytesIO(download(page, "frame-vote-picks.zip"))) as archive:
        assert len(archive.namelist()) == 2
        assert {archive.read(name) for name in archive.namelist()} == {
            fixtures[i]["buffer"] for i in (0, 2)
        }
    report = download(page, "frame-vote.csv").decode("utf-8-sig")
    assert report.count("PRIVATE.png") >= 5
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")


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
            print("Frame Vote OK: offline demo, 4 sheets, 5 blind pairs, partial repair and lossless ZIP")
        finally:
            browser.close()
