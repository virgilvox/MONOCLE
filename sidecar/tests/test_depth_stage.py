"""Staging depth beside a color frame: the files written, the session they
make, and what happens without a frame or a sensor."""

from __future__ import annotations

import json

import numpy as np
import pytest
from PIL import Image

from monocle_sidecar.errors import DeviceUnavailable, InvalidParams
from monocle_sidecar.rgbd.session import Session
from monocle_sidecar.sensors.frames import DepthFrame, pinhole_from_fov
from monocle_sidecar.sensors.stage import stage_depth

K = pinhole_from_fov(640, 480, 1.023, 0.797)


class StubFeed:
    """A streaming feed with one frame at t = 100 s."""

    ended = False

    def __init__(self, uri: str = "2bc5/0403@0/11") -> None:
        self.meta = {"name": "Orbbec Astra Pro", "uri": uri, "width": 640, "height": 480, "k": K.tolist()}
        self.depth = np.full((480, 640), 900, dtype=np.uint16)

    def nearest(self, when_s, max_gap_s, wait_s=0.0):
        return DepthFrame(self.depth, 0, 100.0, 7) if abs(when_s - 100.0) <= max_gap_s else None

    def still_median(self, after_s, count=9, timeout_s=3.0):
        return self.depth


def _params(folder, **extra):
    return {"framesDir": str(folder), "index": 0, "captureTime": 100.01, "colorWidth": 640, "colorHeight": 480, **extra}


def test_the_first_depth_makes_the_folder_an_rgbd_session(tmp_path):
    Image.new("RGB", (640, 480)).save(tmp_path / "frame_00000.png")
    result = stage_depth(_params(tmp_path), StubFeed())
    assert result["index"] == 0 and result["gapMs"] == pytest.approx(-10.0)
    assert result["validShare"] > 0.6
    meta = json.loads((tmp_path / "rgbd.json").read_text())
    assert meta["source"] == "openni2" and meta["sensor"] == "Orbbec Astra Pro"
    assert meta["registration"] == "software-nominal"
    session = Session(tmp_path)
    frame = session.frame(0)
    assert frame.depth_m.shape == (480, 640)
    assert np.median(frame.depth_m[frame.depth_m > 0]) == pytest.approx(0.9, abs=0.001)
    assert session.size == (640, 480)


def test_a_color_frame_with_no_depth_near_it_gets_an_empty_depth(tmp_path):
    result = stage_depth(_params(tmp_path, captureTime=103.0), StubFeed())
    assert result["gapMs"] is None and result["validShare"] == 0.0
    assert (tmp_path / "depth_00000.png").exists()


def test_a_still_view_uses_the_median(tmp_path):
    result = stage_depth(_params(tmp_path, still=True, captureTime=500.0), StubFeed())
    assert result["gapMs"] == 0.0 and result["validShare"] > 0.6


def test_the_simulated_sensor_is_its_own_color_camera(tmp_path):
    stage_depth(_params(tmp_path), StubFeed(uri="fake://depth"))
    meta = json.loads((tmp_path / "rgbd.json").read_text())
    assert meta["source"] == "simulated" and meta["registration"] == "sensor-nominal"
    stored = np.asarray(Image.open(tmp_path / "depth_00000.png"))
    assert np.all(stored == 900)


def test_no_sensor_or_a_wide_frame_is_a_clear_error(tmp_path):
    with pytest.raises(DeviceUnavailable, match="not streaming"):
        stage_depth(_params(tmp_path), None)
    with pytest.raises(InvalidParams, match="640x480"):
        stage_depth(_params(tmp_path, colorWidth=1280, colorHeight=720), StubFeed())
    with pytest.raises(InvalidParams, match="needs framesDir"):
        stage_depth({"framesDir": str(tmp_path)}, StubFeed())


def test_a_staged_live_scan_runs_the_rgbd_engine_and_fuses(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    from monocle_sidecar.pipelines.scan_engine import build_final_engine, engine_kind

    rng = np.random.default_rng(0)
    texture = (rng.random((480, 640, 3)) * 255).astype(np.uint8)
    feed = StubFeed()
    for index in range(3):
        path = tmp_path / f"frame_{index:05d}.png"
        Image.fromarray(texture).save(path)
        stage_depth(_params(tmp_path, index=index), feed)
    assert engine_kind("camera", tmp_path) == "rgbd"
    # A live sensor records no camera poses: only markerless tracking places it.
    engine = build_final_engine("camera", tmp_path, None, markerless=True)
    mesh = None
    for index in range(3):
        mesh = engine.add_frame(tmp_path / f"frame_{index:05d}.png") or mesh
    finish = getattr(engine, "finish", None)
    if finish is not None:
        mesh = finish() or mesh
    assert mesh is not None and len(mesh.triangles) > 0
