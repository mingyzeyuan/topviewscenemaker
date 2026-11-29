"""The director skill reference stays in sync with the parser and SKILL.md links it."""
from __future__ import annotations

import importlib.util
from pathlib import Path

from topview_3d_cli import __version__
from topview_3d_cli.local_cli import command_table

ROOT = Path(__file__).resolve().parents[3]
SKILL = ROOT / "skills" / "topview-3d-cli"
SPEC = importlib.util.spec_from_file_location("lint_skills", ROOT / "scripts" / "lint_skills.py")
lint = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(lint)


def _skill_text() -> str:
    return (SKILL / "SKILL.md").read_text(encoding="utf-8")


def test_skill_links_director_and_keeps_its_scope_rules():
    text = _skill_text()
    assert "references/director.md" in text
    assert "references/generate.md" in text and "references/video-prompt.md" in text
    flat = " ".join(text.split())
    assert "never promise walk cycles" in flat
    assert "Preserve existing animation and editorial data rather than extending them" not in flat
    assert "rather than extending them" not in flat


def test_description_fits_and_mentions_director_authoring():
    fields, _ = lint.parse_frontmatter(_skill_text())
    description = fields["description"]
    assert len(description) <= lint.DESCRIPTION_LIMIT
    lowered = description.lower()
    for word in ("path", "cut", "dialogue"):
        assert word in lowered, word


def _all_skill_text() -> str:
    return "\n".join([_skill_text(), *(path.read_text(encoding="utf-8")
                                      for path in sorted((SKILL / "references").glob("*.md")))])


def test_every_director_command_is_documented():
    """Every director command and every one of its long options is quoted in SKILL.md or a reference (D-07.1)."""
    text = _all_skill_text()
    table = command_table()
    paths = [path for path in table if path.startswith("director ")]
    assert len(paths) >= 16
    missing = [path for path in paths if f"topview-3d-cli {path}" not in text]
    assert not missing, missing
    options = sorted({f"{path} {option}" for path in paths for option in table[path] if option not in text})
    assert not options, options
    assert "topview-3d-cli template insert" in text and "topview-3d-cli template list" in text


def test_skill_hands_off_to_a_wsl_agent():
    """D-07.1: SKILL.md leads a WSL agent to the bridge wrapper and the brief -> export flow with stops."""
    from topview_3d_cli.local_errors import ERROR_CODES

    skill = _skill_text()
    assert "references/director-flow.md" in skill and "references/wsl-bridge.md" in skill
    assert "bridge wrapper" in skill
    flat = " ".join(skill.split())
    venv = ".local/share/topview-3d-cli/venv/bin"
    start = flat.find(venv)
    while start != -1:
        assert "not in WSL" in flat[max(0, start - 200):start + 200], flat[start - 200:start + 200]
        start = flat.find(venv, start + 1)
    bridge = (SKILL / "references" / "wsl-bridge.md").read_text(encoding="utf-8")
    codes = [code for code in ERROR_CODES if code.startswith("BRIDGE_")]
    assert len(codes) == 8 and not [code for code in codes if code not in bridge]
    flow = (SKILL / "references" / "director-flow.md").read_text(encoding="utf-8")
    for needle in ("STOP", "topview-3d-cli director export", "topview-3d-cli director lint"):
        assert needle in flow, needle


def test_skill_links_director_export():
    assert "references/director-export.md" in _skill_text()


def _export_guide() -> str:
    return (SKILL / "references" / "director-export.md").read_text(encoding="utf-8")


def test_export_guide_is_neutral_and_generation_is_outside():
    """D-23 / D-24 (04-27): neutral bundle with scene.json, images come back through director ref, h3 is an option."""
    text = _export_guide()
    for needle in ("scene.json", "`--profile h3`", "topview-3d-cli director export <dir> --profile h3",
                   "topview-3d-cli director ref <dir> --scene --image <file> --description",
                   "topview-3d-cli director ref <dir> --node 铁头刘 --image <file> --description",
                   "## Generation happens outside the tool", "environmentImages[]", "voiceOver"):
        assert needle in text, needle
    for gone in ("director plates", "director render", "ComfyUI", "TOPVIEW3D_H3_WORKFLOW", "TOPVIEW3D_PLATE_WORKFLOW",
                 "COMFY_", "PLATES_NOT_STYLED", "DIRECTOR_SETTING_MISSING", "EXPORT_NOT_FOUND"):
        assert gone not in text, gone
    flat = " ".join(text.lower().split())
    for phrase in ("ask the user before any generation", "then export again", "any model"):
        assert phrase in flat, phrase


def test_skill_and_director_guide_name_no_generation_command():
    """D-24 / D-25: SKILL.md and director.md name no plates/render command; the CLI is the agent interface."""
    skill = _skill_text()
    director = (SKILL / "references" / "director.md").read_text(encoding="utf-8")
    for text in (skill, director):
        for gone in ("director plates", "director render", "ComfyUI", "krea2"):
            assert gone not in text, gone
    flat = " ".join(skill.split())
    assert "The CLI is the agent interface" in flat and "no MCP server of its own" in flat
    assert "topview-3d-cli director setting <dir> --text" in skill
    assert "topview-3d-cli director ref <dir> --scene" in skill


def test_export_guide_covers_set_and_figures():
    text = _export_guide()
    for needle in ("topview-3d-cli node batch", "repeat_primitive", "topview-3d-cli director setting",
                   "--figures mannequin", "--plates first", "--plates none"):
        assert needle in text, needle
    lowered = " ".join(text.lower().split())
    for phrase in ("anchor plate", "block out the set", "never planes", "poses whose body is not turned"):
        assert phrase in lowered, phrase
    sections = [line for line in text.splitlines() if line.startswith("## ")]
    assert sections.index("## Block out the set") < sections.index("## Before you export")
    assert sections.index("## Environment images") < sections.index("## Generation happens outside the tool")


def test_export_guide_covers_h3_scene_group_and_test_size():
    """D-19 / D-20 / D-22 as options of the h3 adapter: one segment for a short scene, 896x512 test clips."""
    text = _export_guide()
    for needle in ("--group scene", "--plates anchor", "--max 362f", "--group cuts", "EXPORT_SCENE_TOO_LONG",
                   "topview-3d-cli director export <dir> --profile h3 --group scene --plates anchor --max 362f",
                   "--short-side 768", "896x512"):
        assert needle in text, needle
    h3 = " ".join(text.split("## The H3 adapter", 1)[1].lower().split())
    for phrase in ("only the anchor plate", "one environment picture"):
        assert phrase in h3, phrase


def test_skill_lint_is_clean():
    assert lint.lint_skill(SKILL, command_table(), __version__) == []
