"""The object tracker's point map: tracks, matching, and the bundle window."""

from __future__ import annotations

import numpy as np

from monocle_sidecar.tracking.point_map import Keyframe, PointMap

K = np.eye(3)


def _map_with(keyframes_points: list[list[int]], n_points: int) -> PointMap:
    """A map whose keyframe i observes the listed point ids (made by keyframe 0)."""
    pm = PointMap()
    pm.add_points(np.zeros((n_points, 3)) + [0, 0, 1], np.zeros((n_points, 32), np.uint8), 0, np.ones(n_points))
    for i, ids in enumerate(keyframes_points):
        ids = np.array(ids, dtype=np.int64)
        pm.keyframes.append(Keyframe(i, np.eye(4), ids, np.full((len(ids), 2), float(i))))
    return pm


def test_points_get_sequential_ids_and_priors():
    pm = PointMap()
    first = pm.add_points(np.ones((3, 3)), np.zeros((3, 32), np.uint8), 0, [0.4, 0.5, 0.6])
    second = pm.add_points(np.ones((2, 3)), np.zeros((2, 32), np.uint8), 1, [0.3, 0.3])
    assert first.tolist() == [0, 1, 2] and second.tolist() == [3, 4]
    assert pm.prior_keyframe.tolist() == [0, 0, 0, 1, 1]
    assert pm.prior_depth[3] == 0.3


def test_match_keeps_one_keypoint_per_point():
    cv2 = __import__("pytest").importorskip("cv2")
    rng = np.random.default_rng(0)
    pm = PointMap()
    descriptors = rng.integers(0, 256, size=(40, 32), dtype=np.uint8)
    pm.add_points(np.zeros((40, 3)), descriptors, 0, np.ones(40))
    # Two copies of point 7's descriptor in the frame: only one may claim it.
    frame = np.vstack([descriptors[:20], descriptors[7:8]])
    frame_idx, point_ids = pm.match(cv2.BFMatcher(cv2.NORM_HAMMING), frame, np.arange(40), 0.8)
    assert len(set(point_ids.tolist())) == len(point_ids)
    assert sorted(point_ids.tolist()) == list(range(20))


def test_window_fixes_outside_keyframes_and_the_world():
    # Keyframes 0..3; the window is 2..3. Keyframe 1 sees a window point, so it
    # joins fixed; keyframe 0 shares nothing and stays out. Point 4 is seen by
    # keyframe 3 alone, so it cannot inform a pose and is left out.
    pm = _map_with([[0], [1, 2], [2, 3], [3, 4]], n_points=5)
    problem, slots, point_ids = pm.window_problem(K, [2, 3])
    assert slots == [1, 2, 3]
    assert problem.fixed.tolist() == [True, False, False]
    assert point_ids.tolist() == [2, 3]
    # Every point was made by keyframe 0, which is not in the problem: no priors.
    assert len(problem.prior_point) == 0


def test_the_world_keyframe_is_fixed_inside_the_window():
    pm = _map_with([[0, 1], [0, 1]], n_points=2)
    problem, slots, _ = pm.window_problem(K, [0, 1])
    assert slots == [0, 1]
    assert problem.fixed.tolist() == [True, False]
    assert problem.prior_pose.tolist() == [0, 0]


def test_dropping_observations_follows_the_problem_order():
    # Point 0 is seen once, so the problem holds keyframe 0's views of points
    # 1 and 2, then keyframe 1's.
    pm = _map_with([[0, 1, 2], [1, 2]], n_points=3)
    problem, slots, point_ids = pm.window_problem(K, [0, 1])
    assert point_ids.tolist() == [1, 2]
    keep = np.ones(len(problem.obs_pose), dtype=bool)
    keep[2] = False  # keyframe 1's observation of point 1
    pm.drop_observations(slots, point_ids, keep)
    assert pm.keyframes[0].point_ids.tolist() == [0, 1, 2]
    assert pm.keyframes[1].point_ids.tolist() == [2]


def test_observation_counts_tell_triangulated_points_apart():
    pm = _map_with([[0, 1, 2], [1, 2], [2]], n_points=4)
    assert pm.observation_counts().tolist() == [1, 2, 3, 0]


def test_moving_a_keyframe_carries_the_points_only_it_sees():
    pm = _map_with([[0, 1], [1]], n_points=2)
    pm.xyz = np.array([[0.1, 0.0, 1.0], [0.0, 0.2, 1.0]])
    shifted = np.eye(4)
    shifted[0, 3] = 0.5  # the camera moved 0.5 m to -x in world terms
    pm.set_poses({0: shifted})
    # Point 0 (keyframe 0's alone) keeps its place in keyframe 0's view.
    in_view = pm.xyz[0] @ shifted[:3, :3].T + shifted[:3, 3]
    assert np.allclose(in_view, [0.1, 0.0, 1.0])
    # Point 1 is shared with keyframe 1, so only bundle adjustment moves it.
    assert np.allclose(pm.xyz[1], [0.0, 0.2, 1.0])
    assert np.allclose(pm.keyframes[0].cfw, shifted)
