"""depthSensors and depthStream: the server seam, the stream job with the fake
sensor, the preview it sends, and the failures the app has to show."""

from __future__ import annotations

import base64
import io
import json
import time

import numpy as np
import pytest

from monocle_sidecar.errors import DeviceUnavailable, MissingComponent, error_kind
from monocle_sidecar.rpc import FramedStream
from monocle_sidecar.sensors import live
from monocle_sidecar.sensors.frames import DepthFrame
from monocle_sidecar.server import build_server


def _frame(message: dict) -> bytes:
    body = json.dumps(message).encode("utf-8")
    return f"Content-Length: {len(body)}\r\n\r\n".encode("ascii") + body


def _replies(writer: io.BytesIO, request_id: int, timeout_s: float = 20.0) -> list[dict]:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        raw, frames, i = writer.getvalue(), [], 0
        while (j := raw.find(b"\r\n\r\n", i)) != -1:
            length = int(raw[i:j].split(b":", 1)[1])
            body = raw[j + 4 : j + 4 + length]
            if len(body) < length:
                break
            frames.append(json.loads(body))
            i = j + 4 + length
        if any(f.get("id") == request_id and ("result" in f or "error" in f) for f in frames):
            return frames
        time.sleep(0.05)
    raise AssertionError("no reply")


def test_depth_sensors_reports_a_missing_build(tmp_path, monkeypatch):
    monkeypatch.setenv("MONOCLE_OPENNI2_DIR", str(tmp_path))
    request = _frame({"jsonrpc": "2.0", "id": 1, "method": "depthSensors", "params": {}})
    writer = io.BytesIO()
    build_server(FramedStream(io.BytesIO(request), writer)).serve_forever()
    reply = next(f for f in _replies(writer, 1) if f.get("id") == 1)
    assert reply["result"] == {"runtime": "not-built", "sensors": []}


def test_depth_stream_without_the_build_says_how_to_get_it(tmp_path, monkeypatch):
    monkeypatch.setenv("MONOCLE_OPENNI2_DIR", str(tmp_path))
    with pytest.raises(MissingComponent, match="build.sh"):
        live.run_depth_stream({"sensor": "openni2"}, lambda *_: None, lambda: False)


def test_depth_stream_sends_previews_from_the_fake_sensor_until_cancelled():
    notes: list[tuple[str, dict]] = []

    def notify(method: str, params: dict) -> None:
        notes.append((method, params))

    def should_cancel() -> bool:
        return sum(1 for _, p in notes if "depthMm" in p) >= 2

    result = live.run_depth_stream({"sensor": "fake", "jobId": "depth-1"}, notify, should_cancel)
    assert result == {"previews": 2}
    assert all(method == live.PREVIEW_NOTE and p["jobId"] == "depth-1" for method, p in notes)
    assert notes[0][1]["sensor"]["width"] == 640
    first = notes[1][1]
    assert (first["width"], first["height"]) == (160, 120)
    assert 600 <= first["nearMm"] <= first["medianMm"]
    assert live.active_feed() is None  # the feed is let go when the job ends


def test_depth_stream_rejects_an_unknown_sensor():
    with pytest.raises(Exception) as caught:
        live.run_depth_stream({"sensor": "kinect9"}, lambda *_: None, lambda: False)
    assert error_kind(caught.value) == "invalid-params"


def test_a_sensor_that_dies_is_a_device_error(monkeypatch):
    class DeadFeed:
        ended, error = True, "No depth sensor is connected."

        def __init__(self, **_kwargs):
            pass

        def wait_ready(self):
            from monocle_sidecar.sensors.feed import FeedError

            raise FeedError(self.error)

        def stop(self):
            pass

    monkeypatch.setattr(live, "DepthFeed", DeadFeed)
    with pytest.raises(DeviceUnavailable, match="No depth sensor") as caught:
        live.run_depth_stream({"sensor": "fake"}, lambda *_: None, lambda: False)
    assert error_kind(caught.value) == "device"


def test_preview_keeps_the_nearest_reading_of_each_block():
    depth = np.zeros((8, 8), dtype=np.uint16)
    depth[0, 0], depth[0, 1] = 900, 700  # one block: the nearer wins
    depth[4:8, 4:8] = 1500
    preview = live.preview(DepthFrame(depth, 0, 1.0, 3), step=4)
    small = np.frombuffer(base64.b64decode(preview["depthMm"]), dtype="<u2").reshape(2, 2)
    np.testing.assert_array_equal(small, [[700, 0], [0, 1500]])
    assert preview["validShare"] == pytest.approx(18 / 64, abs=1e-4)
    assert preview["index"] == 3
