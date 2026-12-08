"""Depth Anything V2 (Small) backend: single-view monocular depth to mesh.

The Small checkpoint is Apache-2.0, which is why it is the default: shippable in
a commercial build where the Base and Large checkpoints (CC-BY-NC) are not. This
module declares its metadata unconditionally; the heavy path raises a clear error
until the `depth` extra and model weights are present, so the app can list and
select it before anything is downloaded.

Scale caveat: monocular depth is *relative*. Depth Anything V2 predicts an
inverse-depth (disparity-like) map with no metric scale and no known origin, so
we cannot recover true millimetres from one image. We normalise the prediction
to [0, 1] and map it into a plausible, configurable metric window (near..far,
defaulting to 0.2..0.6 m) purely so the exported STL sits at a sane size. Treat
the absolute scale of a single-view scan as a placeholder, not a measurement.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from ..core.project import intrinsics_for, require_frames
from ..errors import EmptyResult
from ..outputs.export import write_all
from ..models.depth.da2_onnx import require_runtime, shared_model
from ..params import require_depth_window, require_params
from .base import Backend, Cancelled, Notify, ShouldCancel, require_mesh_output

# Default metric window the normalised disparity is mapped into (see caveat).
_DEFAULT_NEAR_M = 0.2
_DEFAULT_FAR_M = 0.6
# Fraction of the metric window used as the per-quad discontinuity threshold.
_EDGE_FRACTION = 0.05
# Cap on the meshed grid's larger side per quality tier; the depth map is strided
# down to this so a full-res frame does not produce millions of triangles.
_QUALITY_MESH_DIM = {"fast": 160, "balanced": 256, "high": 384}
_DEFAULT_QUALITY = "balanced"
# Pixels of border ring dropped before meshing: depth is least reliable at the
# frame edge, where the model has no context on one side.
_BORDER_TRIM = 2


class DepthAnythingV2Backend(Backend):
    def reconstruct(
        self, params: dict[str, Any], notify: Notify, should_cancel: ShouldCancel
    ) -> dict[str, Any]:
        require_mesh_output(params)
        require_params(params, "reconstruct", "framesDir", "outputDir")

        quality = str(params.get("quality", _DEFAULT_QUALITY))
        want_color = bool(params.get("color", False))
        near = float(params.get("nearMeters", _DEFAULT_NEAR_M))
        far = float(params.get("farMeters", _DEFAULT_FAR_M))
        # A swapped window would not fail below; it would silently invert the
        # depth in _to_metric_depth, so reject it before any work runs.
        require_depth_window(near, far)
        mesh_max_dim = int(params.get("meshMaxDim", _quality_mesh_dim(quality)))
        edge_threshold = float(
            params.get("edgeThresholdMeters", _EDGE_FRACTION * (far - near))
        )

        np, Image = require_runtime()
        from . import _depth_grid

        frames_dir = Path(params["framesDir"])
        out_dir = Path(params["outputDir"])
        out_dir.mkdir(parents=True, exist_ok=True)

        notify("progress", {"stage": "load", "ratio": 0.0, "message": "reading frames"})
        frame_paths = require_frames(frames_dir)

        image = _pick_sharpest(np, Image, frame_paths)
        width, height = image.size
        rgb = np.asarray(image, dtype=np.uint8)
        intrinsics = intrinsics_for(frames_dir, width, height)
        _check(should_cancel)

        notify("progress", {"stage": "infer", "ratio": 0.2, "message": "running depth model"})
        disparity = shared_model().disparity(image)
        depth = _to_metric_depth(np, disparity, near, far)
        depth = _denoise_depth(np, depth, rgb)
        _check(should_cancel)

        notify("progress", {"stage": "backproject", "ratio": 0.55, "message": "back-projecting"})
        depth_ds, rgb_ds, fx, fy, cx, cy = _downsample(np, depth, rgb, intrinsics, mesh_max_dim)
        depth_ds = _trim_border(np, depth_ds, _BORDER_TRIM)
        points = _depth_grid.backproject(depth_ds, fx, fy, cx, cy)
        _check(should_cancel)

        notify("progress", {"stage": "mesh", "ratio": 0.75, "message": "building mesh"})
        vertices, faces, vertex_colors = _depth_grid.build_indexed_grid_mesh(
            points, depth_ds, edge_threshold, colors=(rgb_ds if want_color else None)
        )
        if not faces:
            raise EmptyResult(
                "depth mesh is empty: every quad was dropped as invalid or "
                "discontinuous (try a larger edgeThresholdMeters)"
            )
        _check(should_cancel)

        notify("progress", {"stage": "write", "ratio": 0.9, "message": "writing outputs"})
        result = write_all(
            out_dir, "scan", vertices, faces, colors=(vertex_colors if want_color else None)
        )
        notify("progress", {"stage": "write", "ratio": 1.0, "message": "done"})
        return result


def _check(should_cancel: ShouldCancel) -> None:
    if should_cancel():
        raise Cancelled()


def _pick_sharpest(np: Any, Image: Any, frame_paths: list[Path]) -> Any:
    """Return the sharpest frame by variance of its Laplacian.

    Sharpness is measured on a grayscale copy with a 4-neighbour Laplacian
    computed by array slicing, so no opencv or scipy is required.
    """
    best_image = None
    best_score = -1.0
    for path in frame_paths:
        image = Image.open(path).convert("RGB")
        gray = np.asarray(image.convert("L"), dtype=np.float64)
        score = _variance_of_laplacian(np, gray)
        if score > best_score:
            best_score = score
            best_image = image
    assert best_image is not None
    return best_image


def _variance_of_laplacian(np: Any, gray: Any) -> float:
    if gray.shape[0] < 3 or gray.shape[1] < 3:
        return float(gray.var())
    center = gray[1:-1, 1:-1]
    laplacian = (
        4.0 * center
        - gray[:-2, 1:-1]
        - gray[2:, 1:-1]
        - gray[1:-1, :-2]
        - gray[1:-1, 2:]
    )
    return float(laplacian.var())


def _to_metric_depth(np: Any, disparity: Any, near: float, far: float) -> Any:
    """Map relative inverse depth into the near..far metric window.

    Depth Anything V2 predicts affine-invariant inverse depth, so a valid
    reconstruction has the form ``depth = 1 / (s * disparity + t)``. The
    normalized disparity is therefore interpolated in inverse depth, between
    ``1/far`` (lowest disparity) and ``1/near`` (highest), and then inverted.
    A linear map from disparity straight to depth is not in that family and
    stretches mid-range relief by up to a third inside the default window.
    A flat prediction collapses to the window's harmonic midpoint.
    """
    lo = float(disparity.min())
    hi = float(disparity.max())
    inv_near = 1.0 / near
    inv_far = 1.0 / far
    if hi - lo < 1e-9:
        return np.full_like(disparity, 2.0 / (inv_near + inv_far), dtype=np.float32)
    normalised = (disparity - lo) / (hi - lo)
    inverse_depth = inv_far + normalised * (inv_near - inv_far)
    return (1.0 / inverse_depth).astype(np.float32)


def _quality_mesh_dim(quality: str) -> int:
    """Map a quality tier to the meshed grid's larger-side cap in pixels."""
    return _QUALITY_MESH_DIM.get(quality, _QUALITY_MESH_DIM[_DEFAULT_QUALITY])


def _denoise_depth(np: Any, depth: Any, rgb: Any) -> Any:
    """Edge-aware denoise of the depth map, guided by the RGB frame.

    Monocular depth is noisy and its edges rarely land exactly on object edges.
    A joint bilateral filter (opencv-contrib) smooths depth while snapping its
    edges to the color image; without contrib we fall back to a plain bilateral
    filter (still edge-preserving on depth), and without opencv at all to a small
    numpy Gaussian. Each degradation is quieter but never fatal.
    """
    d = depth.astype(np.float32)
    try:
        import cv2
    except ImportError:
        return _gaussian_blur(np, d)

    ximgproc = getattr(cv2, "ximgproc", None)
    if ximgproc is not None and hasattr(ximgproc, "jointBilateralFilter"):
        # jointBilateralFilter requires the guide and source to share a bit depth;
        # depth is float32, so the RGB guide must be float32 in [0, 1] to match.
        guide = np.ascontiguousarray(rgb, dtype=np.float32)
        guide /= 255.0
        return ximgproc.jointBilateralFilter(guide, d, d=-1, sigmaColor=0.05, sigmaSpace=5.0)
    return cv2.bilateralFilter(d, d=5, sigmaColor=0.05, sigmaSpace=5.0)


def _gaussian_blur(np: Any, depth: Any) -> Any:
    """Separable 3-tap Gaussian, edge-replicated. The no-opencv denoise floor."""
    kernel = np.array([1.0, 2.0, 1.0], dtype=np.float32)
    kernel /= kernel.sum()
    d = depth.astype(np.float32)
    padded = np.pad(d, ((0, 0), (1, 1)), mode="edge")
    d = kernel[0] * padded[:, :-2] + kernel[1] * padded[:, 1:-1] + kernel[2] * padded[:, 2:]
    padded = np.pad(d, ((1, 1), (0, 0)), mode="edge")
    d = kernel[0] * padded[:-2, :] + kernel[1] * padded[1:-1, :] + kernel[2] * padded[2:, :]
    return d.astype(np.float32)


def _downsample(
    np: Any, depth: Any, rgb: Any, intrinsics: dict[str, float], mesh_max_dim: int
) -> tuple[Any, Any, float, float, float, float]:
    """Stride depth and its RGB down to mesh_max_dim and scale intrinsics to match.

    Striding (rather than interpolating) preserves sharp silhouette edges so the
    discontinuity test in the grid mesher stays meaningful, and keeps the RGB
    exactly aligned to depth for per-vertex color sampling.
    """
    height, width = depth.shape
    step = max(1, math.ceil(max(height, width) / max(1, mesh_max_dim)))
    if step == 1:
        return (
            depth,
            rgb,
            intrinsics["fx"],
            intrinsics["fy"],
            intrinsics["cx"],
            intrinsics["cy"],
        )
    return (
        depth[::step, ::step],
        rgb[::step, ::step],
        intrinsics["fx"] / step,
        intrinsics["fy"] / step,
        intrinsics["cx"] / step,
        intrinsics["cy"] / step,
    )


def _trim_border(np: Any, depth: Any, border: int) -> Any:
    """Invalidate a border ring by zeroing it, dropping unreliable edge quads.

    Zeroing (rather than cropping) keeps the array shape and intrinsics intact:
    the grid mesher already skips any quad with a zero-depth corner, so the ring
    of triangles at the frame edge simply never forms.
    """
    if border <= 0 or depth.shape[0] <= 2 * border or depth.shape[1] <= 2 * border:
        return depth
    d = depth.copy()
    d[:border, :] = 0.0
    d[-border:, :] = 0.0
    d[:, :border] = 0.0
    d[:, -border:] = 0.0
    return d
