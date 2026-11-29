"""Director scene setting text (contract: docs/topview-3d-cli.md)."""
from __future__ import annotations

from typing import Any

from topview_3d_cli.local_errors import LocalProjectError


def director_setting(directory: str, *, text: str | None, seed: int | None, clear: bool, dry_run: bool,
                     expected_sequence: int | None = None) -> dict[str, Any]:
    """Write ``content.director.setting = {text, seed?}`` (D-16) or remove it (``clear``) through the staged write.

    Node checks the text (one line, 1..300 characters) and the seed (0..2^31-1); other ``content.director`` keys such
    as scene references stay. Writing the same setting again, or clearing an absent one, is 0 operations.
    """
    from topview_3d_cli.local_director import director_write

    if clear and seed is not None:
        raise LocalProjectError("USAGE_INVALID", "director setting: --seed goes with --text, not with --clear")
    edit: dict[str, Any] = {"op": "setting-clear"} if clear else {"op": "setting", "text": text}
    if not clear and seed is not None:
        edit["seed"] = seed
    return director_write(directory, [edit], dry_run=dry_run, expected_sequence=expected_sequence)
