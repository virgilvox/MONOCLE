"""RGB-D scanning at the poses the device recorded: no tracking at all.

A phone that tracks itself (ARKit in Stray Scanner, Record3D) stores each
frame's pose beside its depth. Those poses are the default pose source for
such recordings (docs/FUSION-PLAN.md, section 2): nothing is estimated from
the depth, so the default path stays outside the tracking claims, and
ARKit's visual-inertial tracking does not drift the way odometry does.

The scan's world is the first posed frame's camera, as in every other
engine, so the export turns it upright the same way; the device's own world
(ARKit's is y up) only supplies the motion between frames.

Interface as the other engines: ``add_frame``, ``finish``, ``mesh``,
``placed_poses``, ``frame_count``, ``tracking``.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..fusion.frames import PosedDepthFrame
from .scan import DEPTH_MAX_M, DEPTH_MIN_M, clean_depth


# Result warning (ScanWarning in @monoclejs/protocol): frames left out.
MISSING_POSES = "missing-poses"
# A phone's export can miss the odd pose (a dropped row in Stray's
# odometry.csv); those frames are skipped rather than the recording refused.
DEVICE_POSE_SHARE = 0.9


def has_device_poses(session: Any) -> bool:
    """Whether the device recorded a pose for nearly every frame."""
    count = getattr(session, "count", 0)
    poses = getattr(session, "sensor_poses", {})
    posed = sum(1 for i in range(count) if i in poses)
    return count > 0 and posed >= DEVICE_POSE_SHARE * count


class DevicePoseFusion:
    def __init__(self, session: Any, voxel_size: float = 0.003, sdf_trunc: float = 0.012) -> None:
        from ..fusion.tsdf_volume import TsdfVolume

        self._session = session
        self._volume = TsdfVolume(voxel_size, sdf_trunc, DEPTH_MAX_M, color=True)
        width, height = session.size
        k = np.asarray(session.k, dtype=np.float64)
        self._intr = {"fx": k[0, 0], "fy": k[1, 1], "cx": k[0, 2], "cy": k[1, 2], "width": float(width), "height": float(height)}
        self._origin: np.ndarray | None = None  # world-from-camera of the first frame, in the device's world
        self._placed: dict[int, np.ndarray] = {}
        self.frame_count = 0
        self.skipped = 0
        self.tracking = "starting"

    @property
    def placed_poses(self) -> dict[int, np.ndarray]:
        return self._placed

    @property
    def warnings(self) -> list[str]:
        return [MISSING_POSES] if self.skipped else []

    def add_frame(self, image_path: Path) -> None:
        index = int(Path(image_path).stem.split("_")[-1])
        frame = self._session.frame(index)
        position = self.frame_count
        self.frame_count += 1
        if frame.pose is None:
            self.skipped += 1
            return
        device_cfw = np.asarray(frame.pose, dtype=np.float64)
        if self._origin is None:
            self._origin = np.linalg.inv(device_cfw)
        # Camera-from-world in the scan's world (the first camera's frame).
        cfw = device_cfw @ self._origin
        self._placed[position] = cfw
        depth = clean_depth(frame.depth_m, DEPTH_MIN_M, DEPTH_MAX_M)
        self._volume.integrate(PosedDepthFrame(depth=depth, intrinsics=self._intr, pose=cfw, color=frame.rgb))
        self.tracking = "tracking"

    def mesh(self) -> Any:
        return self._volume.extract()

    def finish(self) -> Any:
        return self._volume.extract()
