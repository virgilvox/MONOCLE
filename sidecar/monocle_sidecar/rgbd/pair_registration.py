"""Registering two RGB-D frames: dense odometry for neighbours, and a
feature-based start for frames too far apart for odometry alone.

Conventions follow Open3D: a pair's ``transform`` maps points in the source
camera's frame into the target camera's frame (target-from-source), and its
``information`` is the 6x6 matrix the pose graph weighs the edge by.

The feature start ports the idea of Open3D's reconstruction system
(``examples/python/reconstruction_system/opencv_pose_estimation.py``, MIT):
ORB matches, lifted to 3D with each frame's depth, then a rigid RANSAC. It
differs where that code is fragile: points without depth are dropped instead
of placed at the origin, the RANSAC is seeded so a scan is repeatable, and
any rotation is accepted (the original refuses turns past 90 degrees).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

# Open3D's reconstruction default: depth more than this apart does not pair.
DEPTH_DIFF_MAX_M = 0.07
# ORB features per keyframe. Open3D uses 100 "to save time"; loop pairs see
# the scene from further apart, and a few hundred more cost little.
ORB_FEATURES = 400
# A 3D match within this of its partner after the rigid fit is an inlier.
RANSAC_INLIER_M = 0.03
RANSAC_ITERATIONS = 500
# Choosing between two dense alignments of the same pair, a match counts for
# one when it lands within this; the 2 cm measured on TUM teddy.
VOTE_INLIER_M = 0.02
# Fewer inliers than this and the feature start is not trusted.
MIN_INLIERS = 12


# The most a camera moves between two frames of a full-rate stream. Open3D's
# odometry reports success on thin depth with steps no hand makes: on TUM
# teddy (30 fps, true steps 1 to 3 degrees) it returned 21 to 148 degree
# steps as the valid depth thinned out.
MAX_STEP_DEG = 10.0
MAX_STEP_M = 0.1


@dataclass(frozen=True)
class PairResult:
    success: bool
    transform: np.ndarray  # target-from-source, 4x4
    information: np.ndarray  # 6x6


@dataclass(frozen=True)
class Features:
    """A frame's ORB keypoints (pixels) and descriptors."""

    points: np.ndarray  # (N, 2) float
    descriptors: np.ndarray | None


def within(transform: np.ndarray, reference: np.ndarray, max_deg: float, max_m: float) -> bool:
    """Whether ``transform`` differs from ``reference`` by at most this much."""
    delta = np.linalg.inv(reference) @ transform
    rotation = np.degrees(np.arccos(np.clip((np.trace(delta[:3, :3]) - 1) / 2, -1.0, 1.0)))
    return rotation <= max_deg and float(np.linalg.norm(delta[:3, 3])) <= max_m


def plausible_step(transform: np.ndarray, max_deg: float = MAX_STEP_DEG, max_m: float = MAX_STEP_M) -> bool:
    """Whether a frame-to-frame step is one a camera could make."""
    return within(transform, np.eye(4), max_deg, max_m)


def odometry_option(o3d: Any, depth_min: float, depth_max: float) -> Any:
    option = o3d.pipelines.odometry.OdometryOption()
    option.depth_diff_max = DEPTH_DIFF_MAX_M
    option.depth_min = depth_min
    option.depth_max = depth_max
    return option


def odometry(o3d: Any, source: Any, target: Any, intrinsic: Any, start: np.ndarray, option: Any) -> PairResult:
    """Dense RGB-D odometry (photometric and geometric terms) from ``start``."""
    odo = o3d.pipelines.odometry
    ok, transform, information = odo.compute_rgbd_odometry(
        source, target, intrinsic, np.asarray(start, dtype=np.float64), odo.RGBDOdometryJacobianFromHybridTerm(), option
    )
    return PairResult(bool(ok), np.asarray(transform, dtype=np.float64), np.asarray(information, dtype=np.float64))


def orb_features(gray: np.ndarray) -> Features:
    """ORB keypoints of an 8-bit grey image."""
    import cv2

    orb = cv2.ORB_create(nfeatures=ORB_FEATURES, scoreType=cv2.ORB_HARRIS_SCORE)
    keypoints, descriptors = orb.detectAndCompute(gray, None)
    points = np.array([kp.pt for kp in keypoints], dtype=np.float64).reshape(-1, 2)
    return Features(points, descriptors)


def lift(points: np.ndarray, depth: np.ndarray, k: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """3D camera-frame points for pixel ``points`` with a depth reading, and
    which of the inputs had one (nearest pixel; depth 0 is no reading)."""
    h, w = depth.shape
    u = np.clip(np.round(points[:, 0]).astype(int), 0, w - 1)
    v = np.clip(np.round(points[:, 1]).astype(int), 0, h - 1)
    z = depth[v, u].astype(np.float64)
    valid = z > 0
    x = (points[valid, 0] - k[0, 2]) * z[valid] / k[0, 0]
    y = (points[valid, 1] - k[1, 2]) * z[valid] / k[1, 1]
    return np.stack([x, y, z[valid]], axis=1), valid


def rigid_fit(source: np.ndarray, target: np.ndarray) -> np.ndarray:
    """Least-squares rigid ``target ~= R @ source + t`` (Kabsch), as 4x4."""
    mu_s, mu_t = source.mean(axis=0), target.mean(axis=0)
    h = (source - mu_s).T @ (target - mu_t)
    u, _, vt = np.linalg.svd(h)
    d = np.sign(np.linalg.det(vt.T @ u.T))
    rotation = vt.T @ np.diag([1.0, 1.0, d]) @ u.T
    out = np.eye(4)
    out[:3, :3] = rotation
    out[:3, 3] = mu_t - rotation @ mu_s
    return out


def rigid_ransac(source: np.ndarray, target: np.ndarray, rng: np.random.Generator) -> tuple[np.ndarray, int]:
    """The rigid transform most 3D matches agree on, refit on its inliers,
    and the inlier count."""
    n = len(source)
    if n < 3:
        return np.eye(4), 0
    best, best_count = np.eye(4), 0
    for _ in range(RANSAC_ITERATIONS):
        pick = rng.choice(n, 3, replace=False)
        transform = rigid_fit(source[pick], target[pick])
        moved = source @ transform[:3, :3].T + transform[:3, 3]
        count = int((np.linalg.norm(moved - target, axis=1) < RANSAC_INLIER_M).sum())
        if count > best_count:
            best, best_count = transform, count
    if best_count >= 3:
        moved = source @ best[:3, :3].T + best[:3, 3]
        inliers = np.linalg.norm(moved - target, axis=1) < RANSAC_INLIER_M
        best = rigid_fit(source[inliers], target[inliers])
    return best, best_count


def matched_points(
    source: Features,
    target: Features,
    source_depth: np.ndarray,
    target_depth: np.ndarray,
    k: np.ndarray,
) -> tuple[np.ndarray, np.ndarray] | None:
    """The 3D points of cross-checked ORB matches where both frames have
    depth, each in its own camera's frame, or None when too few match."""
    import cv2

    if source.descriptors is None or target.descriptors is None:
        return None
    matches = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True).match(source.descriptors, target.descriptors)
    if len(matches) < MIN_INLIERS:
        return None
    src_px = source.points[[m.queryIdx for m in matches]]
    tgt_px = target.points[[m.trainIdx for m in matches]]
    src_xyz, src_ok = lift(src_px, source_depth, k)
    tgt_xyz, tgt_ok = lift(tgt_px, target_depth, k)
    both = src_ok & tgt_ok
    # lift() kept only the points with depth; re-index both sides to the pairs where each has it.
    src_index = np.cumsum(src_ok) - 1
    tgt_index = np.cumsum(tgt_ok) - 1
    return src_xyz[src_index[both]], tgt_xyz[tgt_index[both]]


def agreement(transform: np.ndarray, pairs: tuple[np.ndarray, np.ndarray], inlier_m: float = VOTE_INLIER_M) -> int:
    """How many matched 3D pairs ``transform`` (target-from-source) brings
    within ``inlier_m`` of each other."""
    source, target = pairs
    moved = source @ transform[:3, :3].T + transform[:3, 3]
    return int((np.linalg.norm(moved - target, axis=1) < inlier_m).sum())


def feature_start(
    source: Features,
    target: Features,
    source_depth: np.ndarray,
    target_depth: np.ndarray,
    k: np.ndarray,
    rng: np.random.Generator,
) -> np.ndarray | None:
    """A target-from-source guess from ORB matches, or None when too few agree."""
    pairs = matched_points(source, target, source_depth, target_depth, k)
    if pairs is None:
        return None
    transform, inliers = rigid_ransac(pairs[0], pairs[1], rng)
    return transform if inliers >= MIN_INLIERS else None


def register_distant(
    o3d: Any,
    source: Any,
    target: Any,
    intrinsic: Any,
    option: Any,
    start: np.ndarray | None,
) -> PairResult:
    """Odometry from a feature start; a failed start fails the pair."""
    if start is None:
        return PairResult(False, np.eye(4), np.eye(6))
    return odometry(o3d, source, target, intrinsic, start, option)
