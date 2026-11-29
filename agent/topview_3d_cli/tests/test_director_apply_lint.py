"""director apply (scene script ownership, idempotency, D-14) and director lint (whole-scene report, --measure)."""
from __future__ import annotations

import copy
import json
import shutil
from pathlib import Path

import pytest

from topview_3d_cli.director_document import new_scene_operation_id
from topview_3d_cli.director_operations import MAX_BATCH_OPERATIONS
from topview_3d_cli.local_project import adopt_edit, commit, init_project, open_project
from topview_3d_cli.runtime import runtime
from topview_3d_cli.tests.test_director_cli import FIXTURES, animation, document, fixture, line, run, write_json
from topview_3d_cli.tests.test_local_cli import state_bytes
from topview_3d_cli.tests.test_local_edit_inspect import fake_chromium

SID = "tavern_s1"
# Fixture lanes in use: 铁头刘 action [12,156], dialogue [84,107]; 掌柜 action [0,239], dialogue [120,167].
# The scene script runs 12 s (frames 0..287) and puts its lines after frame 239.
SCENE_SCRIPT = {
    "scriptId": SID, "title": "酒馆 1", "duration": 12,
    "paths": [{"character": "铁头刘", "waypoints": [
        {"target": {"relation": "front", "of": "掌柜", "distance": 1}, "facing": "掌柜"}]}],
    "cuts": [{"id": "wide", "camera": "主相机", "start": 0, "shot": {"size": "wide", "intent": "铁头刘 walks in"}},
             {"id": "answer", "camera": "主相机", "start": 10, "shot": {"size": "medium", "angle": "eye-level"}}],
    "script": [
        {"id": "l1", "character": "铁头刘", "kind": "dialogue", "text": "掌柜的，再来一坛！", "start": 10, "end": 11,
         "to": "掌柜", "tone": "愤怒"},
        {"id": "l2", "character": "掌柜", "kind": "dialogue", "text": "来了来了。", "start": 11, "end": 12,
         "offscreen": True}],
}
# Two lines in free lanes inside the fixture's 10 s: 铁头刘 dialogue 0..47, 掌柜 dialogue 180..215.
LINES = {"l1": {"id": "l1", "character": "铁头刘", "kind": "dialogue", "text": "酒！", "start": 0, "end": 2},
         "l2": {"id": "l2", "character": "掌柜", "kind": "dialogue", "text": "稍等。", "start": 7.5, "end": 9}}


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")


@pytest.fixture
def scene(tmp_path):
    """The shared Phase 2 fixture (铁头刘, 掌柜, 主相机, four untagged script lines, untagged wpath_liu)."""
    root = tmp_path / "scene"
    init_project(root)
    adopt_edit(root, {"document": fixture()})
    return root


@pytest.fixture
def cleared(capsys, scene):
    """The fixture without wpath_liu, so a scene script may give 铁头刘 a path."""
    code, body = run(capsys, "director", "path-clear", scene, "铁头刘")
    assert code == 0, body
    return scene


def apply(capsys, tmp_path, root, script, *flags):
    return run(capsys, "director", "apply", root, write_json(tmp_path / "script.json", script), *flags)


def versions(root: Path) -> dict[str, int]:
    return open_project(root).store.entity_versions()


def sequence(root: Path, sequence_id: str) -> list[tuple]:
    editorial = document(root)["content"]["editorial"]
    seq = next(s for s in editorial["sequences"] if s["id"] == sequence_id)
    return [(c["id"], c["sourceFrameStart"], c["sourceFrameEnd"]) for c in seq["clips"]]


def studio_save(capsys, tmp_path, root, edit) -> dict:
    """Load the project like Studio, change the loaded document with ``edit`` and save it three-way."""
    code, got = run(capsys, "document", "get", root)
    assert code == 0, got
    base = {"document": got["document"], "fcurves": got["fcurves"]}
    studio = copy.deepcopy(base)
    edit(studio["document"])
    payload = {**studio, "base": base, "baseSequence": got["sceneSequence"]}
    code, body = run(capsys, "project", "adopt", root, write_json(tmp_path / "studio.json", payload))
    assert code == 0, body
    return body


def script_of(*ids: str, **extra) -> dict:
    return {"scriptId": SID, "script": [LINES[key] for key in ids], **extra}


# ---------------------------------------------------------------- director apply (D-01, D-12)

def test_scene_script_writes_the_whole_scene_and_resolves_targets(capsys, cleared, tmp_path):
    code, body = apply(capsys, tmp_path, cleared, SCENE_SCRIPT)
    assert code == 0, body
    anim = animation(cleared)
    path_ids = [clip["id"] for clip in anim["waypointPathClips"]]
    assert path_ids == [f"{SID}__p_char_liu"]
    assert {f"{SID}__l_l1", f"{SID}__l_l2"} <= {clip["id"] for clip in anim["scriptClips"]}
    assert line(cleared, f"{SID}__l_l2")["director"]["offscreen"] is True
    assert line(cleared, f"{SID}__l_l2")["director"]["scriptId"] == SID
    assert line(cleared, f"{SID}__l_l1")["addressee"] == "char_zhang"
    content = document(cleared)["content"]
    assert content["timeline"]["frameEnd"] == 287
    assert content["editorial"]["activeSequenceId"] == SID
    assert sequence(cleared, SID) == [(f"{SID}__c_wide", 0, 239), (f"{SID}__c_answer", 240, 287)]
    notes = {c["id"]: c["director"]["shot"] for c in content["editorial"]["sequences"][0]["clips"]}
    assert notes[f"{SID}__c_wide"] == {"size": "wide", "intent": "铁头刘 walks in"}
    assert body["owned"]["sequenceId"] == SID and body["skipped"] == [] and body["removed"] == []

    (stop,) = next(item for item in body["resolved"] if item["kind"] == "path")["waypoints"]
    assert abs(stop["x"] - 2) < 1e-9 and abs(stop["z"]) < 1e-9, stop
    assert set(stop["arrive"]) == {"seconds", "frame"} and stop["timed"] == "walking-speed"
    assert stop["arrive"]["frame"] == round(stop["arrive"]["seconds"] * 24)
    stored = anim["waypointPathClips"][0]["waypoints"][0]
    assert "target" not in stored and abs(stored["x"] - 2) < 1e-9, "stored waypoints are absolute (D-12)"


def test_reapplying_an_unchanged_script_writes_nothing(capsys, cleared, tmp_path):
    assert apply(capsys, tmp_path, cleared, SCENE_SCRIPT)[0] == 0
    before = state_bytes(cleared)
    code, body = apply(capsys, tmp_path, cleared, SCENE_SCRIPT)
    assert code == 0, body
    assert body["operationCount"] == 0 and body["written"] == [] and body["skipped"] == []
    assert state_bytes(cleared)["entities.json"] == before["entities.json"]
    assert state_bytes(cleared) == before


def test_a_changed_script_rewrites_only_what_changed(capsys, cleared, tmp_path):
    assert apply(capsys, tmp_path, cleared, SCENE_SCRIPT)[0] == 0
    before = versions(cleared)
    changed = copy.deepcopy(SCENE_SCRIPT)
    changed["script"] = [{**changed["script"][0], "text": "掌柜的，酒呢？"}]  # l1 edited, l2 dropped
    code, body = apply(capsys, tmp_path, cleared, changed)
    assert code == 0, body
    assert body["removed"] == [f"{SID}__l_l2"] and body["written"] == [f"{SID}__l_l1"]
    after = versions(cleared)
    assert line(cleared, f"{SID}__l_l1")["text"] == "掌柜的，酒呢？"
    assert line(cleared, f"{SID}__l_l2") is None
    assert after[f"{SID}__l_l1"] == before[f"{SID}__l_l1"] + 1
    for unchanged in (f"{SID}__p_char_liu", "director", "script_zhang_wipe", "script_liu_line"):
        assert after[unchanged] == before[unchanged], unchanged  # path, scene (cuts), untagged lines


def test_studio_edit_of_owned_cuts_is_kept_unless_forced(capsys, cleared, tmp_path):
    """D-14: the user trims the script's first cut in Studio; a re-apply keeps it, --force restores the script."""
    assert apply(capsys, tmp_path, cleared, SCENE_SCRIPT)[0] == 0

    def trim(doc):
        clips = doc["content"]["editorial"]["sequences"][0]["clips"]
        clips[0]["sourceFrameEnd"] = 199
        clips[1]["sourceFrameStart"] = 200

    studio_save(capsys, tmp_path, cleared, trim)
    trimmed = [(f"{SID}__c_wide", 0, 199), (f"{SID}__c_answer", 200, 287)]
    assert sequence(cleared, SID) == trimmed

    code, body = apply(capsys, tmp_path, cleared, SCENE_SCRIPT)
    assert code == 0, body
    assert [{k: item[k] for k in ("kind", "id")} for item in body["skipped"]] == [{"kind": "cuts", "id": SID}]
    assert body["skipped"][0]["reason"] == "edited-outside-script"
    assert sequence(cleared, SID) == trimmed

    code, body = apply(capsys, tmp_path, cleared, SCENE_SCRIPT, "--force")
    assert code == 0, body
    assert body["skipped"] == []
    assert sequence(cleared, SID) == [(f"{SID}__c_wide", 0, 239), (f"{SID}__c_answer", 240, 287)]


def test_a_path_the_script_does_not_own_is_a_conflict(capsys, scene, tmp_path):
    before = state_bytes(scene)
    code, body = apply(capsys, tmp_path, scene, SCENE_SCRIPT)
    assert (code, body["code"]) == (1, "DIRECTOR_SCRIPT_CONFLICT"), body
    assert state_bytes(scene) == before


def _many_lines() -> list[dict]:
    """70 lines in frames 240..719, 18/18/17/17 per (character, kind) lane, 20 frames each, 4 frames apart."""
    lanes = [("铁头刘", "action", 18), ("铁头刘", "dialogue", 18), ("掌柜", "action", 17), ("掌柜", "dialogue", 17)]
    lines = []
    for lane, (character, kind, count) in enumerate(lanes):
        for k in range(count):
            start = 240 + k * 24
            lines.append({"id": f"m{lane}_{k}", "character": character, "kind": kind, "text": f"第{k + 1}句",
                          "start": f"{start}f", "end": f"{start + 19}f"})
    return lines


def test_a_large_script_commits_in_one_chunked_batch(capsys, scene, tmp_path):
    script = {"scriptId": "big", "duration": 30, "script": _many_lines()}
    assert len(script["script"]) == 70
    before = state_bytes(scene)
    code, body = apply(capsys, tmp_path, scene, script, "--dry-run")
    assert code == 0, body
    assert body["dryRun"] is True and body["operationCount"] > MAX_BATCH_OPERATIONS
    assert state_bytes(scene) == before

    code, body = apply(capsys, tmp_path, scene, script)
    assert code == 0, body
    assert body["operationCount"] > MAX_BATCH_OPERATIONS and body["chunks"] >= 2
    assert len(body["batchIds"]) == body["chunks"]
    stored = {clip["id"] for clip in animation(scene)["scriptClips"]}
    assert {f"big__l_{item['id']}" for item in script["script"]} <= stored
    assert document(scene)["content"]["timeline"]["frameEnd"] == 719


def test_a_line_dropped_then_added_back_is_recreated(capsys, scene, tmp_path):
    """B1: scene-script ids are deterministic, so re-adding a dropped line recreates its tombstoned id."""
    code, body = apply(capsys, tmp_path, scene, script_of("l1", "l2"))
    assert code == 0, body
    code, body = apply(capsys, tmp_path, scene, script_of("l1"))
    assert code == 0, body
    assert body["removed"] == [f"{SID}__l_l2"]
    code, body = apply(capsys, tmp_path, scene, script_of("l1", "l2"))
    assert code == 0, body
    assert body["recreated"] == [f"{SID}__l_l2"] and body["strictVersions"] is False
    assert line(scene, f"{SID}__l_l2")["text"] == "稍等。"


def test_a_line_deleted_in_studio_stays_deleted_unless_forced(capsys, scene, tmp_path):
    """B1/D-14: the user deleted the owned line in Studio; re-apply keeps it deleted, --force brings it back."""
    assert apply(capsys, tmp_path, scene, script_of("l1", "l2"))[0] == 0
    gone = f"{SID}__l_l1"

    def delete(doc):
        anim = doc["content"]["timeline"]["animation"]
        anim["scriptClips"] = [clip for clip in anim["scriptClips"] if clip["id"] != gone]

    studio_save(capsys, tmp_path, scene, delete)
    assert line(scene, gone) is None

    code, body = apply(capsys, tmp_path, scene, script_of("l1", "l2"))
    assert code == 0, body
    assert body["skipped"] == [{"kind": "line", "id": gone, "reason": "deleted-in-studio"}]
    assert body["operationCount"] == 0 and line(scene, gone) is None

    code, body = apply(capsys, tmp_path, scene, script_of("l1", "l2"), "--force")
    assert code == 0, body
    assert body["recreated"] == [gone] and body["skipped"] == []
    assert line(scene, gone)["text"] == "酒！"


def test_a_script_whose_cuts_leave_a_gap_is_refused(capsys, scene, tmp_path):
    script = {"scriptId": SID, "cuts": [{"camera": "主相机", "start": 0, "end": 2},
                                        {"camera": "主相机", "start": 3}]}
    before = state_bytes(scene)
    code, body = apply(capsys, tmp_path, scene, script)
    assert (code, body["code"]) == (2, "DIRECTOR_STRUCTURE_INVALID"), body
    issues = body["details"]["issues"]
    assert "CUT_GAP" in {issue["code"] for issue in issues}
    assert all(issue["message"] and issue["hint"] for issue in issues)
    assert state_bytes(scene) == before


def test_expected_scene_sequence_in_the_script_is_checked(capsys, scene, tmp_path):
    sequence_now = open_project(scene).store.scene_sequence
    code, body = apply(capsys, tmp_path, scene, script_of("l1", expectedSceneSequence=sequence_now + 1))
    assert (code, body["code"]) == (1, "SCENE_SEQUENCE_CONFLICT"), body
    code, body = apply(capsys, tmp_path, scene, script_of("l1", expectedSceneSequence=sequence_now))
    assert code == 0, body


# ---------------------------------------------------------------- director lint (AGNT-02, CHK-01)

def lint_project(tmp_path, name: str) -> Path:
    root = tmp_path / name.removesuffix(".json")
    init_project(root)
    adopt_edit(root, {"document": json.loads((FIXTURES / name).read_text(encoding="utf-8"))})
    return root


def test_lint_reports_every_check_with_hints(capsys, tmp_path):
    root = lint_project(tmp_path, "director-lint-scene.json")
    code, body = run(capsys, "director", "lint", root)
    assert code == 0, body
    assert {"ok", "errorCount", "warningCount", "issues", "coverage", "measured"} <= set(body)
    found = {issue["code"] for issue in body["issues"]}
    assert {"PATH_THROUGH_OBSTACLE", "CHARACTER_COLLISION", "AXIS_CROSSED", "PATH_LEG_SPEED_FAST"} <= found, found
    assert found & {"SPEAKER_NOT_VISIBLE", "SPEAKER_OCCLUDED"}, found
    assert all(issue["message"] and issue["hint"] and issue["severity"] in ("error", "warning")
               for issue in body["issues"])
    assert body["errorCount"] + body["warningCount"] == len(body["issues"])
    assert "prop_jar" in body["coverage"]["unmeasured"] and body["measured"] == []
    assert body["coverage"]["sampledFrames"] > 0 and "axis-180" in body["coverage"]["checks"]


def test_lint_of_the_shared_fixture_is_ok(capsys, scene):
    code, body = run(capsys, "director", "lint", scene)
    assert code == 0, body
    assert body["ok"] is True and body["errorCount"] == 0, body["issues"]


def test_lint_reports_camera_codes(capsys, monkeypatch, scene, tmp_path):
    """03.1 CAM-03: a compiled move whose cut Studio retimed is CAMERA_MOVE_OUT_OF_SYNC; camera checks in coverage."""
    code, body = run(capsys, "director", "cuts", scene, "-", stdin=json.dumps({"cuts": [{"camera": "主相机", "start": 0}]}),
                     monkeypatch=monkeypatch)
    assert code == 0, body
    code, body = run(capsys, "director", "cut", scene, "--camera", "主相机", "--start", "2", "--end", "3", "--size", "medium")
    assert code == 0, body
    code, body = run(capsys, "director", "cut", scene, "--id", "cut_2", "--move", "push-in")
    assert code == 0 and "cut_2__move" in body["written"], body
    code, body = run(capsys, "director", "lint", scene)
    assert code == 0, body
    assert not [i for i in body["issues"] if i["code"] == "CAMERA_MOVE_OUT_OF_SYNC"], body["issues"]

    def retime(doc: dict) -> None:
        editorial = doc["content"]["editorial"]
        seq = next(s for s in editorial["sequences"] if s["id"] == editorial["activeSequenceId"])
        cuts = {c["id"]: c for c in seq["clips"]}
        cuts["cut_2"]["sourceFrameEnd"] = 59
        cuts["cut_1_r"]["sourceFrameStart"] = 60

    studio_save(capsys, tmp_path, scene, retime)
    code, body = run(capsys, "director", "lint", scene)
    assert code == 0, body
    stale = [i for i in body["issues"] if i["code"] == "CAMERA_MOVE_OUT_OF_SYNC"]
    assert [(i["clipId"], i["nodeId"], i["detail"], i["severity"]) for i in stale] == [
        ("cut_2__move", "camera_1", "range", "warning")], body["issues"]
    assert (stale[0]["frameStart"], stale[0]["frameEnd"]) == (48, 59)
    assert stale[0]["message"] and "director move-sync" in stale[0]["hint"]
    assert body["coverage"]["checks"][-2:] == ["camera-move", "camera-placement"]
    assert body["ok"] is True


def test_lint_reports_a_cut_gap_as_an_error_but_exits_0(capsys, scene, tmp_path):
    stored = copy.deepcopy(open_project(scene).store.entities["director"].state)
    stored["content"]["editorial"] = {"version": 1, "activeSequenceId": "s", "sequences": [{"id": "s", "clips": [
        {"id": "a", "cameraNodeId": "camera_1", "sourceFrameStart": 0, "sourceFrameEnd": 99},
        {"id": "b", "cameraNodeId": "camera_1", "sourceFrameStart": 120, "sourceFrameEnd": 239}]}]}
    ops = write_json(tmp_path / "ops.json", {"operations": [
        {"operationId": new_scene_operation_id("t"), "entityId": "director", "kind": "director.scene.set",
         "payload": {"scene": stored}}]})
    code, body = run(capsys, "document", "apply", scene, ops)
    assert code == 0, body
    code, body = run(capsys, "director", "lint", scene)
    assert code == 0, body
    assert body["ok"] is False and body["errorCount"] >= 1
    assert "CUT_GAP" in {issue["code"] for issue in body["issues"] if issue["severity"] == "error"}


def test_lint_measure_measures_unmeasured_props(capsys, monkeypatch, tmp_path):
    root = lint_project(tmp_path, "director-lint-scene.json")
    jar = next(node for node in document(root)["content"]["nodes"] if node["id"] == "prop_jar")
    x, z = jar["transform"]["position"]["x"], jar["transform"]["position"]["z"]
    bounds = {"min": {"x": x - 0.3, "y": 0, "z": z - 0.3}, "max": {"x": x + 0.3, "y": 0.8, "z": z + 0.3}}
    calls = fake_chromium(monkeypatch, {"inspect-nodes": lambda body: {
        "ok": True, "warnings": [], "blockedRequests": [],
        "nodes": [{"nodeId": node_id, "type": "prop", "status": "measured", "bounds": bounds}
                  for node_id in body["nodeIds"]]}})
    code, body = run(capsys, "director", "lint", root, "--measure")
    assert code == 0, body
    assert body["measured"] == ["prop_jar"] and body["coverage"]["unmeasured"] == []
    (call,) = calls
    assert call[0] == "inspect-nodes" and call[1]["nodeIds"] == ["prop_jar"] and call[1]["frames"] == [0]


def test_lint_without_unmeasured_props_does_not_start_chromium(capsys, monkeypatch, scene):
    calls = fake_chromium(monkeypatch, {"inspect-nodes": lambda body: pytest.fail("no props to measure")})
    code, body = run(capsys, "director", "lint", scene, "--measure")
    assert code == 0 and body["measured"] == [] and calls == []


def test_lint_reports_dangling_references_from_the_store(capsys, scene):
    project = open_project(scene)
    clip = copy.deepcopy(line(scene, "script_liu_line"))
    clip["addressee"] = "ghost"
    project.store.apply([{"operationId": "dangle", "kind": "director.clip.upsert", "entityId": clip["id"],
                          "payload": {"clipKind": "script", "clip": clip}}], strict_versions=False, batch_id="test")
    commit(project)
    code, body = run(capsys, "director", "lint", scene)
    assert code == 0, body
    dangling = [issue for issue in body["issues"] if issue["code"] == "DANGLING_REFERENCE"]
    assert dangling == [{"code": "DANGLING_REFERENCE", "severity": "error", "clipId": "script_liu_line",
                         "nodeId": "ghost", "detail": dangling[0]["detail"], "message": dangling[0]["message"],
                         "hint": "remove the reference or restore the node"}]
    assert "addressee" in dangling[0]["detail"] and "ghost" in dangling[0]["message"]
    assert body["ok"] is False and body["errorCount"] >= 1
