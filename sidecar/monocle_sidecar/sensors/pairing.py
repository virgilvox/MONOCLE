"""Choosing depth for a color frame: the nearest frame in time, or the
per-pixel median of a still window. Pure, so it is tested without a sensor."""

from __future__ import annotations

import warnings
from collections.abc import Sequence

import numpy as np

from .frames import DepthFrame

# Half a frame at 30 fps: a pair further apart than this saw different moments.
MAX_GAP_S = 0.017


def nearest_frame(frames: Sequence[DepthFrame], when_s: float, max_gap_s: float = MAX_GAP_S) -> DepthFrame | None:
    """The frame read closest to ``when_s``, or None if none is within ``max_gap_s``."""
    if not frames:
        return None
    best = min(frames, key=lambda frame: abs(frame.host_time_s - when_s))
    return best if abs(best.host_time_s - when_s) <= max_gap_s else None


def median_depth(frames: Sequence[DepthFrame], min_share: float = 0.5) -> np.ndarray:
    """Per-pixel median of the readings across ``frames`` (millimetres).

    A pixel keeps a value only where at least ``min_share`` of the frames read
    it: a reading seen once in nine is more likely a flying pixel than surface.
    """
    if not frames:
        raise ValueError("no frames to take a median of")
    stack = np.stack([frame.depth_mm for frame in frames]).astype(np.float32)
    stack[stack == 0] = np.nan
    seen = np.count_nonzero(~np.isnan(stack), axis=0)
    with warnings.catch_warnings():
        # A pixel no frame read is an all-NaN slice; it is dropped just below.
        warnings.simplefilter("ignore", RuntimeWarning)
        median = np.nanmedian(stack, axis=0)
    keep = seen >= max(1, int(np.ceil(min_share * len(frames))))
    return np.where(keep, np.nan_to_num(median), 0).round().astype(np.uint16)
