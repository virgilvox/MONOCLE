"""From stripe pixels to points on the object.

A stripe pixel's camera ray meets its laser's plane at a point in the camera
frame. The platform transform takes that point into the platform frame, and
turning it back by the turntable angle puts every step's points in one frame.
"""

from __future__ import annotations

import numpy as np

from .calibration import Calibration, Camera
from .fit import Plane

# A ray this close to parallel with the laser plane gives no usable point.
MIN_INCIDENCE = 1e-3


def pixel_rays(u: np.ndarray, v: np.ndarray, camera: Camera) -> np.ndarray:
    """Camera rays (z = 1) through pixels, undistorted when the camera has
    distortion."""
    u = np.asarray(u, dtype=np.float64)
    v = np.asarray(v, dtype=np.float64)
    if any(camera.distortion):
        import cv2

        pixels = np.stack([u, v], axis=-1).reshape(-1, 1, 2)
        normalized = cv2.undistortPoints(pixels, camera.matrix(), np.array(camera.distortion))
        x, y = normalized[:, 0, 0], normalized[:, 0, 1]
    else:
        x = (u - camera.cx) / camera.fx
        y = (v - camera.cy) / camera.fy
    return np.column_stack([x, y, np.ones_like(x)])


def intersect_plane(rays: np.ndarray, plane: Plane) -> tuple[np.ndarray, np.ndarray]:
    """Where each ray from the camera center meets the plane. Returns the
    points and a mask of rays that meet it in front of the camera."""
    denom = rays @ plane.normal
    valid = np.abs(denom) > MIN_INCIDENCE
    scale = np.zeros(len(rays))
    scale[valid] = plane.distance / denom[valid]
    valid &= scale > 0
    return rays * scale[:, None], valid


def camera_to_platform(points: np.ndarray, calibration: Calibration) -> np.ndarray:
    """Camera-frame points into the platform frame."""
    return (np.asarray(points) - calibration.translation) @ calibration.rotation


def platform_to_camera(points: np.ndarray, calibration: Calibration) -> np.ndarray:
    return np.asarray(points) @ calibration.rotation.T + calibration.translation


def unturn(points: np.ndarray, angle_deg: float, direction: float = 1.0) -> np.ndarray:
    """Undo a turntable turn: rotate platform-frame points about z by minus
    the angle the platform turned."""
    theta = -np.radians(angle_deg) * direction
    c, s = np.cos(theta), np.sin(theta)
    rz = np.array([[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]])
    return np.asarray(points) @ rz.T


def triangulate_stripe(
    u: np.ndarray,
    v: np.ndarray,
    plane: Plane,
    angle_deg: float,
    calibration: Calibration,
    camera: Camera | None = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Points on the object, in the platform frame at angle zero, from one
    laser's stripe at one turntable angle. Returns the points and the mask of
    pixels that gave one."""
    cam = camera or calibration.camera
    rays = pixel_rays(u, v, cam)
    points, valid = intersect_plane(rays, plane)
    platform = camera_to_platform(points[valid], calibration)
    return unturn(platform, angle_deg, calibration.direction), valid
