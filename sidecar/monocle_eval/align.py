"""Similarity alignment between an estimated camera track and ground truth.

A monocular reconstruction lives in its own frame (the first placed camera) at
an arbitrary scale. To score it, map that frame onto the fixture's object frame
with one similarity transform (rotation, translation, uniform scale), found from
the camera centers. Pure numpy.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

# Below this spread (in the estimate's own units, relative to its mean distance
# from the anchor) the estimated centers are treated as one point: the track did
# not move, and no alignment is meaningful.
_DEGENERATE_SPREAD = 1e-6


@dataclass(frozen=True)
class Alignment:
    """``matrix`` maps estimated-world points into the object frame."""

    matrix: np.ndarray
    scale: float
    method: str  # "umeyama" or "anchor"


def camera_center(camera_from_world: np.ndarray) -> np.ndarray:
    rotation = camera_from_world[:3, :3]
    return -rotation.T @ camera_from_world[:3, 3]


def similarity_matrix(scale: float, rotation: np.ndarray, translation: np.ndarray) -> np.ndarray:
    matrix = np.eye(4)
    matrix[:3, :3] = scale * rotation
    matrix[:3, 3] = translation
    return matrix


def umeyama(src: np.ndarray, dst: np.ndarray, with_scale: bool = True):
    """Least-squares (s, R, t) with ``dst ~= s * R @ src + t`` (Umeyama 1991)."""
    src = np.asarray(src, dtype=np.float64)
    dst = np.asarray(dst, dtype=np.float64)
    mu_src, mu_dst = src.mean(axis=0), dst.mean(axis=0)
    a, b = src - mu_src, dst - mu_dst
    var_src = (a**2).sum() / len(src)
    cov = b.T @ a / len(src)
    u, d, vt = np.linalg.svd(cov)
    sign = np.eye(3)
    if np.linalg.det(u) * np.linalg.det(vt) < 0:
        sign[2, 2] = -1.0
    rotation = u @ sign @ vt
    scale = float(np.trace(np.diag(d) @ sign) / var_src) if with_scale and var_src > 0 else 1.0
    translation = mu_dst - scale * rotation @ mu_src
    return scale, rotation, translation


def align_track(
    estimated: dict[int, np.ndarray], truth: dict[int, np.ndarray]
) -> Alignment | None:
    """Align an estimated camera-from-world track to camera-from-object truth.

    Uses Umeyama on the camera centers when at least three frames are shared and
    they are not collinear. With exactly two, it anchors on the first shared
    frame (its estimated and true camera frames coincide) and takes the scale
    from the baseline length. Returns None when nothing can be aligned.
    """
    shared = sorted(set(estimated) & set(truth))
    if len(shared) < 2:
        return None
    est = np.array([camera_center(estimated[i]) for i in shared])
    gt = np.array([camera_center(truth[i]) for i in shared])
    spread = np.linalg.norm(est - est.mean(axis=0), axis=1).max()
    if spread < _DEGENERATE_SPREAD:
        return None

    if len(shared) >= 3 and np.linalg.matrix_rank(est - est.mean(axis=0), tol=1e-9 * spread) >= 2:
        scale, rotation, translation = umeyama(est, gt)
        return Alignment(similarity_matrix(scale, rotation, translation), scale, "umeyama")

    first = shared[0]
    est_base = np.linalg.norm(est[1] - est[0])
    gt_base = np.linalg.norm(gt[1] - gt[0])
    if est_base <= 0:
        return None
    scale = gt_base / est_base
    # x_obj = inv(G_a) @ S @ E_a @ x_est: through the anchor camera's own frame.
    scaling = np.diag([scale, scale, scale, 1.0])
    matrix = np.linalg.inv(truth[first]) @ scaling @ estimated[first]
    return Alignment(matrix, scale, "anchor")


def transform_points(matrix: np.ndarray, points: np.ndarray) -> np.ndarray:
    return points @ matrix[:3, :3].T + matrix[:3, 3]
