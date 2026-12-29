"""Offline UI tests. Build first, then run python tools/ui_check.py with Playwright installed."""
import io
import json
from pathlib import Path
import re
import zipfile
from xml.sax.saxutils import escape

from playwright.sync_api import Error, expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
HTML = ROOT / "dist" / "Readback.html"
RUNS = ROOT / ".runs"
NOTES = [
    "春季讲座安排在四月第三个周五的下午，开放时间从三点持续到五点。请到红砖大楼入口核验预约短信，带上一本笔记本，资料讲义由工作人员提供。",
    "本次研讨会采用线上预约制，每人仅限预订一张。现场成人票的统一售价为 128 元，十二岁以下儿童由家长陪同免费入场。票价已含一杯青柠气泡水与手绘地图。",
    "抵达车站的参会者可以乘坐蓝色巴士前往文化中心，最后一趟接驳车于傍晚六点出发。请避开东侧正在维修的人行道，北面林荫路照常开放。",
    "讨论结束后将开放观众提问，志愿者会在主舞台旁收集纸质提问卡。来不及现场回复的问题，将在活动结束后的三个工作日内邮件答复。",
    "自行车可以停靠在西侧围墙外的停车棚，请自备车锁。小型汽车请沿公园路驶入公共停车场，保留入场凭证以便领取停车优惠券。",
    "遗失物品请向服务台登记，主办方将统一收存十个工作日。工作人员只会通过活动报名时所留的联系方式通知失主，认领时请描述物品的颜色与形状。",
]
CURRENT = "\n".join(NOTES)
OLD = CURRENT.replace("128 元", "98 元")


def word_input():
    """Produce a small, self-contained Office package without extra Python dependencies."""
    target = io.BytesIO()
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as doc:
        doc.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                     '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                     '<Default Extension="xml" ContentType="application/xml"/>'
                     '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
        doc.writestr("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                     '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
        doc.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
                     "".join("<w:p><w:r><w:t>" + escape(p) + "</w:t></w:r></w:p>" for p in NOTES) +
                     '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>HIDDEN_SENTINEL</w:t></w:r></w:p></w:body></w:document>')
    return {"name": "春季讲座.docx", "mimeType": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "buffer": target.getvalue()}


def click(page, action):
    page.locator(f'[data-do="{action}"]').first.click()


def layout(page, label):
    size = page.evaluate("() => [document.documentElement.clientWidth,document.documentElement.scrollWidth]")
    assert size[1] <= size[0] + 1, (label, size)


def capture(page, label):
    layout(page, label)
    page.evaluate("() => window.scrollTo(0,0)")
    page.mouse.move(0, 0)
    page.screenshot(path=RUNS / (label + ".png"), full_page=True, animations="disabled")
    print("Screenshot", label, flush=True)


def download(page, action, file):
    with page.expect_download() as pending:
        click(page, action)
    path = RUNS / file
    pending.value.save_as(path)
    return path


def progress(page, filename):
    click(page, "save")
    path = download(page, "saveNow", filename + ".readback")
    return json.loads(path.read_text(encoding="utf8")), path


def report(page, include=False):
    click(page, "export")
    expect(page.locator("#includeText")).not_to_be_checked()
    if include:
        page.locator("#includeText").check()
    file = download(page, "report", "ui-full.html" if include else "ui-private.html")
    return file.read_text(encoding="utf8")


def demo(page, mobile=False):
    click(page, "demo")
    expect(page.locator(".result.hit")).to_have_count(4)
    expect(page.locator(".result.old")).to_have_count(1)
    expect(page.locator(".result.miss")).to_have_count(1)
    capture(page, "mobile-result" if mobile else "result")
    click(page, "pending")
    expect(page.locator(".result")).to_have_count(2)
    click(page, "all")
    click(page, "repair")
    repair = page.locator("#repair").input_value()
    assert "128 元" in repair and "98 元" not in repair and "失物" in repair
    assert "接驳车" not in repair
    layout(page, "repair")
    click(page, "close")
    if not mobile:
        censored = report(page)
        full = report(page, include=True)
        for private in ("海风市集", "128 元", "98 元", "定位原文"):
            assert private in full and private not in censored, private
        assert "4 / 6" in censored and "未回答" in censored
    click(page, "retry")
    expect(page.locator("#reply")).to_be_visible()
    assert len(re.findall(r"(?m)^Q\d+ \|", page.locator("#prompt").input_value())) == 2
    click(page, "back")
    click(page, "retry")
    click(page, "mock")
    assert len(page.locator("#reply").input_value().splitlines()) == 2
    capture(page, "mobile-retry" if mobile else "retry")
    click(page, "grade")
    expect(page.locator(".result.hit")).to_have_count(6)
    expect(page.locator("#round option")).to_have_count(2)
    page.locator("#round").select_option("0")
    expect(page.locator(".result.old")).to_have_count(1)
    expect(page.locator(".result.miss")).to_have_count(1)
    click(page, "latest")
    expect(page.locator(".result.hit")).to_have_count(6)
    layout(page, "latest")
    if mobile:
        return
    session, file = progress(page, "ui-demo")
    assert len(session["rounds"]) == 2
    page.reload()
    page.locator("#sessionfile").set_input_files(file)
    click(page, "confirmOpen")
    expect(page.locator(".result.hit")).to_have_count(6)
    expect(page.locator("#round option")).to_have_count(2)
    click(page, "edit")
    original = page.locator("#revise").input_value()
    assert original == session["rounds"][-1]["reply"]
    page.locator("#revise").fill("")
    click(page, "revise")
    expect(page.locator("#revise")).to_be_visible()
    page.locator("#revise").fill(original)
    click(page, "revise")
    expect(page.locator(".result.hit")).to_have_count(6)
    expect(page.locator("#round option")).to_have_count(2)
    click(page, "try")
    click(page, "mock")
    click(page, "grade")
    expect(page.locator(".result.old")).to_have_count(1)
    click(page, "home")
    click(page, "close")
    expect(page.locator(".result.old")).to_have_count(1)
    click(page, "home")
    click(page, "reset")
    expect(page.locator("#currentfile")).to_be_attached()

def run():
    RUNS.mkdir(exist_ok=True)
    if not HTML.is_file():
        raise RuntimeError("Run npm run build first.")
    with sync_playwright() as pw:
        try:
            browser = pw.chromium.launch(headless=True)
        except Error:
            browser = pw.chromium.launch(channel="msedge", headless=True)
        errors = []
        requests = []
        try:
            pages = []
            for width, height, mobile in [(1440, 960, False), (390, 844, True)]:
                ctx = browser.new_context(viewport={"width": width, "height": height}, locale="zh-CN",
                                          is_mobile=mobile, has_touch=mobile, offline=True, accept_downloads=True)
                ctx.on("request", lambda req: requests.append(req.url[:200]) if req.url.startswith(("http:", "https:")) else None)
                page = ctx.new_page()
                page.set_default_timeout(5000)
                page.on("pageerror", lambda error: errors.append(str(error)))
                page.on("console", lambda msg: errors.append(msg.text[:400]) if msg.type == "error" else None)
                page.goto(HTML.as_uri())
                expect(page.locator("[data-do=demo]")).to_be_visible()
                capture(page, "mobile" if mobile else "home")
                pages.append(page)
            desktop, phone = pages
            page = desktop
            demo(desktop)
            print("OK desktop demo, reports, restore and rounds", flush=True)
            page = phone
            demo(phone, True)
            print("OK mobile demo", flush=True)
            page = desktop
            manual(desktop)
            focused(desktop)
            print("OK required phrase, rejected mismatch, restored focus and old price", flush=True)
            word(desktop)
            print("OK manual + Office", flush=True)
            assert not requests, requests
            assert not errors, errors
            print("PASS offline UI; no external requests or browser errors.")
        except Exception:
            print("Browser errors", errors, "requests", requests)
            if "page" in locals():
                page.screenshot(path=RUNS / "ui-failure.png", full_page=True)
                print(page.locator("body").inner_text()[:800])
            raise
        finally:
            browser.close()

def manual(page):
    click(page, "help")
    expect(page.locator("#modal")).to_contain_text("旧版")
    click(page, "close")
    click(page, "generate")
    expect(page.locator("#error")).not_to_be_empty()
    click(page, "paste-current")
    page.locator("#currenttext").fill(CURRENT)
    page.locator("#compare").check()
    click(page, "paste-old")
    page.locator("#oldtext").fill(OLD)
    page.locator(".settings > summary").click()
    page.locator("#limit").select_option("2")
    page.locator("#lang").select_option("en")
    page.locator("#range").fill("4-99")
    click(page, "generate")
    expect(page.locator("#error")).to_contain_text("序号")
    page.locator("#range").fill("1-4")
    click(page, "generate")
    expect(page.locator("#prompt")).to_be_visible()
    prompt = page.locator("#prompt").input_value()
    assert "anchor" in prompt and "128 元" not in prompt and "98 元" not in prompt
    assert len(re.findall(r"(?m)^Q\d+ \|", prompt)) == 2
    click(page, "back")
    click(page, "preview-old")
    page.locator("#pv").select_option("1")
    expect(page.locator("#pvtext")).to_contain_text("98 元")
    click(page, "close")
    click(page, "edittext-current")
    expect(page.locator("#currenttext")).to_have_value(CURRENT)
    click(page, "generate")
    expect(page.locator("#reply")).to_be_visible()
    click(page, "grade")
    expect(page.locator("#error")).not_to_be_empty()
    page.locator("#reply").fill("没有提供题号。")
    click(page, "grade")
    expect(page.locator("#error")).to_contain_text("题号")
    session, _ = progress(page, "ui-before")
    probes = session["probes"]
    assert len(probes) == 2 and sum(bool(p["previous"]) for p in probes) == 1
    assert session["lang"] == "en" and not session["demo"] and not session["rounds"]
    page.locator("#reply").fill("\n".join(p["id"] + " | " + (p["previous"] or p["expected"]) for p in probes))
    click(page, "grade")
    expect(page.locator(".result.hit")).to_have_count(1)
    expect(page.locator(".result.old")).to_have_count(1)
    click(page, "repair")
    repair = page.locator("#repair").input_value()
    assert "128 元" in repair and "98 元" not in repair and "current" in repair
    click(page, "close")
    click(page, "edit")
    page.locator("#revise").fill("\n".join(p["id"] + " | " + p["expected"] for p in probes))
    click(page, "revise")
    expect(page.locator(".result.hit")).to_have_count(2)
    expect(page.locator("#round")).to_have_count(0)
    click(page, "again")
    click(page, "preview-current")
    page.locator("#pv").select_option("1")
    expect(page.locator("#pvtext")).to_contain_text("128 元")
    click(page, "close")
    click(page, "home")
    click(page, "reset")


def focused(page):
    click(page, "paste-current")
    page.locator("#currenttext").fill(CURRENT)
    page.locator("#compare").check()
    click(page, "paste-old")
    page.locator("#oldtext").fill(OLD)
    page.locator(".settings > summary").click()
    phrase = page.locator("#focus")
    phrase.fill("不应静默截断输入的必查内容示例0123456789")
    click(page, "generate")
    expect(page.locator("#error")).to_contain_text("18")
    expect(phrase).to_have_value("不应静默截断输入的必查内容示例0123456789")
    phrase.fill("987654 元")
    click(page, "generate")
    expect(page.locator("#error")).not_to_be_empty()
    expect(page.locator("#prompt")).to_have_count(0)
    expect(phrase).to_have_value("987654 元")
    expect(page.locator("#currenttext")).to_have_value(CURRENT)
    expect(page.locator("#oldtext")).to_have_value(OLD)

    phrase.fill("128 元")
    click(page, "generate")
    expect(page.locator("#prompt")).to_be_visible()
    prompt = page.locator("#prompt").input_value()
    assert not re.search(r"(?:128|98)\s*元", prompt)
    page.locator("#reply").fill("未提交的回复")
    for action in ("back","shuffle"):
        click(page,action)
        expect(page.locator("#modal")).to_contain_text("放弃")
        click(page,"close")
        expect(page.locator("#reply")).to_have_value("未提交的回复")
    before, _ = progress(page, "ui-focus-before")
    marked = [probe for probe in before["probes"] if probe.get("focus")]
    assert len(marked) == 1
    target = marked[0]
    assert "128 元" in target["expected"] and "98 元" in target["previous"]
    assert target["anchor"] in prompt
    page.locator("#reply").fill("\n".join(
        p["id"] + " | " + (p["previous"] if p.get("focus") else p["expected"])
        for p in before["probes"]
    ))
    click(page, "grade")
    expect(page.locator(".result.old .focus-tag")).to_have_text("必查")
    expect(page.locator(".focus-tag")).to_have_count(1)
    expect(page.locator(".result.old dd ins").first).to_be_visible()
    saved, file = progress(page, "ui-focus")
    assert [p for p in saved["probes"] if p.get("focus")] == marked
    page.reload()
    page.locator("#sessionfile").set_input_files(file)
    click(page, "confirmOpen")
    expect(page.locator(".result.old .focus-tag")).to_have_text("必查")
    expect(page.locator(".result.old code")).to_have_text(target["id"])
    capture(page, "focus")
    click(page, "retry")
    expect(page.locator("#prompt")).to_have_value(re.compile(re.escape(target["anchor"])))
    page.locator("#reply").fill(target["id"] + " | " + target["expected"])
    click(page, "grade")
    expect(page.locator(".result.hit .focus-tag")).to_have_text("必查")
    expect(page.locator(".result.hit")).to_have_count(len(saved["probes"]))
    click(page, "home")
    click(page, "reset")


def word(page):
    page.locator("#currentfile").set_input_files({"name": "broken.docx", "mimeType": "application/zip", "buffer": b"bad"})
    expect(page.locator("#error")).not_to_be_empty()
    page.locator("#currentfile").set_input_files(word_input())
    click(page, "preview-current")
    expect(page.locator("#pvtext")).to_contain_text("春季讲座")
    click(page, "close")
    click(page, "generate")
    expect(page.locator("#reply")).to_be_visible()
    click(page, "shuffle")
    expect(page.locator("#app")).not_to_have_attribute("inert", "")
    session, file = progress(page, "ui-word")
    assert "HIDDEN_SENTINEL" not in str(session)
    assert not session["rounds"] and not session["demo"] and len(session["probes"]) >= 3
    original = page.locator("#prompt").input_value()
    page.reload()
    page.locator("#sessionfile").set_input_files({"name": "bad.readback", "mimeType": "application/json", "buffer": b"{}"})
    expect(page.locator("#error")).not_to_be_empty()
    page.locator("#sessionfile").set_input_files(file)
    click(page, "confirmOpen")
    expect(page.locator("#prompt")).to_have_value(original)
    page.locator("#reply").fill("\n".join(p["id"] + " | " + p["expected"] for p in session["probes"]))
    click(page, "grade")
    expect(page.locator(".result.hit")).to_have_count(len(session["probes"]))
    assert "春季讲座" not in report(page)
    assert "春季讲座.docx" in report(page, include=True)
    click(page, "edit")
    page.locator("#revise").fill('Q01 | <img src="https://example.invalid/">')
    click(page, "revise")
    expect(page.locator(".result img")).to_have_count(0)
    assert "<img " not in report(page, include=True)


if __name__ == "__main__":
    run()
