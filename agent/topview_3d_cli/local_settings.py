"""User settings: the folders Topview uses, from TOPVIEW3D_HOME/settings.json (contract: docs/topview-3d-cli.md)."""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any

from topview_3d_cli.local_errors import LocalProjectError

SETTINGS_VERSION = 1
SETTINGS_NAME = "settings.json"
FOLDERS = ("projects", "exports", "inbox", "templates", "library", "cache")
FOLDER_ENV = {name: f"TOPVIEW3D_{name.upper()}_DIR" for name in FOLDERS}  # cache -> TOPVIEW3D_CACHE_DIR (existing)
HOME_ENV = "TOPVIEW3D_HOME"


def settings_home() -> Path | None:
    """The settings home, from TOPVIEW3D_HOME only (no code default)."""
    raw = os.environ.get(HOME_ENV, "").strip()
    return Path(raw).expanduser() if raw else None


def settings_file() -> Path | None:
    home = settings_home()
    return home / SETTINGS_NAME if home is not None else None


def _invalid(path: Path, reason: str, **details: Any) -> LocalProjectError:
    return LocalProjectError("SETTINGS_INVALID", f"{path}: {reason}", details={"file": str(path), **details})


def read_settings() -> dict[str, Any]:
    """The settings object; ``{}`` without a home or without the file. Read on every call (D-01)."""
    path = settings_file()
    if path is None:
        return {}
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    except OSError as exc:
        raise _invalid(path, f"cannot be read ({exc})") from exc
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise _invalid(path, f"is not JSON ({exc})") from exc
    if not isinstance(data, dict):
        raise _invalid(path, "is not a JSON object")
    version = data.get("version")
    if not isinstance(version, int) or isinstance(version, bool):
        raise _invalid(path, "has no integer version")
    if version > SETTINGS_VERSION:
        raise _invalid(path, f"version {version} was written by a newer topview-3d-cli", version=version)
    if version < SETTINGS_VERSION:
        raise _invalid(path, f"version {version} is not supported", version=version)
    for name in FOLDERS:
        if name in data and not isinstance(data[name], str):
            raise _invalid(path, f"{name} must be a folder path string", name=name)
    return data


def _from_file(home: Path, data: dict[str, Any], name: str) -> tuple[Path, str]:
    value = data.get(name)
    if isinstance(value, str) and value.strip():
        return home / Path(value.strip()).expanduser(), "settings"  # absolute, or relative to the home
    return home / name, "default"


def folder(name: str) -> tuple[Path | None, str]:
    """``(path, source)``: env, then settings.json, then ``<home>/<name>``; ``None`` without a home (legacy)."""
    raw = os.environ.get(FOLDER_ENV[name], "").strip()
    if raw:
        return Path(raw).expanduser(), "env"
    home = settings_home()
    if home is None:
        return None, "default" if name == "cache" else "unset"
    try:
        data = read_settings()
    except LocalProjectError:
        if name == "cache":  # registry, bridge files and Studio keep working while the file is broken
            return home / "cache", "default"
        raise
    return _from_file(home, data, name)


_RESERVED = re.compile(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$", re.I)
_BAD = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def is_bare_name(value: str) -> bool:
    """A plain name (no separator, drive, ``~``, ``.`` or ``..``): looked up in a settings folder."""
    return not ("/" in value or "\\" in value or re.match(r"^[A-Za-z]:", value) or value.startswith("~")
                or value in (".", ".."))


def check_project_name(name: str) -> str:
    if (not name or name != name.strip() or len(name) > 100 or _BAD.search(name) or name[-1] in ". "
            or name.startswith((".", "-")) or _RESERVED.match(name)):
        raise LocalProjectError("PROJECT_NAME_INVALID", f"{name!r} is not a usable folder name",
                                details={"name": name})
    return name


def resolve_new_project(arg: str, *, force: bool) -> tuple[Path | None, Path | None]:
    """``(target, projects folder)`` for ``project init <bare name>`` with a projects folder, else ``(None, None)``."""
    projects = folder("projects")[0] if is_bare_name(arg) else None
    if projects is None:
        return None, None  # legacy: a path, or a name relative to the cwd
    check_project_name(arg)
    if force:
        raise LocalProjectError("USAGE_INVALID", "--force needs a full path", details={"name": arg})
    projects = projects.resolve()
    target = projects / arg
    if target.exists() or target.is_symlink():
        reason = "project" if (target / ".topview-3d").exists() else "folder exists"
        raise LocalProjectError("PROJECT_EXISTS", f"{target} already exists",
                                details={"path": str(target), "reason": reason})
    projects.mkdir(parents=True, exist_ok=True)
    return target, projects


def inbox_file(value: str) -> Path | None:
    """``<inbox>/<value>`` when ``value`` is a bare name of a file in the inbox folder, else ``None``."""
    inbox = folder("inbox")[0] if is_bare_name(value) else None
    if inbox is None:
        return None
    path = inbox / value
    return path if path.is_file() else None


def settings_check() -> dict[str, Any]:
    """The ``settings`` check of ``doctor``."""
    path = settings_file()
    if path is None:
        return {"ok": True, "file": None, "detail": "no TOPVIEW3D_HOME"}
    try:
        read_settings()
    except LocalProjectError as exc:
        return {"ok": False, "code": exc.code, "error": str(exc), "file": str(path),
                "hint": "Fix or remove the settings file, then run `topview-3d-cli settings show`."}
    return {"ok": True, "file": str(path), "exists": path.is_file()}


def _folder_view(name: str) -> dict[str, Any]:
    try:
        path, source = folder(name)
    except LocalProjectError:
        path, source = None, "invalid"
    if name == "cache" and path is None:
        from topview_3d_cli.runtime import user_cache_dir  # lazy: runtime imports this module lazily

        path = user_cache_dir()
    return {"path": str(path) if path is not None else None, "source": source, "env": FOLDER_ENV[name]}


def _unknown_warnings(data: dict[str, Any]) -> list[str]:
    return [f"unknown setting {name!r} is kept as is" for name in data if name not in (*FOLDERS, "version")]


def settings_show() -> dict[str, Any]:
    """Home, file, version and the six folders with path and source. An invalid file gives ``ok: false``."""
    home = settings_home()
    path = settings_file()
    result: dict[str, Any] = {"ok": True, "home": str(home) if home is not None else None,
                              "settingsFile": str(path) if path is not None else None,
                              "exists": bool(path is not None and path.is_file()), "version": None,
                              "folders": {}, "warnings": []}
    try:
        data = read_settings()
    except LocalProjectError as exc:
        result.update(ok=False, code=exc.code, error=str(exc), details=exc.details)
        data = {}
    result["version"] = data.get("version")
    result["warnings"] = _unknown_warnings(data)
    result["folders"] = {name: _folder_view(name) for name in FOLDERS}
    return result


def _key(path: Path) -> str:
    return os.path.normcase(str(path.resolve()))


def _inside(path: Path, parent: Path) -> bool:
    child, root = _key(path), _key(parent)
    return child == root or child.startswith(root.rstrip(os.sep) + os.sep)


def _local_drive(path: Path) -> bool:
    if sys.platform != "win32":
        return True
    import ctypes

    drive = Path(os.path.abspath(path)).drive
    return bool(drive) and ctypes.windll.kernel32.GetDriveTypeW(f"{drive}\\") in (2, 3, 6)  # removable, fixed, RAM


def _refuse(name: str, path: Path | str, reason: str) -> LocalProjectError:
    return LocalProjectError("SETTINGS_FOLDER_INVALID", f"{name} folder {path}: {reason}",
                             details={"name": name, "path": str(path), "reason": reason})


def _check_value(name: str, value: str, home: Path, resolved: dict[str, Path]) -> Path:
    raw = value.strip()
    if not raw:
        raise _refuse(name, value, "empty")
    if raw.startswith(("\\\\", "//")):
        raise _refuse(name, raw, "network paths are not supported; use a local drive")
    path = resolved[name]
    if not _local_drive(path):
        raise _refuse(name, path, "not on a local drive")
    if _inside(path, home / "app"):
        raise _refuse(name, path, "inside the app folder, which a deploy replaces")
    if _key(path) == _key(home):
        raise _refuse(name, path, "is the home folder itself")
    for other in FOLDERS:
        if other != name and _key(path) == _key(resolved[other]):
            raise _refuse(name, path, f"is also the {other} folder")
    return path


def _make_writable(name: str, path: Path) -> None:
    try:
        path.mkdir(parents=True, exist_ok=True)
        probe = path / ".topview-write-probe"
        probe.write_bytes(b"")
        probe.unlink()
    except OSError as exc:
        raise _refuse(name, path, f"cannot be created or written ({exc})") from exc


def _content(path: Path) -> int:
    if not path.is_dir():
        return 0
    return sum(1 for entry in path.iterdir() if not entry.name.startswith("."))


CACHE_NOTES = [
    "Restart Studio: it reads the cache folder when it starts.",
    "Copy studio/projects.txt and studio/bridge-token from the old cache folder, or the Studio project list "
    "and the WSL bridge start empty.",
    "The Playwright npm prefix (node/) is under the cache folder: run `topview-3d-cli browser ensure` again.",
    "Browsers stay where PLAYWRIGHT_BROWSERS_PATH points (ms-playwright) and are not downloaded again.",
]


def settings_set(*, values: dict[str, str], dry_run: bool) -> dict[str, Any]:
    """Validate, back up ``settings.json`` to ``settings.json.prev`` and write it; the CLI is its only writer."""
    home = settings_home()
    if home is None:
        raise LocalProjectError("SETTINGS_HOME_UNSET", f"{HOME_ENV} is not set, so there is no settings file to change")
    path = home / SETTINGS_NAME
    current = read_settings()
    updated = {**current, "version": SETTINGS_VERSION, **values}
    old = {name: _from_file(home, current, name)[0] for name in FOLDERS}
    new = {name: _from_file(home, updated, name)[0] for name in FOLDERS}
    for name in FOLDERS:
        if name in values:
            _check_value(name, values[name], home, new)
    warnings = [f"{FOLDER_ENV[name]} is set and overrides the {name} setting" for name in FOLDERS
                if name in values and os.environ.get(FOLDER_ENV[name], "").strip()]
    changed = []
    for name in FOLDERS:
        if name in values and _key(old[name]) != _key(new[name]):
            entries = _content(old[name])
            changed.append({"name": name, "from": str(old[name]), "to": str(new[name]),
                            "oldHasContent": entries > 0, "oldEntries": entries})
    names = {item["name"] for item in changed}
    registered: list[str] = []
    if not dry_run:
        for name in FOLDERS:
            if name in values:
                _make_writable(name, new[name])
        if "projects" in names and old["projects"].is_dir():  # D-01: existing scenes stay registered
            from topview_3d_cli.local_studio import register_studio_project

            for child in sorted(old["projects"].iterdir()):
                if (child / ".topview-3d" / "metadata.json").is_file():
                    register_studio_project(child.resolve())
                    registered.append(str(child.resolve()))
        from topview_3d_cli.local_project import atomic_write_json

        if path.is_file():
            (home / f"{SETTINGS_NAME}.prev").write_bytes(path.read_bytes())
        atomic_write_json(path, updated)
    result = {**settings_show(), "dryRun": dry_run, "changed": changed, "registered": registered}
    result["warnings"] = [*result["warnings"], *warnings]
    if "cache" in names:
        result.update(restartRequired=True, notes=CACHE_NOTES)
    return result


def register_settings(group: Any) -> None:
    """Add ``settings show`` and ``settings set`` to ``group`` (the subparsers of ``topview-3d-cli settings``)."""
    group.add_parser("show", help="the settings file and the folder each setting resolves to")
    setting = group.add_parser("set", help="change folders in settings.json (backup in settings.json.prev)")
    for name in FOLDERS:
        setting.add_argument(f"--{name}", metavar="DIR", help=f"{name} folder (absolute, or relative to the home)")
    setting.add_argument("--dry-run", action="store_true", help="validate and report without writing")


def settings_dispatch(args: Any) -> dict[str, Any]:
    if args.settings_command == "show":
        return settings_show()
    values = {name: getattr(args, name) for name in FOLDERS if getattr(args, name) is not None}
    if not values:
        raise LocalProjectError("USAGE_INVALID", "settings set: give at least one folder option")
    return settings_set(values=values, dry_run=args.dry_run)
