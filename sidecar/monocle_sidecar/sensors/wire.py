"""The byte stream between the sensor helper and the sidecar.

Each message is a 4-byte kind, a little-endian uint32 payload length, and the
payload:

- ``META``: JSON describing the opened sensor (name, uri, width, height, k).
- ``DPTH``: one depth frame, a fixed header then ``width * height`` uint16
  millimetres.
- ``FAIL``: JSON ``{"message": ...}``; the helper exits after sending it.

Pure functions over bytes and file objects, so both ends are tested without a
process or a sensor.
"""

from __future__ import annotations

import json
import struct
from typing import Any, BinaryIO

import numpy as np

from .frames import DepthFrame

META = b"META"
DEPTH = b"DPTH"
FAIL = b"FAIL"
KINDS = (META, DEPTH, FAIL)

_PREFIX = struct.Struct("<4sI")
# index, device time (us), host wall time (s), width, height
_FRAME = struct.Struct("<IQdII")
# A VGA frame is 614400 bytes; anything far past that is a corrupt stream.
MAX_PAYLOAD = 64 * 1024 * 1024


class WireError(ValueError):
    """The stream does not hold a well-formed message."""


def encode(kind: bytes, payload: bytes) -> bytes:
    if kind not in KINDS:
        raise WireError(f"unknown message kind {kind!r}")
    return _PREFIX.pack(kind, len(payload)) + payload


def encode_json(kind: bytes, value: dict[str, Any]) -> bytes:
    return encode(kind, json.dumps(value).encode())


def encode_frame(frame: DepthFrame) -> bytes:
    depth = np.ascontiguousarray(frame.depth_mm, dtype="<u2")
    height, width = depth.shape
    header = _FRAME.pack(frame.index, frame.device_time_us, frame.host_time_s, width, height)
    return encode(DEPTH, header + depth.tobytes())


def decode_frame(payload: bytes) -> DepthFrame:
    if len(payload) < _FRAME.size:
        raise WireError("depth message shorter than its header")
    index, device_us, host_s, width, height = _FRAME.unpack_from(payload)
    pixels = payload[_FRAME.size :]
    if len(pixels) != width * height * 2:
        raise WireError(f"depth message has {len(pixels)} bytes for {width}x{height}")
    depth = np.frombuffer(pixels, dtype="<u2").reshape(height, width).astype(np.uint16)
    return DepthFrame(depth, device_us, host_s, index)


def read_message(stream: BinaryIO) -> tuple[bytes, bytes] | None:
    """The next ``(kind, payload)``, or None at a clean end of stream."""
    prefix = _read_exact(stream, _PREFIX.size, allow_eof=True)
    if prefix is None:
        return None
    kind, length = _PREFIX.unpack(prefix)
    if kind not in KINDS:
        raise WireError(f"unknown message kind {kind!r}")
    if length > MAX_PAYLOAD:
        raise WireError(f"message of {length} bytes is too large")
    payload = _read_exact(stream, length, allow_eof=False)
    assert payload is not None
    return kind, payload


def _read_exact(stream: BinaryIO, size: int, allow_eof: bool) -> bytes | None:
    chunks = []
    remaining = size
    while remaining:
        chunk = stream.read(remaining)
        if not chunk:
            if allow_eof and remaining == size:
                return None
            raise WireError("stream ended inside a message")
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)
