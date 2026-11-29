"""Script segments (clipKind script) and waypoint paths (clipKind waypointPath) round-trip through the CLI store."""
from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest

from topview_3d_cli.director_document import validate_director_document
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import (
    adopt_edit, apply_operations, document_get, init_project, open_project, project_history, project_restore,
    validate_project_document,
)
from topview_3d_cli.tests.test_local_cli import state_bytes

FIXTURES = Path(__file__).resolve().parents[1] / "contracts" / "director-v1" / "fixtures"
SCRIPT_IDS = ["script_zhang_wipe", "script_liu_walk", "script_liu_line", "script_zhang_line"]


def fixture(name: str = "director-scene.json") -> dict:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def animation(document: dict) -> dict:
    return document["content"]["timeline"]["animation"]


@pytest.fixture
def scene(tmp_path):
    """A project holding the shared Phase 2 fixture."""
    root = tmp_path / "scene"
    init_project(root)
    adopt_edit(root, {"document": fixture()})
    return root


def script_op(clip: dict, clip_kind: str = "script") -> dict:
    return {"kind": "director.clip.upsert", "entityId": clip["id"], "operationId": f"test-{clip['id']}",
            "payload": {"clipKind": clip_kind, "clip": clip}}


def segment(clip_id: str = "script_zhang_new", **overrides) -> dict:
    clip = {"id": clip_id, "target": {"type": "character", "nodeId": "char_zhang"}, "kind": "action",
            "text": "抬头", "frameStart": 200, "frameEnd": 210}
    clip.update(overrides)
    return clip


def test_fixture_validates() -> None:
    validate_director_document(fixture())


def test_fixture_round_trips(scene) -> None:
    got = animation(document_get(scene)["document"])
    want = animation(fixture())
    assert got["scriptClips"] == want["scriptClips"]
    assert got["waypointPathClips"] == want["waypointPathClips"]


def test_each_clip_is_a_director_clip_entity(scene) -> None:
    entities = open_project(scene).store.entities
    path = entities["wpath_liu"]
    assert path.entity_type == "DIRECTOR_CLIP"
    assert path.state["clipKind"] == "waypointPath"
    assert path.state["clip"] == animation(fixture())["waypointPathClips"][0]
    for clip_id in SCRIPT_IDS:
        assert entities[clip_id].entity_type == "DIRECTOR_CLIP"
        assert entities[clip_id].state["clipKind"] == "script"


def test_script_upsert_commits_in_sorted_position(scene) -> None:
    apply_operations(scene, [script_op(segment())])
    clips = animation(document_get(scene)["document"])["scriptClips"]
    assert [clip["id"] for clip in clips] == [*SCRIPT_IDS, "script_zhang_new"]
    assert clips[-1] == segment()
    apply_operations(scene, [script_op(segment("script_liu_early", frameStart=5, frameEnd=6))])
    ids = [clip["id"] for clip in animation(document_get(scene)["document"])["scriptClips"]]
    assert ids.index("script_liu_early") == 1


@pytest.mark.parametrize("overrides", [{"kind": "monologue"}, {"frameStart": 1.5}])
def test_invalid_script_segment_is_rejected_and_writes_nothing(scene, overrides) -> None:
    before = state_bytes(scene)
    sequence = document_get(scene)["sceneSequence"]
    with pytest.raises(LocalProjectError) as caught:
        apply_operations(scene, [script_op(segment(**overrides))])
    assert caught.value.code == "INVALID_DIRECTOR_DOCUMENT"
    assert state_bytes(scene) == before
    assert document_get(scene)["sceneSequence"] == sequence


def test_unknown_clip_kind_is_rejected(scene) -> None:
    before = state_bytes(scene)
    with pytest.raises(LocalProjectError) as caught:
        apply_operations(scene, [script_op(segment(), clip_kind="screenplay")])
    assert caught.value.code == "INVALID_DIRECTOR_CLIP"
    assert state_bytes(scene) == before


def test_old_document_without_the_arrays_still_validates(tmp_path) -> None:
    old = fixture("document.json")
    assert "scriptClips" not in animation(old) and "waypointPathClips" not in animation(old)
    validate_director_document(old)
    root = tmp_path / "old"
    init_project(root)
    adopt_edit(root, {"document": copy.deepcopy(old)})
    written = json.loads((root / ".topview-3d" / "document.json").read_text(encoding="utf-8"))
    assert animation(written)["scriptClips"] == []
    assert animation(written)["waypointPathClips"] == []
    validate_director_document(written)


# --- three-way adopt: script segments merge per segment -------------------------------


def loaded(root) -> tuple[dict, int]:
    """What Studio holds after loading the project, and the sceneSequence it loaded."""
    got = document_get(root)
    return {"document": got["document"], "fcurves": got["fcurves"]}, got["sceneSequence"]


def studio_save(root, base: dict, base_sequence: int, studio: dict) -> dict:
    return adopt_edit(root, {**copy.deepcopy(studio), "base": copy.deepcopy(base), "baseSequence": base_sequence})


def stored_clip(root, key: str, clip_id: str) -> dict:
    return next(item for item in animation(document_get(root)["document"])[key] if item["id"] == clip_id)


def edited_line(side: dict, text: str) -> dict:
    line = copy.deepcopy(next(item for item in animation(side["document"])["scriptClips"]
                              if item["id"] == "script_liu_line"))
    line["text"] = text
    return line


def replace_clip(side: dict, key: str, new_clip: dict) -> None:
    clips = animation(side["document"])[key]
    clips[[item["id"] for item in clips].index(new_clip["id"])] = new_clip


def test_agent_segment_survives_studio_edit_of_another_segment(scene) -> None:
    base, sequence = loaded(scene)
    apply_operations(scene, [script_op(segment())])
    studio = copy.deepcopy(base)
    replace_clip(studio, "scriptClips", edited_line(studio, "老板，酒呢？"))
    result = studio_save(scene, base, sequence, studio)
    assert result["overwritten"] == []
    assert stored_clip(scene, "scriptClips", "script_liu_line")["text"] == "老板，酒呢？"
    assert stored_clip(scene, "scriptClips", "script_zhang_new") == segment()


def test_same_segment_conflict_studio_wins_and_agent_text_is_restorable(scene) -> None:
    base, sequence = loaded(scene)
    agent_line = edited_line(base, "A")
    apply_operations(scene, [script_op(agent_line)])
    studio = copy.deepcopy(base)
    replace_clip(studio, "scriptClips", edited_line(studio, "S"))
    result = studio_save(scene, base, sequence, studio)
    assert stored_clip(scene, "scriptClips", "script_liu_line")["text"] == "S"
    newest = project_history(scene)["records"][0]
    assert (newest["kind"], newest["clipKind"], newest["entityId"]) == ("clip", "script", "script_liu_line")
    assert [item["historyId"] for item in result["overwritten"]] == [newest["id"]]
    project_restore(scene, newest["id"])
    assert stored_clip(scene, "scriptClips", "script_liu_line") == agent_line


def test_agent_path_edit_and_studio_node_move_both_survive(scene) -> None:
    base, sequence = loaded(scene)
    path = copy.deepcopy(animation(base["document"])["waypointPathClips"][0])
    path["waypoints"][0]["x"] = -1.5
    apply_operations(scene, [script_op(path, clip_kind="waypointPath")])
    studio = copy.deepcopy(base)
    liu = next(node for node in studio["document"]["content"]["nodes"] if node["id"] == "char_liu")
    liu["transform"]["position"]["x"] += 0.5
    result = studio_save(scene, base, sequence, studio)
    assert result["overwritten"] == []
    assert stored_clip(scene, "waypointPathClips", "wpath_liu") == path
    nodes = document_get(scene)["document"]["content"]["nodes"]
    assert next(node for node in nodes if node["id"] == "char_liu")["transform"] == liu["transform"]


def test_studio_character_delete_with_pruned_refs_adopts_clean(scene) -> None:
    base, sequence = loaded(scene)
    studio = copy.deepcopy(base)
    content = studio["document"]["content"]
    content["nodes"] = [node for node in content["nodes"] if node["id"] != "char_zhang"]
    clips = animation(studio["document"])
    clips["scriptClips"] = [item for item in clips["scriptClips"] if item["target"]["nodeId"] != "char_zhang"]
    for item in clips["scriptClips"]:
        if item.get("addressee") == "char_zhang":
            del item["addressee"]
    for point in clips["waypointPathClips"][0]["waypoints"]:
        if (point.get("facing") or {}).get("nodeId") == "char_zhang":
            del point["facing"]
    result = studio_save(scene, base, sequence, studio)
    assert result["adopted"] is True and result["overwritten"] == []
    validate_project_document(scene)
    assert open_project(scene).store.dangling_references() == []
    assert [item["id"] for item in animation(document_get(scene)["document"])["scriptClips"]] == [
        "script_liu_walk", "script_liu_line"]
