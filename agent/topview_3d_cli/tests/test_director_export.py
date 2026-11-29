"""director export (EXP-01..04, EXP-06 figures, H3-01/H3-02, CAM-01 carry-over, D-23 neutral default): plan refusals
before Chromium, profile overrides, the bundle and manifest written from a fake renderer, cleanup on failure, and real
Chromium exports. Tests of model behaviour (segments, prompts, <Picture N>) pass `--profile h3` (*H3)."""
from __future__ import annotations

import contextlib
import copy
import hashlib
import io
import json
import math
import re
import shutil
import struct
import subprocess
import zlib
from pathlib import Path

import pytest

from topview_3d_cli import local_cli
from topview_3d_cli.local_project import adopt_edit, init_project
from topview_3d_cli.mp4_info import mp4_info
from topview_3d_cli.runtime import runtime
from topview_3d_cli.tests.test_director_cli import environment  # noqa: F401  autouse: needs node + built builder
from topview_3d_cli.tests.test_director_refs import png
from topview_3d_cli.tests.test_mp4_info import build_mp4

FIXTURES = Path(__file__).resolve().parents[1] / "contracts" / "director-v1" / "fixtures"
REAL_RUN = subprocess.run
LIU = "a stocky bald man in a grey robe"
ZHANG = "an old innkeeper with a thin grey beard"
TAVERN = "a dim wooden tavern interior"
CHARACTERS = ("铁头刘", "掌柜")
CAMERAS = ("主相机", "全景", "掌柜特写", "跟拍", "过肩")
QUOTED = re.compile(r'"[^"\n]*"|“[^”\n]*”|<d>.*?</d>', re.S)
PICTURE = re.compile(r"<Picture (\d+)>")
H3 = ("--profile", "h3")  # the model profile; the default is the neutral generic profile (04-25, D-23)


def cli(*argv) -> tuple[int, dict]:
    """Run the CLI in-process; usable from module fixtures (no capsys)."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = local_cli.main([str(item) for item in argv])
    return code, json.loads(out.getvalue() or err.getvalue())


def scene_document() -> dict:
    return json.loads((FIXTURES / "director-export-scene.json").read_text(encoding="utf-8"))


def make_project(root: Path, images: Path, document: dict | None = None) -> Path:
    """The export fixture adopted, with real 8x8 PNG references bound through `director ref`. The fixture's own
    scene references have no file; they are unbound with `director ref-remove` first."""
    document = copy.deepcopy(document or scene_document())
    init_project(root)
    adopt_edit(root, {"document": document})
    for reference in (document["content"].get("director") or {}).get("references") or []:
        code, body = cli("director", "ref-remove", root, "--scene", "--id", reference["id"])
        assert code == 0, body
    images.mkdir(parents=True, exist_ok=True)
    for argv in (("--node", "铁头刘", "--image", png(images / "liu.png", (200, 40, 40)), "--description", LIU),
                 ("--node", "掌柜", "--image", png(images / "zhang.png", (40, 200, 40)), "--description", ZHANG),
                 ("--scene", "--image", png(images / "tavern.png", (40, 40, 200)), "--description", TAVERN)):
        code, body = cli("director", "ref", root, *argv)
        assert code == 0, body
    return root


@pytest.fixture
def scene(tmp_path):
    return make_project(tmp_path / "scene", tmp_path / "images")


def exports(root: Path) -> Path:
    return root / ".topview-3d" / "exports"


def export_folders(root: Path) -> list[str]:
    return sorted(entry.name for entry in exports(root).iterdir()) if exports(root).is_dir() else []


def adopted(tmp_path: Path, name: str, change) -> Path:
    document = scene_document()
    change(document)
    return make_project(tmp_path / name, tmp_path / f"{name}-images", document)


def write_json(path: Path, value) -> Path:
    path.write_text(json.dumps(value), encoding="utf-8")
    return path


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def unquoted(text: str) -> str:
    return QUOTED.sub("", text)


# ---------------------------------------------------------------- fake renderer

def put_png(path: Path, rgb: tuple[int, int, int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    png(path, rgb)


def sized_png(path: Path, width: int, height: int, grey: int = 128) -> None:
    """A valid grey width x height PNG (one colour; zlib keeps a 1376x768 file tiny)."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    raw = (b"\x00" + bytes([grey]) * width) * height
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def fake_export(monkeypatch, *, fail_after: int | None = None, short: str | None = None, stderr: str = "Error: boom",
                plate_size: tuple[int, int] | None = None, skip_plate: int | None = None):
    """Answer director-export without Chromium: synthetic MP4s with the planned frame count and size (``short``
    file one frame short), placeholder PNG tiles and sheets, a grey PNG per plate still (at ``plate_size`` instead of
    the planned size; ``skip_plate`` index not written); ``fail_after`` writes that many clips then fails."""
    calls = []

    def fake_run(argv, **kwargs):
        if len(argv) > 2 and argv[2] == "director-export":
            body = json.loads(Path(argv[-1]).read_text(encoding="utf-8"))
            calls.append(body)
            out = Path(body["outputDir"])
            if fail_after == 0:
                return subprocess.CompletedProcess(argv, 1, stdout="", stderr=stderr)
            out.mkdir(parents=True)
            clips = []
            for number, clip in enumerate(body["job"]["clips"]):
                if fail_after is not None and number == fail_after:
                    return subprocess.CompletedProcess(argv, 1, stdout="", stderr=stderr)
                target = out / clip["file"]
                target.parent.mkdir(parents=True, exist_ok=True)
                frames = len(clip["frames"]) - (1 if clip["file"] == short else 0)
                build_mp4(target, width=clip["width"], height=clip["height"], frames=frames, fps=clip["fps"])
                clips.append({"file": clip["file"], "frames": frames})
                for tile in clip.get("tiles") or []:
                    put_png(out / tile["file"], (tile["index"] % 256, 0, 0))
            for sheet in body["job"].get("sheets") or []:
                put_png(out / sheet["file"], (0, 0, 0))
            for number, still in enumerate(body["job"].get("stills") or []):
                if number != skip_plate:
                    width, height = plate_size or (still["width"], still["height"])
                    sized_png(out / still["file"], width, height, grey=40 + number)
            answer = {"ok": True, "outputDir": str(out), "clips": clips, "tiles": [], "sheets": [],
                      "blockedRequests": [], "warnings": ["Mediabunny was loaded twice", "page: something real"]}
            return subprocess.CompletedProcess(argv, 0, stdout=json.dumps(answer), stderr="")
        return REAL_RUN(argv, **kwargs)

    monkeypatch.setattr(local_cli.subprocess, "run", fake_run)
    return calls


# ---------------------------------------------------------------- plan and refusals (no Chromium)

def test_dry_run_prints_the_plan_and_writes_nothing(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, *H3, "--dry-run")
    assert code == 0, body
    assert body["dryRun"] is True and calls == [] and not exports(scene).exists()
    assert [(s["keptFrames"], s["renderedFrames"]) for s in body["segments"]] == [(144, 158), (132, 141), (84, 90)]
    # h3 plates 'auto' (04-21): scene reference, the cut plates, then the characters.
    assert [p.get("plateId") for p in body["segments"][0]["pictures"]] == [
        None, "plate_cam_follow_f0", "plate_cam_follow_f71", "plate_cam_follow_f143", None]
    assert [len(s["pictures"]) for s in body["segments"]] == [5, 4, 5]
    assert len(body["plates"]["items"]) == 6 and body["plates"]["rule"] == "auto"
    assert all("<Picture 1>" in s["prompt"] for s in body["segments"])
    assert body["prompt"].startswith("Setting: <Picture 1> (a dim wooden tavern interior).")
    assert body["profile"]["id"] == "h3" and body["profile"]["sources"] == []
    assert any(w["code"] == "SEGMENT_PAD_PAST_SCENE_END" for w in body["warnings"])


def test_too_long_cut_refuses_with_cut_frames_and_maximum(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, *H3, "--max", "5s")
    assert (code, body["code"]) == (2, "EXPORT_CUT_TOO_LONG"), body
    assert body["details"]["cutId"].endswith("__c_c1")
    assert (body["details"]["frames"], body["details"]["maxFrames"]) == (144, 107)
    assert calls == [] and not exports(scene).exists()


def test_fps_other_than_24_refuses_for_h3_but_not_generic(monkeypatch, tmp_path):
    root = adopted(tmp_path, "fps30", lambda doc: doc["content"]["timeline"].update(fps=30))
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", root, *H3)
    assert (code, body["code"]) == (2, "EXPORT_FPS_UNSUPPORTED"), body
    code, body = cli("director", "export", root, "--profile", "generic", "--dry-run")
    assert code == 0, body
    assert "segments" not in body and (body["scene"]["fps"], body["scene"]["frames"]) == (30, 360)
    assert calls == [] and not exports(root).exists()


def test_profile_invalid_max_and_usage_invalid_name(monkeypatch, scene):
    fake_export(monkeypatch)
    code, body = cli("director", "export", scene, *H3, "--max", "31s")
    assert (code, body["code"]) == (2, "EXPORT_PROFILE_INVALID"), body
    code, body = cli("director", "export", scene, "--name", "../x")
    assert (code, body["code"]) == (2, "USAGE_INVALID"), body
    code, body = cli("director", "export", scene, "--profile", "kling")
    assert (code, body["code"]) == (2, "USAGE_INVALID"), body
    assert not exports(scene).exists()


def test_profile_override_from_project_and_file(monkeypatch, scene, tmp_path):
    fake_export(monkeypatch)
    write_json(scene / ".topview-3d" / "profiles.json", {"h3": {"maxFrames": 1433}})
    code, body = cli("director", "export", scene, *H3, "--max", "50s", "--dry-run")
    assert code == 0, body
    assert (body["profile"]["maxFrames"], body["profile"]["profileLimitFrames"]) == (1195, 1433)
    assert body["profile"]["overridden"] == ["maxFrames"] and body["profile"]["sources"] == ["project"]

    merge = write_json(tmp_path / "merge.json", {"h3": {"minCutFrames": 0}, "generic": {}})
    code, body = cli("director", "export", scene, *H3, "--profile-file", merge, "--dry-run")
    assert code == 0, body
    assert len(body["segments"]) == 4
    assert body["profile"]["sources"] == ["project", "file:merge.json"]
    assert sorted(body["profile"]["overridden"]) == ["maxFrames", "minCutFrames"]

    bad = write_json(tmp_path / "bad.json", {"h3": {"maxFrames": 720}})
    code, body = cli("director", "export", scene, *H3, "--profile-file", bad, "--dry-run")
    assert (code, body["code"], body["details"]["field"]) == (2, "EXPORT_PROFILE_INVALID", "maxFrames"), body

    (tmp_path / "broken.json").write_text("{not json", encoding="utf-8")
    code, body = cli("director", "export", scene, *H3, "--profile-file", tmp_path / "broken.json", "--dry-run")
    assert (code, body["code"], body["details"]["source"]) == (2, "EXPORT_PROFILE_INVALID", "file:broken.json")
    write_json(tmp_path / "list.json", {"h3": [1]})
    code, body = cli("director", "export", scene, *H3, "--profile-file", tmp_path / "list.json", "--dry-run")
    assert (code, body["code"]) == (2, "EXPORT_PROFILE_INVALID")
    code, body = cli("director", "export", scene, *H3, "--profile-file", tmp_path / "absent.json", "--dry-run")
    assert (code, body["code"], body["details"]["reason"]) == (2, "EXPORT_PROFILE_INVALID", "file not found")
    assert not exports(scene).exists()


def test_profile_override_is_recorded_in_the_manifest_without_paths(monkeypatch, scene, tmp_path):
    fake_export(monkeypatch)
    write_json(scene / ".topview-3d" / "profiles.json", {"h3": {"maxFrames": 1433}})
    code, body = cli("director", "export", scene, *H3, "--name", "override", "--max", "12s")
    assert code == 0, body
    text = (exports(scene) / "override" / "manifest.json").read_text(encoding="utf-8")
    profile = json.loads(text)["segments"]["profile"]
    assert (profile["maxFrames"], profile["profileLimitFrames"]) == (277, 1433)
    assert profile["overridden"] == ["maxFrames"] and profile["sources"] == ["project"]
    assert str(tmp_path) not in text and str(tmp_path).replace("\\", "/") not in text
    assert not re.search(r'"[A-Za-z]:[\\/]', text)


def test_figures_default_flag_and_profile_override(monkeypatch, scene):
    """D-13: H3 and generic draw proxies by default; --figures beats profiles.json, which beats the built-in
    profile."""
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, *H3, "--dry-run")
    assert (code, body["figures"]) == (0, "proxy"), body
    code, body = cli("director", "export", scene, *H3, "--dry-run", "--figures", "mannequin")
    assert (code, body["figures"]) == (0, "mannequin"), body
    code, body = cli("director", "export", scene, "--dry-run", "--profile", "generic")
    assert (code, body["figures"]) == (0, "proxy"), body
    write_json(scene / ".topview-3d" / "profiles.json", {"h3": {"figures": "mannequin"}})
    code, body = cli("director", "export", scene, *H3, "--dry-run")
    assert (code, body["figures"], body["profile"]["overridden"]) == (0, "mannequin", ["figures"]), body
    code, body = cli("director", "export", scene, *H3, "--dry-run", "--figures", "proxy")
    assert (code, body["figures"]) == (0, "proxy"), body
    write_json(scene / ".topview-3d" / "profiles.json", {"h3": {"figures": "capsule"}})
    code, body = cli("director", "export", scene, *H3, "--dry-run")
    assert (code, body["code"], body["details"]["field"]) == (2, "EXPORT_PROFILE_INVALID", "figures"), body
    assert calls == [] and not exports(scene).exists()


def test_figures_reach_the_renderer_job_and_the_manifest(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    for name, argv, figures in (("p", (), "proxy"), ("m", ("--figures", "mannequin"), "mannequin")):
        code, body = cli("director", "export", scene, "--name", name, *argv)
        assert (code, body["figures"]) == (0, figures), body
        assert calls[-1]["job"]["figures"] == figures
        manifest = json.loads((exports(scene) / name / "manifest.json").read_text(encoding="utf-8"))
        assert manifest["figures"] == figures


# The demo pose (.planning/phases/04-export/demo/poses.json, not read here) and the pose S2 used.
DEMO_POSE = "a3d_pose_stand-arms-behind-back"
S2_POSE = "a3d_pose_stand-arms-down"


def hips_yaw_deg(pose_id: str) -> float:
    """Yaw about +Y of the pose's hips delta (where the rotated +Z points; 0 faces +Z)."""
    pose = json.loads((runtime().builtin_assets / "poses" / f"{pose_id}.json").read_text(encoding="utf-8"))
    x, y, z, w = pose["bones"]["mixamorigHips"]
    return math.degrees(math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y)))


def test_demo_pose_forward():
    """The S2 facing cause: stand-arms-down bakes a 62.7 degree hip twist; the demo pose faces its root."""
    assert abs(hips_yaw_deg(DEMO_POSE)) <= 5
    assert abs(hips_yaw_deg(S2_POSE)) > 60


def test_structure_error_refuses_before_chromium(monkeypatch, tmp_path):
    def missing_camera(doc):
        doc["content"]["editorial"]["sequences"][0]["clips"][1]["cameraNodeId"] = "cam_deleted"

    root = adopted(tmp_path, "broken", missing_camera)
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", root, "--dry-run")
    assert (code, body["code"]) == (2, "DIRECTOR_STRUCTURE_INVALID"), body
    code, body = cli("director", "export", root)
    assert (code, body["code"]) == (2, "DIRECTOR_STRUCTURE_INVALID")
    assert calls == [] and not exports(root).exists()


def test_no_cuts_refuses(monkeypatch, tmp_path):
    root = adopted(tmp_path, "nocuts", lambda doc: doc["content"]["editorial"]["sequences"][0].update(clips=[]))
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", root)
    assert (code, body["code"]) == (2, "DIRECTOR_NO_CUTS"), body
    assert calls == [] and not exports(root).exists()


def test_missing_ref_file_refuses(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    victim = next((scene / ".topview-3d" / "references").glob("ref_*.png"))
    victim.unlink()
    code, body = cli("director", "export", scene)
    assert (code, body["code"]) == (2, "DIRECTOR_REF_IMAGE_INVALID"), body
    assert body["details"]["file"] == victim.name and body["details"]["reason"] == "bound file missing"
    assert calls == [] and not exports(scene).exists()


# ---------------------------------------------------------------- bundle (fake renderer)

def manifest_paths(value, key: str = "") -> list[str]:
    """Every value of a file/dir/refs key in the manifest."""
    if isinstance(value, dict):
        return [path for k, v in value.items() for path in manifest_paths(v, k)]
    if isinstance(value, list):
        return [path for item in value for path in manifest_paths(item, key)]
    return [value] if key in ("file", "dir", "refs") and isinstance(value, str) else []


def test_manifest_paths_hashes_pictures_and_warnings(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, *H3, "--name", "first")
    assert code == 0, body
    folder = exports(scene) / "first"
    assert body["exportDir"] == str(folder) and export_folders(scene) == ["first"]
    (call,) = calls
    assert call["outputDir"].endswith(".first.tmp") and call["job"]["clips"][0]["file"] == "whitebox.mp4"
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert (manifest["version"], manifest["kind"], manifest["exportId"]) == (1, "director-export", "first")
    assert manifest["source"]["sceneSequence"] == body["sceneSequence"]
    assert re.fullmatch(r"[0-9a-f]{64}", manifest["source"]["documentSha256"])

    paths = manifest_paths(manifest)
    assert len(paths) > 20
    for path in paths:
        assert not Path(path).is_absolute() and ".." not in Path(path).parts and "\\" not in path, path
        assert (folder / path).exists(), path

    media = manifest["media"]["whitebox"]
    assert (media["frames"], media["width"], media["height"]) == (360, 910, 512)  # H3 test size (D-22)
    hashed = [media, *manifest["references"], *manifest["plates"]["items"],
              *[item["whitebox"] for item in manifest["segments"]["items"]],
              *[item["sheet"] for item in manifest["segments"]["items"]], *[shot["sheet"] for shot in manifest["shots"]]]
    for entry in hashed:
        assert entry["sha256"] == sha(folder / entry["file"]), entry["file"]
    assert {ref["description"] for ref in manifest["references"]} == {LIU, ZHANG, TAVERN}

    items = manifest["segments"]["items"]
    assert [(i["keptFrames"], i["renderedFrames"], i["padFrames"]) for i in items] == [
        (144, 158, 14), (132, 141, 9), (84, 90, 6)]
    for item in items:
        refs = json.loads((folder / item["refs"]).read_text(encoding="utf-8"))
        assert [(r["n"], r.get("refId"), r.get("plateId")) for r in refs] == [
            (p["n"], p.get("refId"), p.get("plateId")) for p in item["pictures"]]
        for ref in refs:
            assert ref["picture"] == f"<Picture {ref['n']}>"
            assert (folder / item["dir"] / ref["file"]).is_file()
        text = (folder / item["prompt"]["file"]).read_text(encoding="utf-8")
        assert {int(n) for n in PICTURE.findall(text)} == {p["n"] for p in item["pictures"]}
        assert mp4_info(folder / item["whitebox"]["file"])["frames"] == item["renderedFrames"]

    prompt = (folder / "prompt.md").read_text(encoding="utf-8")
    assert "| Picture | Description | File |" in prompt
    for ref in manifest["references"]:
        assert f"| <Picture {ref['n']}> | {ref['description']} | {ref['file']} |" in prompt
    assert "- fps: 24" in prompt and "- frames: 360" in prompt

    codes = [w["code"] for w in manifest["warnings"]]
    assert "SEGMENT_PAD_PAST_SCENE_END" in codes and "LINE_CROSSES_SEGMENT" in codes
    assert {"code": "RENDER_WARNING", "message": "page: something real"} in manifest["warnings"]
    assert not any("Mediabunny" in json.dumps(w) for w in body["warnings"])
    assert body["whitebox"]["frames"] == 360 and len(body["segments"]) == 3 and len(body["sheets"]) == 7
    assert all(Path(path).is_file() for path in body["sheets"])


def test_prompt_names_never_appear_outside_quoted_dialogue(monkeypatch, scene):
    fake_export(monkeypatch)
    code, body = cli("director", "export", scene, *H3, "--name", "names")
    assert code == 0, body
    folder = exports(scene) / "names"
    title = scene_document()["content"]["editorial"]["sequences"][0]["name"]
    texts = {"prompt.md": (folder / "prompt.md").read_text(encoding="utf-8")}
    texts.update({str(p.relative_to(folder)): p.read_text(encoding="utf-8")
                  for p in sorted((folder / "segments").glob("*/prompt.txt"))})
    assert len(texts) == 4
    for file, text in texts.items():
        bare = unquoted(text)
        for name in (*CHARACTERS, *CAMERAS):
            assert name not in bare, (file, name)
        assert title not in text and "phase31_camera" not in text, file
    assert '"掌柜的，酒呢？"' in texts["prompt.md"]  # dialogue itself is kept


def test_prompt_files_compare_equal_across_exports(monkeypatch, scene):
    fake_export(monkeypatch)
    for name in ("one", "two"):
        code, body = cli("director", "export", scene, *H3, "--name", name)
        assert code == 0, body
    one, two = exports(scene) / "one", exports(scene) / "two"
    files = ["prompt.md", *[str(p.relative_to(one)) for p in one.glob("segments/*/*") if p.suffix in (".txt", ".json")]]
    assert len(files) == 7
    for file in files:
        assert (one / file).read_bytes() == (two / file).read_bytes(), file
        assert b"\r\n" not in (one / file).read_bytes()


def test_existing_name_refuses(monkeypatch, scene):
    fake_export(monkeypatch)
    assert cli("director", "export", scene, "--name", "same")[0] == 0
    code, body = cli("director", "export", scene, "--name", "same")
    assert (code, body["code"]) == (2, "EXPORT_EXISTS")
    assert export_folders(scene) == ["same"]


def test_default_id_is_sequence_and_local_time(monkeypatch, scene):
    fake_export(monkeypatch)
    code, body = cli("director", "export", scene)
    assert code == 0, body
    assert re.fullmatch(rf"e{body['sceneSequence']}-\d{{8}}-\d{{6}}", body["exportId"])


def test_renderer_failure_midway_leaves_nothing(monkeypatch, scene):
    fake_export(monkeypatch, fail_after=2)
    code, body = cli("director", "export", scene, *H3, "--name", "broken")
    assert (code, body["code"]) == (1, "RENDER_FAILED") and body["error"] == "boom"
    assert export_folders(scene) == []


def test_short_clip_is_render_failed_and_cleaned_up(monkeypatch, scene):
    fake_export(monkeypatch, short="segments/01/whitebox.mp4")
    code, body = cli("director", "export", scene, *H3, "--name", "short")
    assert (code, body["code"]) == (1, "RENDER_FAILED"), body
    assert body["details"]["expected"]["frames"] == 158 and body["details"]["actual"]["frames"] == 157
    assert export_folders(scene) == []


def test_encoder_unavailable_and_job_invalid_keep_codes(monkeypatch, scene):
    fake_export(monkeypatch, fail_after=0, stderr="Error: EXPORT_ENCODER_UNAVAILABLE")
    code, body = cli("director", "export", scene, "--name", "enc")
    assert (code, body["code"]) == (1, "EXPORT_ENCODER_UNAVAILABLE")
    fake_export(monkeypatch, fail_after=0, stderr="Error: DIRECTOR_VIDEO_JOB_INVALID:clips[0].file")
    code, body = cli("director", "export", scene, "--name", "job")
    assert (code, body["code"], body["error"]) == (1, "RENDER_FAILED", "DIRECTOR_VIDEO_JOB_INVALID:clips[0].file")
    assert export_folders(scene) == []


# ---------------------------------------------------------------- neutral default and scene.json (D-23, 04-25)

def bundle_files(folder: Path) -> list[str]:
    return sorted(str(path.relative_to(folder)).replace("\\", "/") for path in folder.rglob("*") if path.is_file())


def test_neutral_default_bundle(monkeypatch, scene):
    """No profile: generic, neutral; whitebox, sheets, plates, refs and scene.json; no prompt, segments or pictures."""
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, "--name", "n")
    assert code == 0, body
    folder = exports(scene) / "n"
    (call,) = calls
    assert [clip["file"] for clip in call["job"]["clips"]] == ["whitebox.mp4"]
    assert len(call["job"]["clips"][0]["frames"]) == 360 and len(call["job"]["stills"]) == 6
    assert body["profile"] == "generic" and body["scene"] == str(folder / "scene.json")
    assert "prompt" not in body and "segments" not in body
    files = bundle_files(folder)
    assert not (folder / "prompt.md").exists() and not (folder / "segments").exists()
    assert {file.split("/")[0] for file in files} == {"manifest.json", "whitebox.mp4", "sheets", "plates", "refs",
                                                      "scene.json"}
    assert sorted(f for f in files if f.startswith("plates/")) == sorted(f"plates/{p}.png" for p in PLATES_AUTO)
    assert len([f for f in files if f.startswith("refs/")]) == 3
    assert len([f for f in files if re.fullmatch(r"sheets/cut-[^/]+\.png", f) and "-f" not in f.rsplit("_", 1)[1]]) == 4
    for file in files:
        assert b"<Picture" not in (folder / file).read_bytes(), file

    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert (manifest["kind"], manifest["profile"]["id"], manifest["profile"]["neutral"]) == (
        "director-export", "generic", True)
    assert (manifest["profile"]["refSyntax"], manifest["profile"]["promptStyle"], manifest["profile"]["sources"]) == (
        None, None, [])
    assert manifest["scene"] == "scene.json" and manifest["sceneSha256"] == sha(folder / "scene.json")
    assert not {"segments", "prompt", "language"} & manifest.keys()
    assert all("n" not in ref for ref in manifest["references"])
    assert all("prompt" not in shot and shot["sheet"]["sha256"] == sha(folder / shot["sheet"]["file"])
               for shot in manifest["shots"])
    assert (manifest["media"]["whitebox"]["frames"], manifest["media"]["whitebox"]["width"],
            manifest["media"]["whitebox"]["height"]) == (360, 1366, 768)
    assert manifest["figures"] == "proxy" and manifest["plates"]["rule"] == "auto"
    for path in manifest_paths(manifest):
        assert (folder / path).exists(), path


def test_neutral_default_dry_run_prints_the_scene(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, "--dry-run")
    assert code == 0, body
    assert calls == [] and not exports(scene).exists()
    assert "segments" not in body and "prompt" not in body and body["profile"]["neutral"] is True
    data = body["scene"]
    assert (data["kind"], len(data["shots"]), sum(len(s["lines"]) for s in data["shots"])) == ("director-scene", 4, 5)
    ask = next(line for s in data["shots"] for line in s["lines"] if line["id"].endswith("__l_ask"))
    assert (ask["speaker"]["name"], ask["text"], ask["tone"], ask["addressee"]["name"]) == (
        "铁头刘", "掌柜的，酒呢？", "愤怒", "掌柜")
    code, body = cli("director", "export", scene, "--dry-run", "--group", "scene", "--lang", "zh")
    assert code == 0, body
    assert [w for w in body["warnings"] if w["code"] == "EXPORT_OPTIONS_IGNORED"] == [
        {"code": "EXPORT_OPTIONS_IGNORED", "options": ["group", "lang"], "profile": "generic"}]


def test_scene_json_equals_the_plan_and_is_byte_deterministic(monkeypatch, scene):
    fake_export(monkeypatch)
    code, dry = cli("director", "export", scene, "--dry-run")
    assert code == 0, dry
    for name in ("s1", "s2"):
        code, body = cli("director", "export", scene, "--name", name)
        assert code == 0, body
    one, two = exports(scene) / "s1" / "scene.json", exports(scene) / "s2" / "scene.json"
    data = one.read_bytes()
    assert data == two.read_bytes() and b"\r\n" not in data and data.endswith(b"\n")
    assert json.loads(data.decode("utf-8")) == dry["scene"]
    assert data.decode("utf-8") == json.dumps(dry["scene"], ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    assert "铁头刘" in data.decode("utf-8")  # UTF-8 characters, not \u escapes
    scene_data = dry["scene"]
    files = [c["reference"]["file"] for c in scene_data["characters"] if c["reference"]]
    files += [r["file"] for r in scene_data["sceneReferences"]] + [e["file"] for e in scene_data["environmentImages"]]
    assert len(files) == 3 + 6
    for file in files:
        assert not Path(file).is_absolute() and (one.parent / file).is_file(), file
    assert json.loads((one.parent / "manifest.json").read_text(encoding="utf-8"))["sceneSha256"] == sha(one)


GUARD = "The coloured figures in <Video 1> only mark who is who; clothing and appearance come from the pictures."


def test_scene_json_identity_markers_and_h3_colour_lines(monkeypatch, scene):
    """D-09 (05-08): scene.json characters carry marker {color, name}; the neutral bundle has no picture or colour
    prose; the h3 prompts map the colours; `director character --color` before the export changes that marker."""
    fake_export(monkeypatch)
    code, body = cli("director", "export", scene, "--name", "m1")
    assert code == 0, body
    folder = exports(scene) / "m1"
    data = json.loads((folder / "scene.json").read_text(encoding="utf-8"))
    assert [(c["name"], c["marker"]) for c in data["characters"]] == [
        ("铁头刘", {"color": "#1F5FE0", "name": "blue"}), ("掌柜", {"color": "#D92B2B", "name": "red"})]
    for file in bundle_files(folder):
        raw = (folder / file).read_bytes()
        assert b"<Picture" not in raw and b"<Video" not in raw, file
    code, body = cli("director", "export", scene, *H3, "--name", "m2")
    assert code == 0, body
    prompt = (exports(scene) / "m2" / "segments" / "03" / "prompt.txt").read_text(encoding="utf-8")
    assert "is the blue figure." in prompt and "is the red figure." in prompt and prompt.count(GUARD) == 1
    code, body = cli("director", "character", scene, "--node", "掌柜", "--color", "green")
    assert code == 0, body
    code, dry = cli("director", "export", scene, "--dry-run")
    assert code == 0, dry
    assert [c["marker"] for c in dry["scene"]["characters"]] == [
        {"color": "#1F5FE0", "name": "blue"}, {"color": "#1E9E46", "name": "green"}]
    code, h3 = cli("director", "export", scene, *H3, "--dry-run")
    assert code == 0, h3
    assert "is the green figure." in h3["segments"][2]["prompt"] and "is the red figure" not in h3["segments"][2]["prompt"]


def test_h3_unchanged_bundle_layout_plus_scene_json(monkeypatch, scene):
    """--profile h3 keeps the model layout (prompt.md, segments/NN, <Picture N>) and also writes scene.json."""
    fake_export(monkeypatch)
    code, dry = cli("director", "export", scene, "--dry-run")
    assert code == 0, dry
    code, body = cli("director", "export", scene, *H3, "--name", "h")
    assert code == 0, body
    folder = exports(scene) / "h"
    assert body["profile"] == "h3" and body["prompt"] == str(folder / "prompt.md") and len(body["segments"]) == 3
    files = bundle_files(folder)
    assert {"prompt.md", "scene.json", "segments/01/prompt.txt", "segments/01/refs.json",
            "segments/03/whitebox.mp4"} <= set(files)
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["profile"]["neutral"] is False and manifest["segments"]["profile"]["neutral"] is False
    assert manifest["language"] == "en" and manifest["prompt"]["file"] == "prompt.md"
    assert [ref["n"] for ref in manifest["references"]] == [1, 2, 3]
    assert manifest["scene"] == "scene.json" and manifest["sceneSha256"] == sha(folder / "scene.json")
    # the same scene data as the neutral export (both plate rules auto)
    assert json.loads((folder / "scene.json").read_text(encoding="utf-8")) == dry["scene"]
    assert PICTURE.search((folder / "segments" / "01" / "prompt.txt").read_text(encoding="utf-8"))


# ---------------------------------------------------------------- environment plates (D-15 part 1, 04-21)

PLATES_AUTO = ["plate_cam_follow_f0", "plate_cam_follow_f71", "plate_cam_follow_f143", "plate_cam_master_f144",
               "plate_cam_ots_f276", "plate_cam_cu_zhang_f300"]
PLATES_FIRST = ["plate_cam_follow_f0", "plate_cam_master_f144", "plate_cam_ots_f276", "plate_cam_cu_zhang_f300"]


def test_plates_bundle_manifest_and_refs_rows(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, *H3, "--name", "plates")
    assert code == 0, body
    folder = exports(scene) / "plates"
    (call,) = calls
    stills = call["job"]["stills"]
    assert [s["file"] for s in stills] == [f"plates/{plate}.png" for plate in PLATES_AUTO]
    assert all((s["width"], s["height"], s["hideCharacters"]) == (896, 512, True) for s in stills)
    assert sorted(p.name for p in (folder / "plates").iterdir()) == sorted(f"{plate}.png" for plate in PLATES_AUTO)
    assert body["plates"] == [str(folder / "plates" / f"{plate}.png") for plate in PLATES_AUTO]

    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    plates = manifest["plates"]
    assert (plates["rule"], plates["anchor"]) == ("auto", "plate_cam_master_f144")
    assert [item["id"] for item in plates["items"]] == PLATES_AUTO
    first = plates["items"][0]
    assert {key: first[key] for key in ("cameraNodeId", "frame", "role", "file", "width", "height")} == {
        "cameraNodeId": "cam_follow", "frame": 0, "role": "first", "file": "plates/plate_cam_follow_f0.png",
        "width": 896, "height": 512}
    assert first["cutIds"] == ["phase31_camera__c_c1"]
    for item in plates["items"]:
        assert item["sha256"] == sha(folder / item["file"]), item["id"]
    assert len({item["sha256"] for item in plates["items"]}) == 6  # the fake writes a different grey per plate

    items = manifest["segments"]["items"]
    assert [[p.get("plateId") for p in item["pictures"] if p.get("plateId")] for item in items] == [
        PLATES_AUTO[:3], PLATES_AUTO[3:4], PLATES_AUTO[4:]]
    for item in items:
        refs = json.loads((folder / item["refs"]).read_text(encoding="utf-8"))
        rows = [ref for ref in refs if ref.get("kind") == "plate"]
        assert [ref["plateId"] for ref in rows] == [p["plateId"] for p in item["pictures"] if "plateId" in p]
        for ref in rows:
            plate = next(p for p in plates["items"] if p["id"] == ref["plateId"])
            assert ref == {"n": ref["n"], "picture": f"<Picture {ref['n']}>", "kind": "plate",
                           "plateId": plate["id"], "file": f"../../plates/{plate['id']}.png",
                           "bind": {"type": "plate", "cameraNodeId": plate["cameraNodeId"], "frame": plate["frame"]}}
            assert (folder / item["dir"] / ref["file"]).resolve() == (folder / plate["file"]).resolve()
        assert all("kind" not in ref and ref["refId"] for ref in refs if ref not in rows)
        text = (folder / item["prompt"]["file"]).read_text(encoding="utf-8")
        assert {int(n) for n in PICTURE.findall(text)} == {ref["n"] for ref in refs}
        assert [ref["n"] for ref in refs] == list(range(1, len(refs) + 1))

    prompt = (folder / "prompt.md").read_text(encoding="utf-8")
    assert "## Plates\n\n- anchor: plate_cam_master_f144\n\n| Plate | Frame | Role | File |" in prompt
    assert "| plate_cam_follow_f71 | 71 | middle | plates/plate_cam_follow_f71.png |" in prompt
    # the bundle prompt numbers only the references (plates are per segment)
    assert {int(n) for n in PICTURE.findall(prompt)} == {ref["n"] for ref in manifest["references"]}
    assert any(w["code"] == "PLATE_SETTING_EMPTY" for w in manifest["warnings"])


def test_plates_none_keeps_the_previous_bundle_and_first_gives_one_per_cut(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, *H3, "--name", "none", "--plates", "none")
    assert code == 0, body
    folder = exports(scene) / "none"
    assert "stills" not in calls[-1]["job"] and "plates" not in body
    assert not (folder / "plates").exists()
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert "plates" not in manifest
    items = manifest["segments"]["items"]
    assert [len(item["pictures"]) for item in items] == [2, 3, 3]
    assert all(set(p) == {"n", "refId"} for item in items for p in item["pictures"])
    for item in items:
        refs = json.loads((folder / item["refs"]).read_text(encoding="utf-8"))
        assert all(set(ref) == {"n", "picture", "refId", "file", "bind"} for ref in refs)
    assert "## Plates" not in (folder / "prompt.md").read_text(encoding="utf-8")
    assert not any(w["code"] == "PLATE_SETTING_EMPTY" for w in manifest["warnings"])
    code, dry = cli("director", "export", scene, *H3, "--plates", "none", "--dry-run")
    assert (code, "plates" in dry) == (0, False), dry
    assert [len(s["pictures"]) for s in dry["segments"]] == [2, 3, 3]

    code, body = cli("director", "export", scene, *H3, "--name", "first", "--plates", "first")
    assert code == 0, body
    manifest = json.loads((exports(scene) / "first" / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["plates"]["rule"] == "first"
    assert [item["id"] for item in manifest["plates"]["items"]] == PLATES_FIRST
    assert [len(item["cutIds"]) for item in manifest["plates"]["items"]] == [1, 1, 1, 1]
    assert sorted(p.stem for p in (exports(scene) / "first" / "plates").iterdir()) == sorted(PLATES_FIRST)


def test_plates_default_follows_the_profile_and_its_override(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, "--dry-run", "--profile", "generic")
    assert (code, body["plates"]["rule"], len(body["plates"]["items"])) == (0, "auto", 6), body
    write_json(scene / ".topview-3d" / "profiles.json", {"h3": {"plateFrames": "first"}})
    code, body = cli("director", "export", scene, *H3, "--dry-run")
    assert (code, body["plates"]["rule"], body["profile"]["overridden"]) == (0, "first", ["plateFrames"]), body
    code, body = cli("director", "export", scene, *H3, "--dry-run", "--plates", "auto")
    assert (code, len(body["plates"]["items"])) == (0, 6), body
    write_json(scene / ".topview-3d" / "profiles.json", {"h3": {"plateFrames": "none"}})
    code, body = cli("director", "export", scene, *H3, "--dry-run")
    assert (code, body["code"], body["details"]["field"]) == (2, "EXPORT_PROFILE_INVALID", "plateFrames"), body
    code, body = cli("director", "export", scene, *H3, "--plates", "every")
    assert (code, body["code"]) == (2, "USAGE_INVALID"), body
    assert calls == [] and not exports(scene).exists()


@pytest.mark.parametrize("fault", ["size", "missing"])
def test_plates_checked_after_rendering_and_cleaned_up(monkeypatch, scene, fault):
    if fault == "size":
        fake_export(monkeypatch, plate_size=(1366, 768))
    else:
        fake_export(monkeypatch, skip_plate=2)
    code, body = cli("director", "export", scene, *H3, "--name", "bad")
    assert (code, body["code"]) == (1, "RENDER_FAILED"), body
    assert body["details"]["expected"] == {"width": 896, "height": 512}
    if fault == "size":
        assert body["details"]["file"] == "plates/plate_cam_follow_f0.png"
        assert body["details"]["actual"] == {"width": 1366, "height": 768}
    else:
        assert body["details"]["file"] == "plates/plate_cam_follow_f143.png"
    assert export_folders(scene) == []


# ---------------------------------------------------------------- scene grouping and anchor plate (D-19, D-20, 04-23)

def drop_scene_reference(root: Path) -> None:
    """Unbind the scene reference make_project binds: the references are then one per character (D-20)."""
    code, body = cli("director", "export", root, "--dry-run", "--plates", "none")
    assert code == 0, body
    for reference in body["references"]:
        if reference["bind"]["type"] == "scene":
            code, out = cli("director", "ref-remove", root, "--scene", "--id", reference["id"])
            assert code == 0, out


def test_export_group_scene(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    code, body = cli("director", "export", scene, *H3, "--group", "scene", "--max", "362f", "--dry-run")
    assert code == 0, body
    assert body["group"] == "scene"
    assert [(s["keptFrames"], s["renderedFrames"], len(s["cutIds"])) for s in body["segments"]] == [(360, 362, 4)]
    code, body = cli("director", "export", scene, *H3, "--group", "scene")
    assert (code, body["code"]) == (2, "EXPORT_SCENE_TOO_LONG"), body
    assert {k: body["details"][k] for k in ("frames", "maxFrames", "profileLimitFrames")} == {
        "frames": 360, "maxFrames": 243, "profileLimitFrames": 719}
    assert "--group cuts" in body["error"]
    assert calls == [] and not exports(scene).exists()

    code, body = cli("director", "export", scene, *H3, "--group", "scene", "--max", "362f", "--name", "sc")
    assert code == 0, body
    manifest = json.loads((exports(scene) / "sc" / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["segments"]["group"] == "scene"
    [item] = manifest["segments"]["items"]
    assert (item["keptFrames"], item["renderedFrames"], item["whitebox"]["frames"]) == (360, 362, 362)
    prompt = (exports(scene) / "sc" / "segments" / "01" / "prompt.txt").read_text(encoding="utf-8")
    # setting line, the D-09 colour mapping (two characters + guard), then one line per cut
    assert prompt.splitlines()[3] == GUARD
    assert [line[:line.index("]") + 1] for line in prompt.splitlines()[4:]] == [
        "[0:00-0:06]", "[0:06-0:11.5]", "[0:11.5-0:12.5]", "[0:12.5-0:15]"]
    code, body = cli("director", "export", scene, *H3, "--name", "cu")
    assert code == 0, body
    manifest = json.loads((exports(scene) / "cu" / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["segments"]["group"] == "cuts" and len(manifest["segments"]["items"]) == 3
    code, body = cli("director", "export", scene, *H3, "--group", "all", "--dry-run")
    assert (code, body["code"]) == (2, "USAGE_INVALID"), body


def test_export_plates_anchor(monkeypatch, scene):
    calls = fake_export(monkeypatch)
    drop_scene_reference(scene)
    code, body = cli("director", "export", scene, *H3, "--plates", "anchor", "--name", "an")
    assert code == 0, body
    folder = exports(scene) / "an"
    assert sorted(p.name for p in (folder / "plates").iterdir()) == ["plate_cam_master_f144.png"]
    assert [s["file"] for s in calls[-1]["job"]["stills"]] == ["plates/plate_cam_master_f144.png"]
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["plates"]["rule"] == "anchor" and manifest["plates"]["anchor"] == "plate_cam_master_f144"
    assert [p["id"] for p in manifest["plates"]["items"]] == ["plate_cam_master_f144"]
    assert len(manifest["segments"]["items"]) == 3
    for item in manifest["segments"]["items"]:
        rows = json.loads((folder / item["refs"]).read_text(encoding="utf-8"))
        assert (rows[0]["n"], rows[0]["kind"], rows[0]["plateId"]) == (1, "plate", "plate_cam_master_f144")
        assert [row["bind"]["type"] for row in rows[1:]] == ["character"] * (len(rows) - 1)
        prompt = (folder / item["prompt"]["file"]).read_text(encoding="utf-8")
        assert prompt.startswith("Setting: the room in <Picture 1>.\n") and "The background matches" not in prompt

    code, body = cli("director", "export", scene, *H3, "--group", "scene", "--plates", "anchor", "--max", "362f",
                     "--dry-run")
    assert code == 0, body
    [segment] = body["segments"]
    assert [p.get("plateId") or p.get("refId") for p in segment["pictures"]][0] == "plate_cam_master_f144"
    assert len(segment["pictures"]) == 3


def test_scene_too_long_is_documented():
    from topview_3d_cli.local_director import NODE_CODES
    from topview_3d_cli.local_errors import ERROR_CODES

    assert NODE_CODES["EXPORT_SCENE_TOO_LONG"] == "EXPORT_SCENE_TOO_LONG"
    assert ERROR_CODES["EXPORT_SCENE_TOO_LONG"][0] == 2
    docs = (Path(__file__).resolve().parents[3] / "docs" / "topview-3d-cli.md").read_text(encoding="utf-8")
    assert "| `EXPORT_SCENE_TOO_LONG` | 2 |" in docs
    assert "[--group cuts\\|scene]" in docs and "--plates auto\\|first\\|none\\|anchor" in docs


def test_export_help_lists_group_and_anchor(capsys):
    assert local_cli.main(["director", "export", "--help"]) == 0
    text = capsys.readouterr().out
    assert "--group" in text and "scene" in text and "anchor" in text


def test_plates_export_module_is_offline():
    source = (Path(__file__).resolve().parents[1] / "local_director_export.py").read_text(encoding="utf-8")
    assert not re.search(r"http\.client|urllib|socket", source)


# ---------------------------------------------------------------- real Chromium exports

def chromium_missing() -> str | None:
    code, report = cli("doctor", "--json")
    if not report["checks"].get("chromium", {}).get("ok"):
        return "doctor --json reports Chromium missing; run `topview-3d-cli browser ensure`"
    return None


def real_export(root: Path, *argv) -> dict:
    code, body = cli("director", "export", root, *argv)
    if body.get("code") == "EXPORT_ENCODER_UNAVAILABLE":
        pytest.skip("this Chromium cannot encode H.264 (canEncodeWhitebox false)")
    assert code == 0, body
    return body


@pytest.fixture(scope="module")
def real(tmp_path_factory):
    """The bound export fixture exported twice in Chromium (names a and b)."""
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")
    with pytest.MonkeyPatch.context() as patch:
        patch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
        reason = chromium_missing()
        if reason:
            pytest.skip(reason)
        base = tmp_path_factory.mktemp("real")
        root = make_project(base / "scene", base / "images")
        first = real_export(root, *H3, "--name", "a")
        second = real_export(root, *H3, "--name", "b")
    return root, first, second


def tiles(folder: Path) -> dict[str, str]:
    files = [*folder.glob("sheets/cut-*-f*.png"), *folder.glob("segments/*/f*.png")]
    return {str(path.relative_to(folder)).replace("\\", "/"): sha(path) for path in files}


def test_real_export_whitebox_and_segment_clips(real):
    root, first, second = real
    folder = Path(first["exportDir"])
    info = mp4_info(folder / "whitebox.mp4")
    assert (info["codec"], info["width"], info["height"], info["frames"]) == ("avc1", 910, 512, 360)  # D-22
    assert info["seconds"] == pytest.approx(15.0, abs=0.05)
    clips = [mp4_info(folder / "segments" / f"{n:02d}" / "whitebox.mp4") for n in (1, 2, 3)]
    assert [(c["frames"], c["width"], c["height"]) for c in clips] == [(158, 896, 512), (141, 896, 512),
                                                                        (90, 896, 512)]
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["media"]["whitebox"]["sha256"] == sha(folder / "whitebox.mp4")
    assert first["blockedRequests"] == []
    first_tiles, second_tiles = tiles(folder), tiles(Path(second["exportDir"]))
    assert len(first_tiles) == 12 + 9
    assert first_tiles == second_tiles  # deterministic frames across runs
    for file in ("prompt.md", "segments/01/prompt.txt", "segments/03/refs.json"):
        assert (folder / file).read_bytes() == (Path(second["exportDir"]) / file).read_bytes()


def test_camera_moves_in_whitebox(real):
    root, first, _ = real
    folder = Path(first["exportDir"])
    shots = {shot["cutId"].rsplit("__", 1)[1]: shot for shot in
             json.loads((folder / "manifest.json").read_text(encoding="utf-8"))["shots"]}
    assert shots["c_c1"]["move"]["kind"] == "follow"
    follow = [sha(folder / f"sheets/cut-phase31_camera__c_c1-f{frame}.png") for frame in (0, 143)]
    push_in = [sha(folder / f"sheets/cut-phase31_camera__c_c4-f{frame}.png") for frame in (300, 359)]
    assert follow[0] != follow[1] and push_in[0] != push_in[1]
    # Past the scene end the camera holds frame 359's framing: segment 3's kept end and rendered end look the same.
    assert sha(folder / "segments/03/f83.png") == sha(folder / "segments/03/f89.png")


def test_real_export_proxy_differs_from_mannequin(real, monkeypatch):
    """EXP-06: the default H3 export draws proxies (tiles a/b equal, see above); the mannequin export differs."""
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    root, first, _ = real
    assert first["figures"] == "proxy"
    mannequin = real_export(root, *H3, "--name", "m", "--figures", "mannequin")
    assert mannequin["figures"] == "mannequin"
    proxy_tiles, mannequin_tiles = tiles(Path(first["exportDir"])), tiles(Path(mannequin["exportDir"]))
    assert proxy_tiles.keys() == mannequin_tiles.keys()
    same = sorted(file for file in proxy_tiles if proxy_tiles[file] == mannequin_tiles[file])
    assert same == [], same
    manifest = json.loads((Path(mannequin["exportDir"]) / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["figures"] == "mannequin"


def test_explicit_end_frame_renders_every_cut_to_its_end(tmp_path):
    """CAM-01 carry-over: the c4 camera's move ends at 330, yet the export renders c4 through frame 359."""
    reason = chromium_missing()
    if reason:
        pytest.skip(reason)

    def trim(doc):
        clip = next(c for c in doc["content"]["timeline"]["animation"]["cameraMotionClips"]
                    if c["id"].endswith("__c_c4__move"))
        clip["frameEnd"] = 330

    root = adopted(tmp_path, "trimmed", trim)
    body = real_export(root, *H3, "--name", "trim")
    folder = Path(body["exportDir"])
    assert mp4_info(folder / "whitebox.mp4")["frames"] == 360
    assert (folder / "sheets/cut-phase31_camera__c_c4-f359.png").is_file()
    assert mp4_info(folder / "segments/03/whitebox.mp4")["frames"] == 90 and body["whitebox"]["frames"] == 360


def test_real_export_plates(tmp_path, monkeypatch):
    """D-15 part 1 in Chromium: the set fixture (tavern set + setting) exports six grey plates at the segment size,
    each the empty set (no character) from its camera, listed with matching sha256 in the manifest."""
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    reason = chromium_missing()
    if reason:
        pytest.skip(reason)
    document = json.loads((FIXTURES / "director-export-set-scene.json").read_text(encoding="utf-8"))
    root = make_project(tmp_path / "set", tmp_path / "images", document)
    body = real_export(root, *H3, "--name", "plates", "--short-side", "768")  # full size stays available (D-22)
    folder = Path(body["exportDir"])
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert [item["id"] for item in manifest["plates"]["items"]] == PLATES_AUTO
    assert manifest["setting"]["text"] == "a dim wooden village tavern at night, lit by oil lamps"
    assert manifest["sizes"] == {"whitebox": {"width": 1366, "height": 768}, "segment": {"width": 1376, "height": 768}}
    info = mp4_info(folder / "segments" / "01" / "whitebox.mp4")
    assert (info["width"], info["height"]) == (1376, 768)
    for item in manifest["plates"]["items"]:
        data = (folder / item["file"]).read_bytes()
        assert data[:8] == b"\x89PNG\r\n\x1a\n" and struct.unpack(">II", data[16:24]) == (1376, 768), item["id"]
        assert item["sha256"] == sha(folder / item["file"])
    assert len({item["sha256"] for item in manifest["plates"]["items"]}) == 6
    # segment 1's first tile is the same frame and camera as plate f0, with 铁头刘 in it
    assert sha(folder / "segments/01/f0.png") != manifest["plates"]["items"][0]["sha256"]
    assert not any(w["code"] == "PLATE_SETTING_EMPTY" for w in manifest["warnings"])
    assert body["blockedRequests"] == []


def test_real_export_neutral(real, monkeypatch):
    """D-23 in Chromium: the default export renders the whitebox at the scene fps with exactly the cut frames (360,
    no padding) at 1366x768, the cut sheets and six grey plates; scene.json matches the manifest hash."""
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    root, _, _ = real
    body = real_export(root, "--name", "neutral")
    folder = Path(body["exportDir"])
    info = mp4_info(folder / "whitebox.mp4")
    assert (info["codec"], info["width"], info["height"], info["frames"]) == ("avc1", 1366, 768, 360)
    assert info["seconds"] == pytest.approx(15.0, abs=0.05)
    assert not (folder / "segments").exists() and not (folder / "prompt.md").exists()
    assert len(list(folder.glob("sheets/cut-*.png"))) == 4 + 12
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert [item["id"] for item in manifest["plates"]["items"]] == PLATES_AUTO
    for item in manifest["plates"]["items"]:
        data = (folder / item["file"]).read_bytes()
        assert struct.unpack(">II", data[16:24]) == (1366, 768), item["id"]
    assert manifest["sceneSha256"] == sha(folder / "scene.json")
    assert body["blockedRequests"] == []


def test_export_to_exports_folder_and_out(real, monkeypatch, tmp_path):
    """D-04: with an exports folder the bundle goes to <exports>/<project folder name>/<id>; --out names the bundle
    folder itself (dry run writes nothing; an existing folder is EXPORT_EXISTS)."""
    from topview_3d_cli.local_studio import studio_project_id

    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    monkeypatch.setenv("TOPVIEW3D_EXPORTS_DIR", str(tmp_path / "x"))
    root, _, _ = real
    before = export_folders(root)
    body = real_export(root, "--name", "t1")
    folder = tmp_path / "x" / root.name / "t1"
    assert Path(body["exportDir"]) == folder and (folder / "whitebox.mp4").is_file()
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["source"]["projectId"] == studio_project_id(root)
    assert export_folders(root) == before
    code, dry = cli("director", "export", root, "--out", tmp_path / "o" / "b", "--dry-run")
    assert code == 0 and Path(dry["exportDir"]) == tmp_path / "o" / "b" and not (tmp_path / "o").exists()
    code, error = cli("director", "export", root, "--out", folder)
    assert (code, error["code"]) == (2, "EXPORT_EXISTS")
