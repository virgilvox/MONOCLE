"""The object's shape from its outlines, and its color from the views.

The visual hull is everything above the platform that falls inside the
object's mask in every view, here in all but a few: a voxel may fall
outside the mask in about one view in twelve. A strict hull lost the ears of
the owner's toy to small disagreements between views; this one keeps them
without visibly fattening the body. It is exact for the outline and fills in
hollows no view can see into (the inside of a cup, a face under goggles);
it needs no depth model. Its surface is taken as an Open3D Poisson mesh of
the hull's boundary with normals from the smoothed occupancy, and each
vertex takes its color from the view that sees it most squarely.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

import numpy as np

from .silhouette_fit import REACH_HEIGHT_MM, REACH_RADIUS_MM, carve
from .turntable import Geometry

HULL_VOXEL_MM = 1.5
# The share of views a voxel may fall outside the mask in and still be kept.
MISS_SHARE = 1.0 / 12.0
POISSON_DEPTH = 8
# Poisson's least-supported vertices (its guesses far from any point) are dropped.
LOW_DENSITY_SHARE = 0.02


class Grid:
    """A regular voxel grid over the reachable volume, in mm."""

    def __init__(self, voxel_mm: float) -> None:
        self.voxel = voxel_mm
        self.xy = np.arange(-REACH_RADIUS_MM, REACH_RADIUS_MM + 1e-9, voxel_mm)
        self.z = np.arange(voxel_mm / 2.0, REACH_HEIGHT_MM, voxel_mm)
        self.shape = (len(self.xy), len(self.xy), len(self.z))

    def centers(self) -> np.ndarray:
        x, y, z = np.meshgrid(self.xy, self.xy, self.z, indexing="ij")
        return np.stack([x.ravel(), y.ravel(), z.ravel()], axis=1)

    def at(self, index: np.ndarray) -> np.ndarray:
        """Centers of voxels by (i, j, k) index rows."""
        return np.stack([self.xy[index[:, 0]], self.xy[index[:, 1]], self.z[index[:, 2]]], axis=1)


def allowed_misses(view_count: int) -> int:
    """Views a voxel may miss: 2 of 24, 1 of 12, none of fewer than 12."""
    return int(np.floor(view_count * MISS_SHARE + 1e-9))


def visual_hull(
    masks: Sequence[np.ndarray | None], angles: Sequence[float], geometry: Geometry, voxel_mm: float = HULL_VOXEL_MM
) -> tuple[np.ndarray, Grid]:
    """Occupancy of the hull on a grid, keeping only its largest connected piece."""
    grid = Grid(voxel_mm)
    points = grid.centers()
    reach = np.hypot(points[:, 0], points[:, 1]) <= REACH_RADIUS_MM
    inside = np.zeros(len(points), dtype=bool)
    views = sum(mask is not None for mask in masks)
    inside[reach] = carve(points[reach], masks, angles, geometry, misses=allowed_misses(views))
    return largest_component(inside.reshape(grid.shape)), grid


def largest_component(occupancy: np.ndarray) -> np.ndarray:
    """The largest face-connected piece of a 3D occupancy grid. Open3D's
    DBSCAN with a radius just over one voxel and one point per cluster is
    exactly face connectivity, and the shipped engine has Open3D (not scipy)."""
    import open3d as o3d

    index = np.argwhere(occupancy)
    if len(index) < 2:
        return occupancy
    cloud = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(index.astype(np.float64)))
    labels = np.asarray(cloud.cluster_dbscan(eps=1.01, min_points=1))
    biggest = np.argmax(np.bincount(labels[labels >= 0]))
    kept = np.zeros_like(occupancy)
    kept[tuple(index[labels == biggest].T)] = True
    return kept


def gaussian_blur(field: np.ndarray, sigma: float) -> np.ndarray:
    """A separable Gaussian blur of a 3D array, zero outside it."""
    radius = int(np.ceil(3 * sigma))
    offsets = np.arange(-radius, radius + 1)
    weights = np.exp(-0.5 * (offsets / sigma) ** 2)
    weights /= weights.sum()
    out = field.astype(np.float32)
    for axis in range(out.ndim):
        padded = np.pad(out, [(radius, radius) if a == axis else (0, 0) for a in range(out.ndim)])
        length = out.shape[axis]
        out = sum(
            w * np.take(padded, np.arange(i, i + length), axis=axis) for i, w in enumerate(weights)
        ).astype(np.float32)
    return out


def hull_surface(occupancy: np.ndarray, grid: Grid) -> Any:
    """A closed Open3D mesh (mm) around the occupied voxels, or None if empty."""
    import open3d as o3d

    if not occupancy.any():
        return None
    # Pad so the hull's top and sides close even where it touches the grid edge.
    field = gaussian_blur(np.pad(occupancy, 2), 1.0)
    gx, gy, gz = np.gradient(field)
    shell = (field > 0.3) & (field < 0.7)
    index = np.argwhere(shell) - 2
    keep = np.all((index >= 0) & (index < np.array(grid.shape)), axis=1)
    index, shell_index = index[keep], np.argwhere(shell)[keep]
    normals = -np.stack([g[tuple(shell_index.T)] for g in (gx, gy, gz)], axis=1)
    normals /= np.linalg.norm(normals, axis=1, keepdims=True) + 1e-9
    cloud = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(grid.at(index)))
    cloud.normals = o3d.utility.Vector3dVector(normals)
    mesh, density = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(cloud, depth=POISSON_DEPTH)
    density = np.asarray(density)
    mesh.remove_vertices_by_mask(density < np.quantile(density, LOW_DENSITY_SHARE))
    bounds = cloud.get_axis_aligned_bounding_box()
    mesh = mesh.crop(bounds.scale(1.05, bounds.get_center()))
    mesh.remove_unreferenced_vertices()
    mesh.compute_vertex_normals()
    return mesh


def color_from_views(
    mesh: Any,
    rgbs: Sequence[np.ndarray],
    masks: Sequence[np.ndarray | None],
    angles: Sequence[float],
    geometry: Geometry,
) -> None:
    """Give each vertex the color of the view facing it most squarely, among
    the views whose mask covers it. Occlusion is not tested; on a hull the
    most frontal view almost always sees the point."""
    import open3d as o3d

    vertices = np.asarray(mesh.vertices)
    normals = np.asarray(mesh.vertex_normals)
    best = np.full(len(vertices), -np.inf)
    colors = np.full((len(vertices), 3), 0.5)
    for rgb, mask, angle in zip(rgbs, masks, angles):
        pose = geometry.camera_from_object(angle)
        cam = vertices @ pose[:3, :3].T + pose[:3, 3]
        facing = -np.einsum("ij,ij->i", normals @ pose[:3, :3].T, cam) / np.linalg.norm(cam, axis=1)
        u, v, z = geometry.project(vertices, angle)
        height, width = rgb.shape[:2]
        with np.errstate(invalid="ignore"):
            ui, vi = np.round(u), np.round(v)
            ok = (z > 0) & (ui >= 0) & (ui < width) & (vi >= 0) & (vi < height)
        ui, vi = np.where(ok, ui, 0).astype(np.int64), np.where(ok, vi, 0).astype(np.int64)
        if mask is not None:
            ok &= mask[vi, ui]
        better = ok & (facing > best)
        colors[better] = rgb[vi[better], ui[better]] / 255.0
        best[better] = facing[better]
    mesh.vertex_colors = o3d.utility.Vector3dVector(colors)
