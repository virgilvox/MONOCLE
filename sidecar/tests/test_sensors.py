"""The depth sensor layer without hardware: the pinhole from a sensor's fields
of view, frame helpers, and how the OpenNI2 runtime is found."""

from __future__ import annotations

import math
from pathlib import Path

import numpy as np
import pytest

from monocle_sidecar.sensors.frames import DepthFrame, pinhole_from_fov
from monocle_sidecar.sensors.openni2 import DEV_DIST, LIB_ENV, OpenNI2, library_dir, sensor_label


def test_pinhole_matches_the_astra_pro_fields_of_view():
    # The fields of view the Astra Pro reports at 640x480 (measured).
    k = pinhole_from_fov(640, 480, 1.0226, 0.7966)
    assert k[0, 0] == pytest.approx(570.3, abs=0.5)
    assert k[1, 1] == pytest.approx(570.3, abs=0.5)
    assert (k[0, 2], k[1, 2]) == (320.0, 240.0)


def test_pinhole_round_trips_a_field_of_view():
    k = pinhole_from_fov(320, 240, math.radians(60), math.radians(45))
    assert 2 * math.atan(160 / k[0, 0]) == pytest.approx(math.radians(60))
    assert 2 * math.atan(120 / k[1, 1]) == pytest.approx(math.radians(45))


@pytest.mark.parametrize("hfov, vfov", [(0.0, 0.8), (1.0, -0.1), (math.pi, 0.8)])
def test_pinhole_refuses_an_impossible_field_of_view(hfov, vfov):
    with pytest.raises(ValueError):
        pinhole_from_fov(640, 480, hfov, vfov)


def test_depth_frame_reports_metres_and_coverage():
    depth = np.array([[0, 1000], [2500, 0]], dtype=np.uint16)
    frame = DepthFrame(depth, device_time_us=1, host_time_s=2.0, index=3)
    assert frame.valid_share == 0.5
    np.testing.assert_allclose(frame.depth_m, [[0.0, 1.0], [2.5, 0.0]])
    assert frame.depth_m.dtype == np.float32


def test_library_dir_prefers_the_override():
    assert library_dir({LIB_ENV: "/opt/openni2"}) == Path("/opt/openni2")
    assert library_dir({}) == DEV_DIST


def test_missing_runtime_says_how_to_build_it(tmp_path):
    with pytest.raises(FileNotFoundError, match="build.sh"):
        OpenNI2(tmp_path)


def test_sensor_label_names_known_sensors():
    assert sensor_label(0x2BC5, 0x0403, "PrimeSense PS1080") == "Orbbec Astra Pro"
    assert sensor_label(0x1234, 0x5678, "Some sensor") == "Some sensor"
