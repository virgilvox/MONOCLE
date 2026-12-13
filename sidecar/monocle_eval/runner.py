"""Run one engine on a fixture, or the shipped engine on a real capture.

Every run goes end to end through ``WalkaroundBackend``, the entry point the
app's ``reconstruct`` RPC uses, including mesh cleanup and export. The harness
swaps two things through the backend's ``fusion_factory`` seam: the engine
(:mod:`.engines`) and the depth source (ground truth or recorded Depth
Anything V2). The factory also hands back the engine, whose per-frame poses
are scored with the mesh (:mod:`.scoring`).
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import numpy as np

from .depth_sources import GroundTruthDepth, RecordingDepth
from .engines import engine_factory
from .fixtures import Fixture
from .metrics import longest_run, mesh_health, pose_metrics
from .scoring import recorded_depth_drift, score_mesh

WALK_BACKEND = "depth-anything-v2-walk"
DEPTH_SOURCES = ("gt", "da2")


def run_fixture(
    fixture: Fixture, depth: str, work_dir: Path, engine: str = "walk", depth_cache: Path | None = None
) -> dict[str, Any]:
    """Reconstruct ``fixture`` with one engine and score it.

    Args:
        fixture: a loaded fixture.
        depth: ``gt`` for exact depth, ``da2`` for the shipped Depth Anything V2.
        work_dir: parent folder for this run's outputs.
        engine: one of :data:`.engines.ENGINES`.
        depth_cache: keep Depth Anything V2 output here between runs (keyed by
            pixels), so several engines on one fixture infer once. The time
            recorded then excludes inference for every run after the first.
    """
    from monocle_sidecar.backends.walkaround import WalkaroundBackend
    from monocle_sidecar.depth_runner import DepthRunner
    from monocle_sidecar.registry import Registry

    if depth not in DEPTH_SOURCES:
        raise ValueError(f"depth must be one of {DEPTH_SOURCES}, got {depth!r}")
    runner: Any
    if depth == "gt":
        runner = GroundTruthDepth(fixture)
    else:
        runner = RecordingDepth(DepthRunner(frames_dir=fixture.root, cache_dir=depth_cache), fixture)
    factory, engines = engine_factory(fixture, engine, runner)

    backend = WalkaroundBackend(Registry.load().config(WALK_BACKEND), fusion_factory=factory)
    out_dir = Path(work_dir) / f"{fixture.name}--{engine}--{depth}"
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
        "engine": engine,
        "depth": depth,
        "seconds": seconds,
        "error": error,
        "output_dir": str(out_dir),
        "pose": pose,
        "health": None,
        "surface": None,
    }
    if result is not None:
        record["health"], record["surface"] = score_mesh(
            fixture, Path(result["pointCloudPath"]), alignment, result.get("exportFromFused")
        )
    if isinstance(runner, RecordingDepth):
        record["depth_drift"] = recorded_depth_drift(fixture, runner)
    return record


def _mode_label(fixture: Fixture) -> str:
    capture = fixture.capture
    label = capture["mode"]
    if capture.get("masked"):
        label += "+mask"
    if capture.get("plate") == "charuco":
        label += "+board"
    return label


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
