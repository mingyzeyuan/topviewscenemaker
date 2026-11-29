# Export a director scene

`topview-3d-cli director export` turns the active cut list into a neutral bundle: one whitebox video
of the cuts, a sheet per cut, grey environment images of the empty set, the reference images bound
to characters and the scene, the setting line, and a plain `scene.json` with the shots, their times,
cameras, who is visible where, and every action and dialogue line. Nothing in the default bundle is
written for one model. Generation (styling images, rendering video) happens outside the tool, with
any model the user picks; images made there come back as references (`topview-3d-cli director ref`),
and you export again. `--profile h3` is an optional adapter that adds MiniMax-H3 segments and
prompts on top of the same data. Read `director.md` first: export reads the paths, cuts, shot notes
and lines written there.

## When to use

- The user wants the staged scene as a plan for an image or video model.
- The scene has a cut list that covers the timeline (`topview-3d-cli director show <dir>`).
- Images were generated outside the tool and should be part of the scene (Generation happens outside
  the tool, below).

## The loop

1. Block out the set with `topview-3d-cli node batch` (Block out the set, below).
2. `topview-3d-cli director lint <dir>`: zero errors (export refuses a scene with errors).
3. Bind one reference image and description per character (References, below).
4. Write the setting line with `topview-3d-cli director setting` (Setting, below).
5. `topview-3d-cli director export <dir> --dry-run`: read the shots, references, environment images
   and warnings; fix what they point at.
6. `topview-3d-cli director export <dir>`: open the cut sheets, the environment images and
   `scene.json`; show them to the user.
7. Hand the bundle to the generation step the user picks, outside the tool.
8. Bring the images it made back with `topview-3d-cli director ref`, then export again.

Stop at each stage boundary as `SKILL.md` describes: after the export, ask whether to revise the
scene, hand the bundle on or bring images back; never start a generation because the export
succeeded.

## Block out the set

An empty whitebox lets a video model invent a different room in every shot. Build the room from
primitives with `topview-3d-cli node batch` (batch format in `add-prop.md`) before you export, so every
camera sees the same walls, door and furniture, and the environment images show the room.

- Floor: a thin box with its top at y 0.01 (height 0.1 at y -0.04). It is walked over, and it draws
  above the ground grid.
- Walls: thin boxes (0.2 m deep), never planes. A plane has no footprint, and `node batch` does not
  take one.
- Ceiling and beams when a wide shot sees above the walls. Keep them above every camera and above
  head height.
- The door a little proud of its wall (about 0.15 m in front of the wall face), so it reads in depth.
- Counter, shelves, tables and stools as boxes and cylinders; `repeat_primitive` for rows (beams,
  stools, barrels).
- Every camera inside the room. Leave the side behind the main wide camera open rather than walling
  it in; lint reports a camera inside a primitive as `CAMERA_INSIDE_OBSTACLE`.
- Keep the furniture off the paths. Then `topview-3d-cli director lint <dir>` (still zero errors) and
  `topview-3d-cli director review <dir>`: the sheets show the set behind the action.
- Primitives render in one grey. That is enough: the setting text names the materials.

The tavern around 铁头刘 and 掌柜 (door and counter already placed), part of one batch:

```json
{"changes": [
  {"action": "add_primitive", "nodeId": "floor", "name": "地板",
   "primitive": {"kind": "BoxGeometry", "parameters": {"width": 10.4, "height": 0.1, "depth": 10.6}},
   "position": {"x": 0, "y": -0.04, "z": 1.9}},
  {"action": "add_primitive", "nodeId": "wall_back", "name": "后墙",
   "primitive": {"kind": "BoxGeometry", "parameters": {"width": 10.4, "height": 3.2, "depth": 0.2}},
   "position": {"x": 0, "y": 1.6, "z": -3.2}},
  {"action": "add_primitive", "nodeId": "ceiling", "name": "天花板",
   "primitive": {"kind": "BoxGeometry", "parameters": {"width": 10.4, "height": 0.2, "depth": 10.6}},
   "position": {"x": 0, "y": 3.3, "z": 1.9}},
  {"action": "repeat_primitive", "nodeId": "beam", "name": "房梁", "count": 4, "step": {"x": 0, "y": 0, "z": 2.5},
   "primitive": {"kind": "BoxGeometry", "parameters": {"width": 10.2, "height": 0.25, "depth": 0.25}},
   "position": {"x": 0, "y": 3.075, "z": -2}},
  {"action": "repeat_primitive", "nodeId": "stool", "name": "凳子", "count": 2, "step": {"x": 1.8, "y": 0, "z": 0},
   "primitive": {"kind": "CylinderGeometry", "parameters": {"radiusTop": 0.18, "radiusBottom": 0.18, "height": 0.45, "radialSegments": 24}},
   "position": {"x": -3.5, "y": 0.225, "z": 2.2}}
]}
```

The door there is a 1 x 2 x 0.1 m box at z -3, so its front face stands 0.15 m in front of the back
wall's face (z -3.1). The side walls are 0.2 x 3.2 x 10.4 m boxes at x -5.1 and 5.1; the front,
behind the wide camera at z 6, stays open.

## Setting

```bash
topview-3d-cli director setting <dir> --text "a dim wooden village tavern at night, lit by oil lamps" --dry-run
topview-3d-cli director setting <dir> --text "a dim wooden village tavern at night, lit by oil lamps" --seed 7
topview-3d-cli director setting <dir> --clear
```

- One line, 1 to 300 characters: the place, the time of day, the light and the materials. No
  characters, no story. Write it in the language the generation step works in (Chinese for an
  `--profile h3` export with `--lang zh`).
- The export writes it as `setting` in `scene.json` and the manifest. With `--profile h3` every
  segment prompt also starts with it (`Setting: ...`).
- `--seed` is stored with the setting and listed by `topview-3d-cli director show`; it is not part of
  the bundle.
- An export keeps the setting it was made with: after a change, export again under a new `--name`.
- Without a setting, an export with environment images warns `PLATE_SETTING_EMPTY`.

## Figures

- Exports draw every character as a proxy by default: a body capsule in the character's colour, a
  head sphere and a dark nose marker that shows which way it faces. A detailed mannequin in a frozen
  pose distracts a video model; a proxy tells it only where each person is and which way they face.
  The manifest records `figures`.
- A proxy always stands. A seated, lying or action pose warns `PROXY_FIGURE_POSE` and is drawn
  standing; keep it, or use the mannequin for that export.
- `--figures mannequin` draws the posed mannequin. Use it only when the poses matter for the shot and
  the user wants them. Then pick poses whose body is not turned, because the pose's own turn adds to
  the walking direction: `a3d_pose_stand-arms-behind-back` or `a3d_pose_stand-look-fwd` for standing
  and walking characters, not `a3d_pose_stand-arms-down` (its body is turned about 60 degrees,
  although `pose.md` lists it for arms down).
- Review sheets (`director review`) always show the mannequin, so you can check poses there; the
  export sheets show what the video model sees.

```bash
topview-3d-cli director export <dir> --figures mannequin --name tavern-mannequin
```

## Before you export

- Lint is clean: `topview-3d-cli director lint <dir>` reports `errorCount: 0`. Warnings do not block
  export; decide on each as `director.md` says.
- The set is blocked out and the setting is written (both above).
- Every visible character has a reference (an image the user chose for this, see References).
  Without one, `scene.json` gives the character `reference: null` (the `--profile h3` export also warns
  `CHARACTER_REFERENCE_MISSING`).
- Write the free text (shot `intent`, action lines, `tone`, reference descriptions) in one language.
  `scene.json` keeps every text verbatim, in the language it was written in. Dialogue is never
  translated.
- For `--profile h3` the prompt is English by default (`--lang zh` for Chinese): text in the other
  language is kept verbatim and listed in `PROMPT_MIXED_LANGUAGE` (`fields`), so change "推门进店" to
  "pushes the door open and walks in" and "愤怒" to "angry" for an English prompt. The adapter
  replaces character names with `<Picture N>` and the description, and an unbound character with
  "a person"; write intents and actions as what happens ("the man at the counter answers").

## References

A reference is an image plus a one-line visual description, bound to a character, a prop or the
scene:

```bash
topview-3d-cli director ref <dir> --node 铁头刘 --image <file or inbox name> --description "a stocky bald man in a grey cotton robe" --dry-run
topview-3d-cli director ref <dir> --node 铁头刘 --image <file or inbox name> --description "a stocky bald man in a grey cotton robe"
topview-3d-cli director ref <dir> --node 掌柜 --image <file or inbox name> --description "a thin older shopkeeper in a dark apron"
topview-3d-cli director ref <dir> --scene --image <file or inbox name> --description "a dim wooden tavern interior with a long counter"
topview-3d-cli director ref-remove <dir> --node 掌柜
topview-3d-cli director ref-remove <dir> --scene --id ref_0123456789ab
```

- Use only images the user picked for this scene; ask which ones. PNG, JPEG or WebP, at most 25 MB.
  An image made by any model outside the tool is bound the same way.
- `--image` takes a file path, or the bare name of an image in the inbox folder (`photo.png`; see
  `topview-3d-cli settings show`). The inbox image is copied and stays in the inbox; the result's
  `reference.source` says `inbox` or `path`.
- The image is copied into `.topview-3d/references/` under a stable id, so moving or renaming the
  source later changes nothing. Running the same command again writes nothing.
- A character or prop keeps one binding (a new `ref` replaces it); the scene can hold several
  references, removed by `--id` (from `director show` `references.bindings`).
- The description is what the image shows, one line: clothing, build, hair, colours. Not a name,
  not a role ("the boss"), not the story.
- The bundle copies the bound images into `refs/`. With `--profile h3`, each segment numbers only the
  references it needs, `<Picture 1>` to `<Picture k>`: scene references first, then characters and
  props in the order they appear. H3 takes at most 9 per segment (`EXPORT_REFS_OVER_LIMIT`
  otherwise).

## Export

```bash
topview-3d-cli director export <dir> --dry-run
topview-3d-cli director export <dir>
topview-3d-cli director export <dir> --name tavern
topview-3d-cli director export <dir> --plates first --name tavern-first
topview-3d-cli director export <dir> --short-side 720 --name tavern-720
```

- `--dry-run` prints the plan (shots, references, environment images, the scene data, warnings, the
  effective profile) and writes nothing. Run it first, and again after each fix.
- The default profile is `generic`, the neutral bundle: every cut at its exact length, any fps, no
  model rule. `--short-side` is the short side in pixels (default 768: 1366x768 at 16:9).
- `--figures proxy|mannequin` (Figures, above) and `--plates auto|first|none|anchor` (Environment
  images, below) override the profile's figures and image rule.
- `--props clay` draws every prop and primitive in one light clay grey in the video and the
  environment images; characters keep their colours. The default `--props textured` keeps the
  textures. The manifest records `props`.
- `--name` sets the export id (default `e<sceneSequence>-<date>-<time>`); an existing name is
  refused with `EXPORT_EXISTS`.
- `--max`, `--group scene`, `--lang` and `--prompt-style` belong to `--profile h3`; on a neutral
  export they change nothing and warn `EXPORT_OPTIONS_IGNORED`.
- Nothing is written when export refuses, and every refusal happens before the browser starts.

### What the bundle holds

The export folder is the result's `exportDir`: by default `<exports>/<project folder>/<exportId>/`
in the exports folder (`topview-3d-cli settings show`), or the folder given with
`topview-3d-cli director export <dir> --out <folder>`. Without settings it is
`.topview-3d/exports/<exportId>/`, and bundles exported there before stay there. Always take the path
from `exportDir`:

```text
./manifest.json                  everything below, with sizes, frame counts and sha256
./whitebox.mp4                   every cut in order, exact lengths, scene fps, project aspect
./scene.json                     the plain scene data (fields below)
./sheets/cut-<cutId>.png         first / middle / last frame of each cut
./plates/<plateId>.png           environment image: the empty set from one cut camera at one frame
./refs/                          copies of the reference images the export uses
```

A neutral bundle has no prompt, no segment folders and no picture numbers. Read it before handing
it on:

- Open every `sheets/cut-<cutId>.png`: the camera, framing and move per cut match the shot notes,
  and each proxy faces where it walks.
- Open every `plates/<plateId>.png` (Environment images, below).
- Read `scene.json`: every shot, who is visible, every line with its speaker.
- In `manifest.json` read `shots`, `references`, `plates`, `setting`, `figures` and `warnings`.

Show the user the sheets, the environment images and the shot list, then ask whether to edit the
scene, edit the descriptions or hand the bundle on. Two exports of the same scene and options give a
byte-identical `scene.json`, so a re-export after a fix is easy to compare.

### `scene.json`

Only scene facts, nothing model-specific. Times are edit time (the cut list as one take from 0);
`start` / `end` are half-open (`end.frame` is the last frame + 1, seconds rounded to 0.001). File
paths are relative to the export folder.

- `version` 1, `kind` `director-scene`, `fps`, `frames`, `seconds` (the cut list), `sequence`
  (`id`, `name`).
- `setting`: the setting line, or null.
- `characters[]`: every character (`id`, `name`, `marker` with `color` `#RRGGBB` and `name` the
  palette id: the identity colour of its figure in the whitebox, `reference` with `id`, `file`,
  `description`, or null when unbound).
- `sceneReferences[]`: the scene references (`id`, `file`, `description`).
- `environmentImages[]`: the grey environment images (`id`, `cameraNodeId`, `cameraName`, `frame`,
  `file`, `cutIds`); empty with `--plates none`.
- `shots[]`, one per cut in cut order: `index`, `cutId`, `camera` (`id`, `name`), `start`, `end`,
  `source` (the cut's source frame range), `shot` (the shot note: `size`, `move`, `angle`,
  `intent`), `move` (the compiled camera move: `kind`, `subjectId`, `to`; null for a static cut),
  `visible[]` (characters in frame: `id`, `name`, `side` left / center / right, `share` of the cut's
  frames, `moving`, `position`), and `lines[]`.
- `lines[]`, the action and dialogue lines that start in the cut: `id`, `kind` (action or
  dialogue), `speaker` (`id`, `name`), `text` (verbatim), `tone`, `addressee` (`id`, `name`, or
  null), `voiceOver` (true for an offscreen line), `start`, `end`.

Bound props are not in `scene.json`; their images stay in `refs/` and the manifest `references`.

## Environment images

An environment image (a plate) is a grey picture of the empty set (characters hidden, no grid) from
one cut camera at one frame, at the clip size. `--plates auto` (default) gives one image for a still
cut and two or three for a camera that turns or travels sideways; `--plates first` one per cut;
`--plates none` none; images with the same camera pose are shared. The anchor plate
(`manifest.plates.anchor`) is the first frame of the widest still cut.

- Open every `plates/<plateId>.png`: an empty room with every wall and piece the cut shows, no
  figure. An image that is almost one flat wall (a close-up) gives an image model little to work
  with; tell the user.
- They are grey on purpose. Styling them into pictures of the setting is a generation step outside
  the tool; a styled image comes back as a scene reference (Generation happens outside the tool,
  below).
- `--plates anchor` keeps only the anchor plate (the wide master view) as the one environment image
  of the export.

## Generation happens outside the tool

The tool builds and exports the scene; it never styles an image, renders a video or talks to a
model. Hand the bundle to the generation step the user picks: any image model for environment images
or character looks, any video model for the shots. That step reads `scene.json` (and the whitebox,
the environment images and `refs/`) and writes its own prompt, or uses the `--profile h3` prompts
below.

- Ask the user before any generation. An outside service is reached only as Stage 11 of `SKILL.md`
  allows (`generate.md`, `video-prompt.md`), with `whitebox.mp4` as the reference video.
- Bring generated images back as references, then export again:

```bash
topview-3d-cli director ref <dir> --node 铁头刘 --image <file> --description "a stocky bald man in a grey cotton robe"
topview-3d-cli director ref <dir> --scene --image <file> --description "the tavern room in warm oil-lamp light, dark wood, a long counter"
topview-3d-cli director export <dir> --name tavern-styled
```

- A character look goes on its node (`--node`). An environment or style image, including a styled
  environment image, goes on the scene (`--scene`). The new export copies them into `refs/` and lists
  them in the manifest `references` and in `scene.json` (`characters[].reference`,
  `sceneReferences[]`).
- Videos made outside stay outside the project; show them to the user and report what drifted from
  the plan (blocking, framing, lines) rather than judging silently.

## The H3 adapter (`--profile h3`)

`--profile h3` formats the same scene for MiniMax-H3. Use it only when the user's generation step
takes H3 segments and prompts. It writes everything the neutral bundle has, plus:

```text
./prompt.md                      the <Picture N> table, then one time-coded prompt per cut
./segments/NN/whitebox.mp4       the segment clip (renderedFrames long)
./segments/NN/prompt.txt         the segment prompt: local times, <Picture 1..k>
./segments/NN/refs.json          which reference each picture number is
./segments/NN/sheet.png          the segment's frames at a glance
```

```bash
topview-3d-cli director export <dir> --profile h3 --dry-run
topview-3d-cli director export <dir> --profile h3 --name tavern-h3
topview-3d-cli director export <dir> --profile h3 --lang zh --name tavern-zh
topview-3d-cli director export <dir> --profile h3 --max 20 --name tavern-20s
topview-3d-cli director export <dir> --profile h3 --prompt-style h3-shots --name tavern-shots
topview-3d-cli director export <dir> --profile h3 --group scene --plates anchor --max 362f --name tavern-scene
```

- `--lang en|zh` is the prompt language (default English). `--prompt-style ranges` writes one line
  per cut, `[0:00-0:06] full follow shot, eye level. ...`; `--prompt-style h3-shots` writes H3's own
  shot grammar (`[Shot N] At 00:01.000`, speakers, dialogue tags) with an English body whatever
  `--lang` says. The manifest records it as `segments.profile.promptStyle`.
- Sizes: H3 test clips render small, short side 512, so a 16:9 export makes 896x512 segment clips
  and environment images. `--short-side 768` gives full size (1376x768); use it only when the user
  asks for full resolution.
- Each segment cites its cuts' environment images as pictures after the scene references and before
  the characters ("The background matches <Picture 1>."). With `--plates anchor` only the anchor
  plate is exported, as the one environment picture of every segment, numbered first, then one
  picture per character; the prompt calls it the setting (`Setting: <Picture 1>, a dim wooden village
  tavern at night.`).
- In `manifest.json` read `segments.items` (`cutIds`, `keptFrames`, `renderedFrames`, `pictures`).
  Read `exports/<exportId>/prompt.md` and each `segments/NN/prompt.txt`: every visible character
  appears as its `<Picture N>` with its description and action, dialogue is quoted with its tone,
  off-screen lines are marked as voice-over ("画外音" in Chinese), no character name is left.
- The prompts name each visible character's figure colour in `<Video 1>` (the whitebox clip the
  prompt goes with): `In <Video 1>, <Picture 2> is the blue figure.` after the setting line
  (h3-shots ends the subject line with `they are the blue figure`), then one line saying the colours
  only mark who is who and clothing comes from the pictures. Change a colour with
  `director character` before the export.

### Segments and cuts

- A segment starts and ends on cut boundaries and holds as few cuts as possible: one cut per segment
  by default (`--group cuts`).
- A cut shorter than about 2 s (48 frames) merges with a neighbouring cut, inside the maximum. A
  segment still that short warns `SEGMENT_SHORT`.
- Default maximum about 10 s (243 frames at 24 fps). `--max` (seconds `10`, `10s`, or frames `243f`)
  raises it per export up to 30 s (`--max 30` gives 719 frames). Longer segments use more GPU memory
  and time: use them only when the user asks.
- H3 renders 17n+5 frames. Each segment clip runs past its end, continuing the action with the camera
  held on the last framing, up to the next valid length (`renderedFrames`); the generation step keeps
  exactly the cut length (`keptFrames`). Cut times never move.
- A cut longer than the maximum is refused with `EXPORT_CUT_TOO_LONG` (`details.cutId`, `frames`,
  `maxFrames`). Export never splits a cut. Fix the cut list: split the cut with
  `topview-3d-cli director cut <dir> --camera cam_cu_zhang --start 7.6 --end 12 --id c2b` (or in the
  scene script), or raise `--max` within the 30 s limit if the user agrees to longer segments.
- H3 needs a 24 fps scene (`EXPORT_FPS_UNSUPPORTED` otherwise); the neutral export takes any fps.
- `--group scene` puts the whole cut list in one segment with all its hard cuts. H3 sees the cuts in
  the whitebox, and the prompt gives every cut its own time range inside the segment
  (`[0:00-0:06]`, `[0:06-0:11.5]`, ...) with its shot wording. The scene must fit the segment
  maximum, so raise `--max` up to the 30 s limit: a 15 s scene keeps 360 frames and renders 362, so
  use `--max 362f`. A longer scene is refused with `EXPORT_SCENE_TOO_LONG` (`details.frames`,
  `maxFrames`, `profileLimitFrames`); export never splits it. Raise `--max` within the limit, or use
  `--group cuts`.
- For a short scene (up to about 15 s) recommend `--group scene --plates anchor`: one generation keeps
  the cuts, the voices and the room together, with one environment picture plus one picture per
  character.

### Raising the limits with a profile

Model limits are a profile, not fixed numbers. Override the built-in H3 profile per project in
`.topview-3d/profiles.json`, or for one export with `--profile-file PATH` (applied over the project
file); both are JSON objects keyed by profile id:

```json
{"h3": {"defaultMaxFrames": 481}}
```

```bash
topview-3d-cli director export <dir> --profile h3 --profile-file <file> --dry-run
```

That makes 20 s (481 frames) the default maximum. Fields: `fps`, `frameRule`, `minFrames`,
`maxFrames`, `defaultMaxFrames`, `minCutFrames`, `sizeMultiple`, `maxRefs`, `promptStyle`,
`promptMaxWords`. Every field is validated (lengths must follow the frame rule); a bad file or field
is `EXPORT_PROFILE_INVALID` with `details.source` / `details.field`. The manifest records the
effective profile, the overridden fields and their sources. Change the profile only when the user
asks for it.

## From WSL

The CLI runs on Windows through the Studio bridge.

- Paths you pass (`--image`, `--profile-file`, the project) must be under `/mnt/<drive>/` (for example
  `/mnt/f/Topview/projects/...`) so Windows can read them (`BRIDGE_PATH_UNMAPPABLE` otherwise).
- Exports go through the bridge as usual. A long export may take minutes.

## Warnings

Export still succeeds with warnings. Fix the mistakes, explain the ones you keep.

| Code | What to do |
| --- | --- |
| `CHARACTER_REFERENCE_MISSING` | *h3* A visible character has no reference (`nodeId`, `cutId`); bind one with `director ref`, or accept it unbound |
| `LINE_CROSSES_CUT` | A line runs past the cut it starts in; it is listed in that cut. End it inside the cut, or move the cut |
| `SCRIPT_OUTSIDE_CUTS` | A line lies outside every cut and is dropped; move it into the cut range |
| `EXPORT_ASPECT_AUTO` | The project aspect is automatic, so export used the `aspectRatio` it names; set the project aspect if the user wants another |
| `EXPORT_CAMERA_ASPECT` | A camera has its own aspect; export uses the project aspect, so check that camera's sheets |
| `EXPORT_OPTIONS_IGNORED` | An `--profile h3` option on a neutral export (`options`); drop it, or export with `--profile h3` |
| `PROXY_FIGURE_POSE` | A seated, lying or action pose is drawn as a standing proxy (`nodeId`, `poseId`); keep it, or export with `--figures mannequin` |
| `PLATE_SETTING_EMPTY` | The export has environment images but the scene has no setting; run `director setting`, then export again |
| `RENDER_WARNING` | A browser message during export; read it, rerun if the media look wrong |
| `PROMPT_MIXED_LANGUAGE` | `--profile h3`: the listed `fields` are not in the prompt language; rewrite the intent, action, tone or description, or export with the other `--lang` |
| `PROMPT_TOO_LONG` | `--profile h3`: a prompt is over the profile's word limit (`words`, `limit`); shorten intents, actions and descriptions |
| `SEGMENT_SHORT` | `--profile h3`: a segment is under the merge length; lengthen the cut or merge it into a neighbour in the cut list |
| `SEGMENT_PAD_PAST_SCENE_END` | `--profile h3`: the last segment runs past the scene end (the camera holds still there); harmless, or lengthen the timeline |
| `LINE_CROSSES_SEGMENT` | `--profile h3`: a line crosses a segment boundary, so the next segment's prompt lacks it; end the line before the cut or move the cut |

## Errors

Nothing is written when export refuses.

| Code | Meaning and what to do |
| --- | --- |
| `DIRECTOR_NO_CUTS` | No cut list; write one (`director.md`) |
| `DIRECTOR_STRUCTURE_INVALID` | Lint errors; run `director lint`, fix every error |
| `EXPORT_EXISTS` | The `--name` is taken; pick another |
| `EXPORT_PROFILE_INVALID` | A bad `--max`, `--short-side`, profile file or field (`details`); fix it |
| `EXPORT_CUT_TOO_LONG` | `--profile h3`: a cut is over the segment maximum; split it in the cut list, or raise `--max` within the profile limit |
| `EXPORT_SCENE_TOO_LONG` | `--profile h3` with `--group scene`: the whole cut list is over the segment maximum; raise `--max` within the profile limit (`--max 362f` for 15 s), or use `--group cuts` |
| `EXPORT_FPS_UNSUPPORTED` | `--profile h3`: the scene is not 24 fps; ask the user, or use the neutral export |
| `EXPORT_REFS_OVER_LIMIT` | `--profile h3`: a segment needs more references than the profile allows (H3: 9); unbind props or scene references it does not need |
| `EXPORT_ENCODER_UNAVAILABLE`, `BROWSER_NOT_INSTALLED`, `RENDER_FAILED` | The browser could not render or encode the video; see `doctor-browser.md` |
| `DIRECTOR_REF_IMAGE_INVALID`, `DIRECTOR_REF_NOT_FOUND` | The image is missing, too large or not PNG/JPEG/WebP (`details.reason`), or there is no such binding |
| `USAGE_INVALID` | A flag value is out of range or two flags conflict; the message names them |
| `BRIDGE_PATH_UNMAPPABLE` | From WSL: a path outside `/mnt/<drive>/`; move the file there |
