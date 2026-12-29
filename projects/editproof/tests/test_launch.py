"""All launcher effects stay mocked. Use Flask's in-process client for identity checks."""

from pathlib import Path
from types import SimpleNamespace
import subprocess
import sys

import pytest

from editproof import launch, server, store


@pytest.fixture(autouse=True)
def isolated(monkeypatch):
    def blocked(*args, **kwargs):
        pytest.fail("No live sockets, browser, service or installation allowed in launcher tests")

    monkeypatch.setattr(launch, "HTTPConnection", blocked)
    monkeypatch.setattr(launch.webbrowser, "open", blocked)
    monkeypatch.setattr(launch.subprocess, "run", blocked)
    monkeypatch.setattr(server, "serve", blocked)
    monkeypatch.delenv("EDITPROOF_DRAFT_ROOT", raising=False)


def test_configuration_is_optional_and_environment_has_priority(tmp_path, monkeypatch):
    monkeypatch.setattr(launch, "BASE", tmp_path)
    assert launch.draft_root() is None
    config = tmp_path / ".runs/draft-root.txt"
    config.parent.mkdir()
    local = tmp_path / "剪映 草稿"
    local.mkdir()
    config.write_text("剪映 草稿\n", encoding="utf-8-sig")
    assert launch.draft_root() == local
    preferred = tmp_path / "选择 2"
    preferred.mkdir()
    monkeypatch.setenv("EDITPROOF_DRAFT_ROOT", str(preferred))
    assert launch.draft_root() == preferred
    monkeypatch.setenv("EDITPROOF_DRAFT_ROOT", str(tmp_path / "missing"))
    assert launch.draft_root() is None  # invalid overrides never enable another directory
    monkeypatch.delenv("EDITPROOF_DRAFT_ROOT")
    config.write_bytes(b"\xff\x00")
    assert launch.draft_root() is None


def fake_connection(monkeypatch, *, content=b"", status=200, error=None):
    calls = []

    class Connection:
        def __init__(self, host, port, *, timeout):
            assert (host, port) == ("127.0.0.1", 4178)
            assert 0 < timeout <= 5

        def connect(self):
            if error:
                raise error

        def request(self, method, path):
            calls.append((method, path))

        def getresponse(self):
            return SimpleNamespace(
                status=status,
                getheader=lambda *_: "text/html; charset=utf-8",
                read=lambda size: content[:size],
            )

        def close(self):
            calls.append("closed")

    monkeypatch.setattr(launch, "HTTPConnection", Connection)
    return calls


def test_only_matching_console_page_is_reused(tmp_path, monkeypatch):
    console = server.Console(store.Store(tmp_path / "reports"), host="127.0.0.1:4178")
    try:
        client = server.create_app(console).test_client()
        page = client.get("/", base_url=launch.URL)
        assert page.status_code == 200
        calls = fake_connection(monkeypatch, content=page.data)
        opened = []
        monkeypatch.setattr(launch.webbrowser, "open", opened.append)
        assert launch.main(["--setup", "--open"]) == 0
        assert calls == [("GET", "/"), "closed"]
        assert opened == [launch.URL]
        assert launch.main([]) == 0
        assert opened == [launch.URL]
        fake_connection(monkeypatch, content=page.data.replace(console.token.encode(), b"bad"))
        assert launch.main(["--open"]) != 0
        assert opened == [launch.URL]
    finally:
        console.queue.close()


@pytest.mark.parametrize(
    "options",
    [
        {"content": b"<html><title>EditProof</title></html>"},
        {"content": b"\xff\xfe"},
        {"content": b"x" * 150_000},
        {"status": 302},
        {"error": TimeoutError()},
        {"error": ConnectionResetError()},
    ],
)
def test_conflicting_port_does_not_launch_a_browser_or_another_service(monkeypatch, capsys, options):
    calls = fake_connection(monkeypatch, **options)
    assert launch.main(["--open"]) != 0
    assert "4178" in capsys.readouterr().err
    assert calls[-1] == "closed"


@pytest.mark.parametrize("open_browser", [True, False])
def test_available_port_uses_existing_packages_and_store(tmp_path, monkeypatch, open_browser):
    monkeypatch.setattr(launch, "BASE", tmp_path)
    monkeypatch.setenv("EDITPROOF_DRAFT_ROOT", str(tmp_path))
    fake_connection(monkeypatch, error=ConnectionRefusedError())
    monkeypatch.setattr(launch, "find_spec", lambda name: object())
    selected = store.Store(tmp_path / "reports")
    monkeypatch.setattr(store, "Store", lambda: selected)
    calls = []
    monkeypatch.setattr(server, "serve", lambda obj, **kwargs: calls.append((obj, kwargs)))
    assert launch.main(["--setup", "--open"] if open_browser else ["--setup"]) == 0
    assert calls == [(selected, {"port": 4178, "draft_root": tmp_path, "open_browser": open_browser})]


def test_concurrent_launch_rechecks_identity_after_bind_race(tmp_path, monkeypatch):
    monkeypatch.setattr(launch, "BASE", tmp_path)
    monkeypatch.setattr(launch, "find_spec", lambda name: object())
    monkeypatch.setattr(store, "Store", lambda: None)

    def unavailable(*args, **kwargs):
        raise OSError("already in use")

    monkeypatch.setattr(server, "serve", unavailable)
    states = iter(["free", "running"])
    monkeypatch.setattr(launch, "probe", lambda: next(states))
    opened = []
    monkeypatch.setattr(launch.webbrowser, "open", opened.append)
    assert launch.main(["--open"]) == 0
    assert opened == [launch.URL]


def test_install_is_limited_to_requested_local_virtual_environment(tmp_path, monkeypatch):
    monkeypatch.setattr(launch, "BASE", tmp_path)
    monkeypatch.setattr(launch, "probe", lambda: "free")
    monkeypatch.setattr(launch, "find_spec", lambda name: None)
    monkeypatch.setattr(sys, "prefix", str(tmp_path / "other"))
    assert launch.main(["--setup"]) != 0
    monkeypatch.setattr(sys, "prefix", str(tmp_path / ".venv"))
    assert launch.main([]) != 0
    calls = []

    def simulate(command, **kwargs):
        calls.append((command, kwargs))
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(launch.subprocess, "run", simulate)
    assert launch.main(["--open", "--setup"]) == 0
    assert len(calls) == 3
    assert calls[0][0] == [sys.executable, "-m", "ensurepip"]
    command, params = calls[1]
    assert command[:3] == [sys.executable, "-m", "pip"] and "--require-virtualenv" in command
    assert command[-3:] == ["install", "-r", str(tmp_path / "requirements.txt")]
    assert params == {"check": True}
    assert calls[2] == ([sys.executable, "-m", "editproof.launch", "--open"], {"cwd": tmp_path})


def test_install_error_does_not_start_partially_installed_console(tmp_path, monkeypatch):
    monkeypatch.setattr(launch, "BASE", tmp_path)
    monkeypatch.setattr(sys, "prefix", str(tmp_path / ".venv"))
    monkeypatch.setattr(launch, "probe", lambda: "free")
    monkeypatch.setattr(launch, "find_spec", lambda name: None if name == "cv2" else object())

    def failed(command, **kwargs):
        raise subprocess.CalledProcessError(1, command)

    monkeypatch.setattr(launch.subprocess, "run", failed)
    assert launch.main(["--open", "--setup"]) != 0


def test_command_file_is_ascii_and_uses_the_project_interpreter():
    cmd = (Path(launch.BASE) / "Start-EditProof.cmd").read_text("ascii")
    assert 'cd /d "%~dp0"' in cmd
    assert "py -3.13 -m venv .venv" in cmd
    assert r'".venv\Scripts\python.exe" -m editproof.launch --setup --open' in cmd
