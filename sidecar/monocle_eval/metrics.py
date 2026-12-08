"""Scores for a reconstruction against fixture ground truth.

Four groups, following the plan's test strategy (docs/OVERHAUL-PLAN.md section 7):

* pose: how many frames were placed, relative rotation error between
  consecutive placed frames (scale and alignment free), and absolute trajectory
  error after similarity alignment.
* surface: Tanks and Temples style precision, recall, and F-score at a distance
  threshold, plus a symmetric Chamfer distance.
* mesh health: connected components, the largest one's share, watertightness.
* depth drift: how far a depth map built with one frozen disparity affine (the
  live engine's assumption) strays from truth over a capture, next to the best
  case of refitting the affine on every frame.

Everything takes plain arrays. Nearest-neighbour search uses scipy or Open3D
when present and falls back to chunked brute force, so the math tests run on a
numpy-only install.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from .align import Alignment, align_track, camera_center, transform_points

# The live engine's metric depth window, after its scale normalization.
DEPTH_WINDOW_M = (0.05, 2.0)


# --------------------------------------------------------------------------
# Pose


def rotation_angle_deg(rotation: np.ndarray) -> float:
    """Rotation angle in degrees. atan2 of sine and cosine stays accurate near
    zero, where arccos of the trace alone loses about 1e-6 degrees."""
    cos = (np.trace(rotation) - 1.0) / 2.0
    skew = rotation - rotation.T
    sin = np.linalg.norm([skew[2, 1], skew[0, 2], skew[1, 0]]) / 2.0
    return float(np.degrees(np.arctan2(sin, cos)))


def longest_run(indices: list[int]) -> int:
    best = run = 0
    previous = None
    for index in indices:
        run = run + 1 if previous is not None and index == previous + 1 else 1
        best = max(best, run)
        previous = index
    return best


def pose_metrics(
    estimated: dict[int, np.ndarray], truth: dict[int, np.ndarray], total_frames: int
) -> tuple[dict[str, Any], Alignment | None]:
    """Pose scores and the alignment used for them.

    ``estimated`` holds camera-from-world for placed frames; ``truth`` holds
    camera-from-object for every frame.
    """
    placed = sorted(set(estimated) & set(truth))
    out: dict[str, Any] = {
        "placed": len(placed),
        "total": total_frames,
        "placed_ratio": len(placed) / total_frames if total_frames else 0.0,
        "longest_run": longest_run(placed),
        "rel_rot_err_median_deg": None,
        "rel_rot_err_max_deg": None,
        "ate_rmse_mm": None,
        "alignment": None,
    }
    errors = []
    for i, j in zip(placed, placed[1:]):
        rel_est = estimated[j][:3, :3] @ estimated[i][:3, :3].T
        rel_gt = truth[j][:3, :3] @ truth[i][:3, :3].T
        errors.append(rotation_angle_deg(rel_est.T @ rel_gt))
    if errors:
        out["rel_rot_err_median_deg"] = float(np.median(errors))
        out["rel_rot_err_max_deg"] = float(np.max(errors))

    alignment = align_track(estimated, truth)
    if alignment is not None:
        est = np.array([camera_center(estimated[i]) for i in placed])
        gt = np.array([camera_center(truth[i]) for i in placed])
        residual = transform_points(alignment.matrix, est) - gt
        out["ate_rmse_mm"] = float(np.sqrt((residual**2).sum(axis=1).mean()) * 1000.0)
        out["alignment"] = alignment.method
    return out, alignment


# --------------------------------------------------------------------------
# Surface


def nearest_distances(query: np.ndarray, reference: np.ndarray) -> np.ndarray:
    """Distance from each query point to its nearest reference point."""
    query = np.asarray(query, dtype=np.float64)
    reference = np.asarray(reference, dtype=np.float64)
    if len(reference) == 0:
        return np.full(len(query), np.inf)
    try:
        from scipy.spatial import cKDTree

        return cKDTree(reference).query(query, k=1)[0]
    except ImportError:
        pass
    try:
        import open3d as o3d

        q = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(query))
        r = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(reference))
        return np.asarray(q.compute_point_cloud_distance(r))
    except ImportError:
        pass
    out = np.empty(len(query))
    for start in range(0, len(query), 512):
        chunk = query[start : start + 512]
        d2 = ((chunk[:, None, :] - reference[None, :, :]) ** 2).sum(axis=-1)
        out[start : start + 512] = np.sqrt(d2.min(axis=1))
    return out


def surface_metrics(recon: np.ndarray, truth: np.ndarray, tau: float) -> dict[str, float]:
    """Precision, recall, and F-score at ``tau`` meters, plus Chamfer in mm."""
    if len(recon) == 0 or len(truth) == 0:
        return {"precision": 0.0, "recall": 0.0, "fscore": 0.0, "chamfer_mm": None}
    to_truth = nearest_distances(recon, truth)
    to_recon = nearest_distances(truth, recon)
    precision = float((to_truth < tau).mean())
    recall = float((to_recon < tau).mean())
    fscore = 2 * precision * recall / (precision + recall) if precision + recall > 0 else 0.0
    chamfer = float((to_truth.mean() + to_recon.mean()) / 2.0 * 1000.0)
    return {"precision": precision, "recall": recall, "fscore": fscore, "chamfer_mm": chamfer}


def object_region(points: np.ndarray, lo: np.ndarray, hi: np.ndarray, margin: float, floor_z: float):
    """Mask of points inside the object's box (grown by ``margin``) and above the
    floor, so the plate and table are not scored as object surface."""
    inside = np.all((points >= lo - margin) & (points <= hi + margin), axis=1)
    return inside & (points[:, 2] > floor_z)


# --------------------------------------------------------------------------
# Mesh health


def mesh_health(vertices: np.ndarray, faces: np.ndarray) -> dict[str, Any]:
    out: dict[str, Any] = {
        "triangles": int(len(faces)),
        "components": 0,
        "largest_fraction": 0.0,
        "watertight": False,
    }
    if len(faces) == 0:
        return out
    import trimesh

    mesh = trimesh.Trimesh(vertices=vertices, faces=faces, process=True)
    labels = trimesh.graph.connected_component_labels(mesh.face_adjacency, node_count=len(mesh.faces))
    counts = np.bincount(labels)
    out["components"] = int(len(counts))
    out["largest_fraction"] = float(counts.max() / counts.sum())
    out["watertight"] = bool(mesh.is_watertight)
    return out


# --------------------------------------------------------------------------
# Depth drift


def fit_inverse_depth_affine(disparity: np.ndarray, depth: np.ndarray) -> tuple[float, float] | None:
    """Least-squares ``1/depth ~= a * disparity + b`` over pixels with depth."""
    valid = (depth > DEPTH_WINDOW_M[0]) & (depth < DEPTH_WINDOW_M[1]) & np.isfinite(disparity)
    if valid.sum() < 16:
        return None
    design = np.column_stack((disparity[valid], np.ones(int(valid.sum()))))
    (a, b), *_ = np.linalg.lstsq(design, 1.0 / depth[valid], rcond=None)
    return float(a), float(b)


def _relative_depth_error(affine: tuple[float, float], disparity, depth, region) -> float | None:
    a, b = affine
    sel = region & (depth > 0)
    if not sel.any():
        return None
    inverse = a * disparity[sel] + b
    with np.errstate(divide="ignore"):
        predicted = np.where(inverse > 1e-9, 1.0 / inverse, np.inf)
    return float(np.median(np.abs(predicted - depth[sel]) / depth[sel]))


def depth_drift(
    disparities: dict[int, np.ndarray], depths: dict[int, np.ndarray], masks: dict[int, np.ndarray]
) -> dict[str, Any]:
    """Per-frame median relative depth error on the object, two ways.

    ``frozen``: one affine fit on the first frame, reused for every frame. This is
    what the live engine does, so its growth over the capture is the drift.
    ``refit``: a fresh affine per frame, the best a per-frame scale could do. The
    gap between the two is what a per-frame scale stage would recover.
    """
    order = sorted(set(disparities) & set(depths) & set(masks))
    if not order:
        return {"frames": 0}
    first = order[0]
    frozen_affine = fit_inverse_depth_affine(disparities[first], depths[first])
    frozen, refit = [], []
    for index in order:
        disp, depth, mask = disparities[index], depths[index], masks[index]
        if frozen_affine is not None:
            frozen.append(_relative_depth_error(frozen_affine, disp, depth, mask))
        own = fit_inverse_depth_affine(disp, depth)
        refit.append(_relative_depth_error(own, disp, depth, mask) if own else None)
    frozen = [e for e in frozen if e is not None]
    refit = [e for e in refit if e is not None]
    return {
        "frames": len(order),
        "frozen_median": float(np.median(frozen)) if frozen else None,
        "frozen_max": float(np.max(frozen)) if frozen else None,
        "refit_median": float(np.median(refit)) if refit else None,
        "refit_max": float(np.max(refit)) if refit else None,
        "frozen_per_frame": frozen,
        "refit_per_frame": refit,
    }
