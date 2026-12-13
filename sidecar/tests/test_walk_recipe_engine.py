"""The walk recipe's engine seam: deferred fusion finishes before export."""

from __future__ import annotations

from pathlib import Path

import pytest


class _DeferringEngine:
    """Returns nothing per frame and the whole mesh only from finish(), like
    ObjectScanFusion with every frame still in its adjustment window."""

    def __init__(self, o3d) -> None:
        self._o3d = o3d
        self.added: list[str] = []
        self.finished = False
        self.placed_poses: dict = {}

    def add_frame(self, path: Path):
        self.added.append(Path(path).name)
        return None

    def finish(self):
        self.finished = True
        mesh = self._o3d.geometry.TriangleMesh.create_sphere(radius=0.05, resolution=20)
        mesh.compute_vertex_normals()
        return mesh


def test_an_engine_that_defers_fusion_is_finished(tmp_path):
    o3d = pytest.importorskip("open3d")
    pytest.importorskip("trimesh")
    from monocle_sidecar.pipelines.walk import run_walk_recipe

    frames = tmp_path / "frames"
    frames.mkdir()
    paths = []
    for i in range(3):
        path = frames / f"frame_{i:05d}.png"
        path.write_bytes(bytes([i]))
        paths.append(path)
    engines: list[_DeferringEngine] = []

    def factory(_frames_dir: Path) -> _DeferringEngine:
        engines.append(_DeferringEngine(o3d))
        return engines[-1]

    result = run_walk_recipe(
        paths, frames, tmp_path / "out", "fast", False, lambda *_: None, lambda: False, engine_factory=factory
    )
    assert engines[0].added == [p.name for p in paths]
    assert engines[0].finished
    assert result["triangleCount"] > 0


class _ReportingEngine(_DeferringEngine):
    """Does all its work in finish, like Depth Anything 3, and says how far it is."""

    finish_share = 0.9

    def finish(self, progress=None):
        for step in (0.25, 0.5, 1.0):
            progress(step, f"step {step}")
        return super().finish()


def test_progress_rises_through_finish_and_ends_once(tmp_path):
    o3d = pytest.importorskip("open3d")
    pytest.importorskip("trimesh")
    from monocle_sidecar.pipelines.walk import FUSE_END, run_walk_recipe

    frames = tmp_path / "frames"
    frames.mkdir()
    paths = []
    for i in range(4):
        path = frames / f"frame_{i:05d}.png"
        path.write_bytes(bytes([i]))
        paths.append(path)
    ratios: list[float] = []

    def notify(kind, payload):
        if kind == "progress":
            ratios.append(payload["ratio"])

    run_walk_recipe(
        paths, frames, tmp_path / "out", "fast", False, notify, lambda: False,
        engine_factory=lambda _dir: _ReportingEngine(o3d),
    )
    assert ratios == sorted(ratios)
    # Adding frames is a tenth of fusing: the bar is low when finish starts.
    assert ratios[len(paths) - 1] <= 0.1 * FUSE_END + 1e-9
    assert ratios.count(1.0) == 1 and ratios[-1] == 1.0


class _CancellableEngine(_DeferringEngine):
    """Does all its work in finish and stops there when asked to."""

    def finish(self, progress=None, should_cancel=None):
        from monocle_sidecar.backends.base import Cancelled

        if should_cancel():
            raise Cancelled()
        return super().finish()


def test_cancel_reaches_an_engine_that_works_in_finish(tmp_path):
    o3d = pytest.importorskip("open3d")
    from monocle_sidecar.backends.base import Cancelled
    from monocle_sidecar.pipelines.walk import run_walk_recipe

    frames = tmp_path / "frames"
    frames.mkdir()
    paths = []
    for i in range(3):
        path = frames / f"frame_{i:05d}.png"
        path.write_bytes(bytes([i]))
        paths.append(path)
    engines: list[_CancellableEngine] = []

    def factory(_frames_dir: Path) -> _CancellableEngine:
        engines.append(_CancellableEngine(o3d))
        return engines[-1]

    # Cancel is pressed once every frame is in, while finish runs.
    with pytest.raises(Cancelled):
        run_walk_recipe(
            paths, frames, tmp_path / "out", "fast", False, lambda *_: None,
            lambda: len(engines) == 1 and len(engines[0].added) == len(paths),
            engine_factory=factory,
        )
    assert not engines[0].finished


class _DoubtfulEngine(_DeferringEngine):
    """An engine that knows its camera path is suspect, as markerless
    tracking does after losing the camera."""

    warnings = ["tracking-gaps"]


def test_an_engines_doubts_about_its_poses_reach_the_result(tmp_path):
    o3d = pytest.importorskip("open3d")
    pytest.importorskip("trimesh")
    from monocle_sidecar.pipelines.walk import run_walk_recipe

    frames = tmp_path / "frames"
    frames.mkdir()
    paths = []
    for i in range(2):
        path = frames / f"frame_{i:05d}.png"
        path.write_bytes(bytes([i]))
        paths.append(path)
    result = run_walk_recipe(
        paths,
        frames,
        tmp_path / "out",
        "fast",
        False,
        lambda *_: None,
        lambda: False,
        engine_factory=lambda _dir: _DoubtfulEngine(o3d),
    )
    # The sphere is a good shape: only the engine knows the poses were not.
    assert result["warnings"] == ["tracking-gaps"]


class _StandInEngine(_DeferringEngine):
    """Built a result in place of the one asked for, like the object engine
    after Depth Anything 3 ran out of memory."""

    provisional = True
    warnings = ["da3-out-of-memory"]


def test_a_stand_in_result_is_reported_and_not_cached(tmp_path, monkeypatch):
    o3d = pytest.importorskip("open3d")
    pytest.importorskip("trimesh")
    from monocle_sidecar.pipelines import walk

    frames = tmp_path / "frames"
    frames.mkdir()
    paths = []
    for i in range(3):
        path = frames / f"frame_{i:05d}.png"
        path.write_bytes(bytes([i]))
        paths.append(path)
    built: list[_StandInEngine] = []

    def default_engine(*_args):
        def build(_frames_dir: Path) -> _StandInEngine:
            built.append(_StandInEngine(o3d))
            return built[-1]

        return build

    # The real engine, through a persistent cache, without loading a model.
    monkeypatch.setattr(walk, "_default_engine", default_engine)
    monkeypatch.setattr(walk, "_fuse_params", lambda *_args: {"engine": "stand-in"})
    cache = tmp_path / "cache"
    for run in range(2):
        result = walk.run_walk_recipe(
            paths, frames, tmp_path / f"out{run}", "fast", False, lambda *_: None, lambda: False, cache_dir=cache
        )
        assert result["warnings"] == ["da3-out-of-memory"]
    # Asked twice, built twice: the stand-in was never kept.
    assert len(built) == 2
    assert not any((cache / "fuse").iterdir())
    assert not any((cache / "finish").iterdir())
