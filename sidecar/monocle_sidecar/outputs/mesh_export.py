"""The last two steps every fused recipe shares: finish the mesh, then write it
in the one export frame.

Quality tiers: the triangle budget after decimation. One table for every fused
recipe (walk-around, Depth Anything 3), so "high" means the same thing in each.

Export frame: fusion runs in OpenCV camera axes (x right, y down, z forward),
so a fused mesh has y pointing down. The viewer, glTF, and the single-view
snapshot are y up. Every fused mesh passes through :data:`VIEWER_FROM_OPENCV`, a
180 degree turn about x (a rotation, not a mirror, so winding and normals stay
outward), before it is written, the live preview included.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

QUALITY_TRIANGLES = {"fast": 40_000, "balanced": 150_000, "high": 400_000}
DEFAULT_QUALITY = "balanced"
# A light Taubin pass knocks off TSDF staircasing without shrinking the surface.
SMOOTH_ITERATIONS = 5

VIEWER_FROM_OPENCV = np.diag([1.0, -1.0, -1.0])


def triangle_budget(quality: str) -> int:
    """The decimation target for a quality tier; unknown tiers get the default."""
    return QUALITY_TRIANGLES.get(quality, QUALITY_TRIANGLES[DEFAULT_QUALITY])


def to_viewer_frame(vertices: np.ndarray) -> np.ndarray:
    """Vertices from the fusion (OpenCV) frame to the y-up export frame. Its own
    inverse."""
    return np.asarray(vertices, dtype=np.float64) @ VIEWER_FROM_OPENCV.T


def finish_fused_mesh(mesh: Any, quality: str) -> Any:
    """Repair, keep the main body, smooth lightly, and decimate to the tier."""
    from ..fusion.cleanup import clean_mesh

    return clean_mesh(
        mesh, keep_largest=True, smooth_iterations=SMOOTH_ITERATIONS, target_triangles=triangle_budget(quality)
    )


def export_fused_mesh(mesh: Any, out_dir: Path, want_color: bool) -> dict[str, Any]:
    """Write an Open3D mesh from the fusion frame as every export format, y up."""
    from .export import write_all

    vertices = to_viewer_frame(np.asarray(mesh.vertices, dtype=np.float64))
    triangles = np.asarray(mesh.triangles, dtype=np.int64)
    colors = None
    if want_color and mesh.has_vertex_colors():
        # Open3D stores vertex colors as float [0, 1]; write_all wants uint8 RGB.
        rgb = np.asarray(mesh.vertex_colors, dtype=np.float64)
        colors = np.clip(rgb * 255.0 + 0.5, 0.0, 255.0).astype(np.uint8)
    return write_all(out_dir, "scan", vertices, triangles, colors=colors)


def write_preview(mesh: Any, path: Path) -> None:
    """Write a live preview PLY in the export frame, so the preview does not
    flip when the finished mesh replaces it. Rotates ``mesh`` in place."""
    import open3d as o3d

    mesh.rotate(VIEWER_FROM_OPENCV, center=(0.0, 0.0, 0.0))
    o3d.io.write_triangle_mesh(str(path), mesh, write_vertex_colors=True)
