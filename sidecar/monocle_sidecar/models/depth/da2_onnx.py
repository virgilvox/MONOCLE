"""Depth Anything V2 Small through onnxruntime.

Owns the weights, the preprocessing the checkpoint was trained with, and one
session per process: the snapshot, the walk recipe, and the live engine all
share :func:`shared_model`, so the model loads once however many scans run.

The output is the model's relative inverse depth (disparity) resized to the
input frame. It has no metric scale; callers decide how to map it to depth.
"""

from __future__ import annotations

import threading
from typing import Any

from ...core.compute import create_session
from ...errors import MissingComponent
from ..weights import Weights, resolve_weights

INPUT_SIZE = 518
# The live preview's input: about twice as fast on an M1's CPU (0.5 s against
# 1.1 s). Its surface is coarser (F 0.59 against 0.75 on the rendered mug
# orbit), which a preview can afford and the final scan cannot.
LIVE_INPUT_SIZE = 364
IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)
HF_REPO = "onnx-community/depth-anything-v2-small"
HF_FILE = "onnx/model.onnx"
ENV_MODEL_PATH = "MONOCLE_DA2_ONNX"
# The commit the installer bundles (apps/desktop/scripts/bundle-python.mjs).
HF_REVISION = "4472b7362082ad9968fee890ca0f1e5aca36b93d"
WEIGHTS = Weights(HF_REPO, HF_FILE, ENV_MODEL_PATH, "depth model", HF_REVISION)

EXTRA_HINT = (
    "Depth path unavailable: install the 'depth' extra "
    "(pip install -e '.[depth]') for numpy, pillow and onnxruntime."
)


def require_runtime() -> tuple[Any, Any]:
    """numpy and Pillow, after checking onnxruntime imports too; one clear error
    naming the extra if any is missing."""
    try:
        import numpy as np
        import onnxruntime as ort
        from PIL import Image
    except ImportError as error:
        raise MissingComponent(EXTRA_HINT) from error
    del ort
    return np, Image


def resolve_model_path() -> str:
    """The ONNX weights: ``MONOCLE_DA2_ONNX``, else the Hugging Face cache,
    else a download (:func:`~monocle_sidecar.models.weights.resolve_weights`)."""
    return resolve_weights(WEIGHTS)


class DepthAnythingV2:
    """One loaded Depth Anything V2 session."""

    def __init__(self, model_path: str | None = None) -> None:
        np, Image = require_runtime()
        self._np = np
        self._Image = Image
        self.model_path = model_path or resolve_model_path()
        self._session = create_session(self.model_path, "depth")
        self._input = self._session.get_inputs()[0].name
        self._output = self._session.get_outputs()[0].name

    @property
    def providers(self) -> list[str]:
        """The providers the session actually runs on, best first."""
        return list(self._session.get_providers())

    def disparity(self, image: Any, input_size: int = INPUT_SIZE) -> Any:
        """Relative inverse depth for a PIL RGB ``image``, as float32 (H, W).
        ``input_size`` (a multiple of the 14 px patch) trades detail for
        time: 364 takes 0.5 s on an M1's CPU, 518 takes 1.1 s."""
        np, Image = self._np, self._Image
        width, height = image.size
        resized = image.resize((input_size, input_size), Image.BILINEAR)
        tensor = np.asarray(resized, dtype=np.float32) / 255.0
        tensor = (tensor - np.array(IMAGENET_MEAN, dtype=np.float32)) / np.array(
            IMAGENET_STD, dtype=np.float32
        )
        tensor = np.transpose(tensor, (2, 0, 1))[np.newaxis, ...]
        output = self._session.run([self._output], {self._input: tensor})[0]
        disparity = np.asarray(output, dtype=np.float32).squeeze()
        full = Image.fromarray(disparity, mode="F").resize((width, height), Image.BILINEAR)
        return np.asarray(full, dtype=np.float32)


_shared: dict[str, DepthAnythingV2] = {}
_lock = threading.Lock()


def shared_model() -> DepthAnythingV2:
    """The process-wide model for the resolved weights, loaded on first use.

    Safe to call from the RPC thread and a live session at once; onnxruntime
    sessions are safe to run concurrently.
    """
    path = resolve_model_path()
    with _lock:
        model = _shared.get(path)
        if model is None:
            model = DepthAnythingV2(path)
            _shared[path] = model
        return model
