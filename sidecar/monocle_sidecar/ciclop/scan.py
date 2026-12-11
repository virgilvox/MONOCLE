"""A laser scan's point cloud: every step's stripes triangulated into the
platform frame, then cut to the scan volume and cleared of the turntable."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Iterable

import numpy as np

from .calibration import Calibration
from .steps import LaserStep
from .triangulate import triangulate_stripe

# Horus's region of interest: a cylinder 200 mm across and 200 mm tall.
DEFAULT_ROI_DIAMETER_MM = 200.0
DEFAULT_ROI_HEIGHT_MM = 200.0
# The turntable shows up as a dense sheet of points; this is how thick a slab
# counts as that sheet, and how much of the cloud must be in it.
PLATFORM_SLAB_MM = 1.0
PLATFORM_MIN_SHARE = 0.03
PLATFORM_MARGIN_MM = 1.0
# Only a level this near the bottom of the cloud can be the turntable.
PLATFORM_SEARCH_MM = 15.0


@dataclass(frozen=True)
class Roi:
    diameter: float = DEFAULT_ROI_DIAMETER_MM
    height: float = DEFAULT_ROI_HEIGHT_MM


@dataclass(frozen=True)
class ScanCloud:
    points: np.ndarray  # (N, 3) mm, platform frame
    colors: np.ndarray | None  # (N, 3) uint8, or None when no step had color
    laser: np.ndarray  # (N,) which laser made each point
    platform_level: float | None  # z of the turntable surface, when found


def scan_points(
    steps: Iterable[LaserStep],
    calibration: Calibration,
    lasers: tuple[int, ...] = (0, 1),
    roi: Roi = Roi(),
    progress: Callable[[int], None] | None = None,
) -> ScanCloud:
    """Triangulate every step's stripes, keep what is inside the scan volume,
    and drop the turntable surface."""
    chunks: list[np.ndarray] = []
    colors: list[np.ndarray | None] = []
    which: list[np.ndarray] = []
    for count, step in enumerate(steps, start=1):
        camera = calibration.camera.for_image(step.width, step.height)
        for laser in lasers:
            plane = calibration.lasers[laser]
            stripe = step.stripe(laser)
            if plane is None or stripe is None or len(stripe.u) == 0:
                continue
            points, valid = triangulate_stripe(stripe.u, stripe.v, plane, step.angle, calibration, camera)
            chunks.append(points)
            colors.append(stripe.rgb[valid] if stripe.rgb is not None else None)
            which.append(np.full(len(points), laser, dtype=np.int8))
        if progress:
            progress(count)

    if not chunks:
        return ScanCloud(np.zeros((0, 3)), None, np.zeros(0, dtype=np.int8), None)
    points = np.concatenate(chunks)
    laser_ids = np.concatenate(which)
    has_color = all(c is not None for c in colors)
    rgb = np.concatenate([c for c in colors if c is not None]) if has_color else None

    keep = inside_roi(points, roi)
    points, laser_ids = points[keep], laser_ids[keep]
    rgb = rgb[keep] if rgb is not None else None

    level = platform_level(points[:, 2]) if len(points) else None
    if level is not None:
        above = points[:, 2] > level + PLATFORM_MARGIN_MM
        points, laser_ids = points[above], laser_ids[above]
        rgb = rgb[above] if rgb is not None else None
    return ScanCloud(points, rgb, laser_ids, level)


def inside_roi(points: np.ndarray, roi: Roi) -> np.ndarray:
    """Within the scan cylinder: around the axis and not far below or above
    the platform origin."""
    radius = np.hypot(points[:, 0], points[:, 1])
    z = points[:, 2]
    return (radius <= roi.diameter / 2.0) & (z >= -PLATFORM_SEARCH_MM) & (z <= roi.height)


def platform_level(z: np.ndarray) -> float | None:
    """The height of the turntable surface: the densest thin slab near the
    bottom of the cloud, when it holds a real share of the points."""
    if len(z) == 0:
        return None
    bottom = float(np.percentile(z, 0.5))
    near = z[z <= bottom + PLATFORM_SEARCH_MM]
    if len(near) == 0:
        return None
    edges = np.arange(bottom, bottom + PLATFORM_SEARCH_MM + PLATFORM_SLAB_MM, PLATFORM_SLAB_MM / 2.0)
    counts, _ = np.histogram(near, bins=edges)
    # Each slab is two half-width bins, so a level between bins still counts.
    slabs = counts[:-1] + counts[1:]
    best = int(np.argmax(slabs))
    if slabs[best] < PLATFORM_MIN_SHARE * len(z):
        return None
    in_slab = near[(near >= edges[best]) & (near < edges[best + 2])]
    return float(np.median(in_slab))
