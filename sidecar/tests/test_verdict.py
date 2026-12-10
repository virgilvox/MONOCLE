"""Judging whether a scan came out usable."""

from __future__ import annotations

import pytest

from monocle_sidecar.finishing import verdict


def test_a_scan_with_little_fused_surface_is_flagged():
    o3d = pytest.importorskip("open3d")
    sparse = o3d.geometry.TriangleMesh.create_sphere(radius=0.05, resolution=8)
    assert len(sparse.triangles) < verdict.MIN_FUSED_TRIANGLES
    assert verdict.assess(sparse) == [verdict.SPARSE]


def test_a_full_scan_has_no_warnings():
    o3d = pytest.importorskip("open3d")
    full = o3d.geometry.TriangleMesh.create_sphere(radius=0.05, resolution=60)
    assert len(full.triangles) >= verdict.MIN_FUSED_TRIANGLES
    assert verdict.assess(full) == []
