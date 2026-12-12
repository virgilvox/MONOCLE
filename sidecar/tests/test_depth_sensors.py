"""depthSensors through the server: what the app is told when depth camera
support is not built. Streaming is the app's sensor relay (test_sensor_replay
runs the helper it starts)."""

from __future__ import annotations

import io
import json
import time


from monocle_sidecar.rpc import FramedStream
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
