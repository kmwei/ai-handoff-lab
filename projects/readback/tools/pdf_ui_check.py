"""Exercise the shipped file:// app offline, with a synthetic PDF and no model calls."""

import io
import json
from pathlib import Path
import re
import tempfile

from PIL import Image, ImageDraw
from playwright.sync_api import expect, sync_playwright
from pypdf import PdfReader
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas


APP = Path(__file__).resolve().parents[1] / "dist" / "Readback.html"
FILENAME = "回读离线测试资料.pdf"
TEXTS = [
    "白桦湿地公园春季开放通告。观鸟木栈道于四月十九日上午九点开始接待访客，单日上限为七百人。游客可在东门借用望远镜，闭园前记得归还。",
    "儿童图书交换会安排。前往风车小屋的读者请携带两册闲置绘本，每位登记者可以选择三张插画明信片。场内提供铅笔和彩纸，方便大家制作读书卡。",
    "",
    "港口渡船临时改线告示。白帆号将于本周六上午八时十五分从旧码头出发，沿南岸绕行两座灯塔。乘客请提前十二分钟在红色顶棚下排队检票。",
    "蓝莓采摘园亲子活动说明。六月十二日入园后向工作人员领取竹篮和遮阳帽，下午四点统一在木屋称重。每个家庭凭门票可免费带走两斤新鲜果实。",
]
COLOURS = ["#cf481f", "#214371", "#126649", "#a34f90", "#5231be"]


def fixture():
    """Five marked pages, including a real page with only a raster image."""
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    buf = io.BytesIO()
    doc = canvas.Canvas(buf, pagesize=(900, 540))
    doc.setTitle("不应随补发包携带的标题")
    for text, colour in zip(TEXTS, COLOURS):
        if text:
            doc.setFillColor(colour)
            doc.rect(0, 0, 900, 110, stroke=0, fill=1)
            doc.setFillColor("#172434")
            doc.setFont("STSong-Light", 17)
            doc.drawString(40, 405, text[:38])
            doc.drawString(40, 370, text[38:])
        else:
            scan = Image.new("RGB", (900, 540), colour)
            ImageDraw.Draw(scan).ellipse((300, 100, 600, 400), fill="#ffd585")
            doc.drawImage(ImageReader(scan), 0, 0, 900, 540)
        doc.showPage()
    doc.save()
    return buf.getvalue()


def download(page, action):
    with page.expect_download(timeout=30_000) as result:
        page.locator(f'[data-do="{action}"]').click()
    item = result.value
    assert not item.failure(), item.failure()
    return item.path().read_bytes()


def check_ui(page, raw):
    def button(action):
        return page.locator(f'[data-do="{action}"]')

    def layout():
        width, total = page.evaluate("() => [innerWidth, document.documentElement.scrollWidth]")
        assert total <= width + 1, f"horizontal overflow at {width}px -> {total}px"

    page.goto(APP.as_uri())
    page.locator("#currentfile").set_input_files(
        {"name": FILENAME, "mimeType": "application/pdf", "buffer": raw})
    expect(page.locator(".imported")).to_contain_text("5 页")
    expect(page.locator(".imported")).to_contain_text("扫描")
    button("preview-current").click()
    expect(page.locator("#pvtext")).to_contain_text("白桦湿地公园")
    page.wait_for_function("() => document.querySelector('#pvimage img')?.naturalWidth === 1000")
    page.select_option("#pv", "2")
    expect(page.locator("#pvtext")).to_contain_text("没有可读取的文字")
    page.wait_for_function("() => document.querySelector('#pvimage img')?.naturalWidth === 1000")
    button("close").click()

    # Generate a response using just the source and public prompt.
    button("generate").click()
    prompt = page.locator("#prompt").input_value()
    answers = []
    for qid, literal in re.findall(r"^(Q\d+)\s*\|\s*(.+)$", prompt, re.M):
        anchor = "".join(json.loads(literal).split())
        candidates = [s for s in TEXTS if anchor in s]
        assert len(candidates) == 1, anchor
        answers.append(qid + " | " + candidates[0].split(anchor, 1)[1][:36])
    assert len(answers) >= 2, prompt
    page.fill("#reply", "\n".join(answers))
    button("grade").click()
    expect(page.locator("details.result.hit")).to_have_count(len(answers))
    button("again").click()

    # Pick a strict subset, one scan and two text pages.
    button("codemode").click()
    if not page.locator(".settings").evaluate("e => e.open"):
        page.locator(".settings summary").click()
    page.fill("#range", "1,3,5")
    button("generate").click()
    expect(button("downloadPDF")).to_be_visible()
    code_prompt = page.locator("#prompt").input_value()
    assert re.findall(r"\bQ\d+\b", code_prompt) == [f"Q{i:02}" for i in range(1, 7)]
    test_copy = download(page, "downloadPDF")
    marked = PdfReader(io.BytesIO(test_copy))
    assert len(marked.pages) == 5
    responses = []
    for index, pdf_page in enumerate(marked.pages):
        layer = pdf_page.extract_text()
        if index % 2:
            assert "READBACK" not in layer
            continue
        assert "READBACK" in layer, layer
        pairs = re.findall(r"(Q\d{2})\s*([A-Z2-9]{6})", layer)
        assert len(pairs) == 1 and pairs[0][0] == f"Q{index+1:02}", layer
        assert f"Q{index+2:02}" not in layer and pairs[0][1] not in code_prompt
        responses.append(" | ".join(pairs[0]))

    page.fill("#reply", "\n".join(responses))
    button("grade").click()
    expect(page.locator(".channels")).to_contain_text("文字码命中 3 / 3")
    expect(page.locator(".channels")).to_contain_text("图片码命中 0 / 3")
    expect(page.locator("details.result.hit")).to_have_count(3)
    expect(page.locator("details.result.miss")).to_have_count(3)
    layout()
    page.set_viewport_size({"width": 390, "height": 844})
    layout()

    button("export").click()
    report = download(page, "report").decode("utf-8")
    assert FILENAME not in report and all(r.split(" | ")[1] not in report for r in responses)
    button("subset").click()
    expect(page.locator("#modal")).to_contain_text("1、3、5")
    packet = download(page, "makeSubset")
    resend = PdfReader(io.BytesIO(packet))
    assert len(resend.pages) == 3
    assert not resend.metadata.title and not resend.attachments
    for original, sheet in zip((1, 3, 5), resend.pages):
        assert sheet.extract_text().strip() == f"ORIGINAL PAGE {original}"
        assert len(sheet.images) == 1
        pixels = sheet.images[0].image.convert("RGB")
        expected = Image.new("RGB", (1, 1), COLOURS[original - 1]).getpixel((0, 0))
        actual = pixels.getpixel((16, pixels.height - 16))
        assert max(abs(a - b) for a, b in zip(actual, expected)) < 10, (actual, expected)

    button("retry").click()
    expect(page.locator("#prompt")).to_be_visible()
    assert re.findall(r"\bQ\d+\b", page.locator("#prompt").input_value()) == ["Q02", "Q04", "Q06"]
    with tempfile.TemporaryDirectory() as folder:
        report_path = Path(folder, "report.html")
        report_path.write_text(report, encoding="utf-8")
        page.goto(report_path.as_uri())
        content = page.locator("body").inner_text()
        assert re.search(r"文字码(?:命中)?\s*3\s*/\s*3", content), content
        assert re.search(r"图片码(?:命中)?\s*0\s*/\s*3", content), content
    return {"source_answers": len(answers), "text_hits": 3, "image_hits": 0,
            "resent_pages": [1, 3, 5], "copy_bytes": len(test_copy), "resend_bytes": len(packet)}


def main():
    if not APP.exists():
        raise FileNotFoundError("Run npm run build before this test")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            page = browser.new_page(offline=True, accept_downloads=True,
                                    viewport={"width": 1366, "height": 950})
            page.set_default_timeout(12_000)
            failures = []
            page.on("pageerror", lambda err: failures.append(str(err)))
            page.on("console", lambda msg: failures.append(msg.text) if msg.type == "error" else None)
            page.on("request", lambda req: failures.append(req.url)
                    if not req.url.startswith(("file:", "data:", "blob:")) else None)
            try:
                result = check_ui(page, fixture())
            except Exception:
                print(page.locator("body").inner_text()[:700], failures)
                raise
            assert not failures, failures
            print(json.dumps(result))
        finally:
            browser.close()


if __name__ == "__main__":
    main()
