"""A depth recording played back as a live sensor.

It reads a recording in the sensor relay's format (``recording.json``,
``frames.jsonl``, ``depth/NNNNNN.png`` in 16-bit millimetres; see
apps/desktop/src/main/sensorRelay/recorder.ts, and
scripts/public-data/convert.py for public datasets) and hands its frames out
at the pace they were recorded, under their recorded frame numbers, each with
the colour image the recording registered to it, so the
app's whole live path (relay, fusion worker, tracker) runs on known data and
its poses can be scored against a dataset's ground truth.

Same interface as :class:`~monocle_sidecar.sensors.openni2.DepthStream`.
After the last frame, ``read`` raises :class:`RecordingEnded`, which the
helper reports like a sensor that stopped.
"""

from __future__ import annotations

import io
import json
import time
from pathlib import Path
from typing import Any

import numpy as np

from .frames import DepthFrame, EncodedImage


class RecordingEnded(EOFError):
    """The replay has handed out every frame."""

    def __init__(self) -> None:
        super().__init__("The recording has ended.")


class ReplayDepthStream:
    """Frames of a recording, paced as recorded unless ``paced`` is False."""

    def __init__(self, folder: Path | str, *, paced: bool = True) -> None:
        self.folder = Path(folder)
        try:
            manifest = json.loads((self.folder / "recording.json").read_text(encoding="utf-8"))
            lines = (self.folder / "frames.jsonl").read_text(encoding="utf-8").splitlines()
        except (OSError, ValueError) as error:
            raise RuntimeError(f"Cannot replay {self.folder.name}: {error}") from error
        sensor = manifest.get("sensor") or {}
        self.width = int(sensor.get("width", 0))
        self.height = int(sensor.get("height", 0))
        self.k = np.asarray(sensor.get("k"), dtype=np.float64)
        if self.width <= 0 or self.height <= 0 or self.k.shape != (3, 3):
            raise RuntimeError(f"Cannot replay {self.folder.name}: its sensor has no size or pinhole")
        self.name = f"Replay of {sensor.get('name', self.folder.name)}"
        self.uri = f"replay://{self.folder.name}"
        self._records: list[dict[str, Any]] = [json.loads(line) for line in lines if line.strip()]
        if not self._records:
            raise RuntimeError(f"Cannot replay {self.folder.name}: it holds no frames")
        self._paced = paced
        self._next = 0
        self._started: float | None = None

    @property
    def frame_count(self) -> int:
        return len(self._records)

    def read(self, timeout_ms: int = 2000) -> DepthFrame:
        del timeout_ms  # a recording never keeps a reader waiting longer than it was recorded
        if self._next >= len(self._records):
            raise RecordingEnded()
        record = self._records[self._next]
        self._next += 1
        if self._paced:
            self._wait_for(record)
        depth = _read_depth(self.folder / record["file"])
        if depth.shape != (self.height, self.width):
            raise RuntimeError(f"{record['file']} is {depth.shape[1]}x{depth.shape[0]}, not the recording's size")
        return DepthFrame(
            depth_mm=depth,
            device_time_us=int(record.get("deviceTimeUs", 0)),
            host_time_s=time.time(),
            index=int(record["index"]),
            colour=_read_colour(self.folder, record.get("color")),
        )

    def close(self) -> None:
        self._next = len(self._records)

    def __enter__(self) -> ReplayDepthStream:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _wait_for(self, record: dict[str, Any]) -> None:
        """Sleep until the frame is due, as far after the first as it was recorded."""
        first = float(self._records[0].get("hostTime", 0.0))
        due = float(record.get("hostTime", first)) - first
        now = time.monotonic()
        if self._started is None:
            self._started = now
        wait = self._started + due - now
        if wait > 0:
            time.sleep(wait)


def _read_colour(folder: Path, name: str | None) -> EncodedImage | None:
    """The frame's colour file as it is, with its size from the header."""
    if not name:
        return None
    from PIL import Image

    data = (folder / name).read_bytes()
    with Image.open(io.BytesIO(data)) as handle:
        width, height = handle.size
    return EncodedImage(data, width, height)


def _read_depth(path: Path) -> np.ndarray:
    from PIL import Image

    with Image.open(path) as handle:
        depth = np.asarray(handle)
    if depth.dtype != np.uint16:
        depth = depth.astype(np.uint16)
    return depth
