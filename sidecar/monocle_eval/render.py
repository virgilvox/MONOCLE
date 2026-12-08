"""CPU ray-cast renderer for synthetic scan fixtures.

Uses Open3D's Embree-backed ``RaycastingScene``, so it runs headless on any
platform with no GPU or display (CI included). Each frame yields an 8-bit color
image, exact z-depth in meters, and the true object mask.

Textures are procedural cell noise evaluated in each mesh's own frame, so a
turning object carries its texture with it while the room stays put. The cells
are irregular and non-repeating, which gives ORB distinct corners to match, and
the cell grid is offset so flat faces never sit on a cell boundary (that would
speckle). Shading is a fixed world light plus ambient, so a turning object's
shading changes frame to frame the way it does under a desk lamp.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from .scenes import CaptureSpec, SceneGeometry, build_scene, capture_path

_LIGHT_DIR = np.array([0.3, -0.5, 0.8]) / np.linalg.norm([0.3, -0.5, 0.8])
_AMBIENT = 0.35
_MISS_COLOR = np.array([0.08, 0.08, 0.09])
# Per-channel sensor noise, in 8-bit levels.
_NOISE_SIGMA = 1.5
# ChArUco board printed on the plate: squares across, and the printed width.
CHARUCO_SQUARES = 7
CHARUCO_WIDTH = 0.22
CHARUCO_SQUARE = CHARUCO_WIDTH / CHARUCO_SQUARES


@dataclass
class RenderedFrame:
    rgb: np.ndarray  # (H, W, 3) uint8
    depth: np.ndarray  # (H, W) float32 meters, 0 where the ray hit nothing
    mask: np.ndarray  # (H, W) bool, true object pixels
    camera_from_object: np.ndarray  # (4, 4) OpenCV convention


def hash01(cells: np.ndarray, seed: int) -> np.ndarray:
    """A stable pseudo-random value in [0, 1) per integer cell coordinate."""
    c = cells.astype(np.int64).astype(np.uint64)
    h = (
        c[:, 0] * np.uint64(73856093)
        ^ c[:, 1] * np.uint64(19349663)
        ^ c[:, 2] * np.uint64(83492791)
        ^ np.uint64((seed * 2654435761) & 0xFFFFFFFF)
    )
    h ^= h >> np.uint64(13)
    h *= np.uint64(1274126177)
    h ^= h >> np.uint64(16)
    return (h & np.uint64(0xFFFFFF)).astype(np.float64) / float(1 << 24)


def _cells(points: np.ndarray, size: float, seed: int) -> np.ndarray:
    offset = 0.37 + 0.11 * (seed % 5)
    return np.floor(points / size + offset)


def _hsv_to_rgb(h: np.ndarray, s: np.ndarray, v: np.ndarray) -> np.ndarray:
    i = np.floor(h * 6.0).astype(int) % 6
    f = h * 6.0 - np.floor(h * 6.0)
    p, q, t = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
    table = [(v, t, p), (q, v, p), (p, v, t), (p, q, v), (t, p, v), (v, p, q)]
    out = np.zeros((h.shape[0], 3))
    for k, (r, g, b) in enumerate(table):
        sel = i == k
        out[sel] = np.column_stack((r[sel], g[sel], b[sel]))
    return out


def albedo(texture: str, local: np.ndarray, seed: int, charuco: np.ndarray | None = None) -> np.ndarray:
    """Base color in [0, 1] for points given in their mesh's own frame."""
    n = local.shape[0]
    if n == 0:
        return np.zeros((0, 3))
    if texture == "object":
        coarse = _cells(local, 0.022, seed)
        hue = hash01(coarse, seed + 1)
        sat = 0.45 + 0.45 * hash01(coarse, seed + 2)
        val = 0.45 + 0.55 * hash01(coarse, seed + 3)
        fine = 0.6 + 0.4 * hash01(_cells(local, 0.007, seed + 4), seed + 5)
        return _hsv_to_rgb(hue, sat, val) * fine[:, None]
    if texture in ("plate", "charuco"):
        grain = 0.55 + 0.25 * hash01(_cells(local, 0.012, seed + 6), seed + 7)
        base = np.column_stack((grain * 0.85, grain * 0.9, grain))
        if texture == "charuco" and charuco is not None:
            base = _apply_charuco(base, local, charuco)
        return base
    if texture == "wood":
        plank = hash01(_cells(local * np.array([1.0, 6.0, 1.0]), 0.03, seed + 8), seed + 9)
        fine = 0.75 + 0.25 * hash01(_cells(local, 0.008, seed + 10), seed + 11)
        tone = (0.35 + 0.3 * plank) * fine
        return np.column_stack((tone * 1.0, tone * 0.72, tone * 0.45))
    if texture == "wall":
        poster = _cells(local, 0.09, seed + 12)
        hue = hash01(poster, seed + 13)
        sat = 0.2 + 0.4 * hash01(poster, seed + 14)
        val = 0.55 + 0.4 * hash01(poster, seed + 15)
        fine = 0.8 + 0.2 * hash01(_cells(local, 0.02, seed + 16), seed + 17)
        return _hsv_to_rgb(hue, sat, val) * fine[:, None]
    raise ValueError(f"unknown texture {texture!r}")


def charuco_image(pixels: int = 700) -> np.ndarray:
    """The printed ChArUco board as a float grayscale image in [0, 1]."""
    import cv2

    dictionary = cv2.aruco.getPredefinedDictionary(cv2.aruco.DICT_4X4_50)
    board = cv2.aruco.CharucoBoard(
        (CHARUCO_SQUARES, CHARUCO_SQUARES), CHARUCO_SQUARE, CHARUCO_SQUARE * 0.75, dictionary
    )
    image = board.generateImage((pixels, pixels), marginSize=0)
    return image.astype(np.float64) / 255.0


def _apply_charuco(base: np.ndarray, local: np.ndarray, board: np.ndarray) -> np.ndarray:
    """Print the board on the plate's top face, centered on the axis."""
    half = CHARUCO_WIDTH / 2.0
    on_top = (
        (np.abs(local[:, 2]) < 1e-3) & (np.abs(local[:, 0]) < half) & (np.abs(local[:, 1]) < half)
    )
    if not on_top.any():
        return base
    size = board.shape[0]
    u = ((local[on_top, 0] + half) / CHARUCO_WIDTH * (size - 1)).round().astype(int)
    # Image rows run down; the board's +y is up the image.
    v = ((half - local[on_top, 1]) / CHARUCO_WIDTH * (size - 1)).round().astype(int)
    ink = board[np.clip(v, 0, size - 1), np.clip(u, 0, size - 1)]
    out = base.copy()
    out[on_top] = (0.05 + 0.9 * ink)[:, None]
    return out


def camera_directions(capture: CaptureSpec, offset: tuple[float, float]) -> np.ndarray:
    """Camera-frame ray directions through every pixel (row-major), offset from
    the pixel center. Each has z = 1, so a hit's parametric distance is its
    z-depth."""
    k = capture.intrinsics()
    u, v = np.meshgrid(
        np.arange(capture.width) + 0.5 + offset[0], np.arange(capture.height) + 0.5 + offset[1]
    )
    return np.stack(
        ((u - k["cx"]) / k["fx"], (v - k["cy"]) / k["fy"], np.ones_like(u)), axis=-1
    ).reshape(-1, 3)


def _pixel_rays(dirs_cam: np.ndarray, camera_from_world: np.ndarray):
    """World-frame rays (origin, direction) for camera-frame directions."""
    rotation = camera_from_world[:3, :3]
    eye = -rotation.T @ camera_from_world[:3, 3]
    dirs_world = dirs_cam @ rotation  # == (R^T @ d) per row
    origins = np.broadcast_to(eye, dirs_world.shape)
    return np.hstack((origins, dirs_world)).astype(np.float32), dirs_world, eye


class SceneRenderer:
    """Renders one fixture's frames. Build once per fixture, call ``render``."""

    def __init__(self, object_name: str, capture: CaptureSpec, seed: int = 0) -> None:
        import open3d as o3d

        self._o3d = o3d
        self.capture = capture
        self.seed = seed
        self.parts: list[SceneGeometry] = build_scene(object_name, capture)
        self.path = capture_path(capture)
        self._board = charuco_image() if capture.plate == "charuco" else None
        # Convert each mesh to a tensor mesh once; moving parts are cloned and
        # transformed per frame.
        self._tensor_meshes = [o3d.t.geometry.TriangleMesh.from_legacy(p.mesh) for p in self.parts]
        self._center_dirs = camera_directions(capture, (0.0, 0.0))
        self._sample_dirs = [
            camera_directions(capture, offset)
            for offset in ((-0.25, -0.25), (0.25, -0.25), (-0.25, 0.25), (0.25, 0.25))
        ]

    def render(self, index: int, with_object: bool = True) -> RenderedFrame:
        """Frame ``index`` of the capture. ``with_object=False`` draws the same
        view with the object taken away (the plate stays), the empty-scene
        reference a still-camera capture records before the object goes in."""
        o3d = self._o3d
        camera_from_world, world_from_object = self.path[index]
        scene = o3d.t.geometry.RaycastingScene()
        object_from_world = np.linalg.inv(world_from_object)
        # Geometry ids follow the order parts are added, so keep the part list
        # in step with the scene for shading.
        parts = []
        for part, mesh in zip(self.parts, self._tensor_meshes):
            if part.is_object and not with_object:
                continue
            if part.moves_with_object:
                mesh = mesh.clone().transform(o3d.core.Tensor(world_from_object))
            scene.add_triangles(mesh)
            parts.append(part)

        # Depth, mask, and ids from one ray per pixel center.
        rays, _, _ = _pixel_rays(self._center_dirs, camera_from_world)
        hit = scene.cast_rays(o3d.core.Tensor(rays))
        t_hit = hit["t_hit"].numpy()
        ids = hit["geometry_ids"].numpy()
        missed = ~np.isfinite(t_hit)
        shape = (self.capture.height, self.capture.width)
        depth = np.where(missed, 0.0, t_hit).astype(np.float32).reshape(shape)
        mask = (~missed & (ids == 0)).reshape(shape) if with_object else np.zeros(shape, dtype=bool)

        # Color from a 2x2 supersample, so edges are antialiased like a real lens.
        color = np.zeros((rays.shape[0], 3))
        for dirs_cam in self._sample_dirs:
            color += self._shade(scene, parts, camera_from_world, object_from_world, dirs_cam)
        color /= len(self._sample_dirs)

        rgb = color.reshape(shape + (3,)) * 255.0
        # The empty-scene frame gets its own sensor noise, as a separate exposure would.
        rng = np.random.default_rng((self.seed, index) if with_object else (self.seed, index, 1))
        rgb = rgb + rng.normal(0.0, _NOISE_SIGMA, rgb.shape)
        if self.capture.masked:
            rgb[~mask] = 0.0
        rgb = np.clip(rgb + 0.5, 0, 255).astype(np.uint8)

        camera_from_object = camera_from_world @ world_from_object
        return RenderedFrame(rgb=rgb, depth=depth, mask=mask, camera_from_object=camera_from_object)

    def _shade(self, scene: Any, parts, camera_from_world, object_from_world, dirs_cam) -> np.ndarray:
        o3d = self._o3d
        rays, dirs, eye = _pixel_rays(dirs_cam, camera_from_world)
        hit = scene.cast_rays(o3d.core.Tensor(rays))
        t_hit = hit["t_hit"].numpy().astype(np.float64)
        ids = hit["geometry_ids"].numpy()
        normals = hit["primitive_normals"].numpy().astype(np.float64)
        out = np.tile(_MISS_COLOR, (t_hit.shape[0], 1))
        found = np.isfinite(t_hit)
        points = eye + dirs * np.where(found, t_hit, 0.0)[:, None]
        # Face the normal toward the camera so either winding shades the same.
        flip = np.einsum("ij,ij->i", normals, dirs) > 0
        normals[flip] *= -1.0
        light = _AMBIENT + (1.0 - _AMBIENT) * np.clip(normals @ _LIGHT_DIR, 0.0, 1.0)
        for gid, part in enumerate(parts):
            sel = found & (ids == gid)
            if not sel.any():
                continue
            local = points[sel]
            if part.moves_with_object:
                local = local @ object_from_world[:3, :3].T + object_from_world[:3, 3]
            base = albedo(part.texture, local, self.seed, self._board)
            out[sel] = base * light[sel, None]
        return out

    def __len__(self) -> int:
        return len(self.path)
