"""Apply one logical batch larger than MAX_BATCH_OPERATIONS in chunks inside one lock and one commit (all-or-nothing)."""
from __future__ import annotations

import os
from typing import Any

from topview_3d_cli.director_operations import MAX_BATCH_OPERATIONS, DirectorConflictError, DirectorOperationError
from topview_3d_cli.local_errors import LocalProjectError
# _existing_state / _reference_key are private to local_project; reused so the lock path and the
# dangling-reference keys stay identical to apply_operations.
from topview_3d_cli.local_project import (
    _existing_state, _reference_key, base_result, commit, open_project, validate_assembled,
)
from topview_3d_cli.project_lock import project_lock


def apply_operations_chunked(
    root: str | os.PathLike[str],
    operations: list[dict[str, Any]],
    *,
    batch_id: str,
    dry_run: bool,
    strict: bool = True,
) -> dict[str, Any]:
    """Like ``apply_operations``; chunks change the store in memory, so a failure writes nothing.

    ``strict=False`` only for a batch that recreates tombstoned ids; supplied entity versions are still checked.
    """
    with project_lock(_existing_state(root)):
        project = open_project(root)
        store = project.store
        known = {_reference_key(issue) for issue in store.dangling_references()}
        accepted, warnings, batch_ids = [], [], []
        for start in range(0, len(operations), MAX_BATCH_OPERATIONS):
            chunk_id = f"{batch_id}_{len(batch_ids) + 1}"
            try:
                applied = store.apply(operations[start:start + MAX_BATCH_OPERATIONS], strict_versions=strict,
                                      batch_id=chunk_id)
            except (DirectorOperationError, DirectorConflictError) as exc:
                raise LocalProjectError(exc.code, f"{chunk_id}: {exc}; nothing was written") from exc
            accepted += applied["accepted"]
            warnings += applied["warnings"]
            batch_ids.append(chunk_id)
        # Intermediate chunks may leave references dangling; only the final state counts.
        created = [issue for issue in store.dangling_references() if _reference_key(issue) not in known]
        if created:
            refs = ", ".join(f"{issue['entityId']}.{issue['field']} -> {issue['ref']}" for issue in created[:5])
            raise LocalProjectError("DANGLING_REFERENCE", f"the batch references missing nodes ({refs}); "
                                    "nothing was written", details={"danglingReferences": created[:20]})
        if dry_run:
            validate_assembled(store.assemble())
        else:
            commit(project)
    return {
        **base_result(project),
        "dryRun": dry_run,
        "strictVersions": strict,
        "operationCount": len(accepted),
        "accepted": [{key: value for key, value in item.items() if key != "payload"} for item in accepted],
        "warnings": warnings,
        "entityVersions": store.entity_versions(),
        "chunks": len(batch_ids),
        "batchIds": batch_ids,
    }
