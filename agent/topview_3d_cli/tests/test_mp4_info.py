"""mp4_info: stdlib MP4 box reader (codec, size, timescale, frame count, seconds, tracks) on synthetic files."""
from __future__ import annotations

import struct
from pathlib import Path

import pytest

from topview_3d_cli.mp4_info import mp4_info


def box(kind: bytes, payload: bytes, *, large: bool = False) -> bytes:
    if large:
        return struct.pack(">I", 1) + kind + struct.pack(">Q", 16 + len(payload)) + payload
    return struct.pack(">I", 8 + len(payload)) + kind + payload


def full(kind: bytes, payload: bytes, version: int = 0) -> bytes:
    return box(kind, bytes([version, 0, 0, 0]) + payload)


def trak(handler: bytes, codec: bytes, *, width: int, height: int, timescale: int, duration: int,
         samples: int) -> bytes:
    matrix = struct.pack(">9I", 0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)
    tkhd = full(b"tkhd", struct.pack(">IIIII", 0, 0, 1, 0, duration) + b"\0" * 8 + struct.pack(">hhhH", 0, 0, 0, 0)
                + matrix + struct.pack(">II", width << 16, height << 16))
    mdhd = full(b"mdhd", struct.pack(">IIIIHH", 0, 0, timescale, duration, 0x55C4, 0))
    hdlr = full(b"hdlr", struct.pack(">I", 0) + handler + b"\0" * 12 + b"handler\0")
    stsd = full(b"stsd", struct.pack(">I", 1) + box(codec, b"\0" * 6 + struct.pack(">H", 1)))
    stsz = full(b"stsz", struct.pack(">II", 0, samples) + struct.pack(f">{samples}I", *([100] * samples)))
    stbl = box(b"stbl", stsd + stsz)
    minf = box(b"minf", stbl)
    return box(b"trak", tkhd + box(b"mdia", mdhd + hdlr + minf))


def build_mp4(path: Path, *, width: int = 1376, height: int = 768, frames: int = 158, fps: int = 24,
              audio_seconds: float | None = None, large: bool = False) -> Path:
    """A minimal MP4 the reader understands: ftyp, mdat, moov with one avc1 video track (``frames`` samples at
    ``fps``, timescale fps*1000) and optionally an mp4a sound track."""
    timescale = fps * 1000
    tracks = trak(b"vide", b"avc1", width=width, height=height, timescale=timescale,
                  duration=frames * 1000, samples=frames)
    if audio_seconds is not None:
        tracks += trak(b"soun", b"mp4a", width=0, height=0, timescale=48000,
                       duration=int(audio_seconds * 48000), samples=int(audio_seconds * 48000 / 1024))
    mvhd = full(b"mvhd", struct.pack(">IIII", 0, 0, 1000, frames * 1000 // fps) + b"\0" * 80)
    data = (box(b"ftyp", b"isom" + struct.pack(">I", 0x200) + b"isomavc1") + box(b"mdat", b"\0" * 64, large=large)
            + box(b"moov", mvhd + tracks, large=large))
    path.write_bytes(data)
    return path


def test_video_track_codec_size_frames_and_seconds(tmp_path):
    info = mp4_info(build_mp4(tmp_path / "a.mp4"))
    assert info["codec"] == "avc1"
    assert (info["width"], info["height"]) == (1376, 768)
    assert info["timescale"] == 24000 and info["frames"] == 158
    assert info["seconds"] == pytest.approx(158 / 24)
    assert [track["kind"] for track in info["tracks"]] == ["video"]


def test_sound_track_is_listed_and_frames_stay_video(tmp_path):
    info = mp4_info(build_mp4(tmp_path / "b.mp4", frames=360, width=1366, audio_seconds=15.0))
    assert info["frames"] == 360 and (info["width"], info["height"]) == (1366, 768)
    video, sound = info["tracks"]
    assert (video["kind"], video["codec"]) == ("video", "avc1")
    assert (sound["kind"], sound["codec"]) == ("audio", "mp4a")
    assert sound["seconds"] == pytest.approx(15.0) and sound["timescale"] == 48000
    assert info["seconds"] == pytest.approx(15.0)


def test_64_bit_box_sizes(tmp_path):
    info = mp4_info(build_mp4(tmp_path / "c.mp4", frames=90, large=True))
    assert info["frames"] == 90 and info["codec"] == "avc1"


def test_truncated_file_is_a_value_error(tmp_path):
    data = build_mp4(tmp_path / "d.mp4").read_bytes()
    (tmp_path / "e.mp4").write_bytes(data[:-40])
    with pytest.raises(ValueError, match="truncated"):
        mp4_info(tmp_path / "e.mp4")


def test_no_video_track_is_a_value_error(tmp_path):
    (tmp_path / "f.mp4").write_bytes(box(b"ftyp", b"isom\0\0\0\0") + box(b"mdat", b""))
    with pytest.raises(ValueError, match="moov"):
        mp4_info(tmp_path / "f.mp4")
