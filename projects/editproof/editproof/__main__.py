"""Command line entry point. Comparisons always create new local report directories."""

import argparse
import json
import sys
from pathlib import Path

from . import __version__
from .engine import control_run, partial, plan_from_srt, preflight, verify_pair
from .evidence import Plan
from .store import Store, RUNS


def parser():
    p = argparse.ArgumentParser(prog="editproof", description="剪映工程预检与可编辑性证据核对")
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument("--reports", type=Path, default=RUNS / "reports", help="本地报告目录")
    p.add_argument("--json", action="store_true", help="打印完整报告 JSON")
    cmd = p.add_subparsers(dest="command", required=True)
    server = cmd.add_parser("serve", help="启动本机工作台")
    server.add_argument("--port", type=int, default=4178)
    server.add_argument("--draft-root", type=Path, help="在用户请求列表时只读发现此目录下的草稿")
    server.add_argument("--open", action="store_true", help="打开默认浏览器")
    control = cmd.add_parser("control", help="正向或反向合成对照")
    control.add_argument("--negative", action="store_true", help="故意保留原文")
    control.add_argument("--keep", type=Path, help="保存样片到全新的目录")
    draft = cmd.add_parser("inspect", help="只读草稿结构预检")
    draft.add_argument("path", type=Path)
    draft.add_argument("--asset-root", type=Path, action="append", default=[])
    draft.add_argument("--second", type=Path, help="同时提供修改后的另一份草稿")
    draft.add_argument("--old", default="")
    draft.add_argument("--new", default="")
    pair = cmd.add_parser("verify", help="对比两份成片，仅用于一条字幕替换")
    pair.add_argument("before", type=Path)
    pair.add_argument("after", type=Path)
    pair.add_argument("--title", default="单条字幕替换")
    pair.add_argument("--start", type=float, default=2.2)
    pair.add_argument("--end", type=float, default=3.8)
    pair.add_argument("--old", default="PRICE 120")
    pair.add_argument("--new", default="PRICE 980")
    pair.add_argument(
        "--roi", type=float, nargs=4, default=(0, 0.55, 1, 1), metavar=("LEFT", "TOP", "RIGHT", "BOTTOM")
    )
    pair.add_argument("--srt", nargs=2, type=Path, help="自动从两份 UTF-8 字幕提取唯一改动")
    pair.add_argument("--manifest", type=Path, help="关联本工具生成的原生现场记录")
    record = cmd.add_parser("session", help="汇总仅有的现场记录，不能判定通过")
    record.add_argument("manifest", type=Path)
    archive = cmd.add_parser("export", help="导出离线证据 ZIP 或单文件 HTML")
    archive.add_argument("key", help="报告标识")
    archive.add_argument("output", type=Path)
    audit = cmd.add_parser("audit", help="核对离线证据包和原始导出物")
    audit.add_argument("zip", type=Path)
    audit.add_argument("--videos", type=Path, nargs=2, metavar=("BEFORE", "AFTER"))
    cmd.add_parser("list", help="列出报告")
    return p


def main(argv=None):
    args = parser().parse_args(argv)
    if args.command == "audit":
        from .audit import audit

        result = audit(args.zip, args.videos)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    store = Store(args.reports)
    if args.command == "serve":
        from .server import serve

        if not 0 <= args.port <= 65535:
            raise ValueError("端口应在 0 到 65535 之间")
        serve(store, args.port, args.draft_root, args.open)
        return 0
    if args.command == "list":
        print(json.dumps(store.list(), ensure_ascii=False, indent=2))
        return 0
    if args.command == "export":
        payload = (
            store.page(args.key).encode("utf-8")
            if args.output.suffix.lower() == ".html"
            else store.bundle(args.key)
        )
        with args.output.open("xb") as stream:
            stream.write(payload)
        print(args.output)
        return 0
    if args.command == "session":
        report = partial(store, args.manifest)
    elif args.command == "inspect":
        report = preflight(
            store,
            args.path,
            asset_roots=args.asset_root,
            second=args.second,
            title="两份草稿对比" if args.second else "剪映草稿预检",
            old=args.old,
            new=args.new,
        )
    elif args.command == "control":
        report = control_run(store, negative=args.negative, directory=args.keep)
    elif args.command == "verify":
        if args.srt:
            if any(p.stat().st_size > 2_000_000 for p in args.srt):
                raise ValueError("SRT 文件不能超过 2 MB")
            plan = plan_from_srt(
                *(p.read_text(encoding="utf-8-sig") for p in args.srt), roi=tuple(args.roi)
            )
        else:
            plan = Plan(args.start, args.end, tuple(args.roi), args.old, args.new)
        report = verify_pair(
            store, args.before, args.after, plan, title=args.title, manifest=args.manifest
        )
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False))
    else:
        result = report["verdict"]
        print(report["scope_name"], "·", result["title"])
        print(result["detail"])
        for row in report["checks"]:
            print(f"{row['status']:8} {row['label']}  {row['message']}")
        print(store.path(report["id"]) / "report.json")
    return {"pass": 0, "fail": 1, "warn": 3, "unknown": 3}[report["verdict"]["status"]]


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError) as exc:
        print("EditProof ·", exc, file=sys.stderr)
        sys.exit(2)
