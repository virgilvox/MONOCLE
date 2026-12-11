"""Putting depth into the color camera's pixels, as a scan session needs it.

A depth sensor's depth camera and its color camera sit a few centimetres
apart with different lenses, so depth pixel (u, v) is not color pixel (u, v).
Two ways to line them up:

- ``sensor``: the sensor warps depth onto its color camera itself (OpenNI2's
  depth-to-color registration). Depth then arrives in color pixels and only
  needs resizing to the color frame.
- ``software``: each depth pixel is lifted to 3D with the depth camera's
  pinhole, moved by the depth-to-color transform, and projected with the
  color camera's pinhole. Where two land on one pixel the nearer wins.

Which one is right for the Astra Pro is not settled: whether its firmware's
registration targets the UVC color camera has not been checked against a
scene yet. Until it is, :func:`nominal_astra_pro` uses software registration
with the color pinhole from Orbbec's field of view figures (H 63.1, V 49.4
degrees at 640x480, which give square pixels, a good sign the figures are
for this 4:3 mode) and no baseline, because the side the color camera sits
on is unmeasured: half the baseline's shift is a smaller error than the
whole shift the wrong way. A calibration replaces both.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from .frames import pinhole_from_fov

ASTRA_PRO_COLOR_HFOV = math.radians(63.1)
ASTRA_PRO_COLOR_VFOV = math.radians(49.4)
REFERENCE_SIZE = (640, 480)
# A crack between two valid neighbours is filled only when they agree within
# this share of their depth, so a fill never bridges a real edge.
CRACK_AGREEMENT = 0.02


@dataclass(frozen=True)
class Registration:
    """How depth maps to the color camera, at the reference color size."""

    kind: str  # "sensor" or "software"
    k_color: np.ndarray  # 3x3 at ``color_size``
    color_size: tuple[int, int] = REFERENCE_SIZE
    depth_to_color: np.ndarray = field(default_factory=lambda: np.eye(4))
    # Where the parameters came from, recorded in the session: "nominal" or "calibrated".
    source: str = "nominal"

    def k_for(self, width: int, height: int) -> np.ndarray:
        """The color pinhole at ``width`` x ``height`` (the same aspect only)."""
        ref_w, ref_h = self.color_size
        if abs(width * ref_h - height * ref_w) > max(width, height) // 100:
            raise ValueError(
                f"color frames are {width}x{height}; depth lines up only with a "
                f"{ref_w}:{ref_h} color image. Ask the camera for {ref_w}x{ref_h}."
            )
        scale = np.array([[width / ref_w, 0, 0], [0, height / ref_h, 0], [0, 0, 1]])
        return scale @ self.k_color

    def apply(self, depth_mm: np.ndarray, k_depth: np.ndarray, width: int, height: int) -> np.ndarray:
        """``depth_mm`` (uint16, 0 = none) as seen by the color camera at ``width`` x ``height``."""
        if self.kind == "sensor":
            return resize_nearest(depth_mm, width, height)
        return reproject(depth_mm, k_depth, self.k_for(width, height), (width, height), self.depth_to_color)

    def describe(self) -> str:
        return f"{self.kind}-{self.source}"


def nominal_astra_pro() -> Registration:
    width, height = REFERENCE_SIZE
    k_color = pinhole_from_fov(width, height, ASTRA_PRO_COLOR_HFOV, ASTRA_PRO_COLOR_VFOV)
    return Registration(kind="software", k_color=k_color)


def same_camera(k_depth: np.ndarray, size: tuple[int, int]) -> Registration:
    """Depth already in the color camera's pixels (the simulated sensor)."""
    return Registration(kind="sensor", k_color=np.asarray(k_depth, dtype=np.float64), color_size=size)


def reproject(
    depth_mm: np.ndarray,
    k_depth: np.ndarray,
    k_color: np.ndarray,
    color_size: tuple[int, int],
    depth_to_color: np.ndarray | None = None,
) -> np.ndarray:
    """Forward-warp depth into another pinhole camera, nearest surface first.

    Depth values in the result are distances along the color camera's axis,
    in millimetres. Single-pixel cracks left by the warp are filled where the
    pixels either side agree.
    """
    width, height = color_size
    rows, cols = np.nonzero(depth_mm)
    out = np.zeros((height, width), dtype=np.uint16)
    if rows.size == 0:
        return out
    z = depth_mm[rows, cols].astype(np.float64) / 1000.0
    x = (cols - k_depth[0, 2]) * z / k_depth[0, 0]
    y = (rows - k_depth[1, 2]) * z / k_depth[1, 1]
    points = np.stack([x, y, z])
    if depth_to_color is not None:
        transform = np.asarray(depth_to_color, dtype=np.float64)
        points = transform[:3, :3] @ points + transform[:3, 3:4]
    zc = points[2]
    ahead = zc > 1e-6
    points, zc = points[:, ahead], zc[ahead]
    u = np.round(k_color[0, 0] * points[0] / zc + k_color[0, 2]).astype(np.int64)
    v = np.round(k_color[1, 1] * points[1] / zc + k_color[1, 2]).astype(np.int64)
    inside = (u >= 0) & (u < width) & (v >= 0) & (v < height)
    flat, zc = v[inside] * width + u[inside], zc[inside]
    # Sort by pixel, then by distance: the first of each pixel is the nearest.
    order = np.lexsort((zc, flat))
    flat, zc = flat[order], zc[order]
    first = np.ones(flat.size, dtype=bool)
    first[1:] = flat[1:] != flat[:-1]
    out.flat[flat[first]] = np.clip(np.round(zc[first] * 1000.0), 0, 65535).astype(np.uint16)
    return fill_cracks(out)


def fill_cracks(depth_mm: np.ndarray) -> np.ndarray:
    """Fill empty pixels whose two horizontal or two vertical neighbours agree."""
    depth = depth_mm.astype(np.float32)
    filled = depth.copy()
    for axis in (1, 0):
        before = np.roll(depth, 1, axis=axis)
        after = np.roll(depth, -1, axis=axis)
        # np.roll wraps; the wrapped border row or column must not count.
        if axis == 1:
            before[:, 0] = 0
            after[:, -1] = 0
        else:
            before[0, :] = 0
            after[-1, :] = 0
        both = (before > 0) & (after > 0)
        agree = np.abs(before - after) <= CRACK_AGREEMENT * np.maximum(before, after)
        crack = (filled == 0) & both & agree
        filled[crack] = (before[crack] + after[crack]) / 2.0
    return np.round(filled).astype(np.uint16)


def resize_nearest(depth_mm: np.ndarray, width: int, height: int) -> np.ndarray:
    """Nearest-neighbour resize: depth must never be blended across an edge."""
    rows, cols = depth_mm.shape
    if (cols, rows) == (width, height):
        return depth_mm.copy()
    src_rows = np.minimum((np.arange(height) + 0.5) * rows / height, rows - 1).astype(np.int64)
    src_cols = np.minimum((np.arange(width) + 0.5) * cols / width, cols - 1).astype(np.int64)
    return depth_mm[src_rows[:, None], src_cols[None, :]]
