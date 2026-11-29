"""Scene templates: save a project's set and reuse it (contract: docs/topview-3d-cli.md).

A template is ``<templates>/<name>/`` holding ``template.json`` (the set: props, primitives, groups, environment,
setting text and reference bindings), ``assets/`` (a ``scene3d-asset-manifest`` root with the project-imported
and library models the set uses), ``references/`` (the bound reference images) and an optional ``thumb.<ext>``. It
never holds cameras, characters, paths, clips, keyframes or script, and it stays usable after the source project is
deleted.
"""
from __future__ import annotations

import copy
import json
import math
import os
import re
import shutil
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from topview_3d_cli.chunked_apply import apply_operations_chunked
from topview_3d_cli.director_document import new_scene_operation_id, normalize_transform
from topview_3d_cli.director_operations import MAX_BATCH_OPERATIONS, diff_operations
from topview_3d_cli.local_assets import asset_catalog, asset_key, import_asset, load_assets
from topview_3d_cli.local_director_refs import check_image, references_dir, store_image
from topview_3d_cli.local_edit import check_scene_sequence
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_library import library_root_or_none
from topview_3d_cli.local_project import (CLI_VERSION, STATE_DIR_NAME, Project, apply_operations, atomic_write_json,
                                          open_project, utc_timestamp)
from topview_3d_cli.local_render import render_snapshot, require_camera
from topview_3d_cli.local_settings import check_project_name, folder
from topview_3d_cli.local_studio import project_registry_path, studio_project_id

TEMPLATE_FORMAT = "topview-scene-template"
TEMPLATE_VERSION = 1
TEMPLATE_FILE = "template.json"
BACKUP_DIR = ".backup"
SET_TYPES = ("prop", "primitive", "group")
REF_FILE = re.compile(r"^ref_[0-9a-f]{12}\.(png|jpg|webp)$")
THUMB_FILE = re.compile(r"^thumb\.(png|jpg|webp)$")
REMOTE = re.compile(r"^https?://", re.I)
THUMB_SIZE = {"width": 384, "height": 216}


def templates_folder() -> Path:
    path, _ = folder("templates")
    if path is None:
        raise LocalProjectError("TEMPLATES_FOLDER_UNSET",
                                "no templates folder: set TOPVIEW3D_HOME (settings.json) or TOPVIEW3D_TEMPLATES_DIR")
    return path


def check_template_name(name: str) -> str:
    try:
        return check_project_name(name)
    except LocalProjectError as error:
        raise LocalProjectError("TEMPLATE_NAME_INVALID", f"{name!r} is not a usable template name",
                                details={"name": name}) from error


def _invalid(name: str, reason: str) -> LocalProjectError:
    return LocalProjectError("TEMPLATE_INVALID", f"template {name!r}: {reason}",
                             details={"name": name, "reason": reason})


# --- the set rule ---------------------------------------------------------------------------------


def _members(group_id: str, group: dict[str, Any], nodes: dict[str, dict[str, Any]]) -> set[str]:
    listed = {child for child in group.get("children") or [] if child in nodes}
    return listed | {node_id for node_id, node in nodes.items() if node.get("parentId") == group_id}


def extract_set(snapshot: dict[str, Any]) -> tuple[Any, Any, list[dict[str, Any]], list[dict[str, Any]], list[str]]:
    """``(environment, setting, references, nodes, warnings)`` of the set in an assembled snapshot."""
    content = snapshot["document"].get("content") or {}
    kept = {node["id"]: copy.deepcopy(node) for node in content.get("nodes") or [] if node.get("type") in SET_TYPES}
    while True:  # a group with nothing kept under it goes; that can empty its own parent group
        empty = [node_id for node_id, node in kept.items()
                 if node["type"] == "group" and not _members(node_id, node, kept) - {node_id}]
        if not empty:
            break
        for node_id in empty:
            kept.pop(node_id)
    for node in kept.values():
        if node.get("parentId") is not None and node["parentId"] not in kept:
            node.pop("parentId")
        if node["type"] == "group":
            node["children"] = [child for child in node.get("children") or [] if child in kept]
        if "director" in node:
            reference = (node.get("director") or {}).get("reference")
            if reference:
                node["director"] = {"reference": reference}
            else:
                node.pop("director")
    keyed = {entity.removeprefix("fcurves__") for entity in snapshot.get("entityVersions") or {}
             if entity.startswith("fcurves__")}
    warnings = [f"TEMPLATE_KEYFRAMES_DROPPED:{node_id}" for node_id in kept if node_id in keyed]
    director = content.get("director") if isinstance(content.get("director"), dict) else {}
    references = [copy.deepcopy(item) for item in director.get("references") or [] if isinstance(item, dict)]
    return (copy.deepcopy(content.get("environment")), copy.deepcopy(director.get("setting")), references,
            list(kept.values()), warnings)


def _set_assets(project: Project, nodes: list[dict[str, Any]], warnings: list[str]) -> list[dict[str, Any]]:
    """Project and library entries the set's props use (copied, D-02); built-in models are referenced, remote ones
    kept."""
    catalog = asset_catalog(project.paths)
    by_key = {(entry["origin"], asset_key(entry["key"])): entry for entry in catalog if entry.get("key")}
    needed: dict[str, dict[str, Any]] = {}
    missing_nodes, missing_keys = [], []
    for node in nodes:
        if node["type"] != "prop":
            continue
        raw = str((node.get("metadata") or {}).get("modelUrl") or "")
        if REMOTE.match(raw):
            warnings.append(f"TEMPLATE_REMOTE_ASSET:{node['id']}")
            continue
        key = asset_key(raw)
        entry = by_key.get(("project", key)) or by_key.get(("library", key))
        if entry is not None:
            needed[entry["id"]] = entry
        elif not key or ("builtin", key) not in by_key:
            missing_nodes.append(node["id"])
            missing_keys.append(key)
    if missing_nodes:
        raise LocalProjectError("ASSET_NOT_AVAILABLE", f"props without a local model: {missing_nodes}",
                                details={"nodes": missing_nodes, "keys": missing_keys})
    return list(needed.values())


def _bound_files(project: Project, references: list[dict[str, Any]], nodes: list[dict[str, Any]],
                 warnings: list[str]) -> tuple[list[dict[str, Any]], set[str]]:
    """Drop scene references and prop bindings whose file is gone (with a warning); the files to copy."""
    stored = references_dir(project)

    def present(reference: dict[str, Any]) -> bool:
        file = reference.get("file")
        return isinstance(file, str) and bool(REF_FILE.match(file)) and (stored / file).is_file()

    kept = []
    for reference in references:
        if present(reference):
            kept.append(reference)
        else:
            warnings.append(f"TEMPLATE_REFERENCE_DROPPED:{reference.get('id')}")
    for node in nodes:
        reference = (node.get("director") or {}).get("reference")
        if reference is not None and not present(reference):
            warnings.append(f"TEMPLATE_REFERENCE_DROPPED:{node['id']}")
            node.pop("director")
    files = {item["file"] for item in kept}
    files |= {node["director"]["reference"]["file"] for node in nodes if node.get("director")}
    return kept, files


# --- loading --------------------------------------------------------------------------------------


def _confined(base: Path, value: Any, pattern: re.Pattern[str], name: str, what: str) -> Path:
    if not isinstance(value, str) or not pattern.match(value):
        raise _invalid(name, f"{what} {value!r} is not a plain {pattern.pattern} file name")
    path = (base / value).resolve()
    if not path.is_relative_to(base.resolve()) or not path.is_file():
        raise _invalid(name, f"{what} {value} is missing")
    return path


def load_template(name: str) -> dict[str, Any]:
    """``{name, path, template, assets}`` of a checked template; any problem is ``TEMPLATE_INVALID``."""
    check_template_name(name)
    path = templates_folder() / name
    if not path.is_dir():
        raise LocalProjectError("TEMPLATE_NOT_FOUND", f"no template {name!r} in {path.parent}", details={"name": name})
    try:
        data = json.loads((path / TEMPLATE_FILE).read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise _invalid(name, f"{TEMPLATE_FILE} cannot be read ({error})") from error
    if not isinstance(data, dict) or data.get("format") != TEMPLATE_FORMAT:
        raise _invalid(name, f"format must be {TEMPLATE_FORMAT!r}")
    version = data.get("version")
    if not isinstance(version, int) or isinstance(version, bool):
        raise _invalid(name, "has no integer version")
    if version > TEMPLATE_VERSION:
        raise _invalid(name, f"version {version} was written by a newer topview-3d-cli")
    if version != TEMPLATE_VERSION:
        raise _invalid(name, f"version {version} is not supported")
    nodes = data.get("nodes")
    if not isinstance(nodes, list) or not all(isinstance(node, dict) and node.get("type") in SET_TYPES
                                              and isinstance(node.get("id"), str) for node in nodes):
        raise _invalid(name, "nodes must be a list of prop, primitive and group nodes")
    references = data.get("references")
    if not isinstance(references, list) or not all(isinstance(item, dict) for item in references):
        raise _invalid(name, "references must be a list of objects")
    folder_refs = path / "references"
    for reference in references:
        _confined(folder_refs, reference.get("file"), REF_FILE, name, "reference")
    for node in nodes:
        reference = (node.get("director") or {}).get("reference") if isinstance(node.get("director"), dict) else None
        if reference is not None:
            _confined(folder_refs, reference.get("file") if isinstance(reference, dict) else None, REF_FILE, name,
                      f"reference of {node['id']}")
    if data.get("thumb") is not None:
        _confined(path, data["thumb"], THUMB_FILE, name, "thumb")
    assets: list[dict[str, Any]] = []
    if (path / "assets").exists():
        try:
            assets = load_assets(path / "assets", "template")
        except LocalProjectError as error:
            raise _invalid(name, f"asset manifest: {error}") from error
    return {"name": name, "path": path, "template": data, "assets": assets}


# --- saving ---------------------------------------------------------------------------------------


def _backup(root: Path, name: str) -> Path:
    """Move ``<root>/<name>`` to ``<root>/.backup/<name>-<stamp>[-n]/`` (never deleted)."""
    backups = root / BACKUP_DIR
    backups.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    target, number = backups / f"{name}-{stamp}", 2
    while target.exists():
        target, number = backups / f"{name}-{stamp}-{number}", number + 1
    os.rename(root / name, target)
    return target


def _counts(nodes: list[dict[str, Any]], assets: int, references: int) -> dict[str, int]:
    return {"props": sum(node["type"] == "prop" for node in nodes),
            "primitives": sum(node["type"] == "primitive" for node in nodes),
            "groups": sum(node["type"] == "group" for node in nodes), "assets": assets, "references": references}


def _source_url(entry: dict[str, Any]) -> str | None:
    return entry["source"] if isinstance(entry.get("source"), str) else None


def _copy_assets(entries: list[dict[str, Any]], target: Path) -> None:
    for entry in entries:
        root = Path(entry["path"]).parents[1]  # the entry's own root: project assets or the library
        import_asset(target, entry["path"], kind=entry["kind"], asset_id=entry["id"], key=entry["key"],
                     cover=root / entry["cover"] if entry.get("cover") else None,
                     name=entry.get("name"), category=entry.get("category"), tags=entry.get("tags"),
                     rig=entry.get("rig"), license_name=entry.get("license"), source_url=_source_url(entry))


def _write_thumb(project: Project, snapshot: dict[str, Any], build: Path, thumb: str | None, no_thumb: bool,
                 warnings: list[str]) -> str | None:
    if no_thumb:
        return None
    if thumb is not None:
        data, ext = check_image(thumb)
        (build / f"thumb.{ext}").write_bytes(data)
        return f"thumb.{ext}"
    try:  # D-05 / D-13: the current camera view, characters included
        options = {"cameraNodeId": require_camera(snapshot["document"], None), **THUMB_SIZE}
        run = render_snapshot(project, snapshot, options)
    except LocalProjectError as error:  # CAMERA_REQUIRED, BROWSER_NOT_INSTALLED, RENDER_FAILED, ...
        warnings.append(f"TEMPLATE_THUMB_SKIPPED:{error.code}")
        return None
    run_dir = project.paths.renders / run["runId"]
    try:
        shutil.copyfile(run_dir / "frame-0.png", build / "thumb.png")
    except OSError:
        warnings.append("TEMPLATE_THUMB_SKIPPED:RENDER_FAILED")
        return None
    finally:
        shutil.rmtree(run_dir, ignore_errors=True)
    return "thumb.png"


def template_save(directory: str, name: str, *, overwrite: bool, thumb: str | None, no_thumb: bool,
                  dry_run: bool) -> dict[str, Any]:
    check_template_name(name)
    root = templates_folder()
    project = open_project(directory)
    snapshot = project.store.assemble()
    environment, setting, references, nodes, warnings = extract_set(snapshot)
    if not nodes:
        raise LocalProjectError("TEMPLATE_EMPTY", "the project has no props, primitives or groups to save")
    assets = _set_assets(project, nodes, warnings)
    references, files = _bound_files(project, references, nodes, warnings)
    if thumb is not None:
        check_image(thumb)
    final = root / name
    if final.exists() and not overwrite:
        raise LocalProjectError("TEMPLATE_EXISTS", f"template {name!r} exists; pass --overwrite (the old one goes to "
                                f"{BACKUP_DIR})", details={"name": name, "path": str(final)})
    counts = _counts(nodes, len(assets), len(files))
    summary: dict[str, Any] = {"name": name, "path": str(final), "counts": counts, "thumb": None, "backup": None}
    if dry_run:
        return {"ok": True, "dryRun": True, "template": summary, "warnings": warnings}
    root.mkdir(parents=True, exist_ok=True)
    build = root / f".tmp-{uuid.uuid4().hex}"
    try:
        build.mkdir()
        if assets:
            _copy_assets(assets, build / "assets")
        if files:
            (build / "references").mkdir()
            for file in sorted(files):
                shutil.copyfile(references_dir(project) / file, build / "references" / file)
        summary["thumb"] = _write_thumb(project, snapshot, build, thumb, no_thumb, warnings)
        atomic_write_json(build / TEMPLATE_FILE, {
            "format": TEMPLATE_FORMAT, "version": TEMPLATE_VERSION, "name": name, "createdAt": utc_timestamp(),
            "cliVersion": CLI_VERSION,
            "source": {"projectFolder": project.paths.root.name, "projectId": studio_project_id(project.paths.root)},
            "environment": environment, "setting": setting, "references": references, "nodes": nodes,
            "counts": counts, "thumb": summary["thumb"], "warnings": warnings,
        })
        backup = _backup(root, name) if final.exists() else None
        try:
            os.replace(build, final)
        except OSError:
            if backup is not None:
                os.rename(backup, final)  # the old template is never lost
            raise
        summary["backup"] = str(backup) if backup else None
    finally:
        shutil.rmtree(build, ignore_errors=True)
    return {"ok": True, "template": summary, "warnings": warnings}


# --- managing -------------------------------------------------------------------------------------


def _existing(name: str) -> Path:
    check_template_name(name)
    path = templates_folder() / name
    if not path.is_dir():
        raise LocalProjectError("TEMPLATE_NOT_FOUND", f"no template {name!r} in {path.parent}", details={"name": name})
    return path


def template_list() -> dict[str, Any]:
    """Every template folder by name (dot folders such as ``.backup`` skipped); broken ones carry ``invalid``."""
    root = templates_folder()
    items = []
    for entry in sorted(root.iterdir() if root.is_dir() else [], key=lambda path: path.name):
        if entry.name.startswith(".") or not entry.is_dir():
            continue
        try:
            data = load_template(entry.name)["template"]
        except LocalProjectError as error:
            items.append({"name": entry.name, "invalid": str(error)})
            continue
        items.append({"name": entry.name, "createdAt": data.get("createdAt"), "counts": data.get("counts"),
                      "thumb": data.get("thumb")})
    return {"ok": True, "folder": str(root), "templates": items}


def template_show(name: str) -> dict[str, Any]:
    loaded = load_template(name)
    path = loaded["path"]
    files = sorted(file.relative_to(path).as_posix() for file in path.rglob("*") if file.is_file())
    return {"ok": True, "name": name, "path": str(path), "template": loaded["template"], "files": files}


def template_rename(name: str, new_name: str) -> dict[str, Any]:
    path = _existing(name)
    check_template_name(new_name)
    target = path.parent / new_name
    if target.exists():
        raise LocalProjectError("TEMPLATE_EXISTS", f"template {new_name!r} exists",
                                details={"name": new_name, "path": str(target)})
    data = load_template(name)["template"]
    os.rename(path, target)
    atomic_write_json(target / TEMPLATE_FILE, {**data, "name": new_name})
    return {"ok": True, "renamed": {"from": name, "to": new_name}, "path": str(target)}


def template_delete(name: str) -> dict[str, Any]:
    """D-16: the folder moves to ``<templates>/.backup/``; nothing is removed."""
    path = _existing(name)
    return {"ok": True, "deleted": name, "backup": str(_backup(path.parent, name))}


# --- using a template (TPL-02) --------------------------------------------------------------------


def _free_id(wanted: str, taken: set[str]) -> str:
    """``wanted`` when free, else ``<wanted>_2``, ``_3``, ..."""
    candidate, number = wanted, 2
    while candidate in taken:
        candidate, number = f"{wanted}_{number}", number + 1
    return candidate


def remap_ids(nodes: list[dict[str, Any]], taken: set[str]) -> dict[str, str]:
    """Rewrite ``id``, ``parentId`` and ``children`` in place so no id is in ``taken`` (live or tombstoned ids);
    returns old id -> new id for every node."""
    id_map: dict[str, str] = {}
    for node in nodes:
        id_map[node["id"]] = _free_id(node["id"], taken | set(id_map.values()))
    for node in nodes:
        node["id"] = id_map[node["id"]]
        if node.get("parentId") is not None:
            node["parentId"] = id_map.get(node["parentId"], node["parentId"])
        if "children" in node:
            node["children"] = [id_map.get(child, child) for child in node.get("children") or []]
    return id_map


def _matrix(transform: dict[str, Any]) -> list[list[float]]:
    """3x4 affine T * R * S of a stored transform; rotation in degrees, three.js default Euler order 'XYZ'."""
    t = normalize_transform(transform)
    a, b = math.cos(math.radians(t["rotation"]["x"])), math.sin(math.radians(t["rotation"]["x"]))
    c, d = math.cos(math.radians(t["rotation"]["y"])), math.sin(math.radians(t["rotation"]["y"]))
    e, f = math.cos(math.radians(t["rotation"]["z"])), math.sin(math.radians(t["rotation"]["z"]))
    rotation = [[c * e, -c * f, d], [a * f + b * e * d, a * e - b * f * d, -b * c],
                [b * f - a * e * d, b * e + a * f * d, a * c]]
    scale = [t["scale"][axis] for axis in "xyz"]
    return [[rotation[i][0] * scale[0], rotation[i][1] * scale[1], rotation[i][2] * scale[2],
             t["position"]["xyz"[i]]] for i in range(3)]


def _multiply(left: list[list[float]], right: list[list[float]]) -> list[list[float]]:
    return [[sum(left[i][k] * right[k][j] for k in range(3)) + (left[i][3] if j == 3 else 0.0) for j in range(4)]
            for i in range(3)]


def _decompose(m: list[list[float]]) -> dict[str, dict[str, float]]:
    """Inverse of ``_matrix`` the way three.js ``Matrix4.decompose`` + ``Euler.setFromRotationMatrix('XYZ')`` do."""
    scale = [math.sqrt(sum(m[i][j] ** 2 for i in range(3))) for j in range(3)]
    det = (m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
           + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]))
    if det < 0:
        scale[0] = -scale[0]
    r = [[m[i][j] / scale[j] if scale[j] else 0.0 for j in range(3)] for i in range(3)]
    y = math.asin(max(-1.0, min(1.0, r[0][2])))
    if abs(r[0][2]) < 0.9999999:
        x, z = math.atan2(-r[1][2], r[2][2]), math.atan2(-r[0][1], r[0][0])
    else:
        x, z = math.atan2(r[2][1], r[1][1]), 0.0

    def xyz(values: list[float]) -> dict[str, float]:
        return {axis: round(value, 9) + 0.0 for axis, value in zip("xyz", values)}

    return {"position": xyz([m[i][3] for i in range(3)]), "rotation": xyz([math.degrees(v) for v in (x, y, z)]),
            "scale": xyz(scale)}


def flatten_groups(nodes: list[dict[str, Any]], wrapper_id: str, warnings: list[str]) -> list[str]:
    """D-11: every group ends directly under ``wrapper_id`` with its composed (world) transform and the lock and
    visibility of its former ancestor groups; props and primitives keep their parent. Returns the wrapper's
    children. A world transform that Euler + scale cannot hold (non-uniform scale under rotation) is decomposed
    anyway and warned as ``TEMPLATE_GROUP_SCALE_APPROXIMATED:<id>``."""
    by_id = {node["id"]: node for node in nodes}
    groups = {node_id for node_id, node in by_id.items() if node["type"] == "group"}

    def ancestors(node: dict[str, Any]) -> list[dict[str, Any]]:
        chain, seen = [], {node["id"]}
        parent = node.get("parentId")
        while parent in groups and parent not in seen:
            seen.add(parent)
            chain.append(by_id[parent])
            parent = by_id[parent].get("parentId")
        return chain

    updates = {}
    for node_id in groups:
        node = by_id[node_id]
        chain = ancestors(node)
        if not chain:
            continue
        world = _matrix(node.get("transform"))
        for ancestor in chain:
            world = _multiply(_matrix(ancestor.get("transform")), world)
        transform = _decompose(world)
        error = max(abs(u - v) for row_a, row_b in zip(_matrix(transform), world) for u, v in zip(row_a, row_b))
        if error > 1e-6:
            warnings.append(f"TEMPLATE_GROUP_SCALE_APPROXIMATED:{node_id}")
        updates[node_id] = {"transform": transform,
                            "locked": bool(node.get("locked")) or any(bool(a.get("locked")) for a in chain),
                            "visible": node.get("visible", True) is not False
                            and all(a.get("visible", True) is not False for a in chain),
                            "former": node["parentId"]}
    for node_id, update in updates.items():  # after the loop, so every chain was read before it changed
        node = by_id[node_id]
        former = by_id[update.pop("former")]
        former["children"] = [child for child in former.get("children") or [] if child != node_id]
        node.update(update)
        node["parentId"] = wrapper_id
    for node in nodes:
        if node.get("parentId") is None or node["parentId"] not in by_id:
            node["parentId"] = wrapper_id
    return [node["id"] for node in nodes if node["parentId"] == wrapper_id]


def copy_template_assets(project: Project, loaded: dict[str, Any], *, dry_run: bool
                         ) -> tuple[dict[str, tuple[str, str, str]], list[str]]:
    """Bring the template's models into the project manifest. Same id + sha256 = reuse; same id with other bytes,
    or the key used by another id = ``<id>_2`` with key ``local/props/<id>_2<ext>``. Returns
    ``(old key -> (old id, new id, new key) for renamed assets, ids copied)``. A ``library:`` model reconnects when
    the library still holds the same id + sha256 (nothing copied); otherwise it is localised as the id without
    ``lib_`` with key ``local/props/<id><ext>`` (D-02): a project never gets a ``library:`` key or a ``lib_`` id."""
    manifest = {entry["id"]: entry for entry in load_assets(project.paths.assets, "project")}
    library = _library_assets()
    renamed: dict[str, tuple[str, str, str]] = {}
    copied: list[str] = []
    for entry in loaded["assets"]:
        key = asset_key(entry.get("key"))
        keys = {asset_key(item.get("key")) for item in manifest.values()}
        suffix = Path(entry["path"]).suffix.lower()
        if key.startswith("library:"):
            held = library.get(entry["id"])
            if held is not None and held.get("sha256") == entry.get("sha256"):
                continue  # reconnect: the nodes keep library:<id>
            base = re.sub(r"^(lib_)+", "", entry["id"]) or "model"
            same = manifest.get(base)
            if same is not None and same.get("sha256") == entry.get("sha256"):
                renamed[key] = (entry["id"], base, asset_key(same.get("key")))  # localised by an earlier insert
                continue
            new_id, number = base, 2
            while new_id in manifest or f"local/{entry['kind']}s/{new_id}{suffix}" in keys:
                new_id, number = f"{base}_{number}", number + 1
            new_key = f"local/{entry['kind']}s/{new_id}{suffix}"
            renamed[key] = (entry["id"], new_id, new_key)
            clash = False
        else:
            same = manifest.get(entry["id"])
            if same is not None and same.get("sha256") == entry.get("sha256"):
                continue
            clash = same is not None or any(asset_key(item.get("key")) == key and item_id != entry["id"]
                                            for item_id, item in manifest.items())
            new_id, new_key = entry["id"], entry.get("key")
        if clash:
            new_id, number = f"{entry['id']}_2", 3
            while new_id in manifest or f"local/{entry['kind']}s/{new_id}{suffix}" in keys:
                new_id, number = f"{entry['id']}_{number}", number + 1
            new_key = f"local/{entry['kind']}s/{new_id}{suffix}"
            renamed[key] = (entry["id"], new_id, new_key)
        cover = loaded["path"] / "assets" / entry["cover"] if entry.get("cover") else None
        if not dry_run:
            manifest[new_id] = import_asset(
                project.paths.assets, entry["path"], kind=entry["kind"], asset_id=new_id, key=new_key, cover=cover,
                name=entry.get("name"), category=entry.get("category"), tags=entry.get("tags"), rig=entry.get("rig"),
                license_name=entry.get("license"), source_url=_source_url(entry))
        else:
            manifest[new_id] = {**entry, "id": new_id, "key": new_key}
        copied.append(new_id)
    return renamed, copied


def _library_assets() -> dict[str, dict[str, Any]]:
    """The library's entries by id; an unset, missing or broken library holds nothing."""
    root = library_root_or_none()
    if root is None:
        return {}
    try:
        return {entry["id"]: entry for entry in load_assets(root, "library")}
    except LocalProjectError:
        return {}


def is_director_document(content: dict[str, Any]) -> bool:
    """Mirror of ``isDirectorDocument`` (sync/directorWorkspace.ts)."""
    return isinstance(content.get("director"), dict) or any(
        isinstance(node, dict) and node.get("director") for node in content.get("nodes") or [])


def merge_references(project: Project, loaded: dict[str, Any], content: dict[str, Any], *, dry_run: bool
                     ) -> list[str]:
    """Copy every reference file of the template in (idempotent, content-hash names) and append the scene
    references to ``content.director.references`` deduplicated by id. Returns the ids whose file was new."""
    template = loaded["template"]
    files = {item["file"] for item in template.get("references") or []}
    files |= {node["director"]["reference"]["file"] for node in template["nodes"]
              if isinstance(node.get("director"), dict) and isinstance(node["director"].get("reference"), dict)}
    copied = []
    for file in sorted(files):
        stored = store_image(project, loaded["path"] / "references" / file, write=not dry_run)
        if not dry_run and stored["copied"]:
            copied.append(stored["id"])
        elif dry_run and not (references_dir(project) / file).is_file():
            copied.append(stored["id"])
    if template.get("references"):
        director = content.setdefault("director", {})
        existing = list(director.get("references") or [])
        known = {item.get("id") for item in existing if isinstance(item, dict)}
        director["references"] = existing + [copy.deepcopy(item) for item in template["references"]
                                             if item.get("id") not in known]
    return copied


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")[:96]


def _stage_template(project: Project, loaded: dict[str, Any], *, wrap: bool, init: bool, dry_run: bool,
                    expected_sequence: int | None) -> dict[str, Any]:
    """Add the template's set to the stored scene and commit it as one batch (RESEARCH §3). ``wrap`` = insert (one
    wrapper group, D-03/D-11); ``init`` = new project (environment and setting replaced)."""
    template = loaded["template"]
    snapshot = project.store.assemble()
    check_scene_sequence({"expectedSceneSequence": expected_sequence}, snapshot["sceneSequence"])
    document = copy.deepcopy(snapshot["document"])
    content = document.setdefault("content", {})
    warnings: list[str] = []
    carries = bool(template.get("references")) or any(node.get("director") for node in template["nodes"])
    if not init and carries and not is_director_document(content):
        warnings.append("TEMPLATE_MAKES_DIRECTOR_PROJECT")  # D-12
    nodes = copy.deepcopy(template["nodes"])
    taken = set(project.store.entities)  # live and tombstoned: a tombstone is never recreated
    id_map = remap_ids(nodes, taken)
    renamed, assets_copied = copy_template_assets(project, loaded, dry_run=dry_run)
    for node in nodes:
        metadata = node.get("metadata") if isinstance(node.get("metadata"), dict) else {}
        hit = renamed.get(asset_key(metadata.get("modelUrl")))
        if node["type"] == "prop" and hit:
            old_id, new_id, new_key = hit
            old_key = asset_key(metadata.get("modelUrl"))
            metadata["modelUrl"] = new_key
            if metadata.get("assetId") in (old_id, old_key):
                metadata["assetId"] = new_id if metadata["assetId"] == old_id else new_key
    group_id = None
    if wrap:
        group_id = _free_id(f"tpl_{_slug(template.get('name') or loaded['name']) or 'set'}",
                            taken | set(id_map.values()))
        children = flatten_groups(nodes, group_id, warnings)
        nodes.insert(0, {"id": group_id, "type": "group", "name": loaded["name"], "visible": True, "locked": False,
                         "transform": normalize_transform(None), "children": children,
                         "group": {"appearance": {"color": "#cccccc"}, "kind": "template"}})
    content["nodes"] = list(content.get("nodes") or []) + nodes
    references_copied = merge_references(project, loaded, content, dry_run=dry_run)
    if init:
        if template.get("environment") is not None:
            content["environment"] = copy.deepcopy(template["environment"])
        if template.get("setting") is not None:
            content.setdefault("director", {})["setting"] = copy.deepcopy(template["setting"])
    operations = diff_operations(snapshot, document, snapshot["fcurves"], snapshot["entityVersions"], stem="template")
    batch = new_scene_operation_id("template")
    if len(operations) <= MAX_BATCH_OPERATIONS:
        result = apply_operations(project.paths.root, operations, strict=True, batch_id=batch, dry_run=dry_run,
                                  expected_sequence=expected_sequence)
    else:
        result = apply_operations_chunked(project.paths.root, operations, batch_id=batch, dry_run=dry_run,
                                          strict=True)
    # The wrapper and its children name each other, so whichever upsert runs first warns about the other one;
    # dangling references left at the end are refused by apply_operations, so only those that resolved are dropped.
    added = {node["id"] for node in nodes}
    store_warnings = [item for item in result["warnings"]
                      if not (isinstance(item, dict) and item.get("code") == "DIRECTOR_REFERENCE_MISSING"
                              and item.get("ref") in added)]
    return {**result, "template": loaded["name"], "groupId": group_id, "idMap": id_map,
            "assetsCopied": assets_copied, "referencesCopied": references_copied, "warnings": store_warnings + warnings}


def template_insert(directory: str, name: str, *, expected_sequence: int | None, dry_run: bool) -> dict[str, Any]:
    """TPL-02 insert: the set as one wrapper group named after the template, one commit; environment and setting
    of the project stay as they are."""
    loaded = load_template(name)
    return _stage_template(open_project(directory), loaded, wrap=True, init=False, dry_run=dry_run,
                           expected_sequence=expected_sequence)


def _unregister(root: Path) -> None:
    registry = project_registry_path()
    if registry.is_file():
        lines = [line for line in registry.read_text(encoding="utf-8").splitlines() if line.strip() != str(root)]
        registry.write_text("".join(f"{line}\n" for line in lines), encoding="utf-8")


def init_from_template(directory: str, name: str, *, init: Callable[[], dict[str, Any]]) -> dict[str, Any]:
    """``project init <dir> --template <name>``: check the template, run ``init`` (the normal init, genesis with
    ``cam-main``), then stage the set with original ids, the environment, setting and references. A failure after
    the init removes the folder it created (never one that existed) and unregisters it."""
    loaded = load_template(name)  # a bad template creates no folder
    legacy = Path(directory).expanduser().resolve()
    existed, state_existed = legacy.exists(), (legacy / STATE_DIR_NAME).exists()
    created = init()
    root = Path(created["project"])
    if root != legacy:  # bare name in the projects folder: resolve_new_project refused an existing one
        existed = state_existed = False
    try:
        staged = _stage_template(open_project(root), loaded, wrap=False, init=True, dry_run=False,
                                 expected_sequence=None)
    except BaseException:
        if not existed:
            shutil.rmtree(root, ignore_errors=True)
            _unregister(root)
        elif not state_existed:
            shutil.rmtree(root / STATE_DIR_NAME, ignore_errors=True)
        raise
    return {**created, "metadata": open_project(root).metadata, "revision": staged["revision"],
            "sceneSequence": staged["sceneSequence"],
            "template": {"name": name, "counts": loaded["template"].get("counts")}, "warnings": staged["warnings"]}


# --- command line ---------------------------------------------------------------------------------


def register_templates(group: Any) -> None:
    """Add the ``template`` subcommands to ``group`` (the subparsers of ``topview-3d-cli template``)."""
    save = group.add_parser("save", help="save the project's set (props, primitives, groups, environment, setting, "
                                         "references) as a named template")
    save.add_argument("directory")
    save.add_argument("name")
    save.add_argument("--overwrite", action="store_true", help="replace a template of that name (old one to .backup)")
    thumb = save.add_mutually_exclusive_group()
    thumb.add_argument("--thumb", metavar="FILE", help="use this PNG/JPEG/WebP as the thumbnail instead of rendering")
    thumb.add_argument("--no-thumb", action="store_true", help="save without a thumbnail")
    save.add_argument("--dry-run", action="store_true", help="check and count without writing")
    group.add_parser("list", help="the templates in the templates folder")
    group.add_parser("show", help="one template's template.json and files").add_argument("name")
    rename = group.add_parser("rename", help="rename a template")
    rename.add_argument("name")
    rename.add_argument("new_name", metavar="new-name")
    group.add_parser("delete", help="move a template to <templates>/.backup").add_argument("name")
    insert = group.add_parser("insert", help="add a template's set to a project as one group (one commit; the "
                                             "project's environment and setting stay)")
    insert.add_argument("directory")
    insert.add_argument("name")
    insert.add_argument("--expected-sequence", type=int, metavar="N", help="refuse unless the project is at N")
    insert.add_argument("--dry-run", action="store_true", help="check and report without copying or writing")


def templates_dispatch(args: Any) -> dict[str, Any]:
    command = args.template_command
    if command == "save":
        return template_save(args.directory, args.name, overwrite=args.overwrite, thumb=args.thumb,
                             no_thumb=args.no_thumb, dry_run=args.dry_run)
    if command == "list":
        return template_list()
    if command == "show":
        return template_show(args.name)
    if command == "rename":
        return template_rename(args.name, args.new_name)
    if command == "insert":
        return template_insert(args.directory, args.name, expected_sequence=args.expected_sequence,
                               dry_run=args.dry_run)
    return template_delete(args.name)
