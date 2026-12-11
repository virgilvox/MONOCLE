"""The helper's writer: queues frames so a slow reader does not stall the sensor."""

from __future__ import annotations

import io
import os
import threading
import time

from monocle_sidecar.sensors.queued_writer import QueuedWriter


class GatedOut(io.BytesIO):
    """An output whose writes wait until the test lets them through."""

    def __init__(self) -> None:
        super().__init__()
        self.gate = threading.Event()

    def write(self, data: bytes) -> int:  # type: ignore[override]
        self.gate.wait(5)
        return super().write(data)


def test_writes_everything_in_order():
    out = io.BytesIO()
    writer = QueuedWriter(out)
    writer.put(b"meta;")
    for i in range(5):
        writer.put_frame(b"frame%d;" % i)
    assert writer.close(2)
    assert out.getvalue() == b"meta;frame0;frame1;frame2;frame3;frame4;"
    assert writer.dropped == 0


def test_a_stalled_reader_does_not_block_the_sensor_loop():
    out = GatedOut()
    writer = QueuedWriter(out, max_frames=3)
    start = time.perf_counter()
    for i in range(10):
        writer.put_frame(b"%d;" % i)
    assert time.perf_counter() - start < 0.1
    # Frames being written count against the limit, so three got in (one
    # waiting at the gate) and the rest were dropped. A failure is still
    # queued behind them.
    writer.put(b"fail;")
    out.gate.set()
    assert writer.close(2)
    assert out.getvalue() == b"0;1;2;fail;"
    assert writer.dropped == 7


def test_reports_a_reader_that_went_away():
    read, write = os.pipe()
    os.close(read)
    out = os.fdopen(write, "wb", buffering=0)
    try:
        writer = QueuedWriter(out)
        writer.put_frame(b"x" * 1024)
        deadline = time.time() + 2
        while not writer.broken and time.time() < deadline:
            time.sleep(0.01)
        assert writer.broken
        writer.put_frame(b"ignored")
        assert writer.close(1)
    finally:
        out.close()
