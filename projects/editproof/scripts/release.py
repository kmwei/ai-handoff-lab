"""Create a Windows source distribution. Only reviewed source files are included."""

from __future__ import annotations

import argparse
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

BASE = Path(__file__).resolve().parents[1]
SOURCES = {
    "": "README.md .gitignore Start-EditProof.cmd requirements.txt requirements-dev.txt",
    "docs": "drafts.md launch.md media.md native.md trial.md",
    "web": "app.css app.js report.js mark.svg home.html offline.html region.js region.css",
    "scripts": "browser_check.py native_jianying.py region_check.py release.py",
    "editproof": "__init__.py __main__.py audit.py drafts.py engine.py evidence.py fixture.py launch.py media.py native.py native_windows.py ocr.py server.py store.py wizard.py winocr.ps1",
    "tests": "test_audit.py test_drafts.py test_evidence.py test_launch.py test_media.py test_native_windows.py test_web.py",
}


def main():
    parser = argparse.ArgumentParser(description="从明确清单构建 EditProof 发行包")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    payload = {"LICENSE": (BASE / "LICENSE").read_bytes()}
    for directory, names in SOURCES.items():
        for name in names.split():
            path = BASE / directory / name
            if path.resolve() != path or not path.is_file():
                raise ValueError("缺少指定源文件 " + name)
            payload[path.relative_to(BASE).as_posix()] = path.read_bytes()
    with ZipFile(args.output, "x", compression=ZIP_DEFLATED) as archive:
        for name, data in sorted(payload.items()):
            archive.writestr("EditProof/" + name, data)
    with ZipFile(args.output) as archive:
        if archive.testzip() is not None or len(archive.namelist()) != len(payload):
            raise RuntimeError("发行包核对失败")
    print(args.output, len(payload), "files")


if __name__ == "__main__":
    main()
