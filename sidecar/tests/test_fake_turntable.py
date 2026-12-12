"""The simulated sensor's turntable scene and the helper's stdin commands."""

from __future__ import annotations

import numpy as np

from monocle_sidecar.sensors.fake import FakeDepthStream
from monocle_sidecar.sensors.serve import Commands


def test_the_object_turns_to_the_angle_it_is_told():
    stream = FakeDepthStream(width=160, height=120, paced=False, scene="turntable")
    at_zero = stream.render(0.0)
    assert stream.render(1.0).shape == (120, 160)
    stream.set_angle(90.0)
    at_ninety = stream.render(0.0)
    both = (at_zero > 0) & (at_ninety > 0)
    moved = np.abs(at_zero.astype(np.int32) - at_ninety.astype(np.int32)) > 15
    assert (both & moved).sum() > 300
    # A full turn comes back to the same view, within the sensor's noise.
    stream.set_angle(360.0)
    again = stream.render(0.0)
    both = (at_zero > 0) & (again > 0)
    assert np.median(np.abs(at_zero[both].astype(np.int32) - again[both].astype(np.int32))) <= 3


def test_the_object_stands_in_range_in_front_of_the_camera():
    stream = FakeDepthStream(width=160, height=120, paced=False, scene="turntable")
    depth = stream.render(0.0)
    # The box's front face, just below the middle of the view, at 0.6 to 0.8 m:
    # past the sensor's 0.6 m near limit, as on a real Ciclop.
    face = depth[62:88, 72:88]
    assert 600 < np.median(face[face > 0]) < 800
    # The room behind is far, and the crop to the platform leaves it out.
    assert np.median(depth[0:30]) > 1500


def test_an_unknown_scene_is_refused():
    import pytest

    with pytest.raises(ValueError, match="scene"):
        FakeDepthStream(scene="room")


class _Stream:
    def __init__(self) -> None:
        self.angles: list[float] = []

    def set_angle(self, degrees: float) -> None:
        self.angles.append(degrees)


def test_commands_turn_the_stream_and_ignore_what_they_do_not_know():
    commands = Commands()
    # Told before the sensor opened: applied once it is there.
    commands.apply(b'{"degrees": 15}\n')
    stream = _Stream()
    commands.stream = stream
    assert stream.angles == [15.0]
    commands.apply(b'{"degrees": 30.5}\n')
    commands.apply(b"not json\n")
    commands.apply(b'{"degrees": "40"}\n')
    commands.apply(b"[1, 2]\n")
    assert stream.angles[-1] == 30.5
    # A sensor without a turntable is left alone.
    plain = Commands()
    plain.stream = object()
    plain.apply(b'{"degrees": 10}\n')
