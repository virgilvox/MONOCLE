"""Quick splats from depth, the 3DGS PLY writer and reader, and the preview."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.outputs import splat


def _wall(depth_m=2.0, h=8, w=10):
    k = np.array([[10.0, 0, 5.0], [0, 10.0, 4.0], [0, 0, 1]])
    return np.full((h, w), depth_m, np.float32), k


def test_quick_splat_places_each_pixel_at_its_depth():
    depth, k = _wall()
    depth[0, 0] = 0.0  # no depth: no Gaussian
    cfw = np.eye(4)
    cfw[:3, 3] = (0.0, 0.0, 1.0)  # camera-from-world: the camera sits at z = -1
    colour = np.zeros((8, 10, 3), np.uint8)
    colour[..., 0] = 255
    out = splat.quick_splat([(depth, k, cfw)], [colour])
    assert len(out["xyz"]) == 79
    assert np.allclose(out["xyz"][:, 2], 1.0)  # 2 m from a camera at z = -1
    # Pure red through the DC harmonic.
    rgb = 0.5 + splat.SH_C0 * out["f_dc"][0]
    assert np.allclose(rgb, (1.0, 0.0, 0.0), atol=1e-5)
    # Round, as wide as the pixel footprint at 2 m.
    assert np.allclose(np.exp(out["scale"][0]), splat.FOOTPRINT_RADIUS * 2.0 / 10.0)
    assert np.allclose(out["rotation"][0], (1, 0, 0, 0))


def test_quick_splat_thins_to_its_cap():
    depth, k = _wall(h=40, w=50)
    out = splat.quick_splat([(depth, k, np.eye(4))], [np.zeros((40, 50, 3), np.uint8)], max_splats=500)
    assert len(out["xyz"]) <= 500
    # Every other pixel: each Gaussian covers twice the footprint.
    assert np.allclose(np.exp(out["scale"][0, 0]), splat.FOOTPRINT_RADIUS * 2 * 2.0 / 10.0)


def test_quick_splat_needs_depth():
    depth, k = _wall(0.0)
    with pytest.raises(ValueError):
        splat.quick_splat([(depth, k, np.eye(4))], [np.zeros((8, 10, 3), np.uint8)])


def test_splat_ply_round_trips(tmp_path):
    depth, k = _wall()
    colour = np.full((8, 10, 3), (10, 128, 250), np.uint8)
    out = splat.quick_splat([(depth, k, np.eye(4))], [colour])
    path = tmp_path / "splat.ply"
    assert splat.write_splat(path, out) == 80
    header = path.read_bytes().split(b"end_header\n")[0].decode()
    assert "property float f_dc_0" in header and "property float rot_3" in header
    xyz, rgb = splat.read_splat_points(path)
    assert np.allclose(xyz, out["xyz"])
    assert np.abs(rgb[0].astype(int) - (10, 128, 250)).max() <= 1


def test_preview_is_a_coloured_point_glb(tmp_path):
    trimesh = pytest.importorskip("trimesh")
    depth, k = _wall()
    out = splat.quick_splat([(depth, k, np.eye(4))], [np.full((8, 10, 3), 90, np.uint8)])
    splat.write_splat(tmp_path / "s.ply", out)
    assert splat.write_preview(tmp_path / "s.ply", tmp_path / "p.glb", max_points=50) == 50
    scene = trimesh.load(tmp_path / "p.glb")
    cloud = next(iter(scene.geometry.values()))
    assert len(cloud.vertices) == 50
    # Turned y up and stood on the origin, like the other exports.
    assert cloud.vertices[:, 1].min() == pytest.approx(0.0, abs=1e-6)
