"""Cutting away what the object stands on.

A still-camera capture masked against an empty-scene frame keeps everything
that moved, and a printed board or a lazy Susan top turns with the object: on
the board fixtures 56 to 79% of the mesh was board. Tracking benefits from
that texture, so the mask keeps it, and this stage removes it from the mesh
afterwards. A capture that fused the table loses it the same way.

The object's base is cut a little above the support, so the mesh ends in an
open rim there; closing it with a flat base is a later stage.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from .support_plane import Axis, Plane, find_support_plane

# How far above the top of the support layer the cut goes: a voxel, past the
# rounded seam fusion leaves where the object meets the support.
CUT_MARGIN_M = 0.004


def triangles_below(vertices: np.ndarray, triangles: np.ndarray, plane: Plane, margin: float) -> np.ndarray:
    """Which triangles have a vertex less than ``margin`` above the plane."""
    heights = plane.height(vertices)
    return heights[np.asarray(triangles, dtype=np.int64)].min(axis=1) < margin


def cut_support(mesh: Any, axis: Axis, margin: float = CUT_MARGIN_M) -> Plane | None:
    """Remove the support under an Open3D mesh in place, up to ``margin``
    above the top of its layer; returns the support plane, or None (and
    leaves the mesh alone) if the mesh has no support layer."""
    vertices = np.asarray(mesh.vertices, dtype=np.float64)
    if len(vertices) == 0:
        return None
    if not mesh.has_vertex_normals():
        mesh.compute_vertex_normals()
    plane = find_support_plane(vertices, np.asarray(mesh.vertex_normals), axis)
    if plane is None:
        return None
    mesh.remove_triangles_by_mask(triangles_below(vertices, np.asarray(mesh.triangles), plane, plane.top + margin))
    mesh.remove_unreferenced_vertices()
    return plane
