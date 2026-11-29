<!-- Modified in Topview Director (fork of Topview 3D Builder), 2026. -->
# `topview-3d-cli` local CLI contract

`topview-3d-cli` edits a local, offline director project with the same operation semantics as the hosted
`Scene3dLiveOperationService`, and renders it with the Node/Playwright renderer in
`editor/packages/director-cli`. Installation: see the README.

The agent skill in `skills/topview-3d-cli/` is written against this contract. `scripts/lint_skills.py`
checks every command and long option it quotes against the parser (`local_cli.command_table()`), so
renaming or removing a command or option fails the lint until the skill is updated.

## Output and exit codes

- Success: one JSON object on **stdout**, exit **0**.
- Failure: `{"ok": false, "code": "<CODE>", "error": "<message>"}` on **stderr**, plus `details`
  when there is more to say (the failing `index`, the missing reference, or a renderer's full
  `stderr`; the message itself stays one line).
  - Exit **2**: the input is wrong (usage, missing project, malformed file, invalid operation or payload,
    a reference to a node, asset, pose or camera that does not exist).
    Fix the input and retry.
  - Exit **1**: the input was well-formed but could not be carried out (version conflict, a missing
    dependency, a renderer failure, corrupt project state).
- `doctor --json` prints the JSON report and **always exits 0**; callers gate on its `ok` field.
  Plain `doctor` prints a human-readable report and exits 1 (`DOCTOR_FAILED`) when a check fails.
- A failed write command (`document apply`, `node delete`, `node batch`, `pose apply`, `pose batch`,
  `bom checkpoint`) never writes anything. Every state file stays byte-identical. `--dry-run` runs the
  full validation and reports the result, including the `sceneSequence` the write would reach.
- Spec files (`node batch`, `pose batch`, `evaluate`, `inspect views`, `bom checkpoint`) are JSON
  objects; `-` reads stdin. NaN and Infinity are rejected.

## Commands

| Command | Purpose |
| --- | --- |
| `topview-3d-cli --version` | Print the CLI version. |
| `topview-3d-cli doctor [--json]` | Check python ≥ 3.11, node ≥ 20.6, the renderer runtime (`packaged` or `workspace`, see below), the built-in assets, the pinned Playwright, and Chromium; in a checkout also pnpm. Each failing check carries a `hint`. |
| `topview-3d-cli browser ensure [--with-deps]` | Idempotent. Installs the pinned Playwright into the user cache (packaged runtime only, with the `npm` that ships with Node) and then Chromium into Playwright's browser cache. `--with-deps` also installs Linux system packages. `render` never downloads anything; it fails with `BROWSER_NOT_INSTALLED` instead. |
| `topview-3d-cli studio open <dir>` | Start Studio with Node on `127.0.0.1:3002` when that port is free: the prebuilt `server.js` inside the package, or `next dev` in `editor/apps/studio` from a repository checkout. Drafts of the packaged Studio live in the user cache. It records the absolute project path in the user cache, so a Studio already running for another directory can open this one. The `url` uses an id of that path, not the folder name. It does not open a browser. Fails with `STUDIO_UNAVAILABLE` when neither is usable, `STUDIO_PROJECT_MISSING` when the running Studio does not see this project yet, or `STUDIO_START_FAILED` when it does not become ready. |
| `topview-3d-cli project init <dir> [--force]` | Create `<dir>/.topview-3d/` holding the empty director document and default camera (`cam-main`). With a projects folder set (see Settings), a bare name (no `/` or `\`, no drive, not `~`, `.` or `..`), for example `project init ticket-hall`, creates `<projects>/ticket-hall`, registers it for Studio and adds `projectsFolder`, `projectId` and `url` (the same form as `studio open`) to the result. A bare name whose folder exists in any form is refused with `PROJECT_EXISTS` (`details.reason` `project` or `folder exists`), `--force` with a bare name is `USAGE_INVALID` (it needs a full path), and an unusable name is `PROJECT_NAME_INVALID`. Without a projects folder a bare name still means `./<name>`; a path always works as before. `--template NAME` starts the project from a scene template (see [Scene templates](#scene-templates)). |
| `topview-3d-cli project status <dir>` | Metadata, a document summary, and dangling references. |
| `topview-3d-cli project adopt <dir> <edit.json\|->` | Write a Studio edit back into the entity store. The JSON object has `document`, `fcurves`, or both; the omitted side stays as stored. Later CLI commands then continue from that edit. `adopted` is false when nothing changed. With `base` (the `{document, fcurves}` Studio loaded or last saved) and an integer `baseSequence`, the edit is merged three-way instead of replacing the store: agent changes Studio did not touch are kept, and on the same item (node, clip, fcurves shard, scene key, sequence key or cut) Studio's value wins. The agent's losing values go to `.topview-3d/history.json`; the result adds `overwritten` (`[{historyId, kind, entityId, label}]`) and `externalChanges` (how many units the store changed since `base`). A malformed `base` fails with `PROJECT_ADOPT_INVALID`, a `baseSequence` above `sceneSequence` with `SEQUENCE_GAP`. |
| `topview-3d-cli project history <dir> [--limit N]` | Agent values that Studio saves overwrote, newest first (default 50): `id`, `at`, `sceneSequence`, `kind`, `entityId`, `label`, `agentValue`, `studioValue` and the cut/sequence location. |
| `topview-3d-cli project restore <dir> <historyId>` | Put one overwritten agent value back as a normal batch (same checks as `document apply`, so a clip whose node is gone fails with `DANGLING_REFERENCE`). A record whose agent value is `null` (the agent had deleted it) deletes the item again; a cut goes back after its recorded predecessor. Unknown ids fail with `HISTORY_NOT_FOUND`. |
| `topview-3d-cli document get <dir> [--summary \| --entity ID [--type node\|clip\|fcurves] [--include-curves]]` | Full document, merged fcurves, `entityVersions`, `sceneSequence`. `--summary` returns an outline without curves; `--entity` returns one node, clip or `fcurves__<nodeId>` shard with its `entityVersion` (`DOCUMENT_ENTITY_NOT_FOUND` otherwise). |
| `topview-3d-cli document validate <dir>` | Schema-validate the stored document and fcurves; fails with `DOCUMENT_INVALID` (and `details.danglingReferences`) when a clip, fcurves shard or node references a missing node. |
| `topview-3d-cli document apply <dir> <ops.json\|-> [--strict] [--dry-run]` | Apply one atomic batch. Refused with `DANGLING_REFERENCE` when it would add a reference to a missing node (references already stored do not block unrelated edits). |
| `topview-3d-cli node batch <dir> <spec.json\|-> [--dry-run]` | `{"expectedSceneSequence"?, "changes": [...]}` with 1..64 changes: `add_primitive`, `add_library` (`kind` `characters`/`props`, `libraryId` from the local manifests), `add_camera` (`presetId`, optional `subjectNodeId`), `update` (name, partial transform, `fov`, `distance`, or `view` = `{mode: world, position, target}` / `{mode: subject, subjectNodeId, offset, targetOffset}`), `delete` (cascading) and `repeat_primitive` (`nodeId_1..nodeId_count`). Changes are staged in order and compiled into one atomic batch of at most 64 operations. The result lists `createdIds`, `updatedIds`, `deletedIds`, compact `state` rows (primitives add `primitive: {kind, parameters, size}`, `size` scaled and before rotation) and the primitive `geometry` check. A change that cannot apply fails with `NODE_BATCH_REJECTED` and `details: {index, nodeId, reason}`; a missing node or asset fails with `DIRECTOR_NODE_NOT_FOUND` / `ASSET_NOT_FOUND` and the same details. |
| `topview-3d-cli node delete <dir> <nodeId> [--dry-run]` | Delete a node and, in the same batch, its clips, its `fcurves__<nodeId>`, and every reference to it (camera subject/lookAt target, children, transitions, editorial clips, physical constraints, script `addressee`, waypoint and start `facing` of kind `node`). Cascades over 64 operations are applied in chunks under one lock and one commit (`chunks`, `batchIds` in the result); `node batch` keeps the 64-operation limit (`DIRECTOR_BATCH_OPERATION_LIMIT`, or `DIRECTOR_DELETE_TOO_MANY_DEPENDENCIES` for one delete). |
| `topview-3d-cli render <dir> [payload.json]` | Render frames (default `[0]`) from the stored document and fcurves straight into `.topview-3d/renders/<runId>/`: `frame-<n>.png`, `contact-sheet.png` and `render.json` (run id, time, resolution, camera, sceneSequence, revision, document SHA-256, builder and CLI versions, blocked requests). The payload may only set `frames`, `width`, `height`, `cameraNodeId` and `publicAssetBase`. Models resolve through the local asset manifests; a missing character/prop model fails with `ASSET_NOT_AVAILABLE`, a missing motion only adds `MOTION_NOT_AVAILABLE:<id>` to `warnings` (the character keeps its pose/fcurves). Chromium blocks every request outside the local server and the optional `publicAssetBase`. `cameraNodeId` is checked before the renderer starts (`CAMERA_NOT_FOUND`, or `CAMERA_REQUIRED` for a non-camera node or a scene without cameras). Known headless console noise (`Mediabunny was loaded twice`, `GPU stall due to ReadPixels`) is dropped from the renderer's `warnings`. |
| `topview-3d-cli evaluate <dir> [plan.json\|-] [--frames 0,24] [--camera ID]` | Numerical checks (camera framing, origins in frustum, ground penetration, non-finite transforms) of the stored scene, or of a plan staged in memory: `{"changes": [...]}` (the `node batch` syntax) or `{"operations": [...]}` (the `document apply` syntax), plus optional `expectedSceneSequence`. Pure Node, no browser. Nothing is written (`persisted: false`). |
| `topview-3d-cli inspect nodes <dir> <nodeId>… [--frame N]` | Chromium mesh measurement of 1..16 nodes: world `bounds`, `size`, `origin`, landmarks or support surfaces, plus `grounding` (`grounded`/`floating`/`penetrating` against `groundHeight`, tolerance 0.02) and `pairs` (origin distance, horizontal distance, bounds gap, `boundsIntersect` and `overlapSize`). |
| `topview-3d-cli inspect views <dir> [views.json\|-] [--camera ID]… [--frames 0,24] [--primary ID]` | For each camera (default: every camera, frame 0), numerical checks plus one render run in `.topview-3d/renders/`. The spec is `{"expectedSceneSequence"?, "views": [{cameraNodeId, frames (1..3)}] (1..8), "width"?, "height"?, "primaryCameraNodeId"?}`. Characters are measured by their posed mesh bounds (`measurement`), so grounding and target framing follow the mesh, not the origin. Returns `renderStatus` per view, `checksComplete` with `checksBlockedBy` (stale scene, geometry issues, errors or below-ground warnings, the camera's target out of frame, incomplete renders; other nodes outside the frustum are informational), `primaryStoryPreview`, and records the evidence as the BOM `verification`. |
| `topview-3d-cli renders list <dir>` | Render runs from each `render.json`, oldest first, with `stale` when the run's `sceneSequence` is not the current one. |
| `topview-3d-cli renders show <dir> [runId] [--frame N]` | Absolute path, size and verified sha256 of the contact sheet (default) or one frame of a run (default: latest). `RENDER_NOT_FOUND` / `RENDER_IMAGE_INVALID` otherwise. |
| `topview-3d-cli generation record <dir> <spec.json\|->` | Offline bookkeeping for an image or video made elsewhere from this project's render frames. The spec is `{"kind": "image"\|"video", "provider", "model"?, "prompt", "references": [{runId, frame?} \| {video: path}] (1..8; a video is one exported from Studio, `.mp4/.webm/.mov`: only its size and sha256 are kept, it is not copied into the project, and `stale` is `null` with `sceneChecked: false` because the scene is not checked against it), "outputs": [{"file": path} \| {"url": address}] (up to 8), "status"?: "completed"\|"failed", "notes"?}`. Local output files (`.png/.jpg/.jpeg/.webp` for images, `.mp4/.webm/.mov` for videos) are copied to `.topview-3d/generations/<id>/out-<n>.<ext>` with size and sha256; the reference frames are read through `renders show`, so each carries its sha256 and `stale`. It never opens a network connection or downloads a URL, and the spec has no credential field: unknown keys are rejected, and an address carrying a signature or token is refused. A failed spec writes nothing. Does not change the scene or `sceneSequence`. |
| `topview-3d-cli generation list <dir>` | Recorded generations, oldest first, each with `sceneChangedSince` (the scene was edited after it was made). |
| `topview-3d-cli generation show <dir> [id]` | One generation (default: the latest) with the absolute `path` of each output, after checking each file against its recorded sha256 (`GENERATION_FILE_INVALID` otherwise). |
| `topview-3d-cli camera presets` | Camera preset ids, names and fov for `add_camera`. |
| `topview-3d-cli bom get <dir>` | The plan / constraint record `.topview-3d/bom.json` (empty when missing) with `observed` nodes and `verification.stale` derived from the current scene. |
| `topview-3d-cli bom checkpoint <dir> <patch.json\|->` | Merge `intent`, `relationships`, `constraints`, `cameras`, `notes`, `remove` and/or `modelReview` with compare-and-set on `expectedSceneSequence` and `expectedBomRevision`. `modelReview` needs current `inspect views` evidence; an omitted `sha256` is filled from it. |
| `topview-3d-cli asset list [<dir>] [--kind K]` | List built-in assets, plus the project's `.topview-3d/assets` when `<dir>` is given (project entries override built-ins with the same id). |
| `topview-3d-cli asset import (--project <dir> \| --builtin) <file> --kind character\|prop\|pose --id ID [--key K] [--cover IMG] [--name N] [--rig R] [--license L] [--source S]` | Copy a `.glb`/`.gltf` model or pose `.json` (and an optional `.webp`/`.png`/`.jpg` cover) into the asset root and add its manifest entry (size and SHA-256 recorded). `--key` is the value documents use in `metadata.modelUrl`. |
| `topview-3d-cli asset search [query] [--project <dir>] [--kind K] [--category C] [--tag T]… [--rig R] [--limit 20] [--offset 0]` | Every query token must match name, id, category, tags or rig (case-insensitive). Results are scored (name 3, exact tag 2, other fields 1) and carry `facets` (kind, category, rig, top tags) over all matches, `total`, `complete` and `nextOffset`. |
| `topview-3d-cli asset show <id> [--project <dir>] [--kind K]` | One entry with its absolute `path` and `coverPath`, pose `boneCount`/`hips`, and a `usage` snippet (a `node batch` change or a `pose batch` item). Pose ids work without the `a3d_pose_` prefix. |
| `topview-3d-cli pose catalog [--project <dir>] [--category C] [--tag T]` | Every pose sorted by category and name, with the category counts. |
| `topview-3d-cli pose apply <dir> <nodeId> <poseId> [--dry-run]` | A one-item `pose batch`. |
| `topview-3d-cli pose batch <dir> <spec.json\|-> [--dry-run]` | `{"expectedSceneSequence"?, "items": [{nodeId, poseId \| libraryId, position?, rotation?, scale?}]}` (1..16 characters, each once). Poses compile in one Chromium page onto the characters' joint controls; transforms apply afterwards; all in one batch. A locked character or one with motion clips fails with `POSE_BATCH_REJECTED`. |
| `topview-3d-cli settings show` | The settings home, `settingsFile`, `exists`, `version`, and the six folders (`projects`, `exports`, `inbox`, `templates`, `library`, `cache`), each with `path`, `source` (`env`, `settings`, `default`, `unset`; `invalid` when the file is broken) and its `env` name; `warnings` lists unknown members. An invalid file is reported with `ok: false`, `code`, `error` and exit 0. See [Settings](#settings). |
| `topview-3d-cli settings set [--projects DIR] [--exports DIR] [--inbox DIR] [--templates DIR] [--library DIR] [--cache DIR] [--dry-run]` | Change folders in `settings.json` (needs `TOPVIEW3D_HOME`). Each value is absolute or relative to the home. Validates (local drive, creatable and writable, not inside `<home>/app`, not the home, not another folder), copies the current file to `settings.json.prev`, then writes atomically, keeping unknown members. Returns the `settings show` fields plus `dryRun`, `changed[]` (`name`, `from`, `to`, `oldHasContent`, `oldEntries`: content stays in the old folder) and `registered` (scenes in the old projects folder added to the Studio list). `--cache` adds `restartRequired: true` and `notes`. `--dry-run` validates and reports without creating a folder or writing. |
| `topview-3d-cli template save <dir> <name> [--overwrite] [--thumb FILE \| --no-thumb] [--dry-run]` | Save the project's set as `<templates>/<name>/` (see [Scene templates](#scene-templates)). Returns `template` (`name`, `path`, `counts` {`props`, `primitives`, `groups`, `assets`, `references`}, `thumb`, `backup`) and `warnings`. An existing name is `TEMPLATE_EXISTS`; `--overwrite` first moves the old folder to `<templates>/.backup/`. Without `--thumb` / `--no-thumb` the thumbnail is rendered from the current camera. `--dry-run` writes and renders nothing and returns the same counts. |
| `topview-3d-cli template list` | `folder` and `templates[]` sorted by name: `name`, `createdAt`, `counts`, `thumb`; a broken template is listed with `invalid` (the reason) instead. Dot folders (`.backup`, `.tmp-*`) are skipped. |
| `topview-3d-cli template show <name>` | `name`, `path`, the checked `template` (template.json) and `files` (every file in the folder, relative). |
| `topview-3d-cli template rename <name> <new-name>` | Rename the folder and the `name` field: `renamed` {`from`, `to`}, `path`. A used name is `TEMPLATE_EXISTS`. |
| `topview-3d-cli template delete <name>` | Move the template to `<templates>/.backup/<name>-<YYYYMMDD-HHMMSS>/`: `deleted`, `backup`. Nothing is removed. |
| `topview-3d-cli template insert <dir> <name> [--expected-sequence N] [--dry-run]` | Add the template's set to the project as one group named after the template, in one commit (see [Scene templates](#scene-templates)). Returns the apply result plus `template`, `groupId`, `idMap` (template id -> project id), `assetsCopied`, `referencesCopied` and `warnings`. |
| `topview-3d-cli library list [--category C]` | `folder`, `models[]` (manifest entries with `fit`, `importedFrom`, `importedAt`), `categories` {name: count} and `suggested` (the built-in category suggestions). `--category` filters (case-insensitive). See [Model library](#model-library). |
| `topview-3d-cli library show <id>` | `model`, `path` (the model file), `users` (projects that place it) and `warnings`. An unknown id is `LIBRARY_MODEL_NOT_FOUND`. |
| `topview-3d-cli library import <file> --name NAME [--category C] [--size M] [--cover FILE] [--id ID] [--project DIR]` | Fit a `.glb`/`.gltf` (longest side 1.0 m or `--size`, bottom centre on the origin) and add it to the library as `lib_<slug>` with the key `library:lib_<slug>`; `--project` imports into that project's assets instead (id without `lib_`, key `local/props/<id><ext>`). Returns `root`, `target` (`library` or `project`), `model` (`id`, `key`, `name`, `category`, `coverPath`, `fit`), `usage.change` (the `node batch` `add_library` change that places it) and `warnings`. |
| `topview-3d-cli library update <id> [--name NAME] [--category C]` | Rename or re-categorise a model (at least one option): `model`. The id, key and file never change, so scenes that use it keep working; placed nodes keep their own names. |
| `topview-3d-cli library delete <id> [--dry-run]` | Refused with `LIBRARY_MODEL_IN_USE` (the projects in `details.projects`) while a project places the model; otherwise moves it to `<library>/.backup/<id>-<YYYYMMDD-HHMMSS>/`: `deleted`, `backup`, `warnings`. `--dry-run` returns `files` and `users` and moves nothing. |

### Director

Paths, cuts and script segments on top of the characters and cameras made with `node batch`. Times are seconds by default (`3.5`), or exact frames with an `f` suffix (`84f`); a seconds range end is exclusive (`--start 0 --end 5` is frames 0..119 at 24 fps), a frame end is inclusive (`119f`). Output shows every resolved time as `{seconds, frame}`. Characters, cameras and targets are named by node name or id; a name matching more than one node fails with `DIRECTOR_TARGET_AMBIGUOUS` (`details.candidates`), never a guess.

Every write stages the edit on the stored scene, then commits it with the entity versions it read, so a Studio save that lands in between fails with `ENTITY_VERSION_CONFLICT` (exit 1) instead of being overwritten; re-read and retry. An edit that would add a structural error (cut gap or overlap, missing camera, frame outside the timeline, two segments on one lane overlapping) fails with `DIRECTOR_STRUCTURE_INVALID` and `details.issues` (`code`, `message`, `hint` each); errors already stored do not block unrelated edits. Problems over time (fast or implausible leg speed, off-ground characters, ...) do not block the write: they come back in `warnings`. A failed write writes nothing; `--dry-run` validates without writing. The result adds `resolved` (seconds and frames of what was written; path `legs[].metresPerSecond` is the leg average that the speed warnings judge, `cruiseMetresPerSecond` the eased peak) and `written` (clip and cut ids); a write that changes nothing returns `operationCount: 0`. `--expected-sequence N` (or `expectedSceneSequence` in a spec) fails with `SCENE_SEQUENCE_CONFLICT` unless the project is at `N`. Removed ids are not reused by automatic ids; an explicit id that was removed earlier is recreated.

| Command | Purpose |
| --- | --- |
| `topview-3d-cli director show <dir>` | Director summary: timeline, characters (each with its identity `color`: `{hex, name, source}`, `source` `set` by `director character` or a script `cast`, else `default`), cameras, props (`{id, name, type}`), paths (waypoints, legs), active cut list with shot notes, script segments and script owners, every time in seconds and frames, `references` (`bindings: [{id, file, description, bind: {type, nodeId, nodeName}}]`, `unusedFiles`, `missingFiles`), `setting` (`{text, seed}` from `director setting`, or null), and `deleted` (the store's tombstones: `[{id, by}]` for every deleted node and clip id, `by` `studio` when the latest delete came from a Studio save, else `cli`; Studio reads them so it does not recreate what was deleted). Every character, camera and prop carries `locked` (`node.locked`, set by `director lock` or Studio's lock). |
| `topview-3d-cli director timeline <dir> --duration D [--dry-run] [--expected-sequence N]` | Set the scene length (`10` = frames 0..239 at 24 fps). Shrinking it so that a stored item ends after the new end fails with `DIRECTOR_STRUCTURE_INVALID`. |
| `topview-3d-cli director path <dir> <spec.json\|-> [--dry-run]` | Give one character a waypoint path, replacing its previous one: `{"character", "start"?, "speed"?, "startFacing"?, "id"?, "waypoints": [{x, z} \| {target: {relation, of, distance?}}, "at"?, "wait"?, "facing"?, "id"?], "expectedSceneSequence"?}`. Relative targets resolve to ground positions at write time (character distances centre to centre, props from the footprint edge); a waypoint without `at` is timed at 1.4 m/s (`timed: "walking-speed"`). |
| `topview-3d-cli director path-clear <dir> <character> [--dry-run] [--expected-sequence N]` | Remove the character's waypoint path (`DIRECTOR_PATH_NOT_FOUND` when it has none). |
| `topview-3d-cli director line <dir> --character C --kind action\|dialogue --text T --start S --end E [--tone T] [--to X] [--offscreen] [--id ID] [--dry-run] [--expected-sequence N]` | Add one script segment (default id `line_<n>`), or replace the segment `--id`. `--to` (addressee) and `--offscreen` (voice-over) are for dialogue only. |
| `topview-3d-cli director line-remove <dir> <lineId> [--dry-run] [--expected-sequence N]` | Remove one segment (`DIRECTOR_LINE_NOT_FOUND` otherwise). |
| `topview-3d-cli director cuts <dir> <spec.json\|-> [--dry-run]` | Replace the whole cut list: `{"cuts": [{camera, start, end?, shot?, id?}], "sequence"?, "expectedSceneSequence"?}`; an omitted `end` runs to the next cut (last cut: the timeline end). Writes the given sequence, else the active one, else `director_cuts`, and makes it active. `shot` = `{size?, move?, angle?, intent?}`. |
| `topview-3d-cli director cut <dir> [--id ID] [--camera CAM] [--start S] [--end E] [--size S] [--move M] [--angle A] [--intent TEXT] [--dry-run] [--expected-sequence N]` | With a range: put one camera over it, trimming or splitting the cuts it covers. With `--id` only: change that cut's camera and/or shot note (fields given are merged). `--size` wide, full, medium, close, extreme-close; `--move` static, push-in, pull-out, pan, track, follow (compiled into the cut's camera motion clip with default parameters; set parameters with `director move`); `--angle` high, eye-level, low. A cut whose move is set here is regenerated even if its clip was edited in Studio. |
| `topview-3d-cli director cut-remove <dir> <cutId> [--dry-run] [--expected-sequence N]` | Remove one cut; the previous cut extends over its range (the next one when it was first). `DIRECTOR_CUT_NOT_FOUND` otherwise. |
| `topview-3d-cli director frame <dir> --camera CAM --subject S [--subject S2] --size Z [--angle A] [--side SIDE] [--over C] [--shoulder left\|right] [--at T] [--lens MM] [--distance M] [--tilt DEG] [--name N] [--measure] [--dry-run] [--expected-sequence N]` | Create (an unused id) or reframe (a camera name or id) a camera from intent: one or two subjects, shot size (wide, full, medium, close, extreme-close), angle (high, eye-level, low), side (front, front-left, left, behind-left, behind, behind-right, right, front-right; relative to the subject's facing, so front-left is the subject's left) and over-the-shoulder (`--over` the near character, `--shoulder`). Reports the camera in `resolved` (`position`, `lookAt`, `rotation`, `fov`, `focalLength`, `distance`, `subjects[].height` with `heightSource`, `at`, `created`). Same inputs give the same pose; repeating the command writes nothing. Subject and look-at bindings of the camera are removed. A camera inside a prop or a blocked subject is still written, with `CAMERA_INSIDE_OBSTACLE` / `CAMERA_SUBJECT_BLOCKED` in `warnings`. Imported characters count as 1.6 m tall (`heightSource: default`) unless `--measure` measures them in Chromium first (`bounds`). |
| `topview-3d-cli director move <dir> --cut ID [--move KIND] [--subject C] [--to SIZE] [--metres M] [--zoom] [--lens MM] [--aim TARGET\|x,y,z] [--side behind\|left\|right] [--distance M] [--direction left\|right] [--lag S] [--dry-run] [--expected-sequence N]` | Set one cut's move (kind and parameters replace the previous ones) and compile it; regenerates that cut's clip even if it was edited in Studio. `--move static` removes the clip. A move that cannot compile fails (`DIRECTOR_MOVE_SUBJECT_REQUIRED`, `DIRECTOR_EDIT_INVALID`). |
| `topview-3d-cli director move-sync <dir> [--force] [--dry-run]` | Recompile every move of the active cut list. The result's `moves` lists one report per moving cut (`status` written / unchanged / skipped / removed), `skipped` the clips kept because the user trimmed, dragged or deleted them in Studio (`edited-outside-script`, `deleted-in-studio`) or whose camera is locked (`camera-locked`), `removed` the clips of cuts that no longer move. `--force` regenerates edited and deleted clips. |
| `topview-3d-cli director apply <dir> <script.json\|-> [--force] [--dry-run]` | Apply a scene script in one step: `{"scriptId", "title"?, "duration"?, "activate"?, "paths"?: [director path specs, `id` optional], "cuts"?: [director cuts entries], "script"?: [{id, character, kind, text, start, end, tone?, to?, offscreen?}], "cast"?: [{character, color}], "lock"?: {allProps?, nodes?}, "expectedSceneSequence"?}`. `cast` sets identity colours (`color` as in `director character`; each character at most once); a script without `cast` never touches colours, and a re-applied `cast` clears the colours it owns of characters it no longer lists. Items it writes are owned by the script and get ids `<scriptId>__p_<id or character id>`, `<scriptId>__l_<id or n>` and `<scriptId>__c_<id or n>` (n = 1-based position; give `id`s so edits to the list keep them stable); the cuts go to the sequence `<scriptId>` (made active unless `activate: false`). Relative targets are kept in the script and resolved again on every apply. Re-applying the same script writes nothing (`operationCount: 0`); a changed script rewrites or removes only its own items and never touches items it does not own. An owned item the user edited or deleted in Studio is kept and listed in `skipped` (`[{kind, id, reason: edited-outside-script \| deleted-in-studio}]`; a colour changed outside the script, or set by `director character` or Studio, is `{kind: cast, id: <character id>, reason: edited-outside-script}`) unless `--force`, which overwrites or recreates it. The result adds `owned` (`{paths, lines, cuts, sequenceId}`, plus `cast` (character ids) when the script has a `cast` section), `removed` and `recreated`. A path for a script character, an owned id or the sequence `<scriptId>` held by something the script does not own fails with `DIRECTOR_SCRIPT_CONFLICT`. Scripts over 64 operations commit in one locked, all-or-nothing chunked batch. `lock` locks set nodes on apply, as `director lock` does: `allProps: true` = every prop and primitive, `nodes` = node names or ids (at least one of them). It is applied after the move sync, so a camera it locks still gets its moves compiled on that apply (later applies skip it, `camera-locked`). The lock is not owned: re-applying writes nothing, dropping the section or a node from it unlocks nothing, and a script without `lock` never touches locks. A camera of the script's own `cameras` section cannot be in `lock.nodes` (`DIRECTOR_EDIT_INVALID`, because a locked script camera refuses the next apply); an unknown node is `DIRECTOR_TARGET_NOT_FOUND`. |
| `topview-3d-cli director lint <dir> [--measure]` | Whole-scene report, always exit 0: `{ok, errorCount, warningCount, issues, coverage: {checks, unmeasured, sampledFrames, frameStart, frameEnd}, measured}`; `ok` is false when any issue is an error. Every issue has `code`, `severity`, `message`, `hint` and the ids it concerns (`clipId`, `nodeId`, `otherNodeId`, `waypointId`, frames). Props without a footprint are listed in `coverage.unmeasured` and are not obstacles; `--measure` first measures them in Chromium (frame 0, 16 per call) and lists those it measured in `measured`. |
| `topview-3d-cli director review <dir> [--cut ID]... [--width N] [--height N]` | Render one review sheet per cut of the active cut list (`--cut`, repeatable, limits it to those cuts): the first, middle and last frame of the cut, each from the cut's camera and labelled with cut id, camera name and time, plus a header with the cut's range and shot notes. Default 640x360 per frame (long edge capped at 1024). The run is written to `.topview-3d/renders/<runId>/`: `cut-<id>.png` (sheet), `cut-<id>-f<frame>.png` (frames; ids made file-safe) and `render.json` of kind `director-review`, so `renders list` and `renders show <dir> <runId> [--frame N]` work on it (`renders show` without `--frame` returns the first cut's sheet). Result: `{runId, outputDir, manifest, cuts: [{cutId, cameraNodeId, cameraName, title, sheet: {path, sha256, sizeBytes}, frames: [{frame, seconds, label, path, sha256, sizeBytes}]}], blank, blockedRequests, warnings}`. A scene without cuts fails with `DIRECTOR_NO_CUTS`, an unknown `--cut` with `DIRECTOR_CUT_NOT_FOUND` (`details.known`), both before Chromium starts; a missing Chromium gives `BROWSER_NOT_INSTALLED`, any other renderer failure `RENDER_FAILED`. A failed run leaves no run directory. |
| `topview-3d-cli director ref <dir> (--node NAME \| --scene) --image PATH --description TEXT [--dry-run] [--expected-sequence N]` | `--image` is a file path, or the bare name (no `/` or `\`, no drive) of an image in the inbox folder (see Settings): a bare name found there is read from the inbox, which is never moved or changed; otherwise it is a path as before. The result's `reference.source` is `inbox` or `path`. Copy a PNG, JPEG or WebP image (at most 25 MB; checked by its magic bytes) to `.topview-3d/references/ref_<sha256[:12]>.<png\|jpg\|webp>` and bind `{id, file, description}` (one line, 1..200 characters) on a character or prop (`node.director.reference`, replacing its binding) or on the scene (`content.director.references`, replaced by id). Moving or renaming the source later changes nothing; re-running the same command writes nothing (`operationCount: 0`); the result adds `reference` (`id`, `file`, `sha256`, `bytes`, `copied`). A missing, unreadable, too large or non-image file fails with `DIRECTOR_REF_IMAGE_INVALID` (`details.path`, `details.reason`) and writes nothing; a camera or other node type fails with `DIRECTOR_EDIT_INVALID`. `--dry-run` checks the image but copies nothing. A node binding lives on the node, so deleting the node deletes it (the file stays, listed in `director show` `unusedFiles`). |
| `topview-3d-cli director ref-remove <dir> (--node NAME \| --scene --id REF) [--dry-run] [--expected-sequence N]` | Remove a node's binding or one scene reference (`DIRECTOR_REF_NOT_FOUND` when there is none). The copied file is kept and listed in `director show` `unusedFiles`. |
| `topview-3d-cli director setting <dir> (--text TEXT [--seed N] \| --clear) [--dry-run] [--expected-sequence N]` | Set the scene setting text, for example `--text "a dim wooden village tavern at night"`, stored as `content.director.setting = {text, seed?}` (one line, 1..300 characters, trimmed; `--seed` 0..2147483647 is stored with it). Write it in the prompt language. `--clear` removes it. Scene references and other `content.director` keys stay; repeating the same command, or clearing an absent setting, writes nothing (`operationCount: 0`). Empty, too long or multi-line text, or a bad seed, fails with `DIRECTOR_EDIT_INVALID` and writes nothing; `--text` with `--clear`, or `--seed` with `--clear`, is `USAGE_INVALID`. `director export` puts the text once into every segment prompt and into `prompt.md`: `ranges` style first line `Setting: <text>.` (`--lang zh`: `场景：<text>。`; with a bound scene reference one line `Setting: <text>, as shown in <Picture 1> (<description>).`), `h3-shots` style `[Shot 1]` begins `The scene takes place in <text>.`; character names in it are replaced like other free text, and Chinese text in an English prompt is reported as field `setting.text` of `PROMPT_MIXED_LANGUAGE`. `director show` lists it as `setting` (`{text, seed}`, seed null when unset, or null). |
| `topview-3d-cli director character <dir> --node NODE (--color COLOR \| --clear-color) [--dry-run] [--expected-sequence N]` | Set or clear one character's identity colour, the colour of its path line, lanes and export figures (`node.director.color = {hex, name}`). `--node` is a character name or id; `--color` is a palette id (`blue`, `red`, `green`, `yellow`, `pink`, `cyan`, `purple`, `lime`, `navy`, `teal`; no skin-like tones) or `#RRGGBB`, named after the nearest palette colour (`#E0379B` is `pink`). `--clear-color` removes the set colour. A character without a set colour gets a default: set colours first, then each other character in node order takes the first palette colour not yet used (past ten they repeat), so removing or reordering a character can shift later defaults; setting a colour pins it. The result adds `character` (`{id, name, color: {hex, name, source}}`, the colour shown after the write; `source` is `default` after `--clear-color`). Repeating the same command writes nothing (`operationCount: 0`). An unknown colour fails with `DIRECTOR_EDIT_INVALID`; a node that is not a character with `DIRECTOR_TARGET_NOT_FOUND`; neither writes anything. A colour set here is not owned by a scene script, so a later `director apply` whose `cast` lists the character keeps it and lists it in `skipped` (kind `cast`) unless `--force`. Lint warns `CHARACTER_COLORS_CLOSE` when two characters' colours are hard to tell apart. |
| `topview-3d-cli director lock <dir> (--node NODE ... \| --all-props \| --all) [--unlock] [--dry-run] [--expected-sequence N]` | Lock set nodes as environment (`node.locked`), or unlock them with `--unlock`. Nothing is locked by default. In Studio's Scene and Director viewports a click and a box selection pass through locked nodes and nodes under a locked group to whatever is behind them; the Object panel can still select, edit and unlock them. `--node` is a node name or id of any type (props, primitives, groups, characters, cameras) and repeats for more; `--all-props` = every prop and primitive (Studio's Lock all props; not characters, cameras or groups); `--all` = every node. Exactly one of the three is required, else `USAGE_INVALID`. Only nodes whose flag changes are written: the result adds `lock` (`{locked, nodes: [{id, name, type}]}`, the changed nodes), and repeating the same command writes nothing (`operationCount: 0`). An unknown node fails with `DIRECTOR_TARGET_NOT_FOUND` and writes nothing. A locked node refuses `node batch` update / delete (`NODE_BATCH_REJECTED`) and `pose apply` / `pose batch` (`POSE_BATCH_REJECTED`), both with `details.reason` `NODE_LOCKED`, and `node delete` (`DIRECTOR_NODE_LOCKED`); a locked camera refuses `director frame` / `director move` (`DIRECTOR_CAMERA_LOCKED`) and the move sync leaves its clips alone (`skipped` reason `camera-locked`). Unlock a node before such an edit and lock it again after. |
| `topview-3d-cli director export <dir> [--profile generic\|h3] [--max DURATION] [--short-side N] [--lang en\|zh] [--prompt-style ranges\|h3-shots] [--figures proxy\|mannequin] [--props textured\|clay] [--plates auto\|first\|none\|anchor] [--group cuts\|scene] [--name ID] [--profile-file PATH] [--out DIR] [--dry-run]` | Export the active cut list as a model-agnostic bundle in `<exports>/<project folder name>/<exportId>/` when an exports folder is set (see Settings; a drive-root project uses its Studio id as the folder name), in `--out DIR` when given (the bundle folder itself; its parent is created, an existing folder is `EXPORT_EXISTS`), else in `.topview-3d/exports/<exportId>/` (no settings; bundles written there before stay there). Always use the result's `exportDir` (default id `e<sceneSequence>-<YYYYMMDD-HHMMSS>`, local time; `--name` must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, else `USAGE_INVALID`). **The default profile `generic` is neutral (D-23):** the bundle is `manifest.json`, `whitebox.mp4` (every cut at its exact length, no padding, 1366x768 at 16:9), `sheets/`, `plates/` (grey environment images, rule `auto`), `refs/` (the bound reference images with their descriptions in the manifest and `scene.json`), the setting text (manifest `setting`) and a plain `scene.json` (fields below the table); it has no `prompt.md`, no `segments/` folder, no reference numbers and no `<Picture N>` anywhere. Any generation step outside the tool assembles its own prompt from `scene.json`. `--profile h3` is an optional formatting adapter for MiniMax-H3: it adds the model parts marked *h3* below (17n+5 segments with padding, segment folders, `prompt.md` and `prompt.txt`, `<Picture N>` numbering; `--group scene`, `--plates anchor`, 896x512 default) and also writes `scene.json`. Under `generic`, `--max`, `--group scene`, `--lang` and `--prompt-style` have no effect and warn `EXPORT_OPTIONS_IGNORED` (`options`, `profile`). Layout: `manifest.json`; `whitebox.mp4` (H.264, every cut to its end at the scene fps and project aspect, short side `--short-side`, default the profile's: 512 for `h3` and 768 for `generic`); `sheets/cut-<cutId>.png` (first/middle/last tile per cut, tiles `sheets/cut-<cutId>-f<frame>.png`); `prompt.md` (*h3*: fps, language and frame count, a `<Picture N>` reference table, then one time-coded prompt per cut; no sequence or scene title); `refs/<file>` (copies of the bound reference images the export uses); `plates/<plateId>.png` (grey plates, see below); `segments/NN/{whitebox.mp4, prompt.txt, refs.json, sheet.png, f<i>.png}` (*h3*); `scene.json` (every profile). Segments (*h3*) follow the renderer profile: they start and end on cut boundaries and hold as few cuts as possible (a cut shorter than `minCutFrames` merges with a neighbour within the maximum); each clip is rendered to the next valid length (H3: 17n+5 frames) past the segment end (`renderedFrames`), and the adapter keeps the first `keptFrames`; pad frames continue the action while the camera holds the segment's last framing. `--max` (seconds `10`, `10s` or frames `243f`) sets the segment maximum up to the profile limit (H3 default 243 frames, limit 719). Sizes: H3 test clips render small (D-22): at 16:9 the segment clips, plates and the H3 generation size are 896x512 (multiples of 32) and the bundle whitebox 910x512; full size is opt-in with `--short-side 768` (1376x768 segments, 1366x768 whitebox) or `{"h3": {"defaultShortSide": 768}}` in a profile override. `--group scene` puts the whole cut list in one segment with all its hard cuts (no merging, no `SEGMENT_SHORT`; each cut keeps its own segment-local time range and shot wording in the prompt), so the sequence must fit the maximum: raise `--max` up to the profile limit (a 15 s scene of 360 kept frames renders 362 = 17x21+5, so `--max 362f`), else `EXPORT_SCENE_TOO_LONG`; `--group cuts` (default) is the per-cut grouping above. Characters are drawn as `--figures`: `proxy` (default for both profiles) is a body capsule, a head sphere and a dark nose marker that points along the character's facing (its travel direction on a path), so no library pose twist reaches the control video; body and head take the character's identity colour (`director character`, defaults in cast order, the same colour as `scene.json` `characters[].marker`) and the nose stays dark; a seated, lying or action pose is drawn standing and warns `PROXY_FIGURE_POSE`; `mannequin` draws the posed character. Props and primitives are drawn as `--props`: `textured` (default) keeps their materials; `clay` draws every prop and primitive in one flat grey `#cccccc` (characters unchanged) in the whitebox video, its clips, tiles and sheets and the environment plates. Every clip, tile and sheet of the export uses the same figures; `director review` sheets always show the mannequin. Environment plates (`--plates`, default the profile's `plateFrames`: `auto` for both profiles): one PNG per plate of the empty set (every character hidden; props and primitives drawn; no editor grid or names) from the cut's camera at the plate frame, at the segment clip size (896x512 at 16:9 for `h3` by default, 1366x768 for `generic`), in the same Chromium page as the whitebox. `auto` gives each cut 1 plate (first frame) when its camera turns less than 10 degrees and moves sideways less than 0.5 m, 2 (first, last) under 30 degrees and 2 m, else 3 (first, middle, last); a dolly along the view or a zoom does not count; `first` gives 1 per cut; plates with the same camera pose are shared. Identity colours in the *h3* prompts (D-09): `ranges` (`prompt.md` and every `prompt.txt`) adds one line per character visible in the prompt's cuts, in node order, after the setting line and before the first cut (`In <Video 1>, <Picture M> is the blue figure.`, a character without a picture there `In <Video 1>, the blue figure is a person.`; zh `<Video 1>中，<Picture M>是蓝色人形。`), then one guard line (`The coloured figures in <Video 1> only mark who is who; clothing and appearance come from the pictures.`, zh `<Video 1>中的颜色只用来区分人物，服装和外貌以参考图为准。`); a character's description follows its first mention, which is then this mapping line. `h3-shots` ends each visible character's subject line with `; in <Video 1> they are the blue figure.`, adds the same unbound line, and puts the guard line last in `subject_definitions`. `<Video 1>` is the whitebox clip the prompt goes with (`whitebox.mp4` for `prompt.md`, the segment clip for `prompt.txt`). The neutral bundle carries the colours only as `scene.json` markers. `anchor` keeps only the anchor plate as the one environment picture of every segment (one plate file, serving every cut); its prompt calls it the setting (`Setting: <Picture 1>, <setting>.`, without setting text `Setting: the room in <Picture 1>.`, zh `场景：<Picture 1>，<setting>。`, h3-shots `<Picture 1> shows the setting: <setting>.`) and no shot says which plate its background matches. `plateId` is `plate_<cameraNodeId>_f<frame>`. The anchor is the plate of the static cut with the widest view (else of the widest cut). Each segment cites its cuts' plates as scene pictures after the bound scene references and before the characters, and they count toward the reference limit (`EXPORT_REFS_OVER_LIMIT` suggests `--plates first` or `none`); plates without setting text warn `PLATE_SETTING_EMPTY`. `prompt.md` lists the plates in a `## Plates` table (anchor, plate id, frame, role, file) without picture numbers: the bundle prompt cites only references, and each segment numbers its own pictures. `--plates none` writes the bundle as before plates existed (no `plates/` folder, no `plates` keys, no plate pictures). After rendering, each plate must be a PNG at the segment size, else `RENDER_FAILED`. `prompt.txt` uses segment-local times and `<Picture 1..k>` numbered per segment; `refs.json` is `[{n, picture, refId, file: "../../refs/<file>", bind}]`, with plate rows `{n, picture, kind: "plate", plateId, file: "../../plates/<plateId>.png", bind: {type: "plate", cameraNodeId, frame}}`; prompt files and `refs.json` hold no export id, date or path, so two exports of the same scene and options compare equal. `manifest.json` (version 1, every path relative to the export folder): `exportId`, `createdAt`, `generator {cliVersion, builderVersion}`, `source {sceneSequence, revision, documentSha256, projectId}` (`projectId` is the Studio id of the project, a hash, so two projects with the same folder name stay apart under `<exports>/<name>/`), `fps`, `aspectRatio`, `language` (*h3*), `figures` (`proxy` or `mannequin`), `setting` (`{text, words}` from `director setting`, or null), `plates` (only with plates: `{rule, items [{id, cameraNodeId, frame, role, cutIds, file, width, height, sha256}], anchor}`), `sequence {id, name, frames, seconds}`, `sizes {whitebox, segment}`, `media.whitebox {file, codec, width, height, frames, seconds, sha256}`, `references [{id, n (*h3*), file, sha256, bind, description}]`, `shots [{index, cutId, cameraNodeId, cameraName, edit, source, frames, shot, move, visible, script, prompt (*h3*), sheet}]` (edit ranges in sequence time), `profile` (the effective profile with `neutral`, `overridden` and `sources`), `scene` (`"scene.json"`), `sceneSha256`, and for *h3* `prompt {file, words}` and `segments {group, profile, items}` where `group` is `cuts` or `scene`, `profile` is the effective renderer profile plus `overridden` (field names) and `sources` (`project`, `file:<basename>`) and each item has `index, dir, cutIds, source, edit, keptFrames, renderedFrames, padFrames, padCamera, padPastSceneEnd, pictures [{n, refId} or {n, plateId}], prompt {file, words, style}, refs, whitebox {.., sha256}, sheet {file, sha256}`, and `warnings` (plan warnings such as `SEGMENT_SHORT`, `SEGMENT_PAD_PAST_SCENE_END`, `LINE_CROSSES_SEGMENT`, `CHARACTER_REFERENCE_MISSING`, `PROXY_FIGURE_POSE`, `PROMPT_*`, `EXPORT_OPTIONS_IGNORED`, plus `RENDER_WARNING` items from the renderer). Media frame counts and sizes are checked after rendering with a built-in MP4 reader (whitebox = sum of the cut lengths, each segment = its rendered length); a mismatch is `RENDER_FAILED`. Result: `{exportId, exportDir, manifest, profile, figures, whitebox {file, frames, width, height}, scene, prompt, segments [{index, dir, cutIds, keptFrames, renderedFrames, pictures, whitebox, sheet}], sheets, plates (absolute plate files, only with plates), blockedRequests, warnings}` (`profile` is the profile id, `scene` the absolute `scene.json` path, `prompt` and `segments` *h3* only); `--dry-run` returns the plan instead (`dryRun: true`, `exportDir` (where the bundle would go), `profile`, `figures`, `group`, `sizes`, `plates` (`{rule, items, anchor}`, only with plates), `sequence`, `references`, `scene` (the scene data), for *h3* the prompt texts inline and segments, warnings) and writes nothing. Profile overrides change renderer limits without code: `.topview-3d/profiles.json` in the project, then `--profile-file PATH` over it, are JSON objects keyed by profile id (`{"h3": {"maxFrames": 1433, "defaultMaxFrames": 243}}`); the selected profile's entries are merged field by field over the built-in profile and validated (frame rule, fps, maximum and default maximum, merge threshold, size multiple, reference limit, prompt style, figures, plateFrames `auto`, `first` or `anchor`); an unreadable, non-JSON or non-object file or entry, or an invalid field, fails with `EXPORT_PROFILE_INVALID` (`details.source` and `reason`, or `details.field`). Refusals, all before Chromium starts and leaving no export folder: `DIRECTOR_NO_CUTS`, `DIRECTOR_STRUCTURE_INVALID`, `EXPORT_CUT_TOO_LONG` (`details.cutId`, `frames`, `maxFrames`; split the cut or raise `--max`; export never splits a cut), `EXPORT_SCENE_TOO_LONG` (`--group scene` only: `details.frames`, `seconds`, `maxFrames`, `profileLimitFrames`, `cutIds`; raise `--max` up to the profile limit or use `--group cuts`), `EXPORT_FPS_UNSUPPORTED` (H3 needs 24 fps; `--profile generic` takes any), `EXPORT_PROFILE_INVALID`, `EXPORT_REFS_OVER_LIMIT`, `EXPORT_EXISTS` (`--name` or the `--out` folder taken), `DIRECTOR_REF_IMAGE_INVALID` (a bound reference file is missing from `.topview-3d/references/`). `EXPORT_ENCODER_UNAVAILABLE` when the browser cannot encode H.264, `BROWSER_NOT_INSTALLED`, and `RENDER_FAILED` for any other renderer failure; the work folder `.<name>.tmp/` beside the bundle folder (same volume) is removed on any failure and renamed to the bundle folder only at the end. Studio never passes `--out`. Offline: no network request is made. |

Lint issue codes. **Errors** (a director write refuses to add them): `CUT_GAP`, `CUT_OVERLAP`, `CUT_CAMERA_MISSING`, `CUT_RANGE_INVALID`, `CUT_OUT_OF_RANGE`, `CUT_DUPLICATE_ID`, `CUT_SHOT_INVALID`, `SCRIPT_RANGE_INVALID`, `SCRIPT_OUT_OF_RANGE`, `SCRIPT_LANE_OVERLAP`, `SCRIPT_TARGET_MISSING`, `SCRIPT_TARGET_NOT_CHARACTER`, `PATH_TARGET_MISSING`, `PATH_TARGET_NOT_CHARACTER`, `PATH_DUPLICATE_FOR_CHARACTER`, `PATH_EMPTY`, `PATH_RANGE_MISMATCH`, `PATH_OUT_OF_RANGE`, `WAYPOINT_FRAMES_NOT_INCREASING`, and `DANGLING_REFERENCE` (a stored reference to a missing node, from the entity store). **Warnings** (writes succeed): `CUTS_DO_NOT_COVER_TIMELINE`, `SCRIPT_ADDRESSEE_MISSING`, `SCRIPT_ADDRESSEE_ON_ACTION`, `SCRIPT_TEXT_EMPTY`, `PATH_CHARACTER_OFF_GROUND`, `PATH_LEG_SPEED_RATIO`, `PATH_LEG_SPEED_FAST` (leg average above 2.5 m/s), `PATH_LEG_SPEED_IMPLAUSIBLE` (above 6 m/s), `WAYPOINT_ZERO_LENGTH_LEG`, `WAYPOINT_FACING_TARGET_MISSING`, `WAYPOINT_FACING_ON_PASS_THROUGH`, `CHARACTER_COLORS_CLOSE` (two characters' identity colours closer than ΔE2000 15, `value` the ΔE; set one with `director character --node X --color C`), and over time `PATH_THROUGH_OBSTACLE`, `CHARACTER_COLLISION`, `SPEAKER_NOT_VISIBLE`, `SPEAKER_OCCLUDED` (offscreen lines are not checked) and `AXIS_CROSSED` (a cut crosses the 180° line between the speakers). Camera warnings: `CAMERA_SUBJECT_LOST` (the subject is out of frame for 3+ frames of a moving cut), `CAMERA_FRAMING_DRIFT` (its eyes move more than 0.30 of the half frame width sideways, or sit in the edge band beyond 0.85 / 0.9, for 6+ frames), `CAMERA_PATH_THROUGH_OBSTACLE`, `CAMERA_INSIDE_OBSTACLE` and `CAMERA_SUBJECT_BLOCKED` (footprints inflated by 0.1 m; checked at each cut's first frame and each framed camera's solve frame), `CAMERA_MOVE_OUT_OF_SYNC` (`detail` range, inputs, missing, deleted-in-studio, ...), `CAMERA_MOVE_SUBJECT_MISSING`, `CAMERA_MOVE_OVERRIDDEN` (a subject follow binding overrides the motion), `CAMERA_KEYFRAMES_SUSPENDED` and `CAMERA_MOVE_OVERLAP`. A move without a subject is listed in `coverage.unmeasured` as `camera-move:<cutId>`.

Camera moves. A cut's move (`director cut --move`, `director move`, `director cuts` / scene script `move`) is compiled into one camera motion clip `<cutId>__move` over the cut's range, for the active cut sequence only: activating another sequence (for example a scene script with its own sequence) recompiles the moves for that sequence and removes the unedited move clips of the previous one. After a move the camera holds the move's end pose (D-18) until the frame before its next camera motion clip (its next move), or to the timeline end, so later static cuts on that camera show the held pose; before its first move it plays its placed pose. The hold is a derived clip `<cutId>__hold` that every move sync rewrites; never edit it by hand. Every director write re-syncs the moves (`moves`, `skipped`, `removed` in the result, plus `holds` = `{written, removed}` hold clip ids when any changed); `written` lists cuts and move clips only, while `operationCount` counts every store operation, hold upserts and deletes included; a clip the user trimmed, dragged or deleted in Studio is kept and reported in `skipped` until `director move-sync --force`, or a `director move` / `director cut --move` / `director cuts` of that cut. Keep Studio's chain camera motion off for director cameras. `director frame` without `--at` solves at the camera's first cut in the active cut list, or at the timeline start when it has none: frame after cutting, or pass `--at`, otherwise a later reframe lands elsewhere. `director show` reports each camera's `framing`, lens and `edited` (a scene-script camera changed outside the script), and each cut's `move` (`status` compiled, edited, out-of-sync, missing, deleted-in-studio or none, with start / mid / end pose); `show` recompiles the moving cuts, so it is slower on long follows.

#### Tool boundary

The CLI builds and directs the scene and exports a neutral bundle (`director export`: whitebox, sheets, grey
environment images, references, setting and `scene.json`); nothing in it is model-specific unless a model profile
such as `--profile h3` is asked for. The tool generates nothing: image styling and video rendering happen outside
it, with any model, and images made there come back as ordinary references (`director ref --node` for characters,
`director ref --scene` for environment or style images) before the next export. No command talks to a generation
service. The CLI and the bundled skill are the agent interface; there is no MCP server for it.

#### `scene.json`

`director export` writes `scene.json` in every bundle (neutral and `h3`). It is built by the pure builder function
`buildSceneData` and written with sorted keys, UTF-8 characters (no `\u` escapes) and LF line ends, so two exports of
the same scene and options are byte-equal; its sha256 is the manifest's `sceneSha256`. It holds only scene facts,
nothing model-specific: no prompt text, no picture numbers, no segment rule. Times are edit time (the cut list as one
take from 0). `start` / `end` pairs are half-open: `end.frame` is the last frame + 1, and `seconds = frame / fps`
rounded to 0.001. File paths are relative to the export folder. Numbers are rounded to 0.001.

| Field | Type | Meaning |
|---|---|---|
| `version` | `1` | format version |
| `kind` | `"director-scene"` | |
| `fps` | integer | scene fps |
| `frames`, `seconds` | integer, number | length of the cut list |
| `sequence` | `{id, name}` | active cut list; `name` string or null |
| `setting` | string or null | setting text from `director setting` |
| `characters[]` | `{id, name, marker, reference}` | every character node in node order; `marker` is `{color, name}`, the character's identity colour (`#RRGGBB` and its palette id, from `director character` or the default in cast order), the colour of its proxy figure in the whitebox; `reference` is `{id, file, description}` (`file` = `refs/<file>`) or null when unbound |
| `sceneReferences[]` | `{id, file, description}` | scene references (`director ref --scene`), `file` = `refs/<file>` |
| `environmentImages[]` | `{id, cameraNodeId, cameraName, frame, file, cutIds}` | the grey plates of the export (`--plates` rule): the empty set from `cameraNodeId` at source `frame`, `file` = `plates/<id>.png`, serving the cuts `cutIds`; empty with `--plates none` |
| `shots[]` | object | one per cut, in cut order: |
| `shots[].index`, `.cutId` | integer, string | 1-based cut order and cut id |
| `shots[].camera` | `{id, name}` | the cut's camera node; `name` string or null |
| `shots[].start`, `.end` | `{frame, seconds}` | edit time, half-open |
| `shots[].source` | `{frameStart, frameEnd}` | the cut's closed source frame range on the scene timeline |
| `shots[].shot` | `{size, move, angle, intent}` | shot note (`director cut`), each string or null |
| `shots[].move` | `{kind, subjectId, to}` or null | compiled camera move: kind (`follow`, `push-in`, ...), the subject node id or null, the push-in / pull-out target size or null; null for a static cut |
| `shots[].visible[]` | `{id, name, side, share, moving, position}` | characters in frame (by first visible frame): `side` `left` / `center` / `right` (head position at the middle frame), `share` fraction of the cut's frames visible, `moving` average ground speed over 0.3 m/s, `position` `{x, z}` ground position in metres at the middle frame |
| `shots[].lines[]` | object | action and dialogue lines that start in the cut (a line is listed once, in the cut where it starts): |
| `lines[].id`, `.kind` | string, `action` / `dialogue` | script clip id and kind |
| `lines[].speaker` | `{id, name}` | the character the line belongs to |
| `lines[].text` | string | verbatim, in the language it was written in |
| `lines[].tone` | string or null | tone of a dialogue line |
| `lines[].addressee` | `{id, name}` or null | who the line is said to |
| `lines[].voiceOver` | boolean | true for an offscreen line (`director line --offscreen`) |
| `lines[].start`, `.end` | `{frame, seconds}` | edit time, half-open, clipped to the cut list |

Bound props are not in `scene.json`; their reference images stay in `refs/` and the manifest `references`.

### Operation batch

`document apply` accepts either an array of operations or
`{"schemaVersion": 2, "batchId": "...", "expectedSceneSequence": N, "operations": [...]}` (all but
`operations` optional). With `expectedSceneSequence` the batch is refused with
`SCENE_SEQUENCE_CONFLICT` (`details: {expected, current}`) unless the project is at that sequence.
`-` reads the batch from stdin.

- A batch holds 1..64 operations, applied all-or-nothing.
- Each operation is `{operationId?, kind, entityId, payload, baseSequence?, expectedEntityVersion?}`.
- A missing `operationId` is filled in with `cli_<random>`.

| kind | entityId | payload (exact keys) |
| --- | --- | --- |
| `director.scene.set` | `director` | `{scene: {content: {...}}}`. This is a shallow merge of content fields; `nodes` and clip arrays are rejected. |
| `director.node.upsert` | node id | `{node}`. The node is normalized and schema-checked. |
| `director.node.delete` | node id | `{}`. Deletes **only** the node (hosted-service parity); `node delete` handles the cascade. |
| `director.clip.upsert` | clip id | `{clipKind: cameraMotion\|motion\|pathMotion\|script\|waypointPath, clip}`. `script` clips land in `scriptClips`, `waypointPath` clips in `waypointPathClips`; both use closed `[frameStart, frameEnd]` and integer frames. |
| `director.clip.delete` | clip id | `{}` |
| `director.fcurves.set` | `fcurves__<nodeId>` | `{version: 1, encoding: "compact-v1", fcurves: [...]}`. Every curve targets `t: ["node", <nodeId>]`. |
| `director.fcurves.delete` | `fcurves__<nodeId>` | `{}` |

References to missing nodes or clips are not errors. They appear as `warnings` in the result and as
`danglingReferences` in `status` and `validate`.

## Single-writer versioning

A local project has exactly one writer: the process running `topview-3d-cli` (writes are serialized by a
lock file, see Concurrent edits below). Within that model:

- `sceneSequence` rises by 1 for every accepted operation. Genesis (`project init`) uses 2: one for
  `scene.set` and one for the default camera.
- `baseSequence` is optional. If supplied, it must satisfy `0 ≤ baseSequence ≤ sceneSequence`, otherwise
  `SEQUENCE_GAP`. A stale (lower) base is accepted, as in the hosted service.
- `expectedEntityVersion`:
  - **Default (local) mode.**
    - Omitted or `null` overwrites the entity, whatever its current version.
    - A number must equal the current version.
    - A deleted id may be recreated, and its version continues from the tombstone.
  - **`--strict`** (hosted-service mode).
    - Creation requires `null` and yields version 1.
    - Updates and deletes require the exact current version.
    - Deleted ids stay deleted (`ENTITY_DELETED`).
- `operationId` is an idempotency key. Replaying the same body returns the original result without
  re-applying it. Reusing the id with a different body raises `OPERATION_KEY_REUSED`.

### Concurrent edits

Every write (`project init`, `project adopt`, `project restore`, `document apply`, `node`/`pose` batches,
`bom checkpoint`, `inspect views`) holds `.topview-3d/.lock` while it updates the project files. A second
writer waits and fails with `PROJECT_LOCKED` after 30 s; reads never wait. When a save
sends `base` (three-way `project adopt`), agent edits Studio has not loaded survive; when both sides changed
the same item, Studio wins and the agent's value is kept in `.topview-3d/history.json` (newest 200 records)
for `project history` / `project restore`.

## Project format (schemaVersion 2)

```
<dir>/.topview-3d/
  metadata.json   format, schemaVersion, cliVersion, builderVersion, revision, sceneSequence, updatedAt
  entities.json   authoritative entity store: versions, tombstones, sequence, operation log
  document.json   derived: assembled director document (read-only view)
  fcurves.json    derived: merged compact-v1 fcurves (read-only view)
  bom.json        plan / constraint record written by `bom checkpoint` and `inspect views`
  history.json    agent values overwritten by three-way `project adopt` (newest 200)
  assets/  renders/
```

- Each successful write:
  - validates the assembled document and fcurves;
  - writes `entities.json`, then the derived views, then `metadata.json`, each atomically (temp file + rename);
  - increments `revision` by 1.
- Hand edits to `document.json` or `fcurves.json` are ignored and overwritten on the next write.
- A schemaVersion 1 project (only `document.json`) is read through an in-memory genesis migration.
  `status` reports `migrationPending`, and the next write persists schemaVersion 2.
- `agent/topview_3d_cli/tests/fixtures/local-project/` is a reference project, rebuilt by applying its
  `operations.json` to a fresh `project init`.

## Runtime

The Python package finds the Node renderer in one of two places:

- **packaged** (installed wheel): the renderer, the builder build, the Draco decoder and the built-in
  assets ship inside the package (`topview_3d_cli/_runtime/`). Playwright is installed by
  `browser ensure` into the user cache, `<cache>/node/<cliVersion>/`, where `<cache>` is
  `~/Library/Caches/topview-3d-cli` (macOS), `%LOCALAPPDATA%\topview-3d-cli\Cache` (Windows) or
  `$XDG_CACHE_HOME/topview-3d-cli` / `~/.cache/topview-3d-cli` (Linux). `TOPVIEW3D_CACHE_DIR` overrides `<cache>`;
  with `TOPVIEW3D_HOME` set, `<cache>` is the settings cache folder (see [Settings](#settings)).
- **workspace** (editable install in a checkout): `editor/packages/director-cli`, the builder `dist/`
  and `builtin-assets/` straight from the repository; Playwright comes from the pnpm workspace.

A checkout wins when both exist; `TOPVIEW3D_RUNTIME=packaged|workspace` forces one.

## Settings

One file, `<home>/settings.json`, sets the folders Topview uses for both the CLI and Studio. `<home>` comes only
from `TOPVIEW3D_HOME` (set by the launcher and the shim of an install, for example `F:\Topview`, so the file is
`F:\Topview\settings.json`). There is no default home: without `TOPVIEW3D_HOME` no file is read and every folder
behaves as before (cache in the platform folder, exports inside the project).

Schema version 1 (a missing file under a set home counts as `{}`):

```json
{"version": 1, "projects": "F:\\Topview\\projects", "exports": "exports", "inbox": "inbox",
 "templates": "templates", "library": "library", "cache": "cache"}
```

Each folder resolves in this order, on every CLI call:

1. its environment variable, when non-empty: `TOPVIEW3D_PROJECTS_DIR`, `TOPVIEW3D_EXPORTS_DIR`,
   `TOPVIEW3D_INBOX_DIR`, `TOPVIEW3D_TEMPLATES_DIR`, `TOPVIEW3D_LIBRARY_DIR`, `TOPVIEW3D_CACHE_DIR`;
2. the value in `settings.json`, absolute or relative to the home (`~` expands);
3. `<home>/<name>`.

`TOPVIEW3D_PROJECTS` is not the projects folder: it stays Studio's list of extra project roots.

A file that is not JSON, not an object, has no integer `version`, has a `version` other than 1 (a newer CLI
wrote it), or has a folder value that is not a string is invalid: commands that need a folder other than the
cache fail with `SETTINGS_INVALID`, `settings show` reports it with `ok: false`, and `doctor` shows a failing
`settings` check (the `settings` check appears only when `TOPVIEW3D_HOME` is set). The cache then stays
`<home>/cache`, so the Studio list and the bridge keep working while the file is fixed.

Only `settings set` writes the file. It copies the current file to `settings.json.prev` first and keeps members
it does not know. Changing a folder applies to new items at once; existing content stays in the old folder
(`changed[].oldHasContent`). The cache is the exception: Studio reads it when it starts, so `settings set --cache`
returns `restartRequired: true` and `notes` (copy `studio/projects.txt` and `studio/bridge-token` from the old
cache, run `browser ensure` again for the Playwright prefix under the cache; browsers stay under
`PLAYWRIGHT_BROWSERS_PATH`).

## Scene templates

A scene template is a project's set saved for reuse: its props, primitives and groups (with their lock state,
visibility, transforms, colours and labels), the whole `environment` (sky, ground, display), the setting text and
the scene and prop reference images. It never holds cameras, characters, paths, clips, keyframes, the script, the
cut timeline, the aspect ratio or the timeline. A set node with keyframes keeps its base transform and adds the
warning `TEMPLATE_KEYFRAMES_DROPPED:<id>`; a group with nothing kept under it is dropped. A project with no prop,
primitive or group is refused with `TEMPLATE_EMPTY`.

Templates live in the templates folder (see [Settings](#settings); `TOPVIEW3D_TEMPLATES_DIR` or
`<home>/templates`); without one every `template` command fails with `TEMPLATES_FOLDER_UNSET`. A template name
follows the `project init` name rule (`TEMPLATE_NAME_INVALID` otherwise). One template is one folder:

```
<templates>/<name>/template.json          format "topview-scene-template", version 1
<templates>/<name>/assets/manifest.json   the project-imported models the set uses (+ props/, covers/)
<templates>/<name>/references/ref_<sha12>.<png|jpg|webp>
<templates>/<name>/thumb.<png|jpg|webp>   optional
```

`template.json` holds `name`, `createdAt`, `cliVersion`, `source` (`projectFolder`, the folder name only, and the
Studio `projectId`), `environment`, `setting` (or `null`), `references`, `nodes` (as stored, original ids),
`counts`, `thumb` and `warnings`. A template is self-contained: models imported into the project are copied with
their covers, built-in models are referenced by key, a remote (`http(s)`) model is kept with the warning
`TEMPLATE_REMOTE_ASSET:<id>`, and a prop whose model is in no manifest is refused with `ASSET_NOT_AVAILABLE`. A
bound reference whose file is gone is dropped with the warning `TEMPLATE_REFERENCE_DROPPED:<id>`. The template
still works after the source project is deleted.

Reading a template checks the format and version (a newer version is `TEMPLATE_INVALID`, "written by a newer
topview-3d-cli"), the node types, the asset manifest, and that every reference file is a bare `ref_<sha12>.<ext>`
name and `thumb` a bare `thumb.<ext>` name inside the template folder; anything else is `TEMPLATE_INVALID`, so a
hand-edited template cannot make the CLI read a file outside its folder.

`template save` builds the new template in `<templates>/.tmp-<id>/` and swaps it in. With `--overwrite` the old
folder first moves to `<templates>/.backup/<name>-<YYYYMMDD-HHMMSS>/` (`-2`, `-3` when two land in the same second)
and moves back if the swap fails. `template delete` moves the folder there too. Nothing in `.backup` is removed by
the CLI. The default thumbnail is a 384x216 headless render from the current camera (characters included); a
render that cannot run (no camera, no Chromium, a render error) is the warning `TEMPLATE_THUMB_SKIPPED:<code>` and
`thumb: null`, never an error. `--thumb FILE` copies a PNG/JPEG/WebP of at most 25 MB instead
(`DIRECTOR_REF_IMAGE_INVALID` otherwise); Studio passes its own capture this way.

Agents run `template list` or `template show` before using a template, and never run `template delete` or
`template save --overwrite` unless the user asks.

### Using a template

`template insert <dir> <name>` adds the set to an existing project as one new group named after the template
(`group.kind` `template`, identity transform, unlocked), so every object lands where it was saved, keeps its own
lock state and may overlap what is already there. It is one commit (one batch id): a Studio save that lands in
between fails with `ENTITY_VERSION_CONFLICT`, and `--expected-sequence N` fails with `SCENE_SEQUENCE_CONFLICT`
unless the project is at `N`; re-read and retry. Insert never changes the project's environment, setting text,
cameras, characters, paths, clips, cuts or script.

- **Ids:** a template id is kept when no node, clip or removed (tombstoned) entity of the project uses it, else it
  becomes `<id>_2`, `_3`, ...; `parentId` and `children` are rewritten with it. `idMap` lists every id.
- **Groups (D-11):** every template group ends directly under the new group. A group that was nested gets its
  composed transform (three.js `XYZ` Euler, degrees) and the lock and visibility of its former parent groups, so
  nothing moves and nothing becomes editable or visible that was not. Props and primitives stay in their own
  group. A non-uniform scale under a rotation cannot be stored exactly; it is approximated with the warning
  `TEMPLATE_GROUP_SCALE_APPROXIMATED:<id>`.
- **Assets:** a template model whose id is in the project manifest with the same SHA-256 is reused; the same id
  with other bytes, or its key used by another id, is imported as `<id>_2` (key `local/props/<id>_2<ext>`) and the
  inserted props point at it; anything else is imported with its id and key. `assetsCopied` lists the ids imported.
- **References:** the reference files are copied into `.topview-3d/references/` (content-addressed, so a file
  already there is reused) and the scene references are added to `content.director.references` once per id. A
  normal Topview project that receives references becomes a director project (Studio hides Film and the upstream
  Export menu); the insert still copies them and adds the warning `TEMPLATE_MAKES_DIRECTOR_PROJECT` (D-12).
- `--dry-run` copies and writes nothing and reports the same ids.

`project init <name|dir> --template <name>` checks the template first (a missing or broken template creates no
folder: `TEMPLATE_NOT_FOUND`, `TEMPLATE_INVALID`), runs the normal `project init`, then writes the template's set
with its original ids (no wrapper group), its environment, setting text and references, and its models. The result
adds `template` (`name`, `counts`) and `warnings`. If that second write fails, the folder the command created is
removed again and unregistered; a folder that existed before is never removed.

## Model library

The model library holds fitted prop models that every project can use. It lives in the library folder (see
[Settings](#settings); `TOPVIEW3D_LIBRARY_DIR` or `<home>/library`); without one every `library` command fails with
`LIBRARY_FOLDER_UNSET`, and a folder that is set but missing is created on first use.

```
<library>/manifest.json            format "scene3d-asset-manifest", version 1
<library>/props/lib_<slug>.<glb|gltf>
<library>/covers/lib_<slug>.<png|jpg|webp>
<library>/.backup/<id>-<YYYYMMDD-HHMMSS>/   deleted models (model, cover, entry.json)
<library>/.lock
```

- **Ids and keys:** `library import` names a model `lib_<slug>`: the name lower-cased, other characters than
  `a-z 0-9 _ -` replaced by `_`, runs collapsed, at most 60 characters (`Wooden Box` becomes `lib_wooden_box`). A
  name with no such characters (for example a Chinese name) gives `lib_<first 8 hex of the file's SHA-256>`. A
  taken id gets `_2`, `_3`, and so on. `--id X` sets the id (`lib_` is added if missing; a taken id is refused). The
  key is `library:<id>`: a project stores it in the prop node's `metadata.modelUrl` and never copies the file, so
  the id never changes.
- **Lookup order:** project assets, then the library, then the built-in assets for an id; keys never collide. Every
  CLI reader (render, inspect, lint, director export, `asset search`, `node batch` `add_library` with
  `kind: "props"` and `libraryId: "lib_..."`) resolves `library:<id>`. A missing, unset or broken library never
  breaks a project that does not use it; a project that uses a missing model gets `ASSET_NOT_AVAILABLE`.
- **Fit (one rule):** the model is scaled so its longest side is 1.0 m (or `--size M`, above 0 and at most 1000),
  with the bottom centre on the origin. The fit is baked into the stored copy as an appended root node named
  `topview_fit`; the binary data is not touched, and the placed node keeps scale 1, so it is resized in the scene as
  usual. `fit` reports `rule` (`longest`), `target`, `scale`, `sourceSize` and `size` in metres. The size is measured
  from each mesh's `POSITION` bounds through the node transforms. A skinned model is measured by the headless
  renderer (`model-probe`, the posed skeleton) and fitted the same way; when the renderer is unavailable it is stored
  unscaled with `fit: {"skipped": "SKINNED"}` and the warning `LIBRARY_FIT_SKIPPED:SKINNED`.
- **Refused files** (`ASSET_IMPORT_INVALID`, `details.reason`): `extension` (not `.glb`/`.gltf`), `not-gltf2`,
  `external-uri` (a `.gltf` or GLB that points at separate buffer or image files: save it as one GLB),
  `unsupported-extension` (a required extension other than Draco, mesh quantization, texture transform and
  `KHR_materials_*`, for example meshopt or basisu), `empty-bounds` (no measurable geometry).
- **Covers:** `--cover FILE` (PNG, JPEG or WebP, checked like a reference image: `DIRECTOR_REF_IMAGE_INVALID`) is
  stored as `covers/<id>.<ext>`. Without it the headless renderer draws one (a three-quarter view on grey, the same
  look as Studio covers). If that render fails the import still succeeds without a cover and the result warns
  `LIBRARY_COVER_SKIPPED:<code>` (for example `BROWSER_NOT_INSTALLED` or `RENDERER_FAILED`).
- **`--project DIR`:** the same fit and cover, into `<dir>/.topview-3d/assets/` with the id without `lib_` and the
  key `local/props/<id><ext>`; the library is not touched.
- Names and categories are free text, 1-100 characters without control characters (`LIBRARY_NAME_INVALID`).
  `import`, `update` and `delete` hold `<library>/.lock` (`PROJECT_LOCKED` after 30 s).
- **Update:** `library update` changes only `name` and `category`. A rename does not rename nodes already placed
  in scenes (each node keeps the name it got when it was placed).
- **In use:** `library show` and `library delete` scan the projects Studio lists: the registered projects
  (`<cache>/studio/projects.txt`), every project in the projects folder and `TOPVIEW3D_PROJECTS`. Each project's
  committed `.topview-3d/document.json` is read (no lock); a prop whose `metadata.modelUrl` is the model's key
  makes it a user (`projectId`, `root`, `name`, `nodes`). An unreadable document adds the warning
  `LIBRARY_SCAN_SKIPPED:<root> (<reason>)`. Drafts and templates are not scanned (templates hold their own copy).
- **Delete:** while any project uses the model, `library delete` is refused with `LIBRARY_MODEL_IN_USE`. Otherwise
  it copies `props/<id>.*` and `covers/<id>.*` into `<library>/.backup/<id>-<YYYYMMDD-HHMMSS>/` (`-2`, `-3` in the
  same second) with the removed manifest entry as `entry.json`, then rewrites the manifest without the entry, then
  removes the originals, so a crash never leaves an entry that points at a missing file. Nothing in `.backup` is
  removed by the CLI. Agents never run `library delete` unless the user asks.
- **Clay whitebox:** `director export <dir> --props clay` draws every prop and primitive, library models included, in
  flat `#cccccc` (see the `director export` row).

## Offline assets

Rendering never downloads assets by default. Two manifests (`manifest.json`, format
`scene3d-asset-manifest`, version 1) list what exists locally:

- the built-in root: `builtin-assets/` in a checkout, shipped inside the package otherwise (override
  with `TOPVIEW3D_BUILTIN_ASSETS`);
- the project root `<dir>/.topview-3d/assets/` (filled by `asset import --project`).

Each entry has `id`, `kind` (`character`, `prop`, `pose` or `primitive`) and `name`.
The repository ships the four built-in characters (Child, Youth, Female, Man), 121 poses with cover
images, and the five primitives. The characters, poses, and covers are Topview assets under CC-BY-4.0
(`builtin-assets/LICENSE`, attribution "© Topview, CC BY 4.0" in each entry's `attribution`); the code is
Apache-2.0. File-backed
entries also have `file` (relative to the manifest; `..` is rejected), `bytes` and `sha256`. Characters
and props need `key`, the value documents store in `metadata.modelUrl`. Primitives carry
`primitive.kind` and `primitive.parameters` and need no file. Optional fields: `category`, `tags`,
`rig`, `license`, `attribution`, `source`, `cover` (an image relative to the manifest).

Phase 1 ships no motion library. A motion clip whose asset is not local still renders (the character
keeps its base pose, pose controls and fcurves) and `render` reports `MOTION_NOT_AVAILABLE:<id>`.

`publicAssetBase` (render payload, or `TOPVIEW3D_DIRECTOR_PUBLIC_ASSET_BASE`) is empty by default. When set,
`3d-builder/public/...` keys missing locally are loaded from it, and its origin becomes the only external
origin Chromium may reach.

## Error codes

This table must match `agent/topview_3d_cli/local_errors.py`; `test_local_cli.py` enforces it.

| Code | Exit | Meaning |
| --- | --- | --- |
| `USAGE_INVALID` | 2 | Unknown command, missing argument or bad option. |
| `PROJECT_NOT_INITIALIZED` | 2 | The directory has no .topview-3d project; run `project init`. |
| `PROJECT_EXISTS` | 2 | `project init` target already contains a project; pass --force to replace it. |
| `PROJECT_ADOPT_INVALID` | 2 | `project adopt` body must be a JSON object with document and/or fcurves, plus an optional base {document, fcurves} with an integer baseSequence. |
| `OPERATIONS_NOT_FOUND` | 2 | The operations file does not exist. |
| `OPERATIONS_JSON_INVALID` | 2 | The operations file is not JSON or not an operation batch. |
| `RENDER_PAYLOAD_INVALID` | 2 | The render payload is not a JSON object of frames/width/height/cameraNodeId/publicAssetBase. |
| `ASSET_IMPORT_INVALID` | 2 | `asset import` got a bad kind, id, file type, cover or pose JSON. |
| `ASSET_NOT_FOUND` | 2 | No asset with that id and kind in the local manifests (in a batch, details.index). |
| `POSE_TARGET_INVALID` | 2 | `pose apply` / `pose batch` target is not a character. |
| `INPUT_NOT_FOUND` | 2 | A spec, plan, views or checkpoint file does not exist. |
| `NODE_BATCH_INVALID` | 2 | `node batch` spec is not JSON or fails the change schema. |
| `POSE_BATCH_INVALID` | 2 | `pose batch` spec fails its schema or repeats a character. |
| `BATCH_TOO_LARGE` | 2 | The edit compiles to more than 64 operations; split it. |
| `PLAN_INVALID` | 2 | `evaluate` plan is not JSON or not exactly one of changes/operations. |
| `VIEWS_INVALID` | 2 | `inspect views` spec fails its schema, or the primary camera is not among the views. |
| `CAMERA_REQUIRED` | 2 | A --camera / cameraNodeId is not a camera node, or the scene has no camera. |
| `CAMERA_NOT_FOUND` | 2 | A --camera / cameraNodeId names no node in the scene. |
| `DANGLING_REFERENCE` | 2 | The batch would leave a clip, fcurves or node reference pointing at a missing node. |
| `ENTITY_NOT_FOUND` | 2 | Delete targets an entity that never existed. |
| `DIRECTOR_NODE_NOT_FOUND` | 2 | A referenced node does not exist (the message names it; batches add details.index). |
| `DOCUMENT_ENTITY_NOT_FOUND` | 2 | `document get --entity` found no node, clip or fcurves shard with that id. |
| `RENDER_NOT_FOUND` | 2 | No such render run or frame image in .topview-3d/renders. |
| `GENERATION_INVALID` | 2 | `generation record` spec is not JSON or fails its schema (kind, provider, prompt, references, outputs). |
| `GENERATION_NOT_FOUND` | 2 | No such generation in .topview-3d/generations. |
| `BOM_CHECKPOINT_INVALID` | 2 | `bom checkpoint` patch fails its schema or repeats/conflicts ids. |
| `BOM_TOO_LARGE` | 2 | The merged BOM would exceed 64 KiB. |
| `HISTORY_NOT_FOUND` | 2 | `project restore` names no record in .topview-3d/history.json. |
| `DIRECTOR_EDIT_INVALID` | 2 | A director spec or flag value is invalid (time, enum, field or id); details.index names the edit. |
| `DIRECTOR_TARGET_NOT_FOUND` | 2 | A name or id names no node of the needed type (character, camera, target). |
| `DIRECTOR_TARGET_AMBIGUOUS` | 2 | A name matches more than one node; use the node id (details.candidates). |
| `DIRECTOR_STRUCTURE_INVALID` | 2 | The edit would add structural errors: cut gap/overlap, missing camera, out-of-range frame, lane overlap (details.issues). |
| `DIRECTOR_CUT_NOT_FOUND` | 2 | No cut with that id in the active cut sequence. |
| `DIRECTOR_LINE_NOT_FOUND` | 2 | No script segment with that id. |
| `DIRECTOR_PATH_NOT_FOUND` | 2 | The character has no waypoint path. |
| `DIRECTOR_NO_CUTS` | 2 | `director review` and `director export` need a scene with cuts in the active cut list. |
| `DIRECTOR_MOVE_SUBJECT_REQUIRED` | 2 | pan (without --aim), track (without --metres) and follow need a subject: --subject or a camera framed with `director frame`. |
| `DIRECTOR_FRAME_INVALID` | 2 | `director frame` request cannot be solved (subject equals --over, two subjects with --over, subjects at the same spot). |
| `EXPORT_CUT_TOO_LONG` | 2 | A cut is longer than the segment maximum; split it in the cut list (`director cut`) or raise `--max` up to the profile limit. Export never splits a cut. |
| `EXPORT_SCENE_TOO_LONG` | 2 | With `--group scene` the whole cut sequence must fit one segment; raise `--max` up to the profile limit or use `--group cuts`. |
| `EXPORT_PROFILE_INVALID` | 2 | Unknown renderer profile, `--max` outside the profile's range, or a bad `--short-side`, `--lang` or `--prompt-style`. |
| `EXPORT_FPS_UNSUPPORTED` | 2 | The scene fps differs from the renderer profile's fps (H3: 24). |
| `EXPORT_REFS_OVER_LIMIT` | 2 | A segment needs more reference images than the renderer profile allows (H3: 9). |
| `EXPORT_EXISTS` | 2 | An export with this `--name` already exists. |
| `EXPORT_ENCODER_UNAVAILABLE` | 1 | The browser cannot encode H.264 video, so no whitebox was written. |
| `DIRECTOR_REF_IMAGE_INVALID` | 2 | The reference image is missing, unreadable, not PNG/JPEG/WebP, or larger than 25 MB. |
| `DIRECTOR_REF_NOT_FOUND` | 2 | The node or scene has no such reference binding. |
| `SETTINGS_INVALID` | 2 | TOPVIEW3D_HOME/settings.json is not JSON, not an object, has no integer version 1, or a folder value is not a string. |
| `SETTINGS_HOME_UNSET` | 2 | `settings set` needs TOPVIEW3D_HOME (the folder that holds settings.json). |
| `SETTINGS_FOLDER_INVALID` | 2 | A `settings set` folder is empty, a network path, not on a local drive, inside <home>/app, the home itself, the same as another folder, or cannot be created or written (details.name, details.reason). |
| `PROJECT_NAME_INVALID` | 2 | `project init <name>`: the name is not a usable folder name (empty, over 100 characters, a reserved device name, starts with . or -, ends with . or a space, or has a character Windows refuses; details.name). |
| `TEMPLATES_FOLDER_UNSET` | 2 | No templates folder: neither TOPVIEW3D_HOME (settings.json) nor TOPVIEW3D_TEMPLATES_DIR is set. |
| `TEMPLATE_NAME_INVALID` | 2 | The template name is not a usable folder name (same rule as PROJECT_NAME_INVALID; details.name). |
| `TEMPLATE_NOT_FOUND` | 2 | No template with that name in the templates folder (details.name). |
| `TEMPLATE_EXISTS` | 1 | A template with that name exists; pass --overwrite (the old one goes to <templates>/.backup) (details.name, details.path). |
| `TEMPLATE_INVALID` | 1 | template.json or the template asset manifest is unreadable, has the wrong format or version, names a file outside the template, or a file is missing (details.name, details.reason). |
| `TEMPLATE_EMPTY` | 2 | The project has no props, primitives or groups to save as a template. |
| `LIBRARY_FOLDER_UNSET` | 2 | No library folder: neither TOPVIEW3D_HOME (settings.json) nor TOPVIEW3D_LIBRARY_DIR is set. |
| `LIBRARY_MODEL_NOT_FOUND` | 2 | No library model with that id (details.id). |
| `LIBRARY_MODEL_IN_USE` | 1 | `library delete` refused: projects still use the model (details.projects: projectId, root, name, nodes). |
| `LIBRARY_NAME_INVALID` | 2 | --name or --category is empty after trimming, over 100 characters or has control characters (details.field). |
| `INVALID_DIRECTOR_BATCH` | 2 | Batch must contain 1..64 operations. |
| `INVALID_DIRECTOR_OPERATION` | 2 | Operation is not an object or has a bad baseSequence/expectedEntityVersion. |
| `INVALID_OPERATION_ID` | 2 | operationId must match [A-Za-z0-9_-]{1,128}. |
| `UNSUPPORTED_DIRECTOR_KIND` | 2 | kind is not one of the seven director.* kinds. |
| `INVALID_DIRECTOR_PAYLOAD` | 2 | payload is not an object or has missing/extra fields. |
| `INVALID_ENTITY_ID` | 2 | entityId is missing, malformed, or not fcurves__<nodeId> for fcurves kinds. |
| `INVALID_DIRECTOR_SCENE` | 2 | scene.set payload is invalid (entityId, nodes/clips in content, type/version). |
| `INVALID_DIRECTOR_NODE` | 2 | Node fails normalization/schema or node.id != entityId. |
| `INVALID_DIRECTOR_TRANSFORM` | 2 | Node transform is not position/rotation/scale of finite x/y/z. |
| `INVALID_DIRECTOR_CLIP` | 2 | Clip kind, id, frame range or camera motion.curves is invalid. |
| `INVALID_DIRECTOR_FCURVES` | 2 | fcurves payload is not version 1 compact-v1 or fails its schema. |
| `INVALID_DIRECTOR_DOCUMENT` | 2 | The batch would produce a document that fails the director schema. |
| `ENTITY_VERSION_CONFLICT` | 1 | expectedEntityVersion does not match the entity's current version. |
| `ENTITY_DELETED` | 1 | Target entity was deleted (strict mode also forbids recreating it). |
| `ENTITY_TYPE_CONFLICT` | 1 | entityId already belongs to another entity type. |
| `SEQUENCE_GAP` | 1 | baseSequence is negative or ahead of the project's sceneSequence. |
| `OPERATION_KEY_REUSED` | 1 | operationId was already accepted with a different body. |
| `SCENE_SEQUENCE_CONFLICT` | 1 | expectedSceneSequence does not match the project; re-read and re-plan. |
| `DIRECTOR_NODE_LOCKED` | 1 | `node delete` target is locked. |
| `NODE_BATCH_REJECTED` | 1 | One `node batch` change cannot apply to the current scene (details: index, nodeId, reason). |
| `POSE_BATCH_REJECTED` | 1 | A pose target is locked or still has motion clips (details: index, nodeId, reason). |
| `BOM_REVISION_CONFLICT` | 1 | expectedBomRevision does not match the stored BOM. |
| `BOM_REVIEW_EVIDENCE_MISSING` | 1 | modelReview needs current `inspect views` evidence with matching image sha256. |
| `DIRECTOR_LAST_CAMERA_REQUIRED` | 1 | The last camera cannot be deleted. |
| `DIRECTOR_DELETE_CHILDREN_FIRST` | 1 | Delete the node's children first. |
| `DIRECTOR_DELETE_TOO_MANY_DEPENDENCIES` | 1 | Cascading delete inside `node batch` would exceed one 64-operation batch (`node delete` applies it in chunks). |
| `DIRECTOR_SCRIPT_CONFLICT` | 1 | A scene script would take over a path, line, cut or sequence it does not own. |
| `DIRECTOR_CAMERA_LOCKED` | 1 | The camera is locked in Studio; `director frame` and `director move` do not change locked cameras (unlock it in Studio or with `director lock --node <camera> --unlock`). |
| `PROJECT_JSON_INVALID` | 1 | A project state file is corrupt. |
| `PROJECT_FORMAT_UNSUPPORTED` | 1 | The project was written by a newer CLI (schemaVersion too high). |
| `PROJECT_LOCKED` | 1 | Another topview-3d-cli process held the project write lock for 30 s; retry. |
| `DOCUMENT_INVALID` | 1 | `document validate` found schema errors or references to missing nodes. |
| `BUILDER_PACKAGE_UNREADABLE` | 1 | editor/packages/builder/package.json is missing or has no version. |
| `ASSET_MANIFEST_INVALID` | 1 | An asset manifest is corrupt or lists a path outside its root. |
| `POSE_ASSET_INVALID` | 1 | A pose file is larger than 1 MiB or lacks hips and 1-256 bone quaternions. |
| `BOM_JSON_INVALID` | 1 | .topview-3d/bom.json is corrupt; fix or delete it. |
| `RENDER_IMAGE_INVALID` | 1 | A render image is not a PNG or no longer matches the sha256 in render.json. |
| `GENERATION_FILE_INVALID` | 1 | A recorded generation output is missing or no longer matches its sha256. |
| `ASSET_FILE_MISSING` | 1 | A manifest entry points to a file that does not exist. |
| `ASSET_NOT_AVAILABLE` | 1 | A character or prop model in the document has no local asset (see details). |
| `RUNTIME_MISSING` | 1 | The renderer runtime is missing (incomplete install, or an unbuilt checkout). |
| `NODE_UNAVAILABLE` | 1 | `node` is not on PATH. |
| `NODE_TOO_OLD` | 1 | No Node.js 20.6 or newer was found; the first `node` on PATH is older. |
| `NPM_UNAVAILABLE` | 1 | `browser ensure` needs `npm` (it ships with Node.js). |
| `PLAYWRIGHT_INSTALL_FAILED` | 1 | `browser ensure` could not install the pinned Playwright into the user cache. |
| `BROWSER_INSTALL_FAILED` | 1 | `browser ensure` could not install or launch Chromium. |
| `BROWSER_NOT_INSTALLED` | 1 | Playwright or Chromium is missing; run `topview-3d-cli browser ensure`. |
| `RENDER_FAILED` | 1 | The Node renderer exited with an error. |
| `RENDERER_FAILED` | 1 | A non-render Node renderer command (for example pose compilation) failed. |
| `RENDER_RESULT_MISSING` | 1 | The Node renderer printed no result. |
| `RENDER_RESULT_INVALID` | 1 | The Node renderer printed a non-JSON result. |
| `DOCTOR_FAILED` | 1 | Plain `doctor` found a missing or outdated dependency (`doctor --json` always exits 0). |
| `STUDIO_UNAVAILABLE` | 1 | Studio cannot start: the package has no Studio build or a checkout lacks Next.js. |
| `STUDIO_START_FAILED` | 1 | Node started Studio, but it did not list this project on port 3002. |
| `STUDIO_PROJECT_MISSING` | 1 | Studio is already running on port 3002 without this project; stop it and retry. |
| `INTERNAL_ERROR` | 1 | Unexpected failure; the message carries the exception. |
| `BRIDGE_UNAVAILABLE` | 1 | The WSL wrapper cannot reach the Studio bridge (Studio not running on Windows, or not bound to the WSL network yet). |
| `BRIDGE_UNAUTHORIZED` | 1 | The bridge rejected the request: missing or wrong token. |
| `BRIDGE_FORBIDDEN` | 1 | The bridge refused the caller: not loopback or the WSL network, or a foreign Host header. |
| `BRIDGE_REQUEST_INVALID` | 2 | The bridge request is not POST {args: string[], cwd?, stdin?, timeoutMs?} on /api/cli. |
| `BRIDGE_PATH_UNMAPPABLE` | 2 | A path argument or the working directory is outside /mnt/<drive> and cannot be mapped to Windows. |
| `BRIDGE_TIMEOUT` | 1 | The CLI run exceeded the bridge timeout and was killed. |
| `BRIDGE_OUTPUT_TOO_LARGE` | 1 | The CLI wrote more than 64 MiB to stdout or stderr; the run was killed. |
| `BRIDGE_SPAWN_FAILED` | 1 | The Studio server could not start the Windows CLI. |
