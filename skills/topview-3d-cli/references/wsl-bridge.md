# Running from WSL through the Studio bridge

On a Windows machine the project folders, the CLI and Studio all live on Windows. An agent in WSL
reaches them through a small bridge wrapper: the `topview-3d-cli` on its PATH forwards every call to
the user's running Studio, which runs the Windows CLI and returns its output unchanged. Every
command, option and JSON result in this skill works the same way through it.

## Rules

- **Where scenes live.** `F:\Topview\projects` on Windows is `/mnt/f/Topview/projects` in WSL.
  Create new scenes by bare name (`topview-3d-cli project init ticket-hall`): the Windows CLI puts
  them in the projects folder (`topview-3d-cli settings show`) and returns the `project` path as
  `/mnt/f/...`. Keep their spec files and images inside the project.
- **Bare names.** A bare name (`project init ticket-hall`, `director ref --image photo.png` for an
  image in the inbox folder) passes the wrapper unchanged, unless a file or folder of that name sits
  in your own current folder outside `/mnt`; run from your workspace, or from under `/mnt/...`.
- **The wrapper on PATH is the CLI.** Run `topview-3d-cli ...` as is. Never call a venv path
  directly, never look for another copy and never install the CLI in WSL; a second copy would write
  the same project from two runtimes.
- **Studio is the user's.** It runs on Windows and the bridge lives inside it. Never start, stop or
  restart it, and never start a Studio in WSL. If a call fails with `BRIDGE_UNAVAILABLE`, ask the
  user to start Studio on Windows, then retry.
- **Open in Studio = register and hand over.** `topview-3d-cli studio open <dir>` through the bridge
  only registers the project with the running Studio and returns `url` and `projectId`. Give the
  `url` to the user; they open it on Windows. Do not try to open a browser from WSL.
- **Files under the project.** Every path you pass (project folders, spec files, images) must be
  under `/mnt/<drive>/...` so Windows can see it. Keep spec files and images inside the project
  tree, or pass `-` and send the JSON on stdin. `/home/...` and `/tmp/...` paths fail with
  `BRIDGE_PATH_UNMAPPABLE`.
- **Copy paths from command output.** Paths in results come back as `/mnt/f/...`. Copy them
  verbatim; do not retype them or change their case, because the project id is derived from the
  path.
- **Long commands.** The wrapper waits up to 15 minutes for one call (a long export or review).
  Do not start the same write again while one is still running.
- **Evidence.** Record paths in the BOM (`topview-3d-cli bom checkpoint`) relative to the project,
  (`.topview-3d/renders/...`), never as absolute paths. Exports land outside the project, in the
  exports folder: the result's `exportDir` comes back as `/mnt/f/Topview/exports/<project>/<exportId>`.

## Bridge errors

These come from the wrapper or the bridge, not from the scene. Nothing was written.

| Code | Meaning and what to do |
| --- | --- |
| `BRIDGE_UNAVAILABLE` | Studio is not running on Windows, or not yet reachable from WSL; ask the user to start Studio, then retry |
| `BRIDGE_UNAUTHORIZED` | The bridge refused the call; ask the user to re-run the wrapper install (`install-wrapper.sh`) |
| `BRIDGE_FORBIDDEN` | The bridge refused the caller's network address; tell the user, do not change network settings yourself |
| `BRIDGE_REQUEST_INVALID` | The wrapper sent a malformed request (for example a bad timeout value); report it to the user |
| `BRIDGE_PATH_UNMAPPABLE` | A path or the working directory is outside `/mnt/<drive>`; move the file under the project and pass that path |
| `BRIDGE_TIMEOUT` | The command ran past the wrapper's wait and was stopped; check `topview-3d-cli director show <dir>`, then retry once |
| `BRIDGE_OUTPUT_TOO_LARGE` | The command printed more than 64 MiB; ask for less (one cut, `--limit`) |
| `BRIDGE_SPAWN_FAILED` | Studio could not start the Windows CLI; tell the user |

The brief-to-export flow, with its stops, is in `director-flow.md`.
