"""Deleting a character removes its segments, path and move clips; addressee / facing / move refs to it are cleared."""
from __future__ import annotations

import copy
import json
import shutil
from pathlib import Path

import pytest

from topview_3d_cli.local_cli import node_delete
from topview_3d_cli.local_director import director_lint, director_show, director_write
from topview_3d_cli.local_edit import node_batch
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import (
    adopt_edit, apply_operations, document_get, init_project, open_project, validate_project_document,
)
from topview_3d_cli.runtime import runtime
from topview_3d_cli.tests.test_director_script_clips import animation, fixture, script_op, segment
from topview_3d_cli.tests.test_local_cli import state_bytes


def load_scene(root: Path, document: dict | None = None) -> Path:
    init_project(root)
    adopt_edit(root, {"document": document if document is not None else fixture()})
    return root


@pytest.fixture
def scene(tmp_path):
    return load_scene(tmp_path / "scene")


def stored(root: Path) -> dict:
    return document_get(root)["document"]


def clip(document: dict, key: str, clip_id: str) -> dict:
    return next(item for item in animation(document)[key] if item["id"] == clip_id)


def test_delete_addressee_character_clears_secondary_refs(scene) -> None:
    result = node_delete(str(scene), "char_zhang", dry_run=False)
    document = stored(scene)
    assert "char_zhang" not in {node["id"] for node in document["content"]["nodes"]}
    assert [item["id"] for item in animation(document)["scriptClips"]] == ["script_liu_walk", "script_liu_line"]
    assert "addressee" not in clip(document, "scriptClips", "script_liu_line")
    waypoints = {point["id"]: point for point in clip(document, "waypointPathClips", "wpath_liu")["waypoints"]}
    assert "facing" not in waypoints["w2"] and "facing" not in waypoints["w3"]
    assert waypoints["w2"]["wait"] == 24
    validate_project_document(scene)
    assert {"script_zhang_wipe", "script_zhang_line"} <= set(result["deletedClipIds"])
    assert result["clearedReferenceClipIds"] == ["script_liu_line", "wpath_liu"]


def test_delete_path_owner_drops_its_path_and_segments(scene) -> None:
    node_delete(str(scene), "char_liu", dry_run=False)
    document = stored(scene)
    assert animation(document)["waypointPathClips"] == []
    assert [item["id"] for item in animation(document)["scriptClips"]] == ["script_zhang_wipe", "script_zhang_line"]
    assert "addressee" not in clip(document, "scriptClips", "script_zhang_line")
    validate_project_document(scene)


def test_angle_facing_and_extra_keys_follow_the_kind_and_node_rule(tmp_path) -> None:
    document = fixture()
    path = animation(document)["waypointPathClips"][0]
    path["startFacing"] = {"kind": "angle", "yaw": 90}
    path["waypoints"][1]["facing"] = {"kind": "node", "nodeId": "char_zhang", "note": "passthrough"}
    root = load_scene(tmp_path / "s", document)
    node_delete(str(root), "char_zhang", dry_run=False)
    kept = clip(stored(root), "waypointPathClips", "wpath_liu")
    assert kept["startFacing"] == {"kind": "angle", "yaw": 90}
    assert "facing" not in kept["waypoints"][1]


def test_dangling_references_see_addressee_and_facings(tmp_path) -> None:
    document = fixture()
    animation(document)["scriptClips"][2]["addressee"] = "ghost"
    path = animation(document)["waypointPathClips"][0]
    path["startFacing"] = {"kind": "node", "nodeId": "ghost_start"}
    path["waypoints"][1]["facing"] = {"kind": "node", "nodeId": "ghost_w2"}
    path["waypoints"][2]["facing"] = {"kind": "angle", "yaw": 0}
    root = load_scene(tmp_path / "s", document)
    issues = {(item["entityId"], item["field"], item["ref"]) for item in open_project(root).store.dangling_references()}
    assert issues == {
        ("script_liu_line", "addressee", "ghost"),
        ("wpath_liu", "startFacing.nodeId", "ghost_start"),
        ("wpath_liu", "waypoints[1].facing.nodeId", "ghost_w2"),
    }
    with pytest.raises(LocalProjectError) as caught:
        validate_project_document(root)
    assert caught.value.code == "DOCUMENT_INVALID"


def test_upsert_with_missing_addressee_is_refused(scene) -> None:
    before = state_bytes(scene)
    line = segment("script_liu_ghost", kind="dialogue", addressee="ghost",
                   target={"type": "character", "nodeId": "char_liu"})
    with pytest.raises(LocalProjectError) as caught:
        apply_operations(scene, [script_op(line)])
    assert caught.value.code == "DANGLING_REFERENCE"
    assert state_bytes(scene) == before


def test_node_batch_delete_matches_node_delete(tmp_path) -> None:
    single = load_scene(tmp_path / "single")
    batched = load_scene(tmp_path / "batched")
    node_delete(str(single), "char_zhang", dry_run=False)
    spec = tmp_path / "spec.json"
    spec.write_text(json.dumps({"changes": [{"action": "delete", "nodeId": "char_zhang"}]}), encoding="utf-8")
    result = node_batch(str(batched), str(spec))
    assert result["deletedIds"] == ["char_zhang"]
    want, got = stored(single), stored(batched)
    assert got["content"]["nodes"] == want["content"]["nodes"]
    for key in ("scriptClips", "waypointPathClips"):
        assert animation(got)[key] == animation(want)[key]
    validate_project_document(batched)


def test_default_cascade_limit_is_unchanged(scene) -> None:
    from topview_3d_cli.director_static import delete_node_operations
    snapshot = copy.deepcopy(open_project(scene).store.assemble())
    for index in range(70):
        animation(snapshot["document"])["scriptClips"].append(
            segment(f"script_bulk_{index:02d}", frameStart=index, frameEnd=index))
    with pytest.raises(ValueError, match="DIRECTOR_DELETE_TOO_MANY_DEPENDENCIES"):
        delete_node_operations(snapshot, "char_zhang")
    batch, summary = delete_node_operations(snapshot, "char_zhang", max_operations=None)
    assert len(batch["operations"]) > 64 and len(summary["deletedClipIds"]) == 72


# --- chunked delete (D-14): more than 64 dependent operations -------------------------


def bulk_scene(root: Path) -> Path:
    document = fixture()
    animation(document)["scriptClips"] += [segment(f"script_bulk_{index:02d}", frameStart=index, frameEnd=index)
                                           for index in range(70)]
    return load_scene(root, document)


def test_chunked_delete_dry_run_writes_nothing(tmp_path) -> None:
    root = bulk_scene(tmp_path / "bulk")
    before, sequence = state_bytes(root), document_get(root)["sceneSequence"]
    result = node_delete(str(root), "char_zhang", dry_run=True)
    assert result["dryRun"] is True and result["chunks"] >= 2
    assert state_bytes(root) == before
    assert document_get(root)["sceneSequence"] == sequence


def test_chunked_delete_removes_every_dependent_in_one_commit(tmp_path) -> None:
    root = bulk_scene(tmp_path / "bulk")
    result = node_delete(str(root), "char_zhang", dry_run=False)
    assert result["dryRun"] is False and result["chunks"] >= 2
    assert len(result["batchIds"]) == result["chunks"]
    assert len(result["deletedClipIds"]) == 72
    assert result["clearedReferenceClipIds"] == ["script_liu_line", "wpath_liu"]
    document = stored(root)
    for key in ("scriptClips", "waypointPathClips"):
        assert all(item["target"]["nodeId"] != "char_zhang" for item in animation(document)[key])
    assert "addressee" not in clip(document, "scriptClips", "script_liu_line")
    assert all("facing" not in point for point in clip(document, "waypointPathClips", "wpath_liu")["waypoints"])
    validate_project_document(root)


def test_small_cascade_stays_one_batch(scene) -> None:
    result = node_delete(str(scene), "char_zhang", dry_run=False)
    assert "chunks" not in result
    assert len({item["batchId"] for item in result["accepted"]}) == 1
    assert result["accepted"][0]["batchId"].startswith("delete_node")


# --- camera moves (03.1-06): a deleted subject leaves no move clip or move reference ---------


def move_clip(clip_id: str, camera_id: str, subject: str | None = None) -> dict:
    """A compiled-move-shaped camera clip with the 7 baked curves (position xyz, lookAt xyz, fov)."""
    curves = [{"id": f"{clip_id}_{suffix}", "group": group, "dataPath": data_path, "arrayIndex": index,
               "extrapolation": "constant",
               "keyframes": [{"id": f"{clip_id}_{suffix}_k0", "time": 0, "value": value, "interpolation": "linear"}]}
              for suffix, group, data_path, index, value in (
                  ("px", "position", "camera.position", 0, 0.0), ("py", "position", "camera.position", 1, 1.6),
                  ("pz", "position", "camera.position", 2, 4.0), ("lx", "lookAt", "camera.lookAt", 0, 0.0),
                  ("ly", "lookAt", "camera.lookAt", 1, 1.5), ("lz", "lookAt", "camera.lookAt", 2, 0.0),
                  ("fov", "lens", "camera.lens.fov", 0, 40.0))]
    clip = {"id": clip_id, "target": {"type": "node", "nodeId": camera_id}, "frameStart": 0, "frameEnd": 47,
            "trimStartMs": 0, "trimEndMs": 2000,
            "playback": {"version": 1, "speed": 1, "loop": False, "loopMode": "ping-pong", "baseDurationFrames": 48},
            "motion": {"id": f"{clip_id}_m", "version": 1, "presetId": "director-follow", "label": "follow",
                       "timeUnit": "millisecond", "durationMs": 2000, "curves": curves}}
    if subject is not None:
        clip["director"] = {"cutId": clip_id.removesuffix("__move"), "sequenceId": "seq_a", "move": "follow",
                            "subject": subject, "inputs": "h", "written": "w"}
    return clip


def move_document() -> dict:
    """Fixture + camera_2, a follow on char_liu, a pan from char_zhang to char_liu, framing records on both."""
    document = fixture()
    nodes = document["content"]["nodes"]
    camera_1 = next(node for node in nodes if node["id"] == "camera_1")
    camera_2 = copy.deepcopy(camera_1) | {"id": "camera_2", "name": "camera_2"}
    nodes.append(camera_2)
    camera_1["director"] = {"framing": {"request": {"subjects": ["char_liu"], "size": "MS", "at": 0},
                                        "solved": {"frame": 0, "distance": 2, "focalLength": 35}}}
    camera_2["director"] = {"scriptId": "scene_a", "written": "x",
                            "framing": {"request": {"subjects": ["char_zhang"], "size": "MCU", "over": "char_liu",
                                                    "at": 0},
                                        "solved": {"frame": 0, "distance": 1.5, "focalLength": 50}}}
    animation(document)["cameraMotionClips"] = [
        move_clip("cut_follow__move", "camera_1", "char_liu"),
        move_clip("cut_pan__move", "camera_2", "char_zhang"),
        move_clip("upstream_orbit", "camera_1"),
    ]
    document["content"]["editorial"] = {"version": 1, "activeSequenceId": "seq_a", "sequences": [
        {"id": "seq_a", "clips": [
            {"id": "cut_follow", "cameraNodeId": "camera_1", "sourceFrameStart": 0, "sourceFrameEnd": 47,
             "director": {"shot": {"size": "MS", "move": "follow"}, "move": {"subject": "char_liu", "lag": 0.25}}},
            {"id": "cut_pan", "cameraNodeId": "camera_2", "sourceFrameStart": 48, "sourceFrameEnd": 95,
             "director": {"shot": {"size": "MS", "move": "pan"}, "move": {"subject": "char_zhang", "aim": "char_liu"}}},
        ]},
        {"id": "seq_b", "clips": [
            {"id": "cut_b", "cameraNodeId": "camera_1", "sourceFrameStart": 0, "sourceFrameEnd": 95,
             "director": {"shot": {"size": "WS", "move": "pan"},
                          "move": {"subject": "char_liu", "aim": {"x": 1, "y": 1.5, "z": 0}}}},
        ]},
    ]}
    return document


def cut(document: dict, cut_id: str) -> dict:
    return next(item for sequence in document["content"]["editorial"]["sequences"]
                for item in sequence["clips"] if item["id"] == cut_id)


def node(document: dict, node_id: str) -> dict:
    return next(item for item in document["content"]["nodes"] if item["id"] == node_id)


def test_delete_move_subject_batch_cleans_clip_cut_and_framing(tmp_path) -> None:
    from topview_3d_cli.director_static import delete_node_operations
    root = load_scene(tmp_path / "s", move_document())
    batch, summary = delete_node_operations(open_project(root).store.assemble(), "char_liu", max_operations=None)
    by_kind: dict[str, list[dict]] = {}
    for operation in batch["operations"]:
        by_kind.setdefault(operation["kind"], []).append(operation)
    assert "cut_follow__move" in {op["entityId"] for op in by_kind["director.clip.delete"]}
    assert "cut_follow__move" in summary["deletedClipIds"]
    assert {"cut_pan__move", "upstream_orbit"}.isdisjoint(summary["deletedClipIds"])
    [scene_set] = by_kind["director.scene.set"]
    editorial = scene_set["payload"]["scene"]["content"]["editorial"]
    assert cut({"content": {"editorial": editorial}}, "cut_follow")["director"] == {
        "shot": {"size": "MS", "move": "follow"}, "move": {"lag": 0.25}}
    assert cut({"content": {"editorial": editorial}}, "cut_pan")["director"]["move"] == {"subject": "char_zhang"}
    assert cut({"content": {"editorial": editorial}}, "cut_b")["director"]["move"] == {"aim": {"x": 1, "y": 1.5, "z": 0}}
    upserts = {op["entityId"]: op["payload"]["node"] for op in by_kind["director.node.upsert"]}
    assert "director" not in upserts["camera_1"]
    assert upserts["camera_2"]["director"] == {"scriptId": "scene_a", "written": "x"}


def test_node_delete_move_subject_commits_without_dangling_refs(tmp_path) -> None:
    root = load_scene(tmp_path / "s", move_document())
    node_delete(str(root), "char_liu", dry_run=False)
    document = stored(root)
    assert [item["id"] for item in animation(document)["cameraMotionClips"]] == ["cut_pan__move", "upstream_orbit"]
    assert cut(document, "cut_follow")["director"]["shot"]["move"] == "follow"
    assert "subject" not in cut(document, "cut_follow")["director"]["move"]
    assert "aim" not in cut(document, "cut_pan")["director"]["move"]
    assert "director" not in node(document, "camera_1")
    assert "framing" not in node(document, "camera_2")["director"]
    assert open_project(root).store.dangling_references() == []
    validate_project_document(root)


def test_delete_move_camera_still_removes_its_clips_by_target(tmp_path) -> None:
    root = load_scene(tmp_path / "s", move_document())
    result = node_delete(str(root), "camera_2", dry_run=False)
    assert "cut_pan__move" in result["deletedClipIds"]
    document = stored(root)
    assert [item["id"] for item in animation(document)["cameraMotionClips"]] == ["cut_follow__move", "upstream_orbit"]
    assert [item["id"] for item in document["content"]["editorial"]["sequences"][0]["clips"]] == ["cut_follow"]
    assert open_project(root).store.dangling_references() == []


def test_dangling_references_see_move_subject(tmp_path) -> None:
    document = move_document()
    animation(document)["cameraMotionClips"][0]["director"]["subject"] = "ghost"
    root = load_scene(tmp_path / "s", document)
    issues = {(item["entityId"], item["field"], item["ref"]) for item in open_project(root).store.dangling_references()}
    assert issues == {("cut_follow__move", "director.subject", "ghost")}


def test_upsert_of_move_clip_with_missing_subject_is_refused(tmp_path) -> None:
    root = load_scene(tmp_path / "s", move_document())
    before = state_bytes(root)
    ghost = move_clip("cut_ghost__move", "camera_1", "ghost")
    with pytest.raises(LocalProjectError) as caught:
        apply_operations(root, [script_op(ghost, "cameraMotion")])
    assert caught.value.code == "DANGLING_REFERENCE"
    assert state_bytes(root) == before


def test_lint_after_move_subject_delete_reports_subject_missing_not_dangling(tmp_path) -> None:
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")
    root = load_scene(tmp_path / "s", move_document())
    node_delete(str(root), "char_liu", dry_run=False)
    issues = director_lint(str(root), measure=False)["issues"]
    assert not [issue for issue in issues if issue["code"] == "DANGLING_REFERENCE"]
    missing = [issue for issue in issues if issue["code"] == "CAMERA_MOVE_SUBJECT_MISSING"]
    assert [(issue["clipId"], issue["nodeId"]) for issue in missing] == [("cut_follow", "camera_1")]
    assert "has no subject" in missing[0]["message"]


def test_delete_move_subject_drops_its_hold_and_a_new_move_writes_it_again(tmp_path) -> None:
    """D-18: the derived hold goes with its move in a subject delete (both tombstoned, the hold not shown as deleted);
    a new move on that cut writes the same hold id again (tombstone ignored) and a Studio adopt keeps it."""
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")
    root = load_scene(tmp_path / "s")
    director_write(str(root), [{"op": "cuts", "cuts": [
        {"camera": "主相机", "start": 0, "shot": {"size": "full", "move": "follow"}, "move": {"subject": "铁头刘"}},
        {"camera": "主相机", "start": 5, "shot": {"size": "wide"}}]}], dry_run=False)
    clips = {item["id"]: item for item in animation(stored(root))["cameraMotionClips"]}
    assert list(clips) == ["cut_1__move", "cut_1__hold"]
    assert (clips["cut_1__hold"]["frameStart"], clips["cut_1__hold"]["frameEnd"]) == (120, 239)

    result = node_delete(str(root), "char_liu", dry_run=False)
    assert {"cut_1__move", "cut_1__hold"} <= set(result["deletedClipIds"])
    store = open_project(root).store
    assert not store.entities["cut_1__move"].live and not store.entities["cut_1__hold"].live
    assert animation(stored(root)).get("cameraMotionClips", []) == []
    assert open_project(root).store.dangling_references() == []
    shown = {ref["id"] for ref in director_show(str(root))["deleted"]}
    assert "cut_1__move" in shown and "cut_1__hold" not in shown

    body = director_write(str(root), [{"op": "move", "cut": "cut_1", "move": "push-in", "subject": "掌柜"}],
                          dry_run=False)
    assert body["holds"] == {"written": ["cut_1__hold"], "removed": []}, body
    assert body["recreated"] == ["cut_1__move"], body
    assert open_project(root).store.entities["cut_1__hold"].live
    assert director_write(str(root), [{"op": "move-sync"}], dry_run=False)["operationCount"] == 0

    got = document_get(root)
    base = {"document": got["document"], "fcurves": got["fcurves"]}
    studio = copy.deepcopy(base)
    node(studio["document"], "camera_1")["name"] = "主相机 B"
    adopt_edit(root, {**studio, "base": base, "baseSequence": got["sceneSequence"]})
    document = stored(root)
    assert node(document, "camera_1")["name"] == "主相机 B"
    assert [item["id"] for item in animation(document)["cameraMotionClips"]] == ["cut_1__move", "cut_1__hold"]
    validate_project_document(root)
