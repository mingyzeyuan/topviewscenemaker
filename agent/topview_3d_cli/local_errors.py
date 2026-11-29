# Modified in Topview Director (fork of Topview 3D Builder), 2026.
"""Stable error codes and exit codes of the local ``topview-3d-cli`` CLI.

Keep this table in sync with ``docs/topview-3d-cli.md``; ``test_local_cli`` enforces it.
"""
from __future__ import annotations

from typing import Any

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_INVALID_INPUT = 2

# code -> (exit code, meaning)
ERROR_CODES: dict[str, tuple[int, str]] = {
    # Command line and input files
    "USAGE_INVALID": (2, "Unknown command, missing argument or bad option."),
    "PROJECT_NOT_INITIALIZED": (2, "The directory has no .topview-3d project; run `project init`."),
    "PROJECT_EXISTS": (2, "`project init` target already contains a project; pass --force to replace it."),
    "PROJECT_ADOPT_INVALID": (2, "`project adopt` body must be a JSON object with document and/or fcurves, plus an optional base {document, fcurves} with an integer baseSequence."),
    "OPERATIONS_NOT_FOUND": (2, "The operations file does not exist."),
    "OPERATIONS_JSON_INVALID": (2, "The operations file is not JSON or not an operation batch."),
    "RENDER_PAYLOAD_INVALID": (2, "The render payload is not a JSON object of frames/width/height/cameraNodeId/publicAssetBase."),
    "ASSET_IMPORT_INVALID": (2, "`asset import` got a bad kind, id, file type, cover or pose JSON."),
    "ASSET_NOT_FOUND": (2, "No asset with that id and kind in the local manifests (in a batch, details.index)."),
    "POSE_TARGET_INVALID": (2, "`pose apply` / `pose batch` target is not a character."),
    "INPUT_NOT_FOUND": (2, "A spec, plan, views or checkpoint file does not exist."),
    "NODE_BATCH_INVALID": (2, "`node batch` spec is not JSON or fails the change schema."),
    "POSE_BATCH_INVALID": (2, "`pose batch` spec fails its schema or repeats a character."),
    "BATCH_TOO_LARGE": (2, "The edit compiles to more than 64 operations; split it."),
    "PLAN_INVALID": (2, "`evaluate` plan is not JSON or not exactly one of changes/operations."),
    "VIEWS_INVALID": (2, "`inspect views` spec fails its schema, or the primary camera is not among the views."),
    "CAMERA_REQUIRED": (2, "A --camera / cameraNodeId is not a camera node, or the scene has no camera."),
    "CAMERA_NOT_FOUND": (2, "A --camera / cameraNodeId names no node in the scene."),
    "DANGLING_REFERENCE": (2, "The batch would leave a clip, fcurves or node reference pointing at a missing node."),
    "ENTITY_NOT_FOUND": (2, "Delete targets an entity that never existed."),
    "DIRECTOR_NODE_NOT_FOUND": (2, "A referenced node does not exist (the message names it; batches add details.index)."),
    "DOCUMENT_ENTITY_NOT_FOUND": (2, "`document get --entity` found no node, clip or fcurves shard with that id."),
    "RENDER_NOT_FOUND": (2, "No such render run or frame image in .topview-3d/renders."),
    "GENERATION_INVALID": (2, "`generation record` spec is not JSON or fails its schema (kind, provider, prompt, references, outputs)."),
    "GENERATION_NOT_FOUND": (2, "No such generation in .topview-3d/generations."),
    "BOM_CHECKPOINT_INVALID": (2, "`bom checkpoint` patch fails its schema or repeats/conflicts ids."),
    "BOM_TOO_LARGE": (2, "The merged BOM would exceed 64 KiB."),
    "HISTORY_NOT_FOUND": (2, "`project restore` names no record in .topview-3d/history.json."),
    # Director authoring (nothing is written)
    "DIRECTOR_EDIT_INVALID": (2, "A director spec or flag value is invalid (time, enum, field or id); details.index names the edit."),
    "DIRECTOR_TARGET_NOT_FOUND": (2, "A name or id names no node of the needed type (character, camera, target)."),
    "DIRECTOR_TARGET_AMBIGUOUS": (2, "A name matches more than one node; use the node id (details.candidates)."),
    "DIRECTOR_STRUCTURE_INVALID": (2, "The edit would add structural errors: cut gap/overlap, missing camera, out-of-range frame, lane overlap (details.issues)."),
    "DIRECTOR_CUT_NOT_FOUND": (2, "No cut with that id in the active cut sequence."),
    "DIRECTOR_LINE_NOT_FOUND": (2, "No script segment with that id."),
    "DIRECTOR_PATH_NOT_FOUND": (2, "The character has no waypoint path."),
    "DIRECTOR_NO_CUTS": (2, "`director review` and `director export` need a scene with cuts in the active cut list."),
    "DIRECTOR_MOVE_SUBJECT_REQUIRED": (2, "pan (without --aim), track (without --metres) and follow need a subject: --subject or a camera framed with `director frame`."),
    "DIRECTOR_FRAME_INVALID": (2, "`director frame` request cannot be solved (subject equals --over, two subjects with --over, subjects at the same spot)."),
    # Topview Director Phase 4: export, references
    "EXPORT_CUT_TOO_LONG": (2, "A cut is longer than the segment maximum; split it in the cut list (`director cut`) or raise `--max` up to the profile limit. Export never splits a cut."),
    "EXPORT_SCENE_TOO_LONG": (2, "With `--group scene` the whole cut sequence must fit one segment; raise `--max` up to the profile limit or use `--group cuts`."),
    "EXPORT_PROFILE_INVALID": (2, "Unknown renderer profile, `--max` outside the profile's range, or a bad `--short-side`, `--lang` or `--prompt-style`."),
    "EXPORT_FPS_UNSUPPORTED": (2, "The scene fps differs from the renderer profile's fps (H3: 24)."),
    "EXPORT_REFS_OVER_LIMIT": (2, "A segment needs more reference images than the renderer profile allows (H3: 9)."),
    "EXPORT_EXISTS": (2, "An export with this `--name` already exists."),
    "EXPORT_ENCODER_UNAVAILABLE": (1, "The browser cannot encode H.264 video, so no whitebox was written."),
    "DIRECTOR_REF_IMAGE_INVALID": (2, "The reference image is missing, unreadable, not PNG/JPEG/WebP, or larger than 25 MB."),
    "DIRECTOR_REF_NOT_FOUND": (2, "The node or scene has no such reference binding."),
    # Topview Director Phase 8: settings
    "SETTINGS_INVALID": (2, "TOPVIEW3D_HOME/settings.json is not JSON, not an object, has no integer version 1, or a folder value is not a string."),
    "SETTINGS_HOME_UNSET": (2, "`settings set` needs TOPVIEW3D_HOME (the folder that holds settings.json)."),
    "SETTINGS_FOLDER_INVALID": (2, "A `settings set` folder is empty, a network path, not on a local drive, inside <home>/app, the home itself, the same as another folder, or cannot be created or written (details.name, details.reason)."),
    "PROJECT_NAME_INVALID": (2, "`project init <name>`: the name is not a usable folder name (empty, over 100 characters, a reserved device name, starts with . or -, ends with . or a space, or has a character Windows refuses; details.name)."),
    # Topview Director Phase 9: scene templates
    "TEMPLATES_FOLDER_UNSET": (2, "No templates folder: neither TOPVIEW3D_HOME (settings.json) nor TOPVIEW3D_TEMPLATES_DIR is set."),
    "TEMPLATE_NAME_INVALID": (2, "The template name is not a usable folder name (same rule as PROJECT_NAME_INVALID; details.name)."),
    "TEMPLATE_NOT_FOUND": (2, "No template with that name in the templates folder (details.name)."),
    "TEMPLATE_EXISTS": (1, "A template with that name exists; pass --overwrite (the old one goes to <templates>/.backup) (details.name, details.path)."),
    "TEMPLATE_INVALID": (1, "template.json or the template asset manifest is unreadable, has the wrong format or version, names a file outside the template, or a file is missing (details.name, details.reason)."),
    "TEMPLATE_EMPTY": (2, "The project has no props, primitives or groups to save as a template."),
    # Topview Director Phase 10: model library
    "LIBRARY_FOLDER_UNSET": (2, "No library folder: neither TOPVIEW3D_HOME (settings.json) nor TOPVIEW3D_LIBRARY_DIR is set."),
    "LIBRARY_MODEL_NOT_FOUND": (2, "No library model with that id (details.id)."),
    "LIBRARY_MODEL_IN_USE": (1, "`library delete` refused: projects still use the model (details.projects: projectId, root, name, nodes)."),
    "LIBRARY_NAME_INVALID": (2, "--name or --category is empty after trimming, over 100 characters or has control characters (details.field)."),
    # Operation shape (nothing is applied)
    "INVALID_DIRECTOR_BATCH": (2, "Batch must contain 1..64 operations."),
    "INVALID_DIRECTOR_OPERATION": (2, "Operation is not an object or has a bad baseSequence/expectedEntityVersion."),
    "INVALID_OPERATION_ID": (2, "operationId must match [A-Za-z0-9_-]{1,128}."),
    "UNSUPPORTED_DIRECTOR_KIND": (2, "kind is not one of the seven director.* kinds."),
    "INVALID_DIRECTOR_PAYLOAD": (2, "payload is not an object or has missing/extra fields."),
    "INVALID_ENTITY_ID": (2, "entityId is missing, malformed, or not fcurves__<nodeId> for fcurves kinds."),
    "INVALID_DIRECTOR_SCENE": (2, "scene.set payload is invalid (entityId, nodes/clips in content, type/version)."),
    "INVALID_DIRECTOR_NODE": (2, "Node fails normalization/schema or node.id != entityId."),
    "INVALID_DIRECTOR_TRANSFORM": (2, "Node transform is not position/rotation/scale of finite x/y/z."),
    "INVALID_DIRECTOR_CLIP": (2, "Clip kind, id, frame range or camera motion.curves is invalid."),
    "INVALID_DIRECTOR_FCURVES": (2, "fcurves payload is not version 1 compact-v1 or fails its schema."),
    "INVALID_DIRECTOR_DOCUMENT": (2, "The batch would produce a document that fails the director schema."),
    # State conflicts (nothing is applied)
    "ENTITY_VERSION_CONFLICT": (1, "expectedEntityVersion does not match the entity's current version."),
    "ENTITY_DELETED": (1, "Target entity was deleted (strict mode also forbids recreating it)."),
    "ENTITY_TYPE_CONFLICT": (1, "entityId already belongs to another entity type."),
    "SEQUENCE_GAP": (1, "baseSequence is negative or ahead of the project's sceneSequence."),
    "OPERATION_KEY_REUSED": (1, "operationId was already accepted with a different body."),
    "SCENE_SEQUENCE_CONFLICT": (1, "expectedSceneSequence does not match the project; re-read and re-plan."),
    "DIRECTOR_NODE_LOCKED": (1, "`node delete` target is locked."),
    "NODE_BATCH_REJECTED": (1, "One `node batch` change cannot apply to the current scene (details: index, nodeId, reason)."),
    "POSE_BATCH_REJECTED": (1, "A pose target is locked or still has motion clips (details: index, nodeId, reason)."),
    "BOM_REVISION_CONFLICT": (1, "expectedBomRevision does not match the stored BOM."),
    "BOM_REVIEW_EVIDENCE_MISSING": (1, "modelReview needs current `inspect views` evidence with matching image sha256."),
    "DIRECTOR_LAST_CAMERA_REQUIRED": (1, "The last camera cannot be deleted."),
    "DIRECTOR_DELETE_CHILDREN_FIRST": (1, "Delete the node's children first."),
    "DIRECTOR_DELETE_TOO_MANY_DEPENDENCIES": (1, "Cascading delete would exceed one 64-operation batch."),
    "DIRECTOR_SCRIPT_CONFLICT": (1, "A scene script would take over a path, line, cut or sequence it does not own."),
    "DIRECTOR_CAMERA_LOCKED": (1, "The camera is locked in Studio; `director frame` and `director move` do not change locked cameras (unlock it in Studio or with `director lock --node <camera> --unlock`)."),
    # Project state and runtime
    "PROJECT_JSON_INVALID": (1, "A project state file is corrupt."),
    "PROJECT_FORMAT_UNSUPPORTED": (1, "The project was written by a newer CLI (schemaVersion too high)."),
    "PROJECT_LOCKED": (1, "Another topview-3d-cli process held the project write lock for 30 s; retry."),
    "DOCUMENT_INVALID": (1, "`document validate` found schema errors or references to missing nodes."),
    "BUILDER_PACKAGE_UNREADABLE": (1, "editor/packages/builder/package.json is missing or has no version."),
    "ASSET_MANIFEST_INVALID": (1, "An asset manifest is corrupt or lists a path outside its root."),
    "POSE_ASSET_INVALID": (1, "A pose file is larger than 1 MiB or lacks hips and 1-256 bone quaternions."),
    "BOM_JSON_INVALID": (1, ".topview-3d/bom.json is corrupt; fix or delete it."),
    "RENDER_IMAGE_INVALID": (1, "A render image is not a PNG or no longer matches the sha256 in render.json."),
    "GENERATION_FILE_INVALID": (1, "A recorded generation output is missing or no longer matches its sha256."),
    "ASSET_FILE_MISSING": (1, "A manifest entry points to a file that does not exist."),
    "ASSET_NOT_AVAILABLE": (1, "A character or prop model in the document has no local asset (see details)."),
    "RUNTIME_MISSING": (1, "The renderer runtime is missing (incomplete install, or an unbuilt checkout)."),
    "NODE_UNAVAILABLE": (1, "`node` is not on PATH."),
    "NODE_TOO_OLD": (1, "No Node.js 20.6 or newer was found; the first `node` on PATH is older."),
    "NPM_UNAVAILABLE": (1, "`browser ensure` needs `npm` (it ships with Node.js)."),
    "PLAYWRIGHT_INSTALL_FAILED": (1, "`browser ensure` could not install the pinned Playwright into the user cache."),
    "BROWSER_INSTALL_FAILED": (1, "`browser ensure` could not install or launch Chromium."),
    "BROWSER_NOT_INSTALLED": (1, "Playwright or Chromium is missing; run `topview-3d-cli browser ensure`."),
    "RENDER_FAILED": (1, "The Node renderer exited with an error."),
    "RENDERER_FAILED": (1, "A non-render Node renderer command (for example pose compilation) failed."),
    "RENDER_RESULT_MISSING": (1, "The Node renderer printed no result."),
    "RENDER_RESULT_INVALID": (1, "The Node renderer printed a non-JSON result."),
    "DOCTOR_FAILED": (1, "Plain `doctor` found a missing or outdated dependency (`doctor --json` always exits 0)."),
    "STUDIO_UNAVAILABLE": (1, "Studio cannot start: the package has no Studio build or a checkout lacks Next.js."),
    "STUDIO_START_FAILED": (1, "Node started Studio, but it did not list this project on port 3002."),
    "STUDIO_PROJECT_MISSING": (1, "Studio is already running on port 3002 without this project; stop it and retry."),
    "INTERNAL_ERROR": (1, "Unexpected failure; the message carries the exception."),
    # Director bridge (WSL wrapper and Studio /api/cli route)
    "BRIDGE_UNAVAILABLE": (1, "The WSL wrapper cannot reach the Studio bridge (Studio not running on Windows, or not bound to the WSL network yet)."),
    "BRIDGE_UNAUTHORIZED": (1, "The bridge rejected the request: missing or wrong token."),
    "BRIDGE_FORBIDDEN": (1, "The bridge refused the caller: not loopback or the WSL network, or a foreign Host header."),
    "BRIDGE_REQUEST_INVALID": (2, "The bridge request is not POST {args: string[], cwd?, stdin?, timeoutMs?} on /api/cli."),
    "BRIDGE_PATH_UNMAPPABLE": (2, "A path argument or the working directory is outside /mnt/<drive> and cannot be mapped to Windows."),
    "BRIDGE_TIMEOUT": (1, "The CLI run exceeded the bridge timeout and was killed."),
    "BRIDGE_OUTPUT_TOO_LARGE": (1, "The CLI wrote more than 64 MiB to stdout or stderr; the run was killed."),
    "BRIDGE_SPAWN_FAILED": (1, "The Studio server could not start the Windows CLI."),
}


def exit_code_for(code: str) -> int:
    return ERROR_CODES.get(code, (EXIT_FAILED, ""))[0]


class LocalProjectError(RuntimeError):
    """A stable, user-facing local project error (codes: ``ERROR_CODES``)."""

    def __init__(self, code: str, message: str | None = None, *, details: Any = None):
        self.code = code
        self.details = details
        super().__init__(message or code)
