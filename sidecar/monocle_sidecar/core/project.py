"""A capture on disk: its ordered frames and its camera.

A capture folder holds ``frame_00000.png``, ``frame_00001.png``, ... and
optionally ``intrinsics.json`` with ``fx, fy, cx, cy`` in pixels and the
``width, height`` they were measured at. A turn-the-object capture also holds
``background_00000.png``, ... : the empty scene from the same still camera,
taken before the object went in, from which its masks are computed. This module is the only place that
knows that layout; every backend, stage, and tool lists frames and reads the
camera through it.

Webcams do not report their focal length, so most captures have no
``intrinsics.json``. Those get one fallback pinhole (60 degrees across the
image's longer side, centered principal point) everywhere, so the snapshot,
the live engine, and the pose stages agree on the same guess. The longer side,
because a lens's wide axis stays wide when the camera or phone is turned: a
portrait video is the same lens on its side, not a 92 degree tall view.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

from ..errors import NoFrames

FRAME_GLOB = "frame_*.png"
BACKGROUND_GLOB = "background_*.png"
INTRINSICS_FILE = "intrinsics.json"
FALLBACK_FOV_DEG = 60.0
_REQUIRED = ("fx", "fy", "cx", "cy")


def frame_name(index: int) -> str:
    """The file name of frame ``index``: ``frame_00042.png``."""
    return f"frame_{index:05d}.png"


def list_frames(frames_dir: Path | str) -> list[Path]:
    """The capture's frames in capture order. Empty if there are none."""
    return sorted(Path(frames_dir).glob(FRAME_GLOB))


def background_name(index: int) -> str:
    """The file name of empty-scene frame ``index``: ``background_00000.png``."""
    return f"background_{index:05d}.png"


def list_background(frames_dir: Path | str) -> list[Path]:
    """The capture's empty-scene frames in capture order. Empty if there are none."""
    return sorted(Path(frames_dir).glob(BACKGROUND_GLOB))


def read_intrinsics(frames_dir: Path | str) -> dict[str, float] | None:
    """The capture's ``intrinsics.json``, or None when it has none.

    Returns ``fx, fy, cx, cy`` and, when the file records them, ``width`` and
    ``height``. Raises ValueError for a file that exists but is unusable, so a
    broken calibration is reported instead of silently replaced by a guess.
    """
    path = Path(frames_dir) / INTRINSICS_FILE
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        intrinsics = {key: float(data[key]) for key in _REQUIRED}
        for key in ("width", "height"):
            if key in data:
                intrinsics[key] = float(data[key])
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise ValueError(f"{path} is not usable intrinsics: {error}") from error
    if intrinsics["fx"] <= 0 or intrinsics["fy"] <= 0:
        raise ValueError(f"{path} has a non-positive focal length")
    return intrinsics


def fallback_intrinsics(width: int, height: int, fov_deg: float = FALLBACK_FOV_DEG) -> dict[str, float]:
    """A pinhole with ``fov_deg`` across the image's longer side (the
    width of a landscape frame, the height of a portrait one) and a centered
    principal point."""
    focal = (max(width, height) / 2.0) / math.tan(math.radians(fov_deg) / 2.0)
    return {
        "fx": focal,
        "fy": focal,
        "cx": width / 2.0,
        "cy": height / 2.0,
        "width": float(width),
        "height": float(height),
    }


def intrinsics_for(frames_dir: Path | str, width: int, height: int) -> dict[str, float]:
    """Intrinsics for a ``width`` x ``height`` frame of this capture.

    Uses ``intrinsics.json`` when present, rescaled if it was measured at a
    different resolution, else the fallback pinhole. Always includes ``width``
    and ``height``.
    """
    stored = read_intrinsics(frames_dir)
    if stored is None:
        return fallback_intrinsics(width, height)
    sx = width / stored.get("width", width)
    sy = height / stored.get("height", height)
    return {
        "fx": stored["fx"] * sx,
        "fy": stored["fy"] * sy,
        "cx": stored["cx"] * sx,
        "cy": stored["cy"] * sy,
        "width": float(width),
        "height": float(height),
    }


def require_frames(frames_dir: Path | str) -> list[Path]:
    """The capture's frames; raises RuntimeError naming the folder when it has none."""
    frames = list_frames(frames_dir)
    if not frames:
        raise NoFrames(f"no frames found in {frames_dir} (expected {frame_name(0)} ...)")
    return frames
