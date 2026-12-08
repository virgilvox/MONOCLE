"""Fitting one frame's depth to the map's geometry.

Depth Anything V2 gives disparity up to an unknown affine per frame, and that
affine drifts as the view changes. These functions measure a frame's depth
against map points it sees, for two uses: a scale check while tracking (does
this frame's depth agree with where the map says its points are?) and the
frame's own disparity-to-depth map at fusion time.

Pure functions of arrays; no map, no tracker state.
"""

from __future__ import annotations

import numpy as np

from ..geometry.pnp import world_to_camera
from ..pose.metric_scale import DepthAffine, sample_nearest
from ..pose.scale_align import fit_scale_shift

# A scale needs this many points with depth on both sides to be measured.
MIN_SCALE_SAMPLES = 8
# Against the first frame's affine, only scales outside this are implausible.
SCALE_LIMITS = (0.25, 4.0)
# A per-frame affine needs this many triangulated points to fit, and this many
# to survive its outlier rejection; otherwise the frame is only rescaled.
MIN_AFFINE_POINTS = 30
MIN_AFFINE_INLIERS = 20


def scale_to_points(
    affine: DepthAffine,
    disparity: np.ndarray,
    step: int,
    cfw: np.ndarray,
    pixels: np.ndarray,
    world: np.ndarray,
    unknown: float = 1.0,
) -> float | None:
    """Factor that makes ``affine``'s depth agree with map points the frame
    sees: ``unknown`` with too few samples to tell, None when implausible at
    any drift (the pose or the points are wrong).

    Args:
        affine: the disparity-to-depth map being checked.
        disparity: the frame's disparity on the depth grid.
        step: full-resolution pixels per grid pixel.
        cfw: the frame's camera-from-world pose.
        pixels: (N, 2) full-resolution pixels of the points in this frame.
        world: (N, 3) the points' world positions.
        unknown: what to report without enough samples; pass the scale last
            measured, so a frame that cannot be measured inherits it rather
            than snapping back to the shared affine.
    """
    map_depth = world_to_camera(world, cfw)[:, 2]
    predicted = sample_nearest(affine.depth(disparity), pixels / step)
    good = (predicted > 0) & (map_depth > 0)
    if int(good.sum()) < MIN_SCALE_SAMPLES:
        return unknown
    scale = float(np.median(map_depth[good] / predicted[good]))
    lo, hi = SCALE_LIMITS
    return scale if lo <= scale <= hi else None


def frame_affine(
    shared: DepthAffine,
    disparity: np.ndarray,
    step: int,
    cfw: np.ndarray,
    pixels: np.ndarray,
    world: np.ndarray,
    triangulated: np.ndarray,
    unknown_scale: float = 1.0,
) -> DepthAffine | None:
    """This frame's own disparity-to-depth map: fit to the triangulated points it
    sees when there are enough, else ``shared`` rescaled to the map, else None
    (see :func:`scale_to_points`).

    Fitting scale and shift (not scale alone) absorbs the model's per-frame
    drift: on the turntable box, shape F rose from 0.64 to 0.94.

    Args:
        triangulated: (N,) True for points seen by two or more keyframes, whose
            positions come from triangulation rather than this frame's depth.
        unknown_scale: the scale to rescale ``shared`` by when even that cannot
            be measured (the scale the tracker placed the frame at).
    """
    z = world_to_camera(world, cfw)[:, 2]
    sampled = sample_nearest(disparity, pixels / step).astype(np.float64)
    good = np.asarray(triangulated, dtype=bool) & (z > 0) & np.isfinite(sampled)
    if int(good.sum()) >= MIN_AFFINE_POINTS:
        fit = fit_scale_shift(sampled[good], 1.0 / z[good])
        if np.isfinite(fit.scale) and fit.scale > 0 and int(fit.inliers.sum()) >= MIN_AFFINE_INLIERS:
            return DepthAffine(a=float(fit.scale), b=float(fit.shift))
    scale = scale_to_points(shared, disparity, step, cfw, pixels, world, unknown_scale)
    if scale is None:
        return None
    # Scaling depth by s is dividing the inverse-depth affine by s.
    return DepthAffine(a=shared.a / scale, b=shared.b / scale)


def relative_scale(own: DepthAffine, shared: DepthAffine, disparity: np.ndarray) -> float:
    """How much deeper ``own`` puts the frame than ``shared``, at its median disparity."""
    sample = np.array([float(np.median(disparity))])
    base = shared.depth(sample, 0.0, np.inf)[0]
    return float(own.depth(sample, 0.0, np.inf)[0] / base) if base > 0 else 1.0
