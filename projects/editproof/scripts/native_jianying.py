"""Guided Jianying trial and optional foreground-only OCR evidence."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from editproof.evidence import STEPS
from editproof.native import initialize, record, VERSION
from editproof.native_windows import capture, status


def main(argv=None):
    parser = argparse.ArgumentParser(description="剪映原生操作记录与窗口文字核验")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("status", help="只读检测前台剪映编辑器")
    init = commands.add_parser("init", help="在新目录生成隔离样片、字幕和唯一工程名")
    init.add_argument("directory", type=Path)
    init.add_argument("--version", required=True)
    observe = commands.add_parser("capture", help="核对专属工程名和测试字幕，保存两块已验证区域")
    event = commands.add_parser("record", help="按实际操作顺序登记直接观察到的结果")
    for cmd in (observe, event):
        cmd.add_argument("directory", type=Path)
        cmd.add_argument("--project", required=True)
        cmd.add_argument(
            "--step",
            required=True,
            choices=list(STEPS) if cmd is event else ["opened", "edited", "reopened"],
        )
    for box in ("title-box", "caption-box"):
        observe.add_argument("--" + box, nargs=4, metavar=("X", "Y", "W", "H"), type=int, required=True)
    observe.add_argument("--delay", type=int, default=5, help="切到测试窗口的准备时间，默认 5 秒")
    event.add_argument("--status", choices=("pass", "fail", "unknown"), required=True)
    event.add_argument("--message", required=True)
    event.add_argument("--artifact", help="同目录的现场截图 PNG 文件名")
    event.add_argument("--witnessed", action="store_true", help="确认已直接观察该步骤")
    args = parser.parse_args(argv)
    if args.command == "status":
        result = status()
    elif args.command == "init":
        from editproof.fixture import make_native

        if not VERSION.fullmatch(args.version) or len(args.version) > 32:
            raise ValueError("请输入剪映数字版本号")
        args.directory.mkdir(parents=True, exist_ok=False)
        make_native(args.directory)
        result = initialize(args.directory, args.version)
    elif args.command == "capture":
        if not 0 <= args.delay <= 60:
            raise ValueError("准备时间应为 0 至 60 秒")
        time.sleep(args.delay)
        result = capture(args.directory, args.project, args.step, args.title_box, args.caption_box)
    else:
        result = record(
            args.directory,
            project=args.project,
            step=args.step,
            status=args.status,
            message=args.message,
            artifact=args.artifact,
            witnessed=args.witnessed,
        )
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, RuntimeError, KeyError, ImportError, subprocess.SubprocessError) as exc:
        print("EditProof ·", exc, file=sys.stderr)
        sys.exit(2)
