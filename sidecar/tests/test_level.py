"""Standing the finished mesh upright (finishing/level)."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.finishing.level import FUSION_UP, choose_up, level_mesh, level_rotation


@pytest.mark.parametrize(
    "up",
    [
        [0.0, -1.0, 0.0],  # already level
        [0.0, -0.8, -0.6],  # a camera looking down 37 degrees
        [0.3, -0.9, 0.3],
        [0.0, 1.0, 0.0],  # upside down
        [1.0, 0.0, 0.0],
    ],
)
def test_up_is_turned_to_the_fusion_frames_up(up):
    rotation = level_rotation(np.array(up))
    unit = np.array(up) / np.linalg.norm(up)
    assert np.allclose(rotation @ unit, FUSION_UP)
    # A rotation, not a mirror: the export must not turn the scan inside out.
    assert np.allclose(rotation @ rotation.T, np.eye(3))
    assert np.linalg.det(rotation) == pytest.approx(1.0)


def test_a_level_scan_is_left_alone():
    assert np.allclose(level_rotation(FUSION_UP), np.eye(3))


def test_the_smallest_turn_keeps_the_heading():
    # Tilted forward only: x, the camera's sideways axis, must not move.
    rotation = level_rotation(np.array([0.0, -0.8, -0.6]))
    assert np.allclose(rotation @ [1.0, 0.0, 0.0], [1.0, 0.0, 0.0])


def test_up_is_taken_from_the_most_trusted_source():
    engine, support, path = [0, 0, -2.0], [0, -1.0, 0], [1.0, 0, 0]
    assert np.allclose(choose_up(engine, support, path), [0, 0, -1])
    assert np.allclose(choose_up(None, support, path), [0, -1, 0])
    assert np.allclose(choose_up(None, None, path), [1, 0, 0])
    assert choose_up(None, None, None) is None
    # A degenerate candidate is skipped, not trusted.
    assert np.allclose(choose_up([0, 0, 0], None, path), [1, 0, 0])


def test_levelling_rotates_the_mesh_about_the_origin():
    o3d = pytest.importorskip("open3d")
    mesh = o3d.geometry.TriangleMesh.create_cylinder(radius=0.05, height=0.2)
    # A cylinder standing along z, tilted so its axis is the scan's "up".
    up = np.array([0.0, -0.6, 0.8])
    mesh.rotate(np.linalg.inv(level_rotation(up)) @ _z_to_fusion_up(), center=(0, 0, 0))
    before = np.asarray(mesh.vertices).copy()
    level_mesh(mesh, up)
    after = np.asarray(mesh.vertices)
    # Same shape (distances from the origin kept), now standing along y.
    assert np.allclose(np.linalg.norm(after, axis=1), np.linalg.norm(before, axis=1))
    assert np.ptp(after[:, 1]) == pytest.approx(0.2, abs=1e-6)
    assert np.ptp(after[:, 0]) == pytest.approx(0.1, abs=1e-3)


def test_nothing_known_leaves_the_mesh_as_fused():
    o3d = pytest.importorskip("open3d")
    mesh = o3d.geometry.TriangleMesh.create_box()
    before = np.asarray(mesh.vertices).copy()
    assert np.allclose(level_mesh(mesh, None), np.eye(3))
    assert np.allclose(np.asarray(mesh.vertices), before)


def _z_to_fusion_up() -> np.ndarray:
    return level_rotation(np.array([0.0, 0.0, 1.0]))


def _looking_at(eye: np.ndarray, target: np.ndarray, up: np.ndarray, roll_deg: float = 0.0) -> np.ndarray:
    """Camera-from-world for an OpenCV camera at ``eye`` looking at ``target``."""
    forward = (target - eye) / np.linalg.norm(target - eye)
    right = np.cross(forward, up)
    right /= np.linalg.norm(right)
    down = np.cross(forward, right)
    roll = np.radians(roll_deg)
    right, down = np.cos(roll) * right + np.sin(roll) * down, -np.sin(roll) * right + np.cos(roll) * down
    pose = np.eye(4)
    pose[:3, :3] = np.stack([right, down, forward])
    pose[:3, 3] = -pose[:3, :3] @ eye
    return pose


def _arc(degrees: float, up: np.ndarray, count: int = 16, roll_noise: float = 0.0) -> list[np.ndarray]:
    """Cameras on an arc 30 cm above an object, looking down at it."""
    rng = np.random.default_rng(3)
    side = np.cross(up, [0.3, 0.1, 0.9])
    side /= np.linalg.norm(side)
    other = np.cross(up, side)
    poses = []
    for a in np.radians(np.linspace(0, degrees, count)):
        eye = 0.6 * (np.cos(a) * side + np.sin(a) * other) + 0.3 * up
        poses.append(_looking_at(eye, np.zeros(3), up, rng.normal(0, roll_noise)))
    return poses


def test_the_horizon_finds_up_from_a_hand_held_arc():
    from monocle_sidecar.finishing.level import horizon_up

    up = np.array([0.2, -0.9, 0.3]) / np.linalg.norm([0.2, -0.9, 0.3])
    found = horizon_up(_arc(120, up, roll_noise=2.0))
    assert found is not None
    assert np.degrees(np.arccos(found @ up)) < 3.0


def test_the_horizon_is_not_trusted_when_the_camera_barely_turned():
    from monocle_sidecar.finishing.level import horizon_up

    up = np.array([0.0, -1.0, 0.0])
    # A 10 degree sweep: the sideways axes hardly swing, so up is not pinned.
    assert horizon_up(_arc(10, up)) is None
    assert horizon_up(_arc(120, up)[:2]) is None


def test_the_horizon_is_not_trusted_when_the_camera_rolled_about():
    from monocle_sidecar.finishing.level import horizon_up

    up = np.array([0.0, -1.0, 0.0])
    # Rolled 40 degrees at random: the sideways axes leave any one plane.
    assert horizon_up(_arc(180, up, roll_noise=40.0)) is None


def test_the_export_transform_includes_the_levelling_turn():
    """The walk result's exportFromFused folds in the turn the finish stage
    gave the mesh, so the evaluation can score it against the fused frame."""
    from monocle_sidecar.pipelines.walk import _after_levelling

    up = np.array([0.0, -0.6, 0.8])
    composed = np.asarray(_after_levelling(np.eye(4).tolist(), up.tolist()))
    np.testing.assert_allclose(composed[:3, :3] @ up, FUSION_UP, atol=1e-9)
    np.testing.assert_allclose(np.asarray(_after_levelling(np.eye(4).tolist(), None)), np.eye(4))
