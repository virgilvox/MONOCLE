"""Calibrating a Ciclop from what the app captured.

**Chessboard sweep** (the Horus method). The printed pattern stands on the
turntable facing the camera, and the app turns it from -90 to +90 degrees,
staging a laser-off image at each angle (``calibration_00000.png``) and, near
the middle of the sweep, the laser stripes (``laser_00000.json``, same index).

* Each image where the pattern is found gives its pose (solvePnP).
* The pattern's bottom-left inner corner traces a circle about the axis: a
  plane fit gives the axis direction, a circle fit its center. The platform
  origin is that center moved down by the corner's height above the platform.
* How that corner's angle about the axis follows the motor angle gives the
  turning direction (and checks the steps-per-degree setting).
* Stripe pixels that fall on the pattern meet the pattern's plane at points
  on the laser plane; a robust plane fit through them is the laser.
* With enough poses the focal length is refined too, the principal point and
  distortion held, which a turning board measures well.

**Empty platform**. Without a pattern, the platform pose stays nominal and each
laser's line across the bare turntable, with the laser's nominal position,
fixes its plane: the method of the user's own no-chessboard tool.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Callable

import numpy as np

from ..errors import EmptyResult, InvalidParams, TooFewFrames
from .calibration import NOMINAL_LASER_X, Calibration, Camera, platform_rotation
from .fit import Plane, fit_circle, fit_plane, ransac_line, ransac_plane
from .steps import LaserStep, list_calibration_frames, read_step
from .triangulate import intersect_plane, pixel_rays

# Horus's printed pattern: 11 by 6 inner corners, 13 mm squares.
DEFAULT_COLUMNS = 11
DEFAULT_ROWS = 6
DEFAULT_SQUARE_MM = 13.0
# Fewer poses than this cannot fit a circle worth having.
MIN_POSES = 6
# Refine the focal length only with this many poses, and only by this much.
MIN_POSES_FOR_FOCAL = 10
MAX_FOCAL_CHANGE = 0.25
# Laser points off the fitted plane by more than this (mm) are strays.
LASER_RANSAC_MM = 0.75
MIN_LASER_POINTS = 50
# A laser line across the bare platform is straight; points farther than this
# from it are reflections or something that moved.
LINE_RANSAC_MM = 1.5
# The share of a laser's points that must lie on its line to trust it.
MIN_LINE_SHARE = 0.6
LASER_NAMES = ("left", "right")
# Horus rejects a platform this far (mm) from where a stock Ciclop has it.
EXPECTED_PLATFORM = np.array([-5.0, 90.0, 320.0])
PLATFORM_TOLERANCE_MM = 100.0

Progress = Callable[[float, str], None]


@dataclass(frozen=True)
class Pattern:
    columns: int = DEFAULT_COLUMNS
    rows: int = DEFAULT_ROWS
    square: float = DEFAULT_SQUARE_MM
    # Height of the bottom inner-corner row above the platform surface, mm.
    origin_height: float = 0.0

    def object_points(self) -> np.ndarray:
        """Inner corners in the pattern frame (x along a row, y down the rows),
        in the order OpenCV reports them."""
        ys, xs = np.mgrid[0 : self.rows, 0 : self.columns]
        return np.column_stack([xs.ravel(), ys.ravel(), np.zeros(xs.size)]).astype(np.float64) * self.square

    @property
    def bottom_left(self) -> np.ndarray:
        return np.array([0.0, (self.rows - 1) * self.square, 0.0])


@dataclass(frozen=True)
class Pose:
    index: int
    angle: float
    rotation: np.ndarray  # pattern frame to camera frame
    translation: np.ndarray
    corners: np.ndarray  # (N, 2) pixels

    @property
    def plane(self) -> Plane:
        normal = self.rotation[:, 2]
        return Plane(normal=normal, distance=float(normal @ self.translation))


def calibrate_chessboard(
    frames_dir: Path | str,
    base: Calibration,
    pattern: Pattern = Pattern(),
    progress: Progress | None = None,
) -> Calibration:
    report = progress or (lambda _r, _m: None)
    images = list_calibration_frames(frames_dir)
    if not images:
        raise TooFewFrames("no calibration images were staged")
    steps = [_step_for(path) for path in images]

    camera = base.camera.for_image(steps[0].width, steps[0].height)
    found = []
    for i, (path, step) in enumerate(zip(images, steps)):
        corners = find_corners(path, pattern)
        if corners is not None:
            found.append((i, step.angle, corners))
        report(0.6 * (i + 1) / len(images), f"looked for the pattern in {i + 1} of {len(images)}")
    if len(found) < MIN_POSES:
        raise TooFewFrames(
            f"the pattern was found in {len(found)} of {len(images)} images; it needs {MIN_POSES}. "
            "Check the pattern faces the camera, is lit evenly, and matches the pattern settings."
        )

    warnings: list[str] = []
    focal_before = camera.fx
    if len(found) >= MIN_POSES_FOR_FOCAL:
        refined = refine_focal(camera, pattern, [c for _, _, c in found])
        if abs(refined.fx / camera.fx - 1.0) <= MAX_FOCAL_CHANGE:
            camera = refined
        else:
            warnings.append("The focal length fit was far from expected, so the default was kept.")

    poses = [_pose(i, angle, corners, pattern, camera) for i, angle, corners in found]
    report(0.7, "fitting the platform")
    rotation, translation, platform_report = fit_platform(poses, pattern)
    if np.linalg.norm(translation - EXPECTED_PLATFORM) > PLATFORM_TOLERANCE_MM:
        warnings.append("The platform is far from where a stock Ciclop has it; check the pattern settings.")
    direction, slope = turning_direction(poses, pattern, rotation, translation)
    if abs(abs(slope) - 1.0) > 0.05:
        warnings.append(
            f"The platform turned {abs(slope):.2f} degrees per degree asked; check the firmware's steps per degree."
        )

    report(0.85, "fitting the lasers")
    lasers: list[Plane | None] = []
    laser_report = []
    for laser in (0, 1):
        points = laser_points_on_pattern(poses, steps, laser, camera)
        if len(points) < MIN_LASER_POINTS:
            lasers.append(base.lasers[laser])
            laser_report.append({"points": int(len(points)), "rms": None})
            warnings.append(
                f"The {LASER_NAMES[laser]} laser was not seen on the pattern; it keeps its previous plane."
            )
            continue
        plane, inliers = ransac_plane(points, LASER_RANSAC_MM)
        lasers.append(plane)
        laser_report.append({"points": int(inliers.sum()), "rms": plane.rms})

    report(1.0, "calibrated")
    return Calibration(
        camera=camera,
        rotation=rotation,
        translation=translation,
        lasers=(lasers[0], lasers[1]),
        direction=direction,
        source="chessboard",
        report={
            "poses": len(poses),
            "images": len(images),
            "focalBefore": focal_before,
            "focal": camera.fx,
            "turnRate": abs(slope),
            "lasers": laser_report,
            "warnings": warnings,
            **platform_report,
        },
    )


def calibrate_empty_platform(frames_dir: Path | str, base: Calibration) -> Calibration:
    """Laser planes from their lines across the bare turntable; the rest of
    ``base`` stays."""
    from .steps import list_steps

    steps = [read_step(path) for path in list_steps(frames_dir)]
    if not steps:
        raise TooFewFrames("no laser lines were staged")
    platform = Plane(normal=base.up, distance=float(base.up @ base.translation))
    lasers: list[Plane | None] = []
    report = []
    warnings: list[str] = []
    for laser in (0, 1):
        points = []
        for step in steps:
            stripe = step.stripe(laser)
            if stripe is None or len(stripe.u) == 0:
                continue
            camera = base.camera.for_image(step.width, step.height)
            hits, valid = intersect_plane(pixel_rays(stripe.u, stripe.v, camera), platform)
            points.append(hits[valid])
        cloud = np.concatenate(points) if points else np.zeros((0, 3))
        on_line = ransac_line(cloud, LINE_RANSAC_MM)
        if on_line.sum() < MIN_LASER_POINTS or on_line.mean() < MIN_LINE_SHARE:
            lasers.append(base.lasers[laser])
            report.append({"points": int(on_line.sum()), "rms": None})
            seen = "was not seen" if len(cloud) < MIN_LASER_POINTS else "did not make a straight line"
            warnings.append(f"The {LASER_NAMES[laser]} laser {seen}; it keeps its previous plane.")
            continue
        plane = plane_from_line(cloud[on_line], np.array([NOMINAL_LASER_X[laser], 0.0, 0.0]))
        lasers.append(plane)
        report.append({"points": int(on_line.sum()), "rms": plane.rms})
    if all(entry["rms"] is None for entry in report):
        # This method measures nothing else, so with no line there is no
        # calibration to keep.
        raise EmptyResult(
            "neither laser line was seen on the platform. Dim the room, check both lasers light up "
            "from the Scanner panel, and clear the platform"
        )
    return replace(
        base,
        lasers=(lasers[0], lasers[1]),
        source="empty-platform",
        report={"lasers": report, "warnings": warnings},
    )


# ---------------------------------------------------------------------------
# Steps of the chessboard method


def find_corners(path: Path, pattern: Pattern) -> np.ndarray | None:
    """The pattern's inner corners in an image, subpixel, ordered so the first
    is the top one (OpenCV may report a board either way round)."""
    import cv2

    gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if gray is None:
        raise InvalidParams(f"{path.name} is not a readable image")
    size = (pattern.columns, pattern.rows)
    flags = cv2.CALIB_CB_ADAPTIVE_THRESH | cv2.CALIB_CB_NORMALIZE_IMAGE
    ok, corners = cv2.findChessboardCorners(gray, size, flags=flags)
    if not ok:
        return None
    criteria = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 30, 0.001)
    corners = cv2.cornerSubPix(gray, corners, (11, 11), (-1, -1), criteria).reshape(-1, 2)
    if corners[0, 1] > corners[-1, 1]:
        corners = corners[::-1].copy()
    return corners


def refine_focal(camera: Camera, pattern: Pattern, corner_sets: list[np.ndarray]) -> Camera:
    import cv2

    objects = [pattern.object_points().astype(np.float32)] * len(corner_sets)
    images = [c.astype(np.float32).reshape(-1, 1, 2) for c in corner_sets]
    flags = (
        cv2.CALIB_USE_INTRINSIC_GUESS
        | cv2.CALIB_FIX_PRINCIPAL_POINT
        | cv2.CALIB_FIX_ASPECT_RATIO
        | cv2.CALIB_ZERO_TANGENT_DIST
        | cv2.CALIB_FIX_K1
        | cv2.CALIB_FIX_K2
        | cv2.CALIB_FIX_K3
    )
    _, matrix, _, _, _ = cv2.calibrateCamera(
        objects,
        images,
        (camera.width, camera.height),
        camera.matrix(),
        np.array(camera.distortion, dtype=np.float64),
        flags=flags,
    )
    return replace(camera, fx=float(matrix[0, 0]), fy=float(matrix[1, 1]))


def _pose(index: int, angle: float, corners: np.ndarray, pattern: Pattern, camera: Camera) -> Pose:
    import cv2

    ok, rvec, tvec = cv2.solvePnP(
        pattern.object_points(),
        corners.reshape(-1, 1, 2),
        camera.matrix(),
        np.array(camera.distortion, dtype=np.float64),
        flags=cv2.SOLVEPNP_ITERATIVE,
    )
    if not ok:
        raise InvalidParams("the pattern pose could not be solved")
    rotation, _ = cv2.Rodrigues(rvec)
    return Pose(index, angle, rotation, tvec.ravel(), corners)


def fit_platform(poses: list[Pose], pattern: Pattern) -> tuple[np.ndarray, np.ndarray, dict[str, Any]]:
    origins = np.array([p.rotation @ pattern.bottom_left + p.translation for p in poses])
    plane = fit_plane(origins)
    up = plane.normal if plane.normal[1] < 0 else -plane.normal
    center, radius, rms = fit_circle(origins, up)
    translation = center - pattern.origin_height * up
    return (
        platform_rotation(up),
        translation,
        {"circleRadius": radius, "circleRms": rms, "planeRms": plane.rms},
    )


def turning_direction(
    poses: list[Pose], pattern: Pattern, rotation: np.ndarray, translation: np.ndarray
) -> tuple[float, float]:
    """+1 when the corner turns counter-clockwise about the axis as the motor
    angle grows, with the measured degrees turned per degree asked."""
    origins = np.array([p.rotation @ pattern.bottom_left + p.translation for p in poses])
    local = (origins - translation) @ rotation
    phi = np.degrees(np.unwrap(np.arctan2(local[:, 1], local[:, 0])))
    angles = np.array([p.angle for p in poses])
    slope = float(np.polyfit(angles, phi, 1)[0])
    return (1.0 if slope > 0 else -1.0), slope


def laser_points_on_pattern(
    poses: list[Pose], steps: list[LaserStep], laser: int, camera: Camera
) -> np.ndarray:
    """Camera-frame points where the laser's stripe lies on the pattern."""
    import cv2

    chunks = []
    for pose in poses:
        stripe = steps[pose.index].stripe(laser)
        if stripe is None or len(stripe.u) == 0:
            continue
        hull = cv2.convexHull(pose.corners.astype(np.float32))
        inside = np.array(
            [cv2.pointPolygonTest(hull, (float(u), float(v)), False) > 0 for u, v in zip(stripe.u, stripe.v)],
            dtype=bool,
        )
        if not inside.any():
            continue
        hits, valid = intersect_plane(pixel_rays(stripe.u[inside], stripe.v[inside], camera), pose.plane)
        chunks.append(hits[valid])
    return np.concatenate(chunks) if chunks else np.zeros((0, 3))


def plane_from_line(points: np.ndarray, source: np.ndarray) -> Plane:
    """The plane through a fitted 3D line and a point off it."""
    centroid = points.mean(axis=0)
    _, _, vt = np.linalg.svd(points - centroid, full_matrices=False)
    direction = vt[0]
    normal = np.cross(direction, source - centroid)
    normal /= np.linalg.norm(normal)
    residual = (points - centroid) @ normal
    return Plane(normal=normal, distance=float(normal @ source), rms=float(np.sqrt(np.mean(residual**2))))


def _step_for(image: Path) -> LaserStep:
    """The step file staged with a calibration image (same index)."""
    index = image.stem.rsplit("_", 1)[-1]
    path = image.with_name(f"laser_{index}.json")
    if not path.exists():
        raise InvalidParams(f"{image.name} has no {path.name} with its angle")
    return read_step(path)
