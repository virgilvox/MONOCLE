"""Pose from 3D-to-2D matches, and the back-projection that makes the 3D side.

Two-view essential-matrix pose needs many matches and real parallax, and has no
scale. When earlier frames have depth, their keypoints are 3D points in the
world, and a new frame's pose follows from matching its keypoints to them
(Perspective-n-Point): fewer matches suffice, the scale is the map's, and pure
rotation about the object is fine. Phase 1 measured why this matters: with only
the object's own features (a turned object, masked), the two-view tracker placed
58% of frames, and 4 of 36 on a mug.

Pose convention matches the rest of the sidecar: ``cfw`` is camera-from-world.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

# RANSAC defaults for PnP at full camera resolution.
REPROJECTION_PX = 3.0
RANSAC_ITERATIONS = 300
RANSAC_CONFIDENCE = 0.999
MIN_POINTS = 6


@dataclass(frozen=True)
class PnpPose:
    """A camera-from-world pose and the boolean inlier mask over the inputs."""

    cfw: np.ndarray
    inliers: np.ndarray


def backproject(pixels: np.ndarray, depths: np.ndarray, k: np.ndarray) -> np.ndarray:
    """Camera-frame 3D points for ``pixels`` (N, 2) at z-depths ``depths`` (N,)."""
    pixels = np.asarray(pixels, dtype=np.float64).reshape(-1, 2)
    depths = np.asarray(depths, dtype=np.float64).reshape(-1)
    x = (pixels[:, 0] - k[0, 2]) / k[0, 0]
    y = (pixels[:, 1] - k[1, 2]) / k[1, 1]
    return np.column_stack((x * depths, y * depths, depths))


def camera_to_world(points: np.ndarray, cfw: np.ndarray) -> np.ndarray:
    """Points from a camera frame into the world, given that camera's cfw."""
    rot, trans = cfw[:3, :3], cfw[:3, 3]
    return (np.asarray(points, dtype=np.float64) - trans) @ rot


def world_to_camera(points: np.ndarray, cfw: np.ndarray) -> np.ndarray:
    """World points into a camera frame."""
    return np.asarray(points, dtype=np.float64) @ cfw[:3, :3].T + cfw[:3, 3]


def solve_pnp(
    cv2: Any,
    world: np.ndarray,
    pixels: np.ndarray,
    k: np.ndarray,
    min_inliers: int,
    reprojection_px: float = REPROJECTION_PX,
) -> PnpPose | None:
    """Camera-from-world pose from world points and their pixels, or None.

    RANSAC over EPnP picks the inliers; Levenberg-Marquardt then refines on
    them. None when there are too few points, RANSAC fails, or fewer than
    ``min_inliers`` survive.
    """
    world = np.ascontiguousarray(world, dtype=np.float64).reshape(-1, 3)
    pixels = np.ascontiguousarray(pixels, dtype=np.float64).reshape(-1, 2)
    if len(world) < max(MIN_POINTS, min_inliers):
        return None
    ok, rvec, tvec, idx = cv2.solvePnPRansac(
        world,
        pixels,
        k,
        None,
        iterationsCount=RANSAC_ITERATIONS,
        reprojectionError=float(reprojection_px),
        confidence=RANSAC_CONFIDENCE,
        flags=cv2.SOLVEPNP_EPNP,
    )
    if not ok or idx is None or len(idx) < min_inliers:
        return None
    inliers = np.zeros(len(world), dtype=bool)
    inliers[idx.ravel()] = True
    rvec, tvec = cv2.solvePnPRefineLM(world[inliers], pixels[inliers], k, None, rvec, tvec)
    # Recount after refinement so the mask matches the pose returned.
    projected, _ = cv2.projectPoints(world, rvec, tvec, k, None)
    error = np.linalg.norm(projected.reshape(-1, 2) - pixels, axis=1)
    inliers = error <= reprojection_px
    if int(inliers.sum()) < min_inliers:
        return None
    cfw = np.eye(4, dtype=np.float64)
    cfw[:3, :3] = cv2.Rodrigues(rvec)[0]
    cfw[:3, 3] = np.asarray(tvec, dtype=np.float64).reshape(3)
    return PnpPose(cfw=cfw, inliers=inliers)
