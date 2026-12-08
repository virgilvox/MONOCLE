"""Two-view geometry: ORB matches between two frames and the motion between them.

The live engine, the visual odometry chain, and loop closure all run the same
steps (Lowe ratio-tested Hamming matches, then a RANSAC essential matrix and
``recoverPose``). They differ only in thresholds, which stay with the callers
(see ``pose/gates.py``). The steps live here once.

Pose convention: ``relative_pose`` returns the motion that maps a point in the
first camera's frame into the second camera's frame (second-from-first), with a
unit-length translation. ``compose_camera_from_world`` chains it onto a running
camera-from-world pose.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

# RANSAC settings for the essential matrix, shared by every caller.
RANSAC_PROB = 0.999
RANSAC_THRESHOLD_PX = 1.0


@dataclass(frozen=True)
class RelativePose:
    """Second-from-first motion: ``rot`` (3, 3), ``unit_t`` (3,), and the
    boolean ``inliers`` mask over the input correspondences."""

    rot: np.ndarray
    unit_t: np.ndarray
    inliers: np.ndarray


def camera_matrix(intrinsics: dict) -> np.ndarray:
    """The 3x3 pinhole matrix K from ``fx, fy, cx, cy``."""
    return np.array(
        [
            [intrinsics["fx"], 0.0, intrinsics["cx"]],
            [0.0, intrinsics["fy"], intrinsics["cy"]],
            [0.0, 0.0, 1.0],
        ],
        dtype=np.float64,
    )


def hamming_matcher(cv2: Any) -> Any:
    """A brute-force Hamming matcher for ORB descriptors."""
    return cv2.BFMatcher(cv2.NORM_HAMMING)


def ratio_matches(
    matcher: Any,
    desc_a: np.ndarray | None,
    desc_b: np.ndarray | None,
    ratio: float,
    min_matches: int,
) -> tuple[np.ndarray, np.ndarray] | None:
    """Indices of Lowe ratio-tested matches as ``(idx_a, idx_b)``, or None.

    None when either side has fewer than two descriptors (the two-nearest test
    needs two) or fewer than ``min_matches`` matches survive the ratio test.
    """
    if desc_a is None or desc_b is None or len(desc_a) < 2 or len(desc_b) < 2:
        return None
    pairs = [p for p in matcher.knnMatch(desc_a, desc_b, k=2) if len(p) == 2]
    good = [m for m, n in pairs if m.distance < ratio * n.distance]
    if len(good) < min_matches:
        return None
    idx_a = np.array([m.queryIdx for m in good], dtype=np.int64)
    idx_b = np.array([m.trainIdx for m in good], dtype=np.int64)
    return idx_a, idx_b


def keypoint_array(keypoints: Any) -> np.ndarray:
    """(N, 2) float64 pixel positions from OpenCV keypoints or an existing array."""
    if isinstance(keypoints, np.ndarray):
        return keypoints.astype(np.float64, copy=False).reshape(-1, 2)
    return np.array([kp.pt for kp in keypoints], dtype=np.float64).reshape(-1, 2)


def relative_pose(
    cv2: Any, pts_a: np.ndarray, pts_b: np.ndarray, k: np.ndarray, min_inliers: int
) -> RelativePose | None:
    """Second-from-first motion from matched pixels, or None.

    Both views share the one camera matrix ``k`` (``findEssentialMat`` takes a
    single K). None when the essential matrix is degenerate or fewer than
    ``min_inliers`` correspondences survive RANSAC and the cheirality check.
    """
    pts_a = np.asarray(pts_a, dtype=np.float64)
    pts_b = np.asarray(pts_b, dtype=np.float64)
    if len(pts_a) < 5:
        return None
    essential, mask = cv2.findEssentialMat(
        pts_a, pts_b, k, method=cv2.RANSAC, prob=RANSAC_PROB, threshold=RANSAC_THRESHOLD_PX
    )
    if essential is None or essential.shape != (3, 3):
        return None
    _, rot, trans, mask = cv2.recoverPose(essential, pts_a, pts_b, k, mask=mask)
    inliers = mask.ravel() > 0
    if int(inliers.sum()) < min_inliers:
        return None
    return RelativePose(
        rot=rot.astype(np.float64), unit_t=trans.reshape(3).astype(np.float64), inliers=inliers
    )


def compose_camera_from_world(prev_cfw: np.ndarray, rel_r: np.ndarray, rel_t: np.ndarray) -> np.ndarray:
    """Chain a second-from-first motion onto the first camera's camera-from-world.

    The relative motion maps points from the previous camera into the current
    one, so left-multiplying the running world-to-camera transform by it gives
    the current camera's world-to-camera transform.
    """
    rel = np.eye(4, dtype=np.float64)
    rel[:3, :3] = rel_r
    rel[:3, 3] = np.asarray(rel_t, dtype=np.float64).reshape(3)
    return rel @ prev_cfw
