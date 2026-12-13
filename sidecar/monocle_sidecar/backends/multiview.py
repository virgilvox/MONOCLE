"""Feed-forward multi-view backend (Depth Anything 3 / VGGT class).

Depth Anything 3 takes a set of unposed RGB views and predicts, jointly, a depth
map, camera intrinsics, and a camera pose for every view. Depth and poses share
one frame and one scale, but that scale is not guaranteed metric, so fusion sizes
its voxel grid to the batch (see _fuse). This backend is a thin adapter: load
frames, run the model, wrap each view as a PosedDepthFrame, fuse, and export.

The default checkpoint, DA3-BASE, is Apache-2.0, hence commercial_use = true in
the registry. LARGE and GIANT are CC-BY-NC-4.0 and only run when asked for.
Model code and weights live behind the optional 'reconstruct' extra plus the
'depth-anything-3' package; until those are present every heavy path raises a
clear RuntimeError, so the app can still list and select this backend.

DA3 API assumption: the exact inference entry point of the depth_anything_3
package is not stable across releases. Every call into it is isolated in
_infer_da3 below and in models/depth/da3_runtime.py (and, for the native
non-mesh outputs, in da3_outputs), each of which documents what it assumes and must be verified against
the pinned package version before shipping. The rest of the pipeline (frame
selection, fusion, export, progress, cancellation) is correct independent of those
details.

Output kinds: `mesh` (the default) fuses depth into a watertight TSDF surface and
writes the STL/PLY/GLB/3MF/OBJ/USDZ matrix. `pointCloud` and `colmap` skip
fusion and use Depth Anything 3's own exporters (see da3_outputs). `gaussian`
is a splat: DA3's learned Gaussians on a Giant checkpoint, or a quick splat
made from the depth on any other (``outputs/splat.py``); the request's
`splat` (auto, learned, quick) chooses, auto taking learned where it can.

Camera poses: unless the request says `refinePoses: false`, DA3's own poses
are tightened with COLMAP and DA3 runs again at them before any output is
written (``tracking/da3_refinement.py``).
Only this multi-view backend supports the non-mesh outputs; the mono/walk/
synthetic backends produce a mesh only and reject the others via
base.require_mesh_output.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from ..core.project import require_frames
from ..errors import EmptyResult, InvalidParams, MissingComponent
from ..outputs.mesh_export import export_fused_mesh, finish_fused_mesh
from ..params import require_params
from ..models.depth import da3_budget
from ..models.depth.da3_options import Da3Options
from ..models.depth.da3_runtime import (
    RECONSTRUCT_HINT as _RECONSTRUCT_HINT,
    load_da3_model as _load_da3_model,
    prediction_to_views as _prediction_to_views,
    release_gpu_memory,
    require_torch as _require_torch,
    resolve_checkpoint as _resolve_checkpoint,
    resolve_device as _resolve_device,
)
from . import da3_outputs
from ..progress import Progress, StageProgress
from .base import Backend, Cancelled, Notify, ShouldCancel

_log = logging.getLogger(__name__)

# Output kinds this backend produces. `mesh` fuses; the rest are native DA3
# exports handled by da3_outputs, or a quick splat (outputs/splat.py).
_SUPPORTED_OUTPUTS = frozenset({"mesh", "pointCloud", "colmap", "gaussian"})
# How a gaussian output is made: auto picks learned on a Giant checkpoint.
_SPLAT_SOURCES = ("auto", "learned", "quick")

# Cap on how many views we feed the model. Feed-forward multi-view transformers
# hold every view in memory at once, so an unbounded capture would blow up VRAM.
# Forty evenly spaced keyframes is plenty of coverage for a turntable-style scan.
_MAX_FRAMES = 40

# Where each step ends on the job's progress bar. The model pass is most of the
# time and reports nothing while it runs.
LOAD_END = 0.05
FIRST_PASS_END = 0.4
INFER_END = 0.7
FUSE_END = 0.85
MESH_END = 0.95



class MultiViewBackend(Backend):
    """Reconstruct from unposed multi-view RGB with a Depth Anything 3 model."""

    def reconstruct(
        self, params: dict[str, Any], notify: Notify, should_cancel: ShouldCancel
    ) -> dict[str, Any]:
        # Fail fast on a missing environment before touching frames or fusion,
        # so selecting this backend without the extras gives one clear error.
        require_params(params, "reconstruct", "framesDir", "outputDir")
        torch = _require_torch()

        quality = str(params.get("quality", "balanced"))
        want_color = bool(params.get("color", False))
        da3 = Da3Options.from_params(params)
        checkpoint = da3.checkpoint
        output = str(params.get("output", "mesh"))
        # params.device (auto|cpu|mps|cuda) overrides the registry's configured
        # device; the concrete torch device is chosen later by _resolve_device.
        device = _select_device(params, self.config.device)

        if output not in _SUPPORTED_OUTPUTS:
            raise InvalidParams(
                f"unknown output '{output}'; supported: "
                f"{', '.join(sorted(_SUPPORTED_OUTPUTS))}"
            )

        frames_dir = Path(params["framesDir"])
        out_dir = Path(params["outputDir"])
        out_dir.mkdir(parents=True, exist_ok=True)

        # Reject a learned splat the checkpoint cannot make before the
        # expensive forward pass runs, not after.
        learned = output == "gaussian" and _wants_learned_splat(params, _resolve_checkpoint(checkpoint))

        progress = Progress(notify)
        progress.at("load", 0.0, "loading frames")
        frame_paths = _select_frame_paths(frames_dir)
        images = _load_images(frame_paths, progress.band("load", 0.0, LOAD_END), should_cancel)
        _check_cancel(should_cancel)

        progress.at("infer", LOAD_END, f"running Depth Anything 3 on {len(images)} views")
        # One pass holds every view; start from what the device can take and
        # retry on fewer views if it still runs out of memory.
        kept, prediction = da3_budget.run_within_memory(
            len(images),
            da3_budget.max_views(_resolve_device(torch, device)),
            lambda idx: _infer_da3(
                [images[i] for i in idx],
                torch,
                device,
                self.config.dtype,
                checkpoint,
                infer_gs=learned,
            ),
            lambda: release_gpu_memory(torch),
        )
        frame_paths = [frame_paths[i] for i in kept]
        images = [images[i] for i in kept]
        _check_cancel(should_cancel)

        warnings: list[str] = []
        if da3.refine_poses:
            prediction, note = _refined_prediction(
                prediction,
                images,
                frame_paths,
                frames_dir,
                lambda extrinsics, intrinsics: _infer_da3(
                    images, torch, device, self.config.dtype, checkpoint,
                    infer_gs=learned, extrinsics=extrinsics, intrinsics=intrinsics,
                ),
                progress.band("refine", FIRST_PASS_END, INFER_END),
                should_cancel,
            )
            if note:
                warnings.append(note)
            _check_cancel(should_cancel)

        if output != "mesh":
            result = _export_native(output, prediction, out_dir, frame_paths, progress, images, learned)
            return {**result, "warnings": warnings} if warnings else result

        progress.at("fuse", INFER_END, "fusing depth frames")
        views = _prediction_to_views(prediction, images)
        posed = _to_posed_frames(images, views, want_color)
        _check_cancel(should_cancel)
        mesh = _fuse(posed)
        _check_cancel(should_cancel)

        progress.at("mesh", FUSE_END, "cleaning mesh")
        mesh = finish_fused_mesh(mesh, quality)
        _check_cancel(should_cancel)
        if _is_empty(mesh):
            raise EmptyResult(
                "multi-view fusion produced an empty mesh: check that the views "
                "overlap and the subject sits within the depth range"
            )

        progress.at("write", MESH_END, "writing outputs")
        result = export_fused_mesh(mesh, out_dir, want_color)
        if warnings:
            result["warnings"] = warnings
        progress.at("write", 1.0, "done")
        return result


def _wants_learned_splat(params: dict[str, Any], checkpoint: str) -> bool:
    """Whether a gaussian output uses DA3's splat head (else a quick splat).
    Asking for ``learned`` on a checkpoint without the head is an error."""
    source = str(params.get("splat", "auto"))
    if source not in _SPLAT_SOURCES:
        raise InvalidParams(f"splat must be one of {', '.join(_SPLAT_SOURCES)}, got {source!r}")
    if source == "learned":
        da3_outputs.require_gaussian_capable(checkpoint)
        return True
    return source == "auto" and da3_outputs.is_gaussian_capable(checkpoint)


def _refined_prediction(
    prediction: Any,
    images: list[Any],
    frame_paths: list[Path],
    frames_dir: Path,
    rerun: Any,
    report: StageProgress,
    should_cancel: ShouldCancel,
) -> tuple[Any, str | None]:
    """DA3's prediction again at COLMAP-refined poses, or the first one and
    the scan warning to show (None when COLMAP is not installed). ``frame_paths`` are the views DA3 saw, out of
    every frame in ``frames_dir``; ``rerun(extrinsics, intrinsics)``
    predicts every view at the given cameras."""
    import numpy as np

    from ..models.depth.da3_multiview import k_matrix
    from ..sfm.refine import NOT_REFINED
    from ..tracking.da3_refinement import normalised, refine_views

    views = [(depth, k_matrix(intr), pose) for depth, intr, pose in _prediction_to_views(prediction, images)]
    all_paths = require_frames(frames_dir)
    position = {path: i for i, path in enumerate(all_paths)}
    refinement = refine_views(
        all_paths,
        [position[path] for path in frame_paths],
        images,
        views,
        lambda fraction, stage: report(0.6 * fraction, stage),
        should_cancel,
    )
    if not refinement.changed:
        _log.info("camera poses not refined: %s", refinement.note)
        return prediction, NOT_REFINED if refinement.available else None
    report(0.6, f"Depth Anything 3 at {refinement.refined} refined camera positions")
    try:
        second = rerun(normalised(refinement.cfws), np.asarray(refinement.ks))
    except Exception as error:  # noqa: BLE001 - the first pass is still a result
        if not da3_budget.is_out_of_memory(error):
            raise
        _log.info("camera poses not refined: out of memory on the second pass")
        return prediction, NOT_REFINED
    report(1.0, "second pass done")
    return second, None


def _check_cancel(should_cancel: ShouldCancel) -> None:
    if should_cancel():
        raise Cancelled()


def _export_native(
    output: str,
    prediction: Any,
    out_dir: Path,
    frame_paths: list[Path],
    progress: Progress,
    images: list[Any] | None = None,
    learned: bool = True,
) -> dict[str, Any]:
    """Write a non-mesh DA3 output (point cloud, COLMAP, or Gaussian splat).

    DA3's own exports are delegated to da3_outputs, which owns the DA3 export
    API; a quick splat is built here from the depth. The output kind was
    validated in reconstruct, so a miss here is a programming error.
    """
    progress.at("write", INFER_END, f"writing {output}")
    if output == "pointCloud":
        result = da3_outputs.export_point_cloud(prediction, out_dir)
    elif output == "colmap":
        result = da3_outputs.export_colmap(prediction, out_dir, [str(p) for p in frame_paths])
    elif output == "gaussian" and learned:
        result = da3_outputs.export_gaussian(prediction, out_dir)
        result = _with_splat_preview(result, out_dir, "learned")
    elif output == "gaussian":
        result = _quick_splat(prediction, images or [], out_dir)
    else:  # pragma: no cover - reconstruct validates output before this is reached
        raise RuntimeError(f"unsupported native output '{output}'")
    progress.at("write", 1.0, "done")
    return result


def _quick_splat(prediction: Any, images: list[Any], out_dir: Path) -> dict[str, Any]:
    """A splat from DA3's confident depth: one Gaussian per pixel footprint."""
    import numpy as np
    from PIL import Image

    from ..models.depth.da3_multiview import k_matrix
    from ..outputs.splat import quick_splat, write_splat

    views = [(depth, k_matrix(intr), pose) for depth, intr, pose in _prediction_to_views(prediction, images)]
    colours = [
        np.asarray(Image.fromarray(np.asarray(image, dtype=np.uint8)).resize(depth.shape[::-1], Image.BILINEAR))
        for (depth, _, _), image in zip(views, images)
    ]
    try:
        splat = quick_splat(views, colours)
    except ValueError as error:
        raise EmptyResult("Depth Anything 3 was not confident about any pixel: nothing to splat") from error
    ply = Path(out_dir) / "splat.ply"
    count = write_splat(ply, splat)
    result = {
        "meshPath": str(ply),
        "pointCloudPath": str(ply),
        "vertexCount": count,
        "triangleCount": 0,
        "hasColor": True,
        "output": "gaussian",
        "artifacts": {"gsPly": str(ply)},
    }
    return _with_splat_preview(result, out_dir, "quick")


def _with_splat_preview(result: dict[str, Any], out_dir: Path, source: str) -> dict[str, Any]:
    """Point the app's viewer at a coloured point GLB of the splat."""
    from ..outputs.splat import write_preview

    preview = Path(out_dir) / "splat_preview.glb"
    points = write_preview(Path(result["meshPath"]), preview)
    return {
        **result,
        "previewPath": str(preview),
        "vertexCount": result.get("vertexCount") or points,
        "splatSource": source,
        "artifacts": {**result.get("artifacts", {}), "splatPreview": str(preview)},
    }


def _select_frame_paths(frames_dir: Path) -> list[Path]:
    """Sorted RGB keyframes, subsampled to at most _MAX_FRAMES evenly spaced views."""
    paths = require_frames(frames_dir)
    if len(paths) <= _MAX_FRAMES:
        return paths
    last = len(paths) - 1
    picked = {round(i * last / (_MAX_FRAMES - 1)) for i in range(_MAX_FRAMES)}
    return [paths[i] for i in sorted(picked)]


def _load_images(
    paths: list[Path], report: StageProgress, should_cancel: ShouldCancel
) -> list[Any]:
    """Read each keyframe into an (H, W, 3) uint8 array, dropping any alpha."""
    try:
        import numpy as np
        from PIL import Image
    except ImportError as error:
        raise MissingComponent(f"Image loading is unavailable: {_RECONSTRUCT_HINT}.") from error

    images: list[Any] = []
    for i, path in enumerate(paths):
        _check_cancel(should_cancel)
        with Image.open(path) as handle:
            images.append(np.asarray(handle.convert("RGB"), dtype=np.uint8))
        report((i + 1) / len(paths), path.name)
    return images


def _select_device(params: dict[str, Any], config_device: str) -> str:
    """Effective device request: params.device overrides the backend config.

    The app's advanced compute lever sends ReconstructParams.device
    (auto|cpu|mps|cuda). An explicit value wins over the registry's configured
    device; `auto` (the default) defers to the config, which is itself usually
    `auto`. The concrete torch device is chosen later by _resolve_device.
    """
    requested = str(params.get("device", "auto"))
    return requested if requested != "auto" else config_device


def _infer_da3(
    images: list[Any],
    torch: Any,
    device: str,
    dtype: str,
    checkpoint: str | None = None,
    infer_gs: bool = False,
    extrinsics: Any = None,
    intrinsics: Any = None,
) -> Any:
    """Run Depth Anything 3 over all views jointly and return the raw Prediction.

    `model.inference(images)` takes the full list of views at once (numpy arrays,
    PIL images, or paths) so poses come out in one shared world frame, and returns
    a `Prediction` dataclass (fields depth, intrinsics, extrinsics, conf,
    processed_images, gaussians, ...). The mesh path splits it into per-view
    triples with _prediction_to_views; the native outputs pass it straight to
    da3_outputs.

    infer_gs=True also predicts per-view Gaussians (needed for the gaussian
    output). It is only valid on a Gaussian-capable checkpoint; the caller gates
    that with da3_outputs.require_gaussian_capable before this runs.

    ``extrinsics`` (N x 4 x 4 camera-from-world) and ``intrinsics`` (N x 3 x 3
    at the images' own size) make DA3 predict at those cameras.

    DA3 API (verified against depth-anything-3 0.1.1): inference and the export
    entry points are isolated here and in da3_outputs so a package change has one
    place to fix.
    """
    model = _load_da3_model(torch, device, dtype, checkpoint)
    try:
        with torch.no_grad():
            if extrinsics is None:
                return model.inference(images, infer_gs=infer_gs)
            import numpy as np

            return model.inference(
                images,
                extrinsics=np.asarray(extrinsics, dtype=np.float32),
                intrinsics=np.asarray(intrinsics, dtype=np.float32),
                infer_gs=infer_gs,
            )
    finally:
        # Hand the GPU memory back: the fusion that follows runs on the CPU.
        release_gpu_memory(torch)


def _to_posed_frames(
    images: list[Any], views: list[tuple[Any, dict, Any]], want_color: bool
) -> list[Any]:
    """Wrap each (depth, intrinsics, pose) view as a fusion PosedDepthFrame.

    When color capture is on, the source image rides along as vertex color. DA3
    predicts depth at its own working resolution, which rarely matches the source
    frame, so the RGB is resized to the depth map rather than dropped: dropping it
    silently produced geometry-only output on nearly every real scan (M7).
    """
    from ..fusion.frames import PosedDepthFrame

    frames = []
    for image, (depth, intrinsics, pose) in zip(images, views):
        color = _resize_rgb(image, depth.shape[:2]) if want_color else None
        frames.append(
            PosedDepthFrame(depth=depth, intrinsics=intrinsics, pose=pose, color=color)
        )
    return frames


def _resize_rgb(image: Any, target_hw: tuple[int, int]) -> Any:
    """Resize an (H, W, 3) uint8 image to the depth map's (H, W) so color aligns.

    Uses OpenCV (present with the multiview extra) with area sampling when
    shrinking and linear when growing; falls back to nearest-neighbour numpy so
    color survives even without cv2.
    """
    import numpy as np

    target_h, target_w = int(target_hw[0]), int(target_hw[1])
    if image.shape[:2] == (target_h, target_w):
        return image
    try:
        import cv2

        shrinking = target_h * target_w < image.shape[0] * image.shape[1]
        interp = cv2.INTER_AREA if shrinking else cv2.INTER_LINEAR
        return cv2.resize(image, (target_w, target_h), interpolation=interp)
    except ImportError:
        rows = np.linspace(0, image.shape[0] - 1, target_h).round().astype(int)
        cols = np.linspace(0, image.shape[1] - 1, target_w).round().astype(int)
        return image[rows][:, cols]


def _fuse(frames: list[Any]) -> Any:
    """Integrate posed depth frames into a single triangle mesh via TSDF fusion.

    Depth Anything 3's depth is jointly consistent with its poses but only up to
    an unknown global scale, so the metric TSDF defaults do not fit it. Sizing the
    voxel and truncation to the batch's own depth statistics keeps fusion stable
    whatever absolute scale the model produced.
    """
    try:
        from ..fusion.tsdf import integrate_depth_frames, suggest_fusion_params
    except ImportError as error:
        raise MissingComponent(f"TSDF fusion is unavailable: {_RECONSTRUCT_HINT}.") from error
    return integrate_depth_frames(frames, **suggest_fusion_params(frames))


def _is_empty(mesh: Any) -> bool:
    """True when the fused mesh carries no triangles, so it must not be exported.

    Fusion or cleanup can leave nothing behind (no view overlap, the subject
    outside the depth range). Exporting that would report success for a file with
    no geometry, so the backend raises instead. Works on any object exposing a
    length-able `triangles`, which is what Open3D's TriangleMesh provides.
    """
    return len(mesh.triangles) == 0
