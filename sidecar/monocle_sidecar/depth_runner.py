"""Per-frame Depth Anything V2 disparity for the fused scans.

Every engine that fuses monocular depth (the Object scan, the live preview, the
evaluation harness's baseline) reads it through this runner, which strides it
to the fusion grid, scales the intrinsics to match, and caches it per session.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from .core.project import intrinsics_for


class DepthRunner:
    """Per-frame Depth Anything V2 disparity at a bounded working resolution.

    Returns the model's raw up-to-scale disparity (inverse depth) strided to the
    depth grid, NOT metric depth: the walk-around calibrates one global
    disparity-to-depth mapping across the whole capture, so mapping per frame
    here would be the very inconsistency that garbled fusion.

    With ``cache_dir``, each frame's grid disparity is stored under a key built
    from its pixels, the model, its input size, and the grid size. A live scan
    and the Object scan share the session's folder but not its entries: the
    live preview runs the model at a smaller input (``LIVE_INPUT_SIZE``), so
    the final scan computes its own depth. What the cache saves is a fuse that
    runs again on the same frames, after a cancel or with other settings.
    """

    def __init__(
        self,
        frames_dir: Path | None = None,
        mesh_max_dim: int = 224,
        cache_dir: Path | None = None,
        input_size: int | None = None,
    ) -> None:
        from .models.depth.da2_onnx import require_runtime, shared_model
        from .pipelines.cache import ArrayCache

        self._np = require_runtime()[0]
        from .models.depth.da2_onnx import INPUT_SIZE

        self._model = shared_model()
        self._mesh_max_dim = mesh_max_dim
        self._input_size = input_size or INPUT_SIZE
        # Real intrinsics live in framesDir/intrinsics.json; fall back to a guess
        # only when the capture did not write them.
        self._frames_dir = Path(frames_dir) if frames_dir is not None else Path(".")
        self._cache = ArrayCache(Path(cache_dir) / "depth") if cache_dir is not None else None
        model_path = Path(self._model.model_path)
        size = model_path.stat().st_size if model_path.exists() else 0
        # The input size is part of the key: a live preview's quicker depth
        # must not stand in for the final scan's.
        self._model_id = f"{model_path.name}:{size}:{self._input_size}"

    def run(self, image: Any) -> tuple[Any, Any, dict]:
        """Return (disparity, rgb, intrinsics) on the depth grid, aligned for fusion."""
        np = self._np
        width, height = image.size
        rgb = np.asarray(image, dtype=np.uint8)
        intrinsics = intrinsics_for(self._frames_dir, width, height)
        step = max(1, math.ceil(max(height, width) / max(1, self._mesh_max_dim)))
        disparity = self._grid_disparity(image, rgb, step)
        h, w = disparity.shape[:2]
        intr = {
            "fx": intrinsics["fx"] / step,
            "fy": intrinsics["fy"] / step,
            "cx": intrinsics["cx"] / step,
            "cy": intrinsics["cy"] / step,
            "width": float(w),
            "height": float(h),
        }
        return disparity, rgb[::step, ::step], intr

    def _grid_disparity(self, image: Any, rgb: Any, step: int) -> Any:
        key = None
        if self._cache is not None:
            from .pipelines.cache import hash_array, hash_bytes

            key = hash_bytes(f"{hash_array(rgb)}|{self._model_id}|{step}".encode())
            cached = self._cache.get(key)
            if cached is not None:
                return cached
        disparity = self._model.disparity(image, self._input_size)[::step, ::step].astype(self._np.float32)
        if self._cache is not None and key is not None:
            self._cache.put(key, disparity)
        return disparity
