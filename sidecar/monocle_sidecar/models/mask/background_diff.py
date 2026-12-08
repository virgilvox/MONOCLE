"""Object masks for a still camera, from a picture of the empty scene.

With the camera still, everything that differs from an empty-scene reference
is the object (and whatever turns with it, such as a lazy Susan's top).
Metashape builds masks for fixed-camera turntable captures the same way. No
model is involved, so there is no weight license to track, and it runs in a
few milliseconds per frame.

The difference is taken in Lab with lightness down-weighted, and a pixel that
is only darker than the reference with the same chromaticity is taken as the
object's shadow, not the object (the classic ratio test). That trades away
objects that are a darker shade of exactly the background's color. The
threshold adapts to the frame: most pixels are background, so their median
difference and spread give the noise floor.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

# Lightness counts for this fraction of a color change (shadows mostly darken).
LIGHTNESS_WEIGHT = 0.5
# The threshold never drops below this Lab distance, so a static, noise-free
# background cannot make sensor grain look like an object.
MIN_THRESHOLD = 10.0
# Noise floor plus this many robust standard deviations.
NOISE_SIGMAS = 5.0
# A mask smaller than this fraction of the frame means no object is in view.
MIN_AREA_FRACTION = 0.002
# Enclosed holes smaller than this fraction of the object are filled (pinholes
# where the object matches the background's color). Larger ones are real: the
# gap inside a mug handle is about 2% of the mug, and filling it fused the
# wall behind (mask IoU 0.91; leaving it open, 0.93).
MAX_HOLE_FRACTION = 0.01
# Shadow: this much darker than the reference (brightness ratio) ...
SHADOW_RATIO = (0.4, 0.97)
# ... with chromaticity (r, g, b over their sum) within this L1 distance.
SHADOW_CHROMA = 0.04


class BackgroundDifference:
    """A mask provider: ``(path, rgb) -> bool mask``, or None when no object.

    Args:
        background: (H, W, 3) uint8 RGB of the empty scene from the same
            still camera, typically the median of a second or two of frames
            (:meth:`from_frames`).
    """

    def __init__(self, background: np.ndarray) -> None:
        import cv2

        self._cv2 = cv2
        background = np.asarray(background, dtype=np.uint8)
        self._background = self._lab(background)
        self._background_rgb = background.astype(np.float32)

    @classmethod
    def from_frames(cls, frames: list[np.ndarray]) -> BackgroundDifference:
        """Use the per-pixel median of several empty-scene frames, which also
        removes anything that passed through one of them."""
        if not frames:
            raise ValueError("BackgroundDifference needs at least one empty-scene frame")
        stack = np.stack([np.asarray(f, dtype=np.uint8) for f in frames])
        return cls(np.median(stack, axis=0).astype(np.uint8))

    def __call__(self, _path: Path | None, rgb: np.ndarray) -> np.ndarray | None:
        cv2 = self._cv2
        lab = self._lab(np.asarray(rgb, dtype=np.uint8))
        if lab.shape != self._background.shape:
            raise ValueError(
                f"frame is {lab.shape[1]}x{lab.shape[0]} but the empty-scene reference is "
                f"{self._background.shape[1]}x{self._background.shape[0]}"
            )
        delta = lab - self._background
        delta[..., 0] *= LIGHTNESS_WEIGHT
        distance = cv2.GaussianBlur(np.sqrt((delta**2).sum(axis=2)).astype(np.float32), (5, 5), 0)
        changed = (distance > _threshold(distance)) & ~_shadow(np.asarray(rgb, np.float32), self._background_rgb)
        mask = _clean(cv2, changed)
        if mask.mean() < MIN_AREA_FRACTION:
            return None
        return mask

    def _lab(self, rgb: np.ndarray) -> np.ndarray:
        return self._cv2.cvtColor(rgb, self._cv2.COLOR_RGB2LAB).astype(np.float32)


def _threshold(distance: np.ndarray) -> float:
    median = float(np.median(distance))
    spread = 1.4826 * float(np.median(np.abs(distance - median)))
    return max(MIN_THRESHOLD, median + NOISE_SIGMAS * spread)


def _shadow(rgb: np.ndarray, background: np.ndarray) -> np.ndarray:
    """Pixels that are a darker copy of the reference: same chromaticity, less light."""
    brightness = rgb.sum(axis=2) + 1.0
    reference = background.sum(axis=2) + 1.0
    ratio = brightness / reference
    chroma = np.abs(rgb / brightness[..., None] - background / reference[..., None]).sum(axis=2)
    lo, hi = SHADOW_RATIO
    return (ratio > lo) & (ratio < hi) & (chroma < SHADOW_CHROMA)


def _clean(cv2: Any, changed: np.ndarray) -> np.ndarray:
    """Open away specks, close small gaps, keep the largest blob, fill its pinholes."""
    mask = changed.astype(np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    if count <= 1:
        return np.zeros(changed.shape, dtype=bool)
    largest = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    blob = (labels == largest).astype(np.uint8)
    # Holes are background regions not connected to the frame border.
    padded = np.pad(blob, 1)
    flood = padded.copy()
    cv2.floodFill(flood, None, (0, 0), 1)
    holes = (flood == 0)[1:-1, 1:-1].astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(holes, connectivity=4)
    small = np.flatnonzero(stats[:, cv2.CC_STAT_AREA] < MAX_HOLE_FRACTION * int(blob.sum()))
    small = small[small > 0]  # label 0 is everything that is not a hole
    return blob.astype(bool) | np.isin(labels, small)
