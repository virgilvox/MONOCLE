"""Finding the plane an object stands on: a turntable top, a printed board, or
the table.

Two clues, both from the scan itself:

* **The axis.** Cameras circle the object, whether the object turns in front
  of a still camera or the camera walks around it, so the camera centers lie
  near a circle around the turntable axis. That needs a quarter turn or more;
  less and the fit is a line.
* **The support.** Along that axis, the support is a large layer of
  upward-facing surface with almost nothing under it. A box or a book has
  flat tops too, but their own sides sit under them. The bottom band of an
  object's walls has nothing under it either, but faces sideways: a 2.5 cm
  book's walls put 15% of its vertices within a voxel of its base.

"Under" means within the layer's own footprint around the axis. With Depth
Anything V2 depth a fused board is not flat: on the board fixtures it was a
layer 12 mm thick whose outer rim bent down below it (11% of the mesh, 15 to
21 cm from the axis), which a plain "nothing below" test rejects.

World units are the fusion's: about meters, since the object engine scales
depth so the object sits at 0.4 m.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

# The camera path must cover about a quarter turn: second to first singular
# value of the centered camera centers (0.21 for a 90 degree arc, 0.97 for a
# full circle).
MIN_ARC_SPREAD = 0.2
# And be near planar: third to second singular value.
MAX_PATH_THICKNESS = 0.25
# Cameras level with the object see a plate edge-on and cannot tell up from
# down: the camera plane must sit this far above the object, as a fraction of
# the circle's radius (about 5 degrees of elevation).
MIN_ELEVATION_RATIO = 0.09
MIN_PATH_FRAMES = 8
# Height histogram bin for finding layers: half a TSDF voxel.
LAYER_BIN_M = 0.002
# A layer spans the contiguous bins around its peak holding at least this
# fraction of the peak's count.
LAYER_GROW_FRACTION = 0.25
# The layer's top and bottom: these percentiles of its vertices' heights
# above the fitted plane.
LAYER_EDGE_PERCENTILE = 5.0
# Allowance under the layer's bottom before a vertex counts as under it: a
# voxel.
UNDER_TOLERANCE_M = 0.004
# At most this fraction of the mesh may lie under the layer within its
# footprint (fusion noise and depth error).
MAX_UNDER_FRACTION = 0.03
# The footprint: this percentile of the layer's distances from the axis.
FOOTPRINT_PERCENTILE = 90.0
# The support must hold at least this fraction of the vertices. A fused plate
# or board is most of the mesh (56 to 79% on the board fixtures); the bottom
# band of an object's own walls is a few percent.
MIN_SUPPORT_FRACTION = 0.1
# A fitted normal further than this from the camera-path axis is ignored.
MAX_REFINE_DEG = 10.0
# A vertex counts toward a support if its normal is within this of up.
MAX_FACING_DEG = 30.0


@dataclass(frozen=True)
class Axis:
    """The line the cameras circled: unit ``up`` toward the cameras' side,
    through ``point``, at ``radius`` from the cameras."""

    up: np.ndarray
    point: np.ndarray
    radius: float = 0.0

    def distance(self, points: np.ndarray) -> np.ndarray:
        """Distance of each point from the axis line."""
        offset = np.asarray(points, dtype=np.float64).reshape(-1, 3) - self.point
        return np.linalg.norm(offset - np.outer(offset @ self.up, self.up), axis=1)


@dataclass(frozen=True)
class Plane:
    """Points ``x`` with ``normal @ x == offset``; ``normal`` is a unit vector
    pointing up, away from the support. ``top`` is how far the support's own
    surface reaches above the plane: under a voxel for a clean plate, more
    for a warped one."""

    normal: np.ndarray
    offset: float
    support_fraction: float
    top: float = 0.0

    def height(self, points: np.ndarray) -> np.ndarray:
        """Signed distance above the plane."""
        return np.asarray(points, dtype=np.float64).reshape(-1, 3) @ self.normal - self.offset


def camera_centers(cfws: list[np.ndarray]) -> np.ndarray:
    """World positions of cameras given camera-from-world poses."""
    centers = [-np.asarray(c)[:3, :3].T @ np.asarray(c)[:3, 3] for c in cfws]
    return np.array(centers, dtype=np.float64).reshape(-1, 3)


def camera_path_axis(centers: np.ndarray, target: np.ndarray) -> Axis | None:
    """The axis the cameras circled, ``up`` pointing from ``target`` (the
    object) toward the cameras' side; None if the path is too short, too far
    from a plane, or level with the target."""
    centers = np.asarray(centers, dtype=np.float64).reshape(-1, 3)
    if len(centers) < MIN_PATH_FRAMES:
        return None
    middle = centers.mean(axis=0)
    centered = centers - middle
    _, spread, axes = np.linalg.svd(centered, full_matrices=False)
    if spread[0] <= 0 or spread[1] / spread[0] < MIN_ARC_SPREAD or spread[2] / spread[1] > MAX_PATH_THICKNESS:
        return None
    normal = axes[2]
    center = middle + _circle_center(centered @ axes[0], centered @ axes[1]) @ axes[:2]
    around = centers - center
    radius = float(np.median(np.linalg.norm(around - np.outer(around @ normal, normal), axis=1)))
    lift = float((middle - np.asarray(target, dtype=np.float64)) @ normal)
    if abs(lift) < MIN_ELEVATION_RATIO * radius:
        return None
    return Axis(up=normal if lift > 0 else -normal, point=center, radius=radius)


def find_support_plane(vertices: np.ndarray, normals: np.ndarray, axis: Axis) -> Plane | None:
    """The highest layer of upward-facing ``vertices`` that can be a
    support, or None.

    Layers are the peaks of a histogram of upward-facing vertices' heights,
    grown while the count holds up. Each is fitted with a plane and can be a
    support if it holds enough of the mesh and little lies under it within
    its footprint around the axis. The highest wins: a plate on a table is
    what the object stands on, and cutting at it takes the table too.
    """
    vertices = np.asarray(vertices, dtype=np.float64).reshape(-1, 3)
    normals = np.asarray(normals, dtype=np.float64).reshape(-1, 3)
    up = axis.up / np.linalg.norm(axis.up)
    count = len(vertices)
    if count == 0:
        return None
    facing = normals @ up > np.cos(np.radians(MAX_FACING_DEG)) * np.linalg.norm(normals, axis=1)
    upward = vertices[facing]
    if len(upward) < MIN_SUPPORT_FRACTION * count:
        return None
    heights = upward @ up
    start = heights.min()
    bins = np.floor((heights - start) / LAYER_BIN_M).astype(np.int64)
    histogram = np.bincount(bins)
    distance = axis.distance(vertices)

    best: Plane | None = None
    best_height = -np.inf
    for peak in _peaks(histogram):
        lo, hi = _grow(histogram, peak)
        members = upward[(bins >= lo) & (bins <= hi)]
        if len(members) < MIN_SUPPORT_FRACTION * count:
            continue
        normal, offset = _fit_plane(members, up)
        rel = members @ normal - offset
        bottom = -float(np.percentile(rel, LAYER_EDGE_PERCENTILE))
        top = float(np.percentile(rel, 100.0 - LAYER_EDGE_PERCENTILE))
        footprint = float(np.percentile(axis.distance(members), FOOTPRINT_PERCENTILE))
        under = (vertices @ normal - offset < -(max(bottom, 0.0) + UNDER_TOLERANCE_M)) & (distance <= footprint)
        if under.sum() > MAX_UNDER_FRACTION * count:
            continue
        height = float(members.mean(axis=0) @ up)
        if height > best_height:
            best_height = height
            best = Plane(normal=normal, offset=offset, support_fraction=len(members) / count, top=max(top, 0.0))
    return best


def _peaks(histogram: np.ndarray) -> np.ndarray:
    """Bins at least as full as both neighbours, fullest first."""
    padded = np.concatenate(([-1], histogram, [-1]))
    peak = (histogram > 0) & (histogram >= padded[:-2]) & (histogram >= padded[2:])
    found = np.flatnonzero(peak)
    return found[np.argsort(-histogram[found], kind="stable")]


def _grow(histogram: np.ndarray, peak: int) -> tuple[int, int]:
    """The contiguous bins around ``peak`` holding enough of its count."""
    floor = LAYER_GROW_FRACTION * histogram[peak]
    lo = hi = peak
    while lo > 0 and histogram[lo - 1] >= floor:
        lo -= 1
    while hi < len(histogram) - 1 and histogram[hi + 1] >= floor:
        hi += 1
    return lo, hi


def _fit_plane(points: np.ndarray, up: np.ndarray) -> tuple[np.ndarray, float]:
    """A least-squares plane through ``points``, keeping ``up`` as its normal
    when the fit disagrees with it by more than :data:`MAX_REFINE_DEG`."""
    middle = points.mean(axis=0)
    _, _, axes = np.linalg.svd(points - middle, full_matrices=False)
    normal = axes[2] if axes[2] @ up > 0 else -axes[2]
    if np.degrees(np.arccos(np.clip(normal @ up, -1.0, 1.0))) > MAX_REFINE_DEG:
        normal = up
    return normal, float(middle @ normal)


def _circle_center(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Least-squares center of points near a circle (or an arc of one)."""
    design = np.column_stack((2.0 * x, 2.0 * y, np.ones_like(x)))
    solution, *_ = np.linalg.lstsq(design, x * x + y * y, rcond=None)
    return solution[:2]
