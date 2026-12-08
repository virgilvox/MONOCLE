"""PnP pose and the back-projection helpers around it."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.geometry.bundle import rotation_from_vector
from monocle_sidecar.geometry.pnp import backproject, camera_to_world, solve_pnp, world_to_camera

K = np.array([[520.0, 0.0, 320.0], [0.0, 520.0, 240.0], [0.0, 0.0, 1.0]])


def _pose(rotvec, trans):
    cfw = np.eye(4)
    cfw[:3, :3] = rotation_from_vector(np.asarray(rotvec, dtype=float))
    cfw[:3, 3] = trans
    return cfw


def _project(world, cfw):
    cam = world_to_camera(world, cfw)
    px = cam @ K.T
    return px[:, :2] / px[:, 2:3]


def test_backproject_inverts_projection():
    rng = np.random.default_rng(0)
    pixels = rng.uniform([0, 0], [640, 480], size=(50, 2))
    depth = rng.uniform(0.2, 1.0, size=50)
    cam = backproject(pixels, depth, K)
    np.testing.assert_allclose(cam[:, 2], depth)
    np.testing.assert_allclose(_project(cam, np.eye(4)), pixels, atol=1e-9)


def test_camera_and_world_frames_round_trip():
    rng = np.random.default_rng(1)
    cfw = _pose([0.2, -0.4, 0.1], [0.05, 0.0, 0.3])
    world = rng.normal(size=(20, 3))
    np.testing.assert_allclose(camera_to_world(world_to_camera(world, cfw), cfw), world, atol=1e-12)


def test_solve_pnp_recovers_the_pose_despite_outliers():
    cv2 = pytest.importorskip("cv2")
    rng = np.random.default_rng(2)
    world = rng.uniform(-0.03, 0.03, size=(120, 3))
    truth = _pose([0.1, 0.3, -0.05], [0.01, -0.02, 0.35])
    pixels = _project(world, truth) + rng.normal(scale=0.3, size=(120, 2))
    bad = rng.choice(120, size=25, replace=False)
    pixels[bad] += rng.uniform(-80, 80, size=(25, 2))

    solved = solve_pnp(cv2, world, pixels, K, min_inliers=12)
    assert solved is not None
    rot_err = np.degrees(np.arccos(np.clip((np.trace(solved.cfw[:3, :3].T @ truth[:3, :3]) - 1) / 2, -1, 1)))
    assert rot_err < 0.5
    assert np.linalg.norm(solved.cfw[:3, 3] - truth[:3, 3]) < 0.005
    assert solved.inliers.sum() >= 90
    assert solved.inliers[bad].sum() <= 3


def test_solve_pnp_gives_up_on_too_few_points():
    cv2 = pytest.importorskip("cv2")
    world = np.random.default_rng(3).uniform(-0.03, 0.03, size=(5, 3))
    pixels = _project(world, _pose([0, 0, 0], [0, 0, 0.3]))
    assert solve_pnp(cv2, world, pixels, K, min_inliers=12) is None
