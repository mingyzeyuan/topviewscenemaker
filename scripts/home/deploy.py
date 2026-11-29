#!/usr/bin/env python3
"""Deploy the committed tree to a Topview home folder (default F:\\Topview); Windows only, fork-only.

    agent/.venv/Scripts/python.exe scripts/home/deploy.py [--home F:\\Topview] [--dry-run] [--rollback]
                                                          [--smoke] [--skip-browser] [--base-python <exe>]

1. preflight: refuse (write nothing) while a process command line holds <home>\\app, or a tool is missing;
2. stage `git archive HEAD` in <home>\\build\\<stamp> (never in the repo): pnpm install, builder build,
   stage-runtime.mjs, stage-standalone.mjs under the symlink-junction preload;
3. swap: app.prev -> app.prev.old, app -> app.prev, then a new venv at <home>\\app\\venv with the staged agent,
   env file, deploy.json, launcher, CLI shim, missing data folders, settings.json (only if absent);
4. check: browser ensure (Chromium under <home>\\cache\\ms-playwright) and doctor --json (packaged);
   --smoke runs server.js on 127.0.0.1:3118 (bridge 3119, temporary cache) and stops it again.
A failure after the swap restores the previous app. --rollback swaps app.prev back on request.
Never touches projects, exports, inbox, templates, library, cache (except creating it) or an existing settings.json.
"""
from __future__ import annotations

import argparse
import base64
import http.client
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
NODE = Path(r"C:\Program Files\nodejs\node.exe")
PNPM_VERSION = "10.14.0"
MIN_FREE = 3 * 1024**3
DATA_DIRS = ("projects", "exports", "inbox", "templates", "library", "cache", r"cache\studio\drafts")
SMOKE_PORT, SMOKE_BRIDGE_PORT = 3118, 3119
STUDIO_REL = r"venv\Lib\site-packages\topview_3d_cli\_runtime\studio"
# The settings home and the folder overrides (Phase 8). The env file sets TOPVIEW3D_HOME; nothing else may leak in.
SETTINGS_ENV = ("TOPVIEW3D_HOME", "TOPVIEW3D_PROJECTS_DIR", "TOPVIEW3D_EXPORTS_DIR", "TOPVIEW3D_INBOX_DIR",
                "TOPVIEW3D_TEMPLATES_DIR", "TOPVIEW3D_LIBRARY_DIR")


def log(message: str) -> None:
    print(message, flush=True)


def fail(message: str) -> None:
    raise SystemExit(f"deploy: {message}")


# --- running-Studio guard ---------------------------------------------------------------------------------------

def running_from(processes: list[tuple[int, str]], app_dir: Path, exclude: set[int]) -> list[int]:
    """Pids whose command line holds app_dir (case-insensitive, as a whole path segment)."""
    pattern = re.compile(re.escape(str(app_dir).replace("/", "\\").rstrip("\\").lower()) + r'(?=[\\"\s]|$)')
    return [pid for pid, line in processes
            if pid not in exclude and pattern.search((line or "").replace("/", "\\").lower())]


def list_processes() -> tuple[list[tuple[int, str]], set[int]]:
    """All processes once (no path in the query), plus the pids to exclude (this deploy and the listing shell)."""
    command = "Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"
    child = subprocess.Popen(["powershell.exe", "-NoProfile", "-Command", command], stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    out, err = child.communicate()
    if child.returncode:
        fail(f"could not list processes: {err.strip()[-500:]}")
    data = json.loads(out or "[]")
    rows = data if isinstance(data, list) else [data]
    return [(int(r["ProcessId"]), r.get("CommandLine") or "") for r in rows], {os.getpid(), os.getppid(), child.pid}


def guard(home: Path) -> None:
    processes, exclude = list_processes()
    pids = running_from(processes, home / "app", exclude)
    if pids:
        fail(f"Topview Studio (or another process) is running from {home / 'app'} (PID {', '.join(map(str, pids))}); "
             "close it first")


# --- templates ----------------------------------------------------------------------------------------------------

def render(name: str, home: str, template_dir: Path = HERE) -> str:
    text = (template_dir / name).read_text(encoding="utf-8").replace("\r\n", "\n").replace("@HOME@", home)
    return text.replace("\n", "\r\n")


def render_env(home: str, template_dir: Path = HERE) -> str:
    return render("topview-env.cmd", home, template_dir)


def env_values(env_text: str) -> dict[str, str]:
    """Resolve the `set "K=V"` lines of the env file the way cmd would (%VAR% from earlier lines or the process)."""
    values: dict[str, str] = {}
    for name, raw in re.findall(r'^set "([A-Za-z0-9_]+)=(.*)"\r?$', env_text, flags=re.M):
        values[name] = re.sub(r"%([A-Za-z0-9_]+)%", lambda m: values.get(m[1], os.environ.get(m[1], m[0])), raw)
    return values


# --- helpers ------------------------------------------------------------------------------------------------------

def run(command: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None,
        capture: bool = False) -> subprocess.CompletedProcess[str]:
    log(f"+ {' '.join(command)}")
    result = subprocess.run(command, cwd=cwd, env=env, text=True, encoding="utf-8", errors="replace", check=False,
                            stdout=subprocess.PIPE if capture else None, stderr=subprocess.PIPE if capture else None)
    if result.returncode:
        detail = ((result.stderr or "") + (result.stdout or "")).strip()[-2000:] if capture else ""
        fail(f"command failed ({result.returncode}): {' '.join(command)}\n{detail}")
    return result


def output(command: list[str], cwd: Path | None = None) -> str:
    done = subprocess.run(command, cwd=cwd, capture_output=True, text=True, encoding="utf-8", check=False)
    return done.stdout.strip()


def rename(source: Path, target: Path) -> None:
    for attempt in range(3):
        try:
            source.rename(target)
            return
        except OSError as exc:
            if attempt == 2:
                fail(f"could not rename {source} -> {target}: {exc}")
            time.sleep(2)


def remove_tree(path: Path) -> None:
    def onexc(func, target, _exc):  # read-only files (git objects, npm caches)
        os.chmod(target, stat.S_IWRITE)
        func(target)
    if path.exists():
        shutil.rmtree(path, onexc=onexc)


def count_files(path: Path) -> int:
    return sum(1 for p in path.rglob("*") if p.is_file())


def tree_bytes(path: Path) -> int:
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


def port_in_use(port: int) -> bool:
    netstat = output(["netstat", "-ano", "-p", "TCP"])
    return any(re.search(rf":{port}\s.*LISTENING", line) for line in netstat.splitlines())


# --- steps --------------------------------------------------------------------------------------------------------

def preflight(home: Path, base_python: Path) -> dict[str, str]:
    guard(home)
    if (home / "app.prev.old").exists():
        fail(f"{home / 'app.prev.old'} is left from an interrupted deploy; inspect and remove it first")
    if not NODE.is_file():
        fail(f"Node.js not found at {NODE}")
    node_version = output([str(NODE), "--version"])
    major, minor = (int(x) for x in node_version.lstrip("v").split(".")[:2])
    if (major, minor) < (20, 6):
        fail(f"Node {node_version} is too old (need 20.6+)")
    if not base_python.is_file() or not output([str(base_python), "--version"]).startswith("Python 3.12"):
        fail(f"base Python 3.12 not found at {base_python} (pass --base-python or set TOPVIEW_BASE_PYTHON)")
    pnpm = shutil.which("pnpm")
    if not pnpm or output([pnpm, "--version"]) != PNPM_VERSION:
        fail(f"pnpm {PNPM_VERSION} not on PATH (put the corepack shim first)")
    uv = shutil.which("uv")
    if not uv:
        fail("uv not on PATH")
    anchor = Path(home.anchor or home)
    if shutil.disk_usage(anchor).free < MIN_FREE:
        fail(f"less than 3 GB free on {anchor}")
    store = output([pnpm, "-C", str(ROOT / "editor"), "store", "path"])
    if not store:
        fail("could not read the pnpm store path")
    return {"node": str(NODE), "nodeVersion": node_version, "pnpm": pnpm, "pnpmStore": store, "uv": uv,
            "python": str(base_python)}


def record() -> dict[str, object]:
    commit = output(["git", "rev-parse", "HEAD"], cwd=ROOT)
    dirty = bool(output(["git", "status", "--porcelain"], cwd=ROOT))
    init = (ROOT / "agent" / "topview_3d_cli" / "__init__.py").read_text(encoding="utf-8")
    cli_version = re.search(r'__version__\s*=\s*"([^"]+)"', init)[1]
    builder = json.loads((ROOT / "editor" / "packages" / "builder" / "package.json").read_text(encoding="utf-8"))
    return {"commit": commit, "dirty": dirty, "cliVersion": cli_version, "builderVersion": builder["version"]}


def stage(staging: Path, tools: dict[str, str]) -> dict[str, int]:
    if " " in str(staging):
        fail(f"staging path {staging} has a space (NODE_OPTIONS splits on it)")
    staging.mkdir(parents=True)
    archive = staging.parent / f"{staging.name}.tar"
    run(["git", "archive", "--format=tar", "-o", str(archive), "HEAD"], cwd=ROOT)
    with tarfile.open(archive) as tar:
        tar.extractall(staging, filter="data")
    archive.unlink()
    editor = staging / "editor"
    pnpm = tools["pnpm"]
    # The repo's store (on C:): otherwise pnpm creates <drive>:\.pnpm-store next to a staging folder on another drive.
    store = ["--store-dir", tools["pnpmStore"]]
    install = subprocess.run([pnpm, "-C", str(editor), "install", "--frozen-lockfile", "--offline", *store],
                             check=False)
    if install.returncode:
        log("offline pnpm install failed; retrying online")
        run([pnpm, "-C", str(editor), "install", "--frozen-lockfile", *store])
    run([pnpm, "-C", str(editor), "--filter", "@topview/3d-builder", "build"])
    runtime = staging / "agent" / "topview_3d_cli" / "_runtime"
    run([str(NODE), str(editor / "packages/director-cli/scripts/stage-runtime.mjs"), str(runtime),
         "--assets", str(staging / "builtin-assets")], cwd=staging)
    preload = (staging / "scripts" / "home" / "symlink-junction.cjs").as_posix()
    # next build's file tracer evaluates homedir()/LOCALAPPDATA/tmpdir() paths in Studio code; on another drive than
    # the trace root, path.relative() is absolute, so it treats C:\Users\... as inside the root and globs it (EPERM on
    # the "Application Data" junction). A home and temp inside staging (beside editor/) are outside the root.
    fake = staging / "build-home"
    for sub in ("Temp", r"AppData\Local", r"AppData\Roaming"):
        (fake / sub).mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "NODE_OPTIONS": f"--require {preload}", "NEXT_TELEMETRY_DISABLED": "1",
           "USERPROFILE": str(fake), "HOMEDRIVE": fake.drive, "HOMEPATH": str(fake)[len(fake.drive):],
           "TEMP": str(fake / "Temp"), "TMP": str(fake / "Temp"), "LOCALAPPDATA": str(fake / "AppData" / "Local"),
           "APPDATA": str(fake / "AppData" / "Roaming")}
    run([str(NODE), str(editor / "apps/studio/scripts/stage-standalone.mjs"), str(runtime / "studio")],
        cwd=staging, env=env)
    return {"directorCli": count_files(runtime / "director-cli"),
            "builtinAssets": count_files(runtime / "builtin-assets"), "studio": count_files(runtime / "studio")}


def install(home: Path, staging: Path, tools: dict[str, str], info: dict[str, object]) -> None:
    app = home / "app"
    app.mkdir()
    env = {**os.environ, "UV_NATIVE_TLS": "1"}
    venv = app / "venv"
    run([tools["uv"], "venv", "--python", tools["python"], str(venv)], env=env)
    run([tools["uv"], "pip", "install", "--python", str(venv / "Scripts" / "python.exe"), str(staging / "agent")],
        env=env)
    templates = staging / "scripts" / "home"
    (app / "topview-env.cmd").write_bytes(render_env(str(home), templates).encode("utf-8"))
    (app / "deploy.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    (home / "Topview.cmd").write_bytes(render("Topview.cmd", str(home), templates).encode("utf-8"))
    (home / "bin").mkdir(exist_ok=True)
    shim = render("topview-3d-cli.cmd", str(home), templates)
    (home / "bin" / "topview-3d-cli.cmd").write_bytes(shim.encode("utf-8"))
    for name in DATA_DIRS:
        (home / name).mkdir(parents=True, exist_ok=True)
    settings = home / "settings.json"
    if not settings.exists():
        paths = {name: str(home / name) for name in ("projects", "exports", "inbox", "templates", "library", "cache")}
        settings.write_text(json.dumps({"version": 1, **paths}, indent=2) + "\n", encoding="utf-8")


def cli(home: Path, *args: str) -> subprocess.CompletedProcess[str]:
    # The shim's env file sets TOPVIEW3D_HOME, so the cache comes from <home>\settings.json (default <home>\cache);
    # a caller's TOPVIEW3D_CACHE_DIR or folder override must not mask it.
    env = {name: value for name, value in os.environ.items() if name not in (*SETTINGS_ENV, "TOPVIEW3D_CACHE_DIR")}
    return subprocess.run([str(home / "bin" / "topview-3d-cli.cmd"), *args], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", check=False, env=env)


def check(home: Path, *, skip_browser: bool) -> dict[str, object]:
    if not skip_browser:
        log("+ topview-3d-cli browser ensure")
        ensured = cli(home, "browser", "ensure")
        if ensured.returncode:
            fail(f"browser ensure failed: {(ensured.stderr or ensured.stdout).strip()[-2000:]}")
    log("+ topview-3d-cli doctor --json")
    report = json.loads(cli(home, "doctor", "--json").stdout)
    if report.get("runtime") != "packaged":
        fail(f"doctor runtime is {report.get('runtime')!r}, not packaged")
    if not skip_browser and not report.get("ok"):
        bad = {k: v for k, v in report.get("checks", {}).items() if not v.get("ok")}
        fail(f"doctor not ok: {json.dumps(bad)}")
    return report


def studio_request(route: str, *, data: bytes | None = None,
                   headers: dict[str, str] | None = None) -> tuple[int, bytes]:
    """Plain HTTP to the smoke Studio. Not urllib: its opener builds an HTTPS context, and with SSLKEYLOGFILE set
    (Avast) this Python's OpenSSL aborts the process (OPENSSL_Uplink: no OPENSSL_Applink)."""
    connection = http.client.HTTPConnection("127.0.0.1", SMOKE_PORT, timeout=120)
    try:
        connection.request("POST" if data else "GET", route, body=data, headers=headers or {})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def smoke_env(base_env: dict[str, str], file_values: dict[str, str], cache: Path) -> dict[str, str]:
    """The smoke Studio's env: the install's env file with its own temporary cache and no settings home, so the
    smoke never reads <home>\\settings.json or lists the user's folders."""
    env = {**base_env, **file_values,
           "TOPVIEW3D_CACHE_DIR": str(cache), "TOPVIEW3D_DRAFTS_DIR": str(cache / "studio" / "drafts"),
           "PORT": str(SMOKE_PORT), "HOSTNAME": "127.0.0.1", "TOPVIEW_BRIDGE_PORT": str(SMOKE_BRIDGE_PORT)}
    for name in SETTINGS_ENV:
        env.pop(name, None)
    return env


def smoke(home: Path, build: Path) -> dict[str, object]:
    for port in (SMOKE_PORT, SMOKE_BRIDGE_PORT):
        if port_in_use(port):
            fail(f"port {port} is in use; smoke needs {SMOKE_PORT}/{SMOKE_BRIDGE_PORT} free")
    cache = build / "smoke-cache"
    remove_tree(cache)
    env = smoke_env(dict(os.environ), env_values((home / "app" / "topview-env.cmd").read_text(encoding="utf-8")), cache)
    studio = home / "app" / STUDIO_REL
    cache.mkdir(parents=True)
    base = f"http://127.0.0.1:{SMOKE_PORT}"
    with (build / "smoke-studio.log").open("w", encoding="utf-8") as studio_log:
        process = subprocess.Popen([str(NODE), str(studio / "server.js")], cwd=studio, env=env,
                                   stdout=studio_log, stderr=subprocess.STDOUT)
        log(f"smoke: server.js PID {process.pid} on {base} (bridge {SMOKE_BRIDGE_PORT})")
        try:
            started = time.monotonic()
            while True:
                if process.poll() is not None:
                    fail(f"smoke Studio exited early ({process.returncode}); see {build / 'smoke-studio.log'}")
                try:
                    if studio_request("/")[0] == 200:
                        break
                except (OSError, http.client.HTTPException):
                    pass
                if time.monotonic() - started > 90:
                    fail("smoke Studio did not answer within 90 s")
                time.sleep(1)
            ready = round(time.monotonic() - started, 1)
            status, body = studio_request("/api/projects")
            if status != 200:
                fail(f"GET /api/projects -> {status}")
            projects = json.loads(body)
            # A wrong bearer makes the route create the token file (never printed or logged).
            json_type = {"Content-Type": "application/json"}
            studio_request("/api/cli", data=b'{"args":["doctor"]}', headers={"Authorization": "Bearer x", **json_type})
            token = (cache / "studio" / "bridge-token").read_text(encoding="utf-8").strip()
            status, body = studio_request("/api/cli", data=json.dumps({"args": ["doctor", "--json"]}).encode(),
                                          headers={"Authorization": f"Bearer {token}", **json_type})
            del token
            if status != 200:
                fail(f"POST /api/cli -> {status}: {body[:300]!r}")
            reply = json.loads(body)
            doctor = json.loads(base64.b64decode(reply["stdout"]).decode("utf-8"))
            python = doctor["checks"]["python"]["executable"]
            venv = str(home / "app" / "venv").lower()
            if doctor.get("runtime") != "packaged" or not python.lower().startswith(venv):
                fail(f"bridge doctor: runtime {doctor.get('runtime')!r}, python {python}")
            listed = projects if isinstance(projects, list) else projects.get("projects", projects)
            return {"pid": process.pid, "readySeconds": ready, "projectsStatus": 200, "projects": len(listed),
                    "bridgeExit": reply["exitCode"], "bridgeRuntime": doctor["runtime"], "bridgePython": python}
        finally:
            subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], capture_output=True, check=False)
            try:
                process.wait(timeout=30)
            except subprocess.TimeoutExpired:
                pass
            time.sleep(1)
            remove_tree(cache)


def deploy(home: Path, *, base_python: Path, dry_run: bool, smoke_run: bool, skip_browser: bool) -> int:
    started = time.monotonic()
    tools = preflight(home, base_python)
    info = record()
    log(json.dumps({**info, **tools}, indent=2))
    if info["dirty"]:
        log("note: the working tree is dirty; only the committed HEAD is deployed")
    if dry_run:
        log(f"dry run: preflight ok; would stage in {home / 'build'} and install {home / 'app'}")
        return 0
    home.mkdir(parents=True, exist_ok=True)
    build = home / "build"
    staging = build / time.strftime("%Y%m%d-%H%M%S")
    app, prev, old = home / "app", home / "app.prev", home / "app.prev.old"
    timings: dict[str, float] = {}
    moved_prev = swapped = created = False
    try:
        staged_files = stage(staging, tools)
        timings["stage"] = round(time.monotonic() - started, 1)
        if prev.exists():
            rename(prev, old)
            moved_prev = True
        if app.exists():
            rename(app, prev)
            swapped = True
        created = True
        info.update(python=tools["python"], node=str(NODE), nodeVersion=tools["nodeVersion"],
                    deployedAt=time.strftime("%Y-%m-%dT%H:%M:%S%z"), stagingFiles=staged_files)
        install(home, staging, tools, info)
        timings["install"] = round(time.monotonic() - started - timings["stage"], 1)
        report = check(home, skip_browser=skip_browser)
        smoke_result = smoke(home, build) if smoke_run else None
    except BaseException:
        if created and app.exists():
            log(f"restoring: removing the new {app}")
            remove_tree(app)
        if swapped and prev.exists():
            rename(prev, app)
        if moved_prev and old.exists():
            rename(old, prev)
        raise
    remove_tree(old)
    remove_tree(staging)
    timings["total"] = round(time.monotonic() - started, 1)
    summary = {"deployed": str(app), "deployJson": json.loads((app / "deploy.json").read_text(encoding="utf-8")),
               "venvBytes": tree_bytes(app / "venv"), "doctorOk": report.get("ok"), "runtime": report.get("runtime"),
               "chromium": report.get("checks", {}).get("chromium", {}).get("executablePath"),
               "previous": str(prev) if prev.exists() else None, "smoke": smoke_result, "seconds": timings}
    log(json.dumps(summary, indent=2))
    return 0


def rollback(home: Path) -> int:
    guard(home)
    app, prev = home / "app", home / "app.prev"
    if not prev.is_dir():
        log(f"deploy: nothing to roll back to ({prev} is missing)")
        return 1
    if app.exists():
        rename(app, home / f"app.rolledback-{time.strftime('%Y%m%d-%H%M%S')}")
    rename(prev, app)
    log(f"rolled back: {app} is the previous deploy again")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--home", default=r"F:\Topview")
    parser.add_argument("--base-python", default=os.environ.get("TOPVIEW_BASE_PYTHON") or sys.executable,
                        help="Python 3.12 the app venv is built from (default: TOPVIEW_BASE_PYTHON, else this Python)")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--rollback", action="store_true")
    parser.add_argument("--smoke", action="store_true")
    parser.add_argument("--skip-browser", action="store_true")
    args = parser.parse_args(argv)
    if os.name != "nt":
        fail("deploy.py is Windows-only")
    home = Path(args.home)
    if args.rollback:
        return rollback(home)
    return deploy(home, base_python=Path(args.base_python), dry_run=args.dry_run, smoke_run=args.smoke, skip_browser=args.skip_browser)


if __name__ == "__main__":
    raise SystemExit(main())
