"""Isolating the object in a fused mesh: crop to the axis, cut the support.

Both steps need the axis the cameras circled (:mod:`.support_plane`). A
capture whose camera path does not circle the object (a short arc, a
hand-held wander) gets neither, and its mesh passes through unchanged.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from .crop import crop_to_axis
from .plate_cut import cut_support
from .support_plane import Axis, Plane, camera_centers, camera_path_axis


@dataclass(frozen=True)
class Isolation:
    """What :func:`isolate_object` found; None where a step did not run."""

    axis: Axis | None = None
    crop_radius: float | None = None
    support: Plane | None = None

    def summary(self) -> dict[str, Any]:
        """JSON-ready, for stage metadata."""
        return {
            "axis": None if self.axis is None else {"up": self.axis.up.tolist(), "point": self.axis.point.tolist()},
            "cropRadius": self.crop_radius,
            "support": None
            if self.support is None
            else {"normal": self.support.normal.tolist(), "offset": self.support.offset, "top": self.support.top},
        }


def isolate_object(mesh: Any, cfws: list[np.ndarray]) -> Isolation:
    """Crop an Open3D mesh to the camera axis and cut its support, in place.

    Args:
        mesh: an ``open3d.geometry.TriangleMesh`` in the fusion frame.
        cfws: camera-from-world poses of the placed frames, same frame.
    """
    vertices = np.asarray(mesh.vertices, dtype=np.float64)
    if len(vertices) == 0:
        return Isolation()
    axis = camera_path_axis(camera_centers(cfws), target=np.median(vertices, axis=0))
    if axis is None:
        return Isolation()
    radius = crop_to_axis(mesh, axis)
    return Isolation(axis=axis, crop_radius=radius, support=cut_support(mesh, axis))
