"""director review: per-cut review sheets (payload, errors, cleanup, one real render)."""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
from pathlib import Path

import pytest

from topview_3d_cli import local_cli
from topview_3d_cli.local_project import adopt_edit, init_project
from topview_3d_cli.tests.test_director_cli import TWO_CUTS, add_close_camera, fixture, run, write_json
from topview_3d_cli.tests.test_director_cli import environment  # noqa: F401  autouse: needs node + built builder

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
REAL_RUN = subprocess.run


@pytest.fixture
def bare(tmp_path):
    """The shared fixture without any cut list."""
    root = tmp_path / "scene"
    init_project(root)
    adopt_edit(root, {"document": fixture()})
    return root


@pytest.fixture
def scene(capsys, bare, tmp_path):
    """The shared fixture with two cuts: cut_1 [0,119] on 主相机, cut_2 [120,239] on 掌柜特写."""
    add_close_camera(capsys, bare, tmp_path)
    code, body = run(capsys, "director", "cuts", bare, write_json(tmp_path / "cuts.json", TWO_CUTS))
    assert code == 0, body
    return bare


def fake_review(monkeypatch, *, returncode: int = 0, stderr: str = ""):
    """Answer director-review without Chromium; a failing fake first writes into outputDir like a partial run."""
    calls = []

    def fake_run(argv, **kwargs):
        if len(argv) > 2 and argv[2] == "director-review":
            body = json.loads(Path(argv[-1]).read_text(encoding="utf-8"))
            calls.append(body)
            if returncode:
                Path(body["outputDir"]).mkdir(parents=True)
                (Path(body["outputDir"]) / "cut-cut_1-f0.png").write_bytes(PNG_SIGNATURE)
                return subprocess.CompletedProcess(argv, returncode, stdout="", stderr=stderr)
            answer = {"outputDir": body["outputDir"], "manifest": str(Path(body["outputDir"]) / "render.json"),
                      "sceneSequence": body["sceneSequence"],
                      "cuts": [{"cutId": cut_id, "cameraNodeId": "camera_1", "cameraName": "主相机", "title": cut_id,
                                "sheet": {"path": "sheet.png", "sha256": "0" * 64, "sizeBytes": 1}, "frames": []}
                               for cut_id in body.get("cutIds") or ["cut_1", "cut_2"]],
                      "blank": False, "blockedRequests": [],
                      "warnings": ["Mediabunny was loaded twice", "page: something real"]}
            return subprocess.CompletedProcess(argv, 0, stdout=json.dumps(answer, ensure_ascii=False), stderr="")
        return REAL_RUN(argv, **kwargs)

    monkeypatch.setattr(local_cli.subprocess, "run", fake_run)
    return calls


def run_dirs(root: Path) -> list[Path]:
    renders = root / ".topview-3d" / "renders"
    return sorted(renders.iterdir()) if renders.is_dir() else []


# ---------------------------------------------------------------- payload (fake Chromium)

def test_payload_is_a_render_run_of_the_stored_scene(capsys, monkeypatch, scene):
    calls = fake_review(monkeypatch)
    code, body = run(capsys, "director", "review", scene)
    assert code == 0, body
    (payload,) = calls
    assert {"document", "fcurves", "sceneSequence", "outputDir", "localAssets", "metadata"} <= set(payload)
    assert "cutIds" not in payload and "width" not in payload and "height" not in payload
    assert re.search(r"[\\/]\.topview-3d[\\/]renders[\\/][0-9a-f]{32}$", payload["outputDir"])
    assert isinstance(payload["localAssets"], dict)
    assert re.fullmatch(r"[0-9a-f]{64}", payload["metadata"]["documentSha256"])
    assert payload["sceneSequence"] == body["sceneSequence"]
    assert body["ok"] is True and body["runId"] == Path(payload["outputDir"]).name
    assert [cut["cutId"] for cut in body["cuts"]] == ["cut_1", "cut_2"]
    assert body["warnings"] == ["page: something real"]  # benign headless-page noise filtered
    assert body["blank"] is False and body["manifest"].endswith("render.json")


def test_cut_and_size_flags_reach_the_payload(capsys, monkeypatch, scene):
    calls = fake_review(monkeypatch)
    code, body = run(capsys, "director", "review", scene, "--cut", "cut_2", "--width", "320", "--height", "180")
    assert code == 0, body
    assert calls[0]["cutIds"] == ["cut_2"] and (calls[0]["width"], calls[0]["height"]) == (320, 180)
    assert [cut["cutId"] for cut in body["cuts"]] == ["cut_2"]


# ---------------------------------------------------------------- errors before Chromium

def test_a_scene_without_cuts_fails_before_chromium(capsys, monkeypatch, bare):
    calls = fake_review(monkeypatch)
    code, body = run(capsys, "director", "review", bare)
    assert (code, body["code"]) == (2, "DIRECTOR_NO_CUTS") and "director cuts" in body["error"]
    assert calls == [] and run_dirs(bare) == []


def test_an_unknown_cut_fails_before_chromium(capsys, monkeypatch, scene):
    calls = fake_review(monkeypatch)
    code, body = run(capsys, "director", "review", scene, "--cut", "cut_1", "--cut", "nope")
    assert (code, body["code"]) == (2, "DIRECTOR_CUT_NOT_FOUND")
    assert body["details"] == {"cutId": "nope", "known": ["cut_1", "cut_2"]}
    assert calls == [] and run_dirs(scene) == []


# ---------------------------------------------------------------- renderer failures

def test_a_renderer_failure_is_render_failed_and_leaves_no_run(capsys, monkeypatch, scene):
    calls = fake_review(monkeypatch, returncode=1, stderr="Error: boom\n    at runDirectorReview (directorReview.mjs:1:1)")
    code, body = run(capsys, "director", "review", scene)
    assert (code, body["code"]) == (1, "RENDER_FAILED") and body["error"] == "boom"
    assert body["details"]["reason"] == "boom" and body["details"]["command"] == "director-review"
    assert len(calls) == 1 and run_dirs(scene) == []


def test_missing_chromium_is_browser_not_installed(capsys, monkeypatch, scene):
    fake_review(monkeypatch, returncode=1,
                stderr="browserType.launch: Executable doesn't exist at C:\\ms-playwright\\chrome.exe")
    code, body = run(capsys, "director", "review", scene)
    assert (code, body["code"]) == (1, "BROWSER_NOT_INSTALLED") and run_dirs(scene) == []


def test_node_review_errors_keep_their_codes(capsys, monkeypatch, scene):
    """Should the Python pre-check ever miss, Node's thrown codes still map to the same CLI codes."""
    fake_review(monkeypatch, returncode=1, stderr="Error: DIRECTOR_CUT_NOT_FOUND:cut_9")
    code, body = run(capsys, "director", "review", scene)
    assert (code, body["code"], body["details"]) == (2, "DIRECTOR_CUT_NOT_FOUND", {"cutId": "cut_9"})
    fake_review(monkeypatch, returncode=1, stderr="Error: DIRECTOR_NO_CUTS")
    code, body = run(capsys, "director", "review", scene)
    assert (code, body["code"]) == (2, "DIRECTOR_NO_CUTS") and run_dirs(scene) == []


# ---------------------------------------------------------------- one real render

def chromium_ready(capsys) -> bool:
    local_cli.main(["doctor", "--json"])
    report = json.loads(capsys.readouterr().out)
    return bool(report["checks"].get("chromium", {}).get("ok"))


def test_real_review_sheets_are_readable_pngs_listed_as_a_render_run(capsys, scene):
    if not chromium_ready(capsys):
        pytest.skip("doctor --json reports Chromium missing; run `topview-3d-cli browser ensure`")
    code, body = run(capsys, "director", "review", scene)
    assert code == 0, body
    assert [(cut["cutId"], cut["cameraNodeId"]) for cut in body["cuts"]] == [
        ("cut_1", "camera_1"), ("cut_2", "cam_cu_zhang")]
    images = [cut["sheet"] for cut in body["cuts"]] + [frame for cut in body["cuts"] for frame in cut["frames"]]
    assert len(images) == 2 + 6
    for image in images:
        data = Path(image["path"]).read_bytes()
        assert data.startswith(PNG_SIGNATURE) and hashlib.sha256(data).hexdigest() == image["sha256"]
    assert [frame["frame"] for frame in body["cuts"][0]["frames"]] == [0, 59, 119]
    assert body["blank"] is False
    run_dir = scene / ".topview-3d" / "renders" / body["runId"]
    manifest = json.loads((run_dir / "render.json").read_text(encoding="utf-8"))
    assert manifest["kind"] == "director-review" and manifest["runId"] == body["runId"]

    code, listed = run(capsys, "renders", "list", scene)
    assert code == 0 and [row["runId"] for row in listed["runs"]] == [body["runId"]]
    code, shown = run(capsys, "renders", "show", scene, body["runId"])
    assert code == 0, shown
    assert Path(shown["path"]).resolve() == Path(body["cuts"][0]["sheet"]["path"]).resolve()
    assert shown["sha256"] == body["cuts"][0]["sheet"]["sha256"]
