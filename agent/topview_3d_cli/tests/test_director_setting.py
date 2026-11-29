"""director setting (EXP-06, D-16): the scene setting text is written through the one staged director write, kept
next to scene references, listed by show, refused when empty, too long or multi-line, and recorded in the export
manifest; the removed plates codes stay out of the error table and the docs (D-24)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from topview_3d_cli import local_cli
from topview_3d_cli.local_errors import ERROR_CODES
from topview_3d_cli.local_project import adopt_edit, init_project, open_project
from topview_3d_cli.tests.test_director_cli import environment  # noqa: F401  autouse: needs node + built builder
from topview_3d_cli.tests.test_director_export import exports, fake_export, make_project
from topview_3d_cli.tests.test_director_refs import png, ref_id
from topview_3d_cli.tests.test_local_cli import state_bytes

FIXTURES = Path(__file__).resolve().parents[1] / "contracts" / "director-v1" / "fixtures"
DOCS = Path(__file__).resolve().parents[3] / "docs" / "topview-3d-cli.md"
TAVERN = "a dim wooden village tavern at night, lit by oil lamps"


@pytest.fixture
def scene(tmp_path):
    """The shared Phase 2 fixture (no content.director)."""
    root = tmp_path / "scene"
    init_project(root)
    adopt_edit(root, {"document": json.loads((FIXTURES / "director-scene.json").read_text(encoding="utf-8"))})
    return root


def run(capsys, *argv):
    code = local_cli.main([str(item) for item in argv])
    captured = capsys.readouterr()
    return code, json.loads(captured.out or captured.err)


def director(root: Path) -> dict | None:
    return open_project(root).store.assemble()["document"]["content"].get("director")


def test_setting_is_stored_and_a_repeat_writes_nothing(capsys, scene):
    code, body = run(capsys, "director", "setting", scene, "--text", TAVERN)
    assert code == 0 and body["operationCount"] == 1, body
    assert body["resolved"] == [{"kind": "setting", "text": TAVERN, "seed": None}]
    assert director(scene) == {"setting": {"text": TAVERN}}
    code, body = run(capsys, "director", "setting", scene, "--text", TAVERN)
    assert code == 0 and body["operationCount"] == 0, body

    code, body = run(capsys, "director", "setting", scene, "--text", TAVERN, "--seed", 7)
    assert code == 0 and body["operationCount"] == 1, body
    assert director(scene) == {"setting": {"text": TAVERN, "seed": 7}}


def test_clear_removes_only_the_setting_and_keeps_a_scene_reference(capsys, scene, tmp_path):
    image = png(tmp_path / "tavern.png")
    code, body = run(capsys, "director", "ref", scene, "--scene", "--image", image, "--description", "a tavern")
    assert code == 0, body
    code, body = run(capsys, "director", "setting", scene, "--text", TAVERN, "--seed", 7)
    assert code == 0, body
    assert [r["id"] for r in director(scene)["references"]] == [ref_id(image)]

    code, body = run(capsys, "director", "setting", scene, "--clear")
    assert code == 0 and body["operationCount"] == 1, body
    assert "setting" not in director(scene)
    assert [r["id"] for r in director(scene)["references"]] == [ref_id(image)]
    code, body = run(capsys, "director", "setting", scene, "--clear")
    assert code == 0 and body["operationCount"] == 0, body


def test_clear_of_the_only_content_director_key_reaches_the_store(capsys, scene):
    code, body = run(capsys, "director", "setting", scene, "--text", TAVERN)
    assert code == 0, body
    code, body = run(capsys, "director", "setting", scene, "--clear")
    assert code == 0 and body["operationCount"] == 1, body
    assert director(scene) == {}
    code, body = run(capsys, "director", "show", scene)
    assert code == 0 and body["setting"] is None, body


@pytest.mark.parametrize("text", ["", "   ", "x" * 301, "two\nlines"])
def test_bad_text_refuses_and_writes_nothing(capsys, scene, text):
    before = state_bytes(scene)
    code, body = run(capsys, "director", "setting", scene, "--text", text)
    assert (code, body["code"]) == (2, "DIRECTOR_EDIT_INVALID"), body
    assert state_bytes(scene) == before


def test_usage_text_with_clear_neither_and_bad_seed(capsys, scene):
    before = state_bytes(scene)
    for argv in (("--text", TAVERN, "--clear"), (), ("--clear", "--seed", 7), ("--text", TAVERN, "--seed", -1),
                 ("--text", TAVERN, "--seed", 2 ** 31)):
        code, body = run(capsys, "director", "setting", scene, *argv)
        assert code == 2 and body["code"] in ("USAGE_INVALID", "DIRECTOR_EDIT_INVALID"), (argv, body)
    assert run(capsys, "director", "setting", scene, "--text", TAVERN, "--clear")[1]["code"] == "USAGE_INVALID"
    assert state_bytes(scene) == before
    assert local_cli.main(["director", "setting", "--help"]) == 0
    assert "--clear" in capsys.readouterr().out


def test_show_lists_the_setting_and_dry_run_writes_nothing(capsys, scene):
    code, body = run(capsys, "director", "show", scene)
    assert code == 0 and body["setting"] is None, body
    before = state_bytes(scene)
    code, body = run(capsys, "director", "setting", scene, "--text", TAVERN, "--seed", 7, "--dry-run")
    assert code == 0 and body["dryRun"] is True and body["operationCount"] == 1, body
    assert state_bytes(scene) == before
    run(capsys, "director", "setting", scene, "--text", TAVERN, "--seed", 7)
    code, body = run(capsys, "director", "show", scene)
    assert body["setting"] == {"text": TAVERN, "seed": 7}


def test_export_manifest_records_the_setting(monkeypatch, capsys, tmp_path):
    root = make_project(tmp_path / "export", tmp_path / "images")
    fake_export(monkeypatch)
    code, body = run(capsys, "director", "export", root, "--name", "plain")
    assert code == 0, body
    manifest = json.loads((exports(root) / "plain" / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["setting"] is None
    code, body = run(capsys, "director", "setting", root, "--text", TAVERN, "--seed", 7)
    assert code == 0, body
    code, body = run(capsys, "director", "export", root, "--profile", "h3", "--name", "set")  # prompts: h3 (04-25)
    assert code == 0, body
    folder = exports(root) / "set"
    manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["setting"] == {"text": TAVERN, "words": 11}
    assert json.loads((folder / "scene.json").read_text(encoding="utf-8"))["setting"] == TAVERN
    for index in (1, 2, 3):
        prompt = (folder / "segments" / f"0{index}" / "prompt.txt").read_text(encoding="utf-8")
        # the project binds a scene reference: setting text and scene picture share one line (04-17)
        assert prompt.startswith(f"Setting: {TAVERN}, as shown in <Picture 1> ("), prompt
        assert prompt.count("Setting:") == 1, prompt
        # the bundle ships plates since 04-21 (h3 default auto): every shot says which plate its background matches
        assert ("The view moves" if index == 1 else "The background matches") in prompt, prompt
    assert (folder / "prompt.md").read_text(encoding="utf-8").count(TAVERN) == 1


def test_setting_documented_and_plates_codes_gone():
    """D-24 (04-27): plate styling left the tool, so its codes left both tables; the setting command stays."""
    docs = DOCS.read_text(encoding="utf-8")
    for code in ("DIRECTOR_SETTING_MISSING", "PLATES_NOT_STYLED"):
        assert code not in ERROR_CODES
        assert f"`{code}`" not in docs
    assert "topview-3d-cli director setting <dir>" in docs
