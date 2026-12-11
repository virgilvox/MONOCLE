"""Object masks for a still camera, from a picture of the empty scene.

With the camera still, everything that differs from an empty-scene reference
is the object (and whatever turns with it, such as a lazy Susan's top).
Metashape builds masks for fixed-camera turntable captures the same way. No
model is involved, so there is no weight license to track, and it runs in a
few milliseconds per frame.

The difference is taken in Lab with lightness down-weighted, and a pixel that
is only darker than the reference with the same chromaticity is taken as the
object's shadow, not the object (the classic ratio test). That trades away
objects that are a darker shade of exactly the background's color.

Webcams in dim rooms are noisy and adjust their exposure. A Ciclop's camera in
the owner's room differed between two empty-scene shots by a standard
deviation of 40 levels per channel, and its color shifted once the object went
in. With one threshold for the whole frame that noise set the bar above the
object itself and the masks came back nearly empty. So the difference is taken
at about 320 pixels on the long side (averaging the grain away), the frame's
overall color shift is removed, speckle is median-filtered, and, given several
empty-scene shots, each pixel's threshold comes from how much that pixel
varied between them. With a single shot the threshold falls back to the noise
along the frame's border.

The color shift is measured on background only. A user framing a turned
object large for detail fills well over half the frame with it, so a median
over the whole frame would be the object's own change: removing it hides the
object and the masks come back empty. The shift is first taken from a band
around the frame's border, which an object in the middle of the view leaves
mostly clear, then measured again over every pixel that band's shift leaves
looking unchanged. An object covering most of the border is beyond this.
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
# Differences are taken at about this many pixels on the long side.
WORK_LONG_SIDE = 320
# With several empty-scene shots, a pixel has changed when its difference
# passes this many times its own noise between the shots, plus a margin.
NOISE_MULTIPLE = 4.0
NOISE_MARGIN = 5.0
MIN_NOISE_FRAMES = 3
# A mask smaller than this fraction of the frame means no object is in view.
MIN_AREA_FRACTION = 0.002
# The color shift is first measured on a band this deep (a fraction of the
# short side) around the frame's edge ...
BORDER_FRACTION = 0.06
# ... then again over all pixels that look unchanged, when at least this share
# of the frame does.
MIN_BACKGROUND_SHARE = 0.05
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
        noise: optional per-pixel noise at the working size, measured from
            several empty-scene shots (:meth:`from_frames` computes it).
    """

    def __init__(self, background: np.ndarray, noise: np.ndarray | None = None) -> None:
        import cv2

        self._cv2 = cv2
        background = np.asarray(background, dtype=np.uint8)
        self._full = (background.shape[1], background.shape[0])
        self._work = _work_size(*self._full)
        small = self._shrink(background)
        self._background = self._lab(small)
        self._background_rgb = small.astype(np.float32)
        self._noise = noise
        self._border = _border(small.shape[0], small.shape[1])

    @classmethod
    def from_frames(cls, frames: list[np.ndarray]) -> BackgroundDifference:
        """Use the per-pixel median of several empty-scene frames, which also
        removes anything that passed through one of them, and with three or
        more, measure each pixel's noise from how they differ."""
        if not frames:
            raise ValueError("BackgroundDifference needs at least one empty-scene frame")
        stack = np.stack([np.asarray(f, dtype=np.uint8) for f in frames])
        masker = cls(np.median(stack, axis=0).astype(np.uint8))
        if len(frames) >= MIN_NOISE_FRAMES:
            masker._noise = masker._noise_map(list(stack))
        return masker

    def __call__(self, _path: Path | None, rgb: np.ndarray) -> np.ndarray | None:
        cv2 = self._cv2
        rgb = np.asarray(rgb, dtype=np.uint8)
        if (rgb.shape[1], rgb.shape[0]) != self._full:
            raise ValueError(
                f"frame is {rgb.shape[1]}x{rgb.shape[0]} but the empty-scene reference is "
                f"{self._full[0]}x{self._full[1]}"
            )
        small = self._shrink(rgb)
        distance = self._distance(self._lab(small))
        threshold = self._threshold(distance)
        changed = (distance > threshold) & ~_shadow(small.astype(np.float32), self._background_rgb)
        mask = _clean(cv2, changed)
        if mask.mean() < MIN_AREA_FRACTION:
            return None
        if self._work != self._full:
            mask = cv2.resize(mask.astype(np.float32), self._full, interpolation=cv2.INTER_LINEAR) > 0.5
        return mask

    def _noise_map(self, frames: list[np.ndarray]) -> np.ndarray:
        """Each pixel's typical difference between the empty-scene shots and
        their median, smoothed so a few shots give a steady estimate."""
        distances = np.stack([self._distance(self._lab(self._shrink(f))) for f in frames])
        noise = np.median(distances, axis=0).astype(np.float32)
        return self._cv2.GaussianBlur(noise, (0, 0), 3)

    def _threshold(self, distance: np.ndarray) -> Any:
        """Per pixel from the empty shots' noise when measured, else one value
        from the noise along the border."""
        if self._noise is not None:
            return np.maximum(MIN_THRESHOLD, NOISE_MULTIPLE * self._noise + NOISE_MARGIN)
        return _robust_threshold(distance[self._border])

    def _distance(self, lab: np.ndarray) -> np.ndarray:
        """Color difference from the reference, with the frame's overall shift
        (exposure, white balance) removed and speckle filtered out. The shift
        comes from the border band, then from every pixel that band's shift
        shows as unchanged (see the module notes)."""
        delta = lab - self._background
        distance = self._shifted(delta, np.median(delta[self._border], axis=0))
        background = distance <= self._threshold(distance)
        if background.mean() >= MIN_BACKGROUND_SHARE:
            distance = self._shifted(delta, np.median(delta[background], axis=0))
        return distance

    def _shifted(self, delta: np.ndarray, shift: np.ndarray) -> np.ndarray:
        weighted = delta - shift
        weighted[..., 0] *= LIGHTNESS_WEIGHT
        return self._cv2.medianBlur(np.sqrt((weighted**2).sum(axis=2)).astype(np.float32), 5)

    def _shrink(self, rgb: np.ndarray) -> np.ndarray:
        if self._work == self._full:
            return rgb
        return self._cv2.resize(rgb, self._work, interpolation=self._cv2.INTER_AREA)

    def _lab(self, rgb: np.ndarray) -> np.ndarray:
        return self._cv2.cvtColor(rgb, self._cv2.COLOR_RGB2LAB).astype(np.float32)


def _work_size(width: int, height: int) -> tuple[int, int]:
    """The size differences are taken at: the frame shrunk by a whole factor
    to about WORK_LONG_SIDE on its long side, never enlarged."""
    factor = max(1, round(max(width, height) / WORK_LONG_SIDE))
    return (max(1, width // factor), max(1, height // factor))


def _border(height: int, width: int) -> np.ndarray:
    """The band around the edge of a height x width frame, as a mask."""
    depth = max(2, round(BORDER_FRACTION * min(height, width)))
    band = np.zeros((height, width), dtype=bool)
    band[:depth] = band[-depth:] = True
    band[:, :depth] = band[:, -depth:] = True
    return band


def _robust_threshold(distance: np.ndarray) -> float:
    """The noise floor plus NOISE_SIGMAS robust deviations of ``distance``."""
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
