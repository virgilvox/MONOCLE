"""Windowed bundle adjustment on synthetic scenes with known answers."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.geometry.bundle import BundleProblem, bundle_adjust, rotation_from_vector

K = np.array([[520.0, 0.0, 320.0], [0.0, 520.0, 240.0], [0.0, 0.0, 1.0]])


def _look_at(center: np.ndarray) -> np.ndarray:
    """Camera-from-world for a camera at ``center`` looking at the origin."""
    forward = -center / np.linalg.norm(center)
    right = np.cross(forward, [0.0, 0.0, 1.0])
    right /= np.linalg.norm(right)
    down = np.cross(forward, right)
    rot = np.stack([right, down, forward])
    cfw = np.eye(4)
    cfw[:3, :3] = rot
    cfw[:3, 3] = -rot @ center
    return cfw


def _scene(n_views=5, n_points=300, step_deg=10.0, seed=0):
    rng = np.random.default_rng(seed)
    points = rng.uniform(-0.03, 0.03, size=(n_points, 3))
    poses = []
    for i in range(n_views):
        a = np.radians(step_deg * i)
        poses.append(_look_at(np.array([0.33 * np.cos(a), 0.33 * np.sin(a), 0.15])))
    poses = np.stack(poses)
    obs_pose, obs_point, obs_px = [], [], []
    for j, cfw in enumerate(poses):
        cam = points @ cfw[:3, :3].T + cfw[:3, 3]
        px = cam @ K.T
        px = px[:, :2] / px[:, 2:3]
        for i in range(n_points):
            obs_pose.append(j)
            obs_point.append(i)
            obs_px.append(px[i])
    return poses, points, np.array(obs_pose), np.array(obs_point), np.array(obs_px), rng


def _perturb(cfw, rng, rot_deg, trans_m):
    update = np.eye(4)
    update[:3, :3] = rotation_from_vector(rng.normal(size=3) * np.radians(rot_deg))
    update[:3, 3] = rng.normal(size=3) * trans_m
    return update @ cfw


def _depth_priors(poses, points, pose_index=0):
    cam = points @ poses[pose_index, :3, :3].T + poses[pose_index, :3, 3]
    n = len(points)
    return np.full(n, pose_index), np.arange(n), cam[:, 2]


def _angle_deg(a, b):
    cos = (np.trace(a[:3, :3] @ b[:3, :3].T) - 1.0) / 2.0
    return float(np.degrees(np.arccos(np.clip(cos, -1.0, 1.0))))


def test_recovers_poses_and_points_from_noisy_start():
    poses, points, op, oi, px, rng = _scene()
    start = poses.copy()
    for j in range(1, len(poses)):
        start[j] = _perturb(poses[j], rng, rot_deg=3.0, trans_m=0.01)
    noisy_points = points * (1.0 + rng.normal(scale=0.05, size=points.shape))
    pp, pi, pd = _depth_priors(poses, points)
    problem = BundleProblem(
        K, start, np.arange(len(poses)) == 0, noisy_points, op, oi, px + rng.normal(scale=0.3, size=px.shape),
        prior_pose=pp, prior_point=pi, prior_depth=pd,
    )
    result = bundle_adjust(problem, iterations=20)
    assert result.final_cost < result.initial_cost
    for j in range(len(poses)):
        assert _angle_deg(result.poses[j], poses[j]) < 0.2
    assert np.median(np.linalg.norm(result.points - points, axis=1)) < 0.001
    assert np.median(result.residual_px) < 1.0


def test_fixed_poses_do_not_move():
    poses, points, op, oi, px, rng = _scene(n_views=3)
    start = poses.copy()
    start[2] = _perturb(poses[2], rng, rot_deg=2.0, trans_m=0.005)
    fixed = np.array([True, True, False])
    result = bundle_adjust(BundleProblem(K, start, fixed, points, op, oi, px))
    np.testing.assert_allclose(result.poses[:2], start[:2])
    assert _angle_deg(result.poses[2], poses[2]) < 0.05


def test_outlier_observations_do_not_drag_the_solution():
    poses, points, op, oi, px, rng = _scene()
    start = poses.copy()
    start[3] = _perturb(poses[3], rng, rot_deg=2.0, trans_m=0.005)
    bad = rng.choice(len(px), size=len(px) // 10, replace=False)
    corrupted = px.copy()
    # All pushed the same way: the worst case for a merely down-weighting loss.
    corrupted[bad] += rng.uniform(20, 60, size=(len(bad), 2))
    pp, pi, pd = _depth_priors(poses, points)
    result = bundle_adjust(
        BundleProblem(K, start, np.arange(5) < 2, points, op, oi, corrupted, prior_pose=pp, prior_point=pi, prior_depth=pd),
        iterations=20,
    )
    assert _angle_deg(result.poses[3], poses[3]) < 0.05
    assert not result.inliers[bad].any()
    # The first pass is dragged a little, so a few good ones may go too.
    assert result.inliers.sum() >= 0.95 * (len(px) - len(bad))


def test_depth_prior_holds_the_scale():
    poses, points, op, oi, px, rng = _scene()
    pp, pi, pd = _depth_priors(poses, points)
    shrunk = poses.copy()
    shrunk[1:, :3, 3] *= 0.8  # a scale-free solution would accept this
    result = bundle_adjust(
        BundleProblem(K, shrunk, np.arange(5) == 0, points * 0.8, op, oi, px, prior_pose=pp, prior_point=pi, prior_depth=pd),
        iterations=30,
    )
    ratio = np.linalg.norm(result.points, axis=1).mean() / np.linalg.norm(points, axis=1).mean()
    assert ratio == pytest.approx(1.0, abs=0.02)


def test_needs_a_fixed_pose():
    poses, points, op, oi, px, _ = _scene(n_views=2)
    with pytest.raises(ValueError):
        bundle_adjust(BundleProblem(K, poses, np.zeros(2, dtype=bool), points, op, oi, px))
