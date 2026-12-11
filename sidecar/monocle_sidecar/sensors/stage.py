"""Writing a depth sensor's depth beside a staged color frame.

The app stages color frames from the renderer's camera; for each one it asks
for the depth read at the same moment. That depth is put into the color
camera's pixels (:mod:`.registration`) and written as ``depth_NNNNN.png``.
The first one also writes ``intrinsics.json`` and ``rgbd.json``, which turn
the capture folder into an RGB-D session the scan engine fuses with no model.

Every color frame gets a depth file, even an empty one when no depth frame
was close enough in time: the engine skips a frame it cannot place, but a
missing file would stop the whole scan.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import numpy as np

from ..errors import DeviceUnavailable, InvalidParams
from ..rgbd.session import META_FILE, depth_name, write_session_meta
from .feed import DepthFeed
from .registration import Registration, nominal_astra_pro, same_camera

# A color frame pairs with the depth frame read within this of it. Wider than
# half a frame because the two cameras' latencies are not measured yet.
MAX_PAIR_GAP_S = 0.05
# How long to wait for a depth frame read after the color frame.
PAIR_WAIT_S = 0.2
# A still view (the turntable stopped) is the per-pixel median of this many frames.
STILL_FRAMES = 9


def registration_for(meta: dict[str, Any]) -> Registration:
    """The registration for the streaming sensor."""
    width, height = int(meta["width"]), int(meta["height"])
    if str(meta.get("uri", "")).startswith("fake:"):
        # The simulation renders one camera, so its depth is the color's.
        return same_camera(np.asarray(meta["k"], dtype=np.float64), (width, height))
    return nominal_astra_pro()


def stage_depth(params: dict[str, Any], feed: DepthFeed | None) -> dict[str, Any]:
    """Write the depth for color frame ``index``; returns what was written."""
    try:
        frames_dir = Path(params["framesDir"])
        index = int(params["index"])
        capture_time = float(params["captureTime"])
        width, height = int(params["colorWidth"]), int(params["colorHeight"])
    except (KeyError, TypeError, ValueError) as error:
        raise InvalidParams(f"depthStage needs framesDir, index, captureTime, colorWidth, colorHeight: {error}") from error
    if index < 0 or width <= 0 or height <= 0:
        raise InvalidParams("depthStage index and color size must be positive")
    if not frames_dir.is_dir():
        raise InvalidParams(f"depthStage framesDir {frames_dir} does not exist")
    if feed is None or feed.ended or feed.meta is None:
        raise DeviceUnavailable("The depth sensor is not streaming. Start its preview, then scan again.")

    meta = feed.meta
    gap_s: float | None = None
    if params.get("still"):
        depth = feed.still_median(after_s=capture_time, count=STILL_FRAMES)
        gap_s = 0.0
    else:
        frame = feed.nearest(capture_time, MAX_PAIR_GAP_S, wait_s=PAIR_WAIT_S)
        if frame is not None:
            depth = frame.depth_mm
            gap_s = frame.host_time_s - capture_time
        else:
            depth = np.zeros((int(meta["height"]), int(meta["width"])), dtype=np.uint16)

    registration = registration_for(meta)
    try:
        registered = registration.apply(depth, np.asarray(meta["k"], dtype=np.float64), width, height)
    except ValueError as error:
        raise InvalidParams(str(error)) from error

    from PIL import Image

    # Written under another name, then renamed, so a reader never sees half a file.
    partial = frames_dir / f".{depth_name(index)}.part"
    Image.fromarray(registered).save(partial, format="PNG")
    os.replace(partial, frames_dir / depth_name(index))
    if not (frames_dir / META_FILE).exists():
        write_session_meta(
            frames_dir,
            registration.k_for(width, height),
            width,
            height,
            {
                "source": "simulated" if str(meta.get("uri", "")).startswith("fake:") else "openni2",
                "sensor": str(meta.get("name", "depth sensor")),
                "registration": registration.describe(),
            },
        )
    return {
        "index": index,
        "validShare": round(float(np.count_nonzero(registered)) / registered.size, 4),
        "gapMs": None if gap_s is None else round(gap_s * 1000.0, 1),
    }
