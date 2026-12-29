from zipfile import ZipFile
import json
import pytest
from editproof.audit import audit
from editproof.evidence import check, digest
from editproof.store import Store


@pytest.fixture
def example(tmp_path):
    store = Store(tmp_path / "reports")
    folder = store.create()
    a, b = tmp_path / "1", tmp_path / "2"
    a.write_bytes(b"A")
    b.write_bytes(b"B")
    (folder / "example.jpg").write_bytes(b"example")
    report = store.save(
        folder,
        "pair",
        "检测",
        [check("example", "示例", "fail", "范围错误")],
        artifacts=["example.jpg"],
        hashes={"before": digest(a), "after": digest(b)},
    )
    path = tmp_path / "report.zip"
    path.write_bytes(store.bundle(report["id"]))
    return path, a, b


def test_audit_integrity_independent_of_video_result(example):
    path, a, b = example
    result = audit(path, [a, b])
    assert result["verdict"] == "发现异常"
    assert result["images"] == 1 and result["videos"] == 2
    assert audit(path)["videos"] == 0
    with pytest.raises(ValueError, match="视频"):
        audit(path, [b, a])


@pytest.mark.parametrize(
    "bad", ["../outside", "example.jpg", "report.json", "index.html", "missing", "invalid"]
)
def test_inconsistent_zip(example, bad, tmp_path):
    path, _, _ = example
    with ZipFile(path) as original:
        files = {key: original.read(key) for key in original.namelist()}
    if bad == "missing":
        del files["example.jpg"]
    elif bad == "report.json":
        record = json.loads(files[bad])
        record["verdict"]["status"] = "pass"
        files[bad] = json.dumps(record)
    else:
        files[bad] = b"unexpected data"
    temp = tmp_path / "invalid.zip"
    with ZipFile(temp, "w") as z:
        for key, data in files.items():
            z.writestr(key, data)
    if bad == "invalid":
        temp.write_bytes(b"not a zip")
    with pytest.raises(ValueError):
        audit(temp)
    assert not (tmp_path / "outside").exists()
