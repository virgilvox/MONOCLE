"""Camera pose estimation for the opt-in loop-closed walk-around path.

The default Object scan tracks inside ``live.LiveWalkFusion``; this package is
the two-pass alternative a caller reaches by injecting an estimator into
``WalkaroundBackend`` (it regressed on real captures, see
backends/walkaround.py). The public surface is:

- base.FrameRef: an input frame (image path plus optional intrinsics).
- base.PoseResult: the (N, 4, 4) world-from-camera poses, with ``extrinsics()``
  to invert them into the camera-from-world form fusion expects.
- base.PoseEstimator: the interface a tracker implements.
- visual_odometry.OrbVisualOdometry: ORB visual odometry, up to scale.
- orb_pgo.OrbPgoPoseEstimator: the same chain with metric scale, loop closure,
  and pose-graph optimization.

Shared pieces live elsewhere: two-view geometry in ``geometry/two_view.py``,
gate thresholds in ``pose/gates.py``, metric scale in ``pose/metric_scale.py``.
"""

from .base import FrameRef, PoseEstimator, PoseResult
from .orb_pgo import OrbPgoPoseEstimator
from .visual_odometry import OrbVisualOdometry

__all__ = [
    "FrameRef",
    "PoseEstimator",
    "PoseResult",
    "OrbVisualOdometry",
    "OrbPgoPoseEstimator",
]
