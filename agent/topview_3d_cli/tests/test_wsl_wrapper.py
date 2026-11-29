"""scripts/wsl/topview-3d-cli: path mapping both ways, gateway discovery, output re-emit and transport errors."""

from __future__ import annotations

import base64
import io
import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from pathlib import Path
from typing import Any

import pytest

from topview_3d_cli.local_errors import ERROR_CODES

REPO = Path(__file__).resolve().parents[3]
WRAPPER = REPO / "scripts" / "wsl" / "topview-3d-cli"


@pytest.fixture(scope="module")
def w() -> Any:
    loader = SourceFileLoader("tv_wrapper", str(WRAPPER))
    module = module_from_spec(spec_from_loader("tv_wrapper", loader))
    loader.exec_module(module)
    return module


# --- WSL -> Windows -------------------------------------------------------------------------


def test_to_windows(w: Any) -> None:
    assert w.to_windows("/mnt/c/Users/x/p") == "C:\\Users\\x\\p"
    assert w.to_windows("/mnt/d") == "D:\\"
    with pytest.raises(w.Unmappable):
        w.to_windows("/home/u/p")


# sha256("C:\\Users\\x\\demo")[:16]; twin: editor/apps/studio/src/projectKey.test.ts
PINNED_ID = "cli-014f287dffc65550"


def test_project_id_same_from_wsl_and_windows(w: Any) -> None:
    from topview_3d_cli.local_studio import project_key, studio_project_id

    for spelling in ("/mnt/c/Users/x/demo", "C:\\Users\\x\\demo", "\\mnt\\c\\Users\\x\\demo",
                     "/mnt/c/Users/x/demo/", Path("/mnt/c/Users/x/demo")):
        assert studio_project_id(spelling) == PINNED_ID, spelling
    assert project_key("/home/x/demo") == "/home/x/demo"
    assert project_key("/mnt/c") == "C:\\"
    assert w.to_windows("/mnt/c/Users/x/demo") == project_key("/mnt/c/Users/x/demo")


def test_map_args(w: Any) -> None:
    assert w.map_args(["project", "status", "/mnt/c/a b/p"], cwd="/mnt/c/w") == ["project", "status", "C:\\a b\\p"]
    assert w.map_args(["render", "--out=/mnt/c/x"], cwd="/mnt/c/w") == ["render", "--out=C:\\x"]
    assert w.map_args(["document", "apply", "proj", "--ops", "-"], cwd="/mnt/c/w") == [
        "document", "apply", "proj", "--ops", "-",
    ]
    with pytest.raises(w.Unmappable):
        w.map_args(["document", "apply", "/mnt/c/p", "--ops", "/tmp/ops.json"], cwd="/mnt/c/w")
    with pytest.raises(w.Unmappable):
        w.map_args(["render", "--out=/home/u/x"], cwd="/mnt/c/w")


def test_map_cwd(w: Any) -> None:
    assert w.map_cwd("/mnt/c/w") == "C:\\w"
    assert w.map_cwd("/home/u") is None


def test_relative_local_file_outside_mnt_is_unmappable(w: Any, tmp_path: Path) -> None:
    (tmp_path / "ops.json").write_text("[]", encoding="utf-8")
    # tmp_path is not under /mnt/<drive>, so the CLI on Windows could never see this file
    with pytest.raises(w.Unmappable):
        w.map_args(["document", "apply", "--ops", "ops.json"], cwd=str(tmp_path))
    assert w.map_args(["document", "apply", "--ops", "missing.json"], cwd=str(tmp_path)) == [
        "document", "apply", "--ops", "missing.json",
    ]


# --- Windows -> WSL -------------------------------------------------------------------------


def test_to_wsl_and_map_value(w: Any) -> None:
    assert w.to_wsl("saved to C:\\Users\\x\\r\\f.png") == "saved to /mnt/c/Users/x/r/f.png"
    assert (
        w.map_value("C:\\Users\\me\\Documents\\Claude Code\\p\\r.png")
        == "/mnt/c/Users/me/Documents/Claude Code/p/r.png"
    )
    assert w.map_value("plain text") == "plain text"


def test_remap_stdout_walks_values(w: Any) -> None:
    raw = json.dumps({"root": "C:\\a b\\c", "renders": ["D:\\x y\\f.png"], "note": "ok"}).encode() + b"\r\n"
    out = json.loads(w.remap_stdout(raw))
    assert out == {"root": "/mnt/c/a b/c", "renders": ["/mnt/d/x y/f.png"], "note": "ok"}


def test_remap_stdout_matches_cli_format(w: Any) -> None:
    raw = '{"path": "C:\\\\p\\\\a", "name": "相机"}\n'.encode("utf-8")
    expected = json.dumps({"path": "/mnt/c/p/a", "name": "相机"}, ensure_ascii=False, indent=2) + "\n"
    assert w.remap_stdout(raw) == expected.encode("utf-8")


def test_remap_stdout_non_json_uses_regex(w: Any) -> None:
    raw = b"topview-3d-cli 0.1.8 (workspace runtime)\r\n  [ok] chromium C:\\pw\\chrome.exe\r\nready\r\n"
    assert w.remap_stdout(raw) == b"topview-3d-cli 0.1.8 (workspace runtime)\r\n  [ok] chromium /mnt/c/pw/chrome.exe\r\nready\r\n"
    assert w.remap_stdout(b"") == b""


def test_remap_stderr_keeps_one_compact_line(w: Any) -> None:
    raw = json.dumps({"ok": False, "code": "X", "error": "bad C:\\p\\q", "details": {"path": "C:\\a b"}}).encode()
    out = w.remap_stderr(raw + b"\r\n")
    assert out.count(b"\n") == 1 and b"\r" not in out
    assert json.loads(out) == {"ok": False, "code": "X", "error": "bad /mnt/c/p/q", "details": {"path": "/mnt/c/a b"}}
    assert w.remap_stderr(b"warning: C:\\x\\y missing\n") == b"warning: /mnt/c/x/y missing\n"


# --- Bridge discovery and token -------------------------------------------------------------

ROUTE = (
    "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n"
    "eth0\t00000000\t013017AC\t0003\t0\t0\t0\t00000000\t0\t0\t0\n"
    "eth0\t003017AC\t00000000\t0001\t0\t0\t0\t00F0FFFF\t0\t0\t0\n"
)


def test_gateway_from_route(w: Any) -> None:
    assert w.gateway_from_route(ROUTE) == "172.23.48.1"
    assert w.gateway_from_route(ROUTE.splitlines()[0] + "\n") is None


def test_base_url(w: Any, tmp_path: Path) -> None:
    route = tmp_path / "route"
    route.write_text(ROUTE, encoding="utf-8")
    assert w.base_url({"TOPVIEW_BRIDGE_URL": "http://h:1"}) == "http://h:1"
    assert w.base_url({}, route_path=route) == "http://172.23.48.1:3002"
    assert w.base_url({"TOPVIEW_BRIDGE_PORT": "4000"}, route_path=route) == "http://172.23.48.1:4000"


def test_load_token_order(w: Any, tmp_path: Path) -> None:
    home = tmp_path / "home"
    assert w.load_token({}, home) is None
    cfg_token = tmp_path / "cfg-token"
    cfg_token.write_text("from-config\n", encoding="utf-8")
    config = home / ".config" / "topview-director" / "bridge.json"
    config.parent.mkdir(parents=True)
    config.write_text(json.dumps({"tokenFile": str(cfg_token), "port": 3002}), encoding="utf-8")
    assert w.load_token({}, home) == "from-config"
    env_file = tmp_path / "env-token"
    env_file.write_text("from-file", encoding="utf-8")
    assert w.load_token({"TOPVIEW_BRIDGE_TOKEN_FILE": str(env_file)}, home) == "from-file"
    assert w.load_token({"TOPVIEW_BRIDGE_TOKEN": "from-env", "TOPVIEW_BRIDGE_TOKEN_FILE": str(env_file)}, home) == "from-env"
    cfg_token.unlink()
    assert w.load_token({}, home) is None


# --- Contract tables and file shape ---------------------------------------------------------


def test_exit_codes_match_registry(w: Any) -> None:
    bridge = {code for code in ERROR_CODES if code.startswith("BRIDGE_")}
    assert set(w._EXIT_CODES) == bridge and len(bridge) == 8
    assert w._EXIT_CODES == {code: ERROR_CODES[code][0] for code in w._EXIT_CODES}


def test_wrapper_file_shape() -> None:
    data = WRAPPER.read_bytes()
    assert data.splitlines()[0] == b"#!/usr/bin/env python3"
    assert b"\r\n" not in data


# --- End to end against a fake bridge -------------------------------------------------------


class _FakeBridge:
    def __init__(self) -> None:
        self.requests: list[dict[str, Any]] = []
        self.status = 200
        self.reply: dict[str, Any] = {}
        bridge = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802 - http.server API
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                bridge.requests.append({
                    "path": self.path,
                    "auth": self.headers.get("Authorization"),
                    "body": json.loads(body),
                })
                payload = json.dumps(bridge.reply).encode()
                self.send_response(bridge.status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def respond(self, status: int, reply: dict[str, Any]) -> None:
        self.status, self.reply = status, reply

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def bridge() -> Any:
    fake = _FakeBridge()
    yield fake
    fake.close()


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


class _NoRead(io.BytesIO):
    def read(self, *args: Any) -> bytes:
        raise AssertionError("stdin must not be read")


def _run(w: Any, url: str, argv: list[str], *, stdin: io.BytesIO | None = None, cwd: str = "/mnt/c/w",
         extra_env: dict[str, str] | None = None) -> tuple[int, bytes, bytes]:
    out, err = io.BytesIO(), io.BytesIO()
    env = {"TOPVIEW_BRIDGE_URL": url, "TOPVIEW_BRIDGE_TOKEN": "tok", **(extra_env or {})}
    code = w.main(argv, env=env, cwd=cwd, stdin=stdin or _NoRead(), stdout=out, stderr=err)
    return code, out.getvalue(), err.getvalue()


def _err_line(err: bytes) -> dict[str, Any]:
    lines = err.decode().splitlines()
    assert len(lines) == 1, lines
    return json.loads(lines[0])


def test_e2e_success_maps_args_and_output(w: Any, bridge: _FakeBridge) -> None:
    bridge.respond(200, {"exitCode": 0, "stdout": _b64(b'{"ok": true, "root": "C:\\\\p"}\r\n'),
                         "stderr": "", "timedOut": False})
    code, out, err = _run(w, bridge.url, ["project", "status", "/mnt/c/p"])
    assert code == 0 and err == b""
    assert out == (json.dumps({"ok": True, "root": "/mnt/c/p"}, indent=2) + "\n").encode()
    [request] = bridge.requests
    assert request["path"] == "/api/cli" and request["auth"] == "Bearer tok"
    assert request["body"] == {"args": ["project", "status", "C:\\p"], "cwd": "C:\\w"}


def test_e2e_cli_failure_passes_exit_and_stderr(w: Any, bridge: _FakeBridge) -> None:
    line = b'{"ok": false, "code": "PROJECT_NOT_FOUND", "error": "no project at C:\\\\p"}\r\n'
    bridge.respond(200, {"exitCode": 2, "stdout": "", "stderr": _b64(line), "timedOut": False})
    code, out, err = _run(w, bridge.url, ["project", "status", "/mnt/c/p"], cwd="/home/u")
    assert code == 2 and out == b""
    assert _err_line(err) == {"ok": False, "code": "PROJECT_NOT_FOUND", "error": "no project at /mnt/c/p"}
    assert "cwd" not in bridge.requests[0]["body"]


def test_e2e_timeout(w: Any, bridge: _FakeBridge) -> None:
    bridge.respond(200, {"exitCode": 1, "stdout": "", "stderr": "", "timedOut": True})
    code, _, err = _run(w, bridge.url, ["render", "/mnt/c/p"], extra_env={"TOPVIEW_BRIDGE_TIMEOUT_MS": "5000"})
    assert code == 1 and _err_line(err)["code"] == "BRIDGE_TIMEOUT"
    assert bridge.requests[0]["body"]["timeoutMs"] == 5000


@pytest.mark.parametrize(("status", "code"), [(401, "BRIDGE_UNAUTHORIZED"), (403, "BRIDGE_FORBIDDEN")])
def test_e2e_http_errors(w: Any, bridge: _FakeBridge, status: int, code: str) -> None:
    bridge.respond(status, {"ok": False, "code": code, "error": "nope"})
    rc, out, err = _run(w, bridge.url, ["project", "status", "/mnt/c/p"])
    assert rc == 1 and out == b"" and _err_line(err)["code"] == code


def test_e2e_no_server(w: Any) -> None:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    rc, _, err = _run(w, f"http://127.0.0.1:{port}", ["--version"])
    body = _err_line(err)
    assert rc == 1 and body["code"] == "BRIDGE_UNAVAILABLE" and "/api/cli/health" in body["error"]


def test_e2e_unmappable_sends_nothing(w: Any, bridge: _FakeBridge) -> None:
    rc, out, err = _run(w, bridge.url, ["document", "apply", "/mnt/c/p", "--ops", "/tmp/ops.json"])
    body = _err_line(err)
    assert rc == 2 and out == b"" and body["code"] == "BRIDGE_PATH_UNMAPPABLE" and "/tmp/ops.json" in body["error"]
    assert bridge.requests == []


def test_e2e_missing_token_sends_nothing(w: Any, bridge: _FakeBridge, tmp_path: Path) -> None:
    out, err = io.BytesIO(), io.BytesIO()
    env = {"TOPVIEW_BRIDGE_URL": bridge.url, "HOME": str(tmp_path)}
    rc = w.main(["--version"], env=env, cwd="/mnt/c/w", stdin=_NoRead(), stdout=out, stderr=err)
    assert rc == 1 and _err_line(err.getvalue())["code"] == "BRIDGE_UNAUTHORIZED"
    assert bridge.requests == []


def test_e2e_stdin_only_for_dash(w: Any, bridge: _FakeBridge) -> None:
    bridge.respond(200, {"exitCode": 0, "stdout": _b64(b'{"ok": true}\n'), "stderr": "", "timedOut": False})
    rc, _, _ = _run(w, bridge.url, ["document", "apply", "/mnt/c/p", "--ops", "-"], stdin=io.BytesIO(b"[1]"))
    assert rc == 0 and base64.b64decode(bridge.requests[0]["body"]["stdin"]) == b"[1]"
    rc, _, _ = _run(w, bridge.url, ["project", "status", "/mnt/c/p"])
    assert rc == 0 and "stdin" not in bridge.requests[1]["body"]
