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
  turning direction and checks the steps-per-degree setting. A sweep where the
  corner did not move, or turned far from one degree per degree asked, fails.
* Stripe pixels that fall on the pattern meet the pattern's plane at points
  on the laser plane; a robust plane fit through them is the laser.
* With enough poses the focal length is refined too, the principal point and
  distortion held, which a turning board measures well.

**Empty platform**. Without a pattern, the camera and platform stay as they
were, and each laser's plane is taken as the vertical plane (parallel to the
turntable axis) through its line across the bare platform. A Ciclop's line
lasers are mounted with their fans upright, so this needs no guess at where
the laser sits; a guessed position tilts the plane steeply because the camera
is only about 90 mm above the platform. It measures less than the sweep, so a
scan made with it is not reported as measured.
"""

from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Callable

import numpy as np

from ..errors import EmptyResult, InvalidParams, TooFewFrames
from .calibration import Calibration, Camera, platform_rotation, vertical_plane_through_line
from .fit import Plane, fit_circle, fit_plane, ransac_line, ransac_plane
from .steps import LaserStep, list_calibration_frames, read_step
from .sweep_checks import check_turn_rate, require_circle, require_origin_height, require_sweep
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
# A laser plane needs this many stripe points on the pattern, counted both
# before the robust fit and among the points it keeps.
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
    # It has no sensible default (it depends on how the pattern is mounted),
    # so 0 means "not entered" and calibration refuses it.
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
    require_origin_height(pattern.origin_height)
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
    require_sweep(corner_track(poses, pattern))
    rotation, translation, platform_report = fit_platform(poses, pattern)
    require_circle(platform_report["circleRadius"])
    if np.linalg.norm(translation - EXPECTED_PLATFORM) > PLATFORM_TOLERANCE_MM:
        warnings.append("The platform is far from where a stock Ciclop has it; check the pattern settings.")
    direction, slope = turning_direction(poses, pattern, rotation, translation)
    rate_warning = check_turn_rate(slope)
    if rate_warning:
        warnings.append(rate_warning)

    report(0.85, "fitting the lasers")
    lasers: list[Plane | None] = []
    laser_report = []
    for laser in (0, 1):
        points = laser_points_on_pattern(poses, steps, laser, camera)
        plane, entry, warning = fit_laser(points, base.lasers[laser], LASER_NAMES[laser])
        lasers.append(plane)
        laser_report.append(entry)
        if warning:
            warnings.append(warning)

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
    """Laser planes from their lines across the bare turntable, each taken
    as vertical through its line; the rest of ``base`` stays."""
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
        plane = vertical_plane_through_line(cloud[on_line], base.up)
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
    is the top one (OpenCV may report a board either way round).

    The search runs with OpenCV's fast check, as Horus does: an image with no
    board in it is turned down by a quick test instead of the exhaustive
    search, which on a cluttered frame can take many seconds, and cancel is
    only polled between images. The subpixel refinement runs only on a board
    that was found."""
    import cv2

    gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if gray is None:
        raise InvalidParams(f"{path.name} is not a readable image")
    size = (pattern.columns, pattern.rows)
    flags = cv2.CALIB_CB_ADAPTIVE_THRESH | cv2.CALIB_CB_NORMALIZE_IMAGE | cv2.CALIB_CB_FAST_CHECK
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


def corner_track(poses: list[Pose], pattern: Pattern) -> np.ndarray:
    """Where the pattern's bottom-left corner was at each pose, camera frame."""
    return np.array([p.rotation @ pattern.bottom_left + p.translation for p in poses])


def fit_laser(
    points: np.ndarray, previous: Plane | None, name: str
) -> tuple[Plane | None, dict[str, Any], str | None]:
    """A laser's plane from its points on the pattern: the plane, its report
    entry, and a warning when the laser keeps ``previous`` instead. Too few
    points, before or after the robust fit drops the strays, keep it."""
    if len(points) < MIN_LASER_POINTS:
        warning = f"The {name} laser was not seen on the pattern; it keeps its previous plane."
        return previous, {"points": int(len(points)), "rms": None}, warning
    plane, inliers = ransac_plane(points, LASER_RANSAC_MM)
    if inliers.sum() < MIN_LASER_POINTS:
        warning = (
            f"The {name} laser's points on the pattern did not lie on one plane "
            f"({int(inliers.sum())} of {len(points)} did); it keeps its previous plane."
        )
        return previous, {"points": int(inliers.sum()), "rms": None}, warning
    return plane, {"points": int(inliers.sum()), "rms": plane.rms}, None


def fit_platform(poses: list[Pose], pattern: Pattern) -> tuple[np.ndarray, np.ndarray, dict[str, Any]]:
    origins = corner_track(poses, pattern)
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
    local = (corner_track(poses, pattern) - translation) @ rotation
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


def _step_for(image: Path) -> LaserStep:
    """The step file staged with a calibration image (same index)."""
    index = image.stem.rsplit("_", 1)[-1]
    path = image.with_name(f"laser_{index}.json")
    if not path.exists():
        raise InvalidParams(f"{image.name} has no {path.name} with its angle")
    return read_step(path)
