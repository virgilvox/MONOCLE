"""Keeping only the surface that lies inside the object's silhouettes.

A moving camera fuses the object plus a margin of its surroundings, because
the background pixels carve the depth model's errors out of the volume
(finding 5 in docs/baseline/object-engine.md). The margin also fuses a ring
of table or plate around the object, which the support cut cannot always
find: on the orbit book it was 41 to 79% of the mesh.

The masks already say what the object is. A point of the object projects
inside the mask in every keyframe that sees it; a point of the table beside
it projects outside the mask in most of them (inside only where the object
stands in front of it). So after fusion each vertex is projected into the
fused keyframes and kept when it falls inside the mask in enough of them.

Pure functions of arrays, plus one helper that edits an Open3D mesh.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

# A vertex stays when it is inside the mask in at least this share of the
# keyframes it projects into, and the mask is grown by this many grid pixels
# for the test so the object's own rim survives rounding. On the orbits, 0.5
# and 2 px left 3 to 9% of the mesh off the object (a ring of plate inside
# the tolerance); 0.7 and 1 px leave 0 to 2% (8 to 11% on the flat book,
# whose base seam is a large share of it) at the same F.
MIN_INSIDE_SHARE = 0.7
RIM_TOLERANCE_PX = 1


@dataclass(frozen=True)
class SilhouetteView:
    """One fused keyframe: camera-from-world pose, grid camera matrix, and
    the object mask on the depth grid."""

    cfw: np.ndarray
    k: np.ndarray
    mask: np.ndarray


def inside_share(vertices: np.ndarray, views: list[SilhouetteView]) -> np.ndarray:
    """Per vertex, the share of views it projects into (in front of the
    camera, inside the image) where it lands inside the mask; NaN for a vertex
    no view sees."""
    vertices = np.asarray(vertices, dtype=np.float64).reshape(-1, 3)
    seen = np.zeros(len(vertices), dtype=np.int64)
    inside = np.zeros(len(vertices), dtype=np.int64)
    for view in views:
        camera = vertices @ view.cfw[:3, :3].T + view.cfw[:3, 3]
        z = camera[:, 2]
        front = z > 1e-6
        u = np.full(len(vertices), -1, dtype=np.int64)
        v = np.full(len(vertices), -1, dtype=np.int64)
        u[front] = np.round(view.k[0, 0] * camera[front, 0] / z[front] + view.k[0, 2]).astype(np.int64)
        v[front] = np.round(view.k[1, 1] * camera[front, 1] / z[front] + view.k[1, 2]).astype(np.int64)
        height, width = view.mask.shape
        in_image = front & (u >= 0) & (u < width) & (v >= 0) & (v < height)
        seen += in_image
        hit = np.zeros(len(vertices), dtype=bool)
        hit[in_image] = view.mask[v[in_image], u[in_image]]
        inside += hit
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(seen > 0, inside / np.maximum(seen, 1), np.nan)


def grow(mask: np.ndarray, radius: int = RIM_TOLERANCE_PX) -> np.ndarray:
    """``mask`` dilated by a square of ``radius`` pixels (no OpenCV needed)."""
    mask = np.asarray(mask, dtype=bool)
    if radius <= 0:
        return mask
    height, width = mask.shape
    padded = np.pad(mask, radius)
    out = np.zeros_like(mask)
    for dy in range(2 * radius + 1):
        for dx in range(2 * radius + 1):
            out |= padded[dy : dy + height, dx : dx + width]
    return out


def keep_inside_silhouettes(mesh: Any, views: list[SilhouetteView], min_share: float = MIN_INSIDE_SHARE) -> Any:
    """Remove from an Open3D ``mesh``, in place, every triangle with a vertex
    outside the silhouettes (see the module docstring). A vertex no view sees
    is kept. Returns the mesh."""
    if mesh is None or not views or len(mesh.vertices) == 0:
        return mesh
    share = inside_share(np.asarray(mesh.vertices), views)
    outside = np.nan_to_num(share, nan=1.0) < min_share
    triangles = np.asarray(mesh.triangles, dtype=np.int64)
    mesh.remove_triangles_by_mask(outside[triangles].any(axis=1))
    mesh.remove_unreferenced_vertices()
    return mesh
