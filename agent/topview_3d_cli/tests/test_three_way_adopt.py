"""`project adopt` with a base merges three-way; overwritten agent values land in history.json."""
from __future__ import annotations

import copy
import json

import pytest

from topview_3d_cli.director_document import DIRECTOR_DOCUMENT_TYPE, default_camera_node, new_scene_operation_id
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import apply_operations, document_get, init_project
from topview_3d_cli.project_history import HISTORY_LIMIT, append_history, read_history
from topview_3d_cli.tests.test_local_cli import box, camera_clip, run, state_bytes


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "scene"
    init_project(root)
    return root


def put(node):
    return {"operationId": new_scene_operation_id("agent"), "entityId": node["id"], "kind": "director.node.upsert",
            "payload": {"node": node}}


def named(node_id, name):
    node = box(node_id)
    node["name"] = name
    return node


def scene_op(editorial):
    return {"operationId": new_scene_operation_id("agent"), "entityId": "director", "kind": "director.scene.set",
            "payload": {"scene": {"type": DIRECTOR_DOCUMENT_TYPE, "content": {"version": 1, "editorial": editorial}}}}


def cut(cut_id, start, end, camera="cam-main"):
    return {"id": cut_id, "cameraNodeId": camera, "sourceFrameStart": start, "sourceFrameEnd": end}


def load(project):
    """What Studio holds after loading the project, and the sceneSequence it loaded."""
    got = document_get(project)
    return {"document": got["document"], "fcurves": got["fcurves"]}, got["sceneSequence"]


def adopt(capsys, tmp_path, project, studio, base=None, base_sequence=None, **extra):
    payload = {**copy.deepcopy(studio), **extra}
    if base is not None:
        payload["base"] = copy.deepcopy(base)
        payload["baseSequence"] = base_sequence
    path = tmp_path / "edit.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return run(capsys, "project", "adopt", project, path)


def node(side, node_id):
    return next(item for item in side["document"]["content"]["nodes"] if item["id"] == node_id)


def stored(project):
    got = document_get(project)
    return {"document": got["document"], "fcurves": got["fcurves"]}


def node_ids(project):
    return [item["id"] for item in stored(project)["document"]["content"]["nodes"]]


def history_file(project):
    return json.loads((project / ".topview-3d" / "history.json").read_text(encoding="utf-8"))


def conflict(capsys, tmp_path, project):
    """Agent and Studio both rename node Y; returns the adopt result."""
    apply_operations(project, [put(named("Y", "Y"))])
    base, sequence = load(project)
    apply_operations(project, [put(named("Y", "Agent Y"))])
    studio = copy.deepcopy(base)
    node(studio, "Y")["name"] = "Studio Y"
    code, body = adopt(capsys, tmp_path, project, studio, base, sequence)
    assert code == 0, body
    return body


# --- A-1 / A-2 ---------------------------------------------------------------------


def test_agent_node_survives_two_studio_saves(capsys, project, tmp_path):
    apply_operations(project, [put(named("Y", "Y")), put(named("Z", "Z"))])
    base, sequence = load(project)
    apply_operations(project, [put(named("X", "Agent X"))])

    studio = copy.deepcopy(base)
    node(studio, "Y")["name"] = "Studio Y"
    code, body = adopt(capsys, tmp_path, project, studio, base, sequence)
    assert code == 0, body
    assert body["adopted"] is True and body["overwritten"] == [] and body["externalChanges"] >= 1
    assert "X" in node_ids(project)
    assert node(stored(project), "Y")["name"] == "Studio Y"

    # Pitfall 1: Studio never loaded X; its next base is what it sent last time.
    studio_again = copy.deepcopy(studio)
    node(studio_again, "Z")["name"] = "Studio Z"
    code, body = adopt(capsys, tmp_path, project, studio_again, studio, body["sceneSequence"])
    assert code == 0, body
    after = stored(project)
    assert "X" in node_ids(project)
    assert node(after, "Z")["name"] == "Studio Z" and node(after, "Y")["name"] == "Studio Y"


# --- A-3 ---------------------------------------------------------------------------


def test_same_node_conflict_keeps_studio_and_records_agent_value(capsys, project, tmp_path):
    body = conflict(capsys, tmp_path, project)
    assert node(stored(project), "Y")["name"] == "Studio Y"
    assert len(body["overwritten"]) == 1
    item = body["overwritten"][0]
    assert set(item) == {"historyId", "kind", "entityId", "label"}
    assert item["kind"] == "node" and item["entityId"] == "Y" and item["label"] == "Agent Y"
    records = history_file(project)["records"]
    record = next(record for record in records if record["id"] == item["historyId"])
    assert record["agentValue"]["name"] == "Agent Y" and record["studioValue"]["name"] == "Studio Y"
    assert record["sceneSequence"] == body["sceneSequence"] and record["source"] == "studio-adopt"


# --- A-4 ---------------------------------------------------------------------------


def test_editorial_agent_cut_and_studio_trim_both_survive(capsys, project, tmp_path):
    editorial = {"version": 1, "activeSequenceId": "seq-1", "sequences": [
        {"id": "seq-1", "name": "Main", "clips": [cut("c1", 0, 23), cut("c2", 24, 47)]}]}
    apply_operations(project, [scene_op(editorial)])
    base, sequence = load(project)
    agent_editorial = copy.deepcopy(editorial)
    agent_editorial["sequences"][0]["clips"].append(cut("c3", 48, 71))
    apply_operations(project, [scene_op(agent_editorial)])

    studio = copy.deepcopy(base)
    studio["document"]["content"]["editorial"]["sequences"][0]["clips"][1]["sourceFrameEnd"] = 40
    code, body = adopt(capsys, tmp_path, project, studio, base, sequence)
    assert code == 0, body
    cuts = stored(project)["document"]["content"]["editorial"]["sequences"][0]["clips"]
    assert [item["id"] for item in cuts] == ["c1", "c2", "c3"]
    assert cuts[1]["sourceFrameEnd"] == 40 and cuts[2] == cut("c3", 48, 71)
    code, body = run(capsys, "document", "validate", project)
    assert code == 0, body


# --- A-5 ---------------------------------------------------------------------------


def test_adopt_without_base_keeps_the_two_way_behaviour(capsys, project, tmp_path):
    base, _ = load(project)
    apply_operations(project, [put(named("X", "Agent X"))])
    code, body = adopt(capsys, tmp_path, project, base)
    assert code == 0, body
    assert body["adopted"] is True and "overwritten" not in body and "externalChanges" not in body
    assert "X" not in node_ids(project)  # legacy: Studio's document replaces the store


# --- A-6 / A-7 ---------------------------------------------------------------------


@pytest.mark.parametrize("change", [
    {"baseSequence": None},
    {"baseSequence": "3"},
    {"baseSequence": True},
    {"baseSequence": -1},
    {"base": {"document": {}}},
    {"base": {"fcurves": {}}},
    {"base": "nope"},
], ids=["missing-seq", "str-seq", "bool-seq", "negative-seq", "no-fcurves", "no-document", "not-object"])
def test_invalid_base_is_rejected_without_writing(capsys, project, tmp_path, change):
    base, sequence = load(project)
    payload = {**copy.deepcopy(base), "base": copy.deepcopy(base), "baseSequence": sequence, **change}
    if change.get("baseSequence", 0) is None:
        payload.pop("baseSequence")
    before = state_bytes(project)
    path = tmp_path / "edit.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    code, body = run(capsys, "project", "adopt", project, path)
    assert code == 2 and body["code"] == "PROJECT_ADOPT_INVALID", body
    assert state_bytes(project) == before


def test_base_sequence_ahead_of_the_project_is_a_gap(capsys, project, tmp_path):
    base, sequence = load(project)
    studio = copy.deepcopy(base)
    node(studio, "cam-main")["name"] = "Studio camera"
    before = state_bytes(project)
    code, body = adopt(capsys, tmp_path, project, studio, base, sequence + 5)
    assert code == 1 and body["code"] == "SEQUENCE_GAP", body
    assert body["details"] == {"baseSequence": sequence + 5, "current": sequence}
    assert state_bytes(project) == before


# --- A-8 ---------------------------------------------------------------------------


def test_unchanged_studio_save_does_not_revert_agent_edits(capsys, project, tmp_path):
    apply_operations(project, [put(named("Y", "Y"))])
    base, sequence = load(project)
    apply_operations(project, [put(named("Y", "Agent Y")), put(named("X", "Agent X"))])
    before = state_bytes(project)
    code, body = adopt(capsys, tmp_path, project, base, base, sequence)
    assert code == 0, body
    assert body["adopted"] is False and body["operations"] == 0 and body["overwritten"] == []
    assert body["externalChanges"] >= 2
    assert state_bytes(project) == before
    assert node(stored(project), "Y")["name"] == "Agent Y" and "X" in node_ids(project)


# --- A-9 ---------------------------------------------------------------------------


def test_history_keeps_the_newest_records(tmp_path):
    state = tmp_path / ".topview-3d"
    state.mkdir()
    records = [{"kind": "node", "reason": "conflict", "entityId": f"n{index}", "agentValue": None,
                "studioValue": None} for index in range(HISTORY_LIMIT + 5)]
    stored_records = append_history(state, records, scene_sequence=7)
    assert len(stored_records) == HISTORY_LIMIT + 5
    assert all(record["id"].startswith("hist_") and record["sceneSequence"] == 7 for record in stored_records)
    kept = read_history(state)
    assert HISTORY_LIMIT == 200 and len(kept) == HISTORY_LIMIT
    assert kept[0]["entityId"] == "n5" and kept[-1]["entityId"] == f"n{HISTORY_LIMIT + 4}"
    assert json.loads((state / "history.json").read_text(encoding="utf-8"))["version"] == 1


def test_missing_history_reads_empty_and_corrupt_history_fails(tmp_path):
    state = tmp_path / ".topview-3d"
    state.mkdir()
    assert read_history(state) == []
    (state / "history.json").write_text("{not json", encoding="utf-8")
    with pytest.raises(LocalProjectError) as caught:
        read_history(state)
    assert caught.value.code == "PROJECT_JSON_INVALID"


# --- project history / project restore (H-1..H-5) ----------------------------------


def test_history_lists_newest_first_and_honours_limit(capsys, project, tmp_path):
    conflict(capsys, tmp_path, project)
    base, sequence = load(project)
    apply_operations(project, [put(named("Y", "Agent Y2"))])
    studio = copy.deepcopy(base)
    node(studio, "Y")["name"] = "Studio Y2"
    code, body = adopt(capsys, tmp_path, project, studio, base, sequence)
    assert code == 0 and len(body["overwritten"]) == 1, body

    code, body = run(capsys, "project", "history", project)
    assert code == 0, body
    assert [record["label"] for record in body["records"]] == ["Agent Y2", "Agent Y"]
    first = body["records"][0]
    assert {"id", "at", "sceneSequence", "kind", "entityId", "label", "agentValue", "studioValue"} <= set(first)
    code, body = run(capsys, "project", "history", project, "--limit", "1")
    assert code == 0 and [record["label"] for record in body["records"]] == ["Agent Y2"]


def test_restore_puts_the_agent_node_back(capsys, project, tmp_path):
    item = conflict(capsys, tmp_path, project)["overwritten"][0]
    code, body = run(capsys, "project", "restore", project, item["historyId"])
    assert code == 0, body
    assert body["restored"] == item["historyId"] and body["operationCount"] >= 1
    assert node(stored(project), "Y")["name"] == "Agent Y"


def test_restore_scene_path_changes_only_that_key(capsys, project, tmp_path):
    def extra_op(extra):
        return {"operationId": new_scene_operation_id("agent"), "entityId": "director", "kind": "director.scene.set",
                "payload": {"scene": {"type": DIRECTOR_DOCUMENT_TYPE, "extra": extra, "content": {"version": 1}}}}

    apply_operations(project, [extra_op({"note": "base", "keep": 1})])
    base, sequence = load(project)
    apply_operations(project, [extra_op({"note": "agent", "keep": 1})])
    studio = copy.deepcopy(base)
    studio["document"]["extra"] = {"note": "studio", "keep": 2}
    code, body = adopt(capsys, tmp_path, project, studio, base, sequence)
    assert code == 0 and [item["kind"] for item in body["overwritten"]] == ["scene"], body
    assert body["overwritten"][0]["label"] == "extra/note"
    code, body = run(capsys, "project", "restore", project, body["overwritten"][0]["historyId"])
    assert code == 0, body
    assert stored(project)["document"]["extra"] == {"note": "agent", "keep": 2}


@pytest.mark.parametrize("studio_deletes", [False, True], ids=["both-edit", "studio-deletes"])
def test_restore_cut_replaces_or_reinserts_after_its_predecessor(capsys, project, tmp_path, studio_deletes):
    editorial = {"version": 1, "activeSequenceId": "seq-1", "sequences": [
        {"id": "seq-1", "name": "Main", "clips": [cut("c1", 0, 23), cut("c2", 24, 47), cut("c3", 48, 71)]}]}
    apply_operations(project, [scene_op(editorial)])
    base, sequence = load(project)
    agent_editorial = copy.deepcopy(editorial)
    agent_editorial["sequences"][0]["clips"][1]["sourceFrameEnd"] = 30
    apply_operations(project, [scene_op(agent_editorial)])
    studio = copy.deepcopy(base)
    clips = studio["document"]["content"]["editorial"]["sequences"][0]["clips"]
    if studio_deletes:
        del clips[1]
    else:
        clips[1]["sourceFrameEnd"] = 40
    code, body = adopt(capsys, tmp_path, project, studio, base, sequence)
    assert code == 0 and [item["kind"] for item in body["overwritten"]] == ["cut"], body
    assert body["overwritten"][0]["label"] == "seq-1 / c2"
    code, body = run(capsys, "project", "restore", project, body["overwritten"][0]["historyId"])
    assert code == 0, body
    cuts = stored(project)["document"]["content"]["editorial"]["sequences"][0]["clips"]
    assert [item["id"] for item in cuts] == ["c1", "c2", "c3"] and cuts[1] == cut("c2", 24, 30)
    code, body = run(capsys, "document", "validate", project)
    assert code == 0, body


def test_restore_of_an_agent_delete_deletes_again(capsys, project, tmp_path):
    apply_operations(project, [put(named("Y", "Y"))])
    base, sequence = load(project)
    apply_operations(project, [{"operationId": new_scene_operation_id("agent"), "entityId": "Y",
                                "kind": "director.node.delete", "payload": {}}])
    studio = copy.deepcopy(base)
    node(studio, "Y")["name"] = "Studio Y"
    code, body = adopt(capsys, tmp_path, project, studio, base, sequence)
    assert code == 0 and "Y" in node_ids(project), body
    item = body["overwritten"][0]
    assert item["kind"] == "node" and item["label"] == "Studio Y"
    code, body = run(capsys, "project", "restore", project, item["historyId"])
    assert code == 0, body
    assert "Y" not in node_ids(project)


def test_restore_unknown_id_is_rejected_without_writing(capsys, project, tmp_path):
    conflict(capsys, tmp_path, project)
    before = state_bytes(project)
    code, body = run(capsys, "project", "restore", project, "hist_000000000000")
    assert code == 2 and body["code"] == "HISTORY_NOT_FOUND", body
    assert state_bytes(project) == before


def test_restore_clip_whose_node_is_gone_is_a_dangling_reference(capsys, project, tmp_path):
    clip = camera_clip("portrait-move", "portrait")
    apply_operations(project, [put(default_camera_node("portrait")),
                               {"operationId": new_scene_operation_id("agent"), "entityId": "portrait-move",
                                "kind": "director.clip.upsert", "payload": {"clipKind": "cameraMotion", "clip": clip}}])
    base, sequence = load(project)
    agent_clip = {**clip, "frameEnd": 40}
    apply_operations(project, [{"operationId": new_scene_operation_id("agent"), "entityId": "portrait-move",
                                "kind": "director.clip.upsert",
                                "payload": {"clipKind": "cameraMotion", "clip": agent_clip}}])
    studio = copy.deepcopy(base)
    studio["document"]["content"]["timeline"]["animation"]["cameraMotionClips"][0]["frameEnd"] = 30
    code, body = adopt(capsys, tmp_path, project, studio, base, sequence)
    assert code == 0 and [item["kind"] for item in body["overwritten"]] == ["clip"], body
    history_id = body["overwritten"][0]["historyId"]
    apply_operations(project, [
        {"operationId": new_scene_operation_id("agent"), "entityId": "portrait-move", "kind": "director.clip.delete",
         "payload": {}},
        {"operationId": new_scene_operation_id("agent"), "entityId": "portrait", "kind": "director.node.delete",
         "payload": {}},
    ])
    before = state_bytes(project)
    code, body = run(capsys, "project", "restore", project, history_id)
    assert code == 2 and body["code"] == "DANGLING_REFERENCE", body
    assert state_bytes(project) == before
