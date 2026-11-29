"""Per-project write lock: cross-process exclusion, crash release, reentrancy, PROJECT_LOCKED."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from topview_3d_cli import local_cli
from topview_3d_cli import project_lock as lock_module
from topview_3d_cli.local_bom import record_views
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import atomic_write_json, init_project, open_project
from topview_3d_cli.project_lock import project_lock

AGENT = Path(__file__).resolve().parents[2]

HOLDER = """
import os, sys, time
from pathlib import Path
from topview_3d_cli.project_lock import project_lock
with project_lock(Path(sys.argv[1])):
    print("locked", flush=True)
    if sys.argv[2] == "crash":
        os._exit(1)
    time.sleep(float(sys.argv[2]))
"""


def _child_env() -> dict[str, str]:
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(AGENT), env.get("PYTHONPATH")]))
    return env


def hold_lock(state: Path, mode: str = "3") -> subprocess.Popen:
    """Start a child that holds ``project_lock(state)``; returns once the lock is held."""
    child = subprocess.Popen([sys.executable, "-c", HOLDER, str(state), mode], stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True, env=_child_env(), cwd=AGENT)
    line = child.stdout.readline().strip()
    assert line == "locked", child.stderr.read()
    return child


@pytest.fixture
def state(tmp_path):
    directory = tmp_path / "scene" / ".topview-3d"
    directory.mkdir(parents=True)
    return directory


@pytest.fixture
def children():
    started: list[subprocess.Popen] = []
    yield started
    for child in started:
        if child.poll() is None:
            child.kill()
        child.wait()
        child.stdout.close()
        child.stderr.close()


def test_second_process_is_excluded(state, children):
    child = hold_lock(state)
    children.append(child)
    with pytest.raises(LocalProjectError) as caught:
        with project_lock(state, timeout=0.3):
            pass
    assert caught.value.code == "PROJECT_LOCKED"
    assert child.wait(timeout=10) == 0
    started = time.monotonic()
    with project_lock(state, timeout=0.3):
        pass
    assert time.monotonic() - started < 0.3


def test_lock_released_when_holder_crashes(state, children):
    child = hold_lock(state, "crash")
    children.append(child)
    child.wait(timeout=10)
    with project_lock(state, timeout=1):
        pass


def test_lock_is_reentrant(state):
    started = time.monotonic()
    with project_lock(state):
        with project_lock(state):
            pass
        with project_lock(state, timeout=0):
            pass
    assert time.monotonic() - started < 0.5


def test_timeout_default_reads_module_constant(state, children, monkeypatch):
    children.append(hold_lock(state))
    monkeypatch.setattr(lock_module, "LOCK_TIMEOUT_SECONDS", 0.2)
    started = time.monotonic()
    with pytest.raises(LocalProjectError) as caught:
        with project_lock(state):
            pass
    assert caught.value.code == "PROJECT_LOCKED" and time.monotonic() - started < 2
    assert caught.value.details["timeoutSeconds"] == 0.2


def test_lock_without_create_does_not_mkdir(tmp_path):
    missing = tmp_path / "nope" / ".topview-3d"
    with pytest.raises(LocalProjectError) as caught:
        with project_lock(missing):
            pass
    assert caught.value.code == "PROJECT_NOT_INITIALIZED"
    assert not (tmp_path / "nope").exists()
    with project_lock(missing, create=True):
        pass
    assert missing.is_dir() and (missing / lock_module.LOCK_FILE_NAME).is_file()


# --- Windows-safe atomic write and lock wiring -------------------------------------------------------------

WRITER = """
import sys
from topview_3d_cli.local_project import apply_operations
node_id = sys.argv[2]
node = {"id": node_id, "type": "primitive", "name": node_id,
        "transform": {"position": {"x": 0, "y": 0.5, "z": 0}, "rotation": {"x": 0, "y": 0, "z": 0},
                      "scale": {"x": 1, "y": 1, "z": 1}},
        "primitive": {"kind": "BoxGeometry", "parameters": {"width": 1, "height": 1, "depth": 1}}}
apply_operations(sys.argv[1], [{"operationId": f"op_{node_id}", "entityId": node_id,
                                "kind": "director.node.upsert", "payload": {"node": node}}])
"""


def _box(node_id: str) -> dict:
    return {"id": node_id, "type": "primitive", "name": "Box",
            "transform": {"position": {"x": 0, "y": 0.5, "z": 0}, "rotation": {"x": 0, "y": 0, "z": 0},
                          "scale": {"x": 1, "y": 1, "z": 1}},
            "primitive": {"kind": "BoxGeometry", "parameters": {"width": 1, "height": 1, "depth": 1}}}


def _ops_file(tmp_path: Path) -> Path:
    path = tmp_path / "ops.json"
    path.write_text(json.dumps({"schemaVersion": 2, "operations": [
        {"operationId": "op_box", "entityId": "box-1", "kind": "director.node.upsert",
         "payload": {"node": _box("box-1")}}]}), encoding="utf-8")
    return path


def run(capsys, *argv):
    code = local_cli.main([str(item) for item in argv])
    captured = capsys.readouterr()
    stream = captured.out if code == 0 or (captured.out and not captured.err) else captured.err
    return code, json.loads(stream)


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "scene"
    init_project(root)
    return root


def test_atomic_write_is_lf(tmp_path):
    target = tmp_path / "out.json"
    atomic_write_json(target, {"a": "相机", "b": [1, 2]})
    raw = target.read_bytes()
    assert b"\r\n" not in raw and "相机" in raw.decode("utf-8")


def test_replace_retries_while_reader_holds_file(tmp_path):
    target = tmp_path / "out.json"
    atomic_write_json(target, {"v": 1})
    opened = threading.Event()

    def reader() -> None:
        with open(target, "rb"):
            opened.set()
            time.sleep(0.3)

    thread = threading.Thread(target=reader)
    thread.start()
    assert opened.wait(5)
    try:
        atomic_write_json(target, {"v": 2})
    finally:
        thread.join()
    assert json.loads(target.read_bytes()) == {"v": 2}


def test_concurrent_writers_do_not_lose_updates(project):
    initial = open_project(project).store.scene_sequence
    ids = [f"box-{index}" for index in range(6)]
    writers = [subprocess.Popen([sys.executable, "-c", WRITER, str(project), node_id], stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, env=_child_env(), cwd=AGENT) for node_id in ids]
    results = [(writer.wait(timeout=120), writer.communicate()[1]) for writer in writers]
    assert all(code == 0 for code, _ in results), results
    store = open_project(project).store
    assert set(ids) <= set(store.entities)
    assert store.scene_sequence == initial + 6


def test_init_succeeds_under_lock(capsys, tmp_path):
    root = tmp_path / "p"
    code, body = run(capsys, "project", "init", root)
    assert code == 0 and (root / ".topview-3d" / "metadata.json").is_file()
    code, body = run(capsys, "project", "init", root)
    assert code == 2 and body["code"] == "PROJECT_EXISTS"
    leftover = tmp_path / "leftover"
    (leftover / ".topview-3d").mkdir(parents=True)
    (leftover / ".topview-3d" / lock_module.LOCK_FILE_NAME).write_bytes(b"")
    code, body = run(capsys, "project", "init", leftover)
    assert code == 0 and (leftover / ".topview-3d" / "metadata.json").is_file()


def test_write_on_non_project_creates_nothing(capsys, tmp_path):
    empty = tmp_path / "empty"
    empty.mkdir()
    edit = tmp_path / "edit.json"
    edit.write_text(json.dumps({"document": {}}), encoding="utf-8")
    code, body = run(capsys, "document", "apply", empty, _ops_file(tmp_path))
    assert code == 2 and body["code"] == "PROJECT_NOT_INITIALIZED"
    code, body = run(capsys, "project", "adopt", empty, edit)
    assert code == 2 and body["code"] == "PROJECT_NOT_INITIALIZED"
    assert not (empty / ".topview-3d").exists()


def test_record_views_under_lock(project, children, monkeypatch):
    bom = project / ".topview-3d" / "bom.json"
    bom.write_bytes(b'{"keep": true}\n')
    opened = open_project(project)
    children.append(hold_lock(opened.paths.state))
    monkeypatch.setattr(lock_module, "LOCK_TIMEOUT_SECONDS", 0.2)
    with pytest.raises(LocalProjectError) as caught:
        record_views(opened, {})
    assert caught.value.code == "PROJECT_LOCKED"
    assert bom.read_bytes() == b'{"keep": true}\n'


def test_cli_reports_project_locked(capsys, project, tmp_path, children, monkeypatch):
    ops = _ops_file(tmp_path)
    entities = project / ".topview-3d" / "entities.json"
    before = entities.read_bytes()
    children.append(hold_lock(project / ".topview-3d"))
    monkeypatch.setattr(lock_module, "LOCK_TIMEOUT_SECONDS", 0.2)
    code, body = run(capsys, "document", "apply", project, ops)
    assert code == 1 and body["code"] == "PROJECT_LOCKED"
    assert entities.read_bytes() == before
