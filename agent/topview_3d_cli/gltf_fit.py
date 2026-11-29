"""glTF 2.0 reading, bounds and the library fit (contract: docs/topview-3d-cli.md "Model library")."""
from __future__ import annotations

import json
import math
import struct
from pathlib import Path
from typing import Any

from topview_3d_cli.local_errors import LocalProjectError

FIT_NODE = "topview_fit"
ALLOWED_REQUIRED = ("KHR_draco_mesh_compression", "KHR_mesh_quantization", "KHR_texture_transform")
JSON_CHUNK = 0x4E4F534A
BIN_CHUNK = 0x004E4942
# componentType -> divisor of a normalized integer accessor (glTF 2.0 3.11, KHR_mesh_quantization)
NORMALIZED = {5120: 127.0, 5121: 255.0, 5122: 32767.0, 5123: 65535.0}
Matrix = list[list[float]]


def _refuse(reason: str, message: str) -> LocalProjectError:
    return LocalProjectError("ASSET_IMPORT_INVALID", message, details={"reason": reason})


def read_model(path: str | Path) -> tuple[dict[str, Any], bytes | None, str]:
    """``(gltf JSON, BIN chunk or None, "glb" | "gltf")``; anything that is not glTF 2.0 is refused."""
    path = Path(path)
    suffix = path.suffix.lower()
    if suffix not in (".glb", ".gltf"):
        raise _refuse("extension", f"{path.name}: models must be .glb or .gltf")
    data = path.read_bytes()
    if suffix == ".gltf":
        try:
            gltf = json.loads(data.decode("utf-8-sig"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise _refuse("not-gltf2", f"{path.name} is not glTF JSON ({exc})") from exc
        bin_chunk, kind = None, "gltf"
    else:
        try:
            magic, version, length = struct.unpack_from("<4sII", data, 0)
            if magic != b"glTF" or version != 2 or length > len(data):
                raise ValueError("bad header")
            json_length, json_type = struct.unpack_from("<II", data, 12)
            if json_type != JSON_CHUNK:
                raise ValueError("first chunk is not JSON")
            gltf = json.loads(data[20:20 + json_length].decode("utf-8"))
            offset, bin_chunk = 20 + json_length, None
            while offset + 8 <= length:
                chunk_length, chunk_type = struct.unpack_from("<II", data, offset)
                if chunk_type == BIN_CHUNK and bin_chunk is None:
                    bin_chunk = data[offset + 8:offset + 8 + chunk_length]
                offset += 8 + chunk_length
        except (struct.error, ValueError, UnicodeDecodeError) as exc:
            raise _refuse("not-gltf2", f"{path.name} is not a glTF 2.0 binary ({exc})") from exc
        kind = "glb"
    if not isinstance(gltf, dict) or not str((gltf.get("asset") or {}).get("version", "")).startswith("2"):
        raise _refuse("not-gltf2", f"{path.name} is not glTF 2.0")
    return gltf, bin_chunk, kind


def check_supported(gltf: dict[str, Any], kind: str) -> None:
    """Refuse files the Studio loader cannot open from one copied file."""
    for name in gltf.get("extensionsRequired") or []:
        if name not in ALLOWED_REQUIRED and not str(name).startswith("KHR_materials_"):
            raise _refuse("unsupported-extension", f"the model requires {name}, which Topview cannot decode")
    for field in ("buffers", "images"):
        for item in gltf.get(field) or []:
            uri = item.get("uri") if isinstance(item, dict) else None
            if isinstance(uri, str) and not uri.startswith("data:"):
                raise _refuse("external-uri", f"the {kind} file uses the separate file {uri!r}; save it as a "
                                              "single GLB")


def is_skinned(gltf: dict[str, Any]) -> bool:
    return bool(gltf.get("skins"))


def _multiply(a: Matrix, b: Matrix) -> Matrix:
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def _local(node: dict[str, Any]) -> Matrix:
    if isinstance(node.get("matrix"), list) and len(node["matrix"]) == 16:
        m = [float(v) for v in node["matrix"]]  # column-major
        return [[m[c * 4 + r] for c in range(4)] for r in range(4)]
    tx, ty, tz = (float(v) for v in node.get("translation") or (0, 0, 0))
    x, y, z, w = (float(v) for v in node.get("rotation") or (0, 0, 0, 1))
    sx, sy, sz = (float(v) for v in node.get("scale") or (1, 1, 1))
    rotation = [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]
    return [[rotation[r][0] * sx, rotation[r][1] * sy, rotation[r][2] * sz, (tx, ty, tz)[r]] for r in range(3)] + [
        [0.0, 0.0, 0.0, 1.0]]


def _roots(gltf: dict[str, Any]) -> list[int]:
    scenes = gltf.get("scenes") or []
    if scenes:
        return list(scenes[gltf.get("scene", 0)].get("nodes") or [])
    children = {child for node in gltf.get("nodes") or [] for child in node.get("children") or []}
    return [index for index in range(len(gltf.get("nodes") or [])) if index not in children]


def _corners(gltf: dict[str, Any], mesh_index: int) -> list[tuple[float, float, float]]:
    corners = []
    for primitive in (gltf.get("meshes") or [])[mesh_index].get("primitives") or []:
        index = (primitive.get("attributes") or {}).get("POSITION")
        if index is None:
            continue
        accessor = (gltf.get("accessors") or [])[index]
        low, high = accessor.get("min"), accessor.get("max")
        if not (isinstance(low, list) and isinstance(high, list) and len(low) >= 3 and len(high) >= 3):
            continue
        divisor = NORMALIZED.get(accessor.get("componentType")) if accessor.get("normalized") else None
        if divisor:
            low = [max(v / divisor, -1.0) for v in low]
            high = [max(v / divisor, -1.0) for v in high]
        corners += [(x, y, z) for x in (low[0], high[0]) for y in (low[1], high[1]) for z in (low[2], high[2])]
    return corners


def model_bounds(gltf: dict[str, Any]) -> tuple[list[float], list[float]]:
    """World AABB of the default scene from each primitive's POSITION min/max (8 corners, node transforms)."""
    nodes = gltf.get("nodes") or []
    low, high = [math.inf] * 3, [-math.inf] * 3
    stack: list[tuple[int, Matrix, int]] = [(index, [[float(r == c) for c in range(4)] for r in range(4)], 0)
                                            for index in _roots(gltf)]
    while stack:
        index, parent, depth = stack.pop()
        if depth > 256 or not 0 <= index < len(nodes):
            continue
        node = nodes[index]
        world = _multiply(parent, _local(node))
        if node.get("mesh") is not None:
            for x, y, z in _corners(gltf, node["mesh"]):
                point = [world[r][0] * x + world[r][1] * y + world[r][2] * z + world[r][3] for r in range(3)]
                low = [min(a, b) for a, b in zip(low, point)]
                high = [max(a, b) for a, b in zip(high, point)]
        stack += [(child, world, depth + 1) for child in node.get("children") or []]
    if not all(math.isfinite(v) for v in low + high) or max(h - l for l, h in zip(low, high)) <= 0:
        raise _refuse("empty-bounds", "the model has no measurable geometry (no POSITION min/max)")
    return low, high


def bake_fit(gltf: dict[str, Any], *, target: float,
             bounds: tuple[list[float], list[float]] | None = None) -> dict[str, Any]:
    """Append a ``topview_fit`` root: longest side = ``target`` metres, bottom centre on the origin (D-09).

    ``bounds`` (min, max) replaces the accessor walk, e.g. the headless probe's Box3 for a skinned model.
    """
    low, high = bounds if bounds is not None else model_bounds(gltf)
    source = [h - l for l, h in zip(low, high)]
    scale = target / max(source)
    translation = [-scale * (low[0] + high[0]) / 2, -scale * low[1], -scale * (low[2] + high[2]) / 2]
    nodes = gltf.setdefault("nodes", [])
    nodes.append({"name": FIT_NODE, "scale": [scale] * 3, "translation": translation, "children": _roots(gltf)})
    if not gltf.get("scenes"):
        gltf["scenes"], gltf["scene"] = [{}], 0
    gltf["scenes"][gltf.get("scene", 0)]["nodes"] = [len(nodes) - 1]
    return {"rule": "longest", "target": target, "scale": round(scale, 9),
            "sourceSize": [round(v, 6) for v in source], "size": [round(v * scale, 6) for v in source]}


def write_model(path: str | Path, gltf: dict[str, Any], bin_chunk: bytes | None, kind: str) -> None:
    """Write GLB (JSON padded with spaces, BIN with zeros, header length rewritten) or plain glTF JSON."""
    text = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if kind == "gltf":
        Path(path).write_bytes(text)
        return
    text += b" " * (-len(text) % 4)
    body = struct.pack("<II", len(text), JSON_CHUNK) + text
    if bin_chunk is not None:
        padded = bin_chunk + b"\0" * (-len(bin_chunk) % 4)
        body += struct.pack("<II", len(padded), BIN_CHUNK) + padded
    Path(path).write_bytes(struct.pack("<4sII", b"glTF", 2, 12 + len(body)) + body)
