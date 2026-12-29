"""Rules for evidence. Passing a synthetic fixture never proves an editing session."""

from __future__ import annotations
from dataclasses import dataclass
from pathlib import Path
import hashlib
import json
import math
import re
import unicodedata

STEPS = {
    "opened": "原稿在剪映中打开",
    "edited": "在剪映中修改目标字幕",
    "saved": "保存并离开工程",
    "reopened": "重新打开同一工程",
    "exported": "重开后导出",
}
OUTCOMES = {"pass": "通过", "warn": "需复核", "fail": "异常", "unknown": "未验证"}
SCOPES = {
    "control": "合成对照",
    "pair": "成片对比",
    "native": "剪映实测",
    "draft": "草稿预检",
    "draft-diff": "草稿差异",
    "session": "剪映操作记录",
}


def canonical(value):
    return "".join(unicodedata.normalize("NFKC", value).casefold().split())


@dataclass(frozen=True)
class Plan:
    start: float = 2.2
    end: float = 3.8
    roi: tuple[float, float, float, float] = (0.0, 0.55, 1.0, 1.0)
    old: str = "PRICE 120"
    new: str = "PRICE 980"

    def __post_init__(self):
        if not (0 <= self.start < self.end <= 86400) or self.end - self.start < 0.12:
            raise ValueError("时间范围无效，修改时段至少需要 0.12 秒")
        if len(self.roi) != 4:
            raise ValueError("需要左、上、右、下四个比例")
        x, y, u, v = self.roi
        if not (0 <= x < u <= 1 and 0 <= y < v <= 1 and u - x >= 0.01 and v - y >= 0.01):
            raise ValueError("字幕区域须在画面内，宽、高各至少占 1%")
        if any(not isinstance(s, str) or not s.strip() or len(s) > 200 for s in (self.old, self.new)):
            raise ValueError("请填写 1 至 200 字的原文和新文")
        if canonical(self.old) == canonical(self.new):
            raise ValueError("忽略空白和大小写后，目标文字需要发生变化")

    def public(self):
        # Captions may contain client information. Plaintext does not enter JSON.
        return {
            "start": self.start,
            "end": self.end,
            "roi": list(self.roi),
            "old_length": len(self.old),
            "new_length": len(self.new),
        }


def digest(path: Path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def check(key, label, status, message, **metrics):
    row = {"id": key, "label": label, "status": status, "message": message}
    if metrics:
        row["metrics"] = metrics
    return row


def load_manifest(path: Path):
    if not path.is_file() or path.stat().st_size > 512 * 1024:
        raise ValueError("未找到有效的剪映现场记录")
    data = json.loads(path.read_text("utf-8-sig"))
    if not isinstance(data, dict) or not isinstance(data.get("steps"), list):
        raise ValueError("现场记录缺少步骤列表")
    return data


def native_checks(data, hashes):
    """Check ordered observations and bind the recorded run to both bytestrings.

    A manifest represents operator evidence, not a cryptographically authenticated
    identity. Its provenance must still be checked by the person accepting it.
    """
    rows = []
    steps = [s for s in data.get("steps", []) if isinstance(s, dict)]
    observed = [s.get("id") for s in steps]
    order_ok = observed == list(STEPS) and len(steps) == len(data.get("steps", []))
    for key, label in STEPS.items():
        candidates = [s for s in steps if s.get("id") == key]
        entry = candidates[0] if len(candidates) == 1 else {}
        status = entry.get("status", "unknown")
        if not isinstance(status, str) or status not in OUTCOMES:
            status = "unknown"
        note = str(entry.get("message", "缺少唯一的现场记录"))[:280]
        rows.append(check("native." + key, label, status, note))
    from datetime import datetime

    try:
        moments = [datetime.fromisoformat(s["observed"]) for s in steps]
        timed = all(t.tzinfo is not None for t in moments) and moments == sorted(moments)
    except (TypeError, ValueError, KeyError):
        timed = False
    identified = (
        data.get("method") == "operator-observed"
        and timed
        and bool(re.fullmatch(r"EditProof-[a-zA-Z0-9-]{5,40}", str(data.get("project", ""))))
        and bool(re.fullmatch(r"\d+(?:\.\d+){1,4}", str(data.get("version", ""))))
    )
    rows.append(
        check(
            "native.session",
            "工程与现场记录",
            "pass" if identified else "unknown",
            "已记录测试工程、软件版本和各步时间。"
            if identified
            else "缺少有效的操作时间、工程名或版本。",
        )
    )
    rows.append(
        check(
            "native.order",
            "操作顺序",
            "pass" if order_ok else "unknown",
            "打开、修改、保存、重开、导出顺序完整。" if order_ok else "步骤缺失、重复或乱序。",
        )
    )
    value = "unknown"
    message = "需要两份导出物和对应的 SHA-256 指纹。"
    claimed = [data.get(k + "_sha256", "") for k in ("before", "after")]
    if hashes and all(isinstance(x, str) and re.fullmatch("[0-9a-fA-F]{64}", x) for x in claimed):
        matches = all(hashes.get(k) == x.lower() for k, x in zip(("before", "after"), claimed))
        value = "pass" if matches else "fail"
        message = "本次视频与现场记录指纹一致。" if matches else "视频与现场记录不匹配，不接受本次证据。"
    rows.append(check("native.binding", "两次导出指纹", value, message))
    return rows


def decide(scope, rows):
    if scope not in SCOPES:
        raise ValueError("未知验收类型")
    mapped = {r["id"]: r["status"] for r in rows}
    if len(mapped) != len(rows) or any(s not in OUTCOMES for s in mapped.values()):
        raise ValueError("检查结果格式有误或标识重复")
    counts = {k: sum(v == k for v in mapped.values()) for k in OUTCOMES}
    required = set()
    if scope in ("control", "native", "pair"):
        required.update(
            "media." + v for v in ["metadata", "region", "outside", "drift", "freeze", "audio"]
        )
        required.add("ocr.caption")
    if scope == "native":
        required.add("native.distinct")
    if scope in ("native", "session"):
        required.update("native." + v for v in (*STEPS, "session", "order", "binding"))
    missing = sorted(required - set(mapped))
    if counts["fail"]:
        code = "fail"
        title = "发现异常"
        detail = next(r["message"] for r in rows if r["status"] == "fail")
    elif counts["unknown"] or counts["warn"] or missing or not rows or scope == "session":
        code = "warn" if counts["warn"] else "unknown"
        title = "需要人工复核" if code == "warn" else "证据不足"
        detail = (
            ("缺少检查项：" + "、".join(missing))
            if missing
            else next(
                (r["message"] for r in rows if r["status"] in ("warn", "unknown")),
                "暂时没有完整的验证材料。",
            )
        )
    else:
        code = "pass"
        title, detail = {
            "control": (
                "对照测试通过",
                "已验证检测器能识别预设改动。合成片未经过剪映，不能证明工程可编辑。",
            ),
            "pair": ("成片对比通过", "两份视频在抽检范围内符合预期。未验证工程保存与重开。"),
            "native": (
                "字幕修改通过",
                "现场记录与视频一致，已核对这次字幕修改。结论仅适用于本次工程、操作和软件版本。",
            ),
            "draft": ("结构预检通过", "仅核对可读取的工程结构。需在剪映中另行验证可编辑性。"),
            "draft-diff": ("结构对比通过", "草稿记录符合预期。未证明实际导出效果。"),
        }[scope]
    return dict(
        status=code,
        title=title,
        detail=detail,
        counts=counts,
        missing=missing,
        editable_verified=scope == "native" and code == "pass",
    )


def as_plain(value):
    if isinstance(value, dict):
        return {k: as_plain(v) for k, v in value.items() if not k.startswith("_")}
    if isinstance(value, (list, tuple)):
        return [as_plain(v) for v in value]
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if hasattr(value, "item"):
        return as_plain(value.item())
    return value
