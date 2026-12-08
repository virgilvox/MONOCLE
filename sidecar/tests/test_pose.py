"""Tests for the PoseResult container. Numpy only, so they always run."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.pose import PoseResult


def test_extrinsics_invert_world_from_camera() -> None:
    pose = np.eye(4)
    pose[:3, 3] = [0.1, 0.2, 0.3]
    result = PoseResult(poses=pose[np.newaxis])
    assert len(result) == 1
    np.testing.assert_allclose(result.extrinsics()[0] @ pose, np.eye(4), atol=1e-12)


def test_pose_result_rejects_wrong_shape() -> None:
    with pytest.raises(ValueError, match="shape"):
        PoseResult(poses=np.zeros((4, 4)))
