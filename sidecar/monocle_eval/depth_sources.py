"""Depth runners the evaluation plugs into the live fusion engine.

``LiveWalkFusion`` takes any object with ``run(image) -> (disparity, rgb, intr)``
(see ``monocle_sidecar.depth_runner.DepthRunner``). Two stand-ins live here:

* ``GroundTruthDepth`` returns the fixture's exact inverse depth. Running the
  recipe with it isolates tracking and fusion from depth-model error.
* ``RecordingDepth`` wraps the real Depth Anything V2 runner and keeps each
  frame's output, so depth drift can be scored against ground truth afterwards.

Both identify the frame by a hash of its pixels rather than by call order, so a
caller that skips or reorders frames still gets the right ground truth.
"""

from __future__ import annotations

import hashlib
import math
from typing import Any

import numpy as np

from .fixtures import Fixture

# The live engine samples depth and color at a bounded working size. These match
# monocle_sidecar.depth_runner.DepthRunner so ground truth lands on the same grid.
MESH_MAX_DIM = 224
# Disparity given to pixels with no surface: far enough that the engine's depth
# window (at most 2 m after its scale normalization) always discards them.
_MISS_DEPTH_M = 100.0


def stride_for(height: int, width: int, max_dim: int = MESH_MAX_DIM) -> int:
    """The engine's downsampling stride (see depth_anything_v2._downsample)."""
    return max(1, math.ceil(max(height, width) / max(1, max_dim)))


def _pixel_key(rgb: np.ndarray) -> str:
    return hashlib.blake2b(np.ascontiguousarray(rgb).tobytes(), digest_size=16).hexdigest()


class _FrameIndex:
    def __init__(self, fixture: Fixture) -> None:
        self._by_key = {_pixel_key(fixture.rgb(i)): i for i in range(len(fixture.frames))}

    def lookup(self, rgb: np.ndarray) -> int:
        try:
            return self._by_key[_pixel_key(rgb)]
        except KeyError:
            raise KeyError("image is not a frame of this fixture") from None


class GroundTruthDepth:
    """Exact inverse depth for a fixture's frames, on the engine's working grid."""

    def __init__(self, fixture: Fixture, mesh_max_dim: int = MESH_MAX_DIM) -> None:
        self._fixture = fixture
        self._index = _FrameIndex(fixture)
        self._max_dim = mesh_max_dim

    def run(self, image: Any) -> tuple[np.ndarray, np.ndarray, dict]:
        rgb = np.asarray(image, dtype=np.uint8)
        depth = self._fixture.depth(self._index.lookup(rgb))
        disparity = np.where(depth > 0, 1.0 / np.maximum(depth, 1e-6), 1.0 / _MISS_DEPTH_M)
        step = stride_for(*depth.shape, self._max_dim)
        k = self._fixture.intrinsics
        intr = {
            "fx": k["fx"] / step,
            "fy": k["fy"] / step,
            "cx": k["cx"] / step,
            "cy": k["cy"] / step,
        }
        disp_ds = disparity[::step, ::step].astype(np.float32)
        rgb_ds = rgb[::step, ::step]
        h, w = disp_ds.shape
        intr.update(width=float(w), height=float(h))
        return disp_ds, rgb_ds, intr


class RecordingDepth:
    """Pass-through runner that keeps every frame's disparity by frame index."""

    def __init__(self, inner: Any, fixture: Fixture) -> None:
        self._inner = inner
        self._index = _FrameIndex(fixture)
        self.outputs: dict[int, np.ndarray] = {}

    def run(self, image: Any) -> tuple[np.ndarray, np.ndarray, dict]:
        result = self._inner.run(image)
        self.outputs[self._index.lookup(np.asarray(image, dtype=np.uint8))] = np.array(result[0])
        return result
