"""What the laser scan needs to know about one scanner, and its JSON form.

A Calibration holds the camera (pinhole, in pixels of the rotated portrait
image the app captures), where the platform sits in the camera frame, the two
laser planes, and which way a positive motor angle turns the platform. The app
keeps it between launches and sends it with every laser scan; ``nominal``
stands in until the user calibrates.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Any

import numpy as np

from ..errors import InvalidParams
from .fit import Plane

CALIBRATION_VERSION = 1
SOURCES = ("nominal", "chessboard", "empty-platform")

# A stock Ciclop, from the Horus defaults: a Logitech C270 at 1280x960 turned
# on its side to 960x1280, focal 1430 px, the platform center about 320 mm in
# front of the camera and 90 mm below its axis (Horus rejects a platform
# calibration more than 100 mm from [-5, 90, 320]). The camera looks roughly
# level, and the lasers sit about 100 mm either side of it aiming at the axis.
NOMINAL_LONG_SIDE = 1280
NOMINAL_FOCAL = 1430.0
NOMINAL_CY_OFFSET = -20.0
NOMINAL_PLATFORM = (-5.0, 90.0, 320.0)
NOMINAL_UP = (0.0, -1.0, 0.0)
NOMINAL_LASER_X = (-100.0, 100.0)


@dataclass(frozen=True)
class Camera:
    fx: float
    fy: float
    cx: float
    cy: float
    width: int
    height: int
    distortion: tuple[float, ...] = (0.0, 0.0, 0.0, 0.0, 0.0)

    def matrix(self) -> np.ndarray:
        return np.array([[self.fx, 0.0, self.cx], [0.0, self.fy, self.cy], [0.0, 0.0, 1.0]])

    def for_image(self, width: int, height: int) -> "Camera":
        """The same camera at another capture size: a webcam's lower modes
        scale the sensor image, so the intrinsics scale with the long side."""
        if (width, height) == (self.width, self.height):
            return self
        scale = max(width, height) / max(self.width, self.height)
        return replace(
            self,
            fx=self.fx * scale,
            fy=self.fy * scale,
            cx=self.cx * width / self.width,
            cy=self.cy * height / self.height,
            width=width,
            height=height,
        )


@dataclass(frozen=True)
class Calibration:
    camera: Camera
    # Columns are the platform's x, y, z (z up the axis) in the camera frame.
    rotation: np.ndarray
    # The platform origin (surface center) in the camera frame, mm.
    translation: np.ndarray
    lasers: tuple[Plane | None, Plane | None]
    # +1 when a positive motor angle turns the platform counter-clockwise
    # seen from above (about +z), as Horus assumes; -1 the other way.
    direction: float = 1.0
    source: str = "nominal"
    # What the calibration measured, for the app to show (residuals, counts).
    report: dict[str, Any] = field(default_factory=dict)

    @property
    def up(self) -> np.ndarray:
        return self.rotation[:, 2]

    @property
    def measured(self) -> bool:
        """True when the chessboard sweep measured the camera, the platform
        and the lasers, so a scan's size is a measurement. The empty-platform
        method fits only the laser planes, assuming they are vertical, and
        keeps whatever camera and platform it started from, so its result
        does not count."""
        return self.source == "chessboard"


def platform_rotation(up: np.ndarray) -> np.ndarray:
    """The platform frame for an axis direction, built as Horus builds it: x is
    the camera x crossed with the axis, y completes a right-handed frame."""
    n = np.asarray(up, dtype=np.float64)
    n = n / np.linalg.norm(n)
    s = np.cross([1.0, 0.0, 0.0], n)
    s /= np.linalg.norm(s)
    r = np.cross(n, s)
    return np.column_stack([s, r, n])


def laser_plane_through_axis(source: np.ndarray, center: np.ndarray, up: np.ndarray) -> Plane:
    """The plane of a line laser at ``source`` aimed at the turntable axis."""
    normal = np.cross(np.asarray(center) - np.asarray(source), up)
    normal /= np.linalg.norm(normal)
    return Plane(normal=normal, distance=float(normal @ source))


def vertical_plane_through_line(points: np.ndarray, up: np.ndarray) -> Plane:
    """The plane that contains the line fitted through ``points`` and the
    platform's up direction: a laser whose fan is parallel to the axis, which
    is how a Ciclop's line lasers are mounted. The RMS is the points' spread
    off that plane."""
    pts = np.asarray(points, dtype=np.float64).reshape(-1, 3)
    centroid = pts.mean(axis=0)
    _, _, vt = np.linalg.svd(pts - centroid, full_matrices=False)
    normal = np.cross(vt[0], np.asarray(up, dtype=np.float64))
    normal /= np.linalg.norm(normal)
    residual = (pts - centroid) @ normal
    return Plane(normal=normal, distance=float(normal @ centroid), rms=float(np.sqrt(np.mean(residual**2))))


def nominal(width: int, height: int) -> Calibration:
    """A stock Ciclop's geometry for a capture of this size."""
    scale = max(width, height) / NOMINAL_LONG_SIDE
    camera = Camera(
        fx=NOMINAL_FOCAL * scale,
        fy=NOMINAL_FOCAL * scale,
        cx=width / 2.0,
        cy=height / 2.0 + NOMINAL_CY_OFFSET * scale,
        width=width,
        height=height,
    )
    up = np.array(NOMINAL_UP)
    center = np.array(NOMINAL_PLATFORM)
    lasers = tuple(
        laser_plane_through_axis(np.array([x, 0.0, 0.0]), center, up) for x in NOMINAL_LASER_X
    )
    return Calibration(
        camera=camera,
        rotation=platform_rotation(up),
        translation=center,
        lasers=(lasers[0], lasers[1]),
        source="nominal",
    )


# ---------------------------------------------------------------------------
# JSON form


def to_json(calibration: Calibration) -> dict[str, Any]:
    cam = calibration.camera
    return {
        "version": CALIBRATION_VERSION,
        "source": calibration.source,
        "camera": {
            "fx": cam.fx,
            "fy": cam.fy,
            "cx": cam.cx,
            "cy": cam.cy,
            "width": cam.width,
            "height": cam.height,
            "distortion": list(cam.distortion),
        },
        "platform": {
            "rotation": calibration.rotation.tolist(),
            "translation": calibration.translation.tolist(),
        },
        "lasers": [
            None
            if plane is None
            else {"normal": plane.normal.tolist(), "distance": plane.distance, "rms": plane.rms}
            for plane in calibration.lasers
        ],
        "direction": calibration.direction,
        "report": calibration.report,
    }


def from_json(data: Any) -> Calibration:
    """Read a calibration the app sent back. Raises InvalidParams naming what
    is wrong, so a damaged save is reported instead of scanning garbage."""
    if not isinstance(data, dict):
        raise InvalidParams("ciclop calibration must be an object")
    if data.get("version") != CALIBRATION_VERSION:
        raise InvalidParams("ciclop calibration is from another version; calibrate again")
    source = data.get("source")
    if source not in SOURCES:
        raise InvalidParams(f"ciclop calibration has an unknown source {source!r}")
    cam = _dict(data, "camera")
    camera = Camera(
        fx=_positive(cam, "fx"),
        fy=_positive(cam, "fy"),
        cx=_number(cam, "cx"),
        cy=_number(cam, "cy"),
        width=int(_positive(cam, "width")),
        height=int(_positive(cam, "height")),
        distortion=tuple(_vector(cam, "distortion", 5)),
    )
    platform = _dict(data, "platform")
    rotation = np.array(platform.get("rotation"), dtype=np.float64)
    if rotation.shape != (3, 3) or not np.allclose(rotation.T @ rotation, np.eye(3), atol=1e-3):
        raise InvalidParams("ciclop calibration platform rotation is not a rotation matrix")
    translation = np.array(_vector(platform, "translation", 3))
    lasers_raw = data.get("lasers")
    if not isinstance(lasers_raw, list) or len(lasers_raw) != 2:
        raise InvalidParams("ciclop calibration needs two laser entries (null for a missing one)")
    lasers = tuple(_plane(entry) for entry in lasers_raw)
    direction = data.get("direction", 1.0)
    if direction not in (1, -1, 1.0, -1.0):
        raise InvalidParams("ciclop calibration direction must be 1 or -1")
    report = data.get("report", {})
    return Calibration(
        camera=camera,
        rotation=rotation,
        translation=translation,
        lasers=(lasers[0], lasers[1]),
        direction=float(direction),
        source=str(source),
        report=report if isinstance(report, dict) else {},
    )


def _dict(data: dict[str, Any], key: str) -> dict[str, Any]:
    value = data.get(key)
    if not isinstance(value, dict):
        raise InvalidParams(f"ciclop calibration is missing {key}")
    return value


def _number(data: dict[str, Any], key: str) -> float:
    value = data.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not np.isfinite(value):
        raise InvalidParams(f"ciclop calibration {key} must be a number")
    return float(value)


def _positive(data: dict[str, Any], key: str) -> float:
    value = _number(data, key)
    if value <= 0:
        raise InvalidParams(f"ciclop calibration {key} must be positive")
    return value


def _vector(data: dict[str, Any], key: str, length: int) -> list[float]:
    value = data.get(key)
    if not isinstance(value, list) or len(value) != length:
        raise InvalidParams(f"ciclop calibration {key} must have {length} numbers")
    return [_number({key: item}, key) for item in value]


def _plane(entry: Any) -> Plane | None:
    if entry is None:
        return None
    if not isinstance(entry, dict):
        raise InvalidParams("ciclop calibration laser entries must be objects or null")
    normal = np.array(_vector(entry, "normal", 3))
    length = np.linalg.norm(normal)
    if length < 1e-6:
        raise InvalidParams("ciclop calibration laser normal is zero")
    scale = 1.0 / length
    return Plane(
        normal=normal * scale,
        distance=_number(entry, "distance") * scale,
        rms=float(entry.get("rms", 0.0) or 0.0),
    )
