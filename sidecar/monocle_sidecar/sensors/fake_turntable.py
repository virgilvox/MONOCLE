"""The simulated sensor's turntable: a depth camera facing a Ciclop-sized
platform, with an object that turns to whatever angle it is told.

It lets the depth turntable scan (docs/FUSION-PLAN.md, phase 3) run end to
end without hardware: the app tells the relay each stop's angle, the relay
tells the sensor helper, and the frames that follow show the object turned.

The object is a box with a flat front face (14 cm tall, 12 cm wide), which
the calibration sweep takes as its board, and a ball on top off the axis, so
a scan fused at the wrong angles would come out visibly wrong. The camera
stands 0.77 m from the platform, looking down at it by 20 degrees.

Geometry is in the camera frame (x right, y down, z forward), metres. The
platform frame has its origin at the platform's centre on its top surface,
``h`` up the turntable axis, ``a`` to the camera's right and ``b`` away from
the camera; the object turns about ``h``, anticlockwise seen from above for a
positive angle.
"""

from __future__ import annotations

import math

import numpy as np

PITCH = math.radians(20.0)
# The platform's centre, top surface, in the camera frame.
CENTRE = np.array([0.0, 0.13, 0.76])
PLATFORM_RADIUS = 0.1
# The table the scanner stands on, this far below the platform's top.
TABLE_DROP = 0.06
WALL_Z = 1.8
# Box centre and half sizes, platform frame (a, h, b): its front face is at
# b = -0.02, facing the camera at angle 0.
BOX_CENTRE = np.array([0.0, 0.06, 0.0])
BOX_HALF = np.array([0.06, 0.06, 0.02])
BALL_CENTRE = np.array([0.03, 0.15, 0.01])
BALL_RADIUS = 0.035

# The platform frame's axes in the camera frame.
A_AXIS = np.array([1.0, 0.0, 0.0])
UP = np.array([0.0, -math.cos(PITCH), -math.sin(PITCH)])
B_AXIS = np.array([0.0, -math.sin(PITCH), math.cos(PITCH)])


class TurntableScene:
    """Exact depth (metres along the camera axis, inf where nothing) per angle."""

    def __init__(self, dx: np.ndarray, dy: np.ndarray) -> None:
        # Rays with z = 1, so a hit's ray parameter is its depth.
        d = np.stack([dx, dy, np.ones_like(dx)], axis=-1)
        self._d = np.stack([d @ A_AXIS, d @ UP, d @ B_AXIS], axis=-1)
        self._o = -np.array([CENTRE @ A_AXIS, CENTRE @ UP, CENTRE @ B_AXIS])
        self._static = self._static_depth(d)
        self._cache: tuple[float, np.ndarray] | None = None

    def depth(self, degrees: float) -> np.ndarray:
        if self._cache is not None and self._cache[0] == degrees:
            return self._cache[1]
        # The object turned by +theta is the still object seen by rays turned by -theta.
        theta = math.radians(degrees)
        o = _turn(self._o, -theta)
        d = _turn(self._d, -theta)
        z = np.minimum(self._static, _box_hits(o, d))
        z = np.minimum(z, _ball_hits(o, d))
        self._cache = (degrees, z)
        return z

    def _static_depth(self, d: np.ndarray) -> np.ndarray:
        o, dp = self._o, self._d
        z = np.full(d.shape[:2], WALL_Z)
        with np.errstate(divide="ignore", invalid="ignore"):
            # The platform's top disc, h = 0.
            t = -o[1] / dp[..., 1]
            a = o[0] + t * dp[..., 0]
            b = o[2] + t * dp[..., 2]
            on_disc = (t > 0) & (a * a + b * b <= PLATFORM_RADIUS**2)
            z = np.where(on_disc & (t < z), t, z)
            # The table, h = -TABLE_DROP.
            t = (-TABLE_DROP - o[1]) / dp[..., 1]
            z = np.where((t > 0) & (t < z), t, z)
        return z


def _turn(v: np.ndarray, theta: float) -> np.ndarray:
    """Turn (a, h, b) vectors about h by ``theta``, anticlockwise from above."""
    c, s = math.cos(theta), math.sin(theta)
    a, h, b = v[..., 0], v[..., 1], v[..., 2]
    # Seen from above (looking down -h) with b away from the camera, turning
    # a towards -b is anticlockwise.
    return np.stack([c * a + s * b, h, -s * a + c * b], axis=-1)


def _box_hits(o: np.ndarray, d: np.ndarray) -> np.ndarray:
    lo = BOX_CENTRE - BOX_HALF
    hi = BOX_CENTRE + BOX_HALF
    with np.errstate(divide="ignore", invalid="ignore"):
        t1 = (lo - o) / d
        t2 = (hi - o) / d
    near = np.nanmax(np.minimum(t1, t2), axis=-1)
    far = np.nanmin(np.maximum(t1, t2), axis=-1)
    hit = (far >= near) & (near > 0)
    return np.where(hit, near, np.inf)


def _ball_hits(o: np.ndarray, d: np.ndarray) -> np.ndarray:
    oc = o - BALL_CENTRE
    a = np.einsum("...i,...i->...", d, d)
    b = 2.0 * np.einsum("...i,...i->...", d, oc)
    c = float(oc @ oc) - BALL_RADIUS**2
    disc = b * b - 4.0 * a * c
    hit = disc > 0
    t = (-b - np.sqrt(np.where(hit, disc, 0.0))) / (2.0 * a)
    return np.where(hit & (t > 0), t, np.inf)
