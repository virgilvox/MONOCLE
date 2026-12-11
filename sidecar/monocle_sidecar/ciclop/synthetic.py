"""A Ciclop scan computed instead of captured, for tests: what the stripe
detector would report for a known object on the turntable.

The object is a vertical cylinder standing on the platform, off the axis so
that a wrong turning direction smears it instead of hiding. It can have a
flat top (a can rather than a tube), which the camera sees from above.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .calibration import Calibration
from .fit import Plane
from .steps import LaserStep, Stripe
from .triangulate import platform_to_camera


@dataclass(frozen=True)
class Cylinder:
    center: tuple[float, float] = (25.0, 0.0)  # platform frame, mm, at angle 0
    radius: float = 20.0
    height: float = 60.0
    capped: bool = False


def project(points: np.ndarray, calibration: Calibration) -> tuple[np.ndarray, np.ndarray]:
    cam = calibration.camera
    u = cam.fx * points[:, 0] / points[:, 2] + cam.cx
    v = cam.fy * points[:, 1] / points[:, 2] + cam.cy
    return u, v


def stripe_points(
    plane: Plane,
    calibration: Calibration,
    cylinder: Cylinder,
    angle_deg: float,
    samples: int = 120,
    platform_radius: float = 90.0,
) -> np.ndarray:
    """Platform-frame points where the laser lights the cylinder (the side
    facing the camera) and the bare turntable around it, at one angle."""
    rot, t = calibration.rotation, calibration.translation
    n = rot.T @ plane.normal
    d = plane.distance - plane.normal @ t
    theta = np.radians(angle_deg) * calibration.direction
    c, s = np.cos(theta), np.sin(theta)
    center = np.array([c * cylinder.center[0] - s * cylinder.center[1], s * cylinder.center[0] + c * cylinder.center[1]])
    eye = -rot.T @ t  # the camera center in the platform frame

    # The laser line in the xy plane at height z: n.x x + n.y y = d - n.z z.
    direction = np.array([-n[1], n[0]]) / np.hypot(n[0], n[1])
    points = []
    for z in np.linspace(0.5, cylinder.height, samples):
        offset = (d - n[2] * z) / (n[0] ** 2 + n[1] ** 2)
        base = offset * np.array([n[0], n[1]])
        # Solve |base + k dir - center| = r.
        rel = base - center
        b = rel @ direction
        disc = b * b - (rel @ rel - cylinder.radius**2)
        if disc < 0:
            continue
        hits = [base + (-b + sign * np.sqrt(disc)) * direction for sign in (-1.0, 1.0)]
        nearest = min(hits, key=lambda p: np.hypot(*(p - eye[:2])))
        points.append([nearest[0], nearest[1], z])

    def line_at(z: float):
        base = ((d - n[2] * z) / (n[0] ** 2 + n[1] ** 2)) * np.array([n[0], n[1]])
        return (base + k * direction for k in np.linspace(-platform_radius, platform_radius, samples))

    # The flat top, seen from above, where the line crosses it.
    if cylinder.capped and eye[2] > cylinder.height:
        for p in line_at(cylinder.height):
            if np.hypot(*(p - center)) <= cylinder.radius:
                points.append([p[0], p[1], cylinder.height])

    # The bare platform along the same line, where the cylinder does not hide it.
    for p in line_at(0.0):
        if np.hypot(*p) > platform_radius or np.hypot(*(p - center)) < cylinder.radius + 2.0:
            continue
        points.append([p[0], p[1], 0.0])
    return np.array(points)


def synthetic_step(
    calibration: Calibration,
    cylinder: Cylinder,
    angle_deg: float,
    lasers: tuple[int, ...] = (0, 1),
) -> LaserStep:
    stripes = []
    for laser in lasers:
        plane = calibration.lasers[laser]
        assert plane is not None
        platform = stripe_points(plane, calibration, cylinder, angle_deg)
        u, v = project(platform_to_camera(platform, calibration), calibration)
        rgb = np.tile(np.array([200, 120, 40], dtype=np.uint8), (len(u), 1))
        stripes.append(Stripe(laser=laser, u=u, v=v, rgb=rgb))
    return LaserStep(
        angle=angle_deg,
        width=calibration.camera.width,
        height=calibration.camera.height,
        stripes=tuple(stripes),
    )


def synthetic_scan(calibration: Calibration, cylinder: Cylinder, steps: int = 36) -> list[LaserStep]:
    return [synthetic_step(calibration, cylinder, 360.0 * i / steps) for i in range(steps)]


# ---------------------------------------------------------------------------
# A calibration sweep: the pattern on the turntable, rendered at each angle.

PATTERN_PX_PER_MM = 6.0
# Off-axis distance of the pattern's face, toward the camera at angle zero.
PATTERN_OFFSET_MM = 4.0


def pattern_pose(calibration: Calibration, pattern, angle_deg: float) -> tuple[np.ndarray, np.ndarray]:
    """The pattern frame (x along a row, y down the rows) in the camera frame,
    standing on the turntable facing the camera at angle zero."""
    width = (pattern.columns - 1) * pattern.square
    top = pattern.origin_height + (pattern.rows - 1) * pattern.square
    origin = np.array([PATTERN_OFFSET_MM, -width / 2.0, top])
    axes = np.column_stack([[0.0, 1.0, 0.0], [0.0, 0.0, -1.0], [-1.0, 0.0, 0.0]])
    theta = np.radians(angle_deg) * calibration.direction
    c, s = np.cos(theta), np.sin(theta)
    rz = np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]])
    rotation = calibration.rotation @ rz @ axes
    translation = calibration.rotation @ rz @ origin + calibration.translation
    return rotation, translation


def render_pattern(calibration: Calibration, pattern, angle_deg: float) -> np.ndarray:
    import cv2

    ppm = PATTERN_PX_PER_MM
    margin = 2 * pattern.square  # one white square, then the outer black ring
    squares_x, squares_y = pattern.columns + 3, pattern.rows + 3
    texture = np.full((int(squares_y * pattern.square * ppm), int(squares_x * pattern.square * ppm)), 255, np.uint8)
    step = int(round(pattern.square * ppm))
    for row in range(1, squares_y - 1):
        for col in range(1, squares_x - 1):
            if (row + col) % 2 == 0:
                texture[row * step : (row + 1) * step, col * step : (col + 1) * step] = 0
    rotation, translation = pattern_pose(calibration, pattern, angle_deg)
    to_pattern = np.array([[1 / ppm, 0, -margin], [0, 1 / ppm, -margin], [0, 0, 1]])
    homography = calibration.camera.matrix() @ np.column_stack([rotation[:, 0], rotation[:, 1], translation]) @ to_pattern
    cam = calibration.camera
    return cv2.warpPerspective(texture, homography, (cam.width, cam.height), borderValue=90)


def pattern_stripe(calibration: Calibration, pattern, plane: Plane, angle_deg: float) -> tuple[np.ndarray, np.ndarray]:
    """Pixels of a laser's line across the pattern's corner grid, plus a few
    on the background that calibration must ignore."""
    rotation, translation = pattern_pose(calibration, pattern, angle_deg)
    width = (pattern.columns - 1) * pattern.square
    rows = np.linspace(0.0, (pattern.rows - 1) * pattern.square, 60)
    along = plane.normal @ rotation[:, 0]
    xs = (plane.distance - (plane.normal @ rotation[:, 1]) * rows - plane.normal @ translation) / along
    keep = (xs > 0) & (xs < width)
    local = np.column_stack([xs[keep], rows[keep], np.zeros(keep.sum())])
    u, v = project(local @ rotation.T + translation, calibration)
    stray_u, stray_v = np.full(5, 20.0), np.linspace(50, 250, 5)
    return np.concatenate([u, stray_u]), np.concatenate([v, stray_v])


def write_calibration_sweep(
    folder,
    calibration: Calibration,
    pattern,
    angles,
    laser_window: float = 25.0,
) -> None:
    """Stage a sweep as the app does: calibration_N.png and laser_N.json."""
    import json
    from pathlib import Path

    import cv2

    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    cam = calibration.camera
    for index, angle in enumerate(angles):
        cv2.imwrite(str(out / f"calibration_{index:05d}.png"), render_pattern(calibration, pattern, angle))
        lasers = []
        if abs(angle) <= laser_window:
            for laser, plane in enumerate(calibration.lasers):
                u, v = pattern_stripe(calibration, pattern, plane, angle)
                lasers.append({"laser": laser, "u": u.tolist(), "v": v.tolist()})
        step = {"angle": float(angle), "width": cam.width, "height": cam.height, "lasers": lasers}
        (out / f"laser_{index:05d}.json").write_text(json.dumps(step), encoding="utf-8")
