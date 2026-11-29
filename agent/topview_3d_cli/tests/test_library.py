"""Model library (LIB-01, LIB-03): the fit is baked and predictable, bad files are refused, ids stay put."""
from __future__ import annotations

import json
import shutil
import struct
from pathlib import Path

import pytest

from topview_3d_cli import local_cli
from topview_3d_cli.gltf_fit import bake_fit, check_supported, model_bounds, read_model, write_model
from topview_3d_cli.local_assets import asset_catalog, local_asset_map, read_manifest
from topview_3d_cli.local_errors import LocalProjectError
from topview_3d_cli.local_project import init_project, open_project
from topview_3d_cli.local_studio import studio_project_id
from topview_3d_cli.runtime import runtime
from topview_3d_cli.tests.test_director_export import chromium_missing
from topview_3d_cli.tests.test_director_refs import png


def tiny_glb(path: Path, size=(2.0, 1.0, 0.5), offset=(0.0, 0.0, 0.0), extra: dict | None = None) -> Path:
    """A GLB 2.0 with one triangle whose POSITION min/max span ``size``; ``offset`` is the node translation."""
    corners = [(0.0, 0.0, 0.0), tuple(size), (size[0], 0.0, 0.0)]
    data = b"".join(struct.pack("<3f", *corner) for corner in corners)
    gltf = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0, "translation": list(offset)}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
            "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
                           "min": [0.0, 0.0, 0.0], "max": list(size)}],
            "bufferViews": [{"buffer": 0, "byteLength": len(data)}], "buffers": [{"byteLength": len(data)}],
            **(extra or {})}
    text = json.dumps(gltf).encode("utf-8")
    text += b" " * (-len(text) % 4)
    body = struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(data), b"BIN\0") + data
    path.write_bytes(struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body)
    return path


def run(capsys, *argv):
    code = local_cli.main([str(item) for item in argv])
    captured = capsys.readouterr()
    return code, json.loads(captured.out if code == 0 else captured.err)


@pytest.fixture
def library(tmp_path, monkeypatch) -> Path:
    monkeypatch.setenv("TOPVIEW3D_LIBRARY_DIR", str(tmp_path / "library"))
    monkeypatch.setenv("TOPVIEW3D_CACHE_DIR", str(tmp_path / "cache"))
    return tmp_path / "library"


def import_box(capsys, tmp_path: Path, *extra) -> dict:
    code, body = run(capsys, "library", "import", tiny_glb(tmp_path / "box.glb"), "--name", "Wooden Box",
                     "--category", "Furniture", "--cover", png(tmp_path / "cover.png"), *extra)
    assert code == 0, body
    return body


def place(capsys, tmp_path: Path, project: Path, *extra) -> dict:
    spec = tmp_path / "place.json"
    spec.write_text(json.dumps({"changes": [{"action": "add_library", "nodeId": "crate", "kind": "props",
                                             "libraryId": "lib_wooden_box"}]}), encoding="utf-8")
    code, body = run(capsys, "node", "batch", project, spec, *extra)
    assert code == 0, body
    return body


def refusal(path: Path) -> str:
    with pytest.raises(LocalProjectError) as caught:
        gltf, _, kind = read_model(path)
        check_supported(gltf, kind)
    assert caught.value.code == "ASSET_IMPORT_INVALID"
    return caught.value.details["reason"]


def test_import_fits_and_resolves(tmp_path, capsys, library):
    animations = [{"channels": [{"sampler": 0, "target": {"node": 0, "path": "translation"}}],
                   "samplers": [{"input": 0, "output": 0}]}]
    source = tiny_glb(tmp_path / "box.glb", offset=(3.0, 2.0, 0.0), extra={"animations": animations})
    gltf, bin_chunk, kind = read_model(source)
    fit = bake_fit(gltf, target=1.0)
    assert fit["rule"] == "longest" and fit["sourceSize"] == [2.0, 1.0, 0.5]
    assert fit["scale"] == pytest.approx(0.5)
    write_model(tmp_path / "out.glb", gltf, bin_chunk, kind)
    baked, baked_bin, _ = read_model(tmp_path / "out.glb")
    assert baked["nodes"][-1]["name"] == "topview_fit" and baked["scenes"][0]["nodes"] == [len(baked["nodes"]) - 1]
    assert baked["nodes"][0] == {"mesh": 0, "translation": [3.0, 2.0, 0.0]} and baked["animations"] == animations
    assert baked_bin == bin_chunk
    low, high = model_bounds(baked)
    assert max(h - l for l, h in zip(low, high)) == pytest.approx(1.0, abs=1e-6)
    assert low[1] == pytest.approx(0.0, abs=1e-6)
    assert (low[0] + high[0]) / 2 == pytest.approx(0.0, abs=1e-6)
    assert (low[2] + high[2]) / 2 == pytest.approx(0.0, abs=1e-6)

    model = import_box(capsys, tmp_path)["model"]
    assert model["id"] == "lib_wooden_box" and model["key"] == "library:lib_wooden_box"
    assert model["fit"]["target"] == 1.0 and model["fit"]["size"] == [1.0, 0.5, 0.25]
    assert (library / "props" / "lib_wooden_box.glb").is_file() and (library / "covers" / "lib_wooden_box.png").is_file()
    assert import_box(capsys, tmp_path)["model"]["id"] == "lib_wooden_box_2"
    project = tmp_path / "scene"
    init_project(project)
    catalog = asset_catalog(open_project(project).paths)
    assert next(entry for entry in catalog if entry["id"] == "lib_wooden_box")["origin"] == "library"
    assert Path(local_asset_map(catalog)["library:lib_wooden_box"]) == (library / "props" / "lib_wooden_box.glb").resolve()
    place(capsys, tmp_path, project)
    nodes = open_project(project).store.assemble()["document"]["content"]["nodes"]
    assert next(node for node in nodes if node["id"] == "crate")["metadata"]["modelUrl"] == "library:lib_wooden_box"
    code, body = run(capsys, "library", "list")
    assert code == 0 and [m["id"] for m in body["models"]] == ["lib_wooden_box", "lib_wooden_box_2"]
    assert body["categories"] == {"Furniture": 2} and len(body["suggested"]) == 5
    local = import_box(capsys, tmp_path, "--project", project)
    assert local["target"] == "project" and local["model"]["id"] == "wooden_box"
    assert local["model"]["key"] == "local/props/wooden_box.glb"
    assert len(read_manifest(library)["assets"]) == 2


def test_import_refusals(tmp_path, capsys, monkeypatch):
    external = {"asset": {"version": "2.0"}, "buffers": [{"uri": "scene.bin", "byteLength": 36}]}
    (tmp_path / "scene.gltf").write_text(json.dumps(external), encoding="utf-8")
    assert refusal(tmp_path / "scene.gltf") == "external-uri"
    meshopt = tiny_glb(tmp_path / "meshopt.glb", extra={"extensionsRequired": ["EXT_meshopt_compression"]})
    assert refusal(meshopt) == "unsupported-extension"
    (tmp_path / "junk.glb").write_bytes(b"\x00junk\x00\x01\x02")
    assert refusal(tmp_path / "junk.glb") == "not-gltf2"
    box = tiny_glb(tmp_path / "box.glb")
    code, body = run(capsys, "library", "import", box, "--name", "Box")
    assert (code, body["code"]) == (2, "LIBRARY_FOLDER_UNSET")
    monkeypatch.setenv("TOPVIEW3D_LIBRARY_DIR", str(tmp_path / "library"))
    code, body = run(capsys, "library", "import", box, "--name", "  ")
    assert (code, body["code"], body["details"]) == (2, "LIBRARY_NAME_INVALID", {"field": "name"})


def test_update_keeps_id(tmp_path, capsys, library):
    before = import_box(capsys, tmp_path)["model"]
    old = read_manifest(library)["assets"][0]
    code, body = run(capsys, "library", "update", "lib_wooden_box", "--name", "Crate", "--category", "Set pieces")
    assert code == 0 and (body["model"]["name"], body["model"]["category"]) == ("Crate", "Set pieces")
    new = read_manifest(library)["assets"][0]
    assert [new[k] for k in ("id", "key", "file", "sha256")] == [old[k] for k in ("id", "key", "file", "sha256")]
    assert new["key"] == before["key"]
    code, body = run(capsys, "library", "update", "lib_nope", "--name", "X")
    assert (code, body["code"], body["details"]) == (2, "LIBRARY_MODEL_NOT_FOUND", {"id": "lib_nope"})


def test_delete_refused_while_used(tmp_path, capsys, library, monkeypatch):
    monkeypatch.setenv("TOPVIEW3D_PROJECTS_DIR", str(tmp_path / "projects"))
    import_box(capsys, tmp_path)
    project = tmp_path / "projects" / "scene"
    init_project(project)
    place(capsys, tmp_path, project)
    manifest = (library / "manifest.json").read_bytes()
    code, body = run(capsys, "library", "delete", "lib_wooden_box")
    assert (code, body["code"]) == (1, "LIBRARY_MODEL_IN_USE")
    user = body["details"]["projects"][0]
    assert user["projectId"] == studio_project_id(project) and Path(user["root"]) == project
    assert user["nodes"] == ["crate"]
    assert (library / "manifest.json").read_bytes() == manifest and (library / "props" / "lib_wooden_box.glb").is_file()
    code, body = run(capsys, "node", "delete", project, "crate")
    assert code == 0, body
    code, body = run(capsys, "library", "delete", "lib_wooden_box")
    assert code == 0, body
    backup = Path(body["backup"])
    assert backup.parent == library / ".backup" and backup.name.startswith("lib_wooden_box-")
    assert {path.name for path in backup.iterdir()} == {"lib_wooden_box.glb", "lib_wooden_box.png", "entry.json"}
    assert not list((library / "props").iterdir()) and not list((library / "covers").iterdir())
    assert read_manifest(library)["assets"] == []
    assert "lib_wooden_box" not in {entry["id"] for entry in asset_catalog()}


def test_import_renders_a_cover(tmp_path, capsys, library, monkeypatch):
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    if not shutil.which("node") or not (runtime().builder_dist / "headless/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")
    reason = chromium_missing()
    if reason:
        pytest.skip(reason)
    code, body = run(capsys, "library", "import", tiny_glb(tmp_path / "box.glb"), "--name", "Plain Box")
    assert code == 0, body
    assert not [w for w in body["warnings"] if w.startswith("LIBRARY_COVER_SKIPPED")], body["warnings"]
    assert (library / "covers" / "lib_plain_box.png").read_bytes()[:8] == bytes.fromhex("89504e470d0a1a0a")
    assert body["model"]["fit"]["rule"] == "longest" and body["model"]["fit"]["sourceSize"] == [2.0, 1.0, 0.5]
