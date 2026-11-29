"""director group: targeted path, line, cut, timeline and show commands against real Node staging."""
from __future__ import annotations

import copy
import io
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from topview_3d_cli import local_cli, local_director
from topview_3d_cli.chunked_apply import apply_operations_chunked
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import adopt_edit, apply_operations, init_project, open_project
from topview_3d_cli.renderer import director_cli
from topview_3d_cli.runtime import runtime
from topview_3d_cli.tests.test_local_cli import state_bytes

FIXTURES = Path(__file__).resolve().parents[1] / "contracts" / "director-v1" / "fixtures"
BOX = {"kind": "BoxGeometry", "parameters": {"width": 1, "height": 1, "depth": 1}}
LIU_PATH = {"character": "铁头刘", "start": 0.5, "waypoints": [
    {"x": -1, "z": 2, "at": 2},
    {"target": {"relation": "front", "of": "掌柜", "distance": 1}, "at": "84f", "wait": 1, "facing": "掌柜"},
]}
# Fixture lanes: 掌柜 dialogue [120,167]; 7.5-9 s = [180,215] is free.
ZHANG_LINE = ("--character", "掌柜", "--kind", "dialogue", "--text", "客官里边请", "--start", "7.5", "--end", "9")


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")


def fixture() -> dict:
    return json.loads((FIXTURES / "director-scene.json").read_text(encoding="utf-8"))


@pytest.fixture
def scene(tmp_path):
    """A project holding the shared Phase 2 fixture (铁头刘, 掌柜, 主相机, four script lines, wpath_liu)."""
    root = tmp_path / "scene"
    init_project(root)
    adopt_edit(root, {"document": fixture()})
    return root


def run(capsys, *argv, stdin: str | None = None, monkeypatch=None):
    if stdin is not None:
        monkeypatch.setattr(sys, "stdin", io.StringIO(stdin))
    code = local_cli.main([str(item) for item in argv])
    captured = capsys.readouterr()
    return code, json.loads(captured.out or captured.err)


def write_json(path: Path, value) -> Path:
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    return path


def document(root: Path) -> dict:
    return open_project(root).store.assemble()["document"]


def animation(root: Path) -> dict:
    return document(root)["content"]["timeline"]["animation"]


def path_of(root: Path, character_id: str) -> dict | None:
    return next((clip for clip in animation(root).get("waypointPathClips", [])
                 if clip["target"]["nodeId"] == character_id), None)


def line(root: Path, clip_id: str) -> dict | None:
    return next((clip for clip in animation(root).get("scriptClips", []) if clip["id"] == clip_id), None)


def active_cuts(root: Path) -> list[tuple]:
    editorial = document(root)["content"].get("editorial") or {}
    sequence = next(s for s in editorial["sequences"] if s["id"] == editorial["activeSequenceId"])
    return [(c["id"], c["cameraNodeId"], c["sourceFrameStart"], c["sourceFrameEnd"]) for c in sequence["clips"]]


def cut_notes(root: Path) -> dict[str, dict]:
    editorial = document(root)["content"]["editorial"]
    sequence = next(s for s in editorial["sequences"] if s["id"] == editorial["activeSequenceId"])
    return {c["id"]: (c.get("director") or {}).get("shot") for c in sequence["clips"]}


def codes(warnings: list[dict]) -> set[str]:
    return {warning.get("code") for warning in warnings}


def add_close_camera(capsys, root: Path, tmp_path: Path) -> None:
    spec = write_json(tmp_path / "camera.json", {"changes": [
        {"action": "add_camera", "nodeId": "cam_cu_zhang", "presetId": "front-close", "subjectNodeId": "char_zhang",
         "name": "掌柜特写"}]})
    code, body = run(capsys, "node", "batch", root, spec)
    assert code == 0, body


TWO_CUTS = {"cuts": [{"camera": "主相机", "start": 0, "shot": {"size": "wide"}},
                     {"camera": "掌柜特写", "start": 5, "shot": {"size": "close", "move": "static", "intent": "掌柜 answers"}}]}


# ---------------------------------------------------------------- paths (PATH-01, PATH-07, D-03)

def test_path_relative_target_resolves_in_seconds_and_frames(capsys, scene, tmp_path):
    code, body = run(capsys, "director", "path", scene, write_json(tmp_path / "path.json", LIU_PATH))
    assert code == 0, body
    assert body["written"] == ["wpath_liu"] and body["strictVersions"] is True
    resolved = body["resolved"][0]
    assert resolved["kind"] == "path" and resolved["start"] == {"seconds": 0.5, "frame": 12}
    assert resolved["waypoints"][1]["arrive"] == {"seconds": 3.5, "frame": 84}
    assert resolved["waypoints"][1]["depart"] == {"seconds": 4.5, "frame": 108}
    assert resolved["waypoints"][1]["target"]["distanceFrom"] == "centre"
    assert resolved["waypoints"][1]["target"]["targetNodeId"] == "char_zhang"

    code, got = run(capsys, "document", "get", scene)
    assert code == 0, got
    stored = next(c for c in got["document"]["content"]["timeline"]["animation"]["waypointPathClips"]
                  if c["target"]["nodeId"] == "char_liu")
    second = stored["waypoints"][1]
    assert second["frame"] == 84 and abs(second["x"] - 2) < 1e-9 and abs(second["z"]) < 1e-9
    assert "target" not in second, "stored waypoints are absolute (D-12)"


def test_path_without_times_walks_and_reads_stdin(capsys, monkeypatch, scene):
    spec = {"character": "铁头刘", "waypoints": [{"target": {"relation": "front", "of": "掌柜"}, "facing": "掌柜"}]}
    code, body = run(capsys, "director", "path", scene, "-", stdin=json.dumps(spec), monkeypatch=monkeypatch)
    assert code == 0, body
    waypoint = body["resolved"][0]["waypoints"][0]
    assert waypoint["timed"] == "walking-speed"
    # 5 m at 1.4 m/s: the leg average is the default walk and never warns.
    assert abs(body["resolved"][0]["legs"][0]["metresPerSecond"] - 1.4) < 0.05
    assert not codes(body["warnings"]) & {"PATH_LEG_SPEED_FAST", "PATH_LEG_SPEED_IMPLAUSIBLE"}


def test_path_speed_warnings_do_not_block_the_write(capsys, scene, tmp_path):
    fast = {"character": "掌柜", "waypoints": [{"x": 3, "z": -6, "at": 2}]}  # 6 m in 2 s
    code, body = run(capsys, "director", "path", scene, write_json(tmp_path / "fast.json", fast))
    assert code == 0, body
    assert "PATH_LEG_SPEED_FAST" in codes(body["warnings"])
    assert body["resolved"][0]["legs"][0]["metresPerSecond"] == 3
    assert path_of(scene, "char_zhang") is not None

    wild = {"character": "掌柜", "waypoints": [{"x": 3, "z": -14, "at": 2}]}  # 14 m in 2 s
    code, body = run(capsys, "director", "path", scene, write_json(tmp_path / "wild.json", wild))
    assert code == 0, body
    assert "PATH_LEG_SPEED_IMPLAUSIBLE" in codes(body["warnings"])
    assert path_of(scene, "char_zhang")["waypoints"][0]["z"] == -14


def test_unknown_and_ambiguous_targets_write_nothing(capsys, scene, tmp_path):
    before = state_bytes(scene)
    code, body = run(capsys, "director", "path", scene,
                     write_json(tmp_path / "x.json", {**LIU_PATH, "character": "王五"}))
    assert (code, body["code"]) == (2, "DIRECTOR_TARGET_NOT_FOUND"), body
    assert state_bytes(scene) == before

    sign = write_json(tmp_path / "sign.json", {"changes": [
        {"action": "add_primitive", "nodeId": "sign", "name": "掌柜", "primitive": BOX,
         "position": {"x": 0, "y": 0.5, "z": -3}}]})
    assert run(capsys, "node", "batch", scene, sign)[0] == 0
    before = state_bytes(scene)
    code, body = run(capsys, "director", "path", scene, write_json(tmp_path / "amb.json", LIU_PATH))
    assert (code, body["code"]) == (2, "DIRECTOR_TARGET_AMBIGUOUS"), body
    assert {"char_zhang", "sign"} <= {c.get("id") for c in body["details"]["candidates"]}
    assert state_bytes(scene) == before


def test_off_ground_character_warns_on_write(capsys, tmp_path):
    doc = fixture()
    liu = next(node for node in doc["content"]["nodes"] if node["id"] == "char_liu")
    liu["transform"]["position"]["y"] = 0.3
    root = tmp_path / "floating"
    init_project(root)
    adopt_edit(root, {"document": doc})
    code, body = run(capsys, "director", "path", root, write_json(tmp_path / "path.json", LIU_PATH))
    assert code == 0, body
    assert "PATH_CHARACTER_OFF_GROUND" in codes(body["warnings"]), body["warnings"]


# ---------------------------------------------------------------- cuts (SHOT-01, SHOT-02, SHOT-05)

def test_cuts_on_named_cameras_carry_shot_notes(capsys, scene, tmp_path):
    add_close_camera(capsys, scene, tmp_path)
    code, body = run(capsys, "director", "timeline", scene, "--duration", "10")
    assert code == 0, body
    code, body = run(capsys, "director", "cuts", scene, write_json(tmp_path / "cuts.json", TWO_CUTS))
    assert code == 0, body
    cuts = active_cuts(scene)
    assert [(camera, start, end) for _, camera, start, end in cuts] == [
        ("camera_1", 0, 119), ("cam_cu_zhang", 120, 239)]
    notes = list(cut_notes(scene).values())
    assert notes == [{"size": "wide"}, {"size": "close", "move": "static", "intent": "掌柜 answers"}]
    resolved = [item for item in body["resolved"] if item["kind"] == "cut"]
    assert resolved[1]["range"]["start"] == {"seconds": 5, "frame": 120}


def test_shot_notes_survive_document_get_three_way_adopt_and_show(capsys, scene, tmp_path):
    add_close_camera(capsys, scene, tmp_path)
    assert run(capsys, "director", "cuts", scene, write_json(tmp_path / "cuts.json", TWO_CUTS))[0] == 0
    code, read = run(capsys, "document", "get", scene)
    assert code == 0, read
    sequence = read["document"]["content"]["editorial"]["sequences"][0]
    assert [c["director"]["shot"]["size"] for c in sequence["clips"]] == ["wide", "close"]

    studio = copy.deepcopy(read["document"])  # an unrelated Studio edit: 铁头刘 moves
    next(n for n in studio["content"]["nodes"] if n["id"] == "char_liu")["transform"]["position"]["x"] = -2.5
    adopted = adopt_edit(scene, {"document": studio, "fcurves": read["fcurves"],
                                 "base": {"document": read["document"], "fcurves": read["fcurves"]},
                                 "baseSequence": read["sceneSequence"]})
    assert adopted["adopted"] is True
    assert list(cut_notes(scene).values()) == [
        {"size": "wide"}, {"size": "close", "move": "static", "intent": "掌柜 answers"}]

    code, shown = run(capsys, "director", "show", scene)
    assert code == 0, shown
    assert [cut["shot"] for cut in shown["cuts"]["list"]] == list(cut_notes(scene).values())
    assert shown["cuts"]["list"][1]["cameraName"] == "掌柜特写"


def test_cut_refusals(capsys, scene, tmp_path):
    before = state_bytes(scene)
    gap = {"cuts": [{"camera": "主相机", "start": 0, "end": 4}, {"camera": "主相机", "start": 5}]}
    code, body = run(capsys, "director", "cuts", scene, write_json(tmp_path / "gap.json", gap))
    assert (code, body["code"]) == (2, "DIRECTOR_STRUCTURE_INVALID"), body
    issue = body["details"]["issues"][0]
    assert issue["code"] == "CUT_GAP" and issue["message"] and issue["hint"]
    assert state_bytes(scene) == before

    code, body = run(capsys, "director", "cuts", scene,
                     write_json(tmp_path / "liu.json", {"cuts": [{"camera": "铁头刘", "start": 0}]}))
    assert (code, body["code"]) == (2, "DIRECTOR_TARGET_NOT_FOUND"), body
    code, body = run(capsys, "director", "cut", scene, "--camera", "主相机", "--start", "0", "--size", "huge")
    assert (code, body["code"]) == (2, "USAGE_INVALID"), body
    assert state_bytes(scene) == before

    # A gap that is already stored (written with document apply) does not block unrelated director writes.
    editorial = {"version": 1, "activeSequenceId": "seq_gap", "sequences": [{"id": "seq_gap", "name": "gap", "clips": [
        {"id": "g1", "cameraNodeId": "camera_1", "sourceFrameStart": 0, "sourceFrameEnd": 50},
        {"id": "g2", "cameraNodeId": "camera_1", "sourceFrameStart": 100, "sourceFrameEnd": 239}]}]}
    ops = write_json(tmp_path / "ops.json", [{"kind": "director.scene.set", "entityId": "director",
                                              "payload": {"scene": {"content": {"editorial": editorial}}}}])
    assert run(capsys, "document", "apply", scene, ops)[0] == 0
    code, body = run(capsys, "director", "line", scene, *ZHANG_LINE)
    assert code == 0, body


def test_cut_split_note_change_and_remove(capsys, monkeypatch, scene):
    code, body = run(capsys, "director", "cuts", scene, "-", stdin=json.dumps({"cuts": [{"camera": "主相机", "start": 0}]}),
                     monkeypatch=monkeypatch)
    assert code == 0, body
    assert active_cuts(scene) == [("cut_1", "camera_1", 0, 239)]

    code, body = run(capsys, "director", "cut", scene, "--camera", "主相机", "--start", "2", "--end", "3", "--size", "medium")
    assert code == 0, body
    assert active_cuts(scene) == [("cut_1", "camera_1", 0, 47), ("cut_2", "camera_1", 48, 71),
                                  ("cut_1_r", "camera_1", 72, 239)]
    assert cut_notes(scene)["cut_2"] == {"size": "medium"}

    # 03.1: the push-in compiles (subject-less size-step dolly on the unframed camera): cut + new move clip
    code, body = run(capsys, "director", "cut", scene, "--id", "cut_2", "--move", "push-in")
    assert code == 0, body
    # D-18: the derived hold over cut_1_r counts as an operation, never as written
    assert body["written"] == ["cut_2", "cut_2__move"] and body["operationCount"] == 3
    assert body["holds"] == {"written": ["cut_2__hold"], "removed": []}
    assert cut_notes(scene)["cut_2"] == {"size": "medium", "move": "push-in"}
    assert active_cuts(scene)[1] == ("cut_2", "camera_1", 48, 71)
    moves = [(c["id"], c["target"]["nodeId"], c["frameStart"], c["frameEnd"]) for c in animation(scene)["cameraMotionClips"]]
    assert moves == [("cut_2__move", "camera_1", 48, 71), ("cut_2__hold", "camera_1", 72, 239)]

    code, body = run(capsys, "director", "cut-remove", scene, "cut_2")
    assert code == 0, body
    assert active_cuts(scene) == [("cut_1", "camera_1", 0, 71), ("cut_1_r", "camera_1", 72, 239)]
    assert animation(scene)["cameraMotionClips"] == []

    before = state_bytes(scene)
    code, body = run(capsys, "director", "cut-remove", scene, "cut_9")
    assert (code, body["code"]) == (2, "DIRECTOR_CUT_NOT_FOUND"), body
    assert state_bytes(scene) == before


# ---------------------------------------------------------------- script lines (SCRP-01, D-15)

def test_line_offscreen_overlap_and_remove(capsys, scene):
    code, body = run(capsys, "director", "line", scene, *ZHANG_LINE, "--to", "铁头刘", "--offscreen", "--tone", "热情")
    assert code == 0, body
    assert body["written"] == ["line_1"]
    stored = line(scene, "line_1")
    assert (stored["frameStart"], stored["frameEnd"], stored["kind"]) == (180, 215, "dialogue")
    assert stored["addressee"] == "char_liu" and stored["director"]["offscreen"] is True
    assert stored["tone"] == "热情" and stored["text"] == "客官里边请"
    assert body["resolved"][0]["range"]["start"] == {"seconds": 7.5, "frame": 180}

    before = state_bytes(scene)
    code, body = run(capsys, "director", "line", scene, "--character", "掌柜", "--kind", "dialogue", "--text", "嗯",
                     "--start", "5.5", "--end", "6")
    assert (code, body["code"]) == (2, "DIRECTOR_STRUCTURE_INVALID"), body
    assert body["details"]["issues"][0]["code"] == "SCRIPT_LANE_OVERLAP"
    assert state_bytes(scene) == before

    code, body = run(capsys, "director", "line-remove", scene, "line_1")
    assert code == 0, body
    assert line(scene, "line_1") is None
    code, body = run(capsys, "director", "line-remove", scene, "line_404")
    assert (code, body["code"]) == (2, "DIRECTOR_LINE_NOT_FOUND"), body


def test_timeline_duration_and_shrink_refusal(capsys, scene):
    code, body = run(capsys, "director", "timeline", scene, "--duration", "12")
    assert code == 0, body
    assert document(scene)["content"]["timeline"]["frameEnd"] == 287
    code, body = run(capsys, "director", "timeline", scene, "--duration", "10")
    assert code == 0, body
    assert document(scene)["content"]["timeline"]["frameEnd"] == 239
    assert body["resolved"][0]["end"] == {"seconds": 9.9583, "frame": 239}

    before = state_bytes(scene)
    code, body = run(capsys, "director", "timeline", scene, "--duration", "5")
    assert (code, body["code"]) == (2, "DIRECTOR_STRUCTURE_INVALID"), body
    assert "SCRIPT_OUT_OF_RANGE" in {issue["code"] for issue in body["details"]["issues"]}
    assert state_bytes(scene) == before


def test_dry_run_writes_nothing_and_an_identical_repeat_is_a_no_op(capsys, scene):
    before = state_bytes(scene)
    code, body = run(capsys, "director", "line", scene, *ZHANG_LINE, "--dry-run")
    assert code == 0, body
    assert body["dryRun"] is True and body["operationCount"] == 1
    assert state_bytes(scene) == before

    code, first = run(capsys, "director", "line", scene, *ZHANG_LINE, "--id", "l_repeat")
    assert code == 0 and first["operationCount"] == 1, first
    after = state_bytes(scene)
    code, again = run(capsys, "director", "line", scene, *ZHANG_LINE, "--id", "l_repeat")
    assert code == 0, again
    assert again["operationCount"] == 0 and again["sceneSequence"] == first["sceneSequence"]
    assert state_bytes(scene) == after


def test_expected_sequence_mismatch_is_refused(capsys, scene, tmp_path):
    sequence = open_project(scene).store.scene_sequence
    before = state_bytes(scene)
    code, body = run(capsys, "director", "line", scene, *ZHANG_LINE, "--expected-sequence", sequence - 1)
    assert (code, body["code"]) == (1, "SCENE_SEQUENCE_CONFLICT"), body
    assert body["details"] == {"expected": sequence - 1, "current": sequence}
    code, body = run(capsys, "director", "path", scene,
                     write_json(tmp_path / "p.json", {**LIU_PATH, "expectedSceneSequence": sequence + 3}))
    assert (code, body["code"]) == (1, "SCENE_SEQUENCE_CONFLICT"), body
    assert state_bytes(scene) == before
    code, body = run(capsys, "director", "line", scene, *ZHANG_LINE, "--expected-sequence", sequence)
    assert code == 0, body


# ---------------------------------------------------------------- tombstones (checker B1)

def test_removed_line_ids_are_skipped_then_recreated_explicitly(capsys, scene):
    code, body = run(capsys, "director", "line", scene, *ZHANG_LINE)
    assert code == 0 and body["written"] == ["line_1"], body
    assert run(capsys, "director", "line-remove", scene, "line_1")[0] == 0

    code, body = run(capsys, "director", "line", scene, *ZHANG_LINE)
    assert code == 0, body
    assert body["written"] == ["line_2"] and body["strictVersions"] is True
    assert run(capsys, "director", "line-remove", scene, "line_2")[0] == 0

    code, body = run(capsys, "director", "line", scene, *ZHANG_LINE, "--id", "line_1")
    assert code == 0, body
    assert body["written"] == ["line_1"] and body["strictVersions"] is False
    assert line(scene, "line_1")["frameStart"] == 180


def test_cleared_paths_get_fresh_ids(capsys, scene, tmp_path):
    spec = write_json(tmp_path / "path.json", LIU_PATH)
    assert run(capsys, "director", "path-clear", scene, "铁头刘")[0] == 0
    assert path_of(scene, "char_liu") is None
    code, body = run(capsys, "director", "path", scene, spec)
    assert code == 0 and body["written"] == ["wpath_char_liu"], body
    assert run(capsys, "director", "path-clear", scene, "铁头刘")[0] == 0
    code, body = run(capsys, "director", "path", scene, spec)
    assert code == 0 and body["written"] == ["wpath_char_liu_2"], body
    assert path_of(scene, "char_liu")["id"] == "wpath_char_liu_2"
    code, body = run(capsys, "director", "path-clear", scene, "掌柜")
    assert (code, body["code"]) == (2, "DIRECTOR_PATH_NOT_FOUND"), body


def _competing_write(monkeypatch, root: Path, clip_id: str, text: str) -> None:
    """After the real Node staging, commit a Studio-style change to ``clip_id`` before the CLI writes."""

    def staged_then_raced(command, body=None):
        answer = director_cli(command, body)
        if body and body.get("command") == "edit":
            clip = copy.deepcopy(line(root, clip_id))
            clip["text"] = text
            apply_operations(root, [{"operationId": f"race_{clip_id}", "kind": "director.clip.upsert",
                                     "entityId": clip_id, "payload": {"clipKind": "script", "clip": clip}}],
                             batch_id="studio")
        return answer

    monkeypatch.setattr(local_director, "director_cli", staged_then_raced)


def test_a_save_between_staging_and_write_conflicts(capsys, monkeypatch, scene):
    _competing_write(monkeypatch, scene, "script_liu_line", "Studio 改的词")
    code, body = run(capsys, "director", "line", scene, "--id", "script_liu_line", "--character", "铁头刘",
                     "--kind", "dialogue", "--text", "代理的词", "--start", "3.5", "--end", "4.5")
    assert (code, body["code"]) == (1, "ENTITY_VERSION_CONFLICT"), body
    assert line(scene, "script_liu_line")["text"] == "Studio 改的词"


def test_a_recreating_write_still_checks_the_versions_it_read(monkeypatch, scene):
    assert local_director.director_write(scene, [{"op": "line", "id": "line_1", "character": "掌柜",
                                                  "kind": "dialogue", "text": "a", "start": 7.5, "end": 9}],
                                         dry_run=False)["written"] == ["line_1"]
    local_director.director_write(scene, [{"op": "line-remove", "id": "line_1"}], dry_run=False)
    _competing_write(monkeypatch, scene, "script_liu_line", "Studio 改的词")
    edits = [{"op": "line", "id": "line_1", "character": "掌柜", "kind": "dialogue", "text": "b", "start": 7.5, "end": 9},
             {"op": "line", "id": "script_liu_line", "character": "铁头刘", "kind": "dialogue", "text": "代理的词",
              "start": 3.5, "end": 4.5}]
    with pytest.raises(LocalProjectError) as caught:
        local_director.director_write(scene, edits, dry_run=False)
    assert caught.value.code == "ENTITY_VERSION_CONFLICT"
    assert line(scene, "line_1") is None
    assert line(scene, "script_liu_line")["text"] == "Studio 改的词"


def test_chunked_apply_recreates_a_tombstone_only_when_not_strict(scene):
    clip = copy.deepcopy(line(scene, "script_liu_line"))
    apply_operations(scene, [{"operationId": "del_liu_line", "kind": "director.clip.delete",
                              "entityId": "script_liu_line", "payload": {}}], batch_id="cli_test")
    upsert = [{"operationId": "re_liu_line", "kind": "director.clip.upsert", "entityId": "script_liu_line",
               "expectedEntityVersion": None, "payload": {"clipKind": "script", "clip": clip}}]
    with pytest.raises(LocalProjectError) as caught:
        apply_operations_chunked(scene, copy.deepcopy(upsert), batch_id="re_strict", dry_run=False)
    assert caught.value.code == "ENTITY_DELETED"
    result = apply_operations_chunked(scene, upsert, batch_id="re_loose", dry_run=False, strict=False)
    assert result["strictVersions"] is False and result["operationCount"] == 1
    assert line(scene, "script_liu_line") == clip


def test_deleted_refs_name_who_deleted(scene):
    apply_operations(scene, [{"operationId": "d1", "kind": "director.clip.delete", "entityId": "script_liu_line",
                              "payload": {}}], batch_id="studio")
    apply_operations(scene, [{"operationId": "d2", "kind": "director.clip.delete", "entityId": "script_liu_walk",
                              "payload": {}}], batch_id="director_x")
    refs = local_director._deleted_refs(open_project(scene).store)
    # Node tombstones count too (03.1-08): the fixture adopt replaced the init camera cam-main in a Studio batch.
    assert {ref["id"]: ref["by"] for ref in refs} == {"script_liu_line": "studio", "script_liu_walk": "cli",
                                                      "cam-main": "studio"}


# ---------------------------------------------------------------- show

def test_show_runs_as_a_subprocess_with_chinese_names(scene):
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"}
    process = subprocess.run([sys.executable, "-m", "topview_3d_cli", "director", "show", str(scene)],
                             capture_output=True, env=env, check=False)
    stdout = process.stdout.decode("utf-8")
    assert process.returncode == 0, process.stderr.decode("utf-8")
    assert "掌柜" in stdout
    shown = json.loads(stdout)
    assert shown["ok"] is True and shown["fps"] == 24
    assert {c["name"] for c in shown["characters"]} == {"铁头刘", "掌柜"}
    assert shown["paths"][0]["waypoints"][1]["arrive"] == {"seconds": 3.5, "frame": 84}


# ---------------------------------------------------------------- identity colours (D-09, 05-07)

def node(root: Path, node_id: str) -> dict:
    return next(n for n in document(root)["content"]["nodes"] if n["id"] == node_id)


def colors(capsys, root: Path) -> dict[str, dict]:
    code, shown = run(capsys, "director", "show", root)
    assert code == 0, shown
    return {c["name"]: c["color"] for c in shown["characters"]}


def test_character_color_set_name_clear_and_show(capsys, scene):
    assert colors(capsys, scene) == {"铁头刘": {"hex": "#1F5FE0", "name": "blue", "source": "default"},
                                     "掌柜": {"hex": "#D92B2B", "name": "red", "source": "default"}}
    code, body = run(capsys, "director", "character", scene, "--node", "铁头刘", "--color", "green")
    assert code == 0 and body["operationCount"] == 1, body
    green = {"hex": "#1E9E46", "name": "green", "source": "set"}
    assert body["character"] == {"id": "char_liu", "name": "铁头刘", "color": green}
    assert colors(capsys, scene)["铁头刘"] == green
    assert node(scene, "char_liu")["director"]["color"] == {"hex": "#1E9E46", "name": "green"}

    code, body = run(capsys, "director", "character", scene, "--node", "char_liu", "--color", "#e0379b")
    assert code == 0, body
    assert body["character"]["color"] == {"hex": "#E0379B", "name": "pink", "source": "set"}

    code, body = run(capsys, "director", "character", scene, "--node", "铁头刘", "--clear-color")
    assert code == 0 and body["operationCount"] == 1, body
    assert body["character"]["color"] == {"hex": "#1F5FE0", "name": "blue", "source": "default"}
    assert colors(capsys, scene)["铁头刘"]["source"] == "default"
    assert "color" not in (node(scene, "char_liu").get("director") or {})


def test_character_color_refusals_and_dry_run(capsys, scene):
    before = state_bytes(scene)
    code, body = run(capsys, "director", "character", scene, "--node", "铁头刘", "--color", "orange")
    assert (code, body["code"]) == (2, "DIRECTOR_EDIT_INVALID"), body
    code, body = run(capsys, "director", "character", scene, "--node", "主相机", "--color", "blue")
    assert (code, body["code"]) == (2, "DIRECTOR_TARGET_NOT_FOUND"), body
    assert state_bytes(scene) == before

    sequence = open_project(scene).store.scene_sequence
    code, body = run(capsys, "director", "character", scene, "--node", "掌柜", "--color", "teal", "--dry-run")
    assert code == 0 and body["dryRun"] is True and body["operationCount"] == 1, body
    assert body["character"]["color"] == {"hex": "#0E8C7F", "name": "teal", "source": "set"}
    assert open_project(scene).store.scene_sequence == sequence
    assert state_bytes(scene) == before

    code, body = run(capsys, "director", "character", scene, "--node", "掌柜")
    assert code == 2 and body["code"] == "USAGE_INVALID", body


def test_show_lists_tombstones(capsys, scene, tmp_path):
    fresh = tmp_path / "fresh"
    init_project(fresh)
    code, shown = run(capsys, "director", "show", fresh)
    assert code == 0 and shown["deleted"] == [], shown
    code, shown = run(capsys, "director", "show", scene)
    assert {ref["id"]: ref["by"] for ref in shown["deleted"]} == {"cam-main": "studio"}
    code, body = run(capsys, "node", "delete", scene, "char_zhang")
    assert code == 0, body
    code, shown = run(capsys, "director", "show", scene)
    assert {"id": "char_zhang", "by": "cli"} in shown["deleted"]
    assert {c["name"] for c in shown["characters"]} == {"铁头刘"}


def test_script_cast_owns_colours_and_skips_edited_ones(capsys, scene, tmp_path):
    script = write_json(tmp_path / "cast.json", {"scriptId": "cast_s1", "cast": [
        {"character": "铁头刘", "color": "green"}, {"character": "掌柜", "color": "#F2C200"}]})
    code, body = run(capsys, "director", "apply", scene, script)
    assert code == 0, body
    assert body["owned"]["cast"] == ["char_liu", "char_zhang"]
    assert colors(capsys, scene) == {"铁头刘": {"hex": "#1E9E46", "name": "green", "source": "set"},
                                     "掌柜": {"hex": "#F2C200", "name": "yellow", "source": "set"}}

    assert run(capsys, "director", "character", scene, "--node", "铁头刘", "--color", "pink")[0] == 0
    code, body = run(capsys, "director", "apply", scene, script)
    assert code == 0, body
    assert body["skipped"] == [{"kind": "cast", "id": "char_liu", "reason": "edited-outside-script"}]
    assert colors(capsys, scene)["铁头刘"]["name"] == "pink"

    code, body = run(capsys, "director", "apply", scene, script, "--force")
    assert code == 0 and body["skipped"] == [], body
    assert colors(capsys, scene)["铁头刘"]["name"] == "green"


# ---------------------------------------------------------------- lock (05.1 D-04)

def with_set(doc: dict) -> dict:
    """The export fixture plus a set: group ``bench`` with primitives ``bench_a`` / ``bench_b`` under it."""
    nodes = doc["content"]["nodes"]
    counter = next(n for n in nodes if n["id"] == "counter")
    nodes.append({"id": "bench", "type": "group", "name": "bench", "visible": True, "locked": False,
                  "transform": copy.deepcopy(counter["transform"]),
                  "group": {"appearance": {"color": "#ccc"}, "kind": "table"}})
    for child in ("bench_a", "bench_b"):
        nodes.append({**copy.deepcopy(counter), "id": child, "name": child, "parentId": "bench"})
    return doc


@pytest.fixture
def set_scene(tmp_path):
    root = tmp_path / "set"
    init_project(root)
    adopt_edit(root, {"document": with_set(json.loads((FIXTURES / "director-export-scene.json").read_text(encoding="utf-8")))})
    # the fixture's move clips are not synced yet; settle them so a lock write counts only its own operations
    local_director.director_write(str(root), [{"op": "move-sync"}], dry_run=False)
    return root


def locked_ids(root: Path) -> list[str]:
    return sorted(n["id"] for n in document(root)["content"]["nodes"] if n.get("locked") is True)


def test_lock_nodes_all_props_unlock_and_show(capsys, set_scene):
    code, body = run(capsys, "director", "lock", set_scene, "--node", "柜台")
    assert code == 0 and body["operationCount"] == 1, body
    assert body["lock"]["locked"] is True and body["lock"]["nodes"][0]["id"] == "counter", body
    assert node(set_scene, "counter")["locked"] is True
    code, shown = run(capsys, "director", "show", set_scene)
    assert next(p for p in shown["props"] if p["id"] == "counter")["locked"] is True
    assert all(c["locked"] is False for c in shown["characters"]), shown["characters"]

    code, body = run(capsys, "director", "lock", set_scene, "--node", "柜台")
    assert code == 0 and body["operationCount"] == 0 and body["lock"]["nodes"] == [], body

    code, body = run(capsys, "director", "lock", set_scene, "--all-props")
    assert code == 0, body
    assert locked_ids(set_scene) == ["bench_a", "bench_b", "counter", "door"]

    # D-02: a group can be locked too
    code, body = run(capsys, "director", "lock", set_scene, "--node", "bench")
    assert code == 0 and body["operationCount"] == 1, body
    code, shown = run(capsys, "director", "show", set_scene)
    assert next(p for p in shown["props"] if p["id"] == "bench")["locked"] is True

    code, body = run(capsys, "director", "lock", set_scene, "--all", "--unlock")
    assert code == 0 and body["lock"]["locked"] is False, body
    assert locked_ids(set_scene) == []

    # a locked camera shows locked and refuses director frame, naming director lock
    code, body = run(capsys, "director", "lock", set_scene, "--node", "全景")
    assert code == 0 and body["lock"]["nodes"][0]["id"] == "cam_master", body
    code, shown = run(capsys, "director", "show", set_scene)
    assert next(c for c in shown["cameras"] if c["id"] == "cam_master")["locked"] is True
    code, body = run(capsys, "director", "frame", set_scene, "--camera", "全景", "--subject", "掌柜", "--size", "close")
    assert (code, body["code"]) == (1, "DIRECTOR_CAMERA_LOCKED"), body
    assert "director lock" in body["error"], body
    code, body = run(capsys, "director", "lock", set_scene, "--node", "全景", "--unlock")
    assert code == 0 and locked_ids(set_scene) == [], body


def test_lock_refusals_and_dry_run(capsys, set_scene):
    before = state_bytes(set_scene)
    code, body = run(capsys, "director", "lock", set_scene, "--node", "nope")
    assert (code, body["code"]) == (2, "DIRECTOR_TARGET_NOT_FOUND"), body
    code, body = run(capsys, "director", "lock", set_scene)
    assert (code, body["code"]) == (2, "USAGE_INVALID"), body
    code, body = run(capsys, "director", "lock", set_scene, "--node", "门", "--all")
    assert (code, body["code"]) == (2, "USAGE_INVALID"), body
    assert state_bytes(set_scene) == before

    sequence = open_project(set_scene).store.scene_sequence
    code, body = run(capsys, "director", "lock", set_scene, "--all-props", "--dry-run")
    assert code == 0 and body["dryRun"] is True and body["operationCount"] >= 1, body
    assert open_project(set_scene).store.scene_sequence == sequence
    assert state_bytes(set_scene) == before
