"""Director authoring commands: paths, cuts, script, lint, review (contract: docs/topview-3d-cli.md)."""
from __future__ import annotations

import argparse
import shutil
import uuid
from typing import Any

from topview_3d_cli.chunked_apply import apply_operations_chunked
from topview_3d_cli.director_document import new_scene_operation_id
from topview_3d_cli.director_operations import (DIRECTOR_CLIP, DIRECTOR_NODE, MAX_BATCH_OPERATIONS, DirectorStore,
                                                diff_operations)
from topview_3d_cli.local_assets import (asset_catalog, builtin_asset_root, check_render_assets, load_assets,
                                         local_asset_map)
from topview_3d_cli.local_director_refs import director_ref, director_ref_remove, reference_listing
from topview_3d_cli.local_director_setting import director_setting
from topview_3d_cli.local_edit import check_scene_sequence, load_spec
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import CLI_VERSION, apply_operations, base_result, open_project
from topview_3d_cli.local_render import BENIGN_RENDER_WARNINGS, document_sha256
from topview_3d_cli.renderer import director_cli
from topview_3d_cli.runtime import builder_version

# Refusal codes the Node `director` command may answer with (registered in local_errors.py); anything else is a
# renderer fault.
NODE_CODES = {
    "DIRECTOR_EDIT_INVALID": "DIRECTOR_EDIT_INVALID",
    "DIRECTOR_TARGET_NOT_FOUND": "DIRECTOR_TARGET_NOT_FOUND",
    "DIRECTOR_TARGET_AMBIGUOUS": "DIRECTOR_TARGET_AMBIGUOUS",
    "DIRECTOR_STRUCTURE_INVALID": "DIRECTOR_STRUCTURE_INVALID",
    "DIRECTOR_SCRIPT_CONFLICT": "DIRECTOR_SCRIPT_CONFLICT",
    "DIRECTOR_CUT_NOT_FOUND": "DIRECTOR_CUT_NOT_FOUND",
    "DIRECTOR_LINE_NOT_FOUND": "DIRECTOR_LINE_NOT_FOUND",
    "DIRECTOR_PATH_NOT_FOUND": "DIRECTOR_PATH_NOT_FOUND",
    "DIRECTOR_NO_CUTS": "DIRECTOR_NO_CUTS",
    "DIRECTOR_MOVE_SUBJECT_REQUIRED": "DIRECTOR_MOVE_SUBJECT_REQUIRED",
    "DIRECTOR_FRAME_INVALID": "DIRECTOR_FRAME_INVALID",
    "DIRECTOR_CAMERA_LOCKED": "DIRECTOR_CAMERA_LOCKED",
    "DIRECTOR_REF_NOT_FOUND": "DIRECTOR_REF_NOT_FOUND",
    "EXPORT_CUT_TOO_LONG": "EXPORT_CUT_TOO_LONG",
    "EXPORT_SCENE_TOO_LONG": "EXPORT_SCENE_TOO_LONG",
    "EXPORT_FPS_UNSUPPORTED": "EXPORT_FPS_UNSUPPORTED",
    "EXPORT_PROFILE_INVALID": "EXPORT_PROFILE_INVALID",
    "EXPORT_REFS_OVER_LIMIT": "EXPORT_REFS_OVER_LIMIT",
}
SHOT_SIZES = ("wide", "full", "medium", "close", "extreme-close")
SHOT_MOVES = ("static", "push-in", "pull-out", "pan", "track", "follow")
SHOT_ANGLES = ("high", "eye-level", "low")
PALETTE_IDS = ("blue", "red", "green", "yellow", "pink", "cyan", "purple", "lime", "navy", "teal")  # colors.ts order
CAMERA_SIDES = ("front", "front-left", "left", "behind-left", "behind", "behind-right", "right", "front-right")
_TIME = "seconds (3.5) or frames (84f)"
MEASURE_CHUNK = 16  # inspect-nodes measures at most 16 nodes per call
# Node's answer fields passed through on a write (owned comes only from scene scripts; moves / skipped / removed
# also from the camera move sync every write runs; holds = the D-18 hold clips that sync wrote / removed, kept out of
# written, while operationCount counts every store operation, hold upserts and deletes included).
REPORT_KEYS = ("resolved", "written", "recreated", "skipped", "owned", "removed", "moves", "holds")
HOLD_CLIP_SUFFIX = "__hold"  # camera/bake.ts: derived D-18 hold clips, never listed as deleted


def register_director(group: Any) -> None:
    """Add the director subcommands to ``group`` (the subparsers of ``topview-3d-cli director``)."""

    def writes(parser: argparse.ArgumentParser) -> argparse.ArgumentParser:
        parser.add_argument("directory")
        return parser

    def flags(parser: argparse.ArgumentParser, *, sequence_flag: bool = True) -> None:
        parser.add_argument("--dry-run", action="store_true", help="stage and validate without writing")
        if sequence_flag:
            parser.add_argument("--expected-sequence", type=int,
                                help="refuse unless the project is still at this sceneSequence")

    show = group.add_parser("show", help="director summary: timeline, characters, cameras, paths, cuts, script, "
                                         "references, setting")
    show.add_argument("directory")

    timeline = writes(group.add_parser("timeline", help="set the scene length"))
    timeline.add_argument("--duration", required=True, help=f"scene length, {_TIME}")
    flags(timeline)

    path = writes(group.add_parser("path", help="give one character a waypoint path (replaces its path)"))
    path.add_argument("spec", help="{\"character\", \"waypoints\": [...], ...} JSON file, or - for stdin")
    flags(path, sequence_flag=False)

    path_clear = writes(group.add_parser("path-clear", help="remove a character's waypoint path"))
    path_clear.add_argument("character", help="character name or node id")
    flags(path_clear)

    line = writes(group.add_parser("line", help="add or replace one action or dialogue segment"))
    line.add_argument("--character", required=True, help="character name or node id")
    line.add_argument("--kind", required=True, choices=("action", "dialogue"))
    line.add_argument("--text", required=True)
    line.add_argument("--start", required=True, help=_TIME)
    line.add_argument("--end", required=True, help=f"{_TIME}; a seconds end is exclusive, a frame end inclusive")
    line.add_argument("--tone", help="delivery, e.g. 愤怒")
    line.add_argument("--to", help="addressee (dialogue only): name or node id")
    line.add_argument("--offscreen", action="store_true", help="voice-over: the speaker need not be in frame")
    line.add_argument("--id", help="segment id (default: next free line_<n>); an existing id is replaced")
    flags(line)

    line_remove = writes(group.add_parser("line-remove", help="remove one script segment"))
    line_remove.add_argument("line_id")
    flags(line_remove)

    cuts = writes(group.add_parser("cuts", help="replace the whole cut list of the active sequence"))
    cuts.add_argument("spec", help="{\"cuts\": [{camera, start, end?, shot?}], \"sequence\"?} JSON file, or -")
    flags(cuts, sequence_flag=False)

    cut = writes(group.add_parser("cut", help="overwrite a range with one camera, or change one cut's camera/notes"))
    cut.add_argument("--id", help="cut id: alone with notes/camera changes that cut; with a range it names the new cut")
    cut.add_argument("--camera", help="camera name or node id")
    cut.add_argument("--start", help=_TIME)
    cut.add_argument("--end", help=f"{_TIME}; default: up to the next cut")
    cut.add_argument("--size", choices=SHOT_SIZES)
    cut.add_argument("--move", choices=SHOT_MOVES,
                     help="camera move, compiled to camera motion (parameters: director move)")
    cut.add_argument("--angle", choices=SHOT_ANGLES)
    cut.add_argument("--intent", help="free-text shot intent")
    flags(cut)

    cut_remove = writes(group.add_parser("cut-remove", help="remove a cut; its neighbour covers the range"))
    cut_remove.add_argument("cut_id")
    flags(cut_remove)

    frame = writes(group.add_parser("frame", help="create or reframe a camera from subject, shot size, angle and side"))
    frame.add_argument("--camera", required=True, help="camera name or node id; an unused id creates the camera")
    frame.add_argument("--subject", action="append", required=True, dest="subjects", metavar="SUBJECT",
                       help="character name or node id (repeat once for a two-shot)")
    frame.add_argument("--size", required=True, choices=SHOT_SIZES)
    frame.add_argument("--angle", choices=SHOT_ANGLES, help="default eye-level")
    frame.add_argument("--side", choices=CAMERA_SIDES, help="seen from the subject's facing; default front")
    frame.add_argument("--over", help="over-the-shoulder: the near character (name or node id)")
    frame.add_argument("--shoulder", choices=("left", "right"), help="which shoulder of --over")
    frame.add_argument("--at", help=f"solve at this time, {_TIME} (default: the camera's first cut)")
    frame.add_argument("--lens", type=float, help="focal length in mm (default per shot size)")
    frame.add_argument("--distance", type=float, help="camera to subject distance in metres (default solved)")
    frame.add_argument("--tilt", type=float, help="tilt in degrees (default from --angle)")
    frame.add_argument("--name", help="camera name (also renames an existing camera)")
    frame.add_argument("--measure", action="store_true", help="measure imported subject characters in Chromium first")
    flags(frame)

    move = writes(group.add_parser("move", help="set and compile one cut's camera move"))
    move.add_argument("--cut", required=True, help="cut id")
    move.add_argument("--move", choices=SHOT_MOVES, help="move kind (default: the cut's current move)")
    move.add_argument("--subject", help="character name or node id (default: the camera's framing subject)")
    move.add_argument("--to", choices=SHOT_SIZES, help="push-in / pull-out target size (default one size step)")
    move.add_argument("--metres", type=float, help="push-in / pull-out distance, or track slide distance")
    move.add_argument("--zoom", action="store_true", help="push-in / pull-out by focal length only")
    move.add_argument("--lens", type=float, help="zoom target focal length in mm (with --zoom)")
    move.add_argument("--aim", help="pan sweep end: a name or node id, or a point x,y,z")
    move.add_argument("--side", choices=("behind", "left", "right"), help="follow side (default behind)")
    move.add_argument("--distance", type=float, help="follow distance in metres")
    move.add_argument("--direction", choices=("left", "right"), help="track slide direction (default right)")
    move.add_argument("--lag", type=float, help="operator lag in seconds (0 = locked)")
    flags(move)

    move_sync = writes(group.add_parser("move-sync", help="recompile every camera move of the active cut list"))
    move_sync.add_argument("--force", action="store_true", help="regenerate move clips edited or deleted in Studio")
    flags(move_sync, sequence_flag=False)

    apply = writes(group.add_parser("apply", help="apply a scene script: paths, cuts and lines in one step"))
    apply.add_argument("script", help="{\"scriptId\", \"duration\"?, \"paths\"?, \"cuts\"?, \"script\"?, \"cast\"?, "
                                      "\"lock\"?} JSON file, or -")
    apply.add_argument("--force", action="store_true", help="overwrite owned items edited or deleted in Studio")
    flags(apply, sequence_flag=False)

    ref = writes(group.add_parser("ref", help="copy a reference image into the project and bind it"))
    ref_target = ref.add_mutually_exclusive_group(required=True)
    ref_target.add_argument("--node", help="character or prop name or id (replaces its binding)")
    ref_target.add_argument("--scene", action="store_true", help="add a scene reference (replaced by id)")
    ref.add_argument("--image", required=True,
                     help="PNG, JPEG or WebP file, or the bare name of an image in the inbox folder, at most 25 MB")
    ref.add_argument("--description", required=True, help="one-line visual description (1..200 characters)")
    flags(ref)

    ref_remove = writes(group.add_parser("ref-remove", help="remove a node binding or one scene reference"))
    remove_target = ref_remove.add_mutually_exclusive_group(required=True)
    remove_target.add_argument("--node", help="character or prop name or id")
    remove_target.add_argument("--scene", action="store_true", help="remove the scene reference --id")
    ref_remove.add_argument("--id", dest="ref_id", metavar="REF", help="scene reference id (ref_<12 hex>)")
    flags(ref_remove)

    setting = writes(group.add_parser("setting", help="set or clear the scene setting text (written to scene.json; used in h3 profile prompts)"))
    setting_target = setting.add_mutually_exclusive_group(required=True)
    setting_target.add_argument("--text", help="one line, 1..300 characters, in the prompt language "
                                               "(for example \"a dim wooden village tavern at night\")")
    setting_target.add_argument("--clear", action="store_true", help="remove the setting text")
    setting.add_argument("--seed", type=int, help="seed stored with the setting (0..2147483647; listed by director show)")
    flags(setting)

    character = writes(group.add_parser("character", help="set or clear a character's identity colour (path line, "
                                                          "lanes and export figures)"))
    character.add_argument("--node", required=True, help="character name or id")
    color_target = character.add_mutually_exclusive_group(required=True)
    color_target.add_argument("--color", help="palette id (" + ", ".join(PALETTE_IDS) + ") or #RRGGBB")
    color_target.add_argument("--clear-color", action="store_true",
                              help="remove the set colour; the character gets its default palette colour again")
    flags(character)

    lock = writes(group.add_parser("lock", help="lock set nodes so Studio clicks pass through them (or --unlock)"))
    lock_target = lock.add_mutually_exclusive_group(required=True)
    lock_target.add_argument("--node", action="append", dest="nodes", metavar="NODE",
                             help="node name or id; repeat for more")
    lock_target.add_argument("--all-props", action="store_true",
                             help="every prop and primitive, not characters or cameras")
    lock_target.add_argument("--all", action="store_true", dest="all_nodes", help="every node")
    lock.add_argument("--unlock", action="store_true", help="unlock instead of lock")
    flags(lock)

    lint = group.add_parser("lint", help="whole-scene report: structure plus checks over time (always exit 0)")
    lint.add_argument("directory")
    lint.add_argument("--measure", action="store_true", help="measure imported props in Chromium first")

    review = group.add_parser("review", help="render a review sheet per cut (first/middle/last frame, labelled)")
    review.add_argument("directory")
    review.add_argument("--cut", action="append", dest="cut_ids", metavar="ID",
                        help="review only this cut (repeatable; default: every cut of the active sequence)")
    review.add_argument("--width", type=int, help="frame width in pixels (default 640)")
    review.add_argument("--height", type=int, help="frame height in pixels (default 360)")

    export = group.add_parser("export", help="export the active cut list as a neutral bundle under "
                                             "<exports>/<project>/<id> (.topview-3d/exports/<id> without settings, "
                                             "or --out DIR): whitebox video, sheets, grey environment "
                                             "images, references and scene.json (--profile h3 adds model segments "
                                             "and prompts)")
    export.add_argument("directory")
    export.add_argument("--profile", choices=("generic", "h3"),
                        help="export profile: generic (default, neutral: plain scene data, exact cut lengths) or h3 "
                             "(MiniMax-H3 formatting adapter: 17n+5 segments, prompt.md, <Picture N>)")
    export.add_argument("--max", dest="max_value", metavar="DURATION",
                        help="segment maximum: seconds (10, 10s) or frames (243f); default the profile's "
                             "(model profiles only)")
    export.add_argument("--short-side", type=int, metavar="N",
                        help="short side in pixels (default the profile's: h3 512, generic 768)")
    export.add_argument("--lang", choices=("en", "zh"), help="prompt language (default en; model profiles only)")
    export.add_argument("--prompt-style", choices=("ranges", "h3-shots"),
                        help="segment prompt form (default: the profile's; model profiles only)")
    export.add_argument("--figures", choices=("proxy", "mannequin"),
                        help="how characters are drawn in the export media (default: the profile's; proxy)")
    export.add_argument("--props", choices=("textured", "clay"),
                        help="how props and primitives are drawn in the video and environment images "
                             "(default textured)")
    export.add_argument("--plates", choices=("auto", "first", "none", "anchor"),
                        help="grey environment images per cut camera (default: the profile's plateFrames, auto: one "
                             "per camera pose, more for a moving camera; first = the first frame of each cut; none = "
                             "no plates; anchor = only the wide anchor plate)")
    export.add_argument("--group", choices=("cuts", "scene"),
                        help="segment grouping (model profiles only): cuts (default, as few cuts per segment as "
                             "possible) or scene (the whole cut list in one segment with its hard cuts; raise --max "
                             "to fit it)")
    export.add_argument("--name", metavar="ID", help="export id (default e<sceneSequence>-<YYYYMMDD-HHMMSS>)")
    export.add_argument("--profile-file", metavar="PATH",
                        help="JSON profile overrides keyed by profile id, applied over .topview-3d/profiles.json")
    export.add_argument("--out", metavar="DIR",
                        help="bundle folder (default <exports>/<project>/<export id>, or .topview-3d/exports/<id> "
                             "without settings)")
    export.add_argument("--dry-run", action="store_true", help="print the plan summary and write nothing")


def _deleted_refs(store: DirectorStore) -> list[dict[str, str]]:
    """Every tombstoned clip and node id with who deleted it: ``studio`` when the latest delete came from a Studio
    adopt, else ``cli`` (node ids let a scene script tell a camera the user deleted in Studio from a `node delete`)."""
    deleted_by: dict[str, tuple[int, str | None]] = {}
    for entry in store.operations.values():
        record = entry.get("record") or {}
        if record.get("kind") not in ("director.clip.delete", "director.node.delete"):
            continue
        sequence = record.get("sequence") or 0
        if sequence >= deleted_by.get(record.get("entityId"), (-1, None))[0]:
            deleted_by[record.get("entityId")] = (sequence, record.get("batchId"))
    return [{"id": entity_id, "by": "studio" if deleted_by.get(entity_id, (0, None))[1] == "studio" else "cli"}
            for entity_id, entity in store.entities.items()
            if not entity.live and entity.entity_type in (DIRECTOR_CLIP, DIRECTOR_NODE)]


def _refusal(answer: dict[str, Any]) -> LocalProjectError:
    code = NODE_CODES.get(answer.get("code"))
    if code is None:
        return LocalProjectError("RENDERER_FAILED", f"director-cli director refused with an unknown code "
                                 f"{answer.get('code')!r}", details={"command": "director", "answer": answer})
    return LocalProjectError(code, f"{answer.get('message') or code}; nothing was written",
                             details=answer.get("details"))


def _stage_and_commit(directory: str, body: dict[str, Any], *, dry_run: bool,
                      expected_sequence: int | None) -> dict[str, Any]:
    """Stage ``body`` (the Node `director` payload minus document/fcurves) on the stored snapshot, diff, commit.

    A Studio save that lands between the read and the write fails with ENTITY_VERSION_CONFLICT. The commit is
    strict unless it recreates a tombstoned clip id; then single-writer mode still checks every supplied version.
    The result carries Node's report (resolved, written, recreated; skipped/owned/removed for scripts).
    """
    project = open_project(directory)
    snapshot = project.store.assemble()
    check_scene_sequence({"expectedSceneSequence": expected_sequence}, snapshot["sceneSequence"])
    deleted = _deleted_refs(project.store)
    staged = director_cli("director", {**body, "document": snapshot["document"], "fcurves": snapshot["fcurves"],
                                       "deleted": deleted})
    if not staged.get("ok"):
        raise _refusal(staged)
    operations = diff_operations(snapshot, staged["document"], snapshot["fcurves"], snapshot["entityVersions"],
                                 stem="director")
    report = {key: staged[key] for key in REPORT_KEYS if key in staged}
    warnings = staged.get("warnings", [])
    if not operations:
        return {**base_result(project), "dryRun": dry_run, "operationCount": 0, "accepted": [],
                "warnings": warnings, **report}
    tombstones = {ref["id"] for ref in deleted}
    strict = not any(operation["entityId"] in tombstones for operation in operations)
    batch_id = new_scene_operation_id("director")
    if len(operations) <= MAX_BATCH_OPERATIONS:
        result = apply_operations(directory, operations, strict=strict, batch_id=batch_id, dry_run=dry_run,
                                  expected_sequence=expected_sequence)
    else:
        result = apply_operations_chunked(directory, operations, batch_id=batch_id, dry_run=dry_run, strict=strict)
    return {**result, "warnings": result["warnings"] + warnings, **report}


def director_write(directory: str, edits: list[dict[str, Any]], *, dry_run: bool,
                   expected_sequence: int | None = None) -> dict[str, Any]:
    """Targeted edits (path, line, cut, ...) through the staged commit."""
    return _stage_and_commit(directory, {"command": "edit", "edits": edits}, dry_run=dry_run,
                             expected_sequence=expected_sequence)


def director_apply(directory: str, script_path: str, *, force: bool, dry_run: bool) -> dict[str, Any]:
    """Scene script (D-01/D-12/D-14) through the staged commit; ``force`` overwrites owned items edited in Studio."""
    script, expected = _load_with_sequence(script_path)
    return _stage_and_commit(directory, {"command": "script", "script": script, "force": force},
                             dry_run=dry_run, expected_sequence=expected)


def _measure(project: Any, snapshot: dict[str, Any], node_ids: list[str]) -> dict[str, dict[str, Any]]:
    """Chromium bounds at frame 0 of ``node_ids``; nodes Chromium could not measure are left out (stay unmeasured)."""
    mapping = local_asset_map(asset_catalog(project.paths))
    bounds: dict[str, dict[str, Any]] = {}
    for start in range(0, len(node_ids), MEASURE_CHUNK):
        measured = director_cli("inspect-nodes", {
            "document": snapshot["document"], "fcurves": snapshot["fcurves"],
            "nodeIds": node_ids[start:start + MEASURE_CHUNK], "frames": [0], "localAssets": mapping,
            "publicAssetBase": ""})
        for row in measured.get("nodes") or []:
            node_id = row.get("nodeId") or row.get("id")
            if row.get("status") == "measured" and node_id and row.get("bounds"):
                bounds[node_id] = {"min": row["bounds"]["min"], "max": row["bounds"]["max"]}
    return bounds


def _frame_bounds(directory: str, edit: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Chromium bounds of the imported characters a `director frame` names (subjects and --over, by id or name);
    builtin characters have a known height and are not measured."""
    project = open_project(directory)
    snapshot = project.store.assemble()
    refs = {*edit.get("subjects", []), *([edit["subject"]] if "subject" in edit else []),
            *([edit["over"]] if "over" in edit else [])}
    builtin = {entry["id"] for entry in load_assets(builtin_asset_root(), "builtin") if entry["kind"] == "character"}
    node_ids = [node["id"] for node in snapshot["document"]["content"].get("nodes") or []
                if isinstance(node, dict) and node.get("type") == "character"
                and (node.get("id") in refs or node.get("name") in refs)
                and (node.get("metadata") or {}).get("assetId") not in builtin]
    return _measure(project, snapshot, node_ids) if node_ids else {}


def director_frame(directory: str, edit: dict[str, Any], *, measure: bool, dry_run: bool,
                   expected_sequence: int | None) -> dict[str, Any]:
    """`director frame` (CAM-02, D-06/D-07); ``measure`` passes Chromium bounds of imported subjects to the solver."""
    body: dict[str, Any] = {"command": "edit", "edits": [edit]}
    if measure:
        body["bounds"] = _frame_bounds(directory, edit)
    return _stage_and_commit(directory, body, dry_run=dry_run, expected_sequence=expected_sequence)


def director_lint(directory: str, *, measure: bool) -> dict[str, Any]:
    """Whole-scene report (structure + checks over time) plus the store's dangling references; a report, so exit 0."""
    project = open_project(directory)
    snapshot = project.store.assemble()
    body = {"command": "lint", "document": snapshot["document"], "fcurves": snapshot["fcurves"],
            "deleted": _deleted_refs(project.store)}
    result = director_cli("director", body)
    measured: list[str] = []
    unmeasured = list((result.get("coverage") or {}).get("unmeasured") or [])
    if measure and unmeasured:
        bounds = _measure(project, snapshot, unmeasured)
        if bounds:
            result = director_cli("director", {**body, "nodeBounds": {"0": bounds}})
            measured = sorted(bounds)
    issues = list(result.get("issues") or [])
    issues += [{"code": "DANGLING_REFERENCE", "severity": "error", "clipId": ref["entityId"], "nodeId": ref["ref"],
                "detail": ref["field"],
                "message": f"{ref['entityId']} {ref['field']} points at node {ref['ref']}, which does not exist",
                "hint": "remove the reference or restore the node"}
               for ref in project.store.dangling_references()]
    error_count = sum(1 for issue in issues if issue.get("severity") == "error")
    return {**base_result(project), **result, "ok": error_count == 0, "errorCount": error_count,
            "warningCount": len(issues) - error_count, "issues": issues, "measured": measured}


def _review_cut_ids(document: dict[str, Any], cut_ids: list[str] | None) -> None:
    """The checks Node's buildReviewPlan makes, done here so the common mistakes never start a browser."""
    editorial = document["content"].get("editorial") or {}
    sequence = next((item for item in editorial.get("sequences") or []
                     if isinstance(item, dict) and item.get("id") == editorial.get("activeSequenceId")), None)
    known = [clip.get("id") for clip in (sequence or {}).get("clips") or []]
    if not known:
        raise LocalProjectError("DIRECTOR_NO_CUTS", "the active cut list is empty; add cuts with `director cuts`")
    unknown = [cut_id for cut_id in cut_ids or [] if cut_id not in known]
    if unknown:
        raise LocalProjectError("DIRECTOR_CUT_NOT_FOUND", f"no cut {unknown[0]!r} in the active cut list",
                                details={"cutId": unknown[0], "known": known})


def _review_failure(error: LocalProjectError) -> LocalProjectError:
    """Node's thrown review errors as their own codes; any other renderer failure is RENDER_FAILED."""
    if error.code != "RENDERER_FAILED":
        return error  # BROWSER_NOT_INSTALLED, RENDER_RESULT_*: already precise
    reason = str((error.details or {}).get("reason") or "")
    if reason == "DIRECTOR_NO_CUTS":
        return LocalProjectError("DIRECTOR_NO_CUTS", "the active cut list is empty; add cuts with `director cuts`")
    if reason.startswith("DIRECTOR_CUT_NOT_FOUND:"):
        cut_id = reason.split(":", 1)[1]
        return LocalProjectError("DIRECTOR_CUT_NOT_FOUND", f"no cut {cut_id!r} in the active cut list",
                                 details={"cutId": cut_id})
    return LocalProjectError("RENDER_FAILED", reason or str(error), details=error.details)


def director_review(directory: str, *, cut_ids: list[str] | None, width: int | None,
                    height: int | None) -> dict[str, Any]:
    """Per-cut review sheets (CHK-02, D-13) in a render run under renders/<runId>; a failed run leaves nothing."""
    project = open_project(directory)
    assembled = project.store.assemble()
    document = assembled["document"]
    _review_cut_ids(document, cut_ids)
    mapping = local_asset_map(asset_catalog(project.paths))
    warnings = check_render_assets(document, mapping, "")
    run_id = uuid.uuid4().hex
    output_dir = project.paths.renders / run_id
    body: dict[str, Any] = {
        "document": document,
        "fcurves": assembled["fcurves"],
        "sceneSequence": assembled["sceneSequence"],
        "outputDir": str(output_dir),
        "publicAssetBase": "",
        "localAssets": mapping,
        "metadata": {
            "revision": project.metadata.get("revision", 0),
            "documentSha256": document_sha256(document),
            "builderVersion": builder_version(),
            "cliVersion": CLI_VERSION,
        },
    }
    if cut_ids:
        body["cutIds"] = list(cut_ids)
    if width is not None:
        body["width"] = width
    if height is not None:
        body["height"] = height
    try:
        result = director_cli("director-review", body)
    except LocalProjectError as error:
        shutil.rmtree(output_dir, ignore_errors=True)
        raise _review_failure(error) from error
    warnings += [item for item in result.get("warnings") or []
                 if not any(marker in str(item) for marker in BENIGN_RENDER_WARNINGS)]
    return {**base_result(project), "ok": True, "runId": run_id, "sceneSequence": assembled["sceneSequence"],
            "outputDir": result.get("outputDir", str(output_dir)), "cuts": result.get("cuts") or [],
            "blank": bool(result.get("blank")), "blockedRequests": result.get("blockedRequests") or [],
            "warnings": warnings, "manifest": result.get("manifest")}


def director_character(directory: str, *, node: str, color: str | None, clear: bool, dry_run: bool,
                       expected_sequence: int | None = None) -> dict[str, Any]:
    """Set (palette id or #RRGGBB) or clear one character's identity colour (D-09) through the staged write.

    The result adds ``character: {id, name, color: {hex, name, source}}``, the colour the character shows after the
    write (``source`` is ``default`` after a clear). Node refuses an unknown colour (DIRECTOR_EDIT_INVALID) and a
    node that is not a character (DIRECTOR_TARGET_NOT_FOUND).
    """
    edit = {"op": "character", "character": node, "color": None if clear else color}
    result = director_write(directory, [edit], dry_run=dry_run, expected_sequence=expected_sequence)
    item = next((entry for entry in result.get("resolved", []) if entry.get("kind") == "character"), None)
    if item is not None:
        result["character"] = {"id": item["id"], "name": item.get("name"), "color": item.get("color")}
    return result


def director_lock(directory: str, *, nodes: list[str] | None, all_props: bool, all_nodes: bool, unlock: bool,
                  dry_run: bool, expected_sequence: int | None = None) -> dict[str, Any]:
    """Lock or unlock set nodes (05.1 D-04): ``node.locked`` on named nodes, every prop and primitive, or every node.

    Studio clicks and box selection pass through locked nodes (and nodes under a locked group); nothing is locked by
    default. Only nodes whose flag changes are written, so a repeat writes nothing. The result adds
    ``lock: {locked, nodes: [{id, name?, type}]}`` (the changed nodes). Codes are the existing ones: an unknown node is
    DIRECTOR_TARGET_NOT_FOUND (or DIRECTOR_TARGET_AMBIGUOUS); a missing or doubled target flag is USAGE_INVALID.
    """
    edit: dict[str, Any] = {"op": "lock", "locked": not unlock}
    if nodes:
        edit["nodes"] = nodes
    else:
        edit["scope"] = "all" if all_nodes else "props"
    result = director_write(directory, [edit], dry_run=dry_run, expected_sequence=expected_sequence)
    item = next((entry for entry in result.get("resolved", []) if entry.get("kind") == "lock"), None)
    result["lock"] = {"locked": not unlock, "nodes": item.get("nodes", []) if item else []}
    return result


def director_show(directory: str) -> dict[str, Any]:
    project = open_project(directory)
    snapshot = project.store.assemble()
    deleted = _deleted_refs(project.store)
    summary = director_cli("director", {"command": "show", "document": snapshot["document"],
                                        "fcurves": snapshot["fcurves"], "deleted": deleted})
    # hold clips are derived (rewritten by every move sync), so their tombstones are not shown
    shown = [ref for ref in deleted if not (ref["id"].endswith(HOLD_CLIP_SUFFIX)
                                             and project.store.entities[ref["id"]].entity_type == DIRECTOR_CLIP)]
    return {**base_result(project), **summary, "references": reference_listing(project, summary.get("references")),
            "deleted": shown}


def _load_with_sequence(spec_path: str) -> tuple[dict[str, Any], int | None]:
    """A JSON spec without its optional ``expectedSceneSequence`` (checked here, never sent to Node)."""
    spec = load_spec(spec_path, "DIRECTOR_EDIT_INVALID")
    expected = spec.pop("expectedSceneSequence", None)
    if expected is not None and (type(expected) is not int or expected < 0):
        raise LocalProjectError("DIRECTOR_EDIT_INVALID", "expectedSceneSequence must be a non-negative integer")
    return spec, expected


def _spec_edit(op: str, spec_path: str) -> tuple[dict[str, Any], int | None]:
    spec, expected = _load_with_sequence(spec_path)
    return {**spec, "op": op}, expected


def _flag_edit(args: argparse.Namespace) -> dict[str, Any]:
    """One edit from command flags; absent optional flags are omitted (times stay the strings typed)."""
    sub = args.director_command
    if sub == "timeline":
        return {"op": "timeline", "duration": args.duration}
    if sub == "path-clear":
        return {"op": "path-clear", "character": args.character}
    if sub == "line-remove":
        return {"op": "line-remove", "id": args.line_id}
    if sub == "cut-remove":
        return {"op": "cut-remove", "id": args.cut_id}
    if sub == "line":
        edit = {"op": "line", "character": args.character, "kind": args.kind, "text": args.text,
                "start": args.start, "end": args.end}
        edit.update({key: getattr(args, key) for key in ("tone", "to", "id") if getattr(args, key) is not None})
        if args.offscreen:
            edit["offscreen"] = True
        return edit
    edit = {"op": "cut", **{key: getattr(args, key) for key in ("id", "camera", "start", "end")
                            if getattr(args, key) is not None}}
    shot = {key: getattr(args, key) for key in ("size", "move", "angle", "intent") if getattr(args, key) is not None}
    if shot:
        edit["shot"] = shot
    return edit


def _aim(raw: str) -> str | dict[str, float]:
    """``--aim``: three comma-separated numbers are a point {x, y, z}; anything else is a name or node id."""
    parts = raw.split(",")
    if len(parts) == 3:
        try:
            x, y, z = (float(part) for part in parts)
        except ValueError:
            return raw
        return {"x": x, "y": y, "z": z}
    return raw


def _frame_edit(args: argparse.Namespace) -> dict[str, Any]:
    subjects = list(args.subjects)
    if len(subjects) > 2:
        raise LocalProjectError("DIRECTOR_EDIT_INVALID", "director frame takes one or two --subject values")
    edit: dict[str, Any] = {"op": "frame", "camera": args.camera, "size": args.size}
    if len(subjects) == 1:
        edit["subject"] = subjects[0]
    else:
        edit["subjects"] = subjects
    edit.update({key: getattr(args, key) for key in ("name", "angle", "side", "over", "shoulder", "at", "lens",
                                                      "distance", "tilt") if getattr(args, key) is not None})
    return edit


def _move_edit(args: argparse.Namespace) -> dict[str, Any]:
    edit: dict[str, Any] = {"op": "move", "cut": args.cut}
    edit.update({key: getattr(args, key) for key in ("move", "subject", "to", "metres", "lens", "side", "distance",
                                                      "direction", "lag") if getattr(args, key) is not None})
    if args.zoom:
        edit["zoom"] = True
    if args.aim is not None:
        edit["aim"] = _aim(args.aim)
    return edit


def director_dispatch(args: argparse.Namespace) -> dict[str, Any]:
    sub = args.director_command
    if sub == "show":
        return director_show(args.directory)
    if sub == "lint":
        return director_lint(args.directory, measure=args.measure)
    if sub == "review":
        return director_review(args.directory, cut_ids=args.cut_ids, width=args.width, height=args.height)
    if sub == "export":
        from topview_3d_cli.local_director_export import director_export

        return director_export(args.directory, profile=args.profile, max_value=args.max_value,
                               short_side=args.short_side, lang=args.lang, prompt_style=args.prompt_style,
                               figures=args.figures, props=args.props, plates=args.plates, group=args.group,
                               name=args.name, profile_file=args.profile_file, dry_run=args.dry_run, out=args.out)
    if sub == "apply":
        return director_apply(args.directory, args.script, force=args.force, dry_run=args.dry_run)
    if sub == "frame":
        return director_frame(args.directory, _frame_edit(args), measure=args.measure, dry_run=args.dry_run,
                              expected_sequence=args.expected_sequence)
    if sub == "move":
        return director_write(args.directory, [_move_edit(args)], dry_run=args.dry_run,
                              expected_sequence=args.expected_sequence)
    if sub == "move-sync":
        edit = {"op": "move-sync", **({"force": True} if args.force else {})}
        return director_write(args.directory, [edit], dry_run=args.dry_run)
    if sub == "ref":
        return director_ref(args.directory, node=args.node, scene=args.scene, image=args.image,
                            description=args.description, dry_run=args.dry_run,
                            expected_sequence=args.expected_sequence)
    if sub == "setting":
        return director_setting(args.directory, text=args.text, seed=args.seed, clear=args.clear,
                                dry_run=args.dry_run, expected_sequence=args.expected_sequence)
    if sub == "character":
        return director_character(args.directory, node=args.node, color=args.color, clear=args.clear_color,
                                  dry_run=args.dry_run, expected_sequence=args.expected_sequence)
    if sub == "lock":
        return director_lock(args.directory, nodes=args.nodes, all_props=args.all_props, all_nodes=args.all_nodes,
                             unlock=args.unlock, dry_run=args.dry_run, expected_sequence=args.expected_sequence)
    if sub == "ref-remove":
        return director_ref_remove(args.directory, node=args.node, scene=args.scene, ref_id=args.ref_id,
                                   dry_run=args.dry_run, expected_sequence=args.expected_sequence)
    if sub in ("path", "cuts"):
        edit, expected = _spec_edit(sub, args.spec)
        return director_write(args.directory, [edit], dry_run=args.dry_run, expected_sequence=expected)
    return director_write(args.directory, [_flag_edit(args)], dry_run=args.dry_run,
                          expected_sequence=args.expected_sequence)
