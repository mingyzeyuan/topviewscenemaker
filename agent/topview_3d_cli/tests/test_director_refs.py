"""director ref / ref-remove (D-09): images are copied into the project by content hash and bound on characters,
props or the scene through the one staged director write; bindings survive moved sources, Studio saves and show
lists unused files."""
from __future__ import annotations

import copy
import hashlib
import json
import re
import shutil
import struct
import zlib
from pathlib import Path

import pytest

from topview_3d_cli import local_cli
from topview_3d_cli.local_project import adopt_edit, init_project, open_project
from topview_3d_cli.runtime import runtime
from topview_3d_cli.tests.test_local_cli import state_bytes

FIXTURES = Path(__file__).resolve().parents[1] / "contracts" / "director-v1" / "fixtures"
REF_NAME = re.compile(r"^ref_[0-9a-f]{12}\.(png|jpg|webp)$")
LIU = "a stocky bald man in a grey robe"
TAVERN = "a dim wooden tavern interior"


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    monkeypatch.delenv("TOPVIEW3D_BUILTIN_ASSETS", raising=False)
    if not shutil.which("node") or not (runtime().builder_dist / "evaluate/index.mjs").is_file():
        pytest.skip("needs node and a built editor/packages/builder")


@pytest.fixture
def scene(tmp_path):
    """A project holding the shared Phase 2 fixture (铁头刘 char_liu, 掌柜 char_zhang, 主相机 camera_1)."""
    root = tmp_path / "scene"
    init_project(root)
    adopt_edit(root, {"document": json.loads((FIXTURES / "director-scene.json").read_text(encoding="utf-8"))})
    return root


def run(capsys, *argv):
    code = local_cli.main([str(item) for item in argv])
    captured = capsys.readouterr()
    return code, json.loads(captured.out or captured.err)


def png(path: Path, rgb: tuple[int, int, int] = (200, 40, 40), size: int = 8) -> Path:
    """A valid size x size RGB PNG built with zlib + struct."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + bytes(rgb) * size for _ in range(size))
    body = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))
    path.write_bytes(body)
    return path


def jpeg(path: Path) -> Path:
    path.write_bytes(b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9")
    return path


def webp(path: Path) -> Path:
    payload = b"WEBP" + b"VP8L" + struct.pack("<I", 5) + b"\x2f\x00\x00\x00\x00" + b"\x00"
    path.write_bytes(b"RIFF" + struct.pack("<I", len(payload)) + payload)
    return path


def ref_id(path: Path) -> str:
    return "ref_" + hashlib.sha256(path.read_bytes()).hexdigest()[:12]


def references(root: Path) -> Path:
    return root / ".topview-3d" / "references"


def stored_files(root: Path) -> list[str]:
    folder = references(root)
    return sorted(p.name for p in folder.iterdir()) if folder.is_dir() else []


def document(root: Path) -> dict:
    return open_project(root).store.assemble()["document"]


def node(root: Path, node_id: str) -> dict | None:
    return next((n for n in document(root)["content"]["nodes"] if n["id"] == node_id), None)


def scene_refs(root: Path) -> list[dict]:
    return (document(root)["content"].get("director") or {}).get("references") or []


def show(capsys, root: Path) -> dict:
    code, body = run(capsys, "director", "show", root)
    assert code == 0, body
    return body["references"]


def bind_liu(capsys, root: Path, image: Path, description: str = LIU):
    return run(capsys, "director", "ref", root, "--node", "铁头刘", "--image", image, "--description", description)


def test_bind_copies_by_content_hash_and_binds_the_node(capsys, scene, tmp_path):
    image = png(tmp_path / "liu source.png")
    code, body = bind_liu(capsys, scene, image)
    assert code == 0, body
    rid = ref_id(image)
    reference = {"id": rid, "file": f"{rid}.png", "description": LIU}
    assert body["operationCount"] == 1
    assert body["reference"]["id"] == rid and body["reference"]["copied"] is True
    assert body["written"] == ["char_liu"]
    copied = references(scene) / f"{rid}.png"
    assert REF_NAME.match(copied.name) and copied.read_bytes() == image.read_bytes()

    code, read = run(capsys, "document", "get", scene)
    assert code == 0, read
    liu = next(n for n in read["document"]["content"]["nodes"] if n["id"] == "char_liu")
    assert liu["director"]["reference"] == reference

    code, again = bind_liu(capsys, scene, image)
    assert code == 0, again
    assert again["operationCount"] == 0 and again["reference"]["copied"] is False
    assert stored_files(scene) == [f"{rid}.png"]


def test_bind_survives_moved_source(capsys, scene, tmp_path):
    image = png(tmp_path / "liu.png")
    rid = ref_id(image)
    assert bind_liu(capsys, scene, image)[0] == 0
    image.unlink()
    listed = show(capsys, scene)
    assert listed["bindings"] == [{"id": rid, "file": f"{rid}.png", "description": LIU,
                                   "bind": {"type": "character", "nodeId": "char_liu", "nodeName": "铁头刘"}}]
    assert listed["missingFiles"] == [] and listed["unusedFiles"] == []


def test_bind_accepts_jpeg_and_webp_magic(capsys, scene, tmp_path):
    code, body = bind_liu(capsys, scene, jpeg(tmp_path / "a.jpeg"))
    assert code == 0, body
    assert body["reference"]["file"].endswith(".jpg")
    code, body = run(capsys, "director", "ref", scene, "--node", "掌柜", "--image", webp(tmp_path / "b.webp"),
                     "--description", "an old innkeeper")
    assert code == 0, body
    assert body["reference"]["file"].endswith(".webp")
    assert node(scene, "char_zhang")["director"]["reference"]["file"] == body["reference"]["file"]
    assert all(REF_NAME.match(name) for name in stored_files(scene))


@pytest.mark.parametrize("kind", ["text", "missing", "too-large"])
def test_bind_refuses_invalid_images_and_writes_nothing(capsys, scene, tmp_path, kind):
    if kind == "text":
        image = tmp_path / "notes.png"
        image.write_text("not an image", encoding="utf-8")
    elif kind == "missing":
        image = tmp_path / "gone.png"
    else:
        image = tmp_path / "huge.png"
        with image.open("wb") as stream:
            stream.write(b"\x89PNG\r\n\x1a\n")
            stream.truncate(25 * 1024 * 1024 + 1)
    before = state_bytes(scene)
    code, body = bind_liu(capsys, scene, image)
    assert (code, body["code"]) == (2, "DIRECTOR_REF_IMAGE_INVALID"), body
    assert body["details"]["path"] == str(image) and body["details"]["reason"]
    assert state_bytes(scene) == before
    assert stored_files(scene) == []


def test_bind_25_mb_exactly_is_accepted(capsys, scene, tmp_path):
    image = tmp_path / "limit.png"
    with image.open("wb") as stream:
        stream.write(b"\x89PNG\r\n\x1a\n")
        stream.truncate(25 * 1024 * 1024)
    code, body = bind_liu(capsys, scene, image)
    assert code == 0, body


def test_scene_refs_add_dedupe_and_remove(capsys, scene, tmp_path):
    first, second = png(tmp_path / "tavern.png", (90, 60, 30)), png(tmp_path / "street.png", (30, 60, 90))
    for image, text in ((first, TAVERN), (second, "a rainy street outside")):
        code, body = run(capsys, "director", "ref", scene, "--scene", "--image", image, "--description", text)
        assert code == 0, body
    assert [r["id"] for r in scene_refs(scene)] == [ref_id(first), ref_id(second)]

    code, body = run(capsys, "director", "ref", scene, "--scene", "--image", first, "--description", TAVERN)
    assert code == 0 and body["operationCount"] == 0, body
    assert len(scene_refs(scene)) == 2

    code, body = run(capsys, "director", "ref-remove", scene, "--scene", "--id", ref_id(first))
    assert code == 0, body
    assert [r["id"] for r in scene_refs(scene)] == [ref_id(second)]
    listed = show(capsys, scene)
    assert [b["bind"]["type"] for b in listed["bindings"]] == ["scene"]
    assert listed["unusedFiles"] == [f"{ref_id(first)}.png"]

    code, body = run(capsys, "director", "ref-remove", scene, "--scene", "--id", ref_id(first))
    assert (code, body["code"]) == (2, "DIRECTOR_REF_NOT_FOUND"), body


def test_ref_remove_the_only_scene_reference_reaches_the_store(capsys, scene, tmp_path):
    image = png(tmp_path / "tavern.png")
    code, body = run(capsys, "director", "ref", scene, "--scene", "--image", image, "--description", TAVERN)
    assert code == 0, body
    code, body = run(capsys, "director", "ref-remove", scene, "--scene", "--id", ref_id(image))
    assert code == 0 and body["operationCount"] == 1, body
    assert scene_refs(scene) == []
    listed = show(capsys, scene)
    assert [b for b in listed["bindings"] if b["bind"]["type"] == "scene"] == []
    assert listed["unusedFiles"] == [f"{ref_id(image)}.png"]


def test_refusals_camera_unknown_node_missing_binding_and_usage(capsys, scene, tmp_path):
    image = png(tmp_path / "x.png")
    before = state_bytes(scene)
    code, body = run(capsys, "director", "ref", scene, "--node", "主相机", "--image", image, "--description", "x")
    assert (code, body["code"]) == (2, "DIRECTOR_EDIT_INVALID"), body
    code, body = run(capsys, "director", "ref", scene, "--node", "路人", "--image", image, "--description", "x")
    assert (code, body["code"]) == (2, "DIRECTOR_TARGET_NOT_FOUND"), body
    code, body = run(capsys, "director", "ref-remove", scene, "--node", "掌柜")
    assert (code, body["code"]) == (2, "DIRECTOR_REF_NOT_FOUND"), body
    code, body = run(capsys, "director", "ref", scene, "--node", "铁头刘", "--scene", "--image", image,
                     "--description", "x")
    assert (code, body["code"]) == (2, "USAGE_INVALID"), body
    code, body = run(capsys, "director", "ref", scene, "--node", "铁头刘", "--image", image,
                     "--description", "two\nlines")
    assert (code, body["code"]) == (2, "DIRECTOR_EDIT_INVALID"), body
    assert state_bytes(scene) == before
    # the copy made before the refused writes is kept and reported as unused
    assert show(capsys, scene)["unusedFiles"] == [f"{ref_id(image)}.png"]


def test_rebind_with_another_image_lists_the_old_file_unused(capsys, scene, tmp_path):
    old, new = png(tmp_path / "old.png", (10, 10, 10)), png(tmp_path / "new.png", (250, 250, 250))
    assert bind_liu(capsys, scene, old)[0] == 0
    code, body = bind_liu(capsys, scene, new, "the same man, now in a red robe")
    assert code == 0 and body["operationCount"] == 1, body
    assert node(scene, "char_liu")["director"]["reference"]["id"] == ref_id(new) != ref_id(old)
    listed = show(capsys, scene)
    assert [b["id"] for b in listed["bindings"]] == [ref_id(new)]
    assert listed["unusedFiles"] == [f"{ref_id(old)}.png"]


def test_ref_remove_node_keeps_the_file(capsys, scene, tmp_path):
    image = png(tmp_path / "liu.png")
    assert bind_liu(capsys, scene, image)[0] == 0
    code, body = run(capsys, "director", "ref-remove", scene, "--node", "铁头刘")
    assert code == 0 and body["operationCount"] == 1, body
    assert "director" not in node(scene, "char_liu")
    assert show(capsys, scene)["unusedFiles"] == [f"{ref_id(image)}.png"]


def test_delete_cascade_removes_the_binding_with_the_node(capsys, scene, tmp_path):
    image = png(tmp_path / "liu.png")
    assert bind_liu(capsys, scene, image)[0] == 0
    code, body = run(capsys, "node", "delete", scene, "char_liu")
    assert code == 0, body
    assert node(scene, "char_liu") is None
    assert (references(scene) / f"{ref_id(image)}.png").is_file()
    listed = show(capsys, scene)
    assert listed["bindings"] == [] and listed["unusedFiles"] == [f"{ref_id(image)}.png"]


def test_studio_save_keeps_the_binding(capsys, scene, tmp_path):
    image = png(tmp_path / "liu.png")
    assert bind_liu(capsys, scene, image)[0] == 0
    assert run(capsys, "director", "ref", scene, "--scene", "--image", jpeg(tmp_path / "t.jpg"),
               "--description", TAVERN)[0] == 0
    code, read = run(capsys, "document", "get", scene)
    assert code == 0, read
    bound = copy.deepcopy(node(scene, "char_liu")["director"])
    scene_director = copy.deepcopy(document(scene)["content"]["director"])

    studio = copy.deepcopy(read["document"])  # an unrelated Studio edit: 掌柜 moves
    next(n for n in studio["content"]["nodes"] if n["id"] == "char_zhang")["transform"]["position"]["x"] = 2.25
    adopted = adopt_edit(scene, {"document": studio, "fcurves": read["fcurves"],
                                 "base": {"document": read["document"], "fcurves": read["fcurves"]},
                                 "baseSequence": read["sceneSequence"]})
    assert adopted["adopted"] is True
    assert node(scene, "char_zhang")["transform"]["position"]["x"] == 2.25
    assert node(scene, "char_liu")["director"] == bound
    assert document(scene)["content"]["director"] == scene_director
    assert json.dumps(node(scene, "char_liu")["director"], ensure_ascii=False, sort_keys=True) == \
        json.dumps(bound, ensure_ascii=False, sort_keys=True)


def test_dry_run_writes_and_copies_nothing(capsys, scene, tmp_path):
    image = png(tmp_path / "liu.png")
    before = state_bytes(scene)
    code, body = run(capsys, "director", "ref", scene, "--node", "铁头刘", "--image", image, "--description", LIU,
                     "--dry-run")
    assert code == 0, body
    assert body["dryRun"] is True and body["operationCount"] == 1
    assert body["reference"]["copied"] is False
    assert state_bytes(scene) == before
    assert stored_files(scene) == []


def test_ref_from_inbox(capsys, scene, tmp_path, monkeypatch):
    inbox = tmp_path / "in"
    inbox.mkdir()
    image = png(inbox / "a.png")
    monkeypatch.setenv("TOPVIEW3D_INBOX_DIR", str(inbox))
    code, body = bind_liu(capsys, scene, "a.png")
    assert code == 0, body
    assert body["reference"]["source"] == "inbox" and image.is_file()
    assert (references(scene) / body["reference"]["file"]).read_bytes() == image.read_bytes()
    code, body = bind_liu(capsys, scene, png(tmp_path / "b.png", (1, 2, 3)))
    assert code == 0 and body["reference"]["source"] == "path"
