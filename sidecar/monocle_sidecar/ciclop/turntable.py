"""A Ciclop turntable scan without the lasers: views at known angles.

The app turns the platform in even steps and keeps one frame per stop. It
records the motor angle of every frame in ``turntable.json`` beside them:

    {"version": 1, "angles": [0, 15, 30, ...], "calibration": {...} or null}

``calibration`` is the scanner's laser calibration when it has one (the
platform pose in the camera frame); without it the stock Ciclop's geometry
stands in and the views themselves correct it (:mod:`.silhouette_fit`).

The angles are what make this work. Recovering each view's rotation from the
images failed on a real scan (4 of 24 views placed): monocular depth is not
consistent enough between views to chain them. Known angles place every view.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..errors import InvalidParams
from .calibration import Calibration, from_json

TURNTABLE_FILE = "turntable.json"
TURNTABLE_VERSION = 1


@dataclass(frozen=True)
class TurntableRecord:
    angles_deg: np.ndarray
    calibration: Calibration | None


def has_turntable(frames_dir: Path) -> bool:
    return (Path(frames_dir) / TURNTABLE_FILE).exists()


def read_turntable(frames_dir: Path) -> TurntableRecord:
    """The record the app staged. Raises InvalidParams naming what is wrong."""
    path = Path(frames_dir) / TURNTABLE_FILE
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise InvalidParams(f"{TURNTABLE_FILE} cannot be read: {error}") from error
    if not isinstance(data, dict) or data.get("version") != TURNTABLE_VERSION:
        raise InvalidParams(f"{TURNTABLE_FILE} is from another version of MONOCLE")
    angles = data.get("angles")
    if not isinstance(angles, list) or not angles or not all(isinstance(a, (int, float)) for a in angles):
        raise InvalidParams(f"{TURNTABLE_FILE} needs a list of angles in degrees")
    raw = data.get("calibration")
    calibration = None if raw is None else from_json(raw)
    return TurntableRecord(np.asarray(angles, dtype=np.float64), calibration)


def rotation_z(angle_rad: float) -> np.ndarray:
    c, s = np.cos(angle_rad), np.sin(angle_rad)
    return np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]])


@dataclass(frozen=True)
class Geometry:
    """Where the platform is, as the scan uses it.

    ``rotation`` has the platform's x, y, z (z up the axis) as columns in the
    camera frame, ``translation`` the platform's surface center in mm, and
    ``direction`` the sign that turns a motor angle into a turn about +z.
    """

    k: np.ndarray
    width: int
    height: int
    rotation: np.ndarray
    translation: np.ndarray
    direction: float
    # How well the views' silhouettes agree at this geometry (mean IoU), when measured.
    agreement: float | None = None
    source: str = "nominal"

    def camera_from_object(self, angle_deg: float) -> np.ndarray:
        """4x4 camera-from-object in mm: the object turns with the platform."""
        pose = np.eye(4)
        pose[:3, :3] = self.rotation @ rotation_z(self.direction * np.radians(angle_deg))
        pose[:3, 3] = self.translation
        return pose

    def project(self, points_mm: np.ndarray, angle_deg: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Pixel u, v and camera depth of object points seen at ``angle_deg``."""
        pose = self.camera_from_object(angle_deg)
        cam = points_mm @ pose[:3, :3].T + pose[:3, 3]
        z = cam[:, 2]
        safe = np.where(z > 1e-6, z, np.nan)
        u = self.k[0, 0] * cam[:, 0] / safe + self.k[0, 2]
        v = self.k[1, 1] * cam[:, 1] / safe + self.k[1, 2]
        return u, v, z


def geometry_from_calibration(calibration: Calibration, width: int, height: int) -> Geometry:
    camera = calibration.camera.for_image(width, height)
    return Geometry(
        k=camera.matrix(),
        width=width,
        height=height,
        rotation=np.asarray(calibration.rotation, dtype=np.float64),
        translation=np.asarray(calibration.translation, dtype=np.float64),
        direction=float(calibration.direction),
        source=calibration.source,
    )
