"""The laser data a scan stages, one file per turntable step.

The app finds the laser stripe in each camera frame itself (one subpixel
column per image row, from the laser-on frame minus the laser-off frame) and
stages only that, as ``laser_00000.json`` and on:

    {"angle": 12.6, "width": 960, "height": 1280,
     "lasers": [{"laser": 0, "u": [...], "v": [...], "rgb": [r, g, b, ...]}]}

``u`` and ``v`` are pixel coordinates in the captured (rotated) image, ``rgb``
optionally the color under each stripe pixel in the laser-off frame. Keeping
the stripes instead of the frames makes a 400-step scan megabytes, not the
gigabytes of three full images a step.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..errors import InvalidParams

STEP_GLOB = "laser_*.json"
CALIBRATION_GLOB = "calibration_*.png"
LASER_COUNT = 2


@dataclass(frozen=True)
class Stripe:
    laser: int
    u: np.ndarray
    v: np.ndarray
    rgb: np.ndarray | None


@dataclass(frozen=True)
class LaserStep:
    angle: float
    width: int
    height: int
    stripes: tuple[Stripe, ...]

    def stripe(self, laser: int) -> Stripe | None:
        return next((s for s in self.stripes if s.laser == laser), None)


def list_steps(frames_dir: Path | str) -> list[Path]:
    return sorted(Path(frames_dir).glob(STEP_GLOB))


def list_calibration_frames(frames_dir: Path | str) -> list[Path]:
    return sorted(Path(frames_dir).glob(CALIBRATION_GLOB))


def read_step(path: Path | str) -> LaserStep:
    """One staged step. Raises InvalidParams for a malformed file."""
    name = Path(path).name
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise InvalidParams(f"{name} is not readable laser data: {error}") from error
    if not isinstance(data, dict):
        raise InvalidParams(f"{name} is not a laser step")
    angle = data.get("angle")
    width, height = data.get("width"), data.get("height")
    if not _is_number(angle) or not _is_count(width) or not _is_count(height):
        raise InvalidParams(f"{name} needs a numeric angle, width and height")
    stripes = []
    for entry in data.get("lasers", []):
        stripes.append(_read_stripe(entry, name, int(width), int(height)))
    return LaserStep(angle=float(angle), width=int(width), height=int(height), stripes=tuple(stripes))


def _read_stripe(entry: object, name: str, width: int, height: int) -> Stripe:
    if not isinstance(entry, dict):
        raise InvalidParams(f"{name} has a laser entry that is not an object")
    laser = entry.get("laser")
    if laser not in range(LASER_COUNT):
        raise InvalidParams(f"{name} names laser {laser!r}; the Ciclop has lasers 0 and 1")
    u = np.asarray(entry.get("u", []), dtype=np.float64)
    v = np.asarray(entry.get("v", []), dtype=np.float64)
    if u.ndim != 1 or u.shape != v.shape:
        raise InvalidParams(f"{name} laser {laser} needs u and v of the same length")
    inside = (u >= 0) & (u < width) & (v >= 0) & (v < height) & np.isfinite(u) & np.isfinite(v)
    rgb = None
    if entry.get("rgb") is not None:
        flat = np.asarray(entry["rgb"], dtype=np.float64)
        if flat.size != 3 * len(u):
            raise InvalidParams(f"{name} laser {laser} has {flat.size} color values for {len(u)} pixels")
        rgb = np.clip(flat.reshape(-1, 3), 0, 255).astype(np.uint8)[inside]
    return Stripe(laser=int(laser), u=u[inside], v=v[inside], rgb=rgb)


def _is_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and np.isfinite(value)


def _is_count(value: object) -> bool:
    return _is_number(value) and float(value) > 0 and float(value) == int(value)  # type: ignore[arg-type]
