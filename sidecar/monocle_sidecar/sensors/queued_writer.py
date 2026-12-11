"""Writes the helper's messages on a thread of their own.

A 640x480 depth frame is 614 KB and a pipe holds 16 to 64 KB, so writing a
frame blocks until the reader has taken most of it. Written from the loop
that reads the sensor, any pause in the reader (a garbage collection, the OS
running something else) became a pause in reading the sensor, and sensors
drop the frames nobody read in time. With the writes here the sensor loop
only queues, and a reader that falls behind for up to a second loses nothing.

When the queue is full the newest frame is dropped, which the reader sees as
a gap in the frame numbers, the same as a frame the sensor dropped. Other
messages (the sensor's description, a failure) are always queued.
"""

from __future__ import annotations

import threading
from collections import deque
from typing import BinaryIO

# About a second of frames at 30 fps: 18 MB at 640x480.
DEFAULT_MAX_FRAMES = 30


class QueuedWriter:
    def __init__(self, out: BinaryIO, max_frames: int = DEFAULT_MAX_FRAMES) -> None:
        self._out = out
        self._max_frames = max_frames
        self._queue: deque[tuple[bool, bytes]] = deque()
        self._frames = 0
        self._closed = False
        self._broken = False
        self._dropped = 0
        self._wake = threading.Condition()
        self._thread = threading.Thread(target=self._run, name="sensor-writer", daemon=True)
        self._thread.start()

    @property
    def broken(self) -> bool:
        """True once the reader went away; the sensor loop should stop."""
        return self._broken

    @property
    def dropped(self) -> int:
        """Frames dropped because the queue was full."""
        return self._dropped

    def put(self, message: bytes) -> None:
        """Queue a message that must arrive, such as META or FAIL."""
        self._enqueue(False, message)

    def put_frame(self, message: bytes) -> None:
        """Queue a frame, or drop it if ``max_frames`` are already queued or
        being written."""
        self._enqueue(True, message)

    def close(self, timeout: float) -> bool:
        """Write what is queued, then stop. False if that took too long."""
        with self._wake:
            self._closed = True
            self._wake.notify()
        self._thread.join(timeout)
        return not self._thread.is_alive()

    def _enqueue(self, frame: bool, message: bytes) -> None:
        with self._wake:
            if self._broken or self._closed:
                return
            if frame:
                if self._frames >= self._max_frames:
                    self._dropped += 1
                    return
                self._frames += 1
            self._queue.append((frame, message))
            self._wake.notify()

    def _run(self) -> None:
        while True:
            with self._wake:
                while not self._queue and not self._closed:
                    self._wake.wait()
                if not self._queue:
                    return
                frame, message = self._queue.popleft()
            try:
                self._out.write(message)
                self._out.flush()
            except (BrokenPipeError, OSError, ValueError):
                with self._wake:
                    self._broken = True
                    self._queue.clear()
                    self._frames = 0
                return
            if frame:
                with self._wake:
                    self._frames -= 1
