"""Scoring math (monocle_eval.metrics). Pure numpy except mesh_health (trimesh)."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_eval.metrics import (
    depth_drift,
    fit_inverse_depth_affine,
    mesh_health,
    nearest_distances,
    object_region,
    pose_metrics,
    rotation_angle_deg,
    surface_metrics,
)
from monocle_eval.scenes import look_at, rotation_z


def _sphere_points(count: int, radius: float = 0.05, seed: int = 0) -> np.ndarray:
    points = np.random.default_rng(seed).normal(size=(count, 3))
    return radius * points / np.linalg.norm(points, axis=1, keepdims=True)


def test_rotation_angle_of_a_known_turn():
    assert rotation_angle_deg(rotation_z(np.radians(30.0))[:3, :3]) == pytest.approx(30.0)
    assert rotation_angle_deg(np.eye(3)) == pytest.approx(0.0)


def test_nearest_distances_brute_force_matches_geometry():
    reference = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]])
    query = np.array([[0.0, 0.5, 0.0], [0.9, 0.0, 0.0]])
    np.testing.assert_allclose(nearest_distances(query, reference), [0.5, 0.1])
    assert np.isinf(nearest_distances(query, np.zeros((0, 3)))).all()


def test_identical_surfaces_score_perfectly():
    points = _sphere_points(2000)
    scores = surface_metrics(points, points, tau=0.005)
    assert scores["fscore"] == pytest.approx(1.0)
    assert scores["chamfer_mm"] == pytest.approx(0.0, abs=1e-9)


def test_a_small_offset_passes_and_a_large_one_fails_the_threshold():
    truth = _sphere_points(3000)
    near = truth + np.array([0.002, 0.0, 0.0])
    far = truth + np.array([0.03, 0.0, 0.0])
    assert surface_metrics(near, truth, tau=0.005)["fscore"] > 0.95
    assert surface_metrics(far, truth, tau=0.005)["fscore"] < 0.5
    assert surface_metrics(np.zeros((0, 3)), truth, tau=0.005)["fscore"] == 0.0


def test_object_region_drops_floor_and_far_points():
    points = np.array([[0.0, 0.0, 0.05], [0.0, 0.0, 0.001], [0.5, 0.0, 0.05]])
    region = object_region(points, np.array([-0.05, -0.05, 0.0]), np.array([0.05, 0.05, 0.1]), 0.02, 0.003)
    assert region.tolist() == [True, False, False]


def _orbit(count: int) -> dict[int, np.ndarray]:
    target = np.array([0.0, 0.0, 0.05])
    return {
        i: look_at(
            np.array([0.33 * np.cos(2 * np.pi * i / count), 0.33 * np.sin(2 * np.pi * i / count), 0.2]),
            target,
        )
        for i in range(count)
    }


def test_pose_metrics_are_zero_for_a_scaled_copy_of_truth():
    truth = _orbit(10)
    estimated = {}
    for i, cfo in truth.items():
        cfw = cfo.copy()
        cfw[:3, 3] *= 0.25  # same track at a quarter of the scale
        estimated[i] = cfw
    scores, alignment = pose_metrics(estimated, truth, total_frames=10)
    assert alignment is not None
    assert scores["placed"] == 10 and scores["longest_run"] == 10
    assert scores["rel_rot_err_median_deg"] == pytest.approx(0.0, abs=1e-6)
    assert scores["ate_rmse_mm"] == pytest.approx(0.0, abs=1e-6)


def test_pose_metrics_report_gaps_and_wrong_turns():
    truth = _orbit(12)
    estimated = {i: truth[i] for i in (0, 1, 2, 5, 6)}
    estimated[6] = rotation_z(np.radians(5.0)) @ truth[6]
    scores, _ = pose_metrics(estimated, truth, total_frames=12)
    assert scores["placed"] == 5 and scores["longest_run"] == 3
    assert scores["placed_ratio"] == pytest.approx(5 / 12)
    assert scores["rel_rot_err_max_deg"] == pytest.approx(5.0, abs=1e-6)


def test_mesh_health_counts_parts_and_closure():
    trimesh = pytest.importorskip("trimesh")
    box = trimesh.creation.box()
    one = mesh_health(np.asarray(box.vertices), np.asarray(box.faces))
    assert one["components"] == 1 and one["watertight"] and one["largest_fraction"] == 1.0
    second = box.copy()
    second.apply_translation((5.0, 0.0, 0.0))
    both = trimesh.util.concatenate([box, second])
    two = mesh_health(np.asarray(both.vertices), np.asarray(both.faces))
    assert two["components"] == 2 and two["largest_fraction"] == pytest.approx(0.5)
    assert mesh_health(np.zeros((0, 3)), np.zeros((0, 3), dtype=int))["triangles"] == 0


def _depth_and_disparity(scale: float, shift: float):
    depth = np.linspace(0.3, 0.6, 400).reshape(20, 20)
    disparity = (1.0 / depth - shift) / scale  # so 1/depth == scale * d + shift
    return depth, disparity


def test_affine_fit_recovers_scale_and_shift():
    depth, disparity = _depth_and_disparity(2.0, 0.5)
    a, b = fit_inverse_depth_affine(disparity, depth)
    assert a == pytest.approx(2.0) and b == pytest.approx(0.5)


def test_depth_drift_separates_frozen_scale_from_shape_error():
    disparities, depths, masks = {}, {}, {}
    for i, scale in enumerate((2.0, 2.0, 2.6)):  # the model's scale jumps on frame 2
        depths[i], disparities[i] = _depth_and_disparity(scale, 0.5)
        masks[i] = np.ones((20, 20), dtype=bool)
    drift = depth_drift(disparities, depths, masks)
    assert drift["frames"] == 3
    assert drift["refit_max"] == pytest.approx(0.0, abs=1e-9)
    assert drift["frozen_per_frame"][1] == pytest.approx(0.0, abs=1e-9)
    assert drift["frozen_per_frame"][2] > 0.05
