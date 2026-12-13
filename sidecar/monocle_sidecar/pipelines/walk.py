"""The Object scan (walk-around) recipe as cached stages.

    fuse    the engine for how the capture moved (``scan_engine``) over every
            frame: depth, tracking, scale, TSDF
    finish  crop to the camera axis and cut away the support the object stood
            on (finishing/isolate), then repair, keep the main body, smooth,
            decimate to the quality tier, and stand it upright where up is
            known (finishing/level)
    export  every format, in the y-up export frame, into the output folder

``fuse`` is keyed by the frames' content and intrinsics, the motion, where
the masks come from, and the empty-scene frames when they are the source; ``finish`` by the fuse key and the
quality tier. Asking again at another quality reruns only finish
and export; reconstructing the same frames twice reruns only export. With a
cache folder the per-frame depth is cached as well (see ``depth_runner.DepthRunner``),
so a fuse that runs again on the same frames skips the depth model. A live
scan's depth does not carry over: the preview runs the model at a smaller
input, which is part of the key.

Without a cache folder every stage runs in a temporary one that is removed at
the end, so callers that inject their own engine (the evaluation harness feeds
exact depth) can never mix results with real runs.
"""

from __future__ import annotations

import json
import tempfile
from collections.abc import Callable
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from ..backends.base import Cancelled, Notify, ShouldCancel
from ..core.project import INTRINSICS_FILE
from ..errors import EmptyResult
from ..core.project import list_background
from ..models.depth.da3_options import Da3Options
from ..outputs.mesh_export import export_fused_mesh, finish_fused_mesh
from ..progress import Progress, StageProgress, call_finish
from .cache import StageCache, hash_file, stage_key
from .scan_engine import DEFAULT_DEPTH_MODEL, DEFAULT_MOTION, build_final_engine

# Bump when a stage's output changes for the same inputs.
# 2: a moving camera runs the object engine with ISNet masks (finding 5).
# 3: empty-scene masks measure each pixel's noise; grainy cameras gave none.
# 4: empty-scene masks take the color shift from the background, not the frame.
# 5: a portrait capture without intrinsics gets 60 degrees across its height.
# 6: Depth Anything 3 fuses at two pixels of footprint, not a fixed 4 mm, and
#    a turntable engine records which way is up.
# 7: Depth Anything 3's truncation is 8 voxels, not 4.
# 8: the fuse stage judges how far round the subject the cameras went (narrow-orbit).
FUSE_VERSION = 8
# Finish 4: the "mostly empty" verdict judges a small mesh by its shape.
# 5: smoothing and decimation keep measured vertex colours, pieces are judged
#    before non-manifold repair, and the mesh is stood upright (finishing/level).
# 6: vertices decimation leaves non-finite are dropped (fusion/cleanup.py).
FINISH_VERSION = 6

FUSED_MESH = "fused.ply"
PLACED_POSES = "placed.json"
FINISHED_MESH = "finished.ply"
# The finish stage's verdict on the fused mesh (finishing/verdict.py).
VERDICT = "verdict.json"

EngineFactory = Callable[[Path], Any]

# Where each stage ends on the job's progress bar. Fusing is nearly all of the
# time; within it, an engine says how much its ``finish`` takes (``finish_share``):
# Depth Anything 3 does all its work there, the frame-by-frame engines little.
FUSE_END = 0.85
FINISH_END = 0.95


def run_walk_recipe(
    frame_paths: list[Path],
    frames_dir: Path,
    out_dir: Path,
    quality: str,
    want_color: bool,
    notify: Notify,
    should_cancel: ShouldCancel,
    *,
    cache_dir: Path | None = None,
    engine_factory: EngineFactory | None = None,
    motion: str = DEFAULT_MOTION,
    depth_model: str = DEFAULT_DEPTH_MODEL,
    markerless: bool = False,
    da3: Da3Options | None = None,
) -> dict[str, Any]:
    """Reconstruct ``frame_paths`` and write every export format to ``out_dir``.

    ``motion`` is what moved during capture, ``depth_model`` the user's
    choice of model, ``da3`` the Depth Anything 3 size and pose refinement, and
    ``markerless`` whether the user allows camera poses to be estimated from
    depth (see ``scan_engine``); an injected ``engine_factory`` replaces them.
    """
    da3 = da3 or Da3Options()
    persistent = cache_dir if engine_factory is None else None
    progress = Progress(notify)
    with _cache_root(persistent) as root:
        cache = StageCache(root)
        factory = engine_factory or _default_engine(
            Path(root) if persistent else None, motion, depth_model, markerless, da3
        )
        # An injected engine brings its own depth (the evaluation's exact depth,
        # say) and always gets a throwaway cache, so its key need not name the
        # model, and resolving the model must not demand weights it never uses.
        params = (
            {"engine": "injected"}
            if engine_factory is not None
            else _fuse_params(motion, frames_dir, depth_model, markerless, da3)
        )
        fuse_key = stage_key("fuse", FUSE_VERSION, params, _input_hashes(frame_paths, frames_dir))
        fused = cache.get_or_build(
            "fuse",
            fuse_key,
            lambda folder: _fuse(folder, factory, frame_paths, frames_dir, progress.band("fuse", 0.0, FUSE_END), should_cancel),
        )
        _check(should_cancel)

        progress.at("mesh", FUSE_END, "cleaning mesh")
        finish_key = stage_key("finish", FINISH_VERSION, {"quality": quality}, [fuse_key])
        finished = cache.get_or_build("finish", finish_key, lambda folder: _finish(fused, folder, quality))
        _check(should_cancel)

        progress.at("write", FINISH_END, "writing outputs")
        result = export_fused_mesh(_read_mesh(finished / FINISHED_MESH), out_dir, want_color)
        # The finished mesh was levelled in the fusion frame; fold that turn in.
        result["exportFromFused"] = _after_levelling(result["exportFromFused"], StageCache.meta(finished).get("up"))
        warnings = json.loads((finished / VERDICT).read_text(encoding="utf-8"))["warnings"]
        if warnings:
            result["warnings"] = warnings
        if StageCache.meta(fused).get("provisional", False):
            # A stand-in (DA3 out of memory, built by the object engine) is
            # not kept under the key of the scan that was asked for.
            cache.discard("finish", finish_key)
            cache.discard("fuse", fuse_key)
        progress.at("write", 1.0, "done")
        return result


def read_placed_poses(fused_folder: Path) -> dict[int, list[list[float]]]:
    """Camera-from-world pose per placed frame index, as stored by ``fuse``."""
    raw = json.loads((fused_folder / PLACED_POSES).read_text(encoding="utf-8"))
    return {int(index): pose for index, pose in raw.items()}


@contextmanager
def _cache_root(cache_dir: Path | None):
    if cache_dir is not None:
        Path(cache_dir).mkdir(parents=True, exist_ok=True)
        yield Path(cache_dir)
        return
    with tempfile.TemporaryDirectory(prefix="monocle-stages-") as scratch:
        yield Path(scratch)


def _default_engine(
    depth_cache: Path | None, motion: str, depth_model: str, markerless: bool, da3: Da3Options
) -> EngineFactory:
    def build(frames_dir: Path) -> Any:
        from ..depth_runner import DepthRunner
        from .scan_engine import engine_kind

        # Only the object-scan engine runs Depth Anything V2. Building its
        # runner for DA3 or a depth camera would load (or download) a model
        # the scan never uses.
        runner = None
        if engine_kind(motion, frames_dir, depth_model) == "object-scan":
            runner = DepthRunner(frames_dir=frames_dir, cache_dir=depth_cache)
        return build_final_engine(motion, frames_dir, runner, depth_model, markerless, da3)

    return build


def _fuse_params(
    motion: str, frames_dir: Path, depth_model: str, markerless: bool = False, da3: Da3Options | None = None
) -> dict[str, Any]:
    from .scan_engine import engine_kind, mask_source, rgbd_pose_source

    kind = engine_kind(motion, frames_dir, depth_model)
    if kind == "given-mesh":
        from .given_mesh import FUSED_MESH_FILE
        from .given_records import record_path

        folder = Path(frames_dir)
        return {
            "engine": kind,
            "mesh": hash_file(folder / FUSED_MESH_FILE),
            "record": hash_file(record_path(folder)),
        }
    if kind == "rgbd":
        # Measured depth: no depth model and no masks are involved. Raises
        # NoPoses before any work when there is no way to place the frames.
        return {"engine": "rgbd", "poses": rgbd_pose_source(frames_dir, markerless)}
    masks = mask_source(motion, frames_dir)
    params: dict[str, Any] = {"engine": kind, "motion": motion, "masks": masks}
    if kind == "turntable":
        from ..ciclop.turntable import TURNTABLE_FILE

        params["turntable"] = hash_file(Path(frames_dir) / TURNTABLE_FILE)
    elif kind == "object-scan":
        from ..models.depth.da2_onnx import resolve_model_path

        model = Path(resolve_model_path())
        params["depth_model"] = model.name
        params["depth_model_bytes"] = model.stat().st_size if model.exists() else 0
    else:
        from ..models.depth.da3_runtime import resolve_checkpoint

        da3 = da3 or Da3Options()
        params["da3_checkpoint"] = resolve_checkpoint(da3.checkpoint)
        # Only a moving camera is refined (tracking/da3_refinement.py).
        params["da3_refine"] = da3.refine_poses and motion == "camera"
    if masks == "empty-scene":
        params["background"] = [hash_file(path) for path in list_background(frames_dir)]
    return params


def _input_hashes(frame_paths: list[Path], frames_dir: Path) -> list[str]:
    from ..rgbd.session import DEPTH_GLOB

    hashes = [hash_file(path) for path in frame_paths]
    hashes += [hash_file(path) for path in sorted(Path(frames_dir).glob(DEPTH_GLOB))]
    intrinsics = Path(frames_dir) / INTRINSICS_FILE
    hashes.append(hash_file(intrinsics) if intrinsics.exists() else "no-intrinsics")
    return hashes


def _fuse(
    folder: Path,
    factory: EngineFactory,
    frame_paths: list[Path],
    frames_dir: Path,
    report: StageProgress,
    should_cancel: ShouldCancel,
) -> dict[str, Any]:
    from ..fusion.tsdf_volume import require_open3d

    o3d = require_open3d()
    engine = factory(frames_dir)
    share = min(1.0, max(0.0, float(getattr(engine, "finish_share", 0.0))))
    frames_end = 1.0 - share
    mesh = None
    for index, path in enumerate(frame_paths):
        _check(should_cancel)
        mesh = engine.add_frame(path)
        report(frames_end * (index + 1) / len(frame_paths), f"frame {index + 1} of {len(frame_paths)}")
    # An engine that defers fusion (ObjectScanFusion) fuses its last frames
    # here; its add_frame returns no mesh. Depth Anything 3 does all its work
    # here, reports how far it is, and checks for Cancel as it goes.
    finish = getattr(engine, "finish", None)
    if finish is not None:
        mesh = call_finish(
            finish,
            lambda ratio, message: report(frames_end + share * ratio, message),
            should_cancel,
        )
        _check(should_cancel)
    if mesh is None or len(mesh.triangles) == 0:
        raise EmptyResult(
            "walk-around fusion produced an empty mesh: the frames may not track "
            "(too little parallax or texture). Try a slower, more textured sweep."
        )
    o3d.io.write_triangle_mesh(str(folder / FUSED_MESH), mesh, write_vertex_colors=True)
    placed = {str(i): pose.tolist() for i, pose in getattr(engine, "placed_poses", {}).items()}
    (folder / PLACED_POSES).write_text(json.dumps(placed), encoding="utf-8")
    # An engine that fused only the object (the turntable hull) says so, and
    # the finish stage then has no support surface to look for.
    isolated = bool(getattr(engine, "isolated", False))
    up = getattr(engine, "up", None)
    # What the engine knows about its own camera path: a mesh's shape cannot
    # show that the poses were guessed or drifted.
    warnings = list(getattr(engine, "warnings", []))
    if not isolated:
        # A turntable hull's views are the motor's exact circle; any other
        # engine's views are judged on how far round the subject they went.
        import numpy as np

        from ..finishing.orbit import orbit_warnings

        poses = [np.asarray(pose, dtype=np.float64) for pose in getattr(engine, "placed_poses", {}).values()]
        warnings += orbit_warnings(np.asarray(mesh.vertices), poses)
    provisional = bool(getattr(engine, "provisional", False))
    return {
        "frames": len(frame_paths),
        "placed": len(placed),
        "isolated": isolated,
        "warnings": warnings,
        "provisional": provisional,
        "up": None if up is None else [float(value) for value in up],
    }


def _finish(fused: Path, folder: Path, quality: str) -> dict[str, Any]:
    import numpy as np

    from ..finishing.isolate import Isolation, isolate_object
    from ..finishing.level import choose_up, horizon_up, level_mesh
    from ..finishing.verdict import assess
    from ..fusion.tsdf_volume import require_open3d

    o3d = require_open3d()
    mesh = _read_mesh(fused / FUSED_MESH)
    warnings = _fused_meta(fused).get("warnings", []) + assess(mesh)
    (folder / VERDICT).write_text(json.dumps({"warnings": warnings}), encoding="utf-8")
    poses = [np.asarray(pose, dtype=np.float64) for pose in read_placed_poses(fused).values()]
    isolation = Isolation() if _fused_isolated(fused) else isolate_object(mesh, poses)
    if len(mesh.triangles) == 0:
        raise EmptyResult(
            "nothing was left after cutting away the surface the object stood on "
            "and what lay far from it: the object itself did not fuse. Fill more "
            "of the frame with the object and keep it in view for the whole turn."
        )
    mesh = finish_fused_mesh(mesh, quality)
    up = choose_up(
        _fused_meta(fused).get("up"),
        None if isolation.support is None else isolation.support.normal,
        None if isolation.axis is None else isolation.axis.up,
        # A room (isolated) keeps its fused frame: see finishing/level.
        None if _fused_isolated(fused) else horizon_up(poses),
    )
    level_mesh(mesh, up)
    o3d.io.write_triangle_mesh(str(folder / FINISHED_MESH), mesh, write_vertex_colors=True)
    return {
        "quality": quality,
        "triangles": len(mesh.triangles),
        "isolation": isolation.summary(),
        "up": None if up is None else up.tolist(),
    }


def _after_levelling(export_from_finished: Any, up: Any) -> list[list[float]]:
    """``export_from_finished`` composed with the turn :func:`_finish` gave the
    mesh for ``up`` (none for no up), as a 4x4 nested list."""
    import numpy as np

    from ..finishing.level import level_rotation

    turn = np.eye(4)
    if up is not None:
        turn[:3, :3] = level_rotation(np.asarray(up, dtype=np.float64))
    return (np.asarray(export_from_finished, dtype=np.float64) @ turn).tolist()


def _fused_isolated(fused: Path) -> bool:
    return bool(_fused_meta(fused).get("isolated", False))


def _fused_meta(fused: Path) -> dict[str, Any]:
    """What the fuse stage recorded about itself (see :func:`_fuse`)."""
    from .cache import STATUS_FILE

    return StageCache.meta(fused) if (fused / STATUS_FILE).exists() else {}


def _read_mesh(path: Path) -> Any:
    from ..fusion.tsdf_volume import require_open3d

    mesh = require_open3d().io.read_triangle_mesh(str(path))
    mesh.compute_vertex_normals()
    return mesh


def _check(should_cancel: ShouldCancel) -> None:
    if should_cancel():
        raise Cancelled()
