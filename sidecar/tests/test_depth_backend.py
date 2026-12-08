"""Tests for the Depth Anything V2 backend.

These never download a model. They cover the guard path (extras absent) and the
pure-numpy geometry helpers; the onnxruntime inference path is not exercised.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from monocle_sidecar.backends.depth_anything_v2 import (
    DepthAnythingV2Backend,
    _to_metric_depth,
)
from monocle_sidecar.models.depth.da2_onnx import resolve_model_path
from monocle_sidecar.registry import Registry


def _noop_notify(method: str, params: dict) -> None:
    pass


def test_reconstruct_without_extras_raises(monkeypatch, tmp_path: Path) -> None:
    # Force the onnxruntime import to fail regardless of what is installed.
    monkeypatch.setitem(sys.modules, "onnxruntime", None)
    backend = Registry.load().instantiate("depth-anything-v2-small")
    with pytest.raises(RuntimeError, match="depth"):
        backend.reconstruct(
            {"framesDir": str(tmp_path), "outputDir": str(tmp_path)},
            _noop_notify,
            lambda: False,
        )


def test_reconstruct_missing_frames_dir_is_a_clear_error(tmp_path: Path) -> None:
    backend = Registry.load().instantiate("depth-anything-v2-small")
    with pytest.raises(RuntimeError, match="reconstruct requires 'framesDir'"):
        backend.reconstruct({"outputDir": str(tmp_path)}, _noop_notify, lambda: False)


def test_reconstruct_rejects_non_positive_near(tmp_path: Path) -> None:
    backend = Registry.load().instantiate("depth-anything-v2-small")
    with pytest.raises(RuntimeError, match="nearMeters must be greater than 0"):
        backend.reconstruct(
            {
                "framesDir": str(tmp_path),
                "outputDir": str(tmp_path),
                "nearMeters": 0.0,
            },
            _noop_notify,
            lambda: False,
        )


def test_reconstruct_rejects_inverted_metric_window(tmp_path: Path) -> None:
    # near > far would silently invert the depth in _to_metric_depth, so the
    # backend must reject it before any inference runs (and before the extras
    # are even required, so the message is the same on a bare install).
    backend = Registry.load().instantiate("depth-anything-v2-small")
    with pytest.raises(RuntimeError, match="nearMeters must be less than farMeters"):
        backend.reconstruct(
            {
                "framesDir": str(tmp_path),
                "outputDir": str(tmp_path),
                "nearMeters": 0.7,
                "farMeters": 0.6,
            },
            _noop_notify,
            lambda: False,
        )


def test_registry_lists_depth_backend() -> None:
    backend = Registry.load().instantiate("depth-anything-v2-small")
    assert isinstance(backend, DepthAnythingV2Backend)


def test_resolve_model_path_missing_env(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("MONOCLE_DA2_ONNX", str(tmp_path / "nope.onnx"))
    with pytest.raises(RuntimeError, match="MONOCLE_DA2_ONNX"):
        resolve_model_path()


def test_metric_normalization_maps_disparity_to_window() -> None:
    np = pytest.importorskip("numpy")
    # Higher disparity means nearer, so the peak maps to near, the floor to far.
    disparity = np.array([[0.0, 1.0], [2.0, 4.0]], dtype=np.float32)
    depth = _to_metric_depth(np, disparity, near=0.2, far=0.6)
    assert depth.max() == pytest.approx(0.6)  # farthest pixel (min disparity)
    assert depth.min() == pytest.approx(0.2)  # nearest pixel (max disparity)


def test_metric_normalization_flat_input_uses_harmonic_midpoint() -> None:
    np = pytest.importorskip("numpy")
    disparity = np.full((3, 3), 5.0, dtype=np.float32)
    depth = _to_metric_depth(np, disparity, near=0.2, far=0.6)
    assert np.allclose(depth, 0.3)  # 2 / (1/0.2 + 1/0.6)


def test_metric_normalization_is_linear_in_inverse_depth() -> None:
    # DA2 output is affine in inverse depth, so equal disparity steps must be
    # equal steps in 1/depth, not in depth. A linear depth map would put the
    # midpoint at 0.4 m instead of 0.3 m.
    np = pytest.importorskip("numpy")
    disparity = np.array([[0.0, 0.25, 0.5, 0.75, 1.0]], dtype=np.float32)
    depth = _to_metric_depth(np, disparity, near=0.2, far=0.6)
    inverse = 1.0 / depth[0].astype(np.float64)
    steps = np.diff(inverse)
    assert np.allclose(steps, steps[0])
    assert depth[0, 2] == pytest.approx(0.3, rel=1e-5)


def test_grid_mesh_flat_depth_is_fully_connected() -> None:
    np = pytest.importorskip("numpy")
    from monocle_sidecar.backends import _depth_grid

    depth = np.full((4, 5), 0.4, dtype=np.float32)
    points = _depth_grid.backproject(depth, fx=100.0, fy=100.0, cx=2.0, cy=1.5)
    triangles = _depth_grid.build_grid_mesh(points, depth, edge_threshold=0.02)
    # (H-1) * (W-1) quads, two triangles each.
    assert len(triangles) == (4 - 1) * (5 - 1) * 2


def test_backproject_is_a_proper_rotation_not_a_mirror() -> None:
    # Right of the image must land at +x, top of the image at +y, and depth in
    # front of the camera at -z (OpenGL frame). Those three together form a
    # right-handed frame; flipping only y would mirror the exported object.
    np = pytest.importorskip("numpy")
    from monocle_sidecar.backends import _depth_grid

    depth = np.full((3, 3), 0.5, dtype=np.float32)
    points = _depth_grid.backproject(depth, fx=100.0, fy=100.0, cx=1.0, cy=1.0)
    center = points[1, 1]
    right = points[1, 2] - center
    up = points[0, 1] - center
    assert right[0] > 0 and abs(right[1]) < 1e-12
    assert up[1] > 0 and abs(up[0]) < 1e-12
    assert center[2] == pytest.approx(-0.5)
    # right x up must point back toward the camera (+z) in a right-handed frame.
    assert np.cross(right, up)[2] > 0


def test_grid_mesh_normals_face_the_camera() -> None:
    np = pytest.importorskip("numpy")
    from monocle_sidecar.backends import _depth_grid

    depth = np.full((3, 4), 0.5, dtype=np.float32)
    points = _depth_grid.backproject(depth, fx=100.0, fy=100.0, cx=1.5, cy=1.0)
    vertices, faces, _ = _depth_grid.build_indexed_grid_mesh(points, depth, edge_threshold=0.02)
    verts = np.asarray(vertices)
    for a, b, c in faces:
        normal = np.cross(verts[b] - verts[a], verts[c] - verts[a])
        to_camera = -(verts[a] + verts[b] + verts[c]) / 3.0  # camera sits at the origin
        assert float(np.dot(normal, to_camera)) > 0


def test_grid_mesh_drops_discontinuous_and_invalid_quads() -> None:
    np = pytest.importorskip("numpy")
    from monocle_sidecar.backends import _depth_grid

    depth = np.full((3, 3), 0.4, dtype=np.float32)
    depth[0, 0] = 0.0  # invalid: drops the single quad touching it
    depth[2, 2] = 5.0  # large jump: drops the quad touching it
    points = _depth_grid.backproject(depth, fx=100.0, fy=100.0, cx=1.0, cy=1.0)
    triangles = _depth_grid.build_grid_mesh(points, depth, edge_threshold=0.02)
    # 4 quads total, both corner quads dropped, 2 remain -> 4 triangles.
    assert len(triangles) == 2 * 2


def test_indexed_grid_mesh_shares_vertices_and_samples_color() -> None:
    np = pytest.importorskip("numpy")
    from monocle_sidecar.backends import _depth_grid

    depth = np.full((3, 3), 0.4, dtype=np.float32)
    colors = np.zeros((3, 3, 3), dtype=np.uint8)
    colors[..., 0] = 128  # constant red so every emitted vertex color is known
    points = _depth_grid.backproject(depth, fx=100.0, fy=100.0, cx=1.0, cy=1.0)

    vertices, faces, vertex_colors = _depth_grid.build_indexed_grid_mesh(
        points, depth, edge_threshold=0.02, colors=colors
    )

    # A fully connected 3x3 grid shares all 9 pixels as vertices, 4 quads -> 8 tris.
    assert len(vertices) == 9
    assert len(faces) == 8
    assert vertex_colors is not None and len(vertex_colors) == 9
    assert all(c == (128, 0, 0) for c in vertex_colors)
    # Face indices stay within the vertex list.
    assert max(idx for face in faces for idx in face) == 8


def test_indexed_grid_mesh_without_color_returns_none() -> None:
    np = pytest.importorskip("numpy")
    from monocle_sidecar.backends import _depth_grid

    depth = np.full((2, 2), 0.4, dtype=np.float32)
    points = _depth_grid.backproject(depth, fx=100.0, fy=100.0, cx=1.0, cy=1.0)
    vertices, faces, vertex_colors = _depth_grid.build_indexed_grid_mesh(
        points, depth, edge_threshold=0.02
    )
    assert len(vertices) == 4
    assert len(faces) == 2
    assert vertex_colors is None
