# Model library

The model library holds prop models (furniture, set pieces, vehicles, plants, small props) that
every project can use. It lives in the library folder from settings, for example
`F:\Topview\library` on a standard install (`LIBRARY_FOLDER_UNSET` when there is none). A project
points at a library model by its id and does not copy the file; a scene template copies the models
its set uses. The library is for props only: never import characters or rigged people (the
built-in figures stay the characters).

## Look first

```bash
topview-3d-cli library list
topview-3d-cli library list --category Furniture
topview-3d-cli library show lib_sofa
```

`library list` gives each model's `id`, `name`, `category` and cover, the used categories with
counts, and the built-in suggestions (Furniture, Vehicles, Set pieces, Plants, Small props).
Always list before importing: reuse a model that is already there instead of importing it again.
`library show` adds the file path and the projects that use the model.

## Import

```bash
topview-3d-cli library import /path/to/sofa.glb --name "Sofa" --category Furniture
topview-3d-cli library import /path/to/bus.glb --name "Bus" --category Vehicles --size 11
```

- Only `.glb` or a self-contained `.gltf` (buffers and images inlined). A `.gltf` that points at
  outside files is refused with `ASSET_IMPORT_INVALID` (reason `external-uri`): ask for a GLB.
- The id is `lib_` plus a slug of the name (`lib_sofa`, then `lib_sofa_2` when taken); `--id`
  picks one.
- A cover is rendered automatically (`--cover` takes your own PNG, JPEG or WebP).
- `--project <dir>` imports into that project's own assets instead of the library.
- The result carries a ready `usage.change` for `node batch`.

### Size rule

Every import is fitted once, and the fit is baked into the library copy of the file: the longest
side becomes 1.0 m unless `--size` gives the real longest side in metres (above 0, at most 1000),
and the bottom centre sits on the ground at the origin. Check the placed model with
`topview-3d-cli inspect nodes <dir>`; when the real size of the object is known (a 2 m sofa, an
11 m bus), import it with `--size` so it stands right next to the built-in characters.

## Place

Add a library model like any prop, with `add_library` in `topview-3d-cli node batch <dir> changes.json`:

```json
{"expectedSceneSequence": 42, "changes": [{"action": "add_library", "kind": "props", "libraryId": "lib_sofa", "name": "Sofa"}]}
```

The node stores the library reference `library:lib_sofa`; the CLI renderer, Studio and the WSL
bridge all resolve it. Studio shows library models in its Models panel and in the Props tab.

## Rename, re-categorise, delete

```bash
topview-3d-cli library update lib_sofa --name "Corner sofa" --category Furniture
topview-3d-cli library delete lib_sofa --dry-run
```

- Renaming changes the library entry only; objects already placed keep their names.
- **Never run `library delete` unless the user asks.** A delete is refused with
  `LIBRARY_MODEL_IN_USE` while a project still uses the model (`details.projects` names them); the
  files move to the library's `.backup` folder, they are not erased. `--dry-run` shows what would
  move.

## WSL

Through the WSL bridge the file must sit on a Windows drive under `/mnt/<drive>/…`, for example the
reference inbox; a path inside the Linux file system is refused by the bridge.

## Clay whitebox

`topview-3d-cli director export <dir> --props clay` renders every prop and primitive in flat grey
`#cccccc` (characters unchanged) in the whitebox video and the environment images; the default is
`--props textured`. See `director-export.md`.
