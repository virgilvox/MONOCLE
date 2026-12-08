"""Run a shipped recipe on a fixture and score it.

The default Object scan is run end to end through ``WalkaroundBackend``, the
same entry point the app's ``reconstruct`` RPC uses, including mesh cleanup and
export. Only the depth source is swapped (ground truth or recorded Depth
Anything V2) through the backend's ``fusion_factory`` seam, which also exposes
the per-frame poses for scoring.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import numpy as np

from .align import Alignment, transform_points
from .depth_sources import GroundTruthDepth, RecordingDepth, stride_for
from .fixtures import Fixture
from .metrics import (
    depth_drift,
    longest_run,
    mesh_health,
    object_region,
    pose_metrics,
    surface_metrics,
)

WALK_BACKEND = "depth-anything-v2-walk"
DEPTH_SOURCES = ("gt", "da2")
# Surface scoring: F-score threshold, sample counts, and the object crop.
TAU_M = 0.005
_SAMPLES = 30_000
_CROP_MARGIN_M = 0.02
# Points at or below this height belong to the plate or table, not the object.
_FLOOR_Z_M = 0.003
_ICP_MAX_DIST_M = 0.01


def run_walk(fixture: Fixture, depth: str, work_dir: Path) -> dict[str, Any]:
    """Reconstruct ``fixture`` with the walk-around recipe and score it.

    Args:
        fixture: a loaded fixture.
        depth: ``gt`` for exact depth, ``da2`` for the shipped Depth Anything V2.
        work_dir: parent folder for this run's outputs.
    """
    from monocle_sidecar.backends.walkaround import WalkaroundBackend
    from monocle_sidecar.live import DepthRunner, LiveWalkFusion
    from monocle_sidecar.registry import Registry

    if depth not in DEPTH_SOURCES:
        raise ValueError(f"depth must be one of {DEPTH_SOURCES}, got {depth!r}")
    runner: Any
    if depth == "gt":
        runner = GroundTruthDepth(fixture)
    else:
        runner = RecordingDepth(DepthRunner(frames_dir=fixture.root), fixture)

    engines: list[Any] = []

    def factory(frames_dir: Path) -> Any:
        engine = LiveWalkFusion(depth_runner=runner, frames_dir=frames_dir)
        engines.append(engine)
        return engine

    backend = WalkaroundBackend(Registry.load().config(WALK_BACKEND), fusion_factory=factory)
    out_dir = Path(work_dir) / f"{fixture.name}--{depth}"
    params = {
        "framesDir": str(fixture.root),
        "outputDir": str(out_dir),
        "quality": "balanced",
        "color": True,
    }
    started = time.perf_counter()
    error = None
    result = None
    try:
        result = backend.reconstruct(params, lambda *_: None, lambda: False)
    except Exception as failure:  # noqa: BLE001 - a failed run is a result to record
        error = str(failure)
    seconds = time.perf_counter() - started

    estimated = engines[0].placed_poses if engines else {}
    truth = dict(enumerate(fixture.camera_from_object))
    pose, alignment = pose_metrics(estimated, truth, len(fixture.frames))
    record: dict[str, Any] = {
        "fixture": fixture.name,
        "object": fixture.object_name,
        "mode": _mode_label(fixture),
        "depth": depth,
        "seconds": seconds,
        "error": error,
        "output_dir": str(out_dir),
        "pose": pose,
        "health": None,
        "surface": None,
    }
    if result is not None:
        record["health"], record["surface"] = _score_mesh(fixture, Path(result["pointCloudPath"]), alignment)
    if isinstance(runner, RecordingDepth):
        record["depth_drift"] = _drift(fixture, runner)
    return record


def _mode_label(fixture: Fixture) -> str:
    capture = fixture.capture
    label = capture["mode"]
    if capture.get("masked"):
        label += "+mask"
    if capture.get("plate") == "charuco":
        label += "+board"
    return label


def _sample(mesh: Any, count: int) -> np.ndarray:
    import trimesh

    points, _ = trimesh.sample.sample_surface(mesh, count, seed=0)
    return np.asarray(points, dtype=np.float64)


def _score_mesh(fixture: Fixture, mesh_path: Path, alignment: Alignment | None):
    import trimesh

    recon = trimesh.load(mesh_path, force="mesh", process=False)
    # Exports are in the y-up viewer frame; the track lives in the fusion
    # (OpenCV) frame. The conversion is its own inverse.
    from monocle_sidecar.outputs.mesh_export import to_viewer_frame

    recon.vertices = to_viewer_frame(np.asarray(recon.vertices))
    health = mesh_health(np.asarray(recon.vertices), np.asarray(recon.faces))
    if alignment is None or len(recon.faces) == 0:
        return health, None

    truth_mesh = trimesh.load(fixture.object_mesh_path, force="mesh")
    truth = _sample(truth_mesh, _SAMPLES)
    # The base rests on the plate and is never seen; do not count it as missed.
    truth = truth[truth[:, 2] > _FLOOR_Z_M]
    points = transform_points(alignment.matrix, _sample(recon, _SAMPLES))
    lo, hi = truth_mesh.bounds
    region = object_region(points, lo, hi, _CROP_MARGIN_M, _FLOOR_Z_M)
    on_object = points[region]
    surface: dict[str, Any] = {
        "outside_fraction": float(1.0 - region.mean()),
        "scale": alignment.scale,
        "tracked": surface_metrics(on_object, truth, TAU_M),
        "refined": None,
    }
    if len(on_object) >= 100:
        surface["refined"] = surface_metrics(_icp(on_object, truth), truth, TAU_M)
    return health, surface


def _icp(source: np.ndarray, target: np.ndarray) -> np.ndarray:
    """Rigidly refine ``source`` onto ``target``. Scores after this measure shape
    alone; the tracked scores also include pose and scale error."""
    import open3d as o3d

    src = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(source))
    tgt = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(target))
    reg = o3d.pipelines.registration.registration_icp(
        src,
        tgt,
        _ICP_MAX_DIST_M,
        np.eye(4),
        o3d.pipelines.registration.TransformationEstimationPointToPoint(),
    )
    return transform_points(np.asarray(reg.transformation), source)


def _drift(fixture: Fixture, runner: RecordingDepth) -> dict[str, Any]:
    depths, masks = {}, {}
    for index in runner.outputs:
        depth = fixture.depth(index)
        step = stride_for(*depth.shape)
        depths[index] = depth[::step, ::step]
        masks[index] = fixture.mask(index)[::step, ::step]
    return depth_drift(runner.outputs, depths, masks)


def score_capture(frames_dir: Path, work_dir: Path) -> dict[str, Any]:
    """Run the walk recipe on a real capture, where no ground truth exists.

    Reports what can be judged without truth: how many frames placed, the longest
    unbroken tracked run, and whether the mesh came out as one body. Record a
    capture by starting the app with MONOCLE_KEEP_SESSIONS=1; the session's
    ``frames`` folder is kept on quit and printed to the terminal.
    """
    from monocle_sidecar.backends.walkaround import WalkaroundBackend
    from monocle_sidecar.live import LiveWalkFusion
    from monocle_sidecar.core.project import list_frames
    from monocle_sidecar.registry import Registry

    import trimesh

    frames_dir = Path(frames_dir)
    total = len(list_frames(frames_dir))
    engines: list[Any] = []

    def factory(directory: Path) -> Any:
        engine = LiveWalkFusion(frames_dir=directory)
        engines.append(engine)
        return engine

    backend = WalkaroundBackend(Registry.load().config(WALK_BACKEND), fusion_factory=factory)
    out_dir = Path(work_dir) / f"capture-{frames_dir.parent.name or frames_dir.name}"
    params = {"framesDir": str(frames_dir), "outputDir": str(out_dir), "quality": "balanced", "color": True}
    started = time.perf_counter()
    error = None
    result = None
    try:
        result = backend.reconstruct(params, lambda *_: None, lambda: False)
    except Exception as failure:  # noqa: BLE001 - a failed run is a result to record
        error = str(failure)
    placed = sorted(engines[0].placed_poses) if engines else []
    record: dict[str, Any] = {
        "frames_dir": str(frames_dir),
        "total": total,
        "placed": len(placed),
        "longest_run": longest_run(placed),
        "unplaced": [i for i in range(total) if i not in set(placed)],
        "seconds": time.perf_counter() - started,
        "error": error,
        "health": None,
        "mesh": None,
    }
    if result is not None:
        mesh = trimesh.load(result["pointCloudPath"], force="mesh", process=False)
        record["health"] = mesh_health(np.asarray(mesh.vertices), np.asarray(mesh.faces))
        record["mesh"] = result["pointCloudPath"]
    return record
