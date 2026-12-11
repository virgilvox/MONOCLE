"""Judging whether a scan came out usable."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.finishing import verdict


def test_a_scan_with_little_fused_surface_is_flagged():
    o3d = pytest.importorskip("open3d")
    sparse = o3d.geometry.TriangleMesh.create_sphere(radius=0.05, resolution=8)
    assert len(sparse.triangles) < verdict.MIN_ANY_TRIANGLES
    assert verdict.assess(sparse) == [verdict.SPARSE]


def test_a_full_scan_has_no_warnings():
    o3d = pytest.importorskip("open3d")
    full = o3d.geometry.TriangleMesh.create_sphere(radius=0.05, resolution=60)
    assert len(full.triangles) >= verdict.MIN_FUSED_TRIANGLES
    assert verdict.assess(full) == []


def _look_at(eye: np.ndarray) -> np.ndarray:
    """Camera-from-world for a camera at ``eye`` looking at the origin."""
    forward = -eye / np.linalg.norm(eye)
    right = np.cross(forward, [0.0, -1.0, 0.0])
    right /= np.linalg.norm(right)
    world_from_camera = np.eye(4)
    world_from_camera[:3, :3] = np.column_stack([right, np.cross(forward, right), forward])
    world_from_camera[:3, 3] = eye
    return np.linalg.inv(world_from_camera)


def _fused_sphere(px_across: float, views: int = 24):
    """An ideal sphere fused the way the Object scan fuses: 4 mm voxels, the
    object 0.4 m away, a 60 degree camera. ``px_across`` is its width in a
    1280 px frame (rendered at 320 px, which fuses the same)."""
    from monocle_sidecar.fusion.frames import PosedDepthFrame
    from monocle_sidecar.fusion.tsdf_volume import TsdfVolume

    width, height = 320, 240
    fx = 0.5 * width / np.tan(np.radians(30))
    radius = 0.5 * px_across * (width / 1280) / fx * 0.4
    intrinsics = {"fx": fx, "fy": fx, "cx": width / 2, "cy": height / 2, "width": width, "height": height}
    u, v = np.meshgrid(np.arange(width) + 0.5, np.arange(height) + 0.5)
    rays = np.stack([(u - width / 2) / fx, (v - height / 2) / fx, np.ones_like(u)], axis=-1)
    lengths = np.linalg.norm(rays, axis=-1)
    directions = rays / lengths[..., None]
    volume = TsdfVolume(0.004, 0.016, 3.0, color=False)
    for i in range(views):
        angle = 2 * np.pi * i / views
        cfw = _look_at(np.array([0.4 * np.sin(angle), -0.05, 0.4 * np.cos(angle)]))
        center = cfw[:3, 3]
        b = directions @ center
        disc = b * b - (center @ center - radius**2)
        hit = np.where(disc > 0, b - np.sqrt(np.maximum(disc, 0.0)), 0.0)
        volume.integrate(PosedDepthFrame(depth=(hit / lengths).astype(np.float32), intrinsics=intrinsics, pose=cfw))
    return volume.extract()


def test_a_small_object_scanned_well_is_not_called_empty():
    """An object a seventh of the frame across fuses about 2k triangles, under
    the old fixed 5k cut, and is still a clean scan."""
    pytest.importorskip("open3d")
    mesh = _fused_sphere(168)
    assert verdict.MIN_ANY_TRIANGLES < len(mesh.triangles) < verdict.MIN_FUSED_TRIANGLES
    assert verdict.assess(mesh) == []


def test_scattered_fragments_are_called_empty():
    """The same number of triangles in flecks through the scene, the shape a
    scan whose views disagreed leaves."""
    o3d = pytest.importorskip("open3d")
    rng = np.random.default_rng(0)
    scatter = o3d.geometry.TriangleMesh()
    for _ in range(40):
        fleck = o3d.geometry.TriangleMesh.create_sphere(radius=0.006, resolution=5)
        fleck.translate(rng.uniform(-0.15, 0.15, 3))
        scatter += fleck
    assert verdict.MIN_ANY_TRIANGLES < len(scatter.triangles) < verdict.MIN_FUSED_TRIANGLES
    assert verdict.assess(scatter) == [verdict.SPARSE]


def test_a_small_scan_with_a_stray_fleck_is_still_a_scan():
    o3d = pytest.importorskip("open3d")
    mesh = o3d.geometry.TriangleMesh.create_sphere(radius=0.03, resolution=30)
    fleck = o3d.geometry.TriangleMesh.create_sphere(radius=0.004, resolution=4)
    fleck.translate([0.5, 0.0, 0.0])
    mesh += fleck
    assert len(mesh.triangles) < verdict.MIN_FUSED_TRIANGLES
    assert verdict.assess(mesh) == []
