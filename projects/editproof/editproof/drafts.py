"""Read-only inspection of plaintext Jianying timelines. No editor or media decoding."""

from __future__ import annotations

from collections import Counter
from hashlib import sha256
import json
import math
import os
from pathlib import Path, PureWindowsPath
import re
import stat


_BODIES = ("draft_content.json", "draft_info.json")
_MAX_BYTES = 32 * 1024 * 1024
_MEDIA = ("videos", "audios", "images", "photos")
_TEXT = ("texts", "captions", "subtitles")
_TIMELINE_FIELDS = (
    "duration",
    "fps",
    "canvas_config",
    "keyframes",
    "keyframe_graph_list",
    "relationships",
)
_MIRROR_FIELDS = (*_TIMELINE_FIELDS, "tracks", "materials")
_LOCAL_ID = re.compile(r"[\w-][\w.-]{0,127}")


def _check(code, label, status, message, **metrics):
    result = dict(id=code, label=label, status=status, message=message)
    return dict(result, metrics=metrics) if metrics else result


def _digest(value):
    data = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return sha256(data.encode("ascii")).hexdigest()


def _id(value):
    return value if isinstance(value, str) and value.strip() else None


def _time(value):
    return type(value) is int and 0 <= value <= 2**63 - 1


def _number(value):
    return type(value) in (float, int) and -1e100 < value < 1e100 and math.isfinite(value)


def _invalid(*_):
    raise ValueError


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError
    return obj


def _loads(text):
    value = json.loads(text, object_pairs_hook=_unique, parse_constant=_invalid)
    # Reject overflowed numbers such as 1e999 before producing any report.
    json.dumps(value, allow_nan=False)
    return value


def _remote(raw):
    return raw.startswith(("//", "\\\\", "\\")) or "://" in raw or "\x00" in raw


def _regular(path, root):
    """Never follow project-provided symlinks, directory junctions or device names."""
    for part in path.relative_to(root).parts:
        if part in (".", "..") or ":" in part or (os.name == "nt" and os.path.isreserved(part)):
            raise ValueError
        root = root / part
        info = root.lstat()
        if (
            stat.S_ISLNK(info.st_mode)
            or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise ValueError
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError
    return info


def _read(root, *parts):
    path = root.joinpath(*parts)
    try:
        info = _regular(path, root)
        if info.st_size > _MAX_BYTES:
            return "unknown", None
        with path.open("rb") as stream:
            head = stream.read(4096)
            if not head.removeprefix(b"\xef\xbb\xbf").lstrip().startswith(b"{"):
                return "unknown", None
            data = head + stream.read(_MAX_BYTES + 1 - len(head))
        if len(data) > _MAX_BYTES:
            return "unknown", None
        try:
            return "ok", _loads(data.decode("utf-8-sig"))
        except (ValueError, RecursionError):
            return "unknown", None
    except FileNotFoundError:
        return "missing", None
    except (OSError, ValueError):
        return "unknown", None


def _core(body):
    return _digest({key: body.get(key) for key in _MIRROR_FIELDS})


def _copies(root, *folder):
    bodies = []
    unknown = 0
    for filename in _BODIES:
        state, data = _read(root, *folder, filename)
        if state == "missing":
            continue
        if state == "ok" and ("tracks" in data or "materials" in data):
            bodies.append(data)
        else:
            unknown += 1
    return bodies, unknown


def _choose(root):
    """Select only a declared main timeline. Stale root mirrors are never a fallback."""
    folder = ()
    main = None
    try:
        (root / "Timelines").lstat()
    except FileNotFoundError:
        pass
    else:
        state, project = _read(root, "Timelines", "project.json")
        main = _id(project.get("main_timeline_id")) if state == "ok" else None
        if not main or not _LOCAL_ID.fullmatch(main) or main.endswith("."):
            return None, "unknown", "主时间线标识缺失或不可核实。"
        listed = project.get("timelines")
        if listed is not None and (
            not isinstance(listed, list)
            or sum(isinstance(item, dict) and item.get("id") == main for item in listed) != 1
        ):
            return None, "unknown", "时间线清单无法唯一对应主时间线。"
        folder = ("Timelines", main)
    bodies, unreadable = _copies(root, *folder)
    if unreadable or not bodies:
        return None, "unknown", "未取得可核验的明文时间线，未推测草稿内容。"
    body = bodies[0]
    if main and body.get("id") not in (None, "", main):
        return None, "unknown", "正文标识与声明的主时间线不符。"
    if len(bodies) > 1 and _core(body) != _core(bodies[1]):
        return None, "unknown", "同一目录的两份正文存在差异，无法确定使用哪一份。"
    mirrors, opaque = _copies(root) if main else (bodies[1:], 0)
    different = sum(_core(copy) != _core(body) for copy in mirrors)
    status = "warn" if different else "unknown" if opaque else "pass"
    message = (
        "根目录镜像与主时间线不同，可能未同步。"
        if different
        else "部分镜像不可读，无法核对。"
        if opaque
        else "可读副本的关键字段一致。"
        if mirrors
        else "未发现需要对照的其他副本。"
    )
    return (
        body,
        "timeline" if main else "root",
        _check(
            "draft.mirrors",
            "时间线镜像",
            status,
            message,
            compared=len(mirrors),
            different=different,
            unreadable=opaque,
        ),
    )


def _asset(raw, root, roots):
    if not _id(raw) or _remote(raw) or raw.startswith(("##", "file:", "asset:", "data:")):
        return "unknown"
    if os.name != "nt" and PureWindowsPath(raw).drive:
        return "unknown"
    path = Path(raw.replace("\\", "/"))
    if ".." in path.parts or (path.anchor and not path.is_absolute()):
        return "unknown"
    if not path.is_absolute():
        path = root / path
    allowed = next((folder for folder in roots if path.is_relative_to(folder)), None)
    if allowed is None:
        return "unknown"
    try:
        return "found" if _regular(path, allowed).st_size else "empty"
    except FileNotFoundError:
        return "missing"
    except (OSError, ValueError):
        return "unknown"


def _metadata(root):
    state, meta = _read(root, "draft_meta_info.json")
    links = {}
    if state == "ok":
        pools = meta.get("draft_materials")
        for pool in pools if isinstance(pools, list) else []:
            entries = pool.get("value") if isinstance(pool, dict) else None
            for item in entries if isinstance(entries, list) else []:
                if isinstance(item, dict) and (key := _id(item.get("id"))):
                    links[key] = _id(item.get("file_Path")) or _id(item.get("path"))
        return links, meta.get("tm_duration")
    return links, None


def _rich(raw):
    """Parse only known text fields. Retain attributes when masking the intended edit."""
    if isinstance(raw, str):
        if not raw.lstrip().startswith("{"):
            return raw, None, 0
        try:
            raw = _loads(raw)
        except (ValueError, RecursionError):
            return None, None, 1
    if not isinstance(raw, dict) or not isinstance(raw.get("text"), str):
        return None, None, 1
    text = raw["text"]
    masked = dict(raw, text=None)
    styles = raw.get("styles", [])
    if not isinstance(styles, list):
        return text, masked, 1
    lengths = {len(text), len(text.encode("utf-16-le", errors="surrogatepass")) // 2}
    problems = 0
    normalized = []
    for style in styles:
        if not isinstance(style, dict):
            problems += 1
            continue
        entry = style.copy()
        span = style.get("range")
        if span is not None:
            if (
                not isinstance(span, list)
                or len(span) != 2
                or not all(_time(n) for n in span)
                or not 0 <= span[0] < span[1] <= max(lengths)
            ):
                problems += 1
            elif span[0] == 0 and span[1] in lengths:
                entry["range"] = "whole-text"
            elif len(styles) == 1:
                problems += 1
        normalized.append(entry)
    if "styles" in raw:
        masked["styles"] = normalized
    return text, masked, problems


def _caption(material):
    masked = material.copy()
    field = "content" if "content" in material else "text"
    text, masked[field], issues = _rich(material.get(field))
    if not _id(text):
        issues += 1
    for other in ("text", "base_content"):
        if other == field or material.get(other) in (None, ""):
            continue
        echo, masked[other], errors = _rich(material[other])
        issues += errors + int(echo != text)
    words = material.get("words")
    last_ms = 0
    if words:
        if not isinstance(words, dict):
            issues += 1
        else:
            tokens, starts, ends = (words.get(k, []) for k in ("text", "start_time", "end_time"))
            if (
                not all(isinstance(seq, list) for seq in (tokens, starts, ends))
                or len(tokens) != len(starts)
                or len(starts) != len(ends)
                or not all(isinstance(word, str) for word in tokens)
                or not all(_time(a) and _time(b) and a <= b for a, b in zip(starts, ends))
            ):
                issues += 1
            elif tokens:
                issues += int("".join(tokens) != text or starts != sorted(starts))
                last_ms = max(ends)
                masked["words"] = dict(words, text=None)
    return text, masked, issues, last_ms


def _timerange(value):
    if isinstance(value, dict):
        start, length = value.get("start"), value.get("duration")
        if _time(start) and _time(length) and length > 0:
            return start, start + length
    return None


def _frames(segment, duration, counts, identity):
    groups = segment.get("common_keyframes") or []
    if not isinstance(groups, list):
        counts["bad_frames"] += 1
        return
    for group in groups:
        rows = group.get("keyframe_list") if isinstance(group, dict) else None
        if isinstance(group, dict) and _id(group.get("id")):
            identity(group, "frame_group")
        if not isinstance(rows, list):
            counts["bad_frames"] += 1
            continue
        last = -1
        for row in rows:
            counts["keyframes"] += 1
            if not isinstance(row, dict):
                counts["bad_frames"] += 1
                continue
            if _id(row.get("id")):
                identity(row, "frame_point")
            offset, values = row.get("time_offset"), row.get("values")
            if (
                not _time(offset)
                or not last < offset <= duration
                or not (
                    _id(row.get("string_value"))
                    or isinstance(values, list)
                    and values
                    and all(_number(v) for v in values)
                )
            ):
                counts["bad_frames"] += 1
            if _time(offset):
                last = offset


def _analyze(body, root, roots, counts, private):
    rows = {}
    groups = {}
    identities = set()
    used = set()
    active_text = {}
    masked_materials = {}
    caption_hashes = {}
    caption_data = {}
    paths, meta_duration = _metadata(root)
    fps = body.get("fps")
    tolerance = math.ceil(1_000_000 / fps) if _number(fps) and 1 <= fps <= 1000 else 1

    def identity(row, namespace):
        key = _id(row.get("id"))
        if not key:
            counts["absent_ids"] += 1
        elif (namespace, key) in identities:
            counts["duplicate_ids"] += 1
        else:
            identities.add((namespace, key))
        return key

    for group, materials in body["materials"].items():
        if not isinstance(materials, list):
            if materials is not None:
                counts["unsupported"] += 1
            continue
        masked_materials[group] = []
        for item in materials:
            if not isinstance(item, dict):
                counts["malformed"] += 1
                continue
            counts["materials"] += 1
            key = identity(item, "material")
            if not key:
                continue
            rows[key] = item
            groups[key] = group
            masked = item
            if group in _TEXT:
                text, masked, issues, last_ms = _caption(item)
                caption_hashes[_digest(key)] = _digest(text)
                caption_data[key] = issues, last_ms
            if private:
                masked_materials[group].append(_digest(masked))

    def link(key):
        if not key or key not in rows:
            counts["missing_refs"] += 1
        else:
            used.add(key)

    shared_frames = set()
    if isinstance(body.get("keyframes"), dict):
        for pool in body["keyframes"].values():
            if isinstance(pool, list):
                for frame in pool:
                    if isinstance(frame, dict) and _id(frame.get("id")):
                        shared_frames.add(identity(frame, "shared_frame"))

    latest = 0
    for index, track in enumerate(body["tracks"], start=1):
        counts["tracks"] += 1
        if not isinstance(track, dict) or not isinstance(track.get("segments"), list):
            counts["malformed"] += 1
            continue
        identity(track, "track")
        ranges = []
        kind = track.get("type")
        for s_index, segment in enumerate(track["segments"], start=1):
            counts["segments"] += 1
            if not isinstance(segment, dict):
                counts["malformed"] += 1
                continue
            sid = identity(segment, "segment")
            key = _id(segment.get("material_id"))
            if key or kind in ("video", "audio", "text", "subtitle", "caption"):
                link(key)
                if (kind in ("video", "audio") and groups.get(key) in _TEXT) or (
                    kind in ("text", "subtitle", "caption") and groups.get(key) in _MEDIA
                ):
                    counts["wrong_kind"] += 1
            else:
                counts["unsupported"] += 1
            extras = segment.get("extra_material_refs") or []
            if isinstance(extras, list):
                for extra in extras:
                    link(_id(extra))
            else:
                counts["malformed"] += 1
            refs = segment.get("keyframe_refs") or []
            if isinstance(refs, list):
                counts["unverified_frames"] += sum(_id(ref) not in shared_frames for ref in refs)
            else:
                counts["malformed"] += 1
            target = _timerange(segment.get("target_timerange"))
            length = 0
            if target:
                start, end = target
                latest = max(latest, end)
                length = end - start
                ranges.append(target)
            else:
                counts["bad_ranges"] += 1
                counts.setdefault("first_bad_track", index)
                counts.setdefault("first_bad_segment", s_index)
            if segment.get("source_timerange") is not None:
                source = _timerange(segment["source_timerange"])
                item = rows.get(key, {})
                duration = item.get("duration")
                if not source:
                    counts["bad_ranges"] += 1
                elif (
                    groups.get(key) in ("videos", "audios")
                    and item.get("type") != "photo"
                    and _time(duration)
                    and duration
                    and source[1] > duration + tolerance
                ):
                    counts["source_overrun"] += 1
            if key in caption_data:
                counts["subtitles"] += 1
                issues, last_ms = caption_data[key]
                counts["bad_captions"] += int(issues > 0 or last_ms * 1000 > length + tolerance)
                active_text[_digest(sid)] = _digest(key)
            elif kind in ("text", "subtitle", "caption"):
                counts["unsupported_text"] += 1
            _frames(segment, length, counts, identity)
        prev = 0
        for start, end in sorted(ranges):
            if start < prev:
                counts["overlap"] += 1
            prev = max(prev, end)
        counts["unordered"] += int(ranges != sorted(ranges))

    for key, item in rows.items():
        if key not in used:
            counts["unused"] += 1
        elif groups[key] in _MEDIA:
            raw = (
                _id(item.get("path"))
                or _id(item.get("local_path"))
                or paths.get(_id(item.get("local_material_id")))
            )
            counts[_asset(raw, root, roots)] += 1

    duration = body.get("duration")
    counts["end_us"] = latest
    counts["duration_us"] = duration if _time(duration) else 0
    counts["bad_duration"] = int(not _time(duration) or duration <= 0 or latest > duration + tolerance)
    counts["duration_drift"] = int(
        _time(duration)
        and (
            abs(duration - latest) > tolerance
            or _time(meta_duration)
            and abs(meta_duration - duration) > tolerance
        )
    )
    if private:
        return {
            "version": 1,
            "tracks": _digest(body["tracks"]),
            "timeline": _digest({key: body.get(key) for key in _TIMELINE_FIELDS}),
            "materials": _digest(masked_materials),
            "captions": caption_hashes,
            "active": active_text,
            "identified": not any(
                counts[k]
                for k in (
                    "malformed",
                    "absent_ids",
                    "duplicate_ids",
                    "missing_refs",
                    "wrong_kind",
                    "unsupported",
                    "unsupported_text",
                )
            ),
            "consistent": not counts["bad_captions"],
        }


def _checks(c):
    def status(fail=0, warn=0, unknown=0):
        return "fail" if fail else "warn" if warn else "unknown" if unknown else "pass"

    yield _check(
        "draft.shape",
        "轨道结构",
        status(c["malformed"] or not c["segments"], unknown=c["unsupported"]),
        f"共 {c['tracks']} 条轨道、{c['segments']} 个片段，格式异常 {c['malformed']} 处。",
        malformed=c["malformed"],
        unsupported=c["unsupported"],
    )
    yield _check(
        "draft.ids",
        "对象标识",
        status(c["duplicate_ids"], c["absent_ids"]),
        f"重复 {c['duplicate_ids']} 处，缺失 {c['absent_ids']} 处。",
        duplicate=c["duplicate_ids"],
        absent=c["absent_ids"],
    )
    yield _check(
        "draft.references",
        "素材引用",
        status(c["missing_refs"] + c["wrong_kind"]),
        f"片段及附属素材有 {c['missing_refs']} 个引用无对应对象，{c['wrong_kind']} 处类型不匹配。",
        missing=c["missing_refs"],
        wrong_kind=c["wrong_kind"],
    )
    yield _check(
        "draft.unused",
        "未关联素材",
        status(warn=c["unused"]),
        f"未被片段直接引用的素材有 {c['unused']} 项，可能为素材库或间接引用。",
        unused=c["unused"],
    )
    yield _check(
        "draft.assets",
        "媒体文件",
        status(c["missing"] + c["empty"], unknown=c["unknown"]),
        f"存在且非空 {c['found']} 项，丢失 {c['missing']} 项，空文件 {c['empty']} 项，"
        f"范围外或无法核实 {c['unknown']} 项。",
        found=c["found"],
        missing=c["missing"],
        empty=c["empty"],
        unknown=c["unknown"],
    )
    yield _check(
        "draft.duration",
        "时间线时长",
        status(c["bad_duration"], c["duration_drift"]),
        f"声明时长 {c['duration_us'] / 1e6:.3f} 秒，最后片段结束于 {c['end_us'] / 1e6:.3f} 秒。"
        + ("请核对尾部空白和项目元数据时长。" if c["duration_drift"] else ""),
        duration_us=c["duration_us"],
        end_us=c["end_us"],
    )
    yield _check(
        "draft.timing",
        "片段时间范围",
        status(c["bad_ranges"], c["overlap"] + c["unordered"] + c["source_overrun"]),
        f"非法区间 {c['bad_ranges']} 个，同轨重叠 {c['overlap']} 处，"
        f"乱序轨道 {c['unordered']} 条，超出源时长 {c['source_overrun']} 处。",
        invalid=c["bad_ranges"],
        overlaps=c["overlap"],
        unordered=c["unordered"],
        source_overruns=c["source_overrun"],
        first_bad_track=c["first_bad_track"],
        first_bad_segment=c["first_bad_segment"],
    )
    yield _check(
        "draft.subtitles",
        "文字与字幕一致性",
        status(c["bad_captions"], unknown=c["unsupported_text"]),
        f"核对文字片段 {c['subtitles']} 个，正文、样式或词级时间异常 {c['bad_captions']} 个，"
        f"未识别 {c['unsupported_text']} 个。",
        checked=c["subtitles"],
        invalid=c["bad_captions"],
        unknown=c["unsupported_text"],
    )
    yield _check(
        "draft.keyframes",
        "片段关键帧",
        status(c["bad_frames"], unknown=c["unverified_frames"]),
        f"检查 {c['keyframes']} 个片段内关键帧，时间或取值异常 {c['bad_frames']} 处，"
        f"未核实的独立引用 {c['unverified_frames']} 个。",
        checked=c["keyframes"],
        invalid=c["bad_frames"],
        unresolved=c["unverified_frames"],
    )


def _unavailable(message, status="unknown"):
    return {
        "checks": [_check("draft.body", "主时间线", status, message)],
        "stats": {},
        "source": "unknown",
    }


def inspect_draft(path: Path, *, include_private=False, asset_roots=()):
    """Inspect a project folder or its named body. Never inspect arbitrary sibling drafts.

    Private snapshots contain stable comparison digests. Strip with public_report
    before sharing, because short text may be guessable even from a digest.
    """
    try:
        if _remote(os.fspath(path)):
            return _unavailable("仅接受本机项目目录。")
        root = Path(path).resolve(strict=True)
        if root.is_file() and root.name in _BODIES:
            root = root.parent
        if not root.is_dir():
            return _unavailable("请选择草稿目录或指定的正文文件。")
        if root.parent.name == "Timelines":
            root = root.parent.parent
        body, source, mirror = _choose(root)
        if body is None:
            return _unavailable(mirror)
        if not isinstance(body.get("tracks"), list) or not isinstance(body.get("materials"), dict):
            return _unavailable("正文未包含可识别的轨道和素材集合。")
        roots = [root]
        for folder in asset_roots:
            if not _remote(os.fspath(folder)):
                folder = Path(folder).resolve()
                if folder.is_dir():
                    roots.append(folder)
        counts = Counter()
        private = _analyze(body, root, roots, counts, include_private)
        label = "已读取清单指定的主时间线。" if source == "timeline" else "已读取项目根目录的时间线。"
        checks = [_check("draft.body", "主时间线", "pass", label), mirror, *_checks(counts)]
        stats = {
            key: counts[key]
            for key in ("tracks", "segments", "materials", "subtitles", "keyframes", "duration_us")
        }
        report = {"checks": checks, "stats": stats, "source": source}
        if include_private:
            report["_private"] = private
        return report
    except (OSError, ValueError, RecursionError, OverflowError):
        return _unavailable("未能安全读取项目或相关文件，未核实时间线。")


def public_report(result: dict) -> dict:
    """Keep only aggregate fields, removing private comparison data."""
    return {key: result[key] for key in ("checks", "stats", "source") if key in result}


def compare_drafts(before: dict, after: dict, old_text: str, new_text: str):
    """Compare two private inspections for one exact text change, without writing either."""

    def unavailable(message, status="unknown"):
        return {"checks": [_check("change.evidence", "保存前后证据", status, message)], "stats": {}}

    if not _id(old_text) or not _id(new_text) or old_text == new_text:
        return unavailable("请提供两句不同且非空的完整文字。", "fail")
    left, right = before.get("_private"), after.get("_private")
    for saved in (left, right):
        if (
            not isinstance(saved, dict)
            or saved.get("version") != 1
            or not isinstance(saved.get("active"), dict)
            or not isinstance(saved.get("captions"), dict)
            or not all(_id(saved.get(key)) for key in ("tracks", "timeline", "materials"))
        ):
            return unavailable("需要两份明文主时间线的私有对照快照。")
        if not saved.get("identified"):
            return unavailable("对象标识、素材引用或片段结构不完整，无法逐一核对。")
    if not left["active"]:
        return unavailable("原时间线没有可核对的文字片段。")
    old, new = _digest(old_text), _digest(new_text)
    left_text, right_text = left["captions"], right["captions"]
    changed = {
        key for key in left_text.keys() | right_text.keys() if left_text.get(key) != right_text.get(key)
    }
    targets = {key for key in changed if left_text.get(key) == old and right_text.get(key) == new}
    count = sum(key in targets for key in left["active"].values())
    exact = (
        len(changed) == len(targets) == count == 1
        and left["active"] == right["active"]
        and left.get("consistent")
        and right.get("consistent")
    )
    checks = [
        _check(
            "change.subtitle",
            "指定字幕替换",
            "pass" if exact else "fail",
            "仅有一个文字片段从指定原文变为指定新文，关联文字一致。"
            if exact
            else "未能确认只替换了一条指定字幕。请核对原文、新文、共享素材及关联文字。",
            changed_materials=len(changed),
            matched_segments=count,
        )
    ]
    for key, name in (
        ("tracks", "轨道、片段与关键帧"),
        ("materials", "素材与文字样式"),
        ("timeline", "时长与画布设置"),
    ):
        equal = left[key] == right[key]
        checks.append(
            _check(
                "change." + key,
                name,
                "pass" if equal else "fail",
                "核对字段保持一致。" if equal else "检测到指定文字以外的变更，请复核。",
            )
        )
    statuses = {row.get("status") for report in (before, after) for row in report.get("checks", [])}
    severity = next((s for s in ("fail", "unknown", "warn") if s in statuses), "pass")
    checks.append(
        _check(
            "change.preflight",
            "两次结构预检",
            severity,
            "两次结构预检均通过。" if severity == "pass" else "另有异常或未核实项，请查看两次预检结果。",
        )
    )
    return {"checks": checks, "stats": {"changed_materials": len(changed), "matched_segments": count}}
