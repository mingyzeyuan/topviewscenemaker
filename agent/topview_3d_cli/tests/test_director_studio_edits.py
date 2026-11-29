"""Studio-shaped cut edits and CLI cut commands agree after adopt (fixture studio-cut-gestures.json, SHOT-03)."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from io import StringIO
from pathlib import Path
from typing import Any

import pytest

from topview_3d_cli.local_project import adopt_edit, init_project
from topview_3d_cli.runtime import runtime
from topview_3d_cli.tests.test_director_cli import environment  # noqa: F401  autouse: needs node + built builder
from topview_3d_cli.tests.test_director_export import cli, scene_document

FIXTURES = Path(__file__).resolve().parents[1] / "contracts" / "director-v1" / "fixtures"
GESTURES = json.loads((FIXTURES / "studio-cut-gestures.json").read_text(encoding="utf-8"))
CASES = GESTURES["cases"]

# Studio's DirectorWorkspace.apply in Node: the dist edit core, JSON in and out through files.
APPLY = """
import { readFileSync, writeFileSync } from 'node:fs'
const [distUrl, inPath, outPath] = process.argv.slice(1)
const { applyDirectorEdits } = await import(distUrl)
const { document, fcurves, edits } = JSON.parse(readFileSync(inPath, 'utf8'))
writeFileSync(outPath, JSON.stringify(applyDirectorEdits(document, fcurves, edits)))
"""


@pytest.fixture(scope="module")
def start_project(tmp_path_factory) -> Path:
    """The export fixture adopted, without references (its scene references have no file)."""
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")
    root =tmp_path_factory.mktemp("studio-edits") / "start"
    document = scene_document()
    init_project(root)
    adopt_edit(root, {"document": document})
    for reference in (document["content"].get("director") or {}).get("references") or []:
        code, body = cli("director", "ref-remove", root, "--scene", "--id", reference["id"])
        assert code == 0, body
    return root


def copy_project(start: Path, target: Path) -> Path:
    shutil.copytree(start, target)
    return target


def cli_argv(root: Path, edit: dict[str, Any]) -> list[Any]:
    """The `director cut` / `director cut-remove` command for one gesture edit."""
    if edit["op"] == "cut-remove":
        return ["director", "cut-remove", root, edit["id"]]
    assert edit["op"] == "cut", edit
    argv: list[Any] = ["director", "cut", root]
    for key in ("id", "camera", "start", "end"):
        if key in edit:
            argv += [f"--{key}", edit[key]]
    for key, value in (edit.get("shot") or {}).items():
        argv += [f"--{key}", value]
    return argv


def studio_apply(tmp: Path, document: dict, fcurves: Any, edits: list[dict]) -> dict:
    node = shutil.which("node")
    dist = runtime().builder_dist / "evaluate" / "index.mjs"
    source, target = tmp / "apply-in.json", tmp / "apply-out.json"
    source.write_text(json.dumps({"document": document, "fcurves": fcurves, "edits": edits}), encoding="utf-8")
    done = subprocess.run([node, "--input-type=module", "-e", APPLY, dist.as_uri(), str(source), str(target)],
                          capture_output=True, text=True, encoding="utf-8", timeout=120)
    assert done.returncode == 0, done.stderr
    return json.loads(target.read_text(encoding="utf-8"))


def adopt_stdin(monkeypatch, root: Path, payload: dict) -> tuple[int, dict]:
    monkeypatch.setattr(sys, "stdin", StringIO(json.dumps(payload)))
    return cli("project", "adopt", root, "-")


def shown_cuts(root: Path) -> list[dict]:
    code, body = cli("director", "show", root)
    assert code == 0, body
    return body["cuts"]["list"]


def lint_errors(root: Path) -> list[str]:
    code, body = cli("director", "lint", root)
    assert code == 0, body
    return sorted(issue["code"] for issue in body["issues"] if issue["severity"] == "error")


def ranges(cuts: list[dict]) -> list[dict]:
    return [{"camera": c["cameraNodeId"], "start": c["range"]["start"]["frame"], "end": c["range"]["end"]["frame"]}
            for c in cuts]


def full(cuts: list[dict]) -> list[tuple]:
    return [(c["id"], c["cameraNodeId"], c["range"]["start"]["frame"], c["range"]["end"]["frame"],
             json.dumps(c.get("shot"), sort_keys=True, ensure_ascii=False)) for c in cuts]


def test_fixture_names_the_reorder_reading():
    assert GESTURES["version"] == 1 and GESTURES["scene"] == "director-export-scene.json"
    assert "reorder read as boundary moves + re-assign + swap" in GESTURES["notes"]
    assert {"assign-middle-range", "assign-across-boundary", "boundary-right", "boundary-left", "split",
            "remove-first", "remove-middle", "reassign", "swap"} <= {case["name"] for case in CASES}


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_cli_commands_and_studio_adopt_give_the_same_cut_list(case, start_project, tmp_path, monkeypatch):
    # (a) CLI: one director cut / cut-remove command per edit
    cli_root = copy_project(start_project, tmp_path / "cli")
    for edit in case["edits"]:
        code, body = cli(*cli_argv(cli_root, edit))
        assert code == 0, body

    # (b) Studio: document get -> applyDirectorEdits (dist) -> project adopt - with base + baseSequence (state PUT)
    studio_root = copy_project(start_project, tmp_path / "studio")
    code, loaded = cli("document", "get", studio_root)
    assert code == 0, loaded
    result = studio_apply(tmp_path, loaded["document"], loaded["fcurves"], case["edits"])
    assert result["ok"] is True, result
    payload = {"document": result["document"], "fcurves": loaded["fcurves"],
               "base": {"document": loaded["document"], "fcurves": loaded["fcurves"]},
               "baseSequence": loaded["sceneSequence"]}
    code, adopted = adopt_stdin(monkeypatch, studio_root, payload)
    assert code == 0 and adopted["adopted"] is True, adopted

    via_cli, via_studio = shown_cuts(cli_root), shown_cuts(studio_root)
    assert ranges(via_cli) == case["cuts"]
    assert ranges(via_studio) == case["cuts"]
    assert full(via_studio) == full(via_cli)
    assert lint_errors(cli_root) == lint_errors(studio_root) == []
