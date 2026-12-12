"""A recording played back as a live sensor: sensors/replay.py, and the
helper (sensors/serve.py) streaming it."""

from __future__ import annotations

import io
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from monocle_sidecar.sensors import wire
from monocle_sidecar.sensors.replay import RecordingEnded, ReplayDepthStream

SIDECAR = Path(__file__).resolve().parents[1]
K = [[500.0, 0.0, 16.0], [0.0, 500.0, 12.0], [0.0, 0.0, 1.0]]


def _recording(folder: Path, frames: int = 4, gap_s: float = 0.05) -> Path:
    """A recording in the relay's format: frame i reads 1000 + i mm everywhere."""
    (folder / "depth").mkdir(parents=True)
    manifest = {
        "format": "monocle-depth-recording",
        "version": 1,
        "sensor": {"name": "Test sensor", "uri": "test", "width": 32, "height": 24, "k": K},
        "frames": frames,
    }
    (folder / "recording.json").write_text(json.dumps(manifest), encoding="utf-8")
    lines = []
    for i in range(frames):
        name = f"depth/{i:06d}.png"
        Image.fromarray(np.full((24, 32), 1000 + i, dtype=np.uint16)).save(folder / name)
        lines.append(json.dumps({"file": name, "index": 50 + i, "hostTime": 100 + i * gap_s, "deviceTimeUs": i}))
    (folder / "frames.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return folder


def test_replay_hands_out_the_recorded_frames_in_order(tmp_path):
    stream = ReplayDepthStream(_recording(tmp_path), paced=False)
    assert (stream.width, stream.height) == (32, 24)
    assert np.allclose(stream.k, K)
    assert stream.name == "Replay of Test sensor"
    frames = [stream.read() for _ in range(stream.frame_count)]
    assert [f.index for f in frames] == [50, 51, 52, 53]
    assert [int(f.depth_mm[0, 0]) for f in frames] == [1000, 1001, 1002, 1003]
    assert frames[0].depth_mm.dtype == np.uint16
    with pytest.raises(RecordingEnded, match="has ended"):
        stream.read()


def test_replay_keeps_the_recorded_pace(tmp_path):
    stream = ReplayDepthStream(_recording(tmp_path, frames=3, gap_s=0.1))
    start = time.monotonic()
    for _ in range(3):
        stream.read()
    # Three frames 0.1 s apart take 0.2 s from the first to the last.
    assert 0.18 <= time.monotonic() - start < 0.5


def test_replay_refuses_a_folder_that_is_not_a_recording(tmp_path):
    with pytest.raises(RuntimeError, match="Cannot replay"):
        ReplayDepthStream(tmp_path)
    folder = _recording(tmp_path / "empty")
    (folder / "frames.jsonl").write_text("", encoding="utf-8")
    with pytest.raises(RuntimeError, match="no frames"):
        ReplayDepthStream(folder)


def test_the_helper_streams_a_replay_and_says_when_it_ends(tmp_path):
    folder = _recording(tmp_path, frames=3, gap_s=0.01)
    # stdin stays open: the helper stops early when it closes.
    helper = subprocess.Popen(
        [sys.executable, "-m", "monocle_sidecar.sensors.serve", "--sensor", "replay", "--dir", str(folder)],
        cwd=SIDECAR,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        out = helper.stdout.read()
        code = helper.wait(timeout=30)
        err = helper.stderr.read()
    finally:
        helper.stdin.close()
        helper.kill()
    # The recording ending is the helper's only failure here.
    assert code == 1, err.decode()
    reader = io.BytesIO(out)
    kinds, frames, fail = [], [], None
    while True:
        message = wire.read_message(reader)
        if message is None:
            break
        kind, body = message
        kinds.append(kind)
        if kind == wire.DEPTH:
            frames.append(wire.decode_frame(body))
        elif kind == wire.FAIL:
            fail = json.loads(body)
    assert kinds[0] == wire.META
    assert [f.index for f in frames] == [50, 51, 52]
    assert fail == {"message": "The recording has ended."}
