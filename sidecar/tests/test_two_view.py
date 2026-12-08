"""Two-view geometry against a synthetic scene with a known motion."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.geometry.two_view import (
    camera_matrix,
    compose_camera_from_world,
    keypoint_array,
    ratio_matches,
    relative_pose,
)

K = camera_matrix({"fx": 500.0, "fy": 500.0, "cx": 320.0, "cy": 240.0})


def _project(points, rot, t):
    cam = points @ rot.T + t
    pix = cam @ K.T
    return pix[:, :2] / pix[:, 2:3]


def _scene(seed=0, count=200):
    rng = np.random.default_rng(seed)
    return np.column_stack((rng.uniform(-0.5, 0.5, count), rng.uniform(-0.4, 0.4, count), rng.uniform(1.5, 3.0, count)))


def _yaw(deg):
    a = np.radians(deg)
    return np.array([[np.cos(a), 0, np.sin(a)], [0, 1, 0], [-np.sin(a), 0, np.cos(a)]])


def test_relative_pose_recovers_a_known_motion():
    cv2 = pytest.importorskip("cv2")
    points = _scene()
    rot, t = _yaw(8.0), np.array([-0.2, 0.0, 0.02])
    pts_a = _project(points, np.eye(3), np.zeros(3))
    pts_b = _project(points, rot, t)
    pose = relative_pose(cv2, pts_a, pts_b, K, min_inliers=50)
    assert pose is not None
    assert np.allclose(pose.rot, rot, atol=1e-3)
    assert np.allclose(pose.unit_t, t / np.linalg.norm(t), atol=1e-3)
    assert pose.inliers.sum() >= 190


def test_relative_pose_rejects_too_few_points_or_inliers():
    cv2 = pytest.importorskip("cv2")
    points = _scene(count=30)
    pts_a = _project(points, np.eye(3), np.zeros(3))
    pts_b = _project(points, _yaw(5.0), np.array([-0.1, 0, 0]))
    assert relative_pose(cv2, pts_a[:4], pts_b[:4], K, min_inliers=0) is None
    assert relative_pose(cv2, pts_a, pts_b, K, min_inliers=31) is None


class _Match:
    def __init__(self, query, train, distance):
        self.queryIdx, self.trainIdx, self.distance = query, train, distance


class _Matcher:
    def __init__(self, pairs):
        self.pairs = pairs

    def knnMatch(self, a, b, k):  # noqa: N802 - OpenCV's name
        return self.pairs


def test_ratio_test_keeps_distinct_matches_only():
    desc = np.zeros((3, 32), dtype=np.uint8)
    pairs = [
        (_Match(0, 5, 10), _Match(0, 6, 40)),  # distinct: kept
        (_Match(1, 7, 30), _Match(1, 8, 31)),  # ambiguous: dropped
        (_Match(2, 9, 5),),  # one neighbour only: dropped
    ]
    idx_a, idx_b = ratio_matches(_Matcher(pairs), desc, desc, ratio=0.75, min_matches=1)
    assert idx_a.tolist() == [0] and idx_b.tolist() == [5]
    assert ratio_matches(_Matcher(pairs), desc, desc, ratio=0.75, min_matches=2) is None
    assert ratio_matches(_Matcher(pairs), None, desc, ratio=0.75, min_matches=1) is None
    assert ratio_matches(_Matcher(pairs), desc[:1], desc, ratio=0.75, min_matches=1) is None


def test_keypoint_array_accepts_keypoints_or_arrays():
    class _Kp:
        def __init__(self, x, y):
            self.pt = (x, y)

    assert keypoint_array([_Kp(1, 2), _Kp(3, 4)]).tolist() == [[1, 2], [3, 4]]
    assert keypoint_array([]).shape == (0, 2)
    assert keypoint_array(np.array([[5, 6]], dtype=np.float32)).dtype == np.float64


def test_composing_a_motion_moves_the_world_into_the_new_camera():
    rot, t = _yaw(10.0), np.array([0.1, 0.0, 0.0])
    cfw = compose_camera_from_world(np.eye(4), rot, t)
    world_point = np.array([0.0, 0.0, 2.0, 1.0])
    assert np.allclose((cfw @ world_point)[:3], rot @ world_point[:3] + t)
