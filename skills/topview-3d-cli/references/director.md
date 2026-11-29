# Direct: paths, cuts, action and dialogue

The `director` commands add timing on top of a scene built with `node batch`: where each character
walks (a waypoint path), which camera is live when (the cut list, with shot notes), how each camera
is framed and moves during its cuts, and what each character does and says (script lines). They
check the scene over time and render one review sheet per cut so you can see what each camera shows.

## When to use

- The user describes movement, blocking over time, a shot list or dialogue ("walks to the door",
  "cut to a close-up when he answers", "says ... angrily").
- Characters and props already exist. Create them first (`add-prop.md`, `add-character.md`); the
  `director` commands never create characters or props. Story cameras come from
  `topview-3d-cli director frame` (by intent, below) or from `node batch` (`camera.md`).

Paths move a character's root over the ground; the body keeps its static pose. There is still no
walk cycle: give a walking character a fitting stride pose (`pose.md`) and never promise body
animation.

## Time

- Seconds by default: `3.5`. Exact frames with an `f` suffix: `84f`.
- A seconds range ends exclusive: `--start 0 --end 5` at 24 fps is frames 0..119, shown in a prompt
  as `[0:00-0:05]`. A frame end is inclusive: `--start 0f --end 119f` is the same range.
- Seconds are rounded to the frame grid; the output says `rounded: true` when that happened.
- Every result shows times as `{seconds, frame}`. Copy them from the output instead of recomputing.

## Read the scene

```bash
topview-3d-cli director show <dir>
```

It returns the timeline, characters, cameras, props, every path (waypoints and legs with
`metresPerSecond`), the active cut list with shot notes, script lines and which scene script owns
what, all in seconds and frames, plus `sceneSequence`. Run it at the start of directing, after the
user edits in Studio, and after any conflict. Characters, cameras and targets are named by node name
or id. A name that matches several nodes is refused with `DIRECTOR_TARGET_AMBIGUOUS`
(`details.candidates`); use `{"node": "<id>"}` instead of guessing.

Characters list their identity `color` (`{hex, name, source}`, see Identity colours). `deleted`
lists the ids of deleted nodes and clips with who deleted them (`by`: `studio` or `cli`).

Cameras list `framing` (the `director frame` request and its result, or null), `locked`, `fov`,
`focalLength`, `owner` and `edited` (true: a scene-script camera was changed outside the script, so
the next apply skips it unless `--force`). Each cut lists its `move`: kind, parameters, `clipId`,
the start / middle / end pose and a `status`:

| `status` | Meaning and what to do |
| --- | --- |
| `compiled` | The move clip matches the cut |
| `edited` | The user trimmed or dragged the clip in Studio; the sync keeps it. `topview-3d-cli director move-sync <dir> --force` regenerates it |
| `out-of-sync` | The cut or the subject changed since the clip was baked: `topview-3d-cli director move-sync <dir>` |
| `missing` | No clip yet: `move-sync`; with `subject: null`, give the move a subject with `director move` |
| `deleted-in-studio` | The user deleted the clip; it stays deleted until `move-sync --force` or `director move --cut ID` |
| `none` | A static cut |

`show` recompiles every moving cut to report this, so it takes longer on scenes with long follows.

## Expected sequence

Pass the `sceneSequence` you last read so a write never lands on a scene that changed under you
(the user saved in Studio, another write ran):

- The single-item writes `timeline`, `path-clear`, `line`, `line-remove`, `cut`, `cut-remove`,
  `frame`, `move`, `ref`, `ref-remove`, `setting`, `character` and `lock` take
  `--expected-sequence <n>`, for example
  `topview-3d-cli director cut <dir> --id c2 --size close --expected-sequence 42`.
- `topview-3d-cli director apply` and `topview-3d-cli director path` have no such flag: put
  `expectedSceneSequence` inside the JSON spec instead. `director cuts`, `move-sync`, `show`, `lint`,
  `review` and `export` take neither.
- A mismatch fails with `SCENE_SEQUENCE_CONFLICT` and writes nothing: re-read with
  `topview-3d-cli director show <dir>`, re-plan, and retry with the new number.

## Scene length

```bash
topview-3d-cli director timeline <dir> --duration 10
```

`10` = frames 0..239 at 24 fps. Shrinking it below a stored path, line or cut is refused. Set the
length before paths and cuts that need it.

## Cameras with names

Cuts name cameras, so give each story camera a readable `name` when you add it with
`topview-3d-cli node batch` (change shape in `edit.md` and `camera.md`):

```json
{"changes": [
  {"action": "add_camera", "nodeId": "cam_master", "name": "大堂全景", "presetId": "front-wide"},
  {"action": "add_camera", "nodeId": "cam_cu_zhang", "name": "掌柜特写", "presetId": "front-close",
   "subjectNodeId": "zhang"}
]}
```

Take `presetId` values from `topview-3d-cli camera presets`; do not copy the ones above blindly.
Keep the bird's-eye camera from `camera.md`; it is layout evidence, not a cut camera.

## Cameras by intent

Place a story camera from who it shows and how, instead of coordinates. The same command creates a
camera (an unused id) or reframes an existing one (name or id):

"cam_cu_zhang: close-up of 掌柜, eye level, from his left":

```bash
topview-3d-cli director frame <dir> --camera cam_cu_zhang --name 掌柜特写 --subject 掌柜 --size close --angle eye-level --side front-left
```

"cam_ots: over 铁头刘's right shoulder onto 掌柜, medium":

```bash
topview-3d-cli director frame <dir> --camera cam_ots --subject 掌柜 --over 铁头刘 --shoulder right --size medium
```

- `--size` is how much of the subject's body is in frame: `wide` (the space, subject about a third
  of the frame height), `full` (head to toe), `medium` (waist up), `close` (head and shoulders),
  `extreme-close` (face).
- `--angle` high, eye-level (default), low: high and low tilt about 15 to 30 degrees down or up.
- `--side` is seen from the subject's facing: front (default), front-left, left, behind-left,
  behind, behind-right, right, front-right. Left is the subject's own left, so "from his left" is
  `front-left`.
- Two `--subject` values frame a two-shot. `--over` names the near character of an
  over-the-shoulder shot and `--shoulder` (left, right; default right) which shoulder stays in frame.
- `--at` is the time the subjects are framed at. Without it the camera is solved at its first cut in
  the active cut list, or at the scene start when it has no cut yet. So frame after cutting, or pass
  `--at`; otherwise a later reframe of a camera on a walking subject lands somewhere else.
- `--lens` (mm), `--distance` (metres) and `--tilt` (degrees) override the solved values. `--name`
  names or renames the camera.
- Builtin characters have known heights. An imported character counts as 1.6 m
  (`heightSource: "default"`); `--measure` measures it in the browser first (`"bounds"`).
- The result's `resolved` camera item has `position`, `lookAt`, `rotation`, `fov`, `focalLength`,
  `distance`, `at`, `subjects` (with `height` and `heightSource`) and `created`. The same inputs
  always give the same pose, so running the command again writes nothing.
- Framing removes the camera's follow or look-at binding; the camera holds its placed pose.
- A camera inside a prop or wall, or whose subject a prop blocks, is still written. The result's
  `warnings` then has `CAMERA_INSIDE_OBSTACLE` or `CAMERA_SUBJECT_BLOCKED`: reframe from another
  `--side`, `--distance` or `--lens`, or move the prop.
- A camera locked in Studio is refused with `DIRECTOR_CAMERA_LOCKED`; ask the user to unlock it.

## Paths

One path per character; writing a new one replaces the old one.

```bash
topview-3d-cli director path <dir> path.json --dry-run
topview-3d-cli director path <dir> path.json
```

Absolute waypoints (ground `x`, `z` in metres):

```json
{"character": "铁头刘", "id": "liu_walk", "start": 0.5,
 "waypoints": [
   {"id": "w1", "x": 2, "z": 0},
   {"id": "w2", "x": 2, "z": 3, "at": 6, "facing": {"yaw": 90}}
 ]}
```

Relative waypoints: "walk to 门, wait 2 s, then stop 1 m in front of 掌柜 facing him":

```json
{"character": "铁头刘", "id": "liu_walk",
 "waypoints": [
   {"id": "door", "to": "门", "wait": 2},
   {"id": "counter", "target": {"relation": "front", "of": "掌柜", "distance": 1},
    "facing": "掌柜", "at": 7}
 ]}
```

- Waypoint fields: `id`, `x` + `z` or `to` or `target`, `at` (arrival time), `wait` (seconds held
  there), `facing`. Path fields: `character`, `id`, `start` (departure time), `speed`,
  `startFacing`, `waypoints`.
- `at` is optional. A waypoint without it is timed at `speed`, default 1.4 m/s
  (`timed: "walking-speed"` in the output). Give times only where they matter (a line, a cut).
- `to` walks up to the node and stops short of it, approaching from where the character was:
  1 m centre to centre for a character, 0.5 m from the footprint edge of a prop.
- `target` = `{relation, of, distance?, toward?, frontAxis?}` with `relation` one of `at`, `to`,
  `front`, `behind`, `left`, `right`, `side-facing`. `distance` is metres, default 1.
  - A character's front is the way it faces at that time; distances are centre to centre.
  - A prop's front is its local +Z axis unless `frontAxis` (`+x`, `-x`, `+z`, `-z`) says otherwise;
    distances are from the edge of its footprint. Imported models without a measured footprint are
    measured from their origin. A prop's front is often not what the user means, so prefer
    `side-facing` with `toward` ("the side of the table facing 掌柜") and say which basis you used
    (the output's `frontBasis`).
- `facing` at a stop: a node name or id (the character keeps turning to track it every frame),
  `{"yaw": 90}` (degrees) or a point `{"x": 1, "z": 2}`.
- Relative targets resolve to ground positions at write time and are stored as absolute
  waypoints. Check `resolved` in the output: positions, distances, `distanceFrom` and each leg's
  `metresPerSecond`.
- Speed above 2.5 m/s warns as a run (`PATH_LEG_SPEED_FAST`), above 6 m/s as almost certainly a
  mistake (`PATH_LEG_SPEED_IMPLAUSIBLE`). The write still succeeds; fix the timing.

Remove a path:

```bash
topview-3d-cli director path-clear <dir> 铁头刘
```

## Script lines

Action and dialogue lines per character:

```bash
topview-3d-cli director line <dir> --character 铁头刘 --kind action --text "推门进店" --start 0.5 --end 2.5 --id liu_enter
topview-3d-cli director line <dir> --character 铁头刘 --kind dialogue --text "掌柜的，酒呢？" --start 7 --end 7.5 --tone 愤怒 --to 掌柜 --id liu_ask
topview-3d-cli director line <dir> --character 掌柜 --kind dialogue --text "来了来了！" --start 0.5 --end 1.5 --offscreen --id zhang_off
```

- Lanes: one character's action lines must not overlap each other, nor its dialogue lines; an
  action and a dialogue line of the same character may overlap.
- `--to` (who is addressed) and `--offscreen` are for dialogue only. `--offscreen` marks a
  voice-over: lint does not ask for the speaker to be visible.
- `--tone` is free text in the user's language.
- `--id` replaces the line with that id; without it a new line gets `line_<n>`. Give ids so you can
  change a line later.
- `topview-3d-cli director line-remove <dir> liu_ask` removes one line.

## Cuts and shot notes

Set the whole cut list at once:

```bash
topview-3d-cli director cuts <dir> cuts.json
```

```json
{"cuts": [
  {"id": "c1", "camera": "cam_master", "start": 0,
   "shot": {"size": "wide", "move": "static", "angle": "eye-level", "intent": "铁头刘 enters"}},
  {"id": "c2", "camera": "cam_cu_zhang", "start": 7.6,
   "shot": {"size": "close", "angle": "eye-level", "intent": "掌柜 answers"}}
]}
```

An omitted `end` runs to the next cut's start (the last cut runs to the timeline end). The cut list
must cover the timeline without gaps or overlaps.

Change one cut:

```bash
topview-3d-cli director cut <dir> --camera cam_cu_zhang --start 7.6 --end 10 --id c2 --size close
topview-3d-cli director cut <dir> --id c1 --intent "establish the room" --angle high
topview-3d-cli director cut-remove <dir> c2
```

- With a range, `cut` puts one camera over it and trims or splits the cuts it covers.
- With `--id` only, it changes that cut's camera or shot note; the fields given are merged.
- `cut-remove` lets the previous cut extend over the removed range (the next one when it was
  first).
- Shot notes: `size` wide, full, medium, close, extreme-close; `move` static, push-in, pull-out,
  pan, track, follow; `angle` high, eye-level, low; `intent` free text.
- `move` (in `shot`, or `--move` on `director cut`) moves the camera: it is compiled with default
  parameters into a camera motion clip for that cut (see Camera moves). A cuts entry can add
  `"move": {...}` with the parameters of `topview-3d-cli director move` (`subject`, `to`, `metres`,
  `zoom`, `lens`, `aim`, `side`, `distance`, `direction`, `lag`).
- Re-running `director cuts`, or `director cut --move` on a cut, regenerates the move clips of
  those cuts even if the user edited or deleted them in Studio. Tell the user before you do that.

## Camera moves

Set one cut's move with its parameters; the clip is compiled at once:

```bash
topview-3d-cli director move <dir> --cut c_zhang --move push-in --to extreme-close
topview-3d-cli director move <dir> --cut c_walk --move follow --subject 铁头刘 --side behind --distance 2
topview-3d-cli director move <dir> --cut c_room --move pan --aim 门
topview-3d-cli director move <dir> --cut c_zhang --move static
```

The first is "push in to extreme close over the cut", the second "follow 铁头刘 from behind at 2 m
while he walks to the door".

- `static`: no motion. Setting a cut static removes its move clip.
- `push-in` / `pull-out`: a dolly toward or away from the subject, by default one shot size tighter
  or looser over the cut (wide to full, medium to close). `--to` gives the target size, `--metres`
  a distance. `--zoom` keeps the camera in place and changes only the lens (`--lens` sets the end
  focal length).
- `pan`: the camera stays in place and only rotates. Without `--aim` it keeps the subject framed;
  with `--aim` (a node name or id, or a point `x,y,z`) it sweeps there. Write a point that starts
  with a minus sign as `--aim=-2,1.5,3`.
- `track`: the camera slides sideways along the subject's travel at a constant offset. On a subject
  that stands still give `--metres` and `--direction` (left, right).
- `follow`: the camera stays behind or beside the subject (`--side` behind, left, right) at
  `--distance` metres (default 2 behind, 1.8 beside).
- `--subject` defaults to the camera's `director frame` subject. Pan without `--aim`, track without
  `--metres` and follow need one, else `DIRECTOR_MOVE_SUBJECT_REQUIRED`.
- Moves ease in and out across the cut. Pans, tracks and follows trail a moving subject by `--lag`
  seconds (default 0.25; 0 locks on).
- A move plays inside its cut's range. After it the camera holds the move's end pose until the
  frame before its next move, or to the timeline end, so a later static cut on that camera shows the
  held pose (no jump back). The hold is a derived clip, the cut id plus `__hold`, rewritten by every
  move sync; do not edit it. It is reported in `holds`, never in `written`.
- Each move becomes one camera motion clip, the cut id plus `__move` (`c_walk__move`), for the
  active cut sequence only. A scene
  script that activates its own sequence regenerates the moves for that sequence, and the unedited
  move clips of the previously active sequence are removed.
- Every director write re-syncs the moves and reports them in `moves` (`status` written, unchanged,
  skipped, removed). A clip the user trimmed, dragged or deleted in Studio is kept and listed in
  `skipped` (`edited-outside-script`, `deleted-in-studio`); a locked camera's clip is listed with
  `camera-locked`.

```bash
topview-3d-cli director move-sync <dir>
topview-3d-cli director move-sync <dir> --force
```

`move-sync` recompiles every move after the user changed the scene in Studio. `--force` also
regenerates the clips the user edited or deleted; use it only when the user wants the compiled
move back.

In Studio, keep the chain camera motion option off for director cameras, and do not keyframe them:
camera motion suspends a camera's keyframes (`CAMERA_KEYFRAMES_SUSPENDED`).

## Identity colours

Every character has one identity colour. It marks the character's path line and lanes in Studio
and its figure in the export, so look-alike characters stay apart in the whitebox video.

```bash
topview-3d-cli director character <dir> --node 铁头刘 --color blue
topview-3d-cli director character <dir> --node 掌柜 --color "#0E8C7F"
topview-3d-cli director character <dir> --node 掌柜 --clear-color
```

- `--color` takes a palette id: `blue`, `red`, `green`, `yellow`, `pink`, `cyan`, `purple`,
  `lime`, `navy`, `teal`, or a `#RRGGBB` hex, which is named after the nearest palette colour. The
  palette has no skin-like tones; do not pick orange, brown or beige hexes either.
- A character without a set colour gets a default: each one, in cast order, takes the first palette
  colour no set colour uses. Removing or reordering a character can shift later defaults; setting a
  colour pins it. `--clear-color` goes back to the default.
- Set colours before exporting. Give characters that look alike (same model, similar clothes) clearly
  different colours, and follow the user's wish when they name one ("Mira in red").
- `director lint` warns `CHARACTER_COLORS_CLOSE` when two colours are hard to tell apart; set one of
  them to another palette colour.
- The result adds `character` (`{id, name, color}`); `source` is `set` or `default`. An unknown
  colour is `DIRECTOR_EDIT_INVALID`, a camera or prop is `DIRECTOR_TARGET_NOT_FOUND`.

## Lock the set

Lock the set once it is built, before handing the scene over to Studio. In Studio's Scene and
Director views a click or box selection passes through locked nodes (and nodes under a locked group)
to what is behind them, so the user's clicks land on cameras and characters. The Object panel still
selects, edits and unlocks them. Nothing is locked by default.

```bash
topview-3d-cli director lock <dir> --all-props
topview-3d-cli director lock <dir> --node 吧台
topview-3d-cli director lock <dir> --all --unlock
```

- `--all-props` locks every prop and primitive (Studio's Lock all props). `--node` takes any node
  name or id, a group too; repeat it for more. `--all` covers every node; `--unlock` unlocks.
- Do not lock cameras or characters unless the user asks. A locked camera refuses `director frame`
  and `director move` (`DIRECTOR_CAMERA_LOCKED`), and the move sync leaves its clips alone.
- A locked node refuses `node batch` changes and poses (`details.reason` `NODE_LOCKED`) and
  `node delete` (`DIRECTOR_NODE_LOCKED`). Unlock it first, make the change, then lock it again:
  `topview-3d-cli director lock <dir> --node 吧台 --unlock`.
- Repeating a lock writes nothing (`operationCount: 0`). The result adds `lock` (`locked` and the
  `nodes` that changed). `director show` lists `locked` on every character, camera and prop.
- A scene script can lock the set too (`lock`, see Scene script).

## Scene templates

A scene template is a saved set that can start a new project or be added to an open one. It holds
the props, primitives and groups, the environment (sky, ground, lighting, fog), the setting text,
the scene and prop reference images, project-imported models and the lock state. It never holds
characters, cameras, paths, cuts or the script. Templates live in the templates folder from
settings (`TEMPLATES_FOLDER_UNSET` when there is none).

Look before you use one:

```bash
topview-3d-cli template list
topview-3d-cli template show 酒馆
```

- `template list` gives each template's name, date and counts (an unreadable one carries
  `invalid` with the reason). `template show` prints its `template.json` and files.
- Save the current set: `topview-3d-cli template save <dir> 酒馆`. Add `--dry-run` to check and
  count first. `--thumb` takes a PNG, JPEG or WebP; without it the CLI renders one, and
  `--no-thumb` skips it. A name in use fails with `TEMPLATE_EXISTS`; ask the user before
  passing `--overwrite` (the old one goes to the templates folder's `.backup`).
- Add a template to a project: `topview-3d-cli template insert <dir> 酒馆 --expected-sequence 42`.
  The set lands as one group named after the template, at the positions it was saved with, with ids
  remapped so nothing clashes. The project keeps its own environment and setting text. A template
  with reference images turns a normal project into a director project (warning
  `TEMPLATE_MAKES_DIRECTOR_PROJECT`). The result names the new `groupId`; `--dry-run` reports
  without writing.
- Start a project from a template: `topview-3d-cli project init 新场景 --template 酒馆`. This one
  takes the template's environment and setting text too.
- Never run `template delete`, `template rename` or `template save --overwrite` unless the user
  asks. Delete moves the template to `.backup`; it is not erased.

## Model library

Prop models shared by every project (import, fit rule, placing, rename, guarded delete, clay
whitebox) are in `library.md`. List the library before importing a model.

## Scene script

A scene script writes a whole scene's paths, cuts and lines in one step. Prefer it for anything
beyond a single change: the script is the plan you revise and re-apply.

```bash
topview-3d-cli director apply <dir> scene.json --dry-run
topview-3d-cli director apply <dir> scene.json
```

"铁头刘 walks to the door, waits 2 s, then stops 1 m in front of 掌柜 facing him and says '掌柜的，
酒呢？' angrily; cut from a wide on cam_master to a close-up on cam_cu_zhang when 掌柜 answers":

```json
{
  "scriptId": "tavern",
  "title": "铁头刘讨酒",
  "duration": 10,
  "paths": [
    {"id": "liu_walk", "character": "铁头刘", "start": 0.5,
     "waypoints": [
       {"id": "door", "to": "门", "wait": 2},
       {"id": "counter", "target": {"relation": "front", "of": "掌柜", "distance": 1},
        "facing": "掌柜", "at": 7}
     ]}
  ],
  "cuts": [
    {"id": "wide", "camera": "cam_master", "start": 0,
     "shot": {"size": "wide", "move": "static", "angle": "eye-level", "intent": "铁头刘 crosses the room"}},
    {"id": "zhang_cu", "camera": "cam_cu_zhang", "start": 7.6,
     "shot": {"size": "close", "move": "static", "angle": "eye-level", "intent": "掌柜 answers"}}
  ],
  "script": [
    {"id": "enter", "character": "铁头刘", "kind": "action", "text": "推门进店", "start": 0.5, "end": 2.5},
    {"id": "ask", "character": "铁头刘", "kind": "dialogue", "text": "掌柜的，酒呢？",
     "start": 7, "end": 7.5, "tone": "愤怒", "to": "掌柜"},
    {"id": "answer", "character": "掌柜", "kind": "dialogue", "text": "客官稍等，这就来。",
     "start": 7.6, "end": 9.5, "tone": "平静", "to": "铁头刘"}
  ]
}
```

- Fields: `scriptId` (letters, digits, `_`, `-`), `title`, `duration`, `activate`, `cameras` (see
  below), `paths` (path specs as above), `cuts` (cut entries as above, with `move`), `script` (lines with `id`, `character`,
  `kind`, `text`, `start`, `end`, `tone`, `to`, `offscreen`), `cast` (identity colours, below),
  `lock` (below) and optionally `expectedSceneSequence`.
- **Give every path, cut and line an explicit, stable `id`.** Without one the id is its position,
  and positions shift when you insert an item; the CLI warns `SCRIPT_ITEM_ID_MISSING`.
- What the script writes is owned by it. Stored ids are the `scriptId`, then `__p_`, `__l_` or
  `__c_` (path, line, cut), then the item id: `tavern__p_liu_walk`, `tavern__l_ask`,
  `tavern__c_wide`. Its cuts go to a cut sequence named after the `scriptId`, made active unless
  `"activate": false`.
- Relative targets stay relative in the script and are resolved again on every apply.
- Re-applying the same script writes nothing (`operationCount: 0`). A changed script rewrites or
  removes only its own items; everything it does not own is left alone. The result lists
  `written`, `removed`, `recreated` and `owned`.
- Change owned items by editing the script and re-applying, not with the single-item commands.
- An owned item the user changed in Studio is kept and listed in `skipped` as
  `{kind, id, reason: "edited-outside-script"}`; one the user deleted in Studio is listed with
  `reason: "deleted-in-studio"` and stays deleted. Tell the user what was skipped. Only
  `--force` overwrites or brings them back, and only when the user wants the script's version.
- `"cast": [{"character": "铁头刘", "color": "blue"}, {"character": "掌柜", "color": "teal"}]` sets
  identity colours (each character once; colours as for `director character`). The script owns the
  colours it writes: a colour changed with `director character` or in Studio is kept and listed in
  `skipped` with kind `cast` unless `--force`. A script without `cast` leaves colours alone; a
  character dropped from `cast` loses the colour the script gave it. The result's `owned` adds
  `cast` (character ids).
- `"lock": {"allProps": true, "nodes": ["吧台"]}` locks set nodes on apply, as `director lock` does
  (give `allProps`, `nodes` or both). It only locks and is not owned: re-applying writes nothing,
  and removing it unlocks nothing (unlock with `director lock` and `--unlock`). Do not list the
  script's own cameras in it; that is refused.
- A path for a character that already has a path the script does not own, or an owned id taken by
  something else, fails with `DIRECTOR_SCRIPT_CONFLICT` (exit 1). Remove or rename the other item,
  or leave that character out of the script.

Cameras and moves in a script: a `cameras` list places story cameras by intent, and a cut can carry
a `move`:

```json
{
  "scriptId": "tavern",
  "cameras": [
    {"id": "cam_cu_zhang", "name": "掌柜特写", "subject": "掌柜", "size": "close", "side": "front-left"},
    {"id": "cam_follow", "name": "跟拍", "subject": "铁头刘", "size": "full", "side": "behind"},
    {"id": "cam_ots", "subject": "掌柜", "over": "铁头刘", "shoulder": "right", "size": "medium"}
  ],
  "cuts": [
    {"id": "walk", "camera": "cam_follow", "start": 0, "shot": {"size": "full", "move": "follow"},
     "move": {"subject": "铁头刘", "side": "behind", "distance": 2}},
    {"id": "ask", "camera": "cam_ots", "start": 7, "shot": {"size": "medium", "move": "static"}},
    {"id": "zhang_cu", "camera": "cam_cu_zhang", "start": 7.6,
     "shot": {"size": "close", "move": "push-in"}, "move": {"to": "extreme-close"}}
  ]
}
```

- Camera fields are the `director frame` flags: `id`, `name`, `subject` or `subjects`, `size`,
  `angle`, `side`, `over`, `shoulder`, `at`, `lens`, `distance`, `tilt`. Camera ids are stored as
  given (no prefix); the cameras are owned by the script like its paths and cuts.
- One apply creates the cameras, writes the paths and cuts, then frames every script camera (by
  default at its first cut, after the paths have moved the characters) and compiles the moves.
  Cuts can name script cameras in the same script.
- A cut's move clip is its stored cut id plus `__move`: `tavern__c_walk__move`.
- A script camera or move clip the user changed or deleted in Studio is kept and listed in
  `skipped` (kind `camera` or `move`); a locked camera is listed with `camera-locked` or refused
  with `DIRECTOR_CAMERA_LOCKED`. A camera id that a camera the script does not own already uses
  fails with `DIRECTOR_SCRIPT_CONFLICT`. A camera removed from the script stays in the scene
  (`SCRIPT_CAMERA_DROPPED` warning).
- Script cameras framing imported characters use the 1.6 m default height (`director apply` does
  not measure). Do not reframe a script camera with `director frame`: that counts as an edit outside
  the script, and the next apply skips the camera.

## Check

```bash
topview-3d-cli director lint <dir>
topview-3d-cli director lint <dir> --measure
```

Lint always exits 0 and returns `{ok, errorCount, warningCount, issues, coverage, measured}`.
Each issue has `code`, `severity`, `message`, `hint` and the ids it concerns (`clipId`, `nodeId`,
`otherNodeId`, `waypointId`, frames). Props without a footprint (usually imported models) are listed
in `coverage.unmeasured` and are not obstacles; `--measure` measures them in the browser first.

- **Errors** are structural. Director writes refuse to add them, but they can arrive from Studio or
  `document apply`. Fix every error; export will refuse a scene with errors.
- **Warnings** are judgement calls. Fix the ones that are mistakes and explain the ones you keep:
  a speaker off screen during a reaction shot on the listener is a normal edit.

| Code | Severity | What to change |
| --- | --- | --- |
| `CUT_GAP`, `CUT_OVERLAP`, `CUT_RANGE_INVALID`, `CUT_OUT_OF_RANGE` | error | Rewrite the cut list with `director cuts`; omit `end` so cuts meet |
| `CUT_CAMERA_MISSING`, `CUT_DUPLICATE_ID`, `CUT_SHOT_INVALID` | error | Use an existing camera, unique ids, the enum values above |
| `SCRIPT_LANE_OVERLAP`, `SCRIPT_RANGE_INVALID`, `SCRIPT_OUT_OF_RANGE` | error | Move or shorten the line; lengthen the timeline if needed |
| `SCRIPT_TARGET_MISSING`, `SCRIPT_TARGET_NOT_CHARACTER` | error | Give the line an existing character |
| `PATH_*` errors, `WAYPOINT_FRAMES_NOT_INCREASING` | error | Rewrite the path: one per character, increasing times, inside the timeline |
| `PATH_DUPLICATE_FOR_CHARACTER` | error | A character has two paths; remove one with `director path-clear` |
| `PATH_EMPTY` | error | The path has no waypoints; give it at least one |
| `PATH_OUT_OF_RANGE` | error | The path (waits included) runs past the timeline; retime it or lengthen the timeline |
| `PATH_RANGE_MISMATCH` | error | The stored end does not match the last waypoint (usually a Studio edit); rewrite the path |
| `PATH_TARGET_MISSING`, `PATH_TARGET_NOT_CHARACTER` | error | The path's character is gone or is not a character; rewrite it for an existing character |
| `DANGLING_REFERENCE` | error | A stored reference names a deleted node; rewrite or remove that item |
| `CUTS_DO_NOT_COVER_TIMELINE` | warning | Start the first cut at 0 and let the last run to the end |
| `PATH_LEG_SPEED_FAST`, `PATH_LEG_SPEED_IMPLAUSIBLE`, `PATH_LEG_SPEED_RATIO` | warning | Give the leg more time (`at`, `wait`) or a closer waypoint |
| `PATH_THROUGH_OBSTACLE` | warning | Add a waypoint around the prop or wall |
| `CHARACTER_COLLISION` | warning | Separate the paths in space or time |
| `PATH_CHARACTER_OFF_GROUND`, `WAYPOINT_ZERO_LENGTH_LEG` | warning | Check the character's height and the waypoint positions |
| `WAYPOINT_FACING_TARGET_MISSING`, `WAYPOINT_FACING_ON_PASS_THROUGH` | warning | Face an existing node, and only at a stop (`wait` or the last waypoint) |
| `SPEAKER_NOT_VISIBLE`, `SPEAKER_OCCLUDED` | warning | Cut to a camera that sees the speaker, mark the line `--offscreen`, or keep it as a reaction shot |
| `AXIS_CROSSED` | warning | The cut jumps the 180° line between speakers; use a camera on the same side |
| `SCRIPT_ADDRESSEE_MISSING`, `SCRIPT_ADDRESSEE_ON_ACTION`, `SCRIPT_TEXT_EMPTY` | warning | Fix the line's `to`, kind or text |
| `CHARACTER_COLORS_CLOSE` | warning | Two characters' identity colours are too close (`value` is the ΔE); `director character --node X --color C` with another palette colour |
| `CAMERA_SUBJECT_LOST` | warning | The subject is out of frame for 3 or more frames of a moving cut; follow or pan with it, use a smaller move, or reframe |
| `CAMERA_FRAMING_DRIFT` | warning | The subject's eyes move more than 0.30 of the half frame width sideways from the cut's first frame, or sit in the edge band (beyond 0.85 sideways, 0.9 up or down), for 6 or more frames; track it, shorten the move or add `--lag` |
| `CAMERA_PATH_THROUGH_OBSTACLE` | warning | The moving camera passes through a prop or wall (footprints grown by 0.1 m); fewer `--metres`, another `--side` or `--distance`, or move the prop |
| `CAMERA_INSIDE_OBSTACLE`, `CAMERA_SUBJECT_BLOCKED` | warning | Checked at each cut's first frame and at each framed camera's solve time; reframe from another side, distance or lens, or move the prop |
| `CAMERA_MOVE_OUT_OF_SYNC` | warning | The clip no longer matches its cut (`detail`: range, inputs, missing, deleted-in-studio, ...); `director move-sync`, with `--force` for clips the user edited |
| `CAMERA_MOVE_SUBJECT_MISSING` | warning | The move's subject or aim was deleted; give it a new `--subject` or set the cut static |
| `CAMERA_MOVE_OVERRIDDEN` | warning | A follow binding on the camera overrides its moves; `director frame` removes the binding |
| `CAMERA_KEYFRAMES_SUSPENDED` | warning | The camera has keyframes, and its moves suspend them; remove the keyframes or use another camera |
| `CAMERA_MOVE_OVERLAP` | warning | Two camera motion clips of one camera overlap; trim one in Studio, or `move-sync` for compiled ones |
| `CAMERA_FOV_CLAMPED` | warning | The lens or zoom is outside the camera's range and was clamped; ask for a smaller change |
| `CAMERA_OTS_SHOULDER_OUT` | warning | The near character's shoulder is outside an over-the-shoulder frame; use a wider lens or a looser size |
| `CAMERA_MOVE_SUBJECT_STATIC` | warning | A track on a subject that barely moves in the cut; give `--metres` and `--direction`, or use another move |
| `CAMERA_MOVE_ID_TAKEN` | warning | The cut's move clip id is used by a camera clip the director does not own; rename the cut or that clip |
| `CAMERA_MOVE_ID_TOO_LONG` | warning | The cut id is too long for its move clip id; give the moving cut a shorter id |
| `TARGET_RESOLVED_BEFORE_ITS_PATH` | warning | A scene-script waypoint targets a character whose path comes later; put that character's path first |

Any other code: read its `message` and `hint`, then fix or explain it like the ones above.

A moving cut without a subject (for example a track by `--metres`) is listed in
`coverage.unmeasured` as `camera-move:<cutId>`: its framing is not checked, only its path through
props.

## Review

```bash
topview-3d-cli director review <dir>
topview-3d-cli director review <dir> --cut zhang_cu --width 640 --height 360
```

One sheet per cut of the active cut list: the first, middle and last frame from the cut's camera,
labelled with cut id, camera name and time, under a header with the range and shot notes. The
result lists `cuts[].sheet.path` and `cuts[].frames[].path`. **Open every returned sheet and look
at it before judging**: the speaker is framed, the shot size matches the note, the character is
where the path says, nothing blocks the view. For a moving cut the three frames show the move's
start, middle and end. A sheet that was not viewed is not evidence.
`topview-3d-cli renders list <dir>` and `topview-3d-cli renders show <dir> <runId>` find the run
again.

## The loop

1. `topview-3d-cli director show <dir>`: read names, ids, times and `sceneSequence`.
2. Write the scene script (or one targeted change) and run it with `--dry-run`; read `resolved`
   and `warnings`.
3. Apply it.
4. `topview-3d-cli director lint <dir>`: fix every error, decide on each warning.
5. `topview-3d-cli director review <dir>`: open every sheet.
6. Fix the script and re-apply; repeat 4 and 5 until the cuts show what the user asked for.

## Export

Blocking out the set, reference images (`topview-3d-cli director ref`), the setting line
(`topview-3d-cli director setting`) and the neutral export bundle (`topview-3d-cli director export`:
whitebox, sheets, environment images, references and `scene.json`) are in `director-export.md`.
Read it before the first export. Generation happens outside the tool; images made there come back
through `topview-3d-cli director ref`, then you export again.

Before exporting, give the scene one setting line, for example
`topview-3d-cli director setting <dir> --text "a dim wooden village tavern at night"`. The export
writes it into `scene.json`; `--clear` removes it.

## Errors

| Code | Meaning and what to do |
| --- | --- |
| `DIRECTOR_EDIT_INVALID` | A time, enum, field or id is wrong; the message names it. Fix the spec |
| `DIRECTOR_TARGET_NOT_FOUND` | No node of the needed type has that name or id; check `director show` |
| `DIRECTOR_TARGET_AMBIGUOUS` | The name matches several nodes; use `{"node": "<id>"}` from `details.candidates` |
| `DIRECTOR_STRUCTURE_INVALID` | The write would add a structural error; read `details.issues` (`message`, `hint`) |
| `DIRECTOR_PATH_NOT_FOUND`, `DIRECTOR_LINE_NOT_FOUND`, `DIRECTOR_CUT_NOT_FOUND` | The id or character has nothing to remove or change; re-read |
| `DIRECTOR_NO_CUTS` | `director review` needs a cut list; write one first |
| `DIRECTOR_REF_IMAGE_INVALID`, `DIRECTOR_REF_NOT_FOUND` | The image is missing, not PNG/JPEG/WebP or over 25 MB (`details.reason`), or there is no binding to remove |
| `DIRECTOR_SCRIPT_CONFLICT` | The script would take over an item it does not own (see Scene script) |
| `DIRECTOR_MOVE_SUBJECT_REQUIRED` | Pan without `--aim`, track without `--metres` and follow need a subject: pass `--subject`, or frame the camera with `director frame` first |
| `DIRECTOR_FRAME_INVALID` | The framing cannot be solved: `--over` equals the subject, two subjects with `--over`, subjects at the same spot, or a value out of range |
| `DIRECTOR_CAMERA_LOCKED` | The camera is locked (exit 1); ask the user, then unlock it with `director lock --node <camera> --unlock`, or use another camera |
| `SCENE_SEQUENCE_CONFLICT`, `ENTITY_VERSION_CONFLICT` | Studio or another write changed the scene; re-read with `director show`, re-plan, retry. Never bump the number blindly |
| `DIRECTOR_DELETE_CHILDREN_FIRST` | The node has children; delete them first (ask the user before deleting anything they made) |
| `DIRECTOR_DELETE_TOO_MANY_DEPENDENCIES` | The delete would clear more references than one batch allows; remove the paths, lines or cuts that name the node first |
| `DIRECTOR_LAST_CAMERA_REQUIRED` | The last camera cannot be deleted; add another camera first |
| `PROJECT_LOCKED` | Another write held the project for 30 s; wait and retry once, then tell the user |
| `HISTORY_NOT_FOUND` | `project restore` names no record; take the id from `project history` |
| `BROWSER_NOT_INSTALLED`, `RENDER_FAILED` | See `doctor-browser.md` |

Nothing is written when a command fails. After the user edits in Studio, re-read with
`topview-3d-cli director show <dir>` before applying the script again.

## After a Studio edit

When the user saves in Studio while you also changed the same item, Studio's value wins and yours
is kept in the project history:

```bash
topview-3d-cli project history <dir> --limit 10
topview-3d-cli project restore <dir> <historyId>
```

`project history` lists the overwritten values, newest first (`id`, `kind`, `entityId`, `label`,
your value and Studio's). Tell the user what was overwritten. Restoring puts your value back over
the user's, so run `project restore` only after the user says yes.

When the CLI runs through the WSL bridge, the files it reads must be visible to Windows: write spec
files under `/mnt/<drive>/...` (for example `/mnt/f/Topview/projects/...`), or pass `-` and send the JSON on stdin. Running from WSL is in
`wsl-bridge.md`.
