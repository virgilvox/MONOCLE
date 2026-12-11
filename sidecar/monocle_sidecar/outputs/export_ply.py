"""The colored PLY: a mesh with per-vertex color through Open3D, or, without
Open3D, the vertices and their colors as a point cloud from the stdlib writer.
Either way the file carries the color data."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from ..geometry_io import Vec3, write_ascii_ply


def _try_open3d() -> Any | None:
    """Return the Open3D module, or None when it is not importable."""
    try:
        import open3d as o3d

        return o3d
    except ImportError:
        return None


def write_ply(
    path: Path,
    verts: list[Vec3],
    tris: list[tuple[int, int, int]],
    cols: list[tuple[int, int, int]] | None,
) -> None:
    """Write the colored PLY.

    With Open3D present, write a proper mesh PLY (faces plus per-vertex color).
    Without it, fall back to the stdlib ASCII writer, which emits the vertices and
    their colors as a point cloud. Either way the file carries the color data.
    """
    o3d = _try_open3d()
    if o3d is not None:
        import numpy as np

        mesh = o3d.geometry.TriangleMesh()
        mesh.vertices = o3d.utility.Vector3dVector(np.asarray(verts, dtype=np.float64))
        mesh.triangles = o3d.utility.Vector3iVector(np.asarray(tris, dtype=np.int32))
        if cols is not None:
            rgb = np.asarray(cols, dtype=np.float64) / 255.0
            mesh.vertex_colors = o3d.utility.Vector3dVector(rgb)
        mesh.compute_vertex_normals()
        o3d.io.write_triangle_mesh(str(path), mesh)
        return

    write_ascii_ply(path, verts, cols)
