"""Stdlib MP4 box reader: codec, size, timescale and frame count of the video track (no ffmpeg, no PyAV)."""
from __future__ import annotations

import struct
from collections.abc import Iterator
from pathlib import Path
from typing import Any

CONTAINERS = (b"trak", b"mdia", b"minf", b"stbl")
KINDS = {"vide": "video", "soun": "audio"}


def _boxes(data: bytes, start: int, end: int) -> Iterator[tuple[bytes, int, int]]:
    """(type, payload start, box end) of each box in ``data[start:end]``; size 1 = 64-bit size, 0 = to the end."""
    offset = start
    while offset < end:
        if end - offset < 8:
            raise ValueError(f"truncated MP4: box header at byte {offset}")
        size, kind = struct.unpack_from(">I4s", data, offset)
        header = 8
        if size == 1:
            if end - offset < 16:
                raise ValueError(f"truncated MP4: 64-bit box header at byte {offset}")
            size = struct.unpack_from(">Q", data, offset + 8)[0]
            header = 16
        elif size == 0:
            size = end - offset
        if size < header or offset + size > end:
            raise ValueError(f"truncated MP4: box {kind.decode('latin-1')!r} at byte {offset} needs {size} bytes")
        yield kind, offset + header, offset + size
        offset += size


def _child(data: bytes, start: int, end: int, kind: bytes) -> tuple[int, int] | None:
    return next(((s, e) for k, s, e in _boxes(data, start, end) if k == kind), None)


def _find(data: bytes, start: int, end: int, path: tuple[bytes, ...]) -> tuple[int, int] | None:
    span: tuple[int, int] | None = (start, end)
    for kind in path:
        span = _child(data, span[0], span[1], kind)
        if span is None:
            return None
    return span


def _need(data: bytes, start: int, end: int, size: int, kind: str) -> None:
    if end - start < size:
        raise ValueError(f"truncated MP4: {kind} box is {end - start} bytes")


def _track(data: bytes, start: int, end: int) -> dict[str, Any]:
    track: dict[str, Any] = {"kind": None, "codec": None, "width": 0, "height": 0, "timescale": 0, "duration": 0,
                             "seconds": 0.0, "samples": 0}
    tkhd = _child(data, start, end, b"tkhd")
    if tkhd:
        s, e = tkhd
        at = 88 if data[s] == 1 else 76
        _need(data, s, e, at + 8, "tkhd")
        width, height = struct.unpack_from(">II", data, s + at)
        track["width"], track["height"] = round(width / 65536), round(height / 65536)
    mdhd = _find(data, start, end, (b"mdia", b"mdhd"))
    if mdhd:
        s, e = mdhd
        if data[s] == 1:
            _need(data, s, e, 32, "mdhd")
            timescale, duration = struct.unpack_from(">IQ", data, s + 20)
        else:
            _need(data, s, e, 20, "mdhd")
            timescale, duration = struct.unpack_from(">II", data, s + 12)
        track["timescale"], track["duration"] = timescale, duration
        track["seconds"] = duration / timescale if timescale else 0.0
    hdlr = _find(data, start, end, (b"mdia", b"hdlr"))
    if hdlr:
        _need(data, *hdlr, 12, "hdlr")
        handler = data[hdlr[0] + 8:hdlr[0] + 12].decode("latin-1")
        track["kind"] = KINDS.get(handler, handler)
    stbl = _find(data, start, end, (b"mdia", b"minf", b"stbl"))
    if stbl:
        stsd = _child(data, *stbl, b"stsd")
        if stsd:
            _need(data, *stsd, 16, "stsd")
            track["codec"] = data[stsd[0] + 12:stsd[0] + 16].decode("latin-1")
        sizes = _child(data, *stbl, b"stsz") or _child(data, *stbl, b"stz2")
        if sizes:
            _need(data, *sizes, 12, "stsz")
            track["samples"] = struct.unpack_from(">I", data, sizes[0] + 8)[0]
    return track


def _moov(path: Path) -> bytes:
    """The payload of the top-level moov box (other top-level boxes are skipped without reading them)."""
    with path.open("rb") as stream:
        stream.seek(0, 2)
        total = stream.tell()
        offset = 0
        while offset < total:
            stream.seek(offset)
            header = stream.read(16)
            if len(header) < 8:
                raise ValueError(f"truncated MP4: box header at byte {offset}")
            size, kind = struct.unpack_from(">I4s", header)
            length = 8
            if size == 1:
                if len(header) < 16:
                    raise ValueError(f"truncated MP4: 64-bit box header at byte {offset}")
                size, length = struct.unpack_from(">Q", header, 8)[0], 16
            elif size == 0:
                size = total - offset
            if size < length or offset + size > total:
                raise ValueError(f"truncated MP4: box {kind.decode('latin-1')!r} at byte {offset} needs {size} bytes")
            if kind == b"moov":
                stream.seek(offset + length)
                return stream.read(size - length)
            offset += size
    raise ValueError("not an MP4 movie: no moov box")


def mp4_info(path: Path) -> dict[str, Any]:
    """``{codec, width, height, timescale, frames, seconds, tracks}``; frames = video track sample count, seconds =
    its media duration / timescale (edit lists ignored). Raises ValueError on a truncated file or no video track."""
    moov = _moov(Path(path))
    tracks = [_track(moov, s, e) for kind, s, e in _boxes(moov, 0, len(moov)) if kind == b"trak"]
    video = next((track for track in tracks if track["kind"] == "video"), None)
    if video is None:
        raise ValueError("not an MP4 movie: no video track in moov")
    return {"codec": video["codec"], "width": video["width"], "height": video["height"],
            "timescale": video["timescale"], "frames": video["samples"], "seconds": video["seconds"],
            "tracks": tracks}
