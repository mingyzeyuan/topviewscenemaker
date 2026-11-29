"""Live CLI bridge contract (FND-07): token, verbatim streams and exit codes, UTF-8, stdin.

Skips unless TOPVIEW_STUDIO_URL points at a running Studio (e.g. http://127.0.0.1:3002).
The token comes from TOPVIEW_BRIDGE_TOKEN or <cache>/studio/bridge-token.
"""

from __future__ import annotations

import base64
import http.client
import json
import os
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pytest

STUDIO_URL = os.environ.get("TOPVIEW_STUDIO_URL", "").strip().rstrip("/")

pytestmark = pytest.mark.skipif(not STUDIO_URL, reason="set TOPVIEW_STUDIO_URL to run the live bridge tests")


def _cache_dir() -> Path:
    override = os.environ.get("TOPVIEW3D_CACHE_DIR", "").strip()
    if override:
        return Path(override)
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local"))) / "topview-3d-cli" / "Cache"
    return Path(os.environ.get("XDG_CACHE_HOME", str(Path.home() / ".cache"))) / "topview-3d-cli"


def _token() -> str:
    token = os.environ.get("TOPVIEW_BRIDGE_TOKEN", "").strip()
    if token:
        return token
    return (_cache_dir() / "studio" / "bridge-token").read_text(encoding="utf-8").strip()


def _request(method: str, path: str, *, token: str | None, body: Any = None) -> tuple[int, dict[str, Any]]:
    # http.client, not urllib.request: building a urllib opener creates an SSL context, and with
    # Avast's SSLKEYLOGFILE (\\.\aswMonFltProxy\...) set on this machine OpenSSL aborts the process.
    headers = {"Content-Type": "application/json"}
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    data = None if body is None else json.dumps(body).encode("utf-8")
    url = urlsplit(STUDIO_URL)
    connection = http.client.HTTPConnection(url.hostname, url.port or 80, timeout=300)
    try:
        connection.request(method, f"{url.path}{path}", body=data, headers=headers)
        response = connection.getresponse()
        return response.status, json.loads(response.read())
    finally:
        connection.close()


def call(args: list[str], *, token: str | None = None, stdin: bytes | None = None,
         cwd: str | None = None) -> tuple[int, dict[str, Any]]:
    body: dict[str, Any] = {"args": [str(arg) for arg in args]}
    if stdin is not None:
        body["stdin"] = base64.b64encode(stdin).decode("ascii")
    if cwd is not None:
        body["cwd"] = cwd
    status, result = _request("POST", "/api/cli", token=_token() if token is None else token, body=body)
    if status == 200:
        result["stdout"] = base64.b64decode(result["stdout"])
        result["stderr"] = base64.b64decode(result["stderr"])
    return status, result


def _error_line(stderr: bytes) -> dict[str, Any]:
    lines = stderr.decode("utf-8").strip().splitlines()
    assert len(lines) == 1, stderr
    return json.loads(lines[0])


def _init(directory: Path) -> None:
    status, result = call(["project", "init", str(directory)])
    assert status == 200 and result["exitCode"] == 0, result


def test_health_requires_token():
    status, body = _request("GET", "/api/cli/health", token=None)
    assert status == 401
    assert body["code"] == "BRIDGE_UNAUTHORIZED"
    status, body = _request("GET", "/api/cli/health", token=_token())
    assert status == 200
    assert body["ok"] is True


def test_wrong_token_rejected():
    status, body = call(["doctor", "--json"], token="wrong")
    assert status == 401
    assert body["code"] == "BRIDGE_UNAUTHORIZED"


def test_bad_body_rejected():
    status, body = _request("POST", "/api/cli", token=_token(), body={"args": "project"})
    assert status == 400
    assert body["code"] == "BRIDGE_REQUEST_INVALID"


def test_exit_0_verbatim(tmp_path):
    status, result = call(["project", "init", str(tmp_path / "scene")])
    assert status == 200
    assert result["exitCode"] == 0
    assert result["timedOut"] is False
    assert result["stdout"].endswith(b"\n")
    assert json.loads(result["stdout"])["ok"] is True
    assert result["stderr"] == b""


def test_exit_2_verbatim(tmp_path):
    status, result = call(["project", "status", str(tmp_path / "missing")])
    assert status == 200
    assert result["exitCode"] == 2
    assert result["stdout"] == b""
    assert _error_line(result["stderr"])["code"] == "PROJECT_NOT_INITIALIZED"


def test_exit_1_verbatim(tmp_path):
    project = tmp_path / "scene"
    _init(project)
    (project / ".topview-3d" / "entities.json").write_text("not json", encoding="utf-8")
    status, result = call(["project", "status", str(project)])
    assert status == 200
    assert result["exitCode"] == 1
    assert _error_line(result["stderr"])["code"] == "PROJECT_JSON_INVALID"


def test_chinese_and_stdin(tmp_path):
    project = tmp_path / "scene"
    _init(project)
    status, result = call(["document", "get", str(project)])
    assert status == 200 and result["exitCode"] == 0, result
    document = json.loads(result["stdout"])["document"]
    document["content"]["nodes"][0]["name"] = "相机一"
    payload = json.dumps({"document": document}, ensure_ascii=False).encode("utf-8")
    status, result = call(["project", "adopt", str(project), "-"], stdin=payload)
    assert status == 200
    assert result["exitCode"] == 0, result["stderr"].decode("utf-8")
    status, result = call(["document", "get", str(project)])
    assert status == 200 and result["exitCode"] == 0
    assert "相机一" in result["stdout"].decode("utf-8")
