"""The sidecar's depth sensor jobs: what is connected, and a live stream.

``depthSensors`` answers whether the OpenNI2 runtime is built and which
sensors are plugged in, by asking a short-lived helper (the sidecar never
loads OpenNI2 itself). ``depthStream`` starts the helper for one sensor and
sends ``depthPreview`` notes, a small depth image and its range, until the
app cancels. The running feed is kept as the one active feed so later
requests (staging depth beside a color frame) read from it.
"""

from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import threading
import time
from typing import Any

import numpy as np

from ..errors import DeviceUnavailable, InvalidParams, MissingComponent
from .feed import PACKAGE_ROOT, DepthFeed, FeedError
from .frames import DepthFrame
from .openni2 import library_dir, library_file

SENSORS = ("openni2", "fake")
PREVIEW_HZ = 5.0
# 640x480 becomes 160x120: enough to frame the object, small enough to stream.
PREVIEW_STEP = 4
PREVIEW_NOTE = "depthPreview"
LIST_TIMEOUT_S = 10.0

_active: DepthFeed | None = None
_active_lock = threading.Lock()


def active_feed() -> DepthFeed | None:
    with _active_lock:
        return _active


def sensors_status(python: str | None = None) -> dict[str, Any]:
    """``{"runtime": "ready" | "not-built", "sensors": [...]}``."""
    if not library_file(library_dir()).exists():
        return {"runtime": "not-built", "sensors": []}
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(PACKAGE_ROOT), env.get("PYTHONPATH")]))
    try:
        done = subprocess.run(
            [python or sys.executable, "-m", "monocle_sidecar.sensors.serve", "--list"],
            capture_output=True,
            timeout=LIST_TIMEOUT_S,
            env=env,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {"runtime": "ready", "sensors": [], "error": "Listing depth sensors timed out."}
    lines = [line for line in done.stdout.decode(errors="replace").splitlines() if line.startswith("{")]
    answer = json.loads(lines[-1]) if lines else {"error": "The sensor helper gave no answer."}
    if "error" in answer:
        return {"runtime": "ready", "sensors": [], "error": str(answer["error"])}
    return {"runtime": "ready", "sensors": answer.get("sensors", [])}


def run_depth_stream(params: dict[str, Any], notify: Any, should_cancel: Any) -> dict[str, Any]:
    """Stream previews from one sensor until cancelled."""
    global _active
    sensor = params.get("sensor", "openni2")
    if sensor not in SENSORS:
        raise InvalidParams(f"sensor must be one of {', '.join(SENSORS)}, got {sensor!r}")
    if sensor == "openni2" and not library_file(library_dir()).exists():
        raise MissingComponent("Depth camera support is not built. Run sidecar/native/openni2/build.sh.")
    job_id = params.get("jobId")
    feed = DepthFeed(sensor=sensor, uri=params.get("uri"))
    with _active_lock:
        previous, _active = _active, feed
    if previous is not None:
        previous.stop()
    sent = 0
    try:
        try:
            meta = feed.wait_ready()
        except FeedError as error:
            raise DeviceUnavailable(str(error)) from error
        notify(PREVIEW_NOTE, {"jobId": job_id, "sensor": meta})
        last_index = -1
        while not should_cancel():
            if feed.ended:
                raise DeviceUnavailable(feed.error or "The depth sensor stopped streaming. Check its cable.")
            frame = feed.latest()
            if frame is not None and frame.index != last_index:
                last_index = frame.index
                notify(PREVIEW_NOTE, {"jobId": job_id, **preview(frame)})
                sent += 1
            time.sleep(1.0 / PREVIEW_HZ)
        return {"previews": sent}
    finally:
        with _active_lock:
            if _active is feed:
                _active = None
        feed.stop()


def preview(frame: DepthFrame, step: int = PREVIEW_STEP) -> dict[str, Any]:
    """A small copy of the frame for the app to draw, with its range."""
    depth = frame.depth_mm
    height, width = depth.shape[0] // step, depth.shape[1] // step
    blocks = depth[: height * step, : width * step].reshape(height, step, width, step).swapaxes(1, 2)
    blocks = blocks.reshape(height, width, step * step).astype(np.float32)
    blocks[blocks == 0] = np.inf
    # The nearest reading in each block: a thin near edge stays visible.
    nearest = blocks.min(axis=2)
    small = np.where(np.isfinite(nearest), nearest, 0).astype("<u2")
    valid = depth[depth > 0]
    return {
        "width": width,
        "height": height,
        "depthMm": base64.b64encode(small.tobytes()).decode("ascii"),
        "validShare": round(frame.valid_share, 4),
        "nearMm": int(np.percentile(valid, 5)) if valid.size else None,
        "medianMm": int(np.median(valid)) if valid.size else None,
        "index": frame.index,
        "hostTime": frame.host_time_s,
    }
