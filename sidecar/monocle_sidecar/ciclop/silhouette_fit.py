"""Correcting the platform geometry from the views' own silhouettes.

With the right geometry, the shape carved from every view's object mask
(the visual hull) reprojects onto each mask almost exactly. With the wrong
one, the views disagree and the hull shrinks away from them. So the geometry
is the one that makes them agree best: a direct search over the axis tilt,
its roll, where the platform center sits, and which way the platform turns.

The distance to the platform is not searched. Outlines alone cannot tell it:
scaling the whole scene about the camera leaves every outline the same. It
stays at the calibration's (or the stock Ciclop's 320 mm), so the model's
size is as right as that distance, while its shape is set by the outlines.

On the owner's Ciclop the stock geometry gave a mean agreement (IoU) of 0.6;
the search found the platform turning the other way and its axis leaning
9 degrees toward the camera, for 0.85: every view placed, and a hull with
the toy's ears, goggles and clip.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import replace

import numpy as np

from .turntable import Geometry, rotation_z

# The search runs at a quarter of the frame and 4 mm voxels: about 0.1 s a try.
FIT_SCALE = 4
FIT_VOXEL_MM = 4.0
# The volume searched for the object, in the platform frame (mm).
REACH_RADIUS_MM = 105.0
REACH_HEIGHT_MM = 210.0
# Steps for (center x, center y) in mm and (tilt, roll) in degrees; halved each round.
FIRST_STEPS = (16.0, 16.0, 8.0, 4.0)
ROUNDS = 5


def object_volume(voxel_mm: float) -> np.ndarray:
    """Voxel centers (N, 3) of the space above the platform an object can fill."""
    span = np.arange(-REACH_RADIUS_MM, REACH_RADIUS_MM + 1e-9, voxel_mm)
    heights = np.arange(voxel_mm / 2.0, REACH_HEIGHT_MM, voxel_mm)
    x, y, z = np.meshgrid(span, span, heights, indexing="ij")
    points = np.stack([x.ravel(), y.ravel(), z.ravel()], axis=1)
    return points[np.hypot(points[:, 0], points[:, 1]) <= REACH_RADIUS_MM]


def carve(
    points: np.ndarray,
    masks: Sequence[np.ndarray | None],
    angles: Sequence[float],
    geometry: Geometry,
    misses: int = 0,
) -> np.ndarray:
    """Which ``points`` fall inside the masks of all but ``misses`` views
    (views with no mask are skipped)."""
    missed = np.zeros(len(points), dtype=np.int32)
    alive = np.arange(len(points))
    for mask, angle in zip(masks, angles):
        if mask is None or alive.size == 0:
            continue
        u, v, z = geometry.project(points[alive], angle)
        height, width = mask.shape
        with np.errstate(invalid="ignore"):
            ui, vi = np.round(u), np.round(v)
            ok = (z > 0) & (ui >= 0) & (ui < width) & (vi >= 0) & (vi < height)
        hit = np.zeros(alive.size, dtype=bool)
        hit[ok] = mask[vi[ok].astype(np.int64), ui[ok].astype(np.int64)]
        missed[alive[~hit]] += 1
        alive = alive[missed[alive] <= misses]
    inside = np.zeros(len(points), dtype=bool)
    inside[alive] = True
    return inside


def agreement(
    points: np.ndarray, masks: Sequence[np.ndarray | None], angles: Sequence[float], geometry: Geometry, voxel_mm: float
) -> float:
    """Mean IoU between each mask and the hull carved from all of them."""
    import cv2

    hull = points[carve(points, masks, angles, geometry)]
    distance = float(np.linalg.norm(geometry.translation))
    # A voxel covers about this many pixels; close the projected centers by it.
    footprint = int(np.ceil(geometry.k[0, 0] * voxel_mm / max(distance, 1.0))) + 1
    kernel = np.ones((footprint, footprint), np.uint8)
    scores = []
    for mask, angle in zip(masks, angles):
        if mask is None:
            continue
        silhouette = np.zeros(mask.shape, np.uint8)
        if len(hull):
            u, v, z = geometry.project(hull, angle)
            with np.errstate(invalid="ignore"):
                ui, vi = np.round(u), np.round(v)
                ok = (z > 0) & (ui >= 0) & (ui < mask.shape[1]) & (vi >= 0) & (vi < mask.shape[0])
            silhouette[vi[ok].astype(np.int64), ui[ok].astype(np.int64)] = 1
            silhouette = cv2.morphologyEx(silhouette, cv2.MORPH_CLOSE, kernel)
        drawn = silhouette.astype(bool)
        union = np.count_nonzero(drawn | mask)
        scores.append(np.count_nonzero(drawn & mask) / union if union else 0.0)
    return float(np.mean(scores)) if scores else 0.0


def adjusted(base: Geometry, params: Sequence[float], direction: float) -> Geometry:
    """``base`` with its center moved sideways at the same distance, its axis
    tilted about the camera x axis and rolled about the camera z axis."""
    dx, dy, tilt, roll = params
    distance = float(np.linalg.norm(base.translation))
    center = base.translation + np.array([dx, dy, 0.0])
    center = center * distance / float(np.linalg.norm(center))
    c, s = np.cos(np.radians(tilt)), np.sin(np.radians(tilt))
    tilt_x = np.array([[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]])
    rotation = tilt_x @ rotation_z(np.radians(roll)) @ base.rotation
    return replace(base, rotation=rotation, translation=center, direction=direction)


def fit_geometry(
    base: Geometry,
    masks: Sequence[np.ndarray | None],
    angles: Sequence[float],
    search: bool = True,
) -> Geometry:
    """The geometry the views agree on best. With ``search`` off (a measured
    calibration) only the turn direction is chosen; otherwise the axis and
    center are searched too, starting from ``base``."""
    scale = FIT_SCALE
    small_masks = [None if m is None else m[::scale, ::scale] for m in masks]
    k = base.k.copy()
    k[:2] /= scale
    small = replace(base, k=k, width=base.width // scale, height=base.height // scale)
    points = object_volume(FIT_VOXEL_MM)

    def score(params: Sequence[float], direction: float) -> float:
        return agreement(points, small_masks, angles, adjusted(small, params, direction), FIT_VOXEL_MM)

    best: tuple[float, np.ndarray, float] | None = None
    for direction in (base.direction, -base.direction):
        params = np.zeros(4)
        current = score(params, direction)
        if search:
            steps = np.array(FIRST_STEPS)
            for _ in range(ROUNDS):
                improved = True
                while improved:
                    improved = False
                    for i in range(len(params)):
                        for sign in (1.0, -1.0):
                            trial = params.copy()
                            trial[i] += sign * steps[i]
                            value = score(trial, direction)
                            if value > current + 1e-4:
                                params, current, improved = trial, value, True
                steps = steps / 2.0
        if best is None or current > best[0]:
            best = (current, params, direction)
    assert best is not None
    value, params, direction = best
    fitted = adjusted(base, params, direction)
    return replace(fitted, agreement=value, source=f"{base.source}+silhouettes" if search else base.source)
