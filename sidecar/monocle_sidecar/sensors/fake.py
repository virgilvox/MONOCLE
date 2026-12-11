"""A stand-in depth sensor for tests, screenshots, and work without hardware.

It renders a small scene analytically (no Open3D): a tabletop plane, a back
wall, and a sphere circling slowly as on a turntable. It then degrades the
depth the way an Astra-class structured-light sensor does: no reading nearer
than 0.6 m or past 8 m, noise growing with the square of distance, millimetre
steps, and holes along depth edges. Same interface as
:class:`~monocle_sidecar.sensors.openni2.DepthStream`.
"""

from __future__ import annotations

import math
import time

import numpy as np

from .frames import DepthFrame, pinhole_from_fov

# The Astra Pro's measured fields of view at 640x480, in radians.
ASTRA_HFOV = 1.0226
ASTRA_VFOV = 0.7966
MIN_RANGE_M = 0.6
MAX_RANGE_M = 8.0
# Axial noise sigma = NOISE_K * z^2 (z in metres), about 1.5 mm at 0.75 m.
NOISE_K = 0.0027
FPS = 30.0


class FakeDepthStream:
    """Synthetic depth frames, paced at ``fps`` unless ``paced`` is False."""

    name = "Simulated depth sensor"
    uri = "fake://depth"

    def __init__(
        self,
        width: int = 640,
        height: int = 480,
        fps: float = FPS,
        paced: bool = True,
        seed: int = 0,
        turn_deg_per_s: float = 20.0,
    ) -> None:
        self.width, self.height = width, height
        self.k = pinhole_from_fov(width, height, ASTRA_HFOV, ASTRA_VFOV)
        self._fps = fps
        self._paced = paced
        self._rng = np.random.default_rng(seed)
        self._turn = math.radians(turn_deg_per_s)
        self._index = 0
        self._start = time.time()
        self._last = 0.0
        # Unit ray directions per pixel, z = 1.
        u, v = np.meshgrid(np.arange(width) + 0.5, np.arange(height) + 0.5)
        self._dx = (u - self.k[0, 2]) / self.k[0, 0]
        self._dy = (v - self.k[1, 2]) / self.k[1, 1]

    def read(self, timeout_ms: int = 2000) -> DepthFrame:
        if self._paced:
            wait = self._last + 1.0 / self._fps - time.time()
            if wait > 0:
                time.sleep(wait)
        now = time.time()
        self._last = now
        t = self._index / self._fps
        depth_mm = self.render(t)
        frame = DepthFrame(depth_mm, int(t * 1e6), now, self._index)
        self._index += 1
        return frame

    def render(self, t: float) -> np.ndarray:
        """Depth in millimetres at scene time ``t`` seconds."""
        z = self._exact(t)
        z = z + self._rng.normal(0.0, 1.0, z.shape) * NOISE_K * z * z
        z = np.where((z >= MIN_RANGE_M) & (z <= MAX_RANGE_M), z, 0.0)
        mm = np.round(z * 1000.0).astype(np.uint16)
        return _drop_edges(mm)

    def close(self) -> None:
        pass

    def __enter__(self) -> FakeDepthStream:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _exact(self, t: float) -> np.ndarray:
        dx, dy = self._dx, self._dy
        # Back wall at 2.5 m.
        z = np.full(dx.shape, 2.5)
        # Table top: the plane y = 0.25 m (camera y points down), in front of the wall.
        with np.errstate(divide="ignore", invalid="ignore"):
            z_table = np.where(dy > 1e-6, 0.25 / dy, np.inf)
        z = np.where((z_table > 0) & (z_table < z), z_table, z)
        # A 9 cm sphere circling 6 cm around a point 0.8 m out, resting near the table.
        angle = self._turn * t
        centre = np.array([0.06 * math.cos(angle), 0.16, 0.8 + 0.06 * math.sin(angle)])
        radius = 0.09
        a = dx * dx + dy * dy + 1.0
        b = -2.0 * (dx * centre[0] + dy * centre[1] + centre[2])
        c = float(centre @ centre) - radius * radius
        disc = b * b - 4 * a * c
        hit = disc > 0
        z_sphere = np.where(hit, (-b - np.sqrt(np.where(hit, disc, 0.0))) / (2 * a), np.inf)
        return np.where((z_sphere > 0) & (z_sphere < z), z_sphere, z)


def _drop_edges(mm: np.ndarray, jump_mm: int = 40) -> np.ndarray:
    """Zero pixels beside a depth jump, as structured light loses them."""
    depth = mm.astype(np.int32)
    edge = np.zeros(depth.shape, dtype=bool)
    edge[:, 1:] |= np.abs(np.diff(depth, axis=1)) > jump_mm
    edge[1:, :] |= np.abs(np.diff(depth, axis=0)) > jump_mm
    out = mm.copy()
    out[edge] = 0
    return out
