"""director_merge: three-way merge of a Studio save keeps untouched agent work and lets Studio win conflicts."""
from __future__ import annotations

import copy
import json
from pathlib import Path

from jsonschema import Draft7Validator

from topview_3d_cli.director_document import normalize_document
from topview_3d_cli.director_merge import (
    ABSENT,
    assemble_parts,
    merge_editorial,
    merge_project,
    merge_scene,
    merge_unit,
)
from topview_3d_cli.director_operations import split_document

TESTS = Path(__file__).resolve().parent
REPO = TESTS.parents[2]
FIXTURE = TESTS / "fixtures/local-project/.topview-3d"


def _load(name):
    return json.loads((FIXTURE / name).read_text(encoding="utf-8"))


def _base():
    return {"document": normalize_document(_load("document.json")), "fcurves": _load("fcurves.json")}


def _sides():
    base = _base()
    return base, copy.deepcopy(base), copy.deepcopy(base)


def _nodes(side):
    return side["document"]["content"]["nodes"]


def _node(side, node_id):
    return next(node for node in _nodes(side) if node["id"] == node_id)


def _node_ids(side):
    return [node["id"] for node in _nodes(side)]


def _box(node_id, x=0.0):
    node = copy.deepcopy(_node(_base(), "box-1"))
    node["id"] = node_id
    node["name"] = node_id
    node["transform"]["position"]["x"] = x
    return node


def _motion_clip(clip_id, node_id):
    return {"id": clip_id, "target": {"nodeId": node_id}, "frameStart": 0, "frameEnd": 24}


def _curve(node_id, value=1.0, curve_id=None):
    return {"id": curve_id or f"{node_id}-y", "t": ["node", node_id], "p": "transform.position", "i": 1,
            "k": [[0, 0, "linear"], [24, value, "linear"]]}


def _studio_encode(fcurves):
    """Studio's wire form after FCurveSet.persist: key id column added, userKeys sidecar, other key order."""
    curves = []
    for curve in fcurves["fcurves"]:
        rows = [list(row) + [""] if len(row) == 3 else list(row) for row in curve["k"]]
        curves.append({"k": rows, "i": curve["i"], "p": curve["p"], "t": curve["t"], "id": curve["id"]})
    return {"userKeys": {}, "fcurves": curves, "encoding": "compact-v1", "version": 1}


def _merge(base, studio, current):
    before = copy.deepcopy((base, studio, current))
    result = merge_project(base, studio, current)
    assert (base, studio, current) == before, "merge must not mutate its inputs"
    return result


# --- merge_unit ---------------------------------------------------------------------


def test_merge_unit_rules():
    assert merge_unit(1, 1, 2) == (2, False)
    assert merge_unit(1, 2, 1) == (2, False)
    assert merge_unit(1, 2, 2) == (2, False)
    assert merge_unit(1, 2, 3) == (2, True)
    assert merge_unit(ABSENT, ABSENT, 5) == (5, False)
    assert merge_unit(1, ABSENT, 1) == (ABSENT, False)
    assert merge_unit(1, 1, ABSENT) == (ABSENT, False)


# --- entities -----------------------------------------------------------------------


def test_e1_agent_adds_node_studio_edits_other():
    base, studio, current = _sides()
    _nodes(current).append(_box("box-2", 3.0))
    _node(studio, "box-1")["transform"]["position"]["x"] = 9.0
    result = _merge(base, studio, current)
    assert _node_ids(result) == ["cam-main", "box-1", "box-2"]
    assert _node(result, "box-1")["transform"]["position"]["x"] == 9.0
    assert _node(result, "box-2") == _box("box-2", 3.0)
    assert result["overwritten"] == []
    assert result["externalChanges"] == 1


def test_e2_agent_edit_survives_untouched_studio():
    base, studio, current = _sides()
    _node(current, "box-1")["name"] = "Agent box"
    result = _merge(base, studio, current)
    assert _node(result, "box-1")["name"] == "Agent box"
    assert result["overwritten"] == []


def test_e3_both_edit_same_node_studio_wins_with_record():
    base, studio, current = _sides()
    _node(current, "box-1")["name"] = "Agent box"
    _node(studio, "box-1")["name"] = "Studio box"
    result = _merge(base, studio, current)
    assert _node(result, "box-1")["name"] == "Studio box"
    assert len(result["overwritten"]) == 1
    record = result["overwritten"][0]
    assert record["kind"] == "node" and record["reason"] == "conflict" and record["entityId"] == "box-1"
    assert record["agentValue"] == _node(current, "box-1")
    assert record["studioValue"] == _node(studio, "box-1")
    assert set(record) == {"kind", "reason", "entityId", "clipKind", "path", "sequenceId", "clipId", "after",
                           "agentValue", "studioValue"}


def test_e4_identical_change_is_not_a_conflict():
    base, studio, current = _sides()
    _node(current, "box-1")["name"] = "Same"
    _node(studio, "box-1")["name"] = "Same"
    result = _merge(base, studio, current)
    assert _node(result, "box-1")["name"] == "Same"
    assert result["overwritten"] == []


def test_e5_studio_deletes_node():
    base, studio, current = _sides()
    studio["document"]["content"]["nodes"] = [n for n in _nodes(studio) if n["id"] != "box-1"]
    result = _merge(base, studio, current)
    assert "box-1" not in _node_ids(result)
    assert result["overwritten"] == []

    _node(current, "box-1")["name"] = "Agent box"
    result = _merge(base, studio, current)
    assert "box-1" not in _node_ids(result)
    [record] = result["overwritten"]
    assert record["kind"] == "node" and record["reason"] == "conflict"
    assert record["agentValue"]["name"] == "Agent box" and record["studioValue"] is None


def test_e6_agent_deletes_node():
    base, studio, current = _sides()
    current["document"]["content"]["nodes"] = [n for n in _nodes(current) if n["id"] != "box-1"]
    result = _merge(base, studio, current)
    assert "box-1" not in _node_ids(result)
    assert result["overwritten"] == []

    _node(studio, "box-1")["name"] = "Studio box"
    result = _merge(base, studio, current)
    assert _node(result, "box-1")["name"] == "Studio box"
    [record] = result["overwritten"]
    assert record["kind"] == "node" and record["reason"] == "conflict" and record["entityId"] == "box-1"
    assert record["agentValue"] is None


def test_e7_agent_clip_and_fcurves_on_studio_deleted_node_cascade():
    base, studio, current = _sides()
    box2 = _box("box-2")
    for side in (base, studio, current):
        _nodes(side).append(copy.deepcopy(box2))
    base_kept = copy.deepcopy(base)
    current["document"]["content"]["timeline"]["animation"]["motionClips"] = [_motion_clip("clip-a", "box-2")]
    current["fcurves"]["fcurves"].append(_curve("box-2"))
    studio["document"]["content"]["nodes"] = [n for n in _nodes(studio) if n["id"] != "box-2"]
    result = _merge(base_kept, studio, current)
    assert "box-2" not in _node_ids(result)
    assert result["document"]["content"]["timeline"]["animation"]["motionClips"] == []
    assert [c["t"][1] for c in result["fcurves"]["fcurves"]] == ["box-1"]
    kinds = sorted((r["kind"], r["reason"], r["entityId"]) for r in result["overwritten"])
    assert kinds == [("clip", "cascade", "clip-a"), ("fcurves", "cascade", "fcurves__box-2")]
    clip_record = next(r for r in result["overwritten"] if r["kind"] == "clip")
    assert clip_record["clipKind"] == "motion"


def test_e8_fcurves_shard_edited_by_both_studio_wins():
    base, studio, current = _sides()
    current["fcurves"]["fcurves"][0]["k"][1][1] = 5
    studio["fcurves"]["fcurves"][0]["k"][1][1] = 7
    result = _merge(base, studio, current)
    assert result["fcurves"]["fcurves"][0]["k"][1][1] == 7
    [record] = result["overwritten"]
    assert record["kind"] == "fcurves" and record["entityId"] == "fcurves__box-1" and record["reason"] == "conflict"
    assert record["agentValue"]["fcurves"][0]["k"][1][1] == 5


def test_e9_untouched_studio_returns_current_exactly():
    base, studio, current = _sides()
    _nodes(current).append(_box("box-2", 2.0))
    _node(current, "cam-main")["name"] = "Agent cam"
    current["document"]["content"]["timeline"]["fps"] = 30
    current["document"]["content"]["timeline"]["animation"]["motionClips"] = [_motion_clip("clip-a", "box-2")]
    current["fcurves"]["fcurves"].append(_curve("box-2"))
    result = _merge(base, studio, current)
    assert result["document"] == current["document"]
    assert result["fcurves"] == current["fcurves"]
    assert result["overwritten"] == []
    assert result["externalChanges"] == 5


def test_e10_node_order_studio_first_then_agent_adds():
    base, studio, current = _sides()
    _nodes(current).extend([_box("agent-b"), _box("agent-a")])
    _nodes(studio).reverse()
    _nodes(studio).append(_box("studio-c"))
    result = _merge(base, studio, current)
    assert _node_ids(result) == ["box-1", "cam-main", "studio-c", "agent-b", "agent-a"]


def test_e11_studio_reencoded_fcurves_is_not_an_edit():
    base, studio, current = _sides()
    studio["fcurves"] = _studio_encode(base["fcurves"])
    current["fcurves"]["fcurves"][0]["k"][1][1] = 5
    result = _merge(base, studio, current)
    assert result["fcurves"] == current["fcurves"]
    assert result["overwritten"] == []

    untouched = _merge(base, studio, copy.deepcopy(base))
    assert untouched["overwritten"] == [] and untouched["externalChanges"] == 0
    assert "userKeys" not in untouched["fcurves"]


# --- scene ----------------------------------------------------------------------------


def test_s1_different_scene_leaves_both_kept():
    base, studio, current = _sides()
    current["document"]["content"]["environment"]["background"]["skyColor"] = "#112233"
    studio["document"]["content"]["timeline"]["fps"] = 30
    result = _merge(base, studio, current)
    content = result["document"]["content"]
    assert content["environment"]["background"]["skyColor"] == "#112233"
    assert content["timeline"]["fps"] == 30
    assert result["overwritten"] == []


def test_s2_same_scene_leaf_studio_wins_with_path():
    base, studio, current = _sides()
    current["document"]["content"]["timeline"]["frameEnd"] = 200
    studio["document"]["content"]["timeline"]["frameEnd"] = 300
    result = _merge(base, studio, current)
    assert result["document"]["content"]["timeline"]["frameEnd"] == 300
    [record] = result["overwritten"]
    assert record["kind"] == "scene" and record["entityId"] == "director"
    assert record["path"] == ["content", "timeline", "frameEnd"]
    assert record["agentValue"] == 200 and record["studioValue"] == 300


def test_s3_null_is_a_value_not_absent():
    base_scene = {"content": {"activeShotCameraNodeId": "cam-main", "aspectRatio": "16:9"}}
    current_scene = copy.deepcopy(base_scene)
    current_scene["content"]["activeShotCameraNodeId"] = None
    merged, records = merge_scene(base_scene, copy.deepcopy(base_scene), current_scene)
    assert merged["content"] == {"activeShotCameraNodeId": None, "aspectRatio": "16:9"}
    assert records == []

    removed = copy.deepcopy(base_scene)
    del removed["content"]["activeShotCameraNodeId"]
    merged, _ = merge_scene(base_scene, copy.deepcopy(base_scene), removed)
    assert "activeShotCameraNodeId" not in merged["content"]

    # Through merge_project (normalize_document keeps `extra` as is): null survives an untouched Studio.
    base, studio, current = _sides()
    current["document"]["extra"]["note"] = None
    result = _merge(base, studio, current)
    assert "note" in result["document"]["extra"] and result["document"]["extra"]["note"] is None


# --- round trip ---------------------------------------------------------------------


def test_r1_assemble_parts_inverts_split_document():
    base = _base()
    scene, nodes, clips, curves = split_document(base["document"], base["fcurves"])
    document, fcurves = assemble_parts(scene, nodes, clips, curves)
    assert document == base["document"]
    assert fcurves == base["fcurves"]


def test_r1_assemble_parts_with_clips_and_shards():
    base = _base()
    document = copy.deepcopy(base["document"])
    document["content"]["timeline"]["animation"]["motionClips"] = [_motion_clip("clip-a", "box-1")]
    fcurves = copy.deepcopy(base["fcurves"])
    fcurves["fcurves"].append(_curve("cam-main"))
    assert assemble_parts(*split_document(document, fcurves)) == (document, fcurves)


# --- editorial two-writer spike (D-13) ----------------------------------------------

SCHEMA = REPO / "editor/packages/builder/schema/director-document.schema.json"


def _validate(document):
    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    error = next(Draft7Validator(schema).iter_errors(document), None)
    if error is not None:
        raise AssertionError(f"{list(error.absolute_path)}: {error.message}")


def _cut(cut_id, camera="cam-main", start=0, end=23):
    return {"id": cut_id, "cameraNodeId": camera, "sourceFrameStart": start, "sourceFrameEnd": end}


def _editorial_sides():
    """Two cameras and one sequence of three cuts."""
    base = _base()
    cam2 = copy.deepcopy(_node(base, "cam-main"))
    cam2.update(id="cam-2", name="cam-2")
    cam2["camera"]["isPrimary"] = False
    _nodes(base).append(cam2)
    base["document"]["content"]["editorial"] = {
        "version": 1, "activeSequenceId": "seq-1",
        "sequences": [{"id": "seq-1", "name": "Main", "clips": [
            _cut("c1", "cam-main", 0, 23), _cut("c2", "cam-2", 24, 47), _cut("c3", "cam-main", 48, 71)]}],
    }
    _validate(base["document"])
    return base, copy.deepcopy(base), copy.deepcopy(base)


def _editorial(side):
    return side["document"]["content"]["editorial"]


def _cuts(side, sequence_id="seq-1"):
    return next(seq for seq in _editorial(side)["sequences"] if seq["id"] == sequence_id)["clips"]


def _cut_ids(side, sequence_id="seq-1"):
    return [cut["id"] for cut in _cuts(side, sequence_id)]


def _set_cut(side, cut_id, **changes):
    next(cut for cut in _cuts(side) if cut["id"] == cut_id).update(changes)


def _check_spike(base, current, result):
    """Merged document is schema-valid and every agent cut change is present or recorded."""
    _validate(result["document"])
    merged = {}
    for sequence in (_editorial(result) or {}).get("sequences", []):
        merged.update({(sequence["id"], cut["id"]): cut for cut in sequence["clips"]})
    recorded = {(r["sequenceId"], r["clipId"]) for r in result["overwritten"] if r["kind"] == "cut"}
    recorded_sequences = {r["sequenceId"] for r in result["overwritten"] if r["kind"] == "sequence"}

    def index(side):
        editorial = side["document"]["content"].get("editorial") or {}
        return {(seq["id"], cut["id"]): cut for seq in editorial.get("sequences", []) for cut in seq["clips"]}

    base_cuts, current_cuts = index(base), index(current)
    for key in set(base_cuts) | set(current_cuts):
        agent = current_cuts.get(key)
        if agent == base_cuts.get(key):
            continue
        assert merged.get(key) == agent or key in recorded or key[0] in recorded_sequences, f"agent change lost: {key}"


def test_editorial_ed1_agent_adds_cut_studio_trims_other():
    base, studio, current = _editorial_sides()
    _cuts(current).insert(1, _cut("a-new", "cam-2", 10, 20))
    _set_cut(studio, "c3", sourceFrameEnd=60)
    result = _merge(base, studio, current)
    assert _cut_ids(result) == ["c1", "a-new", "c2", "c3"]
    assert _cuts(result)[3]["sourceFrameEnd"] == 60
    assert result["overwritten"] == []
    _check_spike(base, current, result)


def test_editorial_ed2_both_edit_same_cut_studio_wins():
    base, studio, current = _editorial_sides()
    _set_cut(current, "c2", sourceFrameEnd=40)
    _set_cut(studio, "c2", sourceFrameEnd=50)
    result = _merge(base, studio, current)
    assert _cuts(result)[1]["sourceFrameEnd"] == 50
    [record] = result["overwritten"]
    assert (record["kind"], record["reason"], record["entityId"]) == ("cut", "conflict", "director")
    assert (record["sequenceId"], record["clipId"], record["after"]) == ("seq-1", "c2", "c1")
    assert record["agentValue"]["sourceFrameEnd"] == 40 and record["studioValue"]["sourceFrameEnd"] == 50
    _check_spike(base, current, result)


def test_editorial_ed3_studio_deletes_cut_agent_edited():
    base, studio, current = _editorial_sides()
    _set_cut(current, "c2", sourceFrameStart=30)
    _editorial(studio)["sequences"][0]["clips"] = [cut for cut in _cuts(studio) if cut["id"] != "c2"]
    result = _merge(base, studio, current)
    assert _cut_ids(result) == ["c1", "c3"]
    [record] = result["overwritten"]
    assert (record["kind"], record["clipId"], record["after"]) == ("cut", "c2", "c1")
    assert record["agentValue"]["sourceFrameStart"] == 30 and record["studioValue"] is None
    _check_spike(base, current, result)


def test_editorial_ed4_agent_reorder_loses_to_studio_order():
    base, studio, current = _editorial_sides()
    _editorial(current)["sequences"][0]["clips"] = [_cuts(current)[i] for i in (2, 0, 1)]
    _set_cut(studio, "c2", sourceFrameEnd=44)
    result = _merge(base, studio, current)
    assert _cut_ids(result) == ["c1", "c2", "c3"]
    assert _cuts(result)[1]["sourceFrameEnd"] == 44
    assert result["overwritten"] == []  # documented limit: a reorder alone is not recorded
    _validate(result["document"])


def test_editorial_ed5_both_insert_after_same_cut():
    base, studio, current = _editorial_sides()
    _cuts(studio).insert(1, _cut("s-new", "cam-main", 5, 9))
    _cuts(current).insert(1, _cut("a-new", "cam-2", 10, 14))
    result = _merge(base, studio, current)
    assert _cut_ids(result) == ["c1", "s-new", "a-new", "c2", "c3"]
    assert result["overwritten"] == []
    _check_spike(base, current, result)


def test_editorial_ed6_agent_adds_sequence_studio_switches_active():
    base, studio, current = _editorial_sides()
    _editorial(base)["sequences"].append({"id": "seq-alt", "clips": [_cut("x1")]})
    studio, current = copy.deepcopy(base), copy.deepcopy(base)
    _editorial(studio)["activeSequenceId"] = "seq-alt"
    _editorial(current)["sequences"].append({"id": "seq-agent", "name": "Agent cut", "clips": [_cut("g1", "cam-2")]})
    result = _merge(base, studio, current)
    assert [seq["id"] for seq in _editorial(result)["sequences"]] == ["seq-1", "seq-alt", "seq-agent"]
    assert _editorial(result)["activeSequenceId"] == "seq-alt"
    assert result["overwritten"] == []
    _check_spike(base, current, result)


def test_editorial_ed7_agent_cut_on_studio_deleted_camera_cascades():
    base, studio, current = _editorial_sides()
    for side in (base, studio, current):
        _editorial(side)["sequences"][0]["clips"] = [cut for cut in _cuts(side) if cut["id"] != "c2"]
    _cuts(current).append(_cut("a-cam2", "cam-2", 72, 90))
    studio["document"]["content"]["nodes"] = [n for n in _nodes(studio) if n["id"] != "cam-2"]
    result = _merge(base, studio, current)
    assert "cam-2" not in _node_ids(result)
    assert _cut_ids(result) == ["c1", "c3"]
    [record] = result["overwritten"]
    assert (record["kind"], record["reason"]) == ("cut", "cascade")
    assert (record["sequenceId"], record["clipId"], record["after"]) == ("seq-1", "a-cam2", "c3")
    assert record["agentValue"]["cameraNodeId"] == "cam-2"
    _check_spike(base, current, result)


def test_editorial_cascade_on_edited_cut_keeps_studio_copy():
    base, studio, current = _editorial_sides()
    _set_cut(current, "c1", cameraNodeId="cam-2")
    _editorial(studio)["sequences"][0]["clips"] = [cut for cut in _cuts(studio) if cut["id"] != "c2"]
    studio["document"]["content"]["nodes"] = [n for n in _nodes(studio) if n["id"] != "cam-2"]
    result = _merge(base, studio, current)
    assert _cuts(result) == _cuts(studio)
    [record] = result["overwritten"]
    assert (record["kind"], record["reason"], record["clipId"], record["after"]) == ("cut", "cascade", "c1", None)
    _check_spike(base, current, result)


def test_editorial_ed8_absent_and_agent_created():
    base, studio, current = _sides()
    result = _merge(base, studio, current)
    assert "editorial" not in result["document"]["content"]

    base, studio, current = _sides()
    _nodes(current).append(_box("box-2"))
    created = {"version": 1, "activeSequenceId": "seq-1", "sequences": [{"id": "seq-1", "clips": [_cut("c1")]}]}
    current["document"]["content"]["editorial"] = created
    result = _merge(base, studio, current)
    assert _editorial(result) == created
    assert result["overwritten"] == []
    _check_spike(base, current, result)


def test_editorial_scalars_and_sequence_names_merge_per_key():
    base, studio, current = _editorial_sides()
    _editorial(current)["sequences"][0]["name"] = "Agent name"
    _set_cut(studio, "c1", sourceFrameEnd=20)
    result = _merge(base, studio, current)
    assert _editorial(result)["sequences"][0]["name"] == "Agent name"
    assert _cuts(result)[0]["sourceFrameEnd"] == 20

    _editorial(studio)["sequences"][0]["name"] = "Studio name"
    result = _merge(base, studio, current)
    [record] = result["overwritten"]
    assert (record["kind"], record["sequenceId"], record["agentValue"]) == ("sequence", "seq-1", "Agent name")


def test_editorial_non_dict_side_falls_back_to_whole_value():
    base = {"version": 1, "activeSequenceId": "seq-1", "sequences": [{"id": "seq-1", "clips": [_cut("c1")]}]}
    current = copy.deepcopy(base)
    current["sequences"][0]["clips"].append(_cut("c2"))
    merged, records = merge_editorial(base, None, current)
    assert merged is None
    [record] = records
    assert (record["kind"], record["path"]) == ("scene", ["content", "editorial"])
    assert merge_editorial(base, copy.deepcopy(base), current) == (current, [])
