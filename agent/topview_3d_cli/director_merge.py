"""Three-way merge of a Studio save against the project store (contract: docs/topview-3d-cli.md)."""
from __future__ import annotations

import copy
import json
from dataclasses import dataclass, field
from typing import Any, Callable, Final

from topview_3d_cli.director_document import CLIP_ARRAYS, normalize_document
from topview_3d_cli.director_operations import (
    FCURVES_ENCODING,
    SCENE_ENTITY_ID,
    _clip_target,
    fcurves_entity_id,
    split_document,
    split_fcurves,
)


class _Absent:
    """Marks a key or entity missing on one side (JSON null is a real value)."""

    def __repr__(self) -> str:
        return "ABSENT"

    def __deepcopy__(self, memo: dict[int, Any]) -> "_Absent":
        return self


ABSENT: Final = _Absent()
_EDITORIAL_PATH = ("content", "editorial")


@dataclass
class _Context:
    records: list[dict[str, Any]] = field(default_factory=list)
    changes: int = 0
    live: set[str] | None = None  # merged node ids; None disables the cut cascade


def _value(value: Any) -> Any:
    return None if value is ABSENT else copy.deepcopy(value)


def _record(kind: str, reason: str, entity_id: str, agent: Any, studio: Any, **extra: Any) -> dict[str, Any]:
    record = {"kind": kind, "reason": reason, "entityId": entity_id, "clipKind": None, "path": None,
              "sequenceId": None, "clipId": None, "after": None,
              "agentValue": _value(agent), "studioValue": _value(studio)}
    record.update(extra)
    return record


def _merge_unit_by(base: Any, studio: Any, current: Any, canon: Callable[[Any], Any]) -> tuple[Any, bool]:
    canon_base, canon_studio, canon_current = canon(base), canon(studio), canon(current)
    if canon_studio == canon_base:
        return current, False
    if canon_current == canon_base or canon_current == canon_studio:
        return studio, False
    return studio, True


def merge_unit(base: Any, studio: Any, current: Any) -> tuple[Any, bool]:
    """Merge one unit: Studio untouched keeps current; otherwise Studio wins (conflict when both changed)."""
    return _merge_unit_by(base, studio, current, lambda value: value)


def _ordered_ids(studio_ids: list[str], current_ids: list[str], base_ids: set[str], keep: set[str]) -> list[str]:
    """Studio's order for ids Studio has; each agent-only id goes after its nearest preceding agent id.

    Agent ids are placed after Studio-added (not in base) ids that follow the same anchor, so when both
    sides insert after the same item, Studio's insert comes first.
    """
    order = [item for item in studio_ids if item in keep]
    placed = set(order)
    for index, item in enumerate(current_ids):
        if item in placed or item not in keep:
            continue
        anchor = next((prev for prev in reversed(current_ids[:index]) if prev in placed), None)
        position = order.index(anchor) + 1 if anchor is not None else 0
        while position < len(order) and order[position] not in base_ids:
            position += 1
        order.insert(position, item)
        placed.add(item)
    return order


def _merge_tree(base: Any, studio: Any, current: Any, path: tuple[str, ...], ctx: _Context) -> Any:
    if path == _EDITORIAL_PATH:
        return _merge_editorial(base, studio, current, ctx)
    if (isinstance(studio, dict) and isinstance(current, dict)
            and (base is ABSENT or isinstance(base, dict))):
        base_dict = base if isinstance(base, dict) else {}
        keys = list(studio) + [key for key in current if key not in studio]
        keys += [key for key in base_dict if key not in studio and key not in current]
        merged: dict[str, Any] = {}
        for key in keys:
            value = _merge_tree(base_dict.get(key, ABSENT), studio.get(key, ABSENT), current.get(key, ABSENT),
                                path + (key,), ctx)
            if value is not ABSENT:
                merged[key] = value
        return merged
    if current != base:
        ctx.changes += 1
    value, conflict = merge_unit(base, studio, current)
    if conflict:
        ctx.records.append(_record("scene", "conflict", SCENE_ENTITY_ID, current, studio, path=list(path)))
    return value


def merge_scene(base: Any, studio: Any, current: Any, *, path: tuple[str, ...] = ()) -> tuple[Any, list[dict]]:
    """Per-key merge of the scene state; lists and scalars are atomic units (ABSENT result = key removed)."""
    ctx = _Context()
    return _merge_tree(base, studio, current, tuple(path), ctx), ctx.records


def _is_editorial(value: Any) -> bool:
    return isinstance(value, dict) and isinstance(value.get("sequences"), list)


def _index(items: list[Any]) -> dict[str, Any]:
    return {str(item.get("id")): item for item in items if isinstance(item, dict)}


def _after(item_id: str, current_ids: list[str], base_ids: list[str]) -> str | None:
    """Id before ``item_id`` in the agent's order (base order when the agent deleted it)."""
    order = current_ids if item_id in current_ids else base_ids
    index = order.index(item_id) if item_id in order else 0
    return order[index - 1] if index > 0 else None


def _merge_editorial(base: Any, studio: Any, current: Any, ctx: _Context) -> Any:
    if not (_is_editorial(studio) and _is_editorial(current) and (base is ABSENT or _is_editorial(base))):
        if current != base:
            ctx.changes += 1
        value, conflict = merge_unit(base, studio, current)
        if conflict:
            ctx.records.append(_record("scene", "conflict", SCENE_ENTITY_ID, current, studio,
                                       path=list(_EDITORIAL_PATH)))
        return value
    base_dict = base if isinstance(base, dict) else {}
    keys = list(studio) + [key for key in current if key not in studio]
    keys += [key for key in base_dict if key not in studio and key not in current]
    merged: dict[str, Any] = {}
    for key in keys:
        if key == "sequences":
            merged[key] = _merge_sequences(base_dict.get(key) or [], studio[key], current[key], ctx)
            continue
        value = _merge_tree(base_dict.get(key, ABSENT), studio.get(key, ABSENT), current.get(key, ABSENT),
                            _EDITORIAL_PATH + (key,), ctx)
        if value is not ABSENT:
            merged[key] = value
    return merged


def _merge_sequences(base: list[Any], studio: list[Any], current: list[Any], ctx: _Context) -> list[Any]:
    base_index, studio_index, current_index = _index(base), _index(studio), _index(current)
    merged: dict[str, Any] = {}
    for sequence_id in list(studio_index) + [key for key in current_index if key not in studio_index] + [
            key for key in base_index if key not in studio_index and key not in current_index]:
        b, s, c = (index.get(sequence_id, ABSENT) for index in (base_index, studio_index, current_index))
        if isinstance(s, dict) and isinstance(c, dict) and (b is ABSENT or isinstance(b, dict)):
            merged[sequence_id] = _merge_sequence(sequence_id, b if isinstance(b, dict) else {}, s, c, ctx)
            continue
        if c != b:
            ctx.changes += 1
        value, conflict = merge_unit(b, s, c)
        if conflict:
            ctx.records.append(_record("sequence", "conflict", SCENE_ENTITY_ID, c, s, sequenceId=sequence_id))
        if value is ABSENT:
            continue
        if s == b and c != b and isinstance(value, dict) and isinstance(value.get("clips"), list):
            value = {**value, "clips": _drop_dead_cuts(sequence_id, value["clips"], ctx)}
        merged[sequence_id] = value
    order = _ordered_ids(list(studio_index), list(current_index), set(base_index), set(merged))
    return [merged[sequence_id] for sequence_id in order]


def _merge_sequence(sequence_id: str, base: dict[str, Any], studio: dict[str, Any], current: dict[str, Any],
                    ctx: _Context) -> dict[str, Any]:
    keys = list(studio) + [key for key in current if key not in studio]
    keys += [key for key in base if key not in studio and key not in current]
    merged: dict[str, Any] = {}
    for key in keys:
        b, s, c = (side.get(key, ABSENT) for side in (base, studio, current))
        if key == "clips" and isinstance(s, list) and isinstance(c, list) and (b is ABSENT or isinstance(b, list)):
            merged[key] = _merge_cuts(sequence_id, b if isinstance(b, list) else [], s, c, ctx)
            continue
        if c != b:
            ctx.changes += 1
        value, conflict = merge_unit(b, s, c)
        if conflict:
            ctx.records.append(_record("sequence", "conflict", SCENE_ENTITY_ID, c, s, sequenceId=sequence_id,
                                       path=[*_EDITORIAL_PATH, "sequences", sequence_id, key]))
        if value is not ABSENT:
            merged[key] = value
    return merged


def _merge_cuts(sequence_id: str, base: list[Any], studio: list[Any], current: list[Any],
                ctx: _Context) -> list[Any]:
    """Cuts by id, whole cut as the unit; Studio's order, agent-added cuts after their agent predecessor."""
    base_index, studio_index, current_index = _index(base), _index(studio), _index(current)
    current_ids, base_ids = list(current_index), list(base_index)
    merged: dict[str, Any] = {}
    for cut_id in list(studio_index) + [key for key in current_index if key not in studio_index] + [
            key for key in base_index if key not in studio_index and key not in current_index]:
        b, s, c = (index.get(cut_id, ABSENT) for index in (base_index, studio_index, current_index))
        if c != b:
            ctx.changes += 1
        value, conflict = merge_unit(b, s, c)
        after = _after(cut_id, current_ids, base_ids)
        if conflict:
            ctx.records.append(_record("cut", "conflict", SCENE_ENTITY_ID, c, s, sequenceId=sequence_id,
                                       clipId=cut_id, after=after))
        elif s == b and c != b and _dead_camera(c, ctx):
            ctx.records.append(_record("cut", "cascade", SCENE_ENTITY_ID, c, s, sequenceId=sequence_id,
                                       clipId=cut_id, after=after))
            value = s  # Studio's own copy (if any) stays; its references are left to existing checks
        if value is not ABSENT:
            merged[cut_id] = value
    order = _ordered_ids(list(studio_index), current_ids, set(base_index), set(merged))
    return [merged[cut_id] for cut_id in order]


def _dead_camera(cut: Any, ctx: _Context) -> bool:
    camera = cut.get("cameraNodeId") if isinstance(cut, dict) else None
    return ctx.live is not None and isinstance(camera, str) and camera not in ctx.live


def _drop_dead_cuts(sequence_id: str, cuts: list[Any], ctx: _Context) -> list[Any]:
    """Cuts of an agent-added sequence whose camera is not a merged node are dropped and reported (cascade)."""
    ids = [str(cut.get("id")) for cut in cuts if isinstance(cut, dict)]
    kept = []
    for cut in cuts:
        if _dead_camera(cut, ctx):
            cut_id = str(cut.get("id"))
            ctx.records.append(_record("cut", "cascade", SCENE_ENTITY_ID, cut, ABSENT, sequenceId=sequence_id,
                                       clipId=cut_id, after=_after(cut_id, ids, [])))
        else:
            kept.append(cut)
    return kept


def merge_editorial(base: Any, studio: Any, current: Any) -> tuple[Any, list[dict]]:
    """Merge content.editorial: scalars per key, sequences by id, cuts by id inside each sequence (D-13)."""
    ctx = _Context()
    return _merge_editorial(base, studio, current, ctx), ctx.records


# --- entities -----------------------------------------------------------------------


def _canonical_row(row: Any) -> Any:
    # 01-BASELINE.md normalization probe: FCurveSet.encode() writes every keyframe row as
    # [frame, value, interp, keyId]; CLI rows without a key id come back with "" as the 4th element.
    # No rounding or handle filling was found, so a missing key id is the only row canonicalization.
    if isinstance(row, list) and len(row) == 3:
        return row + [""]
    return row


def _canonical_shard(state: Any) -> Any:
    """Shard as compared across sides: only the curve list counts, key-id column filled, curve order ignored."""
    if not isinstance(state, dict):
        return state
    curves = []
    for curve in state.get("fcurves") or []:
        if isinstance(curve, dict) and isinstance(curve.get("k"), list):
            curve = {**curve, "k": [_canonical_row(row) for row in curve["k"]]}
        curves.append(curve)
    return sorted(curves, key=lambda curve: json.dumps(curve, sort_keys=True, default=str))


def _wire_fcurves(fcurves: Any) -> dict[str, Any]:
    # Studio's persist() may add a `userKeys` sidecar (timeline overlay); the store keeps only the curve list.
    curves = fcurves.get("fcurves") if isinstance(fcurves, dict) else None
    return {"fcurves": curves if isinstance(curves, list) else []}


def _split_side(side: dict[str, Any]) -> tuple[Any, dict[str, Any], dict[str, Any], dict[str, Any]]:
    document = normalize_document(side.get("document"))
    scene, nodes, clips, _ = split_document(document, None)
    shards = split_fcurves(_wire_fcurves(side.get("fcurves")))
    return (
        scene,
        {str(node.get("id")): node for node in nodes},
        {str(state["clip"].get("id")): state for state in clips},
        {str(fcurves_entity_id(state)): state for state in shards},
    )


def _merge_entities(kind: str, base: dict[str, Any], studio: dict[str, Any], current: dict[str, Any],
                    ctx: _Context, canon: Callable[[Any], Any] = lambda value: value,
                    ) -> tuple[dict[str, Any], set[str]]:
    """Merge one entity kind by id. Returns merged id -> value in display order and ids taken from the agent."""
    merged: dict[str, Any] = {}
    from_agent: set[str] = set()
    ids = list(studio) + [key for key in current if key not in studio]
    ids += [key for key in base if key not in studio and key not in current]
    for entity_id in ids:
        b, s, c = (side.get(entity_id, ABSENT) for side in (base, studio, current))
        if canon(c) != canon(b):
            ctx.changes += 1
        value, conflict = _merge_unit_by(b, s, c, canon)
        if conflict:
            clip_kind = None
            if kind == "clip":
                clip_kind = next((v.get("clipKind") for v in (c, s) if isinstance(v, dict)), None)
            ctx.records.append(_record(kind, "conflict", entity_id, c, s, clipKind=clip_kind))
        if value is not ABSENT:
            merged[entity_id] = value
            if canon(s) == canon(b) and canon(c) != canon(b):
                from_agent.add(entity_id)
    # `ids` is already Studio's order then agent-added ids in the agent's order (E-10).
    return {entity_id: merged[entity_id] for entity_id in ids if entity_id in merged}, from_agent


def _replace(items: dict[str, Any], item_id: str, value: Any) -> None:
    if value is ABSENT:
        items.pop(item_id)
    else:
        items[item_id] = value


def assemble_parts(scene: Any, nodes: list[dict[str, Any]], clips: list[dict[str, Any]],
                   curves: list[dict[str, Any]]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Inverse of split_document: rebuild the document and the compact-v1 fcurves wire object."""
    document = copy.deepcopy(scene) if isinstance(scene, dict) else {}
    content = document.setdefault("content", {})
    content["nodes"] = [copy.deepcopy(node) for node in nodes]
    if not isinstance(content.get("timeline"), dict):
        content["timeline"] = {}
    timeline = content["timeline"]
    if not isinstance(timeline.get("animation"), dict):
        timeline["animation"] = {}
    animation = timeline["animation"]
    for clip_kind, key in CLIP_ARRAYS.items():
        animation[key] = [copy.deepcopy(state["clip"]) for state in clips if state.get("clipKind") == clip_kind]
    fcurves: dict[str, Any] = {"version": 1, "encoding": FCURVES_ENCODING, "fcurves": []}
    for state in curves:
        # The wire object stores the node id inside each curve's `t`; `__entityId` is store-only.
        fcurves["fcurves"].extend(copy.deepcopy((state or {}).get("fcurves") or []))
    return document, fcurves


def merge_project(base: dict[str, Any], studio: dict[str, Any], current: dict[str, Any]) -> dict[str, Any]:
    """Merge a Studio save (``studio``) made from ``base`` into the store's ``current`` state.

    Each argument is ``{"document": ..., "fcurves": ...}``. Studio wins conflicts (D-12); the agent's
    losing values come back as ``overwritten`` records.
    """
    base_scene, base_nodes, base_clips, base_shards = _split_side(base)
    studio_scene, studio_nodes, studio_clips, studio_shards = _split_side(studio)
    current_scene, current_nodes, current_clips, current_shards = _split_side(current)
    ctx = _Context()

    nodes, _ = _merge_entities("node", base_nodes, studio_nodes, current_nodes, ctx)
    ctx.live = set(nodes)
    clips, agent_clips = _merge_entities("clip", base_clips, studio_clips, current_clips, ctx)
    shards, agent_shards = _merge_entities("fcurves", base_shards, studio_shards, current_shards, ctx,
                                           canon=_canonical_shard)
    # Cascade: agent values pointing at a node that is gone fall back to Studio's copy, or are dropped.
    for clip_id in [clip_id for clip_id in clips if clip_id in agent_clips]:
        target = _clip_target(clips[clip_id])
        if target and target not in ctx.live:
            state, studio_state = clips[clip_id], studio_clips.get(clip_id, ABSENT)
            ctx.records.append(_record("clip", "cascade", clip_id, state, studio_state,
                                       clipKind=state.get("clipKind")))
            _replace(clips, clip_id, studio_state)
    for shard_id in [shard_id for shard_id in shards if shard_id in agent_shards]:
        if shard_id.removeprefix("fcurves__") not in ctx.live:
            studio_state = studio_shards.get(shard_id, ABSENT)
            ctx.records.append(_record("fcurves", "cascade", shard_id, shards[shard_id], studio_state))
            _replace(shards, shard_id, studio_state)

    scene = _merge_tree(base_scene, studio_scene, current_scene, (), ctx)
    document, fcurves = assemble_parts(scene, list(nodes.values()), list(clips.values()), list(shards.values()))
    return {"document": document, "fcurves": fcurves, "overwritten": ctx.records, "externalChanges": ctx.changes}
