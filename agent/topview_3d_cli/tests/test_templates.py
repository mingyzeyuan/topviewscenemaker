"""Scene templates (TPL-01): save holds the set only, is self-contained, overwrite and delete keep a backup."""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from topview_3d_cli import local_cli
from topview_3d_cli.local_assets import asset_catalog, import_asset, load_assets, local_asset_map
from topview_3d_cli.local_director_refs import store_image
from topview_3d_cli.local_errors import LocalProjectError, exit_code_for
from topview_3d_cli.local_project import adopt_edit, init_project, open_project
from topview_3d_cli.local_templates import (
    load_template, template_delete, template_insert, template_list, template_rename, template_save, template_show,
)
from topview_3d_cli.runtime import runtime
from topview_3d_cli.tests.test_director_export import chromium_missing
from topview_3d_cli.tests.test_director_refs import png
from topview_3d_cli.tests.test_library import import_box, place

FIXTURES = Path(__file__).resolve().parents[1] / "contracts" / "director-v1" / "fixtures"
TAVERN = "a dim wooden tavern interior"
PNG_MAGIC = bytes.fromhex("89504e470d0a1a0a")
IDENTITY = {"position": {"x": 1, "y": 0, "z": 0}, "rotation": {"x": 0, "y": 0, "z": 0}, "scale": {"x": 1, "y": 1, "z": 1}}
WALK = {"id": "liu_walk", "source": "library", "sourceDuration": 1, "frameStart": 0, "frameEnd": 24,
        "target": {"type": "character", "nodeId": "tietou_liu"},
        "playback": {"version": 1, "speed": 1, "loop": True, "loopMode": "repeat"},
        "motion": {"assetId": "a3d_motion_walk", "name": "Walk", "source": "library", "sourceRig": "mixamorig",
                   "url": "3d-builder/library/motions/walk.fbx", "inPlace": True, "loop": True, "speed": 1, "time": 0}}


@pytest.fixture
def templates(tmp_path, monkeypatch) -> Path:
    folder = tmp_path / "templates"
    monkeypatch.setenv("TOPVIEW3D_TEMPLATES_DIR", str(folder))
    return folder


def make_project(root: Path, images: Path, *, extras: bool = True) -> Path:
    """The set fixture (primitives, setting, cameras, characters) with a real scene reference; ``extras`` adds an
    imported prop with a colour, a locked primitive and a character motion clip."""
    document = json.loads((FIXTURES / "director-export-set-scene.json").read_text(encoding="utf-8"))
    init_project(root)
    project = open_project(root)
    images.mkdir(parents=True, exist_ok=True)
    stored = store_image(project, png(images / "tavern.png", (40, 40, 200)))
    document["content"]["director"]["references"] = [{"id": stored["id"], "file": stored["file"], "description": TAVERN}]
    if extras:
        model = images / "crate.glb"
        model.write_bytes(b"glTF")
        import_asset(project.paths.assets, model, kind="prop", asset_id="crate", cover=png(images / "crate.png"),
                     name="Crate", category="set")
        nodes = document["content"]["nodes"]
        nodes.append({"id": "crate", "type": "prop", "name": "crate", "visible": True, "locked": False,
                      "transform": IDENTITY, "metadata": {"modelUrl": "local/props/crate.glb", "assetId": "crate"},
                      "prop": {"category": "set", "appearance": {"color": "#00ff00"}}})
        next(node for node in nodes if node["id"] == "door")["locked"] = True
        document["content"]["timeline"]["animation"]["motionClips"] = [WALK]
    adopt_edit(root, {"document": document})
    return root


def save(root: Path, name: str, **options):
    return template_save(str(root), name, **{"overwrite": False, "thumb": None, "no_thumb": True, "dry_run": False,
                                            **options})


def test_save_holds_only_the_set(tmp_path, templates):
    root = make_project(tmp_path / "scene", tmp_path / "images")
    result = save(root, "tavern")
    text = (templates / "tavern" / "template.json").read_text(encoding="utf-8")
    template = json.loads(text)
    nodes = {node["id"]: node for node in template["nodes"]}
    assert {node["type"] for node in template["nodes"]} <= {"prop", "primitive", "group"}
    assert not {"cam-main", "cam_master", "tietou_liu", "zhanggui"} & set(nodes)
    assert nodes["door"]["locked"] is True and nodes["counter"]["locked"] is False
    assert nodes["crate"]["prop"]["appearance"] == {"color": "#00ff00"}
    content = open_project(root).store.assemble()["document"]["content"]
    assert template["environment"] == content["environment"]
    assert template["setting"] == content["director"]["setting"]
    assert not {"timeline", "editorial", "aspectRatio", "activeShotCameraNodeId", "fcurves"} & set(template)
    assert template["source"]["projectFolder"] == "scene" and tmp_path.name not in text  # no absolute paths
    primitives = sum(1 for node in content["nodes"] if node["type"] == "primitive")
    assert result["template"]["counts"] == {"props": 1, "primitives": primitives, "groups": 0, "assets": 1,
                                            "references": 1}
    assert result["template"]["thumb"] is None and template["thumb"] is None

    empty = tmp_path / "empty"
    init_project(empty)
    with pytest.raises(LocalProjectError) as error:
        save(empty, "empty")
    assert error.value.code == "TEMPLATE_EMPTY"


def test_save_is_self_contained(tmp_path, templates):
    root = make_project(tmp_path / "scene", tmp_path / "images")
    save(root, "tavern")
    folder = templates / "tavern"
    entries = load_assets(folder / "assets", "template")
    assert [entry["id"] for entry in entries] == ["crate"] and entries[0]["key"] == "local/props/crate.glb"
    assert Path(entries[0]["path"]).is_file() and (folder / "assets" / entries[0]["cover"]).is_file()
    template = json.loads((folder / "template.json").read_text(encoding="utf-8"))
    assert (folder / "references" / template["references"][0]["file"]).is_file()

    shutil.rmtree(root)
    assert load_template("tavern")["template"]["name"] == "tavern"

    template["references"][0]["file"] = "../x.png"
    (folder / "template.json").write_text(json.dumps(template), encoding="utf-8")
    with pytest.raises(LocalProjectError) as error:
        load_template("tavern")
    assert error.value.code == "TEMPLATE_INVALID"


def raises(code: str, call, *args):
    with pytest.raises(LocalProjectError) as error:
        call(*args)
    assert error.value.code == code
    return error.value


def test_overwrite_keeps_a_backup(tmp_path, templates):
    root = make_project(tmp_path / "scene", tmp_path / "images")
    save(root, "tavern")
    old = (templates / "tavern" / "template.json").read_bytes()
    error = raises("TEMPLATE_EXISTS", save, root, "tavern")
    assert exit_code_for(error.code) == 1
    result = save(root, "tavern", overwrite=True, no_thumb=False, thumb=str(png(tmp_path / "thumb.png")))
    backup = Path(result["template"]["backup"])
    assert backup.parent == templates / ".backup" and backup.name.startswith("tavern-")
    assert (backup / "template.json").read_bytes() == old
    assert json.loads((templates / "tavern" / "template.json").read_text(encoding="utf-8"))["thumb"] == "thumb.png"
    assert (templates / "tavern" / "thumb.png").is_file()
    assert not list(templates.glob(".tmp-*"))


def test_manage_list_show_rename_delete(tmp_path, templates):
    root = make_project(tmp_path / "scene", tmp_path / "images")
    for name in ("b-set", "a-set"):
        save(root, name)
    save(root, "a-set", overwrite=True)  # leaves a .backup folder
    (templates / ".tmp-stale").mkdir()
    (templates / "broken").mkdir()
    (templates / "broken" / "template.json").write_text("{", encoding="utf-8")
    listing = template_list()["templates"]
    assert [item["name"] for item in listing] == ["a-set", "b-set", "broken"]
    assert "invalid" in listing[2] and "invalid" not in listing[0] and listing[0]["counts"]["props"] == 1

    shown = template_show("a-set")
    assert shown["template"]["name"] == "a-set"
    assert {"template.json", "assets/manifest.json"} <= set(shown["files"])

    raises("TEMPLATE_EXISTS", template_rename, "a-set", "b-set")
    raises("TEMPLATE_NAME_INVALID", template_rename, "a-set", "bad/name")
    template_rename("a-set", "c-set")
    assert not (templates / "a-set").exists()
    assert json.loads((templates / "c-set" / "template.json").read_text(encoding="utf-8"))["name"] == "c-set"

    deleted = template_delete("c-set")
    backup = Path(deleted["backup"])
    assert deleted["deleted"] == "c-set" and backup.parent == templates / ".backup" and backup.name.startswith("c-set-")
    assert (backup / "template.json").is_file()
    raises("TEMPLATE_NOT_FOUND", template_show, "c-set")


def test_save_renders_a_thumbnail(tmp_path, templates, monkeypatch):
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")
    reason = chromium_missing()
    if reason:
        pytest.skip(reason)
    root = make_project(tmp_path / "scene", tmp_path / "images", extras=False)
    result = save(root, "lit", no_thumb=False)
    assert result["template"]["thumb"] == "thumb.png", result["warnings"]
    assert (templates / "lit" / "thumb.png").read_bytes()[:8] == PNG_MAGIC
    renders = root / ".topview-3d" / "renders"
    assert not renders.exists() or not any(renders.iterdir())


# --- 09-03: insert and new from template (TPL-02) ---------------------------------------------------


def insert(root: Path, name: str, **options):
    return template_insert(str(root), name, **{"expected_sequence": None, "dry_run": False, **options})


def content_of(root: Path) -> dict:
    return open_project(root).store.assemble()["document"]["content"]


def outside_set(content: dict) -> dict:
    """What an insert must leave byte-equal: cast, cameras, clips, cuts, environment, setting."""
    keep = [node for node in content["nodes"] if node["type"] in ("camera", "character", "path")]
    return json.loads(json.dumps({"nodes": keep, "timeline": content["timeline"], "editorial": content.get("editorial"),
                                  "environment": content["environment"],
                                  "setting": (content.get("director") or {}).get("setting")}, sort_keys=True))


def test_insert_twice(tmp_path, templates):
    save(make_project(tmp_path / "source", tmp_path / "images"), "tavern")
    target = make_project(tmp_path / "target", tmp_path / "images", extras=False)
    document = open_project(target).store.assemble()["document"]
    document["content"]["nodes"] = [node for node in document["content"]["nodes"] if node["id"] != "barrel_2"]
    adopt_edit(target, {"document": document})  # barrel_2 is now a tombstone
    before = content_of(target)
    for round_ in (1, 2):
        taken = set(open_project(target).store.entities)
        sequence = open_project(target).store.scene_sequence
        result = insert(target, "tavern", expected_sequence=sequence)
        content = content_of(target)
        nodes = {node["id"]: node for node in content["nodes"]}
        group = nodes[result["groupId"]]
        assert group["type"] == "group" and group["name"] == "tavern" and group["locked"] is False
        assert group["transform"] == {"position": {"x": 0, "y": 0, "z": 0}, "rotation": {"x": 0, "y": 0, "z": 0},
                                      "scale": {"x": 1, "y": 1, "z": 1}}
        new_ids = set(result["idMap"].values()) | {result["groupId"]}
        assert not new_ids & taken and new_ids <= set(nodes)
        assert {nodes[new]["parentId"] for new in result["idMap"].values()} == {result["groupId"]}
        assert sorted(group["children"]) == sorted(result["idMap"].values())
        for node in content["nodes"]:
            assert node.get("parentId") in (None, *nodes)
            assert all(child in nodes for child in node.get("children") or [])
        assert nodes[result["idMap"]["door"]]["locked"] is True
        assert result["idMap"]["barrel_2"] != "barrel_2"
        assert result["sceneSequence"] > sequence
        assert len({item["batchId"] for item in result["accepted"]}) == 1
        assert outside_set(content) == outside_set(before)
        assert len(content["director"]["references"]) == 1
        assert result["warnings"] == [] and result["assetsCopied"] == (["crate"] if round_ == 1 else [])
    assert open_project(target).store.dangling_references() == []


def test_insert_flattens_groups(tmp_path, templates):
    def transform(x=0.0, ry=0.0):
        return {"position": {"x": x, "y": 0, "z": 0}, "rotation": {"x": 0, "y": ry, "z": 0},
                "scale": {"x": 1, "y": 1, "z": 1}}

    def group(node_id, children, **fields):
        return {"id": node_id, "type": "group", "name": node_id, "visible": True, "locked": False,
                "children": children, "group": {"appearance": {"color": "#cccccc"}, "kind": "group"}, **fields}

    source = tmp_path / "source"
    init_project(source)
    document = open_project(source).store.assemble()["document"]
    document["content"]["nodes"] += [
        group("A", ["B"], transform=transform(1, 90), locked=True),
        group("B", ["P"], transform=transform(1), parentId="A"),
        {"id": "P", "type": "primitive", "name": "P", "visible": True, "locked": False, "parentId": "B",
         "transform": transform(0.5), "primitive": {"kind": "BoxGeometry", "parameters": {"width": 1, "height": 1,
                                                                                          "depth": 1}}},
    ]
    adopt_edit(source, {"document": document})
    save(source, "nested")
    target = tmp_path / "target"
    init_project(target)
    result = insert(target, "nested")
    nodes = {node["id"]: node for node in content_of(target)["nodes"]}
    wrapper = nodes[result["groupId"]]
    assert nodes["A"]["parentId"] == wrapper["id"] and nodes["B"]["parentId"] == wrapper["id"]
    moved = nodes["B"]["transform"]
    assert moved["position"] == pytest.approx({"x": 1, "y": 0, "z": -1})
    assert moved["rotation"] == pytest.approx({"x": 0, "y": 90, "z": 0})
    assert moved["scale"] == pytest.approx({"x": 1, "y": 1, "z": 1})
    assert nodes["P"]["parentId"] == "B" and nodes["P"]["transform"] == transform(0.5)
    assert nodes["B"]["locked"] is True and nodes["A"]["locked"] is True
    assert "B" in wrapper["children"] and "B" not in nodes["A"]["children"]
    assert result["warnings"] == []


def test_insert_asset_collision(tmp_path, templates):
    save(make_project(tmp_path / "source", tmp_path / "images"), "tavern")
    other = tmp_path / "other.glb"
    other.write_bytes(b"glTF-different")
    same = tmp_path / "images" / "crate.glb"  # the bytes the template copied

    target = tmp_path / "plain"
    init_project(target)  # a normal Topview project: no content.director
    import_asset(open_project(target).paths.assets, other, kind="prop", asset_id="crate")
    result = insert(target, "tavern")
    assert result["assetsCopied"] == ["crate_2"]
    assets = open_project(target).paths.assets
    assert (assets / "props" / "crate_2.glb").read_bytes() == b"glTF"
    assert (assets / "props" / "crate.glb").read_bytes() == b"glTF-different"
    crate = next(node for node in content_of(target)["nodes"] if node["id"] == result["idMap"]["crate"])
    assert crate["metadata"]["modelUrl"] == "local/props/crate_2.glb"
    assert "TEMPLATE_MAKES_DIRECTOR_PROJECT" in result["warnings"]
    reference = content_of(target)["director"]["references"][0]
    assert (target / ".topview-3d" / "references" / reference["file"]).is_file()
    assert result["referencesCopied"] == [reference["id"]]

    reuse = tmp_path / "reuse"
    init_project(reuse)
    import_asset(open_project(reuse).paths.assets, same, kind="prop", asset_id="crate")
    result = insert(reuse, "tavern")
    assert result["assetsCopied"] == []
    crate = next(node for node in content_of(reuse)["nodes"] if node["id"] == result["idMap"]["crate"])
    assert crate["metadata"]["modelUrl"] == "local/props/crate.glb"
    assert [entry["id"] for entry in load_assets(open_project(reuse).paths.assets, "project")] == ["crate"]


def cli_run(capsys, *argv):
    code = local_cli.main([str(item) for item in argv])
    captured = capsys.readouterr()
    return code, json.loads(captured.out if code == 0 else captured.err)


def test_init_from_template_lints(tmp_path, templates, capsys, monkeypatch):
    monkeypatch.setenv("TOPVIEW3D_CACHE_DIR", str(tmp_path / "cache"))
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")
    source = make_project(tmp_path / "source", tmp_path / "images")
    save(source, "tavern")
    template = json.loads((templates / "tavern" / "template.json").read_text(encoding="utf-8"))
    target = tmp_path / "fromtpl"
    code, result = cli_run(capsys, "project", "init", target, "--template", "tavern")
    assert code == 0, result
    assert result["template"]["name"] == "tavern" and result["warnings"] == []
    content = content_of(target)
    ids = {node["id"] for node in content["nodes"]}
    assert {node["id"] for node in template["nodes"]} <= ids and "cam-main" in ids
    assert content["environment"] == template["environment"]
    assert content["director"]["setting"] == template["setting"]
    reference = content["director"]["references"][0]
    assert (target / ".topview-3d" / "references" / reference["file"]).is_file()
    assert [entry["id"] for entry in load_assets(open_project(target).paths.assets, "project")] == ["crate"]
    code, lint = cli_run(capsys, "director", "lint", target)
    assert code == 0 and lint["errorCount"] == 0, lint

    code, error = cli_run(capsys, "project", "init", tmp_path / "nope", "--template", "missing")
    assert code == 2 and error["code"] == "TEMPLATE_NOT_FOUND" and not (tmp_path / "nope").exists()
    (templates / "tavern" / "assets" / "props" / "crate.glb").unlink()
    code, error = cli_run(capsys, "project", "init", tmp_path / "broken", "--template", "tavern")
    assert code != 0 and error["code"] == "TEMPLATE_INVALID" and not (tmp_path / "broken").exists()


def library_set(tmp_path: Path, capsys, monkeypatch) -> str:
    """A library model placed in project A and saved as template ``set1``; returns the library key."""
    monkeypatch.setenv("TOPVIEW3D_LIBRARY_DIR", str(tmp_path / "library"))
    monkeypatch.setenv("TOPVIEW3D_CACHE_DIR", str(tmp_path / "cache"))
    import_box(capsys, tmp_path)
    source = make_project(tmp_path / "a", tmp_path / "images", extras=False)
    place(capsys, tmp_path, source)
    save(source, "set1")
    return "library:lib_wooden_box"


def test_library_model_template_reconnects(tmp_path, templates, capsys, monkeypatch):
    key = library_set(tmp_path, capsys, monkeypatch)
    assets = templates / "set1" / "assets"
    assert (assets / "props" / "lib_wooden_box.glb").is_file() and (assets / "covers" / "lib_wooden_box.png").is_file()
    assert [entry["key"] for entry in load_assets(assets, "template")] == [key]
    target = make_project(tmp_path / "b", tmp_path / "images", extras=False)
    result = insert(target, "set1")
    assert result["assetsCopied"] == [] and load_assets(open_project(target).paths.assets, "project") == []
    crate = next(node for node in content_of(target)["nodes"] if node["id"] == result["idMap"]["crate"])
    assert crate["metadata"]["modelUrl"] == key


def test_library_model_localised_when_gone(tmp_path, templates, capsys, monkeypatch):
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")
    library_set(tmp_path, capsys, monkeypatch)
    (tmp_path / "empty").mkdir()
    monkeypatch.setenv("TOPVIEW3D_LIBRARY_DIR", str(tmp_path / "empty"))
    target = tmp_path / "c"
    code, result = cli_run(capsys, "project", "init", target, "--template", "set1")
    assert code == 0, result
    paths = open_project(target).paths
    entries = load_assets(paths.assets, "project")
    assert [(entry["id"], entry["key"]) for entry in entries] == [("wooden_box", "local/props/wooden_box.glb")]
    crate = next(node for node in content_of(target)["nodes"] if node["type"] == "prop")
    assert crate["metadata"]["modelUrl"] == "local/props/wooden_box.glb"
    assert "local/props/wooden_box.glb" in local_asset_map(asset_catalog(paths))
    code, lint = cli_run(capsys, "director", "lint", target)
    assert code == 0 and lint["errorCount"] == 0, lint
