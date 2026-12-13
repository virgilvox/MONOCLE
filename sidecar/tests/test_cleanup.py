"""Mesh cleanup keeps a scan free of non-finite vertices (fusion/cleanup.py)."""

from __future__ import annotations

import numpy as np
import pytest


def test_a_nan_vertex_is_dropped_with_its_faces():
    o3d = pytest.importorskip("open3d")
    from monocle_sidecar.fusion.cleanup import drop_nonfinite
    from monocle_sidecar.outputs.mesh_export import ground_offset

    mesh = o3d.geometry.TriangleMesh(
        o3d.utility.Vector3dVector(np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [np.nan, 0, 0]], float)),
        o3d.utility.Vector3iVector(np.array([[0, 1, 2], [1, 2, 3]])),
    )
    assert drop_nonfinite(mesh) == 1
    assert len(mesh.vertices) == 3 and len(mesh.triangles) == 1
    # And the ground placement ignores a non-finite point it is handed.
    assert np.isfinite(ground_offset(np.array([[0, 0, 0], [1, 1, 1], [np.nan, 0, 0]]))).all()
