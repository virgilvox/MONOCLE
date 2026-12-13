"""Shared Open3D mesh cleanup, run after any fusion strategy.

Fusion output is rarely export-ready: TSDF leaves degenerate and duplicated
triangles, disconnected specks, and a denser surface than a viewer or slicer
wants. clean_mesh folds the usual repair sequence, largest-component selection,
optional smoothing, and optional decimation into one call so every backend
cleans up the same way.

Open3D is imported lazily so importing this module stays cheap and the missing
dependency surfaces as a clear message naming the 'reconstruct' extra.
"""

from __future__ import annotations

import logging
from typing import Any

from .tsdf_volume import require_open3d

_log = logging.getLogger(__name__)

# Smallest component area, as a fraction of the largest, kept by keep_largest.
_KEEP_AREA_FRACTION = 0.2


def clean_mesh(
    mesh: Any,
    keep_largest: bool = True,
    smooth_iterations: int = 0,
    target_triangles: int | None = None,
    fill_holes: bool = False,
) -> Any:
    """Repair, prune, and optionally smooth/decimate an Open3D TriangleMesh.

    Args:
        mesh: an open3d.geometry.TriangleMesh, mutated in place for the repair
            steps and returned (possibly as a new object) after smoothing or
            decimation.
        keep_largest: drop small floating components, keeping every connected
            component whose surface area is within a fraction of the largest.
            Selecting by area rather than a single most-triangles component means a
            correct object that fusion split into a few pieces survives, while
            genuine specks are still removed.
        smooth_iterations: Taubin smoothing passes; 0 skips smoothing. Taubin is
            used over Laplacian because it does not shrink the surface.
        target_triangles: quadric-decimate down to this triangle budget. Skipped
            when None or when the mesh is already at or under the budget.
        fill_holes: best-effort hole filling via the tensor mesh API; silently
            skipped if unsupported by the installed Open3D.

    Returns:
        The cleaned mesh with vertex normals recomputed.
    """
    o3d = require_open3d()
    import numpy as np

    # Basic topological repair. These operate in place and are cheap.
    mesh.remove_degenerate_triangles()
    mesh.remove_duplicated_triangles()
    mesh.remove_duplicated_vertices()
    mesh.remove_unreferenced_vertices()

    # Pieces are judged before non-manifold edges are repaired: that repair
    # deletes faces, and cutting a thin bridge (an arm, a handle's root) first
    # would leave its far side to be dropped here as a small piece.
    if keep_largest and len(mesh.triangles) > 0:
        labels, _counts, areas = mesh.cluster_connected_triangles()
        labels = np.asarray(labels)
        areas = np.asarray(areas)
        if areas.size > 1:
            # Keep any component at least a fifth of the largest by area, so an
            # object split across a few shells survives while specks are dropped.
            keep = areas >= _KEEP_AREA_FRACTION * float(areas.max())
            drop = ~keep[labels]
            mesh.remove_triangles_by_mask(drop)
            mesh.remove_unreferenced_vertices()

    mesh.remove_non_manifold_edges()

    if fill_holes and len(mesh.triangles) > 0:
        try:
            tmesh = o3d.t.geometry.TriangleMesh.from_legacy(mesh)
            mesh = tmesh.fill_holes().to_legacy()
        except Exception as error:  # noqa: BLE001 - optional polish must not fail cleanup
            # fill_holes is optional polish; a build without it is not an error,
            # but leave a trace so a mesh with holes is explainable in the field.
            _log.debug("fill_holes skipped: %s", error)

    if smooth_iterations and smooth_iterations > 0:
        # Positions only: Open3D's default scope smooths vertex colours too,
        # and five passes wash a scan's colour out to grey.
        mesh = mesh.filter_smooth_taubin(
            number_of_iterations=int(smooth_iterations), filter_scope=o3d.geometry.FilterScope.Vertex
        )

    if target_triangles is not None and len(mesh.triangles) > int(target_triangles):
        full = mesh
        mesh = mesh.simplify_quadric_decimation(int(target_triangles))
        if full.has_vertex_colors() and len(mesh.vertices) > 0:
            _resample_colours(mesh, full)

    drop_nonfinite(mesh)
    mesh.compute_vertex_normals()
    return mesh


def drop_nonfinite(mesh: Any) -> int:
    """Remove vertices with a NaN or infinite coordinate, and the faces on
    them; the count removed. Open3D's quadric decimation now and then leaves
    one on degenerate geometry, and a single NaN turned a whole hand-held
    depth scan's export to NaN (the ground placement takes the minimum)."""
    import numpy as np

    bad = ~np.isfinite(np.asarray(mesh.vertices)).all(axis=1)
    if bad.any():
        mesh.remove_vertices_by_mask(bad)
    return int(bad.sum())


def _resample_colours(decimated: Any, full: Any) -> None:
    """Give each vertex of ``decimated`` the colour of the nearest vertex of
    ``full``. Decimation averages the colours of the vertices it merges: on a
    fine checker, cut to a fifth of its faces, 61 percent of vertices came out
    grey. A colour the camera measured beats a blend of several."""
    o3d = require_open3d()
    import numpy as np

    source = o3d.core.Tensor(np.asarray(full.vertices, dtype=np.float32))
    search = o3d.core.nns.NearestNeighborSearch(source)
    search.knn_index()
    nearest, _ = search.knn_search(o3d.core.Tensor(np.asarray(decimated.vertices, dtype=np.float32)), 1)
    colours = np.asarray(full.vertex_colors)[nearest.numpy()[:, 0]]
    decimated.vertex_colors = o3d.utility.Vector3dVector(colours)
