"""Object masks from a salient-object model, for captures without an empty scene.

:mod:`.background_diff` needs a still camera and a picture of the scene
without the object. When there is neither (the camera moves, or the user
skipped the empty-scene step), the mask comes from ISNet instead: the most
prominent thing in the frame.

What ISNet calls salient is the object plus whatever it stands on when that
stands out too (on the synthetic fixtures, the mug and its plate). That is
fine for scanning: the finish stage cuts the support. It also includes a hand
holding the object; separating hands is a later upgrade (plan section 4.1,
item 8).
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import numpy as np

# Foreground probability above which a pixel is the object. ISNet's output is
# close to 0 or 1 almost everywhere, so the cut is not sensitive.
THRESHOLD = 0.5
# A mask smaller than this fraction of the frame means no object is in view
# (same floor as the empty-scene masks).
MIN_AREA_FRACTION = 0.002

# ``rgb -> (H, W) float32 probability`` (ISNet.probability).
Segmenter = Callable[[np.ndarray], np.ndarray]


def mask_from_probability(probability: np.ndarray, threshold: float = THRESHOLD) -> np.ndarray | None:
    """The largest connected region above ``threshold``, or None when it is too
    small to be an object in view."""
    import cv2

    above = (np.asarray(probability) > threshold).astype(np.uint8)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(above, connectivity=8)
    if count <= 1:
        return None
    largest = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    mask = labels == largest
    if mask.mean() < MIN_AREA_FRACTION:
        return None
    return mask


class SalientMask:
    """A mask provider, ``(path, rgb) -> bool mask or None``, backed by a segmenter.

    Args:
        segmenter: ``rgb -> probability``. Defaults to the process-wide ISNet,
            loaded on the first frame so building the provider stays cheap.
    """

    def __init__(self, segmenter: Segmenter | None = None) -> None:
        self._segmenter = segmenter

    def __call__(self, _path: Path | None, rgb: np.ndarray) -> np.ndarray | None:
        if self._segmenter is None:
            from .isnet_onnx import shared_model

            self._segmenter = shared_model().probability
        return mask_from_probability(self._segmenter(np.asarray(rgb, dtype=np.uint8)))

