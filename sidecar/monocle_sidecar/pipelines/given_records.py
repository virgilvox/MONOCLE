"""The records the app stages beside a surface it fused (see given_mesh.py).

- ``depth-turntable.json``: the depth camera on the Ciclop's turntable. Each
  stop's pose is its motor angle about the calibrated axis, and only what
  stood over the platform was fused.
- ``depth-handheld.json``: the depth camera held in the hand. Each frame's
  pose is where markerless tracking placed it, or null where it could not;
  the first frame's camera is the scan frame. The preset says what was
  scanned: an object or a person stands on something finishing cuts away, a
  room is kept whole.

Both give poses from camera to the scan frame, row-major 4x4, in metres.
Each reader checks what the engine uses and says what finishing needs.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from ..errors import InvalidParams

TURNTABLE_RECORD_FILE = "depth-turntable.json"
HANDHELD_RECORD_FILE = "depth-handheld.json"
RECORD_VERSION = 1
HANDHELD_PRESETS = ("object", "person", "room")
# A turntable stop whose median frame read less than this share of the image
# is worth a warning: the object was out of range or the sensor was covered.
LOW_VALID_SHARE = 0.05
# A hand-held scan that could not place more than this share of its frames
# is worth a warning: whatever was seen only then is missing.
UNPLACED_WARNING_SHARE = 0.1
# Warning codes (ScanWarning in @monoclejs/protocol); the app words them.
DIM_STOPS = "dim-stops"
TRACKING_LOST = "tracking-lost"


@dataclass(frozen=True)
class GivenRecord:
    """What finishing needs to know about a surface fused in the app."""

    file: str
    #: Camera to scan frame, per stop or placed frame.
    poses: dict[int, np.ndarray]
    #: Finishing must keep the surface whole: the turntable fused only the
    #: object, and a room scan keeps everything.
    isolated: bool
    #: Why the result may disappoint, in the user's words.
    warnings: list[str] = field(default_factory=list)
    #: What to say when the fused surface turns out empty.
    empty_message: str = "the app fused no surface."
    #: Up in the scan frame when the record knows it (a turntable's axis).
    up: np.ndarray | None = None


def record_path(frames_dir: Path | str) -> Path:
    """The record beside the fused mesh; the newer one if, oddly, both are there."""
    folder = Path(frames_dir)
    found = [folder / name for name in (TURNTABLE_RECORD_FILE, HANDHELD_RECORD_FILE)]
    found = [path for path in found if path.is_file()]
    if not found:
        raise InvalidParams(
            f"the fused mesh has no record beside it ({TURNTABLE_RECORD_FILE} or {HANDHELD_RECORD_FILE})"
        )
    return max(found, key=lambda path: path.stat().st_mtime_ns)


def read_given_record(frames_dir: Path | str) -> GivenRecord:
    path = record_path(frames_dir)
    if path.name == HANDHELD_RECORD_FILE:
        return _handheld(path)
    return _turntable(path)


def _turntable(path: Path) -> GivenRecord:
    record = _load(path)
    stops = record.get("stops")
    if not isinstance(stops, list) or not stops:
        raise InvalidParams(f"{path.name} lists no stops")
    poses: dict[int, np.ndarray] = {}
    for index, stop in enumerate(stops):
        pose = _pose(stop.get("pose") if isinstance(stop, dict) else None)
        if pose is None:
            raise InvalidParams(f"{path.name} has a stop without a 4x4 pose")
        poses[index] = pose
    dim = [stop for stop in stops if float(stop.get("valid", 1.0)) < LOW_VALID_SHARE]
    warnings = [DIM_STOPS] if dim else []
    return GivenRecord(
        file=path.name,
        poses=poses,
        isolated=True,
        warnings=warnings,
        up=_axis_up(record.get("axis"), path.name),
        empty_message=(
            "the depth camera fused no surface over the platform. Check that the object stands "
            "near the middle of the platform, in the depth camera's view, at least 0.6 m away."
        ),
    )


def _axis_up(axis: Any, name: str) -> np.ndarray | None:
    """The turntable axis's direction: up out of the platter, in the camera
    frame at angle 0, which is the scan frame. None for a record without one."""
    if axis is None:
        return None
    direction = axis.get("axis") if isinstance(axis, dict) else None
    try:
        up = np.asarray(direction, dtype=np.float64)
    except (TypeError, ValueError):
        up = np.zeros(0)
    if up.shape != (3,) or not np.all(np.isfinite(up)) or np.linalg.norm(up) < 1e-9:
        raise InvalidParams(f"{name} has an axis without a direction")
    return up / np.linalg.norm(up)


def _handheld(path: Path) -> GivenRecord:
    record = _load(path)
    preset = record.get("preset")
    if preset not in HANDHELD_PRESETS:
        raise InvalidParams(f"{path.name} names no scan preset ({', '.join(HANDHELD_PRESETS)})")
    frames = record.get("frames")
    if not isinstance(frames, list) or not frames:
        raise InvalidParams(f"{path.name} lists no frames")
    poses: dict[int, np.ndarray] = {}
    placed_only = 0
    for index, frame in enumerate(frames):
        if not isinstance(frame, dict):
            raise InvalidParams(f"{path.name} has a frame that is not an object")
        if frame.get("pose") is None:
            continue
        pose = _pose(frame["pose"])
        if pose is None:
            raise InvalidParams(f"{path.name} has a frame whose pose is not 4x4")
        # A frame placed but not fused (a poor track, or one still settling
        # after a relocalisation) can sit well off the path; the finish
        # stage fits its crop axis to these poses, so only fused ones count.
        if frame.get("fused", True):
            poses[index] = pose
        else:
            placed_only += 1
    if not poses:
        raise InvalidParams(f"{path.name} places no frame")
    unplaced = len(frames) - len(poses) - placed_only
    warnings = [TRACKING_LOST] if unplaced > UNPLACED_WARNING_SHARE * len(frames) else []
    return GivenRecord(
        file=path.name,
        poses=poses,
        isolated=preset == "room",
        warnings=warnings,
        empty_message=(
            "the hand-held scan fused no surface. Start with the subject in the middle of the view, "
            "at least 0.6 m away, and move slowly enough for tracking to follow."
        ),
    )


def _load(path: Path) -> dict[str, Any]:
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise InvalidParams(f"{path.name} cannot be read: {error}") from error
    if not isinstance(record, dict) or record.get("version") != RECORD_VERSION:
        raise InvalidParams(f"{path.name} is not a version {RECORD_VERSION} record")
    return record


def _pose(raw: Any) -> np.ndarray | None:
    """A finite 4x4 from nested lists, or None."""
    try:
        pose = np.asarray(raw, dtype=np.float64)
    except (TypeError, ValueError):
        return None
    if pose.shape != (4, 4) or not np.all(np.isfinite(pose)):
        return None
    return pose
