"""Depth Anything 3 over more views than one pass can hold.

One DA3 pass fits 16 views on an Apple Silicon GPU (``da3_budget``), and a
webcam scan keeps 30 to 40. Rather than drop the rest, the views are split
into windows that each fit. Every window carries the same few anchor views,
spread over the capture, and each window is brought into the first window's
frame by the similarity transform its anchors agree on. Anchoring every window
to the first, instead of chaining neighbours, keeps errors from accumulating
around the orbit.

Each window takes every n-th remaining view, so every window spans the whole
orbit: DA3 poses wide baselines better than a narrow arc.

Measured on the orbit fixtures, poses from different passes disagree by
about 1 degree, against 0.6 within one pass, so more views in windows are not
reliably better than one full pass (numbers in ``multiview_object.MAX_VIEWS``).
Where windows clearly win is when the full pass does not fit: halving the
window keeps every view, where halving the view count throws half away.

The transform: DA3 returns, per view, depth and a camera-from-world pose
``[R | t]`` in a frame and scale of its own choosing. For the same camera in
the reference window (r) and window w, camera coordinates agree up to the
depth scale ``s``: ``x_r = s x_w``. With reference-world points
``X_r = s M X_w + m``, that gives ``M = R_r^T R_w`` and
``m = R_r^T (s t_w - t_r)`` for each anchor. ``s`` is the median depth ratio
over the anchors, ``M`` the chordal mean of the anchors' estimates, ``m``
their mean. A view of window w then becomes ``R' = R_w M^T``,
``t' = s t_w - R' m``, depth ``s d_w``.
"""

from __future__ import annotations

import gc
import logging
import math
from collections.abc import Callable

import numpy as np

from ...errors import OutOfMemory
from .da3_budget import MIN_VIEWS, is_out_of_memory, spread

log = logging.getLogger(__name__)

View = tuple[np.ndarray, np.ndarray, np.ndarray]  # depth, K, camera-from-world
# Shared by every window. Four spread over an orbit pin rotation, translation,
# and scale with one to spare.
ANCHORS = 4
# A window whose anchors disagree on its rotation by more than this is a
# failed pass (DA3 lost the poses); its own views are dropped.
MAX_ANCHOR_SPREAD_DEG = 10.0


def plan(total: int, window: int, anchors: int = ANCHORS) -> list[list[int]]:
    """View indices per pass. One pass when everything fits; otherwise the
    anchors plus an interleaved share of the rest, ``window`` views at most."""
    if total <= window:
        return [list(range(total))]
    fresh = window - anchors
    if fresh < anchors:
        raise ValueError(f"a window of {window} leaves too little room beside {anchors} anchors")
    anchor_ids = spread(total, anchors)
    taken = set(anchor_ids)
    rest = [i for i in range(total) if i not in taken]
    count = math.ceil(len(rest) / fresh)
    return [sorted(anchor_ids + rest[j::count]) for j in range(count)]


def _mean_rotation(rotations: list[np.ndarray]) -> np.ndarray:
    """The rotation nearest the sum of ``rotations`` (chordal L2 mean)."""
    u, _, vt = np.linalg.svd(np.sum(rotations, axis=0))
    d = np.sign(np.linalg.det(u @ vt))
    return u @ np.diag([1.0, 1.0, d]) @ vt


def _angle_deg(a: np.ndarray, b: np.ndarray) -> float:
    cos = (np.trace(a.T @ b) - 1.0) / 2.0
    return math.degrees(math.acos(float(np.clip(cos, -1.0, 1.0))))


def align(reference: list[View], window: list[View]) -> tuple[float, np.ndarray, np.ndarray, float]:
    """``(s, M, m, spread_deg)`` taking window-world to reference-world, from
    the same anchor views as predicted by each pass (paired by position).
    ``spread_deg`` is the largest anchor's disagreement with ``M``."""
    ratios = []
    for (depth_r, _, _), (depth_w, _, _) in zip(reference, window):
        valid = (depth_r > 0) & (depth_w > 0)
        if valid.any():
            ratios.append(depth_r[valid] / depth_w[valid])
    if not ratios:
        raise ValueError("the anchors have no depth in common")
    s = float(np.median(np.concatenate(ratios)))
    estimates = [view_r[2][:3, :3].T @ view_w[2][:3, :3] for view_r, view_w in zip(reference, window)]
    rotation = _mean_rotation(estimates)
    spread_deg = max(_angle_deg(rotation, est) for est in estimates)
    offsets = [
        view_r[2][:3, :3].T @ (s * view_w[2][:3, 3] - view_r[2][:3, 3]) for view_r, view_w in zip(reference, window)
    ]
    return s, rotation, np.mean(offsets, axis=0), spread_deg


def transform(view: View, s: float, rotation: np.ndarray, offset: np.ndarray) -> View:
    """``view`` from its window's frame into the reference frame."""
    depth, k, cfw = view
    r = cfw[:3, :3] @ rotation.T
    out = np.eye(4)
    out[:3, :3] = r
    out[:3, 3] = s * cfw[:3, 3] - r @ offset
    return depth * np.float32(s), k, out


def predict(total: int, window: int, run: Callable[[list[int]], list[View]]) -> dict[int, View]:
    """Every view's depth and pose in one frame, from passes of at most
    ``window`` views. ``run(indices)`` predicts those views together. Views of
    a window whose anchors disagree are left out of the result."""
    passes = plan(total, window)
    if len(passes) == 1:
        return dict(zip(passes[0], run(passes[0])))
    anchors = spread(total, ANCHORS)
    out: dict[int, View] = {}
    reference: list[View] = []
    for number, indices in enumerate(passes):
        views = dict(zip(indices, run(indices)))
        if number == 0:
            reference = [views[a] for a in anchors]
            out.update(views)
            continue
        s, rotation, offset, spread_deg = align(reference, [views[a] for a in anchors])
        if spread_deg > MAX_ANCHOR_SPREAD_DEG:
            log.warning("dropped a DA3 window: its anchors disagree by %.1f degrees", spread_deg)
            continue
        for index, view in views.items():
            if index not in out:
                out[index] = transform(view, s, rotation, offset)
    return out


def predict_within_memory(
    total: int,
    window: int,
    run: Callable[[list[int]], list[View]],
    release: Callable[[], None] = lambda: None,
) -> dict[int, View]:
    """:func:`predict`, halving the window each time a pass runs out of GPU
    memory. Once a window is too small to hold its anchors beside new views,
    it falls back to one pass over that many views, spread evenly.

    Raises:
        OutOfMemory: even :data:`MIN_VIEWS` views in one pass did not fit.
    """
    size = window
    while size >= MIN_VIEWS:
        try:
            if size >= 2 * ANCHORS:
                return predict(total, size, run)
            indices = spread(total, size)
            return dict(zip(indices, run(indices)))
        except Exception as error:
            if not is_out_of_memory(error):
                raise
            log.warning("Depth Anything 3 ran out of memory on %d views a pass", size)
        gc.collect()
        release()
        size //= 2
    raise OutOfMemory(
        f"Depth Anything 3 ran out of GPU memory even on {MIN_VIEWS} views. "
        "Close other apps and try again, or pick a lighter method in Advanced."
    )
