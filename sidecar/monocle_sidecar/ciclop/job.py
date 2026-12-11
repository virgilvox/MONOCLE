"""The ``ciclopCalibrate`` method: read its params, run the chosen method on
the staged session, answer with the calibration's JSON for the app to keep.

    {framesDir, method: "chessboard" | "empty-platform",
     calibration?: <the current one, else a stock Ciclop's>,
     pattern?: {columns?, rows?, square?, originHeight}}

A chessboard calibration needs ``pattern.originHeight`` above 0; the other
pattern fields default to the Horus pattern.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable

from ..errors import InvalidParams, TooFewFrames
from .calibrate import Pattern, calibrate_chessboard, calibrate_empty_platform
from .calibration import from_json, nominal, to_json
from .steps import list_steps, read_step
from .sweep_checks import require_origin_height

METHODS = ("chessboard", "empty-platform")


def run_calibration(
    params: dict[str, Any],
    notify: Callable[[str, dict[str, Any]], None],
    should_cancel: Callable[[], bool],
) -> dict[str, Any]:
    method = params.get("method")
    if method not in METHODS:
        raise InvalidParams(f"ciclopCalibrate method must be one of {', '.join(METHODS)}")
    # Checked first, so a pattern that cannot work is refused before any
    # image is read.
    pattern = read_pattern(params.get("pattern")) if method == "chessboard" else None
    frames_dir = Path(params["framesDir"])
    steps = list_steps(frames_dir)
    if not steps:
        raise TooFewFrames("nothing was staged to calibrate from")
    first = read_step(steps[0])
    raw = params.get("calibration")
    base = from_json(raw) if raw is not None else nominal(first.width, first.height)

    def progress(ratio: float, message: str) -> None:
        if should_cancel():
            from ..backends.base import Cancelled

            raise Cancelled()
        notify("progress", {"stage": "calibrate", "ratio": ratio, "message": message})

    if pattern is not None:
        result = calibrate_chessboard(frames_dir, base, pattern, progress)
    else:
        result = calibrate_empty_platform(frames_dir, base)
        progress(1.0, "calibrated")
    return to_json(result)


def read_pattern(raw: Any) -> Pattern:
    """The printed pattern's settings. ``originHeight`` has no default: a
    missing or zero value is refused with how to measure it."""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise InvalidParams("pattern must be an object")
    default = Pattern()

    def count(key: str, fallback: int) -> int:
        value = raw.get(key, fallback)
        if not isinstance(value, int) or isinstance(value, bool) or not 3 <= value <= 30:
            raise InvalidParams(f"pattern.{key} must be a whole number from 3 to 30")
        return value

    def length(key: str, fallback: float, minimum: float) -> float:
        value = raw.get(key, fallback)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not minimum <= value <= 200:
            raise InvalidParams(f"pattern.{key} must be a length in millimeters")
        return float(value)

    columns = count("columns", default.columns)
    rows = count("rows", default.rows)
    square = length("square", default.square, 1.0)
    origin_height = length("originHeight", 0.0, 0.0)
    require_origin_height(origin_height)
    return Pattern(columns=columns, rows=rows, square=square, origin_height=origin_height)
