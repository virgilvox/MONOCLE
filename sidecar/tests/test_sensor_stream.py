"""The sensor helper's wire format, the simulated sensor, and the helper
reporting a missing OpenNI2 build (no hardware). The app's relay runs the
helper end to end (apps/desktop/src/main/sensorRelay/relay.test.ts)."""

from __future__ import annotations

import io
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest

from monocle_sidecar.sensors import wire
from monocle_sidecar.sensors.fake import MIN_RANGE_M, FakeDepthStream
from monocle_sidecar.sensors.frames import DepthFrame

SIDECAR = Path(__file__).resolve().parents[1]


def _frame(index: int, when: float, value: int = 1000, shape=(4, 5)) -> DepthFrame:
    return DepthFrame(np.full(shape, value, dtype=np.uint16), index * 33_000, when, index)


def test_a_frame_survives_the_wire():
    depth = np.arange(12, dtype=np.uint16).reshape(3, 4) * 300
    sent = DepthFrame(depth, 123456789, 1765400000.25, 7)
    stream = io.BytesIO(wire.encode_frame(sent) + wire.encode_json(wire.META, {"name": "x"}))
    kind, payload = wire.read_message(stream)
    got = wire.decode_frame(payload)
    assert kind == wire.DEPTH
    np.testing.assert_array_equal(got.depth_mm, depth)
    assert (got.device_time_us, got.host_time_s, got.index) == (123456789, 1765400000.25, 7)
    assert wire.read_message(stream)[0] == wire.META
    assert wire.read_message(stream) is None


def test_a_cut_stream_is_an_error_not_a_frame():
    data = wire.encode_frame(_frame(0, 1.0))
    with pytest.raises(wire.WireError):
        wire.read_message(io.BytesIO(data[:-3]))
    with pytest.raises(wire.WireError):
        wire.read_message(io.BytesIO(b"JUNK" + data[4:]))


def test_fake_sensor_looks_like_an_astra():
    stream = FakeDepthStream(paced=False, seed=1)
    first, second = stream.read(), stream.read()
    depth = first.depth_m
    assert first.depth_mm.shape == (480, 640)
    assert 0.6 < first.valid_share < 1.0  # edges and the far wall leave holes
    assert depth[depth > 0].min() >= MIN_RANGE_M - 0.01
    # The sphere's front, where its centre projects at t = 0 (0.06, 0.16, 0.8 m).
    k = stream.k
    u, v = int(k[0, 2] + k[0, 0] * 0.06 / 0.8), int(k[1, 2] + k[1, 1] * 0.16 / 0.8)
    patch = depth[v - 8 : v + 8, u - 8 : u + 8]
    assert 0.65 < np.median(patch[patch > 0]) < 0.75
    assert second.index == first.index + 1 and second.device_time_us > first.device_time_us


def test_fake_sensor_sphere_matches_a_full_frame_cast():
    # The windowed cast must agree with casting every pixel.
    stream = FakeDepthStream(paced=False)
    for t in (0.0, 1.3, 4.7):
        windowed = stream._exact(t)
        angle = stream._turn * t
        centre = np.array([0.06 * np.cos(angle), 0.16, 0.8 + 0.06 * np.sin(angle)])
        dx, dy, a = stream._dx, stream._dy, stream._ray_len2
        b = -2.0 * (dx * centre[0] + dy * centre[1] + centre[2])
        disc = b * b - 4 * a * (float(centre @ centre) - 0.09**2)
        hit = disc > 0
        z = np.where(hit, (-b - np.sqrt(np.where(hit, disc, 0.0))) / (2 * a), np.inf)
        full = np.where((z > 0) & (z < stream._background), z, stream._background)
        np.testing.assert_array_equal(windowed, full)


def test_paced_fake_keeps_time_and_skips_frames_it_was_late_for():
    # Small and slow, so rendering never makes it late on a busy machine.
    stream = FakeDepthStream(width=64, height=48, fps=10.0)
    start = time.time()
    frames = [stream.read() for _ in range(6)]
    elapsed = time.time() - start
    assert [f.index for f in frames] == list(range(6))
    assert 0.4 < elapsed < 0.8
    time.sleep(0.35)  # the reader stalls for three and a half frame periods
    late = stream.read()
    assert late.index >= 8
    # Device time follows the frame number, so the gap shows there too.
    assert late.device_time_us == int(late.index / 10.0 * 1e6)


def test_the_helper_says_how_to_get_depth_camera_support_when_it_is_not_built(tmp_path, monkeypatch):
    # No OpenNI2 build at this path: the helper reports why on the wire and exits.
    monkeypatch.setenv("MONOCLE_OPENNI2_DIR", str(tmp_path))
    done = subprocess.run(
        [sys.executable, "-m", "monocle_sidecar.sensors.serve", "--sensor", "openni2"],
        cwd=SIDECAR,
        capture_output=True,
        timeout=60,
        check=False,
    )
    assert done.returncode != 0
    kind, body = wire.read_message(io.BytesIO(done.stdout))
    assert kind == wire.FAIL
    assert "build.sh" in json.loads(body)["message"]
