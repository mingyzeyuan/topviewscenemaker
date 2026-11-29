"""The CLI's pinned JSON schemas equal the builder's zod-generated copies (parsed JSON, so EOL is ignored)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from topview_3d_cli.director_document import validate_director_document

REPO = Path(__file__).resolve().parents[3]
AGENT_SCHEMA = REPO / "agent/topview_3d_cli/contracts/director-v1/schema"
BUILDER_SCHEMA = REPO / "editor/packages/builder/schema"
FIXTURE_DOCUMENT = Path(__file__).resolve().parent / "fixtures/local-project/.topview-3d/document.json"
FILES = ("director-document.schema.json", "fcurves-compact-v1.schema.json")


def _load(path: Path) -> object:
    assert path.is_file(), f"schema copy missing: {path}"
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("name", FILES)
def test_agent_schema_equals_builder_schema(name: str) -> None:
    # Regenerate both with `pnpm -C editor --filter @topview/3d-builder emit-schema`.
    assert _load(AGENT_SCHEMA / name) == _load(BUILDER_SCHEMA / name)


def test_agent_document_schema_declares_editorial() -> None:
    schema = _load(AGENT_SCHEMA / "director-document.schema.json")
    content = schema["definitions"]["DirectorDocument"]["properties"]["content"]
    assert "editorial" in content["properties"]


def test_fixture_document_validates() -> None:
    validate_director_document(json.loads(FIXTURE_DOCUMENT.read_text(encoding="utf-8")))
