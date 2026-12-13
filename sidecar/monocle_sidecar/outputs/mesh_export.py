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


def ground_offset(vertices: np.ndarray) -> np.ndarray:
    """The translation :func:`place_on_ground` applies (zero for no vertices)."""
    points = np.asarray(vertices, dtype=np.float64)
    # A stray non-finite vertex must not move every other vertex to NaN.
    points = points[np.isfinite(points).all(axis=1)] if len(points) else points
    if len(points) == 0:
        return np.zeros(3)
    low, high = points.min(axis=0), points.max(axis=0)
    return np.array([-(low[0] + high[0]) / 2.0, -low[1], -(low[2] + high[2]) / 2.0])


def place_on_ground(vertices: np.ndarray) -> np.ndarray:
    """Vertices (y up) moved so the bounding box is centred on the origin
    across the ground and its lowest point sits at y = 0.

    The fused frame's origin is the first camera, so without this an exported
    scan sits half a metre in front of the origin and below it. AR Quick Look
    and glTF viewers stand a model's origin on the floor, so the scan floated
    out of view. Only a translation: the shape and its size do not change.
    """
    points = np.asarray(vertices, dtype=np.float64)
    return points + ground_offset(points)


def export_fused_mesh(mesh: Any, out_dir: Path, want_color: bool) -> dict[str, Any]:
    """Write an Open3D mesh from the fusion frame as every export format, y up,
    standing on the origin (see :func:`place_on_ground`).

    The result's ``exportFromFused`` is the 4x4 rigid transform taking a point
    of ``mesh`` to the written files, so anything that compares a scan with
    its recorded views (the evaluation, corrections) can undo it.
    """
    from .export import write_all

    turned = to_viewer_frame(np.asarray(mesh.vertices, dtype=np.float64))
    offset = ground_offset(turned)
    vertices = turned + offset
    export_from_mesh = np.eye(4)
    export_from_mesh[:3, :3] = VIEWER_FROM_OPENCV
    export_from_mesh[:3, 3] = offset
    triangles = np.asarray(mesh.triangles, dtype=np.int64)
    colors = None
    if want_color and mesh.has_vertex_colors():
        # Open3D stores vertex colors as float [0, 1]; write_all wants uint8 RGB.
        rgb = np.asarray(mesh.vertex_colors, dtype=np.float64)
        colors = np.clip(rgb * 255.0 + 0.5, 0.0, 255.0).astype(np.uint8)
    result = write_all(out_dir, "scan", vertices, triangles, colors=colors)
    result["exportFromFused"] = export_from_mesh.tolist()
    return result


def write_preview(mesh: Any, path: Path) -> None:
    """Write a live preview PLY in the export frame, so the preview does not
    flip when the finished mesh replaces it. Rotates ``mesh`` in place."""
    import open3d as o3d

    mesh.rotate(VIEWER_FROM_OPENCV, center=(0.0, 0.0, 0.0))
    o3d.io.write_triangle_mesh(str(path), mesh, write_vertex_colors=True)
