"""Isolating the object in a fused mesh: the axis crop, the support cut, and
the finish stage that runs both."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from monocle_sidecar.finishing.crop import outside_cylinder
from monocle_sidecar.finishing.isolate import isolate_object
from monocle_sidecar.finishing.plate_cut import CUT_MARGIN_M, cut_support, triangles_below
from monocle_sidecar.finishing.support_plane import Axis, Plane

UP = np.array([0.0, 0.0, 1.0])
AXIS = Axis(up=UP, point=np.zeros(3), radius=0.33)


def _look_at(eye: np.ndarray, target: np.ndarray) -> np.ndarray:
    forward = (target - eye) / np.linalg.norm(target - eye)
    right = np.cross(forward, UP)
    right /= np.linalg.norm(right)
    rot = np.stack([right, np.cross(forward, right), forward])
    cfw = np.eye(4)
    cfw[:3, :3] = rot
    cfw[:3, 3] = -rot @ eye
    return cfw


def _circling_cameras(degrees: float = 360.0, count: int = 36) -> list[np.ndarray]:
    target = np.array([0.0, 0.0, 0.04])
    return [
        _look_at(np.array([0.33 * np.cos(a), 0.33 * np.sin(a), 0.2]), target)
        for a in np.radians(np.linspace(0.0, degrees, count, endpoint=False))
    ]


def _disc(o3d, radius: float, height: float, spacing: float = 0.004):
    """An evenly meshed disc facing up, as fusion leaves a flat surface."""
    ticks = np.arange(-radius, radius + spacing, spacing)
    grid_x, grid_y = np.meshgrid(ticks, ticks)
    n = len(ticks)
    vertices = np.column_stack((grid_x.ravel(), grid_y.ravel(), np.full(n * n, height)))
    inside = np.hypot(vertices[:, 0], vertices[:, 1]) < radius
    faces = []
    for r in range(n - 1):
        for c in range(n - 1):
            a, b, d, e = r * n + c, r * n + c + 1, (r + 1) * n + c + 1, (r + 1) * n + c
            if inside[[a, b, d, e]].all():
                faces += [(a, b, d), (a, d, e)]
    disc = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(vertices), o3d.utility.Vector3iVector(np.array(faces)))
    disc.remove_unreferenced_vertices()
    return disc


def _scene(o3d, table: bool = False, wall: bool = False):
    """A box on a plate; optionally the table under it and a wall behind."""
    box = o3d.geometry.TriangleMesh.create_box(0.06, 0.06, 0.08).translate((-0.03, -0.03, 0.0))
    mesh = _disc(o3d, 0.16, 0.0) + box.subdivide_midpoint(number_of_iterations=4)
    if table:
        ring = _disc(o3d, 0.3, -0.01)
        keep = np.hypot(*np.asarray(ring.vertices)[:, :2].T) > 0.165
        ring.remove_vertices_by_mask(~keep)
        mesh += ring
    if wall:
        wall_mesh = o3d.geometry.TriangleMesh.create_box(0.8, 0.01, 0.4).translate((-0.4, 0.6, -0.01))
        mesh += wall_mesh.subdivide_midpoint(number_of_iterations=3)
    mesh.compute_vertex_normals()
    return mesh


def test_triangles_touching_the_margin_go():
    plane = Plane(normal=UP, offset=0.0, support_fraction=1.0)
    vertices = np.array([[0, 0, 0.0], [1, 0, 0.0], [0, 1, 0.01], [0, 0, 0.02], [1, 0, 0.02], [0, 1, 0.03]])
    triangles = np.array([[0, 1, 2], [3, 4, 5], [2, 3, 4]])
    assert triangles_below(vertices, triangles, plane, 0.006).tolist() == [True, False, False]


def test_triangles_far_from_the_axis_are_outside_the_cylinder():
    vertices = np.array([[0.0, 0, 0], [0.01, 0, 0], [0, 0.01, 0], [0.5, 0, 0], [0.51, 0, 0], [0.5, 0.01, 0.3]])
    triangles = np.array([[0, 1, 2], [3, 4, 5]])
    assert outside_cylinder(vertices, triangles, AXIS, 0.2).tolist() == [False, True]


def test_the_plate_goes_and_the_box_stays():
    o3d = pytest.importorskip("open3d")
    mesh = _scene(o3d)
    plane = cut_support(mesh, AXIS)
    assert plane is not None and abs(plane.offset) < 0.001 and plane.top < 0.001
    vertices = np.asarray(mesh.vertices)
    assert vertices[:, 2].min() >= plane.top + CUT_MARGIN_M - 1e-9
    assert vertices[:, 2].max() == pytest.approx(0.08)
    assert np.hypot(vertices[:, 0], vertices[:, 1]).max() < 0.05  # nothing of the plate's rim


def test_isolating_drops_the_wall_and_cuts_the_plate_and_table_under_it():
    # Cutting the table alone would leave the wall as the largest piece, and
    # the plate on the table is the support the box stands on.
    o3d = pytest.importorskip("open3d")
    mesh = _scene(o3d, table=True, wall=True)
    found = isolate_object(mesh, _circling_cameras())
    assert found.axis is not None and found.axis.up == pytest.approx(UP, abs=1e-6)
    assert found.crop_radius == pytest.approx(0.6 * 0.33, rel=0.01)
    assert found.support is not None and abs(found.support.offset) < 0.001
    vertices = np.asarray(mesh.vertices)
    assert np.hypot(vertices[:, 0], vertices[:, 1]).max() < 0.05
    assert vertices[:, 2].min() > 0.0


def test_a_path_that_does_not_circle_leaves_the_mesh_alone():
    o3d = pytest.importorskip("open3d")
    mesh = _scene(o3d, wall=True)
    before = len(mesh.triangles)
    found = isolate_object(mesh, _circling_cameras(degrees=40.0, count=10))
    assert found.axis is None and found.support is None
    assert len(mesh.triangles) == before


class _SceneEngine:
    """Hands the walk recipe a fused scene and a circle of camera poses."""

    def __init__(self, mesh) -> None:
        self._mesh = mesh
        self.placed_poses = dict(enumerate(_circling_cameras()))

    def add_frame(self, path: Path):
        return None

    def finish(self):
        return self._mesh


def _run_recipe(tmp_path: Path, mesh):
    from monocle_sidecar.pipelines.walk import run_walk_recipe

    frames = tmp_path / "frames"
    frames.mkdir()
    paths = [frames / f"frame_{i:05d}.png" for i in range(2)]
    for i, path in enumerate(paths):
        path.write_bytes(bytes([i]))
    return run_walk_recipe(
        paths,
        frames,
        tmp_path / "out",
        "fast",
        False,
        lambda *_: None,
        lambda: False,
        engine_factory=lambda _dir: _SceneEngine(mesh),
    )


def test_the_finish_stage_keeps_only_the_box(tmp_path):
    o3d = pytest.importorskip("open3d")
    trimesh = pytest.importorskip("trimesh")
    result = _run_recipe(tmp_path, _scene(o3d, table=True, wall=True))
    exported = trimesh.load(result["pointCloudPath"], force="mesh")
    # The export is y-up; the scene spanned 80 cm, the box 6 cm.
    extent = exported.bounds[1] - exported.bounds[0]
    assert extent[0] < 0.08 and extent[2] < 0.08


def test_a_scan_of_only_the_plate_is_an_empty_result(tmp_path):
    o3d = pytest.importorskip("open3d")
    pytest.importorskip("trimesh")
    from monocle_sidecar.errors import EmptyResult

    plate = _disc(o3d, 0.16, 0.0)
    plate.compute_vertex_normals()
    with pytest.raises(EmptyResult, match="surface the object stood on"):
        _run_recipe(tmp_path, plate)
