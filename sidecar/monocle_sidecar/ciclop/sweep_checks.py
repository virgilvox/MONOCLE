"""What a chessboard sweep must show before its calibration is kept.

Each check either passes, returns a warning for the report, or raises a
user-facing error that says what to fix. A calibration that fails one of them
would otherwise be stored and quietly spoil every later scan.
"""

from __future__ import annotations

import numpy as np

from ..errors import EmptyResult, InvalidParams

# The pattern's bottom-left corner sweeps an arc about the axis. On a stock
# Ciclop with the Horus pattern it sits about 65 mm from the axis and turns
# through well over 90 degrees, a chord past 90 mm. A corner that moved less
# than this (mm) means the platform did not turn (motor unpowered, a jammed
# platform), and the circle fit through it would be noise.
MIN_SWEEP_MM = 20.0
# A circle tighter than this (mm) puts the corner on the axis, where its
# motion cannot fix the axis direction.
MIN_CIRCLE_RADIUS_MM = 10.0
# Turn rate, in degrees turned per degree asked. A scan trusts the asked
# angle and stores only the direction, so a rate off by r smears a full turn
# by 360 * r degrees. A good sweep measures it within about 2 percent; past 5
# percent the scan is visibly soft, so the result carries a warning; past 10
# percent (36 degrees of smear) the firmware's steps-per-degree is wrong and
# no scan made with it is usable, so calibration fails.
TURN_RATE_WARNING = 0.05
TURN_RATE_LIMIT = 0.10


def require_origin_height(height: float) -> None:
    """Refuse a sweep whose pattern height above the platform was not entered:
    at 0 the platform origin lands that far too high and every later scan
    loses its base."""
    if not height > 0:
        raise InvalidParams(
            "Bottom corners up is not set. Measure from the platform surface up to the lowest row of "
            "inner corners (where the bottom row of black squares meets the row above it), in "
            "millimeters, and enter it before calibrating."
        )


def require_sweep(track: np.ndarray) -> None:
    """Fail when the pattern's corner (``track``, one position per pose)
    barely moved: the platform did not turn, and any axis fitted through the
    poses would be noise."""
    pts = np.asarray(track, dtype=np.float64).reshape(-1, 3)
    offsets = pts[:, None, :] - pts[None, :, :]
    sweep = float(np.sqrt((offsets**2).sum(axis=-1)).max()) if len(pts) else 0.0
    if sweep < MIN_SWEEP_MM:
        raise EmptyResult(
            f"the pattern moved only {sweep:.0f} mm across the sweep, so the turntable did not turn. "
            "Check the motor has power and the platform turns freely, then calibrate again."
        )


def require_circle(radius: float) -> None:
    """Fail when the corner's circle about the axis is too tight to fix it."""
    if radius < MIN_CIRCLE_RADIUS_MM:
        raise EmptyResult(
            f"the pattern's corner turned on a circle only {radius:.0f} mm from the axis, too close to "
            "fix it. Stand the pattern across the middle of the platform, facing the camera, and "
            "calibrate again."
        )


def check_turn_rate(slope: float) -> str | None:
    """A warning when the platform turned a little off the angle asked.
    Raises when it is far off (see TURN_RATE_LIMIT)."""
    error = abs(abs(slope) - 1.0)
    if error > TURN_RATE_LIMIT:
        raise EmptyResult(
            f"the platform turned {abs(slope):.2f} degrees for each degree asked, so every scan would "
            "be smeared. Check the firmware's steps per degree and the motor's microstepping, then "
            "calibrate again."
        )
    if error > TURN_RATE_WARNING:
        return f"The platform turned {abs(slope):.2f} degrees per degree asked; check the firmware's steps per degree."
    return None
