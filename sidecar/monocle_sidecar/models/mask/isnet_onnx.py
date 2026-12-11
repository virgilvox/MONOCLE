"""ISNet (DIS) salient-object segmentation through onnxruntime.

Owns the weights, the preprocessing, and one session per process. The output
is the model's foreground probability per pixel at the frame's size; turning
that into an object mask is :mod:`.salient`'s job.

Weights: ``onnx-community/ISNet-ONNX``. Upstream DIS is Apache-2.0; this
conversion's model card says AGPL-3.0, which the owner accepted (the project
is open source and not sold; plan section 11). Phase 1 measured it on an M1 at
1024 x 1024: 1811 ms on the CPU, 300 ms on Core ML with the same output
(correlation 1.0000), so :mod:`~monocle_sidecar.core.compute` puts the mask
role on Core ML first. Core ML compiles the model on first load (about 35 s
on that M1); onnxruntime 1.19 cannot cache the compiled model across runs, so
the session is kept for the life of the process.
"""

from __future__ import annotations

import threading
from typing import Any

import numpy as np

from ...core.compute import create_session
from ..weights import Weights, resolve_weights

INPUT_SIZE = 1024
# The conversion's preprocessor: (pixel - 128) / 256 per channel, no rescale.
PIXEL_MEAN = 128.0
PIXEL_STD = 256.0
# The commit the installer bundles (apps/desktop/scripts/bundle-python.mjs).
ISNET_REVISION = "3fe6e3db3e32c69aadde61fe388ddb1a0574440c"
WEIGHTS = Weights(
    "onnx-community/ISNet-ONNX", "onnx/model.onnx", "MONOCLE_ISNET_ONNX", "object mask model", ISNET_REVISION
)


def to_input(rgb: np.ndarray) -> np.ndarray:
    """The (1, 3, 1024, 1024) float32 tensor for an (H, W, 3) uint8 RGB frame."""
    from PIL import Image

    resized = Image.fromarray(np.asarray(rgb, dtype=np.uint8)).resize((INPUT_SIZE, INPUT_SIZE), Image.BILINEAR)
    tensor = (np.asarray(resized, dtype=np.float32) - PIXEL_MEAN) / PIXEL_STD
    return np.ascontiguousarray(tensor.transpose(2, 0, 1)[np.newaxis])


def to_frame(output: np.ndarray, height: int, width: int) -> np.ndarray:
    """The model's output resized back to the frame, clipped to [0, 1]."""
    from PIL import Image

    square = np.asarray(output, dtype=np.float32).squeeze()
    full = Image.fromarray(square, mode="F").resize((width, height), Image.BILINEAR)
    return np.clip(np.asarray(full, dtype=np.float32), 0.0, 1.0)


class ISNet:
    """One loaded ISNet session."""

    def __init__(self, model_path: str | None = None) -> None:
        self.model_path = model_path or resolve_weights(WEIGHTS)
        self._session = create_session(self.model_path, "mask")
        self._input = self._session.get_inputs()[0].name
        self._output = self._session.get_outputs()[0].name

    @property
    def providers(self) -> list[str]:
        """The providers the session actually runs on, best first."""
        return list(self._session.get_providers())

    def probability(self, rgb: np.ndarray) -> np.ndarray:
        """Foreground probability, (H, W) float32 in [0, 1], for an (H, W, 3) uint8 frame."""
        height, width = np.asarray(rgb).shape[:2]
        output = self._session.run([self._output], {self._input: to_input(rgb)})[0]
        return to_frame(output, height, width)


_shared: dict[str, ISNet] = {}
_lock = threading.Lock()


def shared_model() -> ISNet:
    """The process-wide model, loaded (and on Core ML, compiled) on first use."""
    path = resolve_weights(WEIGHTS)
    with _lock:
        model = _shared.get(path)
        if model is None:
            model = ISNet(path)
            _shared[path] = model
        return model
