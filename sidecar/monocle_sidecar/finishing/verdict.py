"""Whether a scan came out usable, judged on the fused mesh before cleanup.

Cleanup keeps the main body and decimates, so a scan that fused almost
nothing still ends as a tidy small mesh that looks like a result. The fused
mesh tells the truth. Measured: a real plant (ETH3D, depth camera) fused 187k
triangles; a dim, blurred self-scan with a moving subject fused 2.2k, as
scattered pieces. Connectedness is no guide (the plant's thin leaves leave it
only 15% one piece).

A count alone is not enough either: the fusion's voxels are a fixed size, so
a well-scanned object that fills a fifth of the frame fuses under 5k triangles
too (ideal spheres fused from 24 views at the Object scan's settings: 168 px
across in a 1280 px frame gives 2.0k, 222 px 3.6k). Below that count the mesh
is judged by its shape, which no scale or voxel size changes. A scanned
object, even a small one, is mostly one piece with about as much surface as
the square of its size; a failed scan is fragments scattered through the
scene, with little surface for the space they span.
"""

from __future__ import annotations

from typing import Any

import numpy as np

# This many fused triangles is a scan whatever its shape.
MIN_FUSED_TRIANGLES = 5000
# Fewer than this is nothing to show: a speck, or an object under about 6
# percent of the frame across (an ideal sphere 80 px across in 1280 fuses 450).
MIN_ANY_TRIANGLES = 400
# Below MIN_FUSED_TRIANGLES, the largest connected piece must hold this share
# of the triangles ...
MIN_MAIN_PIECE_SHARE = 0.5
# ... and the surface area over the square of the mesh's extent (the diagonal
# of the box holding all but the outermost 2% of points along each axis, so a
# stray fleck does not stretch it) must reach this. A fused sphere scores
# about 1, one fused face of a book about 0.5, the visible half of a pen 0.1;
# 40 flecks through a box 30 cm across score 0.07, through a meter 0.006.
MIN_SURFACE_FOR_EXTENT = 0.05
EXTENT_PERCENTILE = 2.0

# The warnings a result can carry, mirrored in @monoclejs/protocol ScanWarning.
SPARSE = "sparse"


def assess(mesh: Any) -> list[str]:
    """Warnings for a fused mesh; empty when it looks like a scan."""
    triangles = len(mesh.triangles)
    if triangles >= MIN_FUSED_TRIANGLES:
        return []
    if (
        triangles < MIN_ANY_TRIANGLES
        or main_piece_share(mesh) < MIN_MAIN_PIECE_SHARE
        or surface_for_extent(mesh) < MIN_SURFACE_FOR_EXTENT
    ):
        return [SPARSE]
    return []


def main_piece_share(mesh: Any) -> float:
    """The share of the triangles in the largest edge-connected piece."""
    if len(mesh.triangles) == 0:
        return 0.0
    _, counts, _ = mesh.cluster_connected_triangles()
    counts = np.asarray(counts)
    return float(counts.max() / counts.sum())


def surface_for_extent(mesh: Any) -> float:
    """The mesh's surface area over the square of its robust extent: about 1
    for a compact object at any size, near 0 for scattered fragments."""
    vertices = np.asarray(mesh.vertices, dtype=np.float64)
    if len(vertices) == 0:
        return 0.0
    low = np.percentile(vertices, EXTENT_PERCENTILE, axis=0)
    high = np.percentile(vertices, 100.0 - EXTENT_PERCENTILE, axis=0)
    extent = float(np.linalg.norm(high - low))
    if extent <= 0.0:
        return 0.0
    return float(mesh.get_surface_area()) / (extent * extent)
