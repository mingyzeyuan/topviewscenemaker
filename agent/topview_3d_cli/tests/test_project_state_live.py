"""Live Studio /state and /revision contract (FND-01 save with base, FND-02 cheap poll).

Skips unless TOPVIEW_STUDIO_URL (e.g. http://127.0.0.1:3002) and TOPVIEW_TEST_PROJECT are set.
TOPVIEW_TEST_PROJECT is the absolute path of a ``project init``-ed project, given to Studio verbatim:

    topview-3d-cli project init "$P"
    TOPVIEW3D_PROJECTS="$P" pnpm -C editor --filter @topview/3d-studio dev

The project id is ``cli-`` + sha256(path as given)[:16], the same id Studio derives.
Agent changes go through the real CLI (``document apply``) in a subprocess.
"""

from __future__ import annotations

import copy
import hashlib
import http.client
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pytest

STUDIO_URL = os.environ.get("TOPVIEW_STUDIO_URL", "").strip().rstrip("/")
PROJECT = os.environ.get("TOPVIEW_TEST_PROJECT", "").strip()

pytestmark = pytest.mark.skipif(not (STUDIO_URL and PROJECT),
                                reason="set TOPVIEW_STUDIO_URL and TOPVIEW_TEST_PROJECT to run the live state tests")

PROJECT_ID = "cli-" + hashlib.sha256(PROJECT.encode("utf-8")).hexdigest()[:16]
DOCUMENT_TYPE = "biz/scene3d-director-document"


def _request(method: str, path: str, body: Any = None) -> tuple[int, Any]:
    # http.client, not urllib.request: a urllib opener creates an SSL context, and with Avast's
    # SSLKEYLOGFILE set on this machine OpenSSL aborts the Python process.
    data = None if body is None else json.dumps(body).encode("utf-8")
    url = urlsplit(STUDIO_URL)
    connection = http.client.HTTPConnection(url.hostname, url.port or 80, timeout=300)
    try:
        connection.request(method, f"{url.path}{path}", body=data, headers={"Content-Type": "application/json"})
        response = connection.getresponse()
        raw = response.read()
        return response.status, json.loads(raw) if raw else None
    finally:
        connection.close()


def _state() -> dict[str, Any]:
    status, body = _request("GET", f"/api/projects/{PROJECT_ID}/state")
    assert status == 200, body
    return body


def _revision() -> dict[str, Any]:
    status, body = _request("GET", f"/api/projects/{PROJECT_ID}/revision")
    assert status == 200, body
    return body


def _agent_add_node(tmp_path: Path, template: dict[str, Any], name: str) -> str:
    """Adds a copy of the primary camera under a new id through `topview-3d-cli document apply`."""
    node_id = f"live-{uuid.uuid4().hex[:8]}"
    node = copy.deepcopy(template)
    node.update({"id": node_id, "name": name})
    if isinstance(node.get("camera"), dict):
        node["camera"]["isPrimary"] = False
    ops = tmp_path / f"{node_id}.json"
    ops.write_text(json.dumps({"operations": [
        {"entityId": node_id, "kind": "director.node.upsert", "payload": {"node": node}}]}), encoding="utf-8")
    completed = subprocess.run(
        [sys.executable, "-m", "topview_3d_cli", "document", "apply", PROJECT, str(ops)],
        capture_output=True, env={**os.environ, "PYTHONUTF8": "1"}, check=False,
    )
    assert completed.returncode == 0, completed.stderr.decode("utf-8", "replace")
    return node_id


def _nodes(state: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {node["id"]: node for node in state["document"]["content"]["nodes"]}


def _camera(state: dict[str, Any]) -> dict[str, Any]:
    return next(node for node in state["document"]["content"]["nodes"] if node["type"] == "camera")


def test_state_is_one_consistent_read():
    """L-1."""
    state = _state()
    assert state["document"]["type"] == DOCUMENT_TYPE
    assert isinstance(state["fcurves"], dict)
    for key in ("sceneSequence", "revision"):
        assert isinstance(state[key], int) and not isinstance(state[key], bool)


def test_revision_matches_state():
    """L-2."""
    assert _revision()["sceneSequence"] == _state()["sceneSequence"]


def test_agent_change_bumps_revision(tmp_path):
    """L-3."""
    before = _revision()["sceneSequence"]
    _agent_add_node(tmp_path, _camera(_state()), "agent X")
    assert _revision()["sceneSequence"] > before


def test_save_with_base_keeps_agent_change(tmp_path):
    """L-4: Studio saves an edit made on an older load; the agent's node survives the merge."""
    loaded = _state()
    camera = _camera(loaded)
    agent_node = _agent_add_node(tmp_path, camera, "agent X")
    edited = copy.deepcopy(loaded["document"])
    new_name = f"renamed {uuid.uuid4().hex[:6]}"
    next(node for node in edited["content"]["nodes"] if node["id"] == camera["id"])["name"] = new_name
    status, result = _request("PUT", f"/api/projects/{PROJECT_ID}/state", {
        "document": edited,
        "fcurves": loaded["fcurves"],
        "base": {"document": loaded["document"], "fcurves": loaded["fcurves"]},
        "baseSequence": loaded["sceneSequence"],
    })
    assert status == 200, result
    assert result["adopted"] is True
    assert result["externalChanges"] >= 1
    assert result["overwritten"] == []
    nodes = _nodes(_state())
    assert agent_node in nodes
    assert nodes[camera["id"]]["name"] == new_name


def test_put_rejects_non_object_document():
    """L-5."""
    status, body = _request("PUT", f"/api/projects/{PROJECT_ID}/state", {"document": 1})
    assert status == 400, body


def test_unknown_project_is_404():
    """L-6."""
    assert _request("GET", "/api/projects/cli-0000000000000000/state")[0] == 404
    assert _request("GET", "/api/projects/cli-0000000000000000/revision")[0] == 404
