"""Fork hygiene: working folders ignored, NOTICE fork statement, WSL scripts LF, FORK.md ledger, loopback Studio."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
FIXTURE_STATE = "agent/topview_3d_cli/tests/fixtures/local-project/.topview-3d"
HEADER = "Modified in Topview Director (fork of Topview 3D Builder), 2026."
LEDGER_ROW = re.compile(r"^\|\s*`(?P<path>[^`]+)`\s*\|.*\|\s*(?P<header>yes|no[^|]*?)\s*\|\s*$", re.M)


def _git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=REPO, capture_output=True, text=True, encoding="utf-8")


@pytest.fixture
def git_repo() -> None:
    if shutil.which("git") is None:
        pytest.skip("git is not on PATH")
    if not (REPO / ".git").exists():
        pytest.skip("not a git checkout")


@pytest.mark.parametrize(
    "path",
    [
        ".topview-3d/renders/r1/frame.png",
        "demo/.topview-3d/assets/a.glb",
        "a/b/.topview-3d/generations/g1/out.mp4",
        "p/.topview-3d/.lock",
        "p/.topview-3d/history.json",
        "p/.topview-3d/.entities.json.x1y2.tmp",
        "p/.topview-3d/exports/e1/whitebox.mp4",
    ],
)
def test_gitignore_ignores_working_folders(git_repo: None, path: str) -> None:
    assert _git("check-ignore", "-q", "--no-index", path).returncode == 0, path


@pytest.mark.parametrize(
    "path",
    [f"{FIXTURE_STATE}/document.json", "demo/.topview-3d/entities.json", "p/.topview-3d/references/ref_0123456789ab.png"],
)
def test_gitignore_keeps_project_state(git_repo: None, path: str) -> None:
    assert _git("check-ignore", "-q", "--no-index", path).returncode == 1, path


def test_fixture_state_files_are_tracked(git_repo: None) -> None:
    listed = set(_git("ls-files", FIXTURE_STATE).stdout.split())
    expected = {f"{FIXTURE_STATE}/{name}.json" for name in ("document", "entities", "fcurves", "metadata")}
    assert listed == expected


def test_notice_has_fork_section() -> None:
    notice = (REPO / "NOTICE").read_text(encoding="utf-8")
    assert notice.splitlines()[0] == "Scene3D by Topview"
    assert "Topview Director" in notice
    assert "modifications" in notice
    assert (REPO / "NOTICE").read_bytes() == (REPO / "agent" / "NOTICE").read_bytes()


def test_licence_checklist() -> None:
    """D-05: Apache LICENSE, the CC BY 4.0 credit in both NOTICEs and on every licensed built-in asset.

    The other D-05 items: the modification notice is test_notice_has_fork_section, the fork header on
    every upstream file in FORK.md is test_fork_ledger_headers.
    """
    assert (REPO / "LICENSE").read_text(encoding="utf-8").lstrip().startswith("Apache License")
    for notice in ("NOTICE", "builtin-assets/NOTICE"):
        assert "© Topview, CC BY 4.0" in (REPO / notice).read_text(encoding="utf-8"), notice
    assets = json.loads((REPO / "builtin-assets/manifest.json").read_text(encoding="utf-8"))["assets"]
    licensed = [a for a in assets if "license" in a]
    bad = [a.get("id") for a in licensed if a["license"] != "CC-BY-4.0" or "CC BY 4.0" not in a.get("attribution", "")]
    assert licensed and not bad, bad
    assert len(assets) - len(licensed) == 5  # the code-generated primitives carry no licence


@pytest.mark.parametrize(
    "path", ["scripts/wsl/topview-3d-cli", "scripts/wsl/install-wrapper.sh", "scripts/wsl/sync-openclaw-skill.sh"]
)
def test_wsl_scripts_are_lf(git_repo: None, path: str) -> None:
    assert _git("check-attr", "eol", "--", path).stdout.strip().endswith("eol: lf"), path


def _ledger() -> dict[str, str]:
    text = (REPO / "FORK.md").read_text(encoding="utf-8")
    section = text.split("## Modified upstream files", 1)[1].split("\n## ", 1)[0]
    return {m["path"].replace("\\", "/"): m["header"] for m in LEDGER_ROW.finditer(section)}


@pytest.fixture
def modified_upstream(git_repo: None) -> set[str]:
    if _git("rev-parse", "--verify", "--quiet", "upstream/main").returncode != 0:
        pytest.skip("ref upstream/main is missing")
    diff = _git("diff", "--name-only", "--diff-filter=M", "upstream/main", "HEAD")
    assert diff.returncode == 0, diff.stderr
    return {p for p in diff.stdout.split("\n") if p and not p.startswith(".planning/") and p != "CLAUDE.md"}


def test_fork_ledger_covers_modified_upstream_files(modified_upstream: set[str]) -> None:
    missing = sorted(modified_upstream - set(_ledger()))
    assert not missing, f"modified upstream files missing from FORK.md: {missing}"


def test_fork_ledger_headers(modified_upstream: set[str]) -> None:
    lacking = []
    for path, header in _ledger().items():
        if header != "yes" or path not in modified_upstream:
            continue
        head = (REPO / path).read_text(encoding="utf-8").splitlines()[:5]
        if not any(HEADER in line for line in head):
            lacking.append(path)
    assert not lacking, f"files lack the fork header line: {lacking}"


def test_studio_scripts_bind_loopback() -> None:
    scripts = json.loads((REPO / "editor/apps/studio/package.json").read_text(encoding="utf-8"))["scripts"]
    for name in ("dev", "start"):
        assert "--hostname 127.0.0.1" in scripts[name], name
