"""The posed depth frame that every fusion strategy consumes.

A depth backend produces these; a fusion strategy (TSDF, point-map merge)
integrates them. Numpy is imported at module top because this module only ever
loads on the reconstruct path, where numpy is already present.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass
class PosedDepthFrame:
    """One depth frame with everything needed to place it in world space.

    Attributes:
        depth: (H, W) float32 metric depth in meters. A value of 0 means the
            pixel has no valid depth and is ignored during integration.
        intrinsics: pinhole intrinsics in pixels with keys fx, fy, cx, cy,
            width, height.
        pose: (4, 4) float64 camera-from-world (world->camera) matrix. This is
            the extrinsic Open3D's TSDF integrate expects.
        color: (H, W, 3) uint8 RGB aligned to depth, or None for depth-only.
    """

    depth: np.ndarray
    intrinsics: dict
    pose: np.ndarray
    color: np.ndarray | None = None


# Open3D's TSDF integrates in OpenCV camera axes (x right, y down, z forward), so
# every fused mesh comes out with y pointing down. The viewer, glTF, and the
# single-view snapshot are y up. A 180 degree turn about x maps one onto the
# other; it is a rotation, not a mirror, so triangle winding and normals stay
# outward.
VIEWER_FROM_OPENCV = np.diag([1.0, -1.0, -1.0])


def to_viewer_frame(vertices: np.ndarray) -> np.ndarray:
    """Vertices from the fusion (OpenCV) frame to the y-up export frame."""
    return np.asarray(vertices, dtype=np.float64) @ VIEWER_FROM_OPENCV.T

