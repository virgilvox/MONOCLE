"""Keeping only the surface inside the object's silhouettes."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.tracking.silhouette import (
    SilhouetteView,
    grow,
    inside_share,
    keep_inside_silhouettes,
)

K = np.array([[100.0, 0.0, 50.0], [0.0, 100.0, 50.0], [0.0, 0.0, 1.0]])
OBJECT_RADIUS = 0.05


def _look_at(eye: np.ndarray) -> np.ndarray:
    """Camera-from-world for a camera at ``eye`` looking at the origin, y down."""
    forward = -eye / np.linalg.norm(eye)
    right = np.cross(forward, [0.0, 0.0, 1.0])
    right /= np.linalg.norm(right)
    down = np.cross(forward, right)
    rot = np.stack([right, down, forward])
    cfw = np.eye(4)
    cfw[:3, :3] = rot
    cfw[:3, 3] = -rot @ eye
    return cfw


def _views(count: int = 12) -> list[SilhouetteView]:
    """Cameras circling a sphere of OBJECT_RADIUS at the origin, each with
    the sphere's silhouette as its mask, grown as the engine grows it."""
    views = []
    rows, cols = np.mgrid[:100, :100]
    for angle in np.linspace(0, 2 * np.pi, count, endpoint=False):
        eye = np.array([0.4 * np.cos(angle), 0.4 * np.sin(angle), 0.2])
        distance = np.linalg.norm(eye)
        # A sphere's silhouette is a disc of radius f * r / sqrt(d^2 - r^2) around the center.
        radius_px = K[0, 0] * OBJECT_RADIUS / np.sqrt(distance**2 - OBJECT_RADIUS**2)
        mask = (cols - K[0, 2]) ** 2 + (rows - K[1, 2]) ** 2 <= radius_px**2
        views.append(SilhouetteView(_look_at(eye), K, grow(mask)))
    return views


def test_the_object_is_inside_every_silhouette_and_the_table_beside_it_is_not():
    rng = np.random.default_rng(0)
    on_object = rng.normal(size=(200, 3))
    on_object *= 0.98 * OBJECT_RADIUS / np.linalg.norm(on_object, axis=1, keepdims=True)
    angles = rng.uniform(0, 2 * np.pi, 200)
    radii = rng.uniform(0.08, 0.12, 200)
    table = np.column_stack((radii * np.cos(angles), radii * np.sin(angles), np.full(200, -OBJECT_RADIUS)))
    views = _views()
    assert (inside_share(on_object, views) == 1.0).all()
    # Behind the object from a few cameras, beside it from the rest.
    assert (inside_share(table, views) < 0.5).all()


def test_a_point_no_camera_sees_has_no_share():
    behind_every_camera = np.array([[0.0, 0.0, 5.0]])
    assert np.isnan(inside_share(behind_every_camera, _views())[0])


def test_growing_a_mask_adds_its_rim():
    mask = np.zeros((7, 7), dtype=bool)
    mask[3, 3] = True
    assert grow(mask, 1).sum() == 9
    assert grow(mask, 0).sum() == 1
    assert grow(mask, 2)[1, 1] and not grow(mask, 2)[0, 0]


def test_the_mesh_loses_the_table_ring_and_keeps_the_object():
    o3d = pytest.importorskip("open3d")
    sphere = o3d.geometry.TriangleMesh.create_sphere(radius=OBJECT_RADIUS * 0.98, resolution=20)
    ring = o3d.geometry.TriangleMesh.create_cylinder(radius=0.12, height=0.002, resolution=48)
    ring.translate((0.0, 0.0, -OBJECT_RADIUS - 0.001))
    mesh = sphere + ring
    keep_inside_silhouettes(mesh, _views())
    z = np.asarray(mesh.vertices)[:, 2]
    assert len(z) >= len(sphere.vertices) - 2
    assert np.hypot(*np.asarray(mesh.vertices)[:, :2].T).max() <= OBJECT_RADIUS


def test_without_views_the_mesh_is_untouched():
    o3d = pytest.importorskip("open3d")
    mesh = o3d.geometry.TriangleMesh.create_sphere(radius=0.05)
    count = len(mesh.vertices)
    assert keep_inside_silhouettes(mesh, []) is mesh
    assert len(mesh.vertices) == count
    assert keep_inside_silhouettes(None, _views()) is None
