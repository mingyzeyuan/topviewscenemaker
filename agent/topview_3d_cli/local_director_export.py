"""Director export bundle: plan, whitebox, plates, references, scene.json, model prompts, manifest (contract:
docs/topview-3d-cli.md). The default profile is neutral (D-23): no prompt.md, no segments/, no <Picture N>."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import struct
from datetime import datetime
from pathlib import Path
from typing import Any

from topview_3d_cli.local_assets import asset_catalog, check_render_assets, local_asset_map
from topview_3d_cli.local_director import _refusal
from topview_3d_cli.local_director_refs import references_dir
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import CLI_VERSION, Project, base_result, open_project, utc_timestamp
from topview_3d_cli.local_render import BENIGN_RENDER_WARNINGS, document_sha256
from topview_3d_cli.local_settings import folder
from topview_3d_cli.local_studio import studio_project_id
from topview_3d_cli.mp4_info import mp4_info
from topview_3d_cli.renderer import director_cli
from topview_3d_cli.runtime import builder_version

EXPORTS_DIR = "exports"
PROFILES_FILE = "profiles.json"
MANIFEST = "manifest.json"
SCENE = "scene.json"
DEFAULT_PROFILE = "generic"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
EXPORT_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
# Node's thrown director-export reasons that are not their own CLI code become RENDER_FAILED with the reason.
_RENDER_REASONS = ("DIRECTOR_VIDEO_JOB_INVALID:", "RENDER_OUTPUT_DIR_", "LOCAL_ASSET_PATH_INVALID:")


def exports_dir(project: Project) -> Path:
    """``<exports>/<project folder name>`` with an exports folder set, else the legacy ``.topview-3d/exports``."""
    exports = folder("exports")[0]
    if exports is None:
        return project.paths.state / EXPORTS_DIR
    root = project.paths.root
    return exports / (root.name or studio_project_id(root))  # a drive root has no name


def _profile_invalid(source: str, reason: str) -> LocalProjectError:
    return LocalProjectError("EXPORT_PROFILE_INVALID", f"profile override {source}: {reason}; nothing was written",
                             details={"source": source, "reason": reason})


def _profile_entry(path: Path, source: str, profile_id: str) -> dict[str, Any] | None:
    """The ``profile_id`` entry of a profile override file (None when the file has none)."""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise _profile_invalid(source, "file not found") from None
    except OSError as error:
        raise _profile_invalid(source, f"unreadable ({error.strerror or error})") from error
    except ValueError as error:
        raise _profile_invalid(source, f"not JSON ({error})") from error
    if not isinstance(raw, dict):
        raise _profile_invalid(source, "must be a JSON object keyed by profile id")
    bad = sorted(key for key, value in raw.items() if not isinstance(value, dict))
    if bad:
        raise _profile_invalid(source, f"entry {bad[0]!r} must be an object of profile fields")
    return raw.get(profile_id)


def profile_override(project: Project, profile_id: str, profile_file: str | None) -> tuple[dict[str, Any], list[str]]:
    """The selected profile's override: ``.topview-3d/profiles.json`` then ``--profile-file`` over it (shallow), and
    the sources that contributed (``project``, ``file:<basename>``; never a path). Node validates the fields."""
    merged: dict[str, Any] = {}
    sources: list[str] = []
    candidates = []
    project_file = project.paths.state / PROFILES_FILE
    if project_file.is_file():
        candidates.append(("project", project_file))
    if profile_file is not None:
        path = Path(profile_file).expanduser()
        candidates.append((f"file:{path.name}", path))
    for source, path in candidates:
        entry = _profile_entry(path, source, profile_id)
        if entry is not None:
            merged.update(entry)
            sources.append(source)
    return merged, sources


def _export_failure(error: LocalProjectError) -> LocalProjectError:
    """Node's thrown director-export errors: the encoder check keeps its code, the rest is RENDER_FAILED."""
    if error.code != "RENDERER_FAILED":
        return error  # BROWSER_NOT_INSTALLED, RENDER_RESULT_*: already precise
    reason = str((error.details or {}).get("reason") or "")
    if reason == "EXPORT_ENCODER_UNAVAILABLE":
        return LocalProjectError("EXPORT_ENCODER_UNAVAILABLE", "the browser cannot encode H.264 video at the export "
                                 "sizes; no export was written", details={"reason": reason})
    if not reason.startswith(_RENDER_REASONS):
        reason = reason or str(error)
    return LocalProjectError("RENDER_FAILED", reason, details=error.details)


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def _write(path: Path, text: str) -> None:
    """UTF-8 with LF line ends on every platform (bundles compare byte-equal across machines)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def scene_json(scene: Any) -> str:
    """scene.json text: sorted keys, UTF-8 characters kept, LF; byte-equal for the same scene and options."""
    return json.dumps(scene, ensure_ascii=False, indent=2, sort_keys=True) + "\n"


def _neutral(plan: dict[str, Any]) -> bool:
    return bool((plan.get("profile") or {}).get("neutral"))


def _check_media(folder: Path, job: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """mp4_info of every clip Node wrote; a frame count or size other than planned is RENDER_FAILED."""
    infos = {}
    for clip in job.get("clips") or []:
        expected = {"frames": len(clip.get("frames") or []), "width": clip.get("width"), "height": clip.get("height")}
        try:
            info = mp4_info(folder / clip["file"])
        except (OSError, ValueError) as error:
            raise LocalProjectError("RENDER_FAILED", f"{clip['file']}: {error}",
                                    details={"file": clip["file"], "expected": expected}) from error
        actual = {key: info[key] for key in expected}
        if actual != expected:
            raise LocalProjectError("RENDER_FAILED", f"{clip['file']} has {actual['frames']} frames at "
                                    f"{actual['width']}x{actual['height']}, planned {expected['frames']} at "
                                    f"{expected['width']}x{expected['height']}",
                                    details={"file": clip["file"], "expected": expected, "actual": actual})
        infos[clip["file"]] = info
    return infos


def _png_size(path: Path) -> tuple[int, int] | None:
    """Width and height from a PNG's IHDR chunk, or None when the file is not a PNG."""
    try:
        with path.open("rb") as stream:
            head = stream.read(24)
    except OSError:
        return None
    if len(head) < 24 or head[:8] != PNG_SIGNATURE or head[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", head[16:24])


def _check_plates(folder: Path, job: dict[str, Any]) -> None:
    """Every plate still Node was asked for is a PNG at the planned size; anything else is RENDER_FAILED."""
    for still in job.get("stills") or []:
        expected = {"width": still.get("width"), "height": still.get("height")}
        size = _png_size(folder / still["file"])
        if size is None:
            raise LocalProjectError("RENDER_FAILED", f"plate {still['file']} is missing or not a PNG",
                                    details={"file": still["file"], "expected": expected})
        actual = {"width": size[0], "height": size[1]}
        if actual != expected:
            raise LocalProjectError("RENDER_FAILED", f"plate {still['file']} is {size[0]}x{size[1]}, planned "
                                    f"{expected['width']}x{expected['height']}",
                                    details={"file": still["file"], "expected": expected, "actual": actual})


def _check_references(project: Project, plan: dict[str, Any]) -> None:
    folder = references_dir(project)
    for reference in plan.get("references") or []:
        if not (folder / str(reference.get("file"))).is_file():
            bind = reference.get("bind") or {}
            owner = "the scene" if bind.get("type") == "scene" else f"node {bind.get('nodeId')!r}"
            raise LocalProjectError(
                "DIRECTOR_REF_IMAGE_INVALID",
                f"reference {reference.get('id')} bound on {owner} has no file {reference.get('file')} in "
                f"{folder}; bind it again with `director ref`; nothing was written",
                details={"refId": reference.get("id"), "file": reference.get("file"), "bind": bind,
                         "reason": "bound file missing"})


def _md_cell(text: Any) -> str:
    return str(text if text is not None else "").replace("|", "\\|").replace("\n", " ")


def prompt_markdown(plan: dict[str, Any]) -> str:
    """prompt.md: fps, language and frame count (no title: titles may hold names), reference table, prompts."""
    frames = (plan.get("sequence") or {}).get("frames")
    lines = ["# Time-coded prompt", "", f"- fps: {plan.get('fps')}", f"- language: {plan.get('language')}",
             f"- frames: {frames}", "", "## References", "", "| Picture | Description | File |", "| --- | --- | --- |"]
    for reference in plan.get("references") or []:
        lines.append(f"| <Picture {reference.get('n')}> | {_md_cell(reference.get('description'))} | "
                     f"refs/{_md_cell(reference.get('file'))} |")
    plates = (plan.get("plates") or {}).get("items") or []
    if plates:
        # Plates are not numbered here: the bundle prompt cites only references; each segment numbers its own plate
        # pictures in refs.json.
        lines += ["", "## Plates", "", f"- anchor: {plan['plates'].get('anchor')}", "",
                  "| Plate | Frame | Role | File |", "| --- | --- | --- | --- |"]
        lines += [f"| {_md_cell(plate.get('id'))} | {plate.get('frame')} | {plate.get('role')} | "
                  f"{_plate_file(str(plate.get('id')))} |" for plate in plates]
    lines += ["", "## Prompt", "", (plan.get("prompt") or {}).get("text", "").rstrip("\n"), ""]
    return "\n".join(lines)


def _plate_file(plate_id: str) -> str:
    return f"plates/{plate_id}.png"


def _picture(picture: dict[str, Any]) -> dict[str, Any]:
    """A segment picture as listed in the manifest and results: {n, plateId} for a plate, else {n, refId}."""
    if picture.get("plateId"):
        return {"n": picture.get("n"), "plateId": picture["plateId"]}
    return {"n": picture.get("n"), "refId": picture.get("refId")}


def _segment_refs(segment: dict[str, Any], files: dict[str, str]) -> list[dict[str, Any]]:
    rows = []
    for picture in segment.get("pictures") or []:
        if picture.get("plateId"):
            rows.append({"n": picture.get("n"), "picture": picture.get("picture"), "kind": "plate",
                         "plateId": picture["plateId"], "file": f"../../{_plate_file(picture['plateId'])}",
                         "bind": picture.get("bind")})
        else:
            rows.append({"n": picture.get("n"), "picture": picture.get("picture"), "refId": picture.get("refId"),
                         "file": f"../../refs/{files.get(picture.get('refId'), '')}", "bind": picture.get("bind")})
    return rows


def _render_warnings(items: list[Any]) -> list[dict[str, Any]]:
    return [item if isinstance(item, dict) else {"code": "RENDER_WARNING", "message": str(item)}
            for item in items if not any(marker in str(item) for marker in BENIGN_RENDER_WARNINGS)]


def _cut_sheet(plan: dict[str, Any], cut_id: str) -> str | None:
    return next((sheet["file"] for sheet in (plan.get("videoJob") or {}).get("sheets") or []
                 if str(sheet.get("title", "")).startswith(f"{cut_id} · ")), None)


def _write_bundle(project: Project, folder: Path, plan: dict[str, Any], *, export_id: str, assembled: dict[str, Any],
                  sources: list[str], warnings: list[dict[str, Any]], infos: dict[str, dict[str, Any]]) -> dict:
    """refs/, scene.json, manifest.json (relative paths, sha256 of files); a model profile adds prompt.md and
    segments/NN/{prompt.txt, refs.json}."""
    neutral = _neutral(plan)
    files = {}
    references = []
    for reference in plan.get("references") or []:
        target = folder / "refs" / reference["file"]
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(references_dir(project) / reference["file"], target)
        files[reference["id"]] = reference["file"]
        references.append({"id": reference["id"], **({"n": reference["n"]} if "n" in reference else {}),
                           "file": f"refs/{reference['file']}", "sha256": _sha256(target),
                           "bind": reference.get("bind"), "description": reference.get("description")})
    _write(folder / SCENE, scene_json(plan.get("scene")))
    if not neutral:
        _write(folder / "prompt.md", prompt_markdown(plan))

    def media(file: str) -> dict[str, Any]:
        info = infos[file]
        return {"file": file, "codec": "avc", "width": info["width"], "height": info["height"],
                "frames": info["frames"], "seconds": info["seconds"], "sha256": _sha256(folder / file)}

    def sheet(file: str | None) -> dict[str, Any] | None:
        return {"file": file, "sha256": _sha256(folder / file)} if file and (folder / file).is_file() else None

    items = []
    for segment in plan.get("segments") or []:
        directory = segment["dir"]
        prompt = segment.get("prompt") or {}
        _write(folder / directory / "prompt.txt", prompt.get("text", "").rstrip("\n") + "\n")
        _write(folder / directory / "refs.json", _json(_segment_refs(segment, files)))
        items.append({
            **{key: segment.get(key) for key in ("index", "dir", "cutIds", "source", "edit", "keptFrames",
                                                  "renderedFrames", "padFrames", "padCamera", "padPastSceneEnd")},
            "pictures": [_picture(picture) for picture in segment.get("pictures") or []],
            "prompt": {"file": f"{directory}/prompt.txt", "words": prompt.get("words"), "style": prompt.get("style")},
            "refs": f"{directory}/refs.json",
            "whitebox": media(f"{directory}/whitebox.mp4"),
            "sheet": sheet(f"{directory}/sheet.png"),
        })
    profile = dict(plan.get("profile") or {})
    styles = {item["prompt"]["style"] for item in items if item["prompt"]["style"]}
    if len(styles) == 1:
        profile["promptStyle"] = styles.pop()
    profile["sources"] = sources
    document = assembled["document"]
    model = {} if neutral else {"prompt": {"file": "prompt.md", "words": (plan.get("prompt") or {}).get("words")},
                                "segments": {"group": plan.get("group"), "profile": profile, "items": items}}
    manifest = {
        "version": 1,
        "kind": "director-export",
        "exportId": export_id,
        "createdAt": utc_timestamp(),
        "generator": {"cliVersion": CLI_VERSION, "builderVersion": builder_version()},
        "source": {"sceneSequence": assembled["sceneSequence"], "revision": project.metadata.get("revision", 0),
                   "documentSha256": document_sha256(document), "projectId": studio_project_id(project.paths.root)},
        "fps": plan.get("fps"),
        "aspectRatio": plan.get("aspectRatio"),
        **({} if neutral else {"language": plan.get("language")}),
        "figures": plan.get("figures"),
        "props": plan.get("props"),
        "setting": plan.get("setting"),
        **_manifest_plates(folder, plan),
        "sequence": plan.get("sequence"),
        "sizes": plan.get("sizes"),
        "media": {"whitebox": media("whitebox.mp4")},
        "references": references,
        "shots": [{**shot, "sheet": sheet(_cut_sheet(plan, shot.get("cutId", "")))}
                  for shot in plan.get("shots") or []],
        "profile": {**(plan.get("profile") or {}), "sources": sources},
        "scene": SCENE,
        "sceneSha256": _sha256(folder / SCENE),
        **model,
        "warnings": warnings,
    }
    _write(folder / MANIFEST, _json(manifest))
    return manifest


def _manifest_plates(folder: Path, plan: dict[str, Any]) -> dict[str, Any]:
    """{"plates": {rule, items, anchor}} with each plate's file, size and sha256; {} without plates (rule none), so
    such a manifest is the one written before plates existed."""
    plates = plan.get("plates") or {}
    if not plates.get("items"):
        return {}
    size = (plan.get("sizes") or {}).get("segment") or {}
    items = [{**{key: plate.get(key) for key in ("id", "cameraNodeId", "frame", "role", "cutIds")},
              "file": _plate_file(plate["id"]), "width": size.get("width"), "height": size.get("height"),
              "sha256": _sha256(folder / _plate_file(plate["id"]))} for plate in plates["items"]]
    return {"plates": {"rule": plates.get("rule"), "items": items, "anchor": plates.get("anchor")}}


def _plan_options(*, profile: str | None, max_value: str | None, short_side: int | None, lang: str | None,
                  prompt_style: str | None, figures: str | None, plates: str | None, group: str | None,
                  override: dict[str, Any], props: str | None = None) -> dict[str, Any]:
    """Export-plan options; an absent flag is left out so the profile (and its override) decides."""
    options = {key: value for key, value in (("profile", profile), ("max", max_value), ("shortSide", short_side),
                                             ("lang", lang), ("promptStyle", prompt_style), ("figures", figures),
                                             ("props", props), ("plates", plates), ("group", group))
               if value is not None}
    if override:
        options["profileOverride"] = override
    return options


def _dry_run(project: Project, plan: dict[str, Any], *, export_id: str, export_dir: Path, sources: list[str],
             warnings: list[dict[str, Any]]) -> dict[str, Any]:
    model = {} if _neutral(plan) else {
        "prompt": (plan.get("prompt") or {}).get("text"),
        "segments": [{**{key: segment.get(key) for key in ("index", "dir", "cutIds", "edit", "keptFrames",
                                                             "renderedFrames", "padFrames", "padPastSceneEnd")},
                      "pictures": [_picture(picture) for picture in segment.get("pictures") or []],
                      "prompt": (segment.get("prompt") or {}).get("text")}
                     for segment in plan.get("segments") or []]}
    return {**base_result(project), "ok": True, "dryRun": True, "exportId": export_id, "exportDir": str(export_dir),
            "profile": {**(plan.get("profile") or {}), "sources": sources}, "figures": plan.get("figures"),
            "props": plan.get("props"), "group": plan.get("group"),
            "sizes": plan.get("sizes"),
            **({"plates": plan["plates"]} if (plan.get("plates") or {}).get("items") else {}),
            "sequence": plan.get("sequence"),
            "references": [{key: reference[key] for key in ("n", "id", "file", "bind", "description")
                            if key in reference} for reference in plan.get("references") or []],
            "scene": plan.get("scene"),
            **model,
            "warnings": warnings}


def director_export(directory: str, *, profile: str | None, max_value: str | None, short_side: int | None,
                    lang: str | None, prompt_style: str | None, figures: str | None, plates: str | None,
                    group: str | None, name: str | None, profile_file: str | None, dry_run: bool,
                    out: str | None = None, props: str | None = None) -> dict[str, Any]:
    """Plan (Node export-plan), render (Node director-export), verify (mp4_info, plate PNG sizes) and write the
    bundle to ``--out`` (the bundle folder itself), else ``<exports>/<project folder name>/<id>/``, else (no
    settings) ``.topview-3d/exports/<id>/``; refusals come before Chromium and any failure removes the partial
    folder."""
    if name is not None and not EXPORT_ID.fullmatch(name):
        raise LocalProjectError("USAGE_INVALID", f"--name {name!r} must match {EXPORT_ID.pattern}")
    project = open_project(directory)
    assembled = project.store.assemble()
    document, fcurves = assembled["document"], assembled["fcurves"]
    override, sources = profile_override(project, profile or DEFAULT_PROFILE, profile_file)
    options = _plan_options(profile=profile, max_value=max_value, short_side=short_side, lang=lang,
                            prompt_style=prompt_style, figures=figures, plates=plates, group=group,
                            override=override, props=props)
    plan = director_cli("director", {"command": "export-plan", "document": document, "fcurves": fcurves,
                                     "options": options})
    if not plan.get("ok"):
        raise _refusal(plan)
    _check_references(project, plan)
    mapping = local_asset_map(asset_catalog(project.paths))
    warnings = [dict(item) for item in plan.get("warnings") or []]
    warnings += _render_warnings(check_render_assets(document, mapping, ""))
    export_id = name or f"e{assembled['sceneSequence']}-{datetime.now():%Y%m%d-%H%M%S}"
    final = Path(out).expanduser().resolve() if out else exports_dir(project) / export_id
    if dry_run:
        return _dry_run(project, plan, export_id=export_id, export_dir=final, sources=sources, warnings=warnings)

    if final.exists():
        raise LocalProjectError("EXPORT_EXISTS", f"{final} already exists; pass another --name or --out",
                                details={"exportId": export_id, "exportDir": str(final)})
    tmp = final.parent / f".{final.name}.tmp"  # same volume as final, so os.replace never copies
    shutil.rmtree(tmp, ignore_errors=True)  # left by a killed run
    final.parent.mkdir(parents=True, exist_ok=True)
    body = {
        "document": document,
        "fcurves": fcurves,
        "job": plan["videoJob"],
        "outputDir": str(tmp),
        "publicAssetBase": "",
        "localAssets": mapping,
        "metadata": {"revision": project.metadata.get("revision", 0), "documentSha256": document_sha256(document),
                     "builderVersion": builder_version(), "cliVersion": CLI_VERSION},
    }
    try:
        try:
            rendered = director_cli("director-export", body)
        except LocalProjectError as error:
            raise _export_failure(error) from error
        infos = _check_media(tmp, plan["videoJob"])
        _check_plates(tmp, plan["videoJob"])
        warnings += _render_warnings(rendered.get("warnings") or [])
        _write_bundle(project, tmp, plan, export_id=export_id, assembled=assembled, sources=sources,
                      warnings=warnings, infos=infos)
        os.replace(tmp, final)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    segments = [{"index": segment["index"], "dir": str(final / segment["dir"]), "cutIds": segment.get("cutIds"),
                 "keptFrames": segment.get("keptFrames"), "renderedFrames": segment.get("renderedFrames"),
                 "pictures": [_picture(picture) for picture in segment.get("pictures") or []],
                 "whitebox": str(final / segment["dir"] / "whitebox.mp4"),
                 "sheet": str(final / segment["dir"] / "sheet.png")}
                for segment in plan.get("segments") or []]
    whitebox = infos["whitebox.mp4"]
    model = {} if _neutral(plan) else {"prompt": str(final / "prompt.md"), "segments": segments}
    return {**base_result(project), "ok": True, "exportId": export_id, "exportDir": str(final),
            "manifest": str(final / MANIFEST), "profile": (plan.get("profile") or {}).get("id"),
            "figures": plan.get("figures"), "props": plan.get("props"),
            "whitebox": {"file": str(final / "whitebox.mp4"), "frames": whitebox["frames"],
                         "width": whitebox["width"], "height": whitebox["height"]},
            "scene": str(final / SCENE), **model,
            **({"plates": [str(final / still["file"]) for still in plan["videoJob"]["stills"]]}
               if plan["videoJob"].get("stills") else {}),
            "sheets": [str(final / sheet["file"]) for sheet in plan["videoJob"].get("sheets") or []],
            "blockedRequests": rendered.get("blockedRequests") or [], "warnings": warnings}
