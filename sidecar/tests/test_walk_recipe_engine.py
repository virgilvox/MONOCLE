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
