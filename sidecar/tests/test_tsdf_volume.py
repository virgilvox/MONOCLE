"""The incremental TSDF volume the live engine and batch recipes share."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.fusion.frames import PosedDepthFrame

INTR = {"fx": 60.0, "fy": 60.0, "cx": 32.0, "cy": 24.0, "width": 64.0, "height": 48.0}


def _wall(depth_m=0.5, color=None):
    return PosedDepthFrame(depth=np.full((48, 64), depth_m, np.float32), intrinsics=INTR, pose=np.eye(4), color=color)


def test_nothing_to_extract_before_the_first_frame():
    pytest.importorskip("open3d")
    from monocle_sidecar.fusion.tsdf_volume import TsdfVolume

    assert TsdfVolume(0.01, 0.04, 3.0).extract() is None


def test_a_flat_wall_fuses_at_its_depth_and_carries_color():
    pytest.importorskip("open3d")
    from monocle_sidecar.fusion.tsdf_volume import TsdfVolume

    volume = TsdfVolume(0.01, 0.04, 3.0, color=True)
    red = np.zeros((48, 64, 3), np.uint8)
    red[..., 0] = 255
    volume.integrate(_wall(color=red))
    volume.integrate(_wall(color=red))
    mesh = volume.extract()
    assert volume.frames == 2
    z = np.asarray(mesh.vertices)[:, 2]
    assert len(mesh.triangles) > 0
    assert np.median(z) == pytest.approx(0.5, abs=0.01)
    assert np.asarray(mesh.vertex_colors)[:, 0].mean() > 0.9


def test_depth_past_the_cutoff_is_ignored():
    pytest.importorskip("open3d")
    from monocle_sidecar.fusion.tsdf_volume import TsdfVolume

    volume = TsdfVolume(0.01, 0.04, depth_trunc=0.4)
    volume.integrate(_wall(0.5))
    assert len(volume.extract().triangles) == 0


def test_batch_fusion_matches_the_incremental_volume():
    pytest.importorskip("open3d")
    from monocle_sidecar.fusion.tsdf import integrate_depth_frames
    from monocle_sidecar.fusion.tsdf_volume import TsdfVolume

    batch = integrate_depth_frames([_wall()], voxel_size=0.01, sdf_trunc=0.04)
    volume = TsdfVolume(0.01, 0.04, 3.0, color=False)
    volume.integrate(_wall())
    assert len(batch.triangles) == len(volume.extract().triangles)
