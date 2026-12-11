"""Reads a real depth sensor. Skipped unless MONOCLE_HW_DEPTH=1 and the
OpenNI2 runtime is built (sidecar/native/openni2/build.sh). Point the sensor at
a scene 0.6 to 4 m away first: anything nearer has no reading on an Astra."""

from __future__ import annotations

import os

import pytest

from monocle_sidecar.sensors.openni2 import OpenNI2, library_dir, library_file

pytestmark = pytest.mark.skipif(
    os.environ.get("MONOCLE_HW_DEPTH") != "1" or not library_file(library_dir()).exists(),
    reason="needs a depth sensor plugged in, MONOCLE_HW_DEPTH=1, and the OpenNI2 build",
)


def test_reads_vga_depth_with_readings():
    with OpenNI2() as runtime:
        assert runtime.find_devices(), "no sensor listed"
        with runtime.open_depth() as stream:
            frames = [stream.read() for _ in range(15)]
    assert all(f.depth_mm.shape == (480, 640) for f in frames)
    assert max(f.valid_share for f in frames) > 0.05, "almost no readings: is something closer than 0.6 m?"
    times = [f.device_time_us for f in frames]
    assert times == sorted(times)
