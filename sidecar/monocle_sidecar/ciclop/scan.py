"""A laser scan's point cloud: every step's stripes triangulated into the
platform frame, then cut to the scan volume and cleared of the turntable."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Iterable

import numpy as np

from .calibration import Calibration
from .steps import LaserStep
from .triangulate import camera_to_platform, triangulate_stripe, unturn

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
# With a measured calibration the turntable surface is z = 0 to within the
# sweep's error and the hand-measured pattern height, a millimeter or two, so
# only a slab this close to zero can be it. Searching up from the bottom of
# the cloud instead would take the top of a low, wide object, which can hold
# more points than the ring of platform left around it, for the platform and
# cut the object away.
PLATFORM_KNOWN_BAND_MM = 4.0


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
    step: np.ndarray  # (N,) index into ``eyes`` of the step that made each point
    eyes: np.ndarray  # (S, 3) mm, the camera center at each step, platform frame at angle zero

    def views(self) -> np.ndarray:
        """Unit vectors from each point toward the camera that saw it. The
        camera only sees surface that faces it, so these give each point's
        outward side, even on a flat top where the direction away from the
        axis says nothing."""
        if len(self.points) == 0:
            return np.zeros((0, 3))
        toward = self.eyes[self.step] - self.points
        return toward / np.linalg.norm(toward, axis=1, keepdims=True)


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
    made_by: list[np.ndarray] = []
    eyes: list[np.ndarray] = []
    camera_center = camera_to_platform(np.zeros((1, 3)), calibration)
    for index, step in enumerate(steps):
        camera = calibration.camera.for_image(step.width, step.height)
        eyes.append(unturn(camera_center, step.angle, calibration.direction)[0])
        for laser in lasers:
            plane = calibration.lasers[laser]
            stripe = step.stripe(laser)
            if plane is None or stripe is None or len(stripe.u) == 0:
                continue
            points, valid = triangulate_stripe(stripe.u, stripe.v, plane, step.angle, calibration, camera)
            chunks.append(points)
            colors.append(stripe.rgb[valid] if stripe.rgb is not None else None)
            which.append(np.full(len(points), laser, dtype=np.int8))
            made_by.append(np.full(len(points), index, dtype=np.int32))
        if progress:
            progress(index + 1)

    eye_array = np.array(eyes).reshape(-1, 3)
    if not chunks:
        return ScanCloud(np.zeros((0, 3)), None, np.zeros(0, dtype=np.int8), None, np.zeros(0, dtype=np.int32), eye_array)
    points = np.concatenate(chunks)
    laser_ids = np.concatenate(which)
    step_ids = np.concatenate(made_by)
    has_color = all(c is not None for c in colors)
    rgb = np.concatenate([c for c in colors if c is not None]) if has_color else None

    keep = inside_roi(points, roi)
    level = platform_level(points[keep, 2], known=calibration.measured) if keep.any() else None
    if level is not None:
        keep &= points[:, 2] > level + PLATFORM_MARGIN_MM
    return ScanCloud(
        points[keep],
        rgb[keep] if rgb is not None else None,
        laser_ids[keep],
        level,
        step_ids[keep],
        eye_array,
    )


def inside_roi(points: np.ndarray, roi: Roi) -> np.ndarray:
    """Within the scan cylinder: around the axis and not far below or above
    the platform origin."""
    radius = np.hypot(points[:, 0], points[:, 1])
    z = points[:, 2]
    return (radius <= roi.diameter / 2.0) & (z >= -PLATFORM_SEARCH_MM) & (z <= roi.height)


def platform_level(z: np.ndarray, known: bool = False) -> float | None:
    """The height of the turntable surface: the densest thin slab where the
    surface can be, when it holds a real share of the points. ``known`` says
    a measured calibration already puts the surface at z = 0, so the search
    stays near zero; otherwise it starts at the bottom of the cloud."""
    if len(z) == 0:
        return None
    if known:
        low, span = -PLATFORM_KNOWN_BAND_MM, 2.0 * PLATFORM_KNOWN_BAND_MM
    else:
        low, span = float(np.percentile(z, 0.5)), PLATFORM_SEARCH_MM
    near = z[(z >= low) & (z <= low + span)]
    if len(near) == 0:
        return None
    edges = np.arange(low, low + span + PLATFORM_SLAB_MM, PLATFORM_SLAB_MM / 2.0)
    counts, _ = np.histogram(near, bins=edges)
    # Each slab is two half-width bins, so a level between bins still counts.
    slabs = counts[:-1] + counts[1:]
    best = int(np.argmax(slabs))
    if slabs[best] < PLATFORM_MIN_SHARE * len(z):
        return None
    in_slab = near[(near >= edges[best]) & (near < edges[best + 2])]
    return float(np.median(in_slab))
