"""The sidecar's end of the sensor helper: start it, keep its recent frames.

A :class:`DepthFeed` runs ``python -m monocle_sidecar.sensors.serve`` as a
child process, reads its stream on a thread, and keeps the last second or so of
frames for pairing with color frames (:mod:`.pairing`).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any

import numpy as np

from . import wire
from .frames import DepthFrame
from .pairing import median_depth, nearest_frame

# About 1.5 s at 30 fps: enough to pair a color frame staged a little late.
KEEP_FRAMES = 45
PACKAGE_ROOT = Path(__file__).resolve().parents[2]


class FeedError(RuntimeError):
    """The helper could not start or stopped with an error."""


class DepthFeed:
    def __init__(self, sensor: str = "openni2", uri: str | None = None, python: str | None = None) -> None:
        env = dict(os.environ)
        env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(PACKAGE_ROOT), env.get("PYTHONPATH")]))
        command = [python or sys.executable, "-m", "monocle_sidecar.sensors.serve", "--sensor", sensor]
        if uri:
            command += ["--uri", uri]
        self._process = subprocess.Popen(
            command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env
        )
        self._frames: deque[DepthFrame] = deque(maxlen=KEEP_FRAMES)
        self._lock = threading.Lock()
        self._arrived = threading.Condition(self._lock)
        self.meta: dict[str, Any] | None = None
        self.error: str | None = None
        self.ended = False
        self._reader = threading.Thread(target=self._read, daemon=True)
        self._reader.start()

    def wait_ready(self, timeout_s: float = 10.0) -> dict[str, Any]:
        """The sensor's description once it streams; raises if it failed."""
        deadline = time.monotonic() + timeout_s
        with self._arrived:
            while self.meta is None and not self.ended:
                left = deadline - time.monotonic()
                if left <= 0:
                    raise FeedError("The depth sensor did not start in time.")
                self._arrived.wait(left)
        if self.meta is None:
            raise FeedError(self.error or "The depth sensor helper stopped before it started streaming.")
        return self.meta

    def latest(self) -> DepthFrame | None:
        with self._lock:
            return self._frames[-1] if self._frames else None

    def nearest(self, when_s: float, max_gap_s: float, wait_s: float = 0.2) -> DepthFrame | None:
        """The frame closest to ``when_s``, waiting briefly for one read after it."""
        deadline = time.monotonic() + wait_s
        with self._arrived:
            while not self.ended:
                newest = self._frames[-1].host_time_s if self._frames else 0.0
                if newest >= when_s + max_gap_s or time.monotonic() >= deadline:
                    break
                self._arrived.wait(max(deadline - time.monotonic(), 0.001))
            frames = list(self._frames)
        return nearest_frame(frames, when_s, max_gap_s)

    def still_median(self, after_s: float, count: int = 9, timeout_s: float = 3.0) -> np.ndarray:
        """The per-pixel median of ``count`` frames read after ``after_s``."""
        deadline = time.monotonic() + timeout_s
        with self._arrived:
            while True:
                fresh = [frame for frame in self._frames if frame.host_time_s >= after_s]
                if len(fresh) >= count or self.ended:
                    break
                left = deadline - time.monotonic()
                if left <= 0:
                    break
                self._arrived.wait(left)
        if not fresh:
            raise FeedError(self.error or "No depth frames arrived from the sensor.")
        return median_depth(fresh[:count])

    def stop(self, timeout_s: float = 3.0) -> None:
        """Ask the helper to stop (by closing its stdin), then make sure it has."""
        process = self._process
        if process.stdin and not process.stdin.closed:
            try:
                process.stdin.close()
            except OSError:
                pass
        try:
            process.wait(timeout_s)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout_s)
        self._reader.join(timeout_s)

    def __enter__(self) -> DepthFeed:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.stop()

    def _read(self) -> None:
        stream = self._process.stdout
        assert stream is not None
        try:
            while True:
                message = wire.read_message(stream)
                if message is None:
                    break
                kind, payload = message
                if kind == wire.COLOUR:
                    continue  # the sidecar's depth stream has no use for colour
                with self._arrived:
                    if kind == wire.DEPTH:
                        self._frames.append(wire.decode_frame(payload))
                    elif kind == wire.META:
                        self.meta = json.loads(payload)
                    else:
                        self.error = str(json.loads(payload).get("message", "The depth sensor failed."))
                    self._arrived.notify_all()
        except wire.WireError as error:
            self.error = f"The depth sensor helper sent a broken stream: {error}"
        finally:
            with self._arrived:
                self.ended = True
                self._arrived.notify_all()
