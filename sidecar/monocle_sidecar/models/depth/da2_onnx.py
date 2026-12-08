"""Depth Anything V2 Small through onnxruntime.

Owns the weights, the preprocessing the checkpoint was trained with, and one
session per process: the snapshot, the walk recipe, and the live engine all
share :func:`shared_model`, so the model loads once however many scans run.

The output is the model's relative inverse depth (disparity) resized to the
input frame. It has no metric scale; callers decide how to map it to depth.
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

from ...core.compute import create_session
from ...errors import MissingComponent, MissingModel

INPUT_SIZE = 518
IMAGENET_MEAN = (0.485, 0.456, 0.406)
IMAGENET_STD = (0.229, 0.224, 0.225)
HF_REPO = "onnx-community/depth-anything-v2-small"
HF_FILE = "onnx/model.onnx"
ENV_MODEL_PATH = "MONOCLE_DA2_ONNX"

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
    else a download. The cache is tried offline first so a cached model never
    waits on the network."""
    env_path = os.environ.get(ENV_MODEL_PATH)
    if env_path:
        if not Path(env_path).exists():
            raise MissingModel(f"{ENV_MODEL_PATH} points to a missing file: {env_path}")
        return env_path
    try:
        from huggingface_hub import hf_hub_download
    except ImportError as error:
        raise MissingComponent(
            f"Depth model weights unavailable: set {ENV_MODEL_PATH} to a local "
            f"{HF_REPO} ONNX file, or install huggingface_hub (part of the "
            "'depth' extra) to download it automatically."
        ) from error
    try:
        return hf_hub_download(HF_REPO, HF_FILE, local_files_only=True)
    except Exception:  # noqa: BLE001 - not cached yet (the exception type varies by version)
        pass
    try:
        return hf_hub_download(HF_REPO, HF_FILE)
    except Exception as error:  # noqa: BLE001 - offline, blocked, or the hub is down
        # Typed so the app shows its missing-model guidance rather than raw hub
        # text (which can say "timed out" and be mistaken for a scan timeout).
        raise MissingModel(
            f"Could not download the depth model ({type(error).__name__}). Connect to the "
            f"internet once, or set {ENV_MODEL_PATH} to a local {HF_REPO} ONNX file."
        ) from error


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

    def disparity(self, image: Any) -> Any:
        """Relative inverse depth for a PIL RGB ``image``, as float32 (H, W)."""
        np, Image = self._np, self._Image
        width, height = image.size
        resized = image.resize((INPUT_SIZE, INPUT_SIZE), Image.BILINEAR)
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
