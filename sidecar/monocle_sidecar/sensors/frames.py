"""What a depth sensor hands out, and the pinhole it measures with."""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class EncodedImage:
    """A colour image as a file holds it (JPEG or PNG), and its size."""

    data: bytes
    width: int
    height: int


@dataclass(frozen=True)
class DepthFrame:
    """One depth image as the sensor delivered it."""

    depth_mm: np.ndarray  # (H, W) uint16 millimetres, 0 = no reading
    device_time_us: int  # the sensor's own clock
    host_time_s: float  # wall clock (time.time()) when the frame was read: the
    # clock the app stamps color frames with, so the two can be paired
    index: int
    # The colour image registered to this depth (seen from the depth camera),
    # when the sensor has one: a replayed recording does, OpenNI2 sensors do not.
    colour: EncodedImage | None = None

    @property
    def depth_m(self) -> np.ndarray:
        return self.depth_mm.astype(np.float32) * np.float32(0.001)

    @property
    def valid_share(self) -> float:
        """The share of pixels that hold a reading."""
        return float(np.count_nonzero(self.depth_mm)) / max(self.depth_mm.size, 1)


def pinhole_from_fov(width: int, height: int, hfov_rad: float, vfov_rad: float) -> np.ndarray:
    """A 3x3 pinhole from the fields of view a sensor reports, principal point
    at the image centre (OpenNI's own depth-to-world conversion assumes the
    same)."""
    if not (0 < hfov_rad < math.pi and 0 < vfov_rad < math.pi):
        raise ValueError(f"field of view out of range: {hfov_rad}, {vfov_rad}")
    fx = (width / 2.0) / math.tan(hfov_rad / 2.0)
    fy = (height / 2.0) / math.tan(vfov_rad / 2.0)
    return np.array([[fx, 0.0, width / 2.0], [0.0, fy, height / 2.0], [0.0, 0.0, 1.0]])
