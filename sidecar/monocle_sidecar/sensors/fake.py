"""A stand-in depth sensor for tests, screenshots, and work without hardware.

It renders a small scene analytically (no Open3D): a tabletop plane, a back
wall, and a sphere circling slowly as on a turntable; or, with
``scene="turntable"``, a Ciclop-sized turntable whose object turns to the
angle :meth:`FakeDepthStream.set_angle` gives (:mod:`.fake_turntable`). It then degrades the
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

SCENES = ("orbit", "turntable")

# The Astra Pro's measured fields of view at 640x480, in radians.
ASTRA_HFOV = 1.0226
ASTRA_VFOV = 0.7966
MIN_RANGE_M = 0.6
MAX_RANGE_M = 8.0
# Axial noise sigma = NOISE_K * z^2 (z in metres), about 1.5 mm at 0.75 m.
NOISE_K = 0.0027
FPS = 30.0
# The noise is drawn once into a bank a little larger than a frame; each frame
# reads it through a randomly placed window, which costs nothing per frame.
NOISE_BANK_MARGIN = (61, 67)


class FakeDepthStream:
    """Synthetic depth frames, paced at ``fps`` unless ``paced`` is False.

    Paced streams keep to a fixed schedule. When the reader falls behind,
    the frames that were due meanwhile are skipped and their numbers left
    out, as a real sensor drops frames nobody read in time.
    """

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
        scene: str = "orbit",
    ) -> None:
        if scene not in SCENES:
            raise ValueError(f"scene must be one of {', '.join(SCENES)}, got {scene!r}")
        self.width, self.height = width, height
        self.k = pinhole_from_fov(width, height, ASTRA_HFOV, ASTRA_VFOV)
        self._fps = fps
        self._paced = paced
        self._rng = np.random.default_rng(seed)
        self._turn = math.radians(turn_deg_per_s)
        self._index = 0
        self._start: float | None = None
        # Unit ray directions per pixel, z = 1.
        u, v = np.meshgrid(np.arange(width) + 0.5, np.arange(height) + 0.5)
        self._dx = (u - self.k[0, 2]) / self.k[0, 0]
        self._dy = (v - self.k[1, 2]) / self.k[1, 1]
        self._ray_len2 = self._dx * self._dx + self._dy * self._dy + 1.0
        self._background = _static_scene(self._dy)
        self._degrees = 0.0
        self._turntable = None
        if scene == "turntable":
            from .fake_turntable import TurntableScene

            self._turntable = TurntableScene(self._dx, self._dy)
        rows, cols = NOISE_BANK_MARGIN
        self._noise = self._rng.standard_normal((height + rows, width + cols))

    def read(self, timeout_ms: int = 2000) -> DepthFrame:
        if self._paced:
            self._keep_schedule()
        now = time.time()
        t = self._index / self._fps
        depth_mm = self.render(t)
        frame = DepthFrame(depth_mm, int(t * 1e6), now, self._index)
        self._index += 1
        return frame

    def render(self, t: float) -> np.ndarray:
        """Depth in millimetres at scene time ``t`` seconds."""
        z = self._exact(t)
        rows, cols = self._noise.shape
        top = int(self._rng.integers(0, rows - self.height + 1))
        left = int(self._rng.integers(0, cols - self.width + 1))
        noise = self._noise[top : top + self.height, left : left + self.width]
        z = z + noise * (NOISE_K * z * z)
        z = np.where((z >= MIN_RANGE_M) & (z <= MAX_RANGE_M), z, 0.0)
        mm = np.round(z * 1000.0).astype(np.uint16)
        return _drop_edges(mm)

    def set_angle(self, degrees: float) -> None:
        """Turn the turntable scene's object to ``degrees``; other scenes ignore it."""
        self._degrees = float(degrees)

    def close(self) -> None:
        pass

    def __enter__(self) -> FakeDepthStream:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _keep_schedule(self) -> None:
        now = time.time()
        if self._start is None:
            self._start = now - self._index / self._fps
        due = self._start + self._index / self._fps
        if now < due:
            time.sleep(due - now)
        else:
            self._index = max(self._index, int((now - self._start) * self._fps))

    def _exact(self, t: float) -> np.ndarray:
        if self._turntable is not None:
            return self._turntable.depth(self._degrees)
        z = self._background.copy()
        # A 9 cm sphere circling 6 cm around a point 0.8 m out, resting near the table.
        angle = self._turn * t
        centre = np.array([0.06 * math.cos(angle), 0.16, 0.8 + 0.06 * math.sin(angle)])
        radius = 0.09
        # Ray-cast only the pixels the sphere can cover.
        rows, cols = self._covered(centre, radius)
        dx, dy, a = self._dx[rows, cols], self._dy[rows, cols], self._ray_len2[rows, cols]
        b = -2.0 * (dx * centre[0] + dy * centre[1] + centre[2])
        c = float(centre @ centre) - radius * radius
        disc = b * b - 4 * a * c
        hit = disc > 0
        z_sphere = np.where(hit, (-b - np.sqrt(np.where(hit, disc, 0.0))) / (2 * a), np.inf)
        behind = z[rows, cols]
        z[rows, cols] = np.where((z_sphere > 0) & (z_sphere < behind), z_sphere, behind)
        return z

    def _covered(self, centre: np.ndarray, radius: float) -> tuple[slice, slice]:
        """The image rows and columns a sphere in front of the camera can cover.

        x/z and y/z are monotonic along each axis of the sphere's bounding box,
        so the box's corners bound its projection.
        """
        x, y, z = (float(v) for v in centre)
        depths = (z - radius, z + radius)
        fx, fy, cx, cy = self.k[0, 0], self.k[1, 1], self.k[0, 2], self.k[1, 2]
        us = [cx + fx * (x + s * radius) / d - 0.5 for s in (-1, 1) for d in depths]
        vs = [cy + fy * (y + s * radius) / d - 0.5 for s in (-1, 1) for d in depths]
        u0, u1 = max(0, math.floor(min(us)) - 1), min(self.width, math.ceil(max(us)) + 2)
        v0, v1 = max(0, math.floor(min(vs)) - 1), min(self.height, math.ceil(max(vs)) + 2)
        return slice(v0, max(v0, v1)), slice(u0, max(u0, u1))


def _static_scene(dy: np.ndarray) -> np.ndarray:
    """Depth of the parts that never move: a back wall at 2.5 m, and the table
    top, the plane y = 0.25 m (camera y points down), in front of it."""
    z = np.full(dy.shape, 2.5)
    with np.errstate(divide="ignore", invalid="ignore"):
        z_table = np.where(dy > 1e-6, 0.25 / dy, np.inf)
    return np.where((z_table > 0) & (z_table < z), z_table, z)


def _drop_edges(mm: np.ndarray, jump_mm: int = 40) -> np.ndarray:
    """Zero pixels beside a depth jump, as structured light loses them."""
    depth = mm.astype(np.int32)
    edge = np.zeros(depth.shape, dtype=bool)
    edge[:, 1:] |= np.abs(np.diff(depth, axis=1)) > jump_mm
    edge[1:, :] |= np.abs(np.diff(depth, axis=0)) > jump_mm
    out = mm.copy()
    out[edge] = 0
    return out
