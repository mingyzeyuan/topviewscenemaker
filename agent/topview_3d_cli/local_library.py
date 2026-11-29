"""User model library: fitted props shared by every project (contract: docs/topview-3d-cli.md "Model library").

The library is ``<library>/manifest.json`` (``scene3d-asset-manifest`` v1) with ``props/lib_<slug>.<glb|gltf>``,
``covers/``, ``.backup/`` and ``.lock``. Projects reference a model by the key ``library:<id>`` and never copy it.
"""
from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import re
import shutil
import tempfile
from collections import Counter
from datetime import datetime
from pathlib import Path
from typing import Any

from topview_3d_cli.gltf_fit import bake_fit, check_supported, is_skinned, read_model, write_model
from topview_3d_cli.local_assets import (MANIFEST_NAME, asset_key, import_asset, load_assets, public_asset_entry,
                                         read_manifest)
from topview_3d_cli.local_director_refs import check_image
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import STATE_DIR_NAME, open_project, utc_timestamp
from topview_3d_cli.local_settings import folder
from topview_3d_cli.local_studio import project_registry_path, studio_project_id
from topview_3d_cli.project_lock import project_lock
from topview_3d_cli.renderer import director_cli

PREFIX = "lib_"
SUGGESTED = ["Furniture", "Vehicles", "Set pieces", "Plants", "Small props"]
MAX_TEXT = 100
MAX_SIZE = 1000.0
BACKUP_DIR = ".backup"
CONTROL = re.compile(r"[\x00-\x1f\x7f]")
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def library_root_or_none() -> Path | None:
    """The library folder if it is set and exists; ``None`` otherwise (also for a broken settings file)."""
    try:
        path, _ = folder("library")
    except LocalProjectError:
        return None
    return path if path is not None and path.is_dir() else None


def library_root() -> Path:
    path, _ = folder("library")
    if path is None:
        raise LocalProjectError("LIBRARY_FOLDER_UNSET",
                                "no library folder: set TOPVIEW3D_HOME (settings.json) or TOPVIEW3D_LIBRARY_DIR")
    path.mkdir(parents=True, exist_ok=True)
    return path


def _text(value: str, field: str) -> str:
    text = value.strip()
    if not text or len(text) > MAX_TEXT or CONTROL.search(text):
        raise LocalProjectError("LIBRARY_NAME_INVALID", f"--{field} must be 1-{MAX_TEXT} characters without "
                                f"control characters", details={"field": field})
    return text


def _slug(name: str) -> str:
    return re.sub(r"_+", "_", re.sub(r"[^a-z0-9_-]", "_", name.lower())).strip("_")[:60]


def _free(base: str, taken: set[str]) -> str:
    wanted, number = base, 2
    while wanted in taken:
        wanted, number = f"{base}_{number}", number + 1
    return wanted


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_manifest(root: Path, manifest: dict[str, Any]) -> None:
    """Atomic manifest write (the same pattern as ``local_assets.import_asset``)."""
    descriptor, temporary = tempfile.mkstemp(prefix=".manifest.", suffix=".tmp", dir=root)
    with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
        json.dump(manifest, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    os.chmod(temporary, 0o644)
    os.replace(temporary, root / MANIFEST_NAME)


def _choose_id(name: str, asset_id: str | None, sha: str, taken: set[str], *, library: bool) -> str:
    if asset_id is not None:
        wanted = asset_id if not library or asset_id.startswith(PREFIX) else PREFIX + asset_id
        if not library and wanted.startswith(PREFIX):
            raise LocalProjectError("ASSET_IMPORT_INVALID", "project model ids may not start with lib_",
                                    details={"reason": "id"})
        if wanted in taken:
            raise LocalProjectError("ASSET_IMPORT_INVALID", f"{wanted} is already in use", details={"reason": "id"})
        return wanted
    slug = _slug(name)
    while not library and slug.startswith(PREFIX):
        slug = slug[len(PREFIX):]
    slug = slug or sha[:8]
    return _free(PREFIX + slug if library else slug, taken)


def _probe(source: Path) -> tuple[dict[str, Any], str | None]:
    """Headless cover + Box3 bounds (D-05) via ``director-cli model-probe``; a failure never blocks the import.

    Returns ``({"png": bytes, "bounds": (min, max)}, None)`` with only the parts that came back valid, or
    ``({}, code)`` when the renderer failed (``BROWSER_NOT_INSTALLED``, ``RENDERER_FAILED``, ...).
    """
    try:
        result = director_cli("model-probe", {"file": str(source.resolve())})
    except LocalProjectError as error:
        return {}, error.code
    probe: dict[str, Any] = {}
    try:
        data = base64.b64decode(result.get("png") or "", validate=True)
    except (ValueError, TypeError):
        data = b""
    if data.startswith(PNG_SIGNATURE):
        probe["png"] = data
    bounds = result.get("bounds") if isinstance(result.get("bounds"), dict) else {}
    low, high = bounds.get("min"), bounds.get("max")
    if all(isinstance(v, list) and len(v) == 3 and all(isinstance(n, (int, float)) and math.isfinite(n) for n in v)
           for v in (low, high)) and max(h - l for l, h in zip(low, high)) > 0:
        probe["bounds"] = ([float(n) for n in low], [float(n) for n in high])
    return probe, None


def library_import(file: str, *, name: str, category: str | None, size: float | None, cover: str | None,
                   asset_id: str | None, project: str | None) -> dict[str, Any]:
    """Fit a GLB/GLTF and add it to the library, or to ``project``'s own assets (D-03 This project)."""
    name = _text(name, "name")
    category = _text(category, "category") if category is not None else None
    target = 1.0 if size is None else size
    if not math.isfinite(target) or not 0 < target <= MAX_SIZE:
        raise LocalProjectError("USAGE_INVALID", f"--size must be above 0 and at most {MAX_SIZE:g} metres")
    source = Path(file).expanduser()
    if not source.is_file():
        raise LocalProjectError("ASSET_IMPORT_INVALID", f"{source} is not a file", details={"reason": "missing"})
    cover_bytes, cover_ext = check_image(cover) if cover else (None, None)
    gltf, bin_chunk, kind = read_model(source)
    check_supported(gltf, kind)
    sha = _sha256(source)
    warnings: list[str] = []
    if project is not None:
        paths = open_project(project).paths
        root, lock = paths.assets, project_lock(paths.state)
    else:
        root = library_root()
        lock = project_lock(root, create=True)
    skinned = is_skinned(gltf)
    probe, probe_error = (_probe(source) if cover_bytes is None or skinned else ({}, None))  # outside the lock
    if cover_bytes is None and "png" in probe:
        cover_bytes, cover_ext = probe["png"], "png"
    if not skinned:
        fit: dict[str, Any] = bake_fit(gltf, target=target)
    elif "bounds" in probe:
        fit = bake_fit(gltf, target=target, bounds=probe["bounds"])
    else:
        fit = {"skipped": "SKINNED"}
        warnings.append("LIBRARY_FIT_SKIPPED:SKINNED")
    with lock:
        root.mkdir(parents=True, exist_ok=True)
        taken = {entry.get("id") for entry in read_manifest(root)["assets"] if isinstance(entry, dict)}
        new_id = _choose_id(name, asset_id, sha, taken, library=project is None)
        temporaries: list[Path] = []
        try:
            model = source
            if "skipped" not in fit:
                descriptor, raw = tempfile.mkstemp(prefix=".import.", suffix=source.suffix.lower(), dir=root)
                os.close(descriptor)
                model = Path(raw)
                temporaries.append(model)
                write_model(model, gltf, bin_chunk, kind)
            cover_file = None
            if cover_bytes is not None:
                descriptor, raw = tempfile.mkstemp(prefix=".cover.", suffix=f".{cover_ext}", dir=root)
                os.close(descriptor)
                cover_file = Path(raw)
                temporaries.append(cover_file)
                cover_file.write_bytes(cover_bytes)
            import_asset(root, model, kind="prop", asset_id=new_id,
                         key=f"library:{new_id}" if project is None else None, cover=cover_file, name=name,
                         category=category)
        finally:
            for temporary in temporaries:
                temporary.unlink(missing_ok=True)
        manifest = read_manifest(root)
        entry = next(item for item in manifest["assets"] if item.get("id") == new_id)
        entry.update({"fit": fit, "importedFrom": {"file": source.name, "sha256": sha}, "importedAt": utc_timestamp()})
        write_manifest(root, manifest)
    if cover_bytes is None:
        warnings.append(f"LIBRARY_COVER_SKIPPED:{probe_error or 'RENDER_RESULT_INVALID'}")
    return {"ok": True, "root": str(root), "target": "library" if project is None else "project",
            "model": {"id": new_id, "key": entry["key"], "name": name, "category": category,
                      "coverPath": str(root / entry["cover"]) if entry.get("cover") else None, "fit": fit},
            "usage": {"change": {"action": "add_library", "kind": "props", "libraryId": new_id}},
            "warnings": warnings}


def library_list(*, category: str | None) -> dict[str, Any]:
    root = library_root()
    entries = load_assets(root, "library")
    counts = Counter(entry["category"] for entry in entries if entry.get("category"))
    wanted = category.strip().casefold() if category else None
    models = [public_asset_entry(entry) for entry in entries
              if wanted is None or str(entry.get("category") or "").casefold() == wanted]
    return {"ok": True, "folder": str(root), "models": models, "categories": dict(sorted(counts.items())),
            "suggested": list(SUGGESTED)}


def _find(root: Path, asset_id: str) -> dict[str, Any]:
    for entry in load_assets(root, "library"):
        if entry["id"] == asset_id:
            return entry
    raise LocalProjectError("LIBRARY_MODEL_NOT_FOUND", f"no library model {asset_id!r}", details={"id": asset_id})


def _project_roots() -> list[Path]:
    """Registered projects, every project in the projects folder and ``TOPVIEW3D_PROJECTS`` (D-07, D-12)."""
    roots: list[Path] = []
    registry = project_registry_path()
    if registry.is_file():
        roots += [Path(line.strip()) for line in registry.read_text(encoding="utf-8").splitlines() if line.strip()]
    projects, _ = folder("projects")
    if projects is not None and projects.is_dir():
        roots += sorted(child for child in projects.iterdir() if (child / STATE_DIR_NAME / "document.json").is_file())
    roots += [Path(item) for item in os.environ.get("TOPVIEW3D_PROJECTS", "").split(os.pathsep) if item.strip()]
    unique: dict[str, Path] = {}
    for root in roots:
        unique.setdefault(studio_project_id(root), root)
    return list(unique.values())


def library_users(key: str) -> tuple[list[dict[str, Any]], list[str]]:
    """Projects whose committed document places a prop with ``key`` (read-only; drafts and templates not scanned)."""
    users, warnings = [], []
    for root in _project_roots():
        document = root / STATE_DIR_NAME / "document.json"
        if not document.is_file():
            continue
        try:
            nodes = json.loads(document.read_text(encoding="utf-8"))["content"]["nodes"]
            used = [node["id"] for node in nodes if node.get("type") == "prop"
                    and asset_key((node.get("metadata") or {}).get("modelUrl")) == key]
        except (OSError, UnicodeDecodeError, ValueError, KeyError, TypeError) as exc:
            warnings.append(f"LIBRARY_SCAN_SKIPPED:{root} ({exc.__class__.__name__})")
            continue
        if used:
            users.append({"projectId": studio_project_id(root), "root": str(root), "name": root.name, "nodes": used})
    return users, warnings


def library_show(asset_id: str) -> dict[str, Any]:
    entry = _find(library_root(), asset_id)
    users, warnings = library_users(entry["key"])
    return {"ok": True, "model": public_asset_entry(entry), "path": entry["path"], "users": users,
            "warnings": warnings}


def library_update(asset_id: str, *, name: str | None, category: str | None) -> dict[str, Any]:
    """Rename or re-categorise; the id, key and file never change (D-07)."""
    if name is None and category is None:
        raise LocalProjectError("USAGE_INVALID", "library update needs --name or --category")
    fields = {"name": _text(name, "name") if name is not None else None,
              "category": _text(category, "category") if category is not None else None}
    root = library_root()
    with project_lock(root, create=True):
        _find(root, asset_id)
        manifest = read_manifest(root)
        entry = next(item for item in manifest["assets"] if item.get("id") == asset_id)
        entry.update({field: value for field, value in fields.items() if value is not None})
        write_manifest(root, manifest)
    return {"ok": True, "model": public_asset_entry(_find(root, asset_id))}


def _backup_dir(root: Path, asset_id: str) -> Path:
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target, number = root / BACKUP_DIR / f"{asset_id}-{stamp}", 2
    while target.exists():
        target, number = root / BACKUP_DIR / f"{asset_id}-{stamp}-{number}", number + 1
    return target


def library_delete(asset_id: str, *, dry_run: bool) -> dict[str, Any]:
    """Refused while a project uses the model; otherwise copy to ``.backup``, rewrite the manifest, remove files."""
    root = library_root()
    with project_lock(root, create=True):
        entry = _find(root, asset_id)
        users, warnings = library_users(entry["key"])
        files = sorted([*(root / "props").glob(f"{asset_id}.*"), *(root / "covers").glob(f"{asset_id}.*")])
        if dry_run:
            return {"ok": True, "dryRun": True, "id": asset_id, "files": [str(file) for file in files],
                    "users": users, "warnings": warnings}
        if users:
            raise LocalProjectError("LIBRARY_MODEL_IN_USE", f"{asset_id} is placed in "
                                    + ", ".join(user["name"] for user in users), details={"projects": users})
        backup = _backup_dir(root, asset_id)
        backup.mkdir(parents=True)
        manifest = read_manifest(root)
        raw = next(item for item in manifest["assets"] if item.get("id") == asset_id)
        for file in files:
            shutil.copy2(file, backup / file.name)
        (backup / "entry.json").write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        manifest["assets"] = [item for item in manifest["assets"] if item.get("id") != asset_id]
        write_manifest(root, manifest)
        for file in files:
            file.unlink()
    return {"ok": True, "deleted": asset_id, "backup": str(backup), "warnings": warnings}


# --- command line ---------------------------------------------------------------------------------


def register_library(group: Any) -> None:
    """Add the ``library`` subcommands to ``group`` (the subparsers of ``topview-3d-cli library``)."""
    listing = group.add_parser("list", help="the models in the library folder, with their categories")
    listing.add_argument("--category", help="only models of this category")
    group.add_parser("show", help="one library model").add_argument("id")
    importing = group.add_parser("import", help="fit a GLB/GLTF (longest side 1 m, bottom centre on the origin) and "
                                                "add it to the library")
    importing.add_argument("file")
    importing.add_argument("--name", required=True)
    importing.add_argument("--category")
    importing.add_argument("--size", type=float, metavar="M", help="longest side in metres instead of 1.0")
    importing.add_argument("--cover", metavar="FILE", help="PNG/JPEG/WebP cover image")
    importing.add_argument("--id", help="model id (lib_ is added if missing); default from the name")
    importing.add_argument("--project", metavar="DIR", help="import into this project's assets instead")
    update = group.add_parser("update", help="rename or re-categorise a model (the id never changes)")
    update.add_argument("id")
    update.add_argument("--name")
    update.add_argument("--category")
    delete = group.add_parser("delete", help="move a model to <library>/.backup (refused while a project uses it)")
    delete.add_argument("id")
    delete.add_argument("--dry-run", action="store_true", help="report the files and the projects without moving")


def library_dispatch(args: Any) -> dict[str, Any]:
    command = args.library_command
    if command == "list":
        return library_list(category=args.category)
    if command == "import":
        return library_import(args.file, name=args.name, category=args.category, size=args.size, cover=args.cover,
                              asset_id=args.id, project=args.project)
    if command == "update":
        return library_update(args.id, name=args.name, category=args.category)
    if command == "delete":
        return library_delete(args.id, dry_run=args.dry_run)
    return library_show(args.id)
