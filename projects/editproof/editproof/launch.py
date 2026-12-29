"""Windows launcher. Importing this module has no side effects."""

from __future__ import annotations

import argparse
from http.client import HTTPConnection, HTTPException
from importlib.util import find_spec
import os
from pathlib import Path
import re
import subprocess
import sys
import webbrowser


BASE = Path(__file__).resolve().parents[1]
HOST, PORT = "127.0.0.1", 4178
URL = f"http://{HOST}:{PORT}/"
_MAX_PAGE = 128 * 1024
_RUNTIME = (
    "flask",
    "jinja2",
    "werkzeug",
    "waitress",
    "numpy",
    "cv2",
    "PIL",
    "imageio_ffmpeg",
    "pysubs2",
)
_WINDOWS = ("psutil", "win32gui", "win32process", "pywinauto")


def draft_root() -> Path | None:
    """No configured directory means the draft picker stays disabled."""
    try:
        value = os.environ.get("EDITPROOF_DRAFT_ROOT", "").strip()
        if not value:
            config = BASE / ".runs" / "draft-root.txt"
            if not config.is_file():
                return None
            if config.stat().st_size > 64 * 1024:
                raise ValueError
            value = config.read_text(encoding="utf-8-sig").strip()
        if not value:
            return None
        value = value.removeprefix('"').removesuffix('"')
        if not value.strip() or "\n" in value or "\r" in value or value.startswith(("\\\\", "//")):
            raise ValueError
        folder = (BASE / value).resolve(strict=True)
        if not folder.is_dir():
            raise ValueError
        return folder
    except (OSError, ValueError):
        print("草稿根目录不可用，已关闭草稿列表。请检查环境变量或本机目录配置。", file=sys.stderr)
        return None


def _matches_console(page: bytes) -> bool:
    # Compare with this installation's template, ignoring only its random
    # per-process token and platform line endings. Do not log or replay tokens.
    template = (BASE / "web" / "home.html").read_text(encoding="utf-8")
    prefix, marker, suffix = template.partition("{{ token }}")
    if not marker:
        return False
    text = page.decode("utf-8").replace("\r\n", "\n").rstrip()
    return bool(
        re.fullmatch(re.escape(prefix) + r"[A-Za-z0-9_-]{43}" + re.escape(suffix.rstrip()), text)
    )


def probe() -> str:
    """Check only the fixed local endpoint. No proxies, redirects, or API calls."""
    connection = HTTPConnection(HOST, PORT, timeout=3)
    try:
        try:
            connection.connect()
        except ConnectionRefusedError:
            return "free"
        connection.request("GET", "/")
        response = connection.getresponse()
        if response.status == 200 and response.getheader("Content-Type", "").lower().startswith(
            "text/html"
        ):
            data = response.read(_MAX_PAGE + 1)
            if len(data) <= _MAX_PAGE and _matches_console(data):
                return "running"
    except (OSError, ValueError, HTTPException):
        pass
    finally:
        connection.close()
    return "busy"


def ensure_packages(setup: bool) -> bool:
    modules = _RUNTIME + (_WINDOWS if os.name == "nt" else ())
    if all(find_spec(name) is not None for name in modules):
        return False
    if not setup or Path(sys.prefix).resolve() != (BASE / ".venv").resolve():
        raise RuntimeError("必要依赖尚未安装。请在项目目录运行 Start-EditProof.cmd。")
    print("首次使用或缺少依赖，正在安装到本项目的虚拟环境。", flush=True)
    if find_spec("pip") is None:
        subprocess.run([sys.executable, "-m", "ensurepip"], check=True)
    subprocess.run(
        [
            sys.executable,
            "-m",
            "pip",
            "--require-virtualenv",
            "--disable-pip-version-check",
            "install",
            "-r",
            str(BASE / "requirements.txt"),
        ],
        check=True,
    )
    return True


def _occupied(state: str, open_browser: bool) -> int:
    if state == "running":
        print(f"EditProof 已在运行，地址为 {URL}", flush=True)
        if open_browser:
            webbrowser.open(URL)
        return 0
    print(f"无法确认端口 {PORT} 上的服务为本工作台。请检查端口占用，稍后重试。", file=sys.stderr)
    return 1


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="启动或重用本机 EditProof 工作台")
    parser.add_argument("--open", action="store_true", help="启动后打开浏览器")
    parser.add_argument("--setup", action="store_true", help="仅在项目虚拟环境中补齐缺少的依赖")
    args = parser.parse_args(argv)
    state = probe()
    if state != "free":
        return _occupied(state, args.open)
    try:
        if ensure_packages(args.setup):
            # A fresh interpreter processes the newly installed pywin32 .pth.
            # Do not pass --setup again if the environment is still incomplete.
            command = [sys.executable, "-m", "editproof.launch"]
            if args.open:
                command.append("--open")
            return subprocess.run(command, cwd=BASE).returncode
        from .server import serve
        from .store import Store

        serve(Store(), port=PORT, draft_root=draft_root(), open_browser=args.open)
        return 0
    except subprocess.CalledProcessError:
        print("依赖安装失败，请检查网络和上方安装信息，再重新启动。", file=sys.stderr)
    except (ImportError, RuntimeError) as exc:
        print(f"启动失败，{exc}", file=sys.stderr)
    except OSError as exc:
        # Another double-click may have won the bind race during startup.
        state = probe()
        if state != "free":
            return _occupied(state, args.open)
        print(f"本地服务启动失败，{exc}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
