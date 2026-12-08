"""Cropping a fused mesh to a cylinder around the turntable axis.

The shipped engine fuses the whole view: on the orbit fixtures 98 to 99% of
its mesh was table and wall. Once the table is cut away the wall comes loose
as its own piece, and keeping the largest piece kept the wall (F tracked fell
from 0.15 to 0). The object stands on the axis the cameras circled, well
inside their circle, so geometry far from the axis goes first.

This is the default of the plan's crop step; a user-drawn box replaces it
later.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from .support_plane import Axis

# Keep geometry within this fraction of the camera circle's radius of the
# axis. An object that fits a webcam's view at distance d is under about
# half of d across; 0.6 leaves room.
CROP_RADIUS_FRACTION = 0.6


def outside_cylinder(vertices: np.ndarray, triangles: np.ndarray, axis: Axis, radius: float) -> np.ndarray:
    """Which triangles have their centroid farther than ``radius`` from the axis."""
    centroids = np.asarray(vertices, dtype=np.float64)[np.asarray(triangles, dtype=np.int64)].mean(axis=1)
    return axis.distance(centroids) > radius


def crop_to_axis(mesh: Any, axis: Axis, fraction: float = CROP_RADIUS_FRACTION) -> float:
    """Remove the parts of an Open3D mesh far from the axis, in place; returns
    the crop radius used."""
    radius = fraction * axis.radius
    drop = outside_cylinder(np.asarray(mesh.vertices), np.asarray(mesh.triangles), axis, radius)
    if drop.any():
        mesh.remove_triangles_by_mask(drop)
        mesh.remove_unreferenced_vertices()
    return radius
