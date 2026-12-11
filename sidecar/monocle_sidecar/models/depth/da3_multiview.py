"""Depth Anything 3 as a multi-view predictor: images in, per-view depth,
intrinsics, and camera pose out, all in one frame and at one scale.

The model loads on first use and stays loaded. Loading, device choice, and the
torch 2.4 patches that put it on the GPU on macOS 12 live in
:mod:`monocle_sidecar.models.depth.da3_runtime`, shared with the multi-view
backend; this wraps them in the
``Predictor`` shape :class:`~monocle_sidecar.tracking.multiview_object.MultiViewObjectFusion`
takes.
"""

from __future__ import annotations

from typing import Any

import numpy as np


def k_matrix(intr: dict[str, float]) -> np.ndarray:
    return np.array(
        [[intr["fx"], 0.0, intr["cx"]], [0.0, intr["fy"], intr["cy"]], [0.0, 0.0, 1.0]],
        dtype=np.float64,
    )


class Da3Predictor:
    """Callable ``images -> [(depth, K, camera-from-world)]`` per view."""

    def __init__(self, checkpoint: str | None = None, device: str = "auto") -> None:
        self._checkpoint = checkpoint
        self._device = device
        self._model: Any = None
        self._torch: Any = None

    def __call__(self, images: list[np.ndarray]) -> list[tuple[np.ndarray, np.ndarray, np.ndarray]]:
        from . import da3_runtime

        if self._model is None:
            self._torch = da3_runtime.require_torch()
            self._model = da3_runtime.load_da3_model(self._torch, self._device, "fp32", self._checkpoint)
        torch = self._torch
        try:
            with torch.no_grad():
                prediction = self._model.inference(images)
        finally:
            if da3_runtime.mps_available(torch):
                torch.mps.empty_cache()
        return [
            (depth, k_matrix(intr), pose)
            for depth, intr, pose in da3_runtime.prediction_to_views(prediction, images)
        ]

    def release(self) -> None:
        """Return the GPU's cached memory, e.g. after a pass ran out of it."""
        if self._torch is not None:
            from . import da3_runtime

            da3_runtime.release_gpu_memory(self._torch)
