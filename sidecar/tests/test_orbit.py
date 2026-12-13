"""How far around the subject the cameras went (finishing/orbit.py)."""

from __future__ import annotations

import numpy as np

from monocle_sidecar.finishing.orbit import NARROW_ORBIT, camera_centres, orbit_degrees, orbit_warnings


def _looking_at_origin(angle_deg: float, radius: float = 1.0) -> np.ndarray:
    """A camera-from-world pose on a circle round the origin, facing it."""
    a = np.radians(angle_deg)
    centre = np.array([radius * np.sin(a), 0.0, -radius * np.cos(a)])
    forward = -centre / np.linalg.norm(centre)
    right = np.cross([0.0, 1.0, 0.0], forward)
    right /= np.linalg.norm(right)
    down = np.cross(forward, right)
    rotation = np.stack([right, down, forward])
    cfw = np.eye(4)
    cfw[:3, :3] = rotation
    cfw[:3, 3] = -rotation @ centre
    return cfw


SUBJECT = np.random.default_rng(0).uniform(-0.1, 0.1, (200, 3))


def test_centres_are_recovered_from_poses():
    centres = camera_centres([_looking_at_origin(90)])
    assert np.allclose(centres[0], [1.0, 0.0, 0.0])


def test_a_walk_around_passes():
    poses = [_looking_at_origin(a) for a in range(0, 360, 20)]
    assert orbit_degrees(camera_centres(poses), np.zeros(3)) > 170
    assert orbit_warnings(SUBJECT, poses) == []


def test_a_self_scan_from_one_side_is_flagged():
    # The camera turned with the person: every view within 45 degrees.
    poses = [_looking_at_origin(a) for a in np.linspace(0, 45, 16)]
    assert orbit_warnings(SUBJECT, poses) == [NARROW_ORBIT]


def test_a_room_scan_from_inside_is_not_judged():
    room = np.random.default_rng(1).uniform(-3, 3, (500, 3))
    poses = [_looking_at_origin(a, radius=0.3) for a in np.linspace(0, 30, 10)]
    assert orbit_warnings(room, poses) == []


def test_too_few_cameras_say_nothing():
    assert orbit_warnings(SUBJECT, [_looking_at_origin(0), _looking_at_origin(10)]) == []
