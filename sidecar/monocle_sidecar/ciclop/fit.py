"""Least-squares fits the calibration needs: planes and circles in 3D."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class Plane:
    """The plane n . x = d, with n a unit vector."""

    normal: np.ndarray
    distance: float
    # RMS distance of the fitted points from the plane, in the points' units.
    rms: float = 0.0


def fit_plane(points: np.ndarray) -> Plane:
    """Total least squares: the plane through the centroid whose normal is the
    direction of least spread."""
    pts = np.asarray(points, dtype=np.float64).reshape(-1, 3)
    if len(pts) < 3:
        raise ValueError("a plane needs at least three points")
    centroid = pts.mean(axis=0)
    _, singular, vt = np.linalg.svd(pts - centroid, full_matrices=False)
    normal = vt[-1]
    rms = float(singular[-1] / np.sqrt(len(pts)))
    return Plane(normal=normal, distance=float(normal @ centroid), rms=rms)


def ransac_plane(
    points: np.ndarray,
    threshold: float,
    iterations: int = 200,
    seed: int = 0,
) -> tuple[Plane, np.ndarray]:
    """A plane robust to stray points: the three-point plane with the most
    points within ``threshold``, refit on those. Returns the plane and the
    inlier mask."""
    pts = np.asarray(points, dtype=np.float64).reshape(-1, 3)
    if len(pts) < 3:
        raise ValueError("a plane needs at least three points")
    rng = np.random.default_rng(seed)
    best = np.ones(len(pts), dtype=bool)
    best_count = -1
    for _ in range(iterations):
        sample = pts[rng.choice(len(pts), 3, replace=False)]
        normal = np.cross(sample[1] - sample[0], sample[2] - sample[0])
        length = np.linalg.norm(normal)
        if length < 1e-9:
            continue
        normal /= length
        inliers = np.abs(pts @ normal - normal @ sample[0]) < threshold
        count = int(inliers.sum())
        if count > best_count:
            best, best_count = inliers, count
    if best.sum() < 3:
        best = np.ones(len(pts), dtype=bool)
    return fit_plane(pts[best]), best


def ransac_line(
    points: np.ndarray,
    threshold: float,
    iterations: int = 200,
    seed: int = 0,
) -> np.ndarray:
    """The inlier mask of the two-point 3D line with the most points within
    ``threshold`` of it. All False when there are fewer than two points."""
    pts = np.asarray(points, dtype=np.float64).reshape(-1, 3)
    best = np.zeros(len(pts), dtype=bool)
    if len(pts) < 2:
        return best
    rng = np.random.default_rng(seed)
    for _ in range(iterations):
        a, b = pts[rng.choice(len(pts), 2, replace=False)]
        direction = b - a
        length = np.linalg.norm(direction)
        if length < 1e-9:
            continue
        direction /= length
        offset = pts - a
        distance = np.linalg.norm(offset - np.outer(offset @ direction, direction), axis=1)
        inliers = distance < threshold
        if inliers.sum() > best.sum():
            best = inliers
    return best


def fit_circle(points: np.ndarray, normal: np.ndarray) -> tuple[np.ndarray, float, float]:
    """The circle through points that lie near a plane with this normal.

    Projects the points into the plane and solves the algebraic circle fit
    (Kasa): x^2 + y^2 + a x + b y + c = 0 in least squares. Returns the center
    in 3D (at the points' mean height along the normal), the radius, and the RMS
    radial residual.
    """
    pts = np.asarray(points, dtype=np.float64).reshape(-1, 3)
    if len(pts) < 3:
        raise ValueError("a circle needs at least three points")
    n = np.asarray(normal, dtype=np.float64)
    n = n / np.linalg.norm(n)
    e1, e2 = plane_basis(n)
    centroid = pts.mean(axis=0)
    local = pts - centroid
    x, y = local @ e1, local @ e2
    design = np.column_stack([x, y, np.ones_like(x)])
    (a, b, c), *_ = np.linalg.lstsq(design, -(x * x + y * y), rcond=None)
    cx, cy = -a / 2.0, -b / 2.0
    radius = float(np.sqrt(max(cx * cx + cy * cy - c, 0.0)))
    residual = np.hypot(x - cx, y - cy) - radius
    center = centroid + cx * e1 + cy * e2
    return center, radius, float(np.sqrt(np.mean(residual * residual)))


def plane_basis(normal: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Two unit vectors spanning the plane with this normal, right-handed with
    it (e1 x e2 = normal)."""
    n = np.asarray(normal, dtype=np.float64)
    n = n / np.linalg.norm(n)
    helper = np.array([1.0, 0.0, 0.0]) if abs(n[0]) < 0.9 else np.array([0.0, 1.0, 0.0])
    e1 = np.cross(helper, n)
    e1 /= np.linalg.norm(e1)
    e2 = np.cross(n, e1)
    return e1, e2
