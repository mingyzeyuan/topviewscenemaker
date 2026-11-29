"""director frame / move / move-sync through the real CLI (CAM-01/02, D-06/D-07/D-14): deterministic framing,
placement warnings, compiled moves, Studio edits kept by the sync, scene-script cameras, and a real review render."""
from __future__ import annotations

import copy
import io
import json
import shutil
import sys
from pathlib import Path

import pytest

from topview_3d_cli import local_cli
from topview_3d_cli.local_project import adopt_edit, init_project, open_project
from topview_3d_cli.runtime import runtime
from topview_3d_cli.tests.test_local_cli import state_bytes

FIXTURES = Path(__file__).resolve().parents[1] / "contracts" / "director-v1" / "fixtures"
MAN_MODEL = "3d-builder/library/characters/a3d_char_7d220ac359844c80a8faaf0e25478477-74da5e96.glb"
CLOSE_ZHANG = ("--camera", "cam_new", "--name", "新机位", "--subject", "掌柜", "--size", "close",
               "--side", "front-left")


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")


@pytest.fixture
def scene(tmp_path):
    """The shared fixture (铁头刘 walks 12..156f, 掌柜 stands at x 3, camera_1 主相机); no cuts yet."""
    root = tmp_path / "scene"
    init_project(root)
    adopt_edit(root, {"document": json.loads((FIXTURES / "director-scene.json").read_text(encoding="utf-8"))})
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


def node(root: Path, node_id: str) -> dict:
    return next(n for n in document(root)["content"]["nodes"] if n["id"] == node_id)


def move_clips(root: Path) -> dict[str, dict]:
    clips = document(root)["content"]["timeline"]["animation"].get("cameraMotionClips") or []
    return {clip["id"]: clip for clip in clips}


def camera_item(body: dict) -> dict:
    return next(item for item in body["resolved"] if item["kind"] == "camera")


def codes(body: dict) -> list[str]:
    return [warning["code"] for warning in body["warnings"]]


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


def set_cuts(capsys, monkeypatch, root, cuts) -> dict:
    code, body = run(capsys, "director", "cuts", root, "-", stdin=json.dumps({"cuts": cuts}), monkeypatch=monkeypatch)
    assert code == 0, body
    return body


def three_cuts(capsys, monkeypatch, root) -> None:
    """cut_1 0..47, cut_2 48..71 (medium), cut_1_r 72..239, all on 主相机."""
    set_cuts(capsys, monkeypatch, root, [{"camera": "主相机", "start": 0}])
    code, body = run(capsys, "director", "cut", root, "--camera", "主相机", "--start", "2", "--end", "3",
                     "--size", "medium")
    assert code == 0, body


def chromium_ready(capsys) -> bool:
    local_cli.main(["doctor", "--json"])
    report = json.loads(capsys.readouterr().out)
    return bool(report["checks"].get("chromium", {}).get("ok"))


def add_box(capsys, tmp_path, root, node_id: str, position: dict, size=(1, 3, 1)) -> None:
    width, height, depth = size
    spec = {"changes": [{"action": "add_primitive", "nodeId": node_id, "primitive": {
        "kind": "BoxGeometry", "parameters": {"width": width, "height": height, "depth": depth}},
        "position": position}]}
    code, body = run(capsys, "node", "batch", root, write_json(tmp_path / f"{node_id}.json", spec))
    assert code == 0, body


# ---------------------------------------------------------------- frame

def test_frame_creates_a_named_camera_and_reports_its_pose(capsys, scene):
    code, body = run(capsys, "director", "frame", scene, *CLOSE_ZHANG)
    assert code == 0, body
    cam = camera_item(body)
    assert (cam["id"], cam["name"], cam["created"], cam["size"], cam["side"]) == (
        "cam_new", "新机位", True, "close", "front-left")
    assert set(cam) >= {"position", "lookAt", "rotation", "fov", "focalLength", "distance", "at", "subjects"}
    assert cam["focalLength"] == pytest.approx(85, abs=1)
    assert cam["subjects"] == [{"id": "char_zhang", "name": "掌柜", "height": 1.6, "heightSource": "asset"}]
    assert body["warnings"] == [] and "cam_new" in body["written"]

    code, got = run(capsys, "document", "get", scene)
    assert code == 0, got
    camera = next(n for n in got["document"]["content"]["nodes"] if n["id"] == "cam_new")
    assert camera["type"] == "camera" and camera["name"] == "新机位"
    assert "subject" not in camera["camera"] and "lookAtTarget" not in camera["camera"]
    assert camera["director"]["framing"]["request"]["size"] == "close"


def test_frame_deterministic_repeat_writes_nothing_and_dry_run_writes_nothing(capsys, scene):
    code, first = run(capsys, "director", "frame", scene, *CLOSE_ZHANG)
    assert code == 0 and first["operationCount"] == 1, first
    before = state_bytes(scene)
    code, again = run(capsys, "director", "frame", scene, *CLOSE_ZHANG)
    assert code == 0 and again["operationCount"] == 0, again
    assert state_bytes(scene) == before
    keys = ("position", "lookAt", "rotation", "fov", "focalLength", "distance")
    assert {k: camera_item(again)[k] for k in keys} == {k: camera_item(first)[k] for k in keys}
    assert camera_item(again)["created"] is False

    code, dry = run(capsys, "director", "frame", scene, "--camera", "cam_new", "--subject", "掌柜", "--size", "wide",
                    "--dry-run")
    assert code == 0 and dry["dryRun"] is True and dry["operationCount"] == 1, dry
    assert state_bytes(scene) == before


def test_frame_measure_uses_chromium_bounds_for_imported_characters(capsys, tmp_path, scene):
    """An imported character (non-builtin assetId) is 1.6 m by default; --measure reads its model's bounds."""
    def imported(doc: dict) -> None:
        zhang = next(n for n in doc["content"]["nodes"] if n["id"] == "char_zhang")
        zhang["metadata"]["assetId"] = "fixture_imported_man"
        zhang["metadata"]["modelUrl"] = MAN_MODEL

    studio_save(capsys, tmp_path, scene, imported)
    code, body = run(capsys, "director", "frame", scene, *CLOSE_ZHANG)
    assert code == 0, body
    plain = camera_item(body)
    assert plain["subjects"][0]["heightSource"] == "default" and plain["subjects"][0]["height"] == 1.6
    if not chromium_ready(capsys):
        pytest.skip("doctor --json reports Chromium missing; run `topview-3d-cli browser ensure`")
    code, body = run(capsys, "director", "frame", scene, *CLOSE_ZHANG, "--measure")
    assert code == 0, body
    measured = camera_item(body)
    assert measured["subjects"][0]["heightSource"] == "bounds"
    assert measured["subjects"][0]["height"] == pytest.approx(1.805, abs=0.1)
    assert measured["subjects"][0]["height"] != plain["subjects"][0]["height"]
    assert measured["position"] != plain["position"] and body["operationCount"] == 1


def test_frame_at_defaults_to_the_first_cut_and_at_wins(capsys, monkeypatch, scene):
    args = ("--camera", "cam_liu", "--subject", "铁头刘", "--size", "full")
    code, body = run(capsys, "director", "frame", scene, *args)
    assert code == 0 and camera_item(body)["at"] == {"seconds": 0, "frame": 0}, body
    start = camera_item(body)["position"]

    set_cuts(capsys, monkeypatch, scene, [{"camera": "主相机", "start": 0}, {"camera": "cam_liu", "start": "96f"}])
    code, body = run(capsys, "director", "frame", scene, *args)
    assert code == 0, body
    cam = camera_item(body)
    assert cam["at"] == {"seconds": 4, "frame": 96} and cam["created"] is False
    assert cam["position"] != start and body["operationCount"] == 1  # 铁头刘 walked meanwhile

    code, body = run(capsys, "director", "frame", scene, *args, "--at", "2")
    assert code == 0 and camera_item(body)["at"] == {"seconds": 2, "frame": 48}, body
    before = state_bytes(scene)
    code, body = run(capsys, "director", "frame", scene, *args, "--at", "2")
    assert code == 0 and body["operationCount"] == 0, body
    assert state_bytes(scene) == before


def test_frame_reframes_a_bound_camera_and_strips_the_binding(capsys, tmp_path, scene):
    spec = {"changes": [{"action": "update", "nodeId": "camera_1", "view": {
        "mode": "subject", "subjectNodeId": "char_zhang", "offset": {"x": 0, "y": 1.5, "z": 3},
        "targetOffset": {"x": 0, "y": 1.5, "z": 0}}}]}
    code, body = run(capsys, "node", "batch", scene, write_json(tmp_path / "bind.json", spec))
    assert code == 0, body
    assert node(scene, "camera_1")["camera"].get("subject")

    code, body = run(capsys, "director", "frame", scene, "--camera", "主相机", "--subject", "掌柜", "--size", "medium")
    assert code == 0, body
    assert camera_item(body)["created"] is False and camera_item(body)["id"] == "camera_1"
    camera = node(scene, "camera_1")["camera"]
    assert "subject" not in camera and "lookAtTarget" not in camera


def test_frame_warnings_inside_obstacle_and_subject_blocked(capsys, tmp_path, scene):
    code, body = run(capsys, "director", "frame", scene, *CLOSE_ZHANG)
    assert code == 0, body
    position = camera_item(body)["position"]
    look_at = camera_item(body)["lookAt"]

    add_box(capsys, tmp_path, scene, "crate", {"x": position["x"], "y": 1.5, "z": position["z"]})
    code, body = run(capsys, "director", "frame", scene, *CLOSE_ZHANG)
    assert code == 0, body
    # D-07: still written, one warning (the write's lint repeat of the same code + camera is dropped)
    assert codes(body).count("CAMERA_INSIDE_OBSTACLE") == 1, body["warnings"]
    inside = next(w for w in body["warnings"] if w["code"] == "CAMERA_INSIDE_OBSTACLE")
    assert (inside["nodeId"], inside["otherNodeId"]) == ("cam_new", "crate")

    code, body = run(capsys, "node", "delete", scene, "crate")
    assert code == 0, body
    middle = {axis: (position[axis] + look_at[axis]) / 2 for axis in ("x", "z")}
    add_box(capsys, tmp_path, scene, "screen", {"x": middle["x"], "y": 1.5, "z": middle["z"]}, size=(0.4, 3, 0.4))
    code, body = run(capsys, "director", "frame", scene, *CLOSE_ZHANG)
    assert code == 0, body
    assert "CAMERA_SUBJECT_BLOCKED" in codes(body), body["warnings"]
    assert "CAMERA_INSIDE_OBSTACLE" not in codes(body)


def test_frame_refusals_write_nothing(capsys, tmp_path, scene):
    before = state_bytes(scene)
    code, body = run(capsys, "director", "frame", scene, "--camera", "cam_x", "--subject", "主相机", "--size", "close")
    assert (code, body["code"]) == (2, "DIRECTOR_TARGET_NOT_FOUND"), body
    code, body = run(capsys, "director", "frame", scene, "--camera", "cam_x", "--subject", "掌柜", "--over", "掌柜",
                     "--size", "medium")
    assert (code, body["code"]) == (2, "DIRECTOR_FRAME_INVALID"), body
    code, body = run(capsys, "director", "frame", scene, "--camera", "cam_x", "--subject", "掌柜", "--subject", "铁头刘",
                     "--subject", "主相机", "--size", "wide")
    assert (code, body["code"]) == (2, "DIRECTOR_EDIT_INVALID"), body
    assert state_bytes(scene) == before

    def lock(doc: dict) -> None:
        next(n for n in doc["content"]["nodes"] if n["id"] == "camera_1")["locked"] = True

    studio_save(capsys, tmp_path, scene, lock)
    before = state_bytes(scene)
    code, body = run(capsys, "director", "frame", scene, "--camera", "主相机", "--subject", "掌柜", "--size", "close")
    assert (code, body["code"]) == (1, "DIRECTOR_CAMERA_LOCKED"), body
    assert state_bytes(scene) == before


# ---------------------------------------------------------------- move / move-sync

def test_move_sets_compiles_and_removes_a_cut_move(capsys, monkeypatch, scene):
    three_cuts(capsys, monkeypatch, scene)
    code, body = run(capsys, "director", "move", scene, "--cut", "cut_2", "--move", "push-in", "--to", "extreme-close")
    assert code == 0, body
    assert "cut_2__move" in body["written"]
    assert [(m["cutId"], m["clipId"], m["status"]) for m in body["moves"]] == [("cut_2", "cut_2__move", "written")]
    clip = move_clips(scene)["cut_2__move"]
    assert (clip["target"]["nodeId"], clip["frameStart"], clip["frameEnd"]) == ("camera_1", 48, 71)

    before = state_bytes(scene)
    code, body = run(capsys, "director", "move", scene, "--cut", "cut_2", "--move", "follow")
    assert (code, body["code"]) == (2, "DIRECTOR_MOVE_SUBJECT_REQUIRED"), body
    code, body = run(capsys, "director", "move", scene, "--cut", "cut_9", "--move", "push-in")
    assert (code, body["code"]) == (2, "DIRECTOR_CUT_NOT_FOUND"), body
    assert state_bytes(scene) == before

    code, body = run(capsys, "director", "move", scene, "--cut", "cut_2", "--move", "static")
    assert code == 0, body
    assert body["removed"] == ["cut_2__move"] and move_clips(scene) == {}


def test_move_with_subject_aim_point_and_follow_parameters(capsys, monkeypatch, scene):
    three_cuts(capsys, monkeypatch, scene)
    code, body = run(capsys, "director", "move", scene, "--cut", "cut_2", "--move", "pan", "--aim", "3,1.5,0")
    assert code == 0, body
    cut = next(item for item in body["resolved"] if item["kind"] == "cut")
    assert cut["move"]["aim"] == {"x": 3, "y": 1.5, "z": 0}
    code, body = run(capsys, "director", "move", scene, "--cut", "cut_2", "--move", "follow", "--subject", "铁头刘",
                     "--side", "behind", "--distance", "2", "--lag", "0.3")
    assert code == 0, body
    assert move_clips(scene)["cut_2__move"]["director"]["subject"] == "char_liu"


def test_move_sync_keeps_studio_trims_and_deletes_until_force(capsys, monkeypatch, tmp_path, scene):
    three_cuts(capsys, monkeypatch, scene)
    code, body = run(capsys, "director", "move", scene, "--cut", "cut_2", "--move", "push-in")
    assert code == 0, body
    code, body = run(capsys, "director", "move-sync", scene)
    assert code == 0 and body["operationCount"] == 0, body
    assert [m["status"] for m in body["moves"]] == ["unchanged"]

    def trim(doc: dict) -> None:
        clip = next(c for c in doc["content"]["timeline"]["animation"]["cameraMotionClips"] if c["id"] == "cut_2__move")
        clip["frameEnd"] = 65

    studio_save(capsys, tmp_path, scene, trim)
    code, body = run(capsys, "director", "move-sync", scene)
    # D-18: the kept, trimmed move holds from its new end (the hold is the one operation, never in written)
    assert code == 0 and body["operationCount"] == 1, body
    assert body["written"] == [] and body["holds"] == {"written": ["cut_2__hold"], "removed": []}, body
    assert body["skipped"] == [{"kind": "move", "id": "cut_2__move", "reason": "edited-outside-script"}]
    assert move_clips(scene)["cut_2__move"]["frameEnd"] == 65
    assert move_clips(scene)["cut_2__hold"]["frameStart"] == 66
    code, body = run(capsys, "director", "move-sync", scene, "--force")
    assert code == 0 and "cut_2__move" in body["written"], body
    assert move_clips(scene)["cut_2__move"]["frameEnd"] == 71
    assert move_clips(scene)["cut_2__hold"]["frameStart"] == 72

    def delete(doc: dict) -> None:
        anim = doc["content"]["timeline"]["animation"]
        anim["cameraMotionClips"] = [c for c in anim["cameraMotionClips"] if c["id"] != "cut_2__move"]

    studio_save(capsys, tmp_path, scene, delete)
    code, body = run(capsys, "director", "move-sync", scene)
    # the hold goes with the Studio-deleted move on the next sync
    assert code == 0 and body["operationCount"] == 1, body
    assert body["holds"] == {"written": [], "removed": ["cut_2__hold"]}, body
    assert body["skipped"] == [{"kind": "move", "id": "cut_2__move", "reason": "deleted-in-studio"}]
    assert move_clips(scene) == {}
    code, shown = run(capsys, "director", "show", scene)
    assert code == 0, shown
    cut_2 = next(c for c in shown["cuts"]["list"] if c["id"] == "cut_2")
    assert cut_2["move"]["status"] == "deleted-in-studio"
    code, lint = run(capsys, "director", "lint", scene)
    assert code == 0, lint
    assert [i["detail"] for i in lint["issues"] if i["code"] == "CAMERA_MOVE_OUT_OF_SYNC"] == ["deleted-in-studio"]

    code, body = run(capsys, "director", "move-sync", scene, "--force")
    assert code == 0 and body["recreated"] == ["cut_2__move"], body
    assert move_clips(scene)["cut_2__move"]["frameEnd"] == 71


def test_move_sync_writes_the_d18_hold_into_the_store(capsys, monkeypatch, tmp_path, scene):
    """D-18: the move sync derives ``<cut>__hold`` from the move end to the timeline end (no later clip on the
    camera); it is stored like any camera clip, never counted as a move, and the same inputs write nothing."""
    three_cuts(capsys, monkeypatch, scene)
    code, body = run(capsys, "director", "move", scene, "--cut", "cut_2", "--move", "push-in")
    assert code == 0 and body["holds"] == {"written": ["cut_2__hold"], "removed": []}, body
    assert "cut_2__hold" not in body["written"]
    code, shown = run(capsys, "director", "show", scene)
    assert code == 0, shown
    moving = [c["id"] for c in shown["cuts"]["list"] if c["move"] and c["move"]["clipId"]]
    assert moving == ["cut_2"]

    # a project from before D-18 (a move clip without its hold), here made by a Studio save that drops the hold
    def drop_hold(doc: dict) -> None:
        anim = doc["content"]["timeline"]["animation"]
        anim["cameraMotionClips"] = [c for c in anim["cameraMotionClips"] if c["id"] != "cut_2__hold"]

    studio_save(capsys, tmp_path, scene, drop_hold)
    assert "cut_2__hold" not in move_clips(scene)
    code, body = run(capsys, "director", "move-sync", scene)
    assert code == 0 and body["operationCount"] == 1 and body["written"] == [], body
    assert body["holds"] == {"written": ["cut_2__hold"], "removed": []}
    stored = json.loads((scene / ".topview-3d" / "document.json").read_text(encoding="utf-8"))
    clips = {c["id"]: c for c in stored["content"]["timeline"]["animation"]["cameraMotionClips"]}
    hold = clips["cut_2__hold"]
    assert (hold["target"]["nodeId"], hold["frameStart"], hold["frameEnd"]) == ("camera_1", 72, 239)
    assert hold["director"] == {"holdOf": "cut_2__move"} and hold["motion"]["presetId"] == "director-hold"
    end = clips["cut_2__move"]["motion"]["curves"]
    assert [curve["keyframes"][-1]["value"] for curve in end] == [
        curve["keyframes"][0]["value"] for curve in hold["motion"]["curves"]]

    code, body = run(capsys, "director", "move-sync", scene)
    assert code == 0 and body["operationCount"] == 0 and "holds" not in body, body
    code, again = run(capsys, "director", "show", scene)
    assert code == 0, again
    assert [c["id"] for c in again["cuts"]["list"] if c["move"] and c["move"]["clipId"]] == moving


def test_cut_move_compiles_and_re_forces_an_edited_clip(capsys, monkeypatch, tmp_path, scene):
    three_cuts(capsys, monkeypatch, scene)
    code, body = run(capsys, "director", "cut", scene, "--id", "cut_2", "--move", "push-in")
    assert code == 0 and "cut_2__move" in body["written"], body

    def trim(doc: dict) -> None:
        next(c for c in doc["content"]["timeline"]["animation"]["cameraMotionClips"])["frameEnd"] = 60

    studio_save(capsys, tmp_path, scene, trim)
    code, body = run(capsys, "director", "cut", scene, "--id", "cut_2", "--move", "push-in")
    assert code == 0, body
    assert move_clips(scene)["cut_2__move"]["frameEnd"] == 71


# ---------------------------------------------------------------- scene script, show, lint

SCRIPT = {
    "scriptId": "cam",
    "cameras": [{"id": "cam_follow", "name": "跟拍", "subject": "铁头刘", "size": "full", "side": "behind"}],
    "cuts": [
        {"id": "a", "camera": "主相机", "start": 0},
        {"id": "b", "camera": "cam_follow", "start": "12f", "end": "156f", "shot": {"move": "follow"},
         "move": {"distance": 2}},
        {"id": "c", "camera": "主相机", "start": "157f"},
    ],
}


def test_script_moves_camera_and_follow_clip_reapply_is_idempotent(capsys, tmp_path, scene):
    script = write_json(tmp_path / "script.json", SCRIPT)
    code, body = run(capsys, "director", "apply", scene, script)
    assert code == 0, body
    clip_id = "cam__c_b__move"
    clip = move_clips(scene)[clip_id]
    assert (clip["target"]["nodeId"], clip["frameStart"], clip["frameEnd"]) == ("cam_follow", 12, 156)
    assert node(scene, "cam_follow")["director"]["scriptId"] == "cam"
    assert {"cam_follow", clip_id} <= set(body["written"])

    # the Python store round-trips node.director (framing, scriptId, written) byte-stable: nothing reads as edited
    before = state_bytes(scene)
    code, body = run(capsys, "director", "apply", scene, script)
    assert code == 0 and body["operationCount"] == 0, body
    assert body.get("skipped", []) == []
    assert state_bytes(scene) == before

    code, shown = run(capsys, "director", "show", scene)
    assert code == 0, shown
    follow = next(c for c in shown["cameras"] if c["id"] == "cam_follow")
    assert follow["framing"]["size"] == "full" and follow["owner"] == "cam" and follow["edited"] is False
    cut_b = next(c for c in shown["cuts"]["list"] if c["id"] == "cam__c_b")
    assert (cut_b["move"]["status"], cut_b["move"]["clipId"]) == ("compiled", clip_id)


def test_script_moves_untagged_camera_with_the_script_id_conflicts(capsys, tmp_path, scene):
    code, body = run(capsys, "director", "frame", scene, "--camera", "cam_follow", "--subject", "掌柜", "--size", "wide")
    assert code == 0, body
    before = state_bytes(scene)
    code, body = run(capsys, "director", "apply", scene, write_json(tmp_path / "script.json", SCRIPT))
    assert (code, body["code"]) == (1, "DIRECTOR_SCRIPT_CONFLICT"), body
    assert state_bytes(scene) == before


def test_show_reports_framing_and_compiled_moves(capsys, monkeypatch, scene):
    code, body = run(capsys, "director", "frame", scene, *CLOSE_ZHANG)
    assert code == 0, body
    set_cuts(capsys, monkeypatch, scene, [{"camera": "主相机", "start": 0},
                                          {"camera": "cam_new", "start": "200f", "shot": {"move": "push-in"}}])
    code, shown = run(capsys, "director", "show", scene)
    assert code == 0, shown
    cam = next(c for c in shown["cameras"] if c["id"] == "cam_new")
    assert cam["framing"]["size"] == "close" and cam["focalLength"] == pytest.approx(85, abs=1)
    moving = next(c for c in shown["cuts"]["list"] if c["cameraNodeId"] == "cam_new")
    assert moving["move"]["status"] == "compiled" and moving["move"]["kind"] == "push-in"


def test_lint_on_write_reports_a_move_that_loses_its_subject(capsys, monkeypatch, scene):
    """A close-up on 掌柜 that pans away to a point behind the camera: the write succeeds and warns
    CAMERA_SUBJECT_LOST for the cut's move clip."""
    code, body = run(capsys, "director", "frame", scene, *CLOSE_ZHANG, "--at", "200f")
    assert code == 0, body
    set_cuts(capsys, monkeypatch, scene, [{"camera": "主相机", "start": 0},
                                          {"id": "away", "camera": "cam_new", "start": "200f"}])
    code, body = run(capsys, "director", "move", scene, "--cut", "away", "--move", "pan", "--subject", "掌柜",
                     "--aim=-10,1.5,10")  # = form: the value starts with -
    assert code == 0 and "away__move" in body["written"], body
    lost = [w for w in body["warnings"] if w["code"] == "CAMERA_SUBJECT_LOST"]
    assert [(w["clipId"], w["nodeId"], w["otherNodeId"]) for w in lost] == [("away__move", "cam_new", "char_zhang")], \
        body["warnings"]


# ---------------------------------------------------------------- one real render

def test_review_shows_move_three_different_frames(capsys, monkeypatch, scene):
    if not chromium_ready(capsys):
        pytest.skip("doctor --json reports Chromium missing; run `topview-3d-cli browser ensure`")
    code, body = run(capsys, "director", "frame", scene, "--camera", "cam_rv", "--subject", "掌柜", "--size", "close",
                     "--at", "200f")
    assert code == 0, body
    # 200..239f: after 铁头刘's path ends (156f), so nobody walks through the shot
    set_cuts(capsys, monkeypatch, scene, [{"camera": "主相机", "start": 0},
                                          {"id": "rv", "camera": "cam_rv", "start": "200f",
                                           "shot": {"move": "push-in"}}])
    code, body = run(capsys, "director", "review", scene, "--cut", "rv")
    assert code == 0, body
    frames = body["cuts"][0]["frames"]
    assert [f["frame"] for f in frames] == [200, 219, 239]
    assert len({f["sha256"] for f in frames}) == 3

    code, body = run(capsys, "director", "move", scene, "--cut", "rv", "--move", "static")
    assert code == 0, body
    code, body = run(capsys, "director", "review", scene, "--cut", "rv")
    assert code == 0, body
    frames = body["cuts"][0]["frames"]
    assert frames[0]["sha256"] == frames[-1]["sha256"]
