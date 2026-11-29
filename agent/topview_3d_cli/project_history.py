"""Agent values overwritten by three-way adopt, kept in .topview-3d/history.json (contract: docs/topview-3d-cli.md)."""
from __future__ import annotations

import copy
import json
import secrets
from pathlib import Path
from typing import Any

from topview_3d_cli.director_document import new_scene_operation_id
from topview_3d_cli.director_operations import SCENE_ENTITY_ID, fcurves_entity_id, split_document
from topview_3d_cli.local_errors import LocalProjectError

HISTORY_FILE_NAME = "history.json"
HISTORY_LIMIT = 200


def history_path(state_dir: Path) -> Path:
    return Path(state_dir) / HISTORY_FILE_NAME


def read_history(state_dir: Path) -> list[dict[str, Any]]:
    """Stored records, oldest first; a missing file is an empty history."""
    path = history_path(state_dir)
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except json.JSONDecodeError as exc:
        raise LocalProjectError("PROJECT_JSON_INVALID", f"{path}: {exc.msg}") from exc
    records = value.get("records") if isinstance(value, dict) else None
    if not isinstance(records, list):
        raise LocalProjectError("PROJECT_JSON_INVALID", f"{path} must contain an object with a records list")
    return [record for record in records if isinstance(record, dict)]


def record_label(record: dict[str, Any]) -> str:
    """Short human label for a record (what Studio and `project history` show)."""
    kind, entity_id = record.get("kind"), str(record.get("entityId") or "")
    agent, studio = record.get("agentValue"), record.get("studioValue")

    def name() -> Any:
        return next((side.get("name") for side in (agent, studio) if isinstance(side, dict) and side.get("name")), None)

    if kind == "node":
        return str(name() or entity_id)
    if kind == "clip":
        return str(record.get("clipId") or entity_id)
    if kind == "scene":
        return "/".join(str(part) for part in record.get("path") or []) or entity_id
    if kind == "sequence":
        return str(name() or record.get("sequenceId") or entity_id)
    if kind == "cut":
        return f"{record.get('sequenceId') or entity_id} / {record.get('clipId')}"
    return entity_id


def append_history(state_dir: Path, records: list[dict[str, Any]], *, scene_sequence: int,
                   source: str = "studio-adopt") -> list[dict[str, Any]]:
    """Store ``records`` (newest last, capped at HISTORY_LIMIT) and return them with their ids."""
    from topview_3d_cli.local_project import atomic_write_json, utc_timestamp  # local_project imports this module

    at = utc_timestamp()
    added = []
    for record in records:
        item = copy.deepcopy(record)
        item.update({"id": "hist_" + secrets.token_hex(6), "at": at, "sceneSequence": scene_sequence,
                     "source": source, "label": record_label(record)})
        added.append(item)
    kept = (read_history(state_dir) + added)[-HISTORY_LIMIT:]
    atomic_write_json(history_path(state_dir), {"version": 1, "records": kept})
    return added


# --- restore -------------------------------------------------------------------------

_ENTITY_KINDS = {
    "node": ("director.node.upsert", "director.node.delete"),
    "clip": ("director.clip.upsert", "director.clip.delete"),
    "fcurves": ("director.fcurves.set", "director.fcurves.delete"),
}


def _operation(kind: str, entity_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    # Same shape as diff_operations produces.
    return {"operationId": new_scene_operation_id("restore"), "kind": kind, "entityId": entity_id,
            "expectedEntityVersion": None, "payload": payload}


def _sequence(scene: dict[str, Any], sequence_id: Any) -> dict[str, Any]:
    editorial = (scene.get("content") or {}).get("editorial")
    sequences = editorial.get("sequences") if isinstance(editorial, dict) else None
    found = next((item for item in sequences or [] if isinstance(item, dict) and item.get("id") == sequence_id), None)
    if found is None:
        raise LocalProjectError("INVALID_DIRECTOR_DOCUMENT", f"sequence {sequence_id!r} no longer exists; "
                                "restore or recreate it first")
    return found


def _set_path(target: dict[str, Any], path: list[Any], value: Any) -> None:
    for key in path[:-1]:
        if not isinstance(target.get(key), dict):
            target[key] = {}
        target = target[key]
    if value is None:
        target.pop(path[-1], None)
    else:
        target[path[-1]] = value


def restore_operations(record: dict[str, Any], current: dict[str, Any]) -> list[dict[str, Any]]:
    """Operations that put ``record``'s agent value back into the assembled ``current`` state.

    Entities are upserted (or deleted when the agent value is None); scene, sequence and cut values are
    written into a copy of the current scene and sent as one ``director.scene.set``.
    """
    kind, entity_id = record.get("kind"), str(record.get("entityId") or "")
    agent = copy.deepcopy(record.get("agentValue"))
    scene, nodes, clips, shards = split_document(current.get("document"), current.get("fcurves"))
    if kind in _ENTITY_KINDS:
        upsert, delete = _ENTITY_KINDS[kind]
        if agent is not None:
            return [_operation(upsert, entity_id, {"node": agent} if kind == "node" else agent)]
        live = {"node": {str(item.get("id")) for item in nodes},
                "clip": {str(item["clip"].get("id")) for item in clips},
                "fcurves": {fcurves_entity_id(item) for item in shards}}[kind]
        return [_operation(delete, entity_id, {})] if entity_id in live else []
    scene = scene if isinstance(scene, dict) else {}
    if kind == "scene":
        _set_path(scene, list(record.get("path") or []), agent)
    elif kind == "sequence" and record.get("path"):  # one key of a sequence: [content, editorial, sequences, id, key]
        _set_path(_sequence(scene, record.get("sequenceId")), [record["path"][-1]], agent)
    elif kind == "sequence":
        editorial = (scene.get("content") or {}).get("editorial")
        if not isinstance(editorial, dict) or not isinstance(editorial.get("sequences"), list):
            raise LocalProjectError("INVALID_DIRECTOR_DOCUMENT", "the scene has no editorial to restore into")
        sequences = [item for item in editorial["sequences"] if item.get("id") != record.get("sequenceId")]
        index = next((i for i, item in enumerate(editorial["sequences"]) if item.get("id") == record.get("sequenceId")),
                     len(sequences))
        if agent is not None:
            sequences.insert(index, agent)
        editorial["sequences"] = sequences
    elif kind == "cut":
        cuts = _sequence(scene, record.get("sequenceId")).setdefault("clips", [])
        cut_id = record.get("clipId")
        camera = agent.get("cameraNodeId") if isinstance(agent, dict) else None
        if isinstance(camera, str) and camera not in {str(item.get("id")) for item in nodes}:
            raise LocalProjectError("DANGLING_REFERENCE", f"cut {cut_id} uses camera {camera}, which no longer "
                                    "exists; nothing was written",
                                    details={"danglingReferences": [{"entityId": cut_id, "field": "cameraNodeId",
                                                                     "ref": camera}]})
        ids = [item.get("id") for item in cuts]
        if cut_id in ids:
            index = ids.index(cut_id)
            cuts.pop(index)
        else:
            after = record.get("after")
            index = ids.index(after) + 1 if after in ids else (0 if after is None else len(cuts))
        if agent is not None:
            cuts.insert(index, agent)
    else:
        raise LocalProjectError("PROJECT_JSON_INVALID", f"history record has an unknown kind {kind!r}")
    return [_operation("director.scene.set", SCENE_ENTITY_ID, {"scene": scene})]
