# Topview Director: CLI bridge for WSL agents

Fork-only document (Topview Director, 2026).

## Purpose

Windows owns the projects, the CLI and Studio (D-01). An agent running in WSL (OpenClaw) keeps calling
`topview-3d-cli ...` as before; a drop-in wrapper forwards each call to the Studio server on Windows, which runs
the real Windows CLI and returns its stdout, stderr and exit code unchanged (D-04, D-05, D-06). There is no
separate daemon: when Studio runs, the bridge is up.

## Start

Run Studio on Windows, either way:

- `F:\Topview\Topview.cmd`: the production Studio from the deployed copy `F:\Topview\app` on 3002 (the operator's
  daily Studio since Phase 7). Its env (`F:\Topview\app\topview-env.cmd`) sets `TOPVIEW3D_HOME=F:\Topview`; the cache
  folder comes from `F:\Topview\settings.json` (default `F:\Topview\cache`; Phase 8).
- `topview-3d-cli studio open <dir>` (starts a Studio only when 3002 is free)
- Development only, from the checkout on its own ports so it never meets the production Studio:
  `TOPVIEW_BRIDGE_PORT=3011 pnpm -C editor/apps/studio exec next dev --port 3010 --hostname 127.0.0.1`

Studio listens on `127.0.0.1:3002`. While WSL runs, a bridge-only listener also binds the `vEthernet (WSL*)`
address on port 3002 (for example `172.23.48.1:3002`). It rescans every 10 s, so after WSL starts (or its address
changes) the bridge is reachable within about 10 s.

## Install in WSL

From WSL, in the repo (seen as `/mnt/c/...`):

```bash
bash scripts/wsl/install-wrapper.sh            # side by side: ~/.local/bin/topview-3d-cli-bridge
bash scripts/wsl/install-wrapper.sh --replace  # drop-in: ~/.local/bin/topview-3d-cli
```

- Both write `~/.config/topview-director/bridge.json` = `{"tokenFile": "<WSL path of the Windows token file>", "port": 3002}`
  (mode 600). If the token file does not exist yet, the script warns: start Studio on Windows once.
- `--replace` moves the existing `~/.local/bin/topview-3d-cli` (the WSL venv shim) to
  `~/.local/bin/topview-3d-cli.wsl-venv` and installs the wrapper in its place. The WSL venv itself is not deleted.
  Undo: `mv ~/.local/bin/topview-3d-cli.wsl-venv ~/.local/bin/topview-3d-cli`.
- Running the script again updates the wrapper; nothing outside `~/.local/bin` and `~/.config/topview-director` is
  touched, and it runs as the normal user (no root).
- The wrapper needs only `python3` (stdlib).

## Old WSL CLI removed (D-06)

On 2026-11-27, after the Phase 6 gate and with the operator's OK, the old native WSL CLI was removed. The Phase 1 shim
`~/.local/bin/topview-3d-cli.wsl-venv` and the venv `~/.local/share/topview-3d-cli/venv` are gone. The backup folder is
`~/.local/share/topview-director/removed-20261127/`, which holds the shim and `topview-3d-cli-venv.tgz`. The archive
was checked with `tar tzf` before the delete; it has 3959 entries.
`~/.local/bin/topview-3d-cli` is still the bridge wrapper, and `~/.cache/topview-3d-cli` and `~/topview-demos` were not touched.

Rollback (WSL):

```bash
D=~/.local/share/topview-director/removed-20261127
mv "$D/topview-3d-cli.wsl-venv" ~/.local/bin/                       # the shim
tar xzf "$D/topview-3d-cli-venv.tgz" -C ~/.local/share/topview-3d-cli # the venv
# full return to the native WSL CLI (wrapper kept as topview-3d-cli-bridge):
mv ~/.local/bin/topview-3d-cli ~/.local/bin/topview-3d-cli-bridge && mv ~/.local/bin/topview-3d-cli.wsl-venv ~/.local/bin/topview-3d-cli
```

## OpenClaw skill sync

OpenClaw loads skills from `~/.openclaw/skills/` in WSL. Copy the fork's skill there with:

```bash
bash scripts/wsl/sync-openclaw-skill.sh --dry-run  # print source, destination, backup path and files; write nothing
bash scripts/wsl/sync-openclaw-skill.sh            # back up, install, verify
```

Re-run it after every change to `skills/topview-3d-cli/`.

- It refuses to run (exit 1, nothing copied) unless `topview-3d-cli` on PATH is the bridge wrapper (run
  `install-wrapper.sh --replace` first). If the installed wrapper differs from `scripts/wsl/topview-3d-cli`, it
  warns and continues.
- It touches only `~/.openclaw/skills/topview-3d-cli` and `~/.local/share/topview-director/`
  (`skill-backups/`, `skill-stage/`). Other skills, the git repo in `~/.openclaw/skills` and
  `~/.openclaw/backups/` are left alone; the script exits 1 if the skills folder listing changed.
- The old copy is backed up to `~/.local/share/topview-director/skill-backups/topview-3d-cli-<YYYYmmdd-HHMMSS>`
  (outside the skills folder, where a copy would load as a second skill).
- The installed copy has LF line endings and modes 755/644. The fork skill has no `scripts/`, so the old
  `scripts/studio-serve.sh` (a second Studio in WSL) is not carried over.
- `OPENCLAW_SKILLS_DIR` overrides the skills folder; `OPENCLAW_BIN` overrides the `openclaw` binary (default: the
  nvm install, because the `openclaw` on the WSL login PATH is the Windows npm shim).
- It ends with `openclaw skills info topview-3d-cli` (with `--agent $OPENCLAW_AGENT` when that is set): expect Ready and
  `~/.openclaw/skills/topview-3d-cli/SKILL.md`.

`~/.openclaw/skills/topview-3d-cli/.install.json` records the install:

| Field | Meaning |
|-------|---------|
| `source` | repo path in WSL |
| `commit` | `git rev-parse HEAD` of the repo |
| `dirty` | true if `skills/topview-3d-cli` had uncommitted changes |
| `contentSha256` | sha256 over the sorted `relpath + "\0" + bytes` of every installed file except `.install.json` |
| `cliVersion` | `__version__` in `agent/topview_3d_cli/__init__.py` |
| `syncedAt` | UTC time of the sync |
| `backup` | backup folder, or null on a first install |

Rollback (the script prints the exact line):

```bash
rm -rf ~/.openclaw/skills/topview-3d-cli && cp -a <backup> ~/.openclaw/skills/topview-3d-cli
```

## Wire contract

```
POST <base>/api/cli  Authorization: Bearer <token>
  { "args": string[], "cwd"?: "C:\\...", "stdin"?: base64, "timeoutMs"?: number }
200 { "exitCode", "stdout": base64, "stderr": base64, "timedOut": bool }
4xx/5xx { "ok": false, "code": "BRIDGE_...", "error": "..." }
GET <base>/api/cli/health (token required)
```

- 200 is returned for every CLI completion, including exit codes 1 and 2; the CLI's own JSON is inside
  `stdout`/`stderr` (base64 keeps the bytes exact).
- `args`: 1 to 256 strings. `cwd`: an existing absolute Windows directory. `stdin`: base64, sent only when an
  argument is exactly `-`. `timeoutMs`: default 15 min, max 60 min.
- Errors: 400 invalid body, 401 token, 403 caller/Host, 404 other paths, 413 output over 64 MiB, 500 spawn failure.
- The CLI runs without a shell, with `PYTHONUTF8=1`, so Chinese output survives. Windows output ends in `\r\n`.

## Path rules (D-10)

- Arguments: `/mnt/<drive>/...` becomes `<DRIVE>:\...` (also the value of `--opt=/mnt/...`). Any other absolute path
  (`/home/...`, `/tmp/...`) fails locally with `BRIDGE_PATH_UNMAPPABLE` (exit 2) before any request is sent.
- Working directory: under `/mnt/<drive>` it is sent as `cwd`, so relative arguments resolve on Windows. Outside it
  no `cwd` is sent, and a relative argument that names an existing local file fails with `BRIDGE_PATH_UNMAPPABLE`.
- Output: Windows paths in the CLI's output come back as `/mnt/<drive>/...`. In JSON output every string value that
  is a Windows path is mapped whole (spaces kept); other strings and non-JSON text (for example `doctor`) are
  mapped by pattern, which stops at whitespace. JSON stdout is re-emitted in the CLI's own format
  (`indent=2`, UTF-8, `\n`); JSON stderr lines stay one compact line.
- Paths **inside** input JSON files (operations, specs, payloads) are NOT mapped. Use project-relative paths there.
- Keep agent working files inside the Windows project tree (`/mnt/c/...`), not in `/tmp` or `~`.

## Project ids (D-03)

The Studio project id is `cli-` plus the first 16 hex characters of sha256 of `project_key(root)`
(`agent/topview_3d_cli/local_studio.py`; Studio's twin is `editor/apps/studio/src/projectKey.ts`). `project_key`
spells `/mnt/<d>/...` as `<D>:\...`, so a native WSL call, a bridge call and a Windows call on the same folder give the
same id. Every other path is hashed as is: ids of Windows (`C:\...`) and `/home/...` projects are unchanged, and the
registry still stores the raw path. Case is not normalised (`/mnt/c/users/...` and `C:\Users\...` differ), so copy
paths from command output instead of typing them.

## Env vars (WSL side)

| Variable | Meaning |
|----------|---------|
| `TOPVIEW_BRIDGE_URL` | Full base URL, for example `http://172.23.48.1:3002`. Overrides gateway discovery. |
| `TOPVIEW_BRIDGE_PORT` | Port used with the discovered gateway (default: `port` in `bridge.json`, else 3002). Studio reads the same variable on Windows for the WSL listener. |
| `TOPVIEW_BRIDGE_TOKEN` | The token itself. Wins over the files below. |
| `TOPVIEW_BRIDGE_TOKEN_FILE` | Path of the token file. Wins over `bridge.json`. Also overrides the path the install script stores. |
| `TOPVIEW_BRIDGE_TIMEOUT_MS` | `timeoutMs` sent with each call (the bridge caps it at 60 min). The wrapper waits this long plus 30 s. |

Without `TOPVIEW_BRIDGE_URL`, the wrapper reads the default gateway from `/proc/net/route` on every call (WSL NAT
mode: the gateway is the Windows host, and it can change after a reboot).

## Token

- Windows file: `<cache>\studio\bridge-token`, where `<cache>` is `TOPVIEW3D_CACHE_DIR`, else the settings cache
  folder when `TOPVIEW3D_HOME` is set, else `%LOCALAPPDATA%\topview-3d-cli\Cache`.
  The F: Studio (`Topview.cmd`) sets `TOPVIEW3D_HOME=F:\Topview` and `F:\Topview\settings.json` names the cache
  `F:\Topview\cache` (also the default), so its file is
  `F:\Topview\cache\studio\bridge-token` (WSL: `/mnt/f/Topview/cache/studio/bridge-token`). Studio creates it (64 hex characters) the first time it starts and reads it on every request.
- Rotation: delete the file and restart Studio. The install script does not need to run again: `bridge.json`
  stores the file path, not the token.
- The token is never logged. Every request needs it, on loopback too.
- Studio started from an MSIX-packaged app (for example a Claude Desktop agent session) has its `%LOCALAPPDATA%`
  writes redirected by Windows to `%LOCALAPPDATA%\Packages\<package>\LocalCache\Local\...`, so the token lands there
  and WSL does not see it at the normal path (the wrapper reports `BRIDGE_UNAUTHORIZED`, "no bridge token"). Either
  start Studio from a normal terminal, or point WSL at the redirected file for that session, for example
  `export TOPVIEW_BRIDGE_TOKEN_FILE=/mnt/c/Users/<you>/AppData/Local/Packages/<package>/LocalCache/Local/topview-3d-cli/Cache/studio/bridge-token`.

### Windows app agent sessions (MSIX)

An agent session inside an MSIX-packaged Windows app (for example the Claude Desktop app) gets every
`%LOCALAPPDATA%` write redirected to `%LOCALAPPDATA%\Packages\<package>\LocalCache\Local\...`. That covers the bridge
token above and also the Studio project registry `topview-3d-cli\Cache\studio\projects.txt`. So a Windows-side
`topview-3d-cli studio open C:\...` run from such a session registers the project where the operator's Studio cannot see it,
and the Studio URL answers `STUDIO_PROJECT_MISSING`.

From those sessions, register through the WSL bridge instead: first probe `http://127.0.0.1:3002` (Studio must
already be running, so `studio open` never starts one), then run
`wsl.exe -e sh -lc 'topview-3d-cli studio open /mnt/c/...'`. The CLI then runs inside Studio's own process and
writes the normal registry. The operator's own shell and OpenClaw are not affected. There is no code fix for this (D-04).

Since Phase 7 this applies only to the old `%LOCALAPPDATA%` cache. The F: Studio keeps its registry and token in
`F:\Topview\cache`, which Windows does not redirect, so a Windows-side registration from such a session works
directly: probe `http://127.0.0.1:3002` first, then run `F:\Topview\bin\topview-3d-cli.cmd studio open F:\Topview\projects\<name>`
(the shim sets `TOPVIEW3D_HOME=F:\Topview`, so the cache is the one in `F:\Topview\settings.json`, `F:\Topview\cache`).

## Deploy

`F:\Topview\app` is a deployed copy of the committed `HEAD`, refreshed from the repo:

```
agent/.venv/Scripts/python.exe scripts/home/deploy.py [--dry-run] [--smoke]
agent/.venv/Scripts/python.exe scripts/home/deploy.py --rollback   # swap app.prev back
```

It refuses (and writes nothing) while any process runs from `F:\Topview\app`, so stop the F: Studio before a
deploy. The previous install is kept as `F:\Topview\app.prev`; data folders and `settings.json` are never touched.

## WSL bridge on the F: token (Phase 7, 07-03)

The real C: token file was copied byte for byte to `F:\Topview\cache\studio\bridge-token` (from WSL, never printed),
so the C: dev Studio and the F: Studio share one token and the OpenClaw agent works before and after the switch.
`bridge.json` was backed up, then rewritten by
`TOPVIEW_BRIDGE_TOKEN_FILE=/mnt/f/Topview/cache/studio/bridge-token bash scripts/wsl/install-wrapper.sh --replace`
(same wrapper, mode 600). The agent's skill was re-synced at `ec38919`.

```
# backup of the old bridge.json (tokenFile on the C: cache):
~/.config/topview-director/bridge.json.bak-20261127-225224
# rollback (the F: token copy can stay; Studio reuses an existing token file):
cp -p ~/.config/topview-director/bridge.json.bak-20261127-225224 ~/.config/topview-director/bridge.json
# skill backup and rollback:
rm -rf ~/.openclaw/skills/topview-3d-cli && cp -a ~/.local/share/topview-director/skill-backups/topview-3d-cli-20261127-225224 ~/.openclaw/skills/topview-3d-cli
```

## Security

- Studio binds `127.0.0.1:3002` only; the bridge listener binds only the `vEthernet (WSL*)` IPv4 address.
  Studio never binds `0.0.0.0`, so it is not reachable from the LAN (D-08).
- The WSL listener checks that the caller is inside the WSL subnet (403 otherwise) and serves only
  `/api/cli` and `/api/cli/health`.
- The loopback routes reject a foreign `Host` header (DNS-rebinding defence).
- Token on every request (401 otherwise).

## Firewall (D-09)

On this machine the existing inbound rule for `node.exe` already lets WSL reach port 3002. Check:

- Windows, while Studio runs: `netstat -ano | findstr :3002`
  Expect only `127.0.0.1:3002` and `172.x.x.x:3002` LISTENING (no `0.0.0.0:3002`, no `[::]:3002`).
- WSL: `curl -sS -m 3 -o /dev/null -w '%{http_code}\n' http://$(ip route show default | awk '{print $3}'):3002/api/cli/health`
  Expect `401` (reachable; the token was not sent). With the token header it returns `200`.

Only if the WSL check times out, the operator adds this rule themselves in an elevated PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Topview Director CLI bridge (WSL only)" -Direction Inbound -Action Allow `
  -Protocol TCP -LocalPort 3002 -InterfaceAlias "vEthernet (WSL*)" -Profile Any
```

## Locking

The CLI's project lock (`.topview-3d/.lock`) is taken on Windows. File locks taken from WSL on DrvFs (`/mnt/c`)
do not interoperate with Windows locks, so WSL must not run its own CLI on these projects. Use the wrapper (or the
Windows CLI) for every write.

## Error codes

All bridge codes are in `agent/topview_3d_cli/local_errors.py`. The wrapper prints them as one line
`{"ok": false, "code": "...", "error": "..."}` on stderr.

| Code | Exit | Meaning |
|------|------|---------|
| `BRIDGE_UNAVAILABLE` | 1 | The WSL wrapper cannot reach the Studio bridge (Studio not running on Windows, or not bound to the WSL network yet). |
| `BRIDGE_UNAUTHORIZED` | 1 | The bridge rejected the request: missing or wrong token. |
| `BRIDGE_FORBIDDEN` | 1 | The bridge refused the caller: not loopback or the WSL network, or a foreign Host header. |
| `BRIDGE_REQUEST_INVALID` | 2 | The bridge request is not POST {args: string[], cwd?, stdin?, timeoutMs?} on /api/cli. |
| `BRIDGE_PATH_UNMAPPABLE` | 2 | A path argument or the working directory is outside /mnt/<drive> and cannot be mapped to Windows. |
| `BRIDGE_TIMEOUT` | 1 | The CLI run exceeded the bridge timeout and was killed. |
| `BRIDGE_OUTPUT_TOO_LARGE` | 1 | The CLI wrote more than 64 MiB to stdout or stderr; the run was killed. |
| `BRIDGE_SPAWN_FAILED` | 1 | The Studio server could not start the Windows CLI. |

Wrapper specifics: a missing token (no env var, no readable token file) is reported as `BRIDGE_UNAUTHORIZED`
before any request; a connect that does not complete within 5 s (for example a firewall drop) is
`BRIDGE_UNAVAILABLE`; a reply that does not arrive within `timeoutMs` + 30 s is `BRIDGE_TIMEOUT`.
