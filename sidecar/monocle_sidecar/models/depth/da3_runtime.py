"""Depth Anything 3 at run time: torch, the checkpoint, the model on its device,
and the model's prediction split into per-view depth, intrinsics and pose.

The multi-view backend (``backends/multiview.py``) and the Object scan's
moving-camera engine (``models/depth/da3_multiview.py``) both run the model
through here, so neither reaches into the other.

DA3 API assumption: the inference entry point of the depth_anything_3 package is
not stable across releases; ``load_da3_model`` (and ``backends.multiview._infer_da3``
and ``backends.da3_outputs``) isolate every call into it, verified against
depth-anything-3 0.1.1.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any

from ...errors import MissingComponent
from .. import mps_compat

_log = logging.getLogger(__name__)

RECONSTRUCT_HINT = (
    "install the 'reconstruct' extra (pip install -e '.[reconstruct]') and the "
    "'depth-anything-3' package"
)

# Depth Anything 3 checkpoint sizes to their Hub repo ids. BASE is Apache-2.0
# (the shipped default); LARGE and GIANT are CC-BY-NC-4.0 and opt-in. Large and
# Giant are the 1.1 checkpoints: the DA3 README says the -1.1 models were
# retrained after a training bug and should be preferred (Base has no 1.1).
DA3_CHECKPOINTS = {
    "base": "depth-anything/DA3-BASE",
    "large": "depth-anything/DA3-LARGE-1.1",
    "giant": "depth-anything/DA3-GIANT-1.1",
}
# The app's verified downloads of the Large and Giant weights
# (apps/desktop/src/main/da3/extraWeights.ts).
LARGE_CKPT_ENV = "MONOCLE_DA3_LARGE_CKPT"
GIANT_CKPT_ENV = "MONOCLE_DA3_GIANT_CKPT"
DOWNLOADED_SIZES = {"large": LARGE_CKPT_ENV, "giant": GIANT_CKPT_ENV}
DEFAULT_DA3_CHECKPOINT = "depth-anything/DA3-BASE"

def require_torch() -> Any:
    """Import torch, or explain how to get it. torch is the floor dependency for
    every model backend, so its absence is the clearest signal the extra is off."""
    # torch reads this once, at import: ops MPS lacks (bicubic upsampling on
    # torch 2.4) then run on the CPU instead of failing.
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
    try:
        import torch
    except ImportError as error:
        raise MissingComponent(
            f"Depth Anything 3 is unavailable: {RECONSTRUCT_HINT}."
        ) from error
    return torch


def resolve_checkpoint(checkpoint: str | None) -> str:
    """Resolve a checkpoint request to a Hub repo id or local path.

    Order: an explicit request (a size key like `base`/`large`/`giant`, or a
    repo id / path passed through as-is), then MONOCLE_DA3_CKPT, then the
    Apache-2.0 BASE default so the shipped default stays commercial-safe.
    "large" and "giant" load the app's downloaded copy when there is one.
    """
    request = checkpoint or os.environ.get("MONOCLE_DA3_CKPT")
    if not request:
        return _local_copy(DEFAULT_DA3_CHECKPOINT)
    downloaded = os.environ.get(DOWNLOADED_SIZES.get(request.lower(), ""), "")
    if downloaded:
        return downloaded
    return _local_copy(DA3_CHECKPOINTS.get(request.lower(), request))


def _local_copy(repo_id: str) -> str:
    """The local weights folder in MONOCLE_DA3_CKPT when it holds ``repo_id``.

    The app always asks for a size ("base"), and the app's DA3 pack puts the
    DA3-BASE weights in a local folder named by MONOCLE_DA3_CKPT. Without this
    the size won, the pack's weights sat unused, and a machine without a Hub
    cache downloaded 540 MB at scan time. The folder's config.json names the
    model ("da3-base"), which is how a folder is matched to a repo id.
    """
    import json

    folder = os.environ.get("MONOCLE_DA3_CKPT")
    if not folder:
        return repo_id
    config = Path(folder) / "config.json"
    try:
        name = str(json.loads(config.read_text(encoding="utf-8")).get("model_name", ""))
    except (OSError, ValueError):
        return repo_id
    return folder if name and f"depth-anything/{name.upper()}" == repo_id else repo_id


def load_da3_model(torch: Any, device: str, dtype: str, checkpoint: str | None = None) -> Any:
    """Resolve and build the Depth Anything 3 model.

    Resolution order:
      1. The depth_anything_3 PyPI package (module `depth_anything_3`).
      2. A checkpoint path in the MONOCLE_DA3_CKPT environment variable, loaded
         through that same package.
    If neither is available, raise a clear RuntimeError.

    DA3 API (verified against depth-anything-3 0.1.1): the model class is
    `depth_anything_3.api.DepthAnything3` (the package ships no top-level
    re-export, so `depth_anything_3.DepthAnything3` does not exist) and it gains
    `from_pretrained` from huggingface_hub's PyTorchModelHubMixin, returning a
    torch.nn.Module with `.to(device)` and `.eval()`. `from_pretrained` takes a
    Hub repo id such as `depth-anything/DA3-LARGE` (the package's own default is
    the constant `depth-anything/DA3NESTED-GIANT-LARGE-1.1`).
    """
    source = resolve_checkpoint(checkpoint)

    # macOS OpenMP guard. depth_anything_3 pulls in OpenCV (cv2, via its input
    # processor) and pycolmap, each of which ships its own OpenMP runtime. If
    # cv2's runtime initializes before Open3D's, Open3D's TSDF integration
    # segfaults (OMP #179) the instant it enters a parallel region; pycolmap's
    # duplicate libomp otherwise aborts the process outright (OMP #15). Importing
    # open3d here, before the DA3 import drags in cv2, pins Open3D's OpenMP
    # first so the runtimes coexist, and KMP_DUPLICATE_LIB_OK lets the duplicate
    # libomp load rather than abort. Both env vars must be set before that first
    # OpenMP-bearing import, which is why this sits ahead of the DA3 import.
    os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
    try:
        import open3d  # noqa: F401  (side effect: initialize Open3D's OpenMP first)
    except ImportError:
        pass  # No Open3D means the fusion path is off; that surfaces later in _fuse.

    try:
        from depth_anything_3.api import DepthAnything3
    except ImportError as error:
        raise MissingComponent(
            "Depth Anything 3 model code is unavailable: "
            f"{RECONSTRUCT_HINT}, or set MONOCLE_DA3_CKPT to a checkpoint path."
        ) from error

    # `source` was resolved above from the request, MONOCLE_DA3_CKPT, or the
    # Apache-2.0 BASE default (LARGE and GIANT are CC-BY-NC-4.0, opt-in).
    # torch 2.4 is the newest with MPS on macOS 12; DA3 needs patches there.
    mps_compat.apply(torch)
    target = resolve_device(torch, device)
    if target == "mps":
        mps_compat.limit_mps_memory()
    model = DepthAnything3.from_pretrained(source)
    model = model.to(target)
    model.eval()
    if target == "mps":
        _limit_head_chunk(model)
    return model


# Views the depth head decodes at once on MPS. Its upsampled features run to
# hundreds of megabytes per view at 504 px; DA3's default of 8 put 16 views
# over the memory cap. The head decodes each view on its own, so this only
# trades a little speed for a lower peak.
MPS_HEAD_CHUNK = 2


def _limit_head_chunk(model: Any) -> None:
    import functools
    import inspect

    head = getattr(getattr(model, "model", None), "head", None)
    if head is None or "chunk_size" not in inspect.signature(head.forward).parameters:
        _log.warning("DA3 depth head has no chunk_size; leaving its batching alone")
        return
    head.forward = functools.partial(head.forward, chunk_size=MPS_HEAD_CHUNK)


def cuda_available(torch: Any) -> bool:
    return bool(torch.cuda.is_available())


def mps_available(torch: Any) -> bool:
    backend = getattr(torch.backends, "mps", None)
    return backend is not None and bool(backend.is_available())


def auto_device(torch: Any) -> str:
    """Best device the machine offers: CUDA, then Apple MPS, then CPU."""
    if cuda_available(torch):
        return "cuda"
    if mps_available(torch):
        return "mps"
    return "cpu"


def resolve_device(torch: Any, device: str) -> str:
    """Turn a device request into a concrete torch device string.

    `auto` picks the best available accelerator. An explicit `cuda` or `mps` is
    honored only when that backend is actually available; when it is not we log a
    clear warning and fall back to the best available device rather than failing
    on hardware the box does not have. `cpu` is always honored.
    """
    if device == "cpu":
        return "cpu"
    if device == "cuda":
        if cuda_available(torch):
            return "cuda"
        fallback = auto_device(torch)
        _log.warning("requested CUDA device is unavailable; falling back to %s", fallback)
        return fallback
    if device == "mps":
        if mps_available(torch):
            return "mps"
        fallback = auto_device(torch)
        _log.warning("requested MPS device is unavailable; falling back to %s", fallback)
        return fallback
    # "auto" and any unrecognized value default to the best available device.
    return auto_device(torch)


def release_gpu_memory(torch: Any) -> None:
    """Return cached GPU memory to the system (MPS or CUDA)."""
    if mps_available(torch):
        torch.mps.empty_cache()
    elif torch.cuda.is_available():
        torch.cuda.empty_cache()


def prediction_to_views(
    prediction: Any, images: list[Any]
) -> list[tuple[Any, dict, Any]]:
    """Split a DA3 Prediction into one (depth, intrinsics, pose) triple per view.

    Returns one triple per input image, in input order:
      - depth: (H, W) float32 array, jointly consistent with the poses but only up
        to an unknown global scale (not guaranteed metric meters); 0 means invalid.
        Fusion sizes its voxel grid to these depths, so the arbitrary scale is fine.
      - intrinsics: {fx, fy, cx, cy, width, height} in pixels.
      - pose: (4, 4) float64 camera-from-world (world->camera) matrix.

    Pixels DA3 is least confident about are set to 0 (see
    :func:`confidence_threshold`), as DA3's own point-cloud export drops them.

    The Prediction carries `depth` (N, H, W), `intrinsics` (N, 3, 3 K), and
    `extrinsics` (N, 3, 4 world->camera). Iterating each stacked array over axis 0
    yields the per-view entries. The extrinsics are world->camera, exactly the
    extrinsic Open3D's TSDF integrate expects, so no inversion is needed
    downstream, but each (3, 4) is padded to a full 4x4 (see `pad_extrinsic`)
    because Open3D needs the homogeneous form.
    """
    import numpy as np

    depths = _as_list(prediction, "depth", len(images))
    intrinsics = _as_list(prediction, "intrinsics", len(images))
    poses = _as_list(prediction, "extrinsics", len(images))
    confidences = _confidences(prediction, len(images))
    keep_from = confidence_threshold(confidences) if confidences is not None else None

    views: list[tuple[Any, dict, Any]] = []
    for index, (image, depth, k, pose) in enumerate(zip(images, depths, intrinsics, poses)):
        depth_arr = to_numpy(depth).astype(np.float32)
        if confidences is not None:
            # Fused as 0, which is "no reading", like DA3's own export drops it.
            depth_arr = np.where(confidences[index] >= keep_from, depth_arr, 0.0).astype(np.float32)
        height, width = depth_arr.shape[:2]
        intr = _intrinsics_dict(to_numpy(k), width, height)
        pose_arr = pad_extrinsic(pose)
        views.append((depth_arr, intr, pose_arr))
    return views


# DA3's export (depth_anything_3/utils/export/glb.py, export_to_glb): keep a
# pixel whose confidence is at least 1.05, raised to the 40th percentile of
# every view's confidence, but never above the 90th. Confidence is exp(x) + 1,
# so 1.05 is "almost none" and the percentile does the work: about the lowest
# 40 percent of pixels go, mostly depth edges, sky and blank background.
CONFIDENCE_FLOOR = 1.05
CONFIDENCE_DROP_PERCENTILE = 40.0
CONFIDENCE_KEEP_PERCENTILE = 90.0


def confidence_threshold(confidences: Any) -> float:
    """The confidence a pixel needs to be kept, over all views at once."""
    import numpy as np

    values = np.asarray(confidences, dtype=np.float64)
    lower = float(np.percentile(values, CONFIDENCE_DROP_PERCENTILE))
    upper = float(np.percentile(values, CONFIDENCE_KEEP_PERCENTILE))
    return min(max(CONFIDENCE_FLOOR, lower), upper)


def _confidences(prediction: Any, count: int) -> Any:
    """The (N, H, W) confidence, or None when the model output has none."""
    import numpy as np

    value = getattr(prediction, "conf", None)
    if value is None and isinstance(prediction, dict):
        value = prediction.get("conf")
    if value is None:
        return None
    stacked = np.stack([to_numpy(c) for c in value]).astype(np.float32)
    if len(stacked) != count:
        raise RuntimeError(f"DA3 returned {len(stacked)} 'conf' entries for {count} views")
    return stacked


def pad_extrinsic(pose: Any) -> Any:
    """Return a 4x4 world->camera extrinsic from a (3, 4) or (4, 4) DA3 pose.

    DA3 hands back each extrinsic as a (3, 4) [R | t] world->camera matrix, but
    Open3D's TSDF integrate needs the full homogeneous 4x4. Stack the bottom row
    [0, 0, 0, 1] onto a (3, 4); a matrix that already carries that row (4, 4)
    passes through unchanged. Anything else is a contract violation we surface
    loudly rather than silently reshape.
    """
    import numpy as np

    arr = np.asarray(to_numpy(pose), dtype=np.float64)
    if arr.shape == (4, 4):
        return arr
    if arr.shape == (3, 4):
        bottom = np.array([[0.0, 0.0, 0.0, 1.0]], dtype=np.float64)
        return np.vstack((arr, bottom))
    raise RuntimeError(
        f"DA3 extrinsic has unexpected shape {arr.shape}; expected (3, 4) or (4, 4)."
    )


def _as_list(prediction: Any, field: str, count: int) -> list[Any]:
    """Pull a per-view field off the model output whether it is an attribute,
    a mapping key, or already a sequence of the right length."""
    if hasattr(prediction, field):
        value = getattr(prediction, field)
    elif isinstance(prediction, dict):
        value = prediction[field]
    else:
        value = prediction
    seq = list(value)
    if len(seq) != count:
        raise RuntimeError(f"DA3 returned {len(seq)} '{field}' entries for {count} views")
    return seq


def to_numpy(value: Any) -> Any:
    """Detach a torch tensor to a numpy array, or pass a numpy array through."""
    import numpy as np

    if hasattr(value, "detach"):
        return value.detach().cpu().numpy()
    return np.asarray(value)


def _intrinsics_dict(k: Any, width: int, height: int) -> dict[str, float]:
    """Build the intrinsics dict from a 3x3 camera matrix K."""
    k = k.reshape(3, 3)
    return {
        "fx": float(k[0, 0]),
        "fy": float(k[1, 1]),
        "cx": float(k[0, 2]),
        "cy": float(k[1, 2]),
        "width": int(width),
        "height": int(height),
    }
