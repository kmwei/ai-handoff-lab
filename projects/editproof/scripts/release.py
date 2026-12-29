"""Create a Windows source distribution. Only the named calibration trial may be included."""

from __future__ import annotations

import argparse
from io import BytesIO
from pathlib import Path
import sys
from zipfile import ZipFile, ZIP_DEFLATED

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE))

from editproof.audit import audit
from editproof.evidence import digest, load_manifest
from editproof.store import Store

SOURCES = {
    "": "README.md .gitignore Start-EditProof.cmd requirements.txt requirements-dev.txt",
    "docs": "drafts.md launch.md media.md native.md trial.md",
    "web": "app.css app.js report.js mark.svg home.html offline.html region.js region.css",
    "scripts": "browser_check.py native_jianying.py region_check.py release.py",
    "editproof": "__init__.py __main__.py audit.py drafts.py engine.py evidence.py fixture.py launch.py media.py native.py native_windows.py ocr.py server.py store.py wizard.py winocr.ps1",
    "tests": "test_audit.py test_drafts.py test_evidence.py test_launch.py test_media.py test_native_windows.py test_web.py",
}


def example():
    folder = BASE / ".runs" / "native"
    manifest = folder / "native-evidence.json"
    if digest(manifest) != EXPECTED_MANIFEST:
        raise ValueError("原始校准记录已变化或不可用，取消附带样本")
    data = load_manifest(manifest)
    store = Store()
    report = store.read("20261229-173935-40fa1893bd")
    if not report["verdict"]["editable_verified"] or report["native"]["project"] != data["project"]:
        raise ValueError("未找到匹配的原始实测记录")
    fingerprints = {
        **data["inputs"],
        "original.mp4": data["before_sha256"],
        "edited.mp4": data["after_sha256"],
    }
    for step in data["steps"]:
        if "artifact" in step:
            fingerprints[step["artifact"]] = step["artifact_sha256"]
    for name, expected in fingerprints.items():
        if (folder / name).resolve().parent != folder or digest(folder / name) != expected:
            raise ValueError("实测附件无法核对")
    evidence = BASE / "dist" / "EditProof-Jianying.zip"
    confirmation = audit(evidence, [folder / "original.mp4", folder / "edited.mp4"])
    with ZipFile(evidence) as source, ZipFile(BytesIO(store.bundle(report["id"]))) as reference:
        if (
            confirmation["id"] != report["id"]
            or set(source.namelist()) != set(reference.namelist())
            or any(source.read(name) != reference.read(name) for name in reference.namelist())
        ):
            raise ValueError("原生报告不匹配")
    files = {name: (folder / name).read_bytes() for name in fingerprints}
    files.update(
        {
            "native-evidence.json": manifest.read_bytes(),
            "report.zip": evidence.read_bytes(),
            "report.html": store.page(report["id"]).encode("utf-8"),
        }
    )
    return {"Example/" + name: data for name, data in files.items()}


def main():
    parser = argparse.ArgumentParser(description="从明确清单构建 EditProof 发行包")
    parser.add_argument("output", type=Path)
    parser.add_argument("--example", action="store_true", help="附带本机原始 11.4.2 校准测试记录")
    args = parser.parse_args()
    payload = {}
    for directory, names in SOURCES.items():
        for name in names.split():
            path = BASE / directory / name
            if path.resolve() != path or not path.is_file():
                raise ValueError("缺少指定源文件 " + name)
            payload[path.relative_to(BASE).as_posix()] = path.read_bytes()
    if args.example:
        payload.update(example())
    with ZipFile(args.output, "x", compression=ZIP_DEFLATED) as archive:
        for name, data in sorted(payload.items()):
            archive.writestr("EditProof/" + name, data)
    with ZipFile(args.output) as archive:
        if archive.testzip() is not None or len(archive.namelist()) != len(payload):
            raise RuntimeError("发行包核对失败")
    print(args.output, len(payload), "files")


EXPECTED_MANIFEST = "5045d5bd5025c80fe13d8aa5cd5f01350f924d8049062ae05f43ca72c3ba0701"


if __name__ == "__main__":
    main()
