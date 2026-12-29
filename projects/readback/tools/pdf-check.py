"""Offline synthetic browser fixture for tests/pdf.test.mjs, invoked over stdin."""
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile

from PIL import Image, features
from playwright.sync_api import sync_playwright
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas


def fixture(password=None):
    buf = io.BytesIO()
    sheet = canvas.Canvas(buf, pagesize=(480, 300), encrypt=password)
    sheet.setFont("STSong-Light", 20)
    sheet.drawString(20, 220, "原始合同：回读核验证据")
    sheet.drawString(20, 180, "报价金额为九百元")
    sheet.save()
    return base64.b64encode(buf.getvalue()).decode()


def jpeg2000():
    if not features.check("jpg_2000"):
        return None
    buf = io.BytesIO()
    Image.new("RGB", (80, 60), "#bb3322").save(buf, format="JPEG2000")
    return base64.b64encode(buf.getvalue()).decode()


def run(script):
    pdfmetrics.registerFont(UnicodeCIDFont("STSong-Light"))
    script = script.replace("</script", "<\\/script").replace("\r\n", "\n")
    digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
    csp = (
        f"default-src 'none'; script-src 'sha256-{digest}' 'wasm-unsafe-eval' blob:; "
        "style-src 'unsafe-inline'; worker-src blob:; img-src data: blob:; "
        "font-src data: blob:; connect-src blob:; object-src 'none'"
    )
    html = (
        '<!doctype html><meta charset="utf-8">'
        f'<meta http-equiv="Content-Security-Policy" content="{csp}">'
        f'<script type="module">{script}</script>'
    )
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        path = Path(tmp, "pdf-check.html")
        path.write_text(html, encoding="utf-8", newline="")
        browser = pw.chromium.launch(headless=True)
        try:
            page = browser.new_page(offline=True)
            failures = []
            page.on("pageerror", lambda err: failures.append(str(err)))
            page.on("console", lambda msg: failures.append(msg.text)
                    if msg.type == "error" else None)
            requests = []
            page.on("request", lambda req: requests.append(req.url)
                    if not req.url.startswith(("file:", "data:", "blob:")) else None)
            page.goto(path.as_uri())
            if failures:
                raise AssertionError(failures)
            result = page.evaluate("args => window.pdfChecks(...args)",
                                   [fixture(), fixture("local-only"), jpeg2000()])
            if requests or failures:
                raise AssertionError((requests, failures))
            print(json.dumps(result, ensure_ascii=True))
        finally:
            browser.close()


if __name__ == "__main__":
    run(sys.stdin.buffer.read().decode("utf-8"))
