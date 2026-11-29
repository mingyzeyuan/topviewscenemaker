"""Director reference images: copy and bind (contract: docs/topview-3d-cli.md)."""
from __future__ import annotations

import hashlib
import os
import tempfile
from pathlib import Path
from typing import Any

from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import Project, open_project
from topview_3d_cli.local_settings import inbox_file

MAX_IMAGE_BYTES = 25 * 1024 * 1024
REFERENCES_DIR = "references"


def _invalid(path: Path, reason: str) -> LocalProjectError:
    return LocalProjectError("DIRECTOR_REF_IMAGE_INVALID", f"reference image {path}: {reason}; nothing was written",
                             details={"path": str(path), "reason": reason})


def check_image(path: str | os.PathLike[str]) -> tuple[bytes, str]:
    """The image bytes and the extension read from its magic bytes (png, jpg, webp); the content is not decoded."""
    source = Path(path).expanduser()
    try:
        if not source.is_file():
            raise _invalid(source, "not found or not a file")
        size = source.stat().st_size
        if size > MAX_IMAGE_BYTES:
            raise _invalid(source, f"{size} bytes is over the {MAX_IMAGE_BYTES} byte limit (25 MB)")
        data = source.read_bytes()
    except OSError as error:
        raise _invalid(source, f"unreadable ({error.strerror or error})") from error
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return data, "png"
    if data.startswith(b"\xff\xd8\xff"):
        return data, "jpg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return data, "webp"
    raise _invalid(source, "not a PNG, JPEG or WebP image")


def references_dir(project: Project) -> Path:
    return project.paths.state / REFERENCES_DIR


def store_image(project: Project, path: str | os.PathLike[str], *, write: bool = True) -> dict[str, Any]:
    """Copy the image to ``references/ref_<sha256[:12]>.<ext>`` (only when absent); ``write=False`` only checks it."""
    data, ext = check_image(path)
    digest = hashlib.sha256(data).hexdigest()
    ref_id = f"ref_{digest[:12]}"
    name = f"{ref_id}.{ext}"
    target = references_dir(project) / name
    copied = False
    if write and not target.is_file():
        target.parent.mkdir(parents=True, exist_ok=True)
        descriptor, temporary = tempfile.mkstemp(prefix=f".{name}.", suffix=".tmp", dir=target.parent)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(data)
            os.replace(temporary, target)
        except BaseException:
            Path(temporary).unlink(missing_ok=True)
            raise
        copied = True
    return {"id": ref_id, "file": name, "sha256": digest, "bytes": len(data), "copied": copied}


def reference_files(project: Project) -> set[str]:
    """Names of the stored reference files (temporary copies excluded)."""
    folder = references_dir(project)
    if not folder.is_dir():
        return set()
    return {entry.name for entry in folder.iterdir() if entry.is_file() and not entry.name.startswith(".")}


def reference_listing(project: Project, references: dict[str, Any] | None) -> dict[str, Any]:
    """Node's ``references`` block plus ``unusedFiles`` (stored, unbound) and ``missingFiles`` (bound, absent)."""
    bindings = list((references or {}).get("bindings") or [])
    bound = {binding.get("file") for binding in bindings if isinstance(binding.get("file"), str)}
    stored = reference_files(project)
    return {**(references or {}), "bindings": bindings, "unusedFiles": sorted(stored - bound),
            "missingFiles": sorted(bound - stored)}


def _target(node: str | None, scene: bool) -> dict[str, Any]:
    return {"scene": True} if scene else {"node": node}


def director_ref(directory: str, *, node: str | None, scene: bool, image: str, description: str, dry_run: bool,
                 expected_sequence: int | None = None) -> dict[str, Any]:
    """Copy ``image`` into the project, then bind it through the staged director write (D-09).

    The copy is made before staging (idempotent); a write refused later leaves it listed in ``unusedFiles``.
    ``--dry-run`` checks the image and the binding but copies nothing. A bare ``image`` name found in the inbox
    folder is read from there (``reference.source`` ``inbox``); the inbox file is never moved or deleted.
    """
    from topview_3d_cli.local_director import director_write

    project = open_project(directory)
    inbox = inbox_file(image)
    stored = store_image(project, str(inbox) if inbox else image, write=not dry_run)
    edit = {"op": "ref", **_target(node, scene), "id": stored["id"], "file": stored["file"],
            "description": description}
    result = director_write(directory, [edit], dry_run=dry_run, expected_sequence=expected_sequence)
    return {**result, "reference": {**stored, "source": "inbox" if inbox else "path"}}


def director_ref_remove(directory: str, *, node: str | None, scene: bool, ref_id: str | None, dry_run: bool,
                        expected_sequence: int | None = None) -> dict[str, Any]:
    """Remove a node binding or one scene reference; the copied file stays (listed in ``unusedFiles``)."""
    from topview_3d_cli.local_director import director_write

    edit = {"op": "ref-remove", **_target(node, scene), **({"id": ref_id} if ref_id is not None else {})}
    return director_write(directory, [edit], dry_run=dry_run, expected_sequence=expected_sequence)
