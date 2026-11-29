# From a brief to the export bundle

This is the whole director flow in one place: from the user's brief (who is there, who walks where,
which shots, who says what) to a neutral export bundle, with the points where you stop and show the
user. The details of each command are in `director.md` and `director-export.md`. From WSL, run every
command through the bridge wrapper as `wsl-bridge.md` describes.

## Tool boundary

The tool builds the scene and exports a neutral bundle: a whitebox cut video, review sheets,
reference and environment images, and `scene.json`. It never generates images or video. Any
generation is the user's next step, outside the tool, with a model they pick; images made there
come back through `topview-3d-cli director ref` before the next export.

## The flow

1. **Context.** `topview-3d-cli doctor --json`, then `topview-3d-cli project init ticket-hall` (a bare
   name creates the scene in the projects folder; use the returned `project` as `<dir>`) for a new
   scene (or `topview-3d-cli project status <dir>`), then `topview-3d-cli director show <dir>`.
   Stop and tell the user if `doctor` is not `ok`.
2. **Set.** Props from primitives and the characters with `topview-3d-cli node batch <dir> set.json`
   (`add-prop.md`, `add-character.md`, `director-export.md` Block out the set), each with a readable
   name. Give look-alike characters identity colours (`topview-3d-cli director character`). Check the
   layout once with `topview-3d-cli evaluate <dir>` or `topview-3d-cli inspect views` and look at
   the PNGs.
3. **Direct.** Write one scene script (`scene.json`: `scriptId`, `duration`, `cameras`, `paths`,
   `cuts` with their moves, `script`, `cast`, `lock`). Run
   `topview-3d-cli director apply <dir> scene.json --dry-run`, read `resolved` and `warnings`, then
   apply it without `--dry-run`.
4. **Check.** `topview-3d-cli director lint <dir>`: fix every error, decide on each warning.
   `topview-3d-cli director review <dir>`: open every sheet and compare it with the brief. Fix the
   script and re-apply; repeat 3 and 4 until the cuts show the brief.

   **STOP.** Show the user the sheet paths, the lint counts and the warnings you kept, and ask
   whether to export or revise. Skip this stop only when the brief already asks for every stage
   through export.
5. **Export.** `topview-3d-cli director setting <dir> --text "..."` (one line about the place and
   the light), then `topview-3d-cli director export <dir> --dry-run`, read the shot list, then
   `topview-3d-cli director export <dir> --name <name>`. The result's `exportDir` is the bundle.
6. **Hand off.** `topview-3d-cli studio open <dir>` returns a `url`; give it to the user so they
   can open the scene in Studio.

   **STOP.** Report what was made and ask what comes next. Do not generate anything and do not set
   up a generation service.

When the user's brief explicitly asks for every stage through export without pausing, run steps 1-6
in one go and report at the end. Everything else uses the stops above.

## Always ask first

These change or remove what the user made, or overwrite their Studio edits. Ask before each one,
even when the brief pre-authorises the flow:

- `topview-3d-cli node delete` on any node;
- `topview-3d-cli director path-clear` or `topview-3d-cli director cut-remove` on items you did not
  write in this session;
- `topview-3d-cli director apply <dir> scene.json --force` (brings back script items the user
  edited or deleted in Studio);
- `topview-3d-cli director move-sync <dir> --force` (regenerates moves the user trimmed or deleted);
- `topview-3d-cli project restore` (puts your value back over the user's);
- `topview-3d-cli director lock <dir> --all --unlock`, or unlocking anything the user locked.

## What to report

Project path, `sceneSequence`, lint error and warning counts (and why each kept warning is fine),
the review sheet paths, the export id and `exportDir`, and the Studio `url`.

## Example session

Brief: "A small railway ticket hall at night, 10 s. Clerk (Female) walks from a back shelf to the
ticket window. Traveller (Man) walks in and stops 1 m in front of her. Three cuts: a static wide, a
push-in on the Traveller, a close over his shoulder onto the Clerk. He asks for a ticket, she shakes
her head and answers. Build it through export without pausing; do not generate anything."

```bash
topview-3d-cli doctor --json
topview-3d-cli project init ticket-hall
topview-3d-cli node batch <dir> set.json --dry-run
topview-3d-cli node batch <dir> set.json
topview-3d-cli director show <dir>
topview-3d-cli director apply <dir> scene.json --dry-run
topview-3d-cli director apply <dir> scene.json
topview-3d-cli director lint <dir>
topview-3d-cli director review <dir>
topview-3d-cli node batch <dir> add-ots.json
topview-3d-cli director apply <dir> scene.json
topview-3d-cli director lint <dir>
topview-3d-cli director review <dir>
topview-3d-cli director setting <dir> --text "a quiet railway ticket hall at night, warm lamps"
topview-3d-cli director export <dir> --dry-run
topview-3d-cli director export <dir> --name ticket-hall
topview-3d-cli studio open <dir>
```

`set.json` adds a counter, a window, a shelf, a bench and the two characters (named `Clerk` and
`Traveller`). `scene.json`:

```json
{
  "scriptId": "hall",
  "title": "Last train",
  "duration": 10,
  "cameras": [
    {"id": "cam_wide", "name": "Hall wide", "subjects": ["Clerk", "Traveller"], "size": "wide", "at": 4},
    {"id": "cam_trav", "name": "Traveller medium", "subject": "Traveller", "size": "medium"},
    {"id": "cam_ots", "name": "Over Traveller", "subject": "Clerk", "over": "Traveller",
     "shoulder": "right", "size": "close"}
  ],
  "paths": [
    {"id": "clerk_walk", "character": "Clerk", "start": 1,
     "waypoints": [{"id": "window", "to": "Window", "at": 4}]},
    {"id": "trav_walk", "character": "Traveller", "start": 0.5,
     "waypoints": [{"id": "counter", "target": {"relation": "front", "of": "Clerk", "distance": 1},
                    "facing": "Clerk", "at": 5}]}
  ],
  "cuts": [
    {"id": "c1", "camera": "cam_wide", "start": 0, "shot": {"size": "wide", "move": "static"}},
    {"id": "c2", "camera": "cam_trav", "start": 4, "shot": {"size": "medium", "move": "push-in"}},
    {"id": "c3", "camera": "cam_ots", "start": 7, "shot": {"size": "close", "move": "static"}}
  ],
  "script": [
    {"id": "ask", "character": "Traveller", "kind": "dialogue",
     "text": "One ticket for the last train, please.", "start": 5, "end": 6.5, "to": "Clerk"},
    {"id": "shake", "character": "Clerk", "kind": "action", "text": "shakes her head", "start": 7, "end": 7.5},
    {"id": "answer", "character": "Clerk", "kind": "dialogue",
     "text": "It left five minutes ago.", "start": 7.5, "end": 9.5, "to": "Traveller"}
  ],
  "cast": [{"character": "Clerk", "color": "teal"}, {"character": "Traveller", "color": "blue"}],
  "lock": {"allProps": true}
}
```

The Clerk's path comes first because the Traveller's waypoint is placed relative to her
(`TARGET_RESOLVED_BEFORE_ITS_PATH` otherwise). The first lint gave two warnings, both fixed
before export: `CAMERA_FRAMING_DRIFT` on c2 (the push-in lagged behind the walking Traveller; fix:
`"move": {"lag": 0}` on the cut) and `SPEAKER_OCCLUDED` on c3 (the solved camera sat behind his
body; fix: a hand-placed close camera from `add-ots.json`, an `add_camera` change with a world
`view`, and c3 re-pointed to it). Removing the unused `cam_ots` is a `node delete`, so ask first.
The report at the end names the project path, the
`sceneSequence`, lint `0` errors and the warnings kept, the three sheet paths, the export id
`ticket-hall` with its `exportDir`, and the Studio `url`.
