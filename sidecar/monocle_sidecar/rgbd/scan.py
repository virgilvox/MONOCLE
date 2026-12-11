"""Classical depth-camera scanning: measured depth, tracked, fused.

No model guesses depth here. Each frame is placed against the last keyframe
with Open3D's RGB-D odometry (photometric and geometric terms together,
coarse to fine), starting from a constant-velocity guess or, on a device that
tracks itself (ARKit), from its motion since that keyframe. The first frame
is the world origin. Depth is then fused into the TSDF.

Measured against ground truth: a rendered orbit with exact depth, 0.03
degrees worst rotation error and 0.4 mm path error over 36 frames; ETH3D's
real ``plant_1`` (70 frames), 0.56 degrees and 2.1 mm, at about 0.26 s a
frame on an M1. ETH3D's ``mannequin_head`` still loses track at frame 146 of
664, in a dark, blurred close-up of a nearly flat torso.

``refine=True`` adds point-to-plane ICP against the keyframes' points
(frame-to-model, as in KinectFusion). It carried the mannequin to frame 192
but cost accuracy on clean data (4 degrees on the rendered orbit, against
0.03), so it is off by default. Loop closure with a pose graph is the
missing piece for long scans.

Open3D's tensor SLAM pipeline does this in one call, but its macOS CPU build
lacks the bilateral filter it needs, so this uses the legacy API.

Interface as the other engines: ``add_frame``, ``finish``, ``mesh``,
``placed_poses``, ``frame_count``, ``tracking``.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..fusion.frames import PosedDepthFrame
from ..tracking.frame import drop_depth_edges
from .session import RgbdFrame, Session

# Depth past this is too noisy on consumer sensors to help a small object's
# surface, so it is not fused. Tracking uses depth out to TRACK_MAX_M: the
# room behind the object holds the camera's position when the object alone
# fills little of the view (the ETH3D mannequin lost track at 1.5 m).
DEPTH_MAX_M = 1.5
TRACK_MAX_M = 4.0
DEPTH_MIN_M = 0.1
# A new keyframe once the camera has turned or moved this much.
KEYFRAME_ROT_DEG = 10.0
KEYFRAME_MOVE_M = 0.05
# Frame-to-model ICP: model points within this of the frame's points pair up.
ICP_MAX_DIST_M = 0.02
ICP_VOXEL_M = 0.004
# The share of a frame's points the map must explain for its ICP pose to
# replace the odometry pose. Kept low: a frame that sees new surface has
# points the map cannot match yet, and that is not a tracking failure.
MIN_FITNESS = 0.1
# Fewer measured points than this and a frame cannot be placed by geometry.
MIN_POINTS = 200


class RgbdScanFusion:
    def __init__(
        self,
        session: Session,
        voxel_size: float = 0.003,
        sdf_trunc: float = 0.012,
        depth_max: float = DEPTH_MAX_M,
        refine: bool = False,
    ) -> None:
        from ..fusion.tsdf_volume import TsdfVolume

        self._volume = TsdfVolume(voxel_size, sdf_trunc, depth_max, color=True)
        import open3d as o3d

        self._o3d = o3d
        self._session = session
        self._depth_max = depth_max
        self._refine = refine
        width, height = session.size
        k = session.k
        self._intrinsic = o3d.camera.PinholeCameraIntrinsic(width, height, k[0, 0], k[1, 1], k[0, 2], k[1, 2])
        # (rgbd image, world-from-camera, device world-from-camera or None) of the last keyframe
        self._key: Any = None
        self._map: Any = None  # keyframe points in world coordinates, for ICP
        self._last_wfc: np.ndarray | None = None
        self._motion = np.eye(4)  # last frame-to-frame motion, the next guess
        self._placed: dict[int, np.ndarray] = {}
        self.frame_count = 0
        self.tracking = "starting"

    @property
    def placed_poses(self) -> dict[int, np.ndarray]:
        return self._placed

    def add_frame(self, image_path: Path) -> None:
        index = int(Path(image_path).stem.split("_")[-1])
        frame = self._session.frame(index)
        position = self.frame_count
        self.frame_count += 1
        track_depth = clean_depth(frame.depth_m, DEPTH_MIN_M, TRACK_MAX_M)
        depth = np.where(track_depth <= self._depth_max, track_depth, 0.0).astype(np.float32)
        image = self._rgbd(frame.rgb, track_depth)
        wfc = self._place(image, track_depth, frame)
        if wfc is None:
            self.tracking = "lost"
            return
        self.tracking = "tracking"
        if self._last_wfc is not None:
            self._motion = np.linalg.inv(self._last_wfc) @ wfc
        self._last_wfc = wfc
        cfw = np.linalg.inv(wfc)
        self._placed[position] = cfw
        self._volume.integrate(PosedDepthFrame(depth=depth, intrinsics=self._intr_dict(), pose=cfw, color=frame.rgb))
        if self._key is None or _moved(self._key[1], wfc):
            self._key = (image, wfc, None if frame.pose is None else np.linalg.inv(frame.pose))
            if self._refine:
                self._add_to_map(track_depth, wfc)

    def mesh(self) -> Any:
        return self._volume.extract()

    def finish(self) -> Any:
        return self._volume.extract()

    def _place(self, image: Any, depth: np.ndarray, frame: RgbdFrame) -> np.ndarray | None:
        """World-from-camera of a new frame, or None when it cannot be placed.

        The first frame defines the world, as in every other engine: the
        export turns that OpenCV frame (y down) upright. A device's absolute
        pose would put the scan in its own world instead (ARKit's is y up), and
        the export would turn it upside down, so device poses only ever give
        the motion between frames."""
        if self._key is None:
            return np.eye(4)
        key_image, key_wfc, key_device = self._key
        if frame.pose is not None and key_device is not None:
            # The device's own motion since the keyframe. Its absolute pose
            # would carry all the drift between its world and ours.
            start = np.linalg.inv(key_device) @ np.linalg.inv(frame.pose)
        else:
            start = np.linalg.inv(key_wfc) @ (self._last_wfc @ self._motion)
        odometry = self._o3d.pipelines.odometry
        ok, key_from_frame, _ = odometry.compute_rgbd_odometry(
            image,
            key_image,
            self._intrinsic,
            start,
            odometry.RGBDOdometryJacobianFromHybridTerm(),
            odometry.OdometryOption(),
        )
        if not ok:
            return None
        wfc = key_wfc @ key_from_frame
        if self._refine:
            refined = self._to_model(depth, wfc)
            if refined is not None:
                wfc = refined
        return wfc

    def _to_model(self, depth: np.ndarray, wfc: np.ndarray) -> np.ndarray | None:
        """Refine against the keyframes' surface with point-to-plane ICP."""
        if self._map is None:
            return wfc
        o3d = self._o3d
        cloud = self._cloud(depth)
        if len(cloud.points) < MIN_POINTS:
            return None
        result = o3d.pipelines.registration.registration_icp(
            cloud, self._map, ICP_MAX_DIST_M, wfc, o3d.pipelines.registration.TransformationEstimationPointToPlane()
        )
        if result.fitness < MIN_FITNESS:
            return None
        return np.asarray(result.transformation)

    def _cloud(self, depth: np.ndarray) -> Any:
        """The frame's points in camera coordinates, thinned, with normals
        facing the camera."""
        o3d = self._o3d
        cloud = o3d.geometry.PointCloud.create_from_depth_image(
            o3d.geometry.Image(depth), self._intrinsic, depth_scale=1.0, depth_trunc=TRACK_MAX_M
        ).voxel_down_sample(ICP_VOXEL_M)
        if len(cloud.points) < MIN_POINTS:
            return cloud
        cloud.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=ICP_VOXEL_M * 4, max_nn=30))
        cloud.orient_normals_towards_camera_location(np.zeros(3))
        return cloud

    def _add_to_map(self, depth: np.ndarray, wfc: np.ndarray) -> None:
        cloud = self._cloud(depth)
        if not cloud.has_normals():
            return
        cloud.transform(wfc)
        merged = cloud if self._map is None else self._map + cloud
        self._map = merged.voxel_down_sample(ICP_VOXEL_M)

    def _rgbd(self, rgb: np.ndarray, depth: np.ndarray) -> Any:
        o3d = self._o3d
        return o3d.geometry.RGBDImage.create_from_color_and_depth(
            o3d.geometry.Image(np.ascontiguousarray(rgb)),
            o3d.geometry.Image(depth),
            depth_scale=1.0,
            depth_trunc=TRACK_MAX_M,
            convert_rgb_to_intensity=True,
        )

    def _intr_dict(self) -> dict[str, float]:
        k = self._session.k
        width, height = self._session.size
        return {"fx": k[0, 0], "fy": k[1, 1], "cx": k[0, 2], "cy": k[1, 2], "width": float(width), "height": float(height)}


def clean_depth(depth_m: np.ndarray, near: float, far: float) -> np.ndarray:
    """Depth with readings outside ``[near, far]`` and flying pixels on depth
    edges removed."""
    depth = np.where((depth_m >= near) & (depth_m <= far), depth_m, 0.0).astype(np.float32)
    return drop_depth_edges(depth)


def _moved(key_wfc: np.ndarray, wfc: np.ndarray) -> bool:
    delta = np.linalg.inv(key_wfc) @ wfc
    angle = np.degrees(np.arccos(np.clip((np.trace(delta[:3, :3]) - 1) / 2, -1.0, 1.0)))
    return angle > KEYFRAME_ROT_DEG or float(np.linalg.norm(delta[:3, 3])) > KEYFRAME_MOVE_M
