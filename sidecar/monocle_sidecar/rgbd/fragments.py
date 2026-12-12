"""Markerless RGB-D scanning by fragments, loop closure and re-fusion.

The pipeline working offline reconstructions use (Choi, Zhou and Koltun,
"Robust Reconstruction of Indoor Scenes", CVPR 2015; Open3D's
reconstruction system):

1. Frames are placed by RGB-D odometry against a tracking keyframe, every
   frame, at the recording's full rate (projective odometry assumes small
   steps). ORB matches give a second start and choose between the two
   results, which keeps tracking where a floor fills the view.
2. Every ``frames_per_fragment`` frames close a fragment: loop pairs between
   its keyframes, a pose graph, and the fragment's surface
   (:mod:`.fragment`).
3. In :meth:`FragmentScanFusion.finish` the fragments are registered to each
   other, neighbours from odometry and the rest by global matching, and one
   pose graph places them all, pruning loop edges that disagree
   (:mod:`.fragment_graph`).
4. Every frame is fused again at its final pose. Fusing as frames arrive
   would bake the drift the loop closure removes into the surface.

This estimates poses from the depth itself, so it is the opt-in markerless
path (docs/FUSION-PLAN.md, section 2): it runs only when the user turns on
markerless tracking. Recordings that carry the device's own poses use those
instead (:mod:`.device_poses`).

Interface as the other engines: ``add_frame``, ``finish``, ``mesh``,
``placed_poses``, ``frame_count``, ``tracking``.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from ..backends.base import Cancelled
from ..fusion.frames import PosedDepthFrame
from .fragment import Fragment, FragmentBuilder
from .fragment_graph import place_fragments
from .pair_registration import (
    MAX_STEP_DEG,
    MAX_STEP_M,
    Features,
    PairResult,
    MIN_INLIERS,
    agreement,
    matched_points,
    odometry,
    odometry_option,
    orb_features,
    plausible_step,
    rigid_ransac,
    within,
)
from .scan import DEPTH_MAX_M, DEPTH_MIN_M, MIN_POINTS, clean_depth

# Odometry and the fragments' surfaces use depth out to here (Open3D's
# default); noise past it hurts more than the extra surface helps.
TRACK_MAX_M = 3.0
# Within a step the odometry fails, it is replaced by the last good motion,
# weighed this little so a loop edge can overrule it.
WEAK_INFORMATION = 1.0
# Result warnings (ScanWarning in @monoclejs/protocol). Odometry failing on
# more than this share of frames leaves guesses the loops may not fix.
TRACKING_GAPS = "tracking-gaps"
TRACKING_GAPS_SHARE = 0.01
# A new tracking keyframe once the camera is this far from the current one.
# Of 5 cm/5 degrees to 40 cm/30 degrees on two stretches of TUM teddy, this
# drifted least on both.
KEYFRAME_MOVE_M = 0.2
KEYFRAME_MOVE_DEG = 15.0
# A feature start this close to the motion guess is the same start: odometry
# runs once.
SAME_START_DEG = 2.0
SAME_START_M = 0.02

# Three or more fragments with no loop edge between any two: nothing checked
# the drift. A scan that never came back over itself has none to find.
UNCLOSED_LOOP = "unclosed-loop"


@dataclass(frozen=True)
class _Tracked:
    """What tracking keeps of a frame: the odometry image, its depth and ORB
    features at tracking resolution, the device's camera-from-world if it
    has one, and the tracking pose (tracking-from-camera)."""

    image: Any
    depth: np.ndarray
    features: Features
    device: np.ndarray | None
    track: np.ndarray


@dataclass(frozen=True)
class FragmentConfig:
    frames_per_fragment: int = 100
    keyframe_every: int = 5
    # Odometry and loop pairs run on every n-th pixel in each direction. On
    # TUM teddy, half resolution was 4.2 times faster than full with the same
    # error against the truth (11.3 mm against 11.0 mm over five frames);
    # Open3D's odometry is most of the engine's time. Surfaces still fuse at
    # full resolution.
    track_stride: int = 2
    # Whether tracking also drops depth-edge pixels, as fusion does. Off for
    # real sensors: on TUM teddy any edge stripping made tracking 3.4 to 5.5
    # times worse (frames 100 to 199: 51 mm kept, 173 mm stripped; 800 to 899:
    # 22 mm against 123 mm), and Open3D's reference pipeline keeps them. On
    # the rendered orbit, whose depth is dense with razor silhouettes, the
    # opposite holds: with edges kept Open3D's odometry returns no motion
    # for 10 degree steps and still reports success, colour term included.
    strip_tracking_edges: bool = False
    # The largest step between consecutive frames that is believed. The
    # defaults suit a full-rate stream; frames taken far apart need more.
    max_step_deg: float = MAX_STEP_DEG
    max_step_m: float = MAX_STEP_M
    # Voxel of each fragment's surface and of fragment-to-fragment matching.
    fragment_voxel_m: float = 0.006
    fragment_trunc_m: float = 0.04
    registration_voxel_m: float = 0.02
    # The final surface, as the other depth engine fuses it.
    voxel_m: float = 0.003
    trunc_m: float = 0.012
    seed: int = 0


class FragmentScanFusion:
    # Registering fragments and fusing every frame again is most of the work.
    finish_share = 0.5

    def __init__(self, session: Any, config: FragmentConfig = FragmentConfig()) -> None:
        import open3d as o3d

        self._o3d = o3d
        self._session = session
        self._config = config
        width, height = session.size
        k = np.asarray(session.k, dtype=np.float64)
        self._k = k
        self._intrinsic = o3d.camera.PinholeCameraIntrinsic(width, height, k[0, 0], k[1, 1], k[0, 2], k[1, 2])
        # Taking every n-th pixel from pixel 0 scales the intrinsics exactly.
        stride = config.track_stride
        self._track_k = k.copy()
        self._track_k[:2] /= stride
        tk = self._track_k
        self._track_intrinsic = o3d.camera.PinholeCameraIntrinsic(
            -(-width // stride), -(-height // stride), tk[0, 0], tk[1, 1], tk[0, 2], tk[1, 2]
        )
        self._option = odometry_option(o3d, DEPTH_MIN_M, TRACK_MAX_M)
        self._rng = np.random.default_rng(config.seed)
        self._fragments: list[Fragment] = []
        self._builder = self._new_builder(None)
        self._session_index: dict[int, int] = {}
        # the previous frame and the tracking keyframe
        self._previous: _Tracked | None = None
        self._key: _Tracked | None = None
        self._from_key = np.eye(4)  # the latest frame's current-from-key: the next start
        self._placed: dict[int, np.ndarray] = {}
        self._mesh: Any = None
        self.frame_count = 0
        self.failed_steps = 0
        self.empty_frames = 0
        self.loop_edges = 0
        self.tracking = "starting"

    @property
    def placed_poses(self) -> dict[int, np.ndarray]:
        """Camera-from-world per placed frame; known only after :meth:`finish`."""
        return self._placed

    def mesh(self) -> Any:
        return self._mesh

    @property
    def warnings(self) -> list[str]:
        """What the result should warn about the camera path, after finish."""
        out = []
        if self.frame_count and (self.failed_steps + self.empty_frames) > TRACKING_GAPS_SHARE * self.frame_count:
            out.append(TRACKING_GAPS)
        if len(self._fragments) >= 3 and self.loop_edges == 0:
            out.append(UNCLOSED_LOOP)
        return out

    def add_frame(self, image_path: Path) -> None:
        index = int(Path(image_path).stem.split("_")[-1])
        frame = self._session.frame(index)
        position = self.frame_count
        self.frame_count += 1
        # Range limits, and depth edges only if asked (see FragmentConfig).
        if self._config.strip_tracking_edges:
            depth = clean_depth(frame.depth_m, DEPTH_MIN_M, TRACK_MAX_M)
        else:
            raw = np.asarray(frame.depth_m, dtype=np.float32)
            depth = np.where((raw >= DEPTH_MIN_M) & (raw <= TRACK_MAX_M), raw, 0.0).astype(np.float32)
        if int((depth > 0).sum()) < MIN_POINTS:
            self.empty_frames += 1
            self.tracking = "lost"
            return
        self._session_index[position] = index
        stride = self._config.track_stride
        depth = np.ascontiguousarray(depth[::stride, ::stride])
        image = self._rgbd(frame.rgb[::stride, ::stride], depth)
        gray = _gray(image)
        features = orb_features(gray)
        if self._previous is None:
            step, track = None, np.eye(4)
            self._key = _Tracked(image, depth, features, frame.pose, track)
        else:
            step, track = self._step(_Tracked(image, depth, features, frame.pose, np.eye(4)))
        if step is not None and not step.success:
            self.failed_steps += 1
        if len(self._builder) >= self._config.frames_per_fragment:
            self._close_fragment()
            self._builder = self._new_builder(None if step is None else step.transform)
        self._builder.add(position, image, depth, gray, step, lambda _: features)
        self._previous = _Tracked(image, depth, features, frame.pose, track)
        self.tracking = "tracking" if step is None or step.success else "lost"

    def finish(
        self,
        progress: Callable[[float, str], None] | None = None,
        should_cancel: Callable[[], bool] | None = None,
    ) -> Any:
        if self._mesh is not None:
            return self._mesh
        report = progress or (lambda ratio, message: None)
        check = _checker(should_cancel)
        if len(self._builder):
            report(0.0, "closing the last fragment")
            self._close_fragment()
        if not self._fragments:
            return None
        report(0.05, f"placing {len(self._fragments)} fragments")
        world_from_fragment, self.loop_edges = place_fragments(
            self._o3d,
            self._fragments,
            self._config.registration_voxel_m,
            check,
            lambda ratio: report(0.05 + 0.45 * ratio, f"placing {len(self._fragments)} fragments"),
        )
        for fragment, world in zip(self._fragments, world_from_fragment):
            for position, pose in zip(fragment.positions, fragment.poses):
                self._placed[position] = np.linalg.inv(world @ pose)
        self._mesh = self._fuse_all(check, lambda ratio: report(0.5 + 0.5 * ratio, "fusing every frame at its final pose"))
        return self._mesh

    # ------------------------------------------------------------------

    def _new_builder(self, entry: np.ndarray | None) -> FragmentBuilder:
        return FragmentBuilder(
            self._o3d,
            self._track_intrinsic,
            self._track_k,
            self._option,
            self._config.keyframe_every,
            self._rng,
            entry=entry,
        )

    def _step(self, current: _Tracked) -> tuple[PairResult, np.ndarray]:
        """This frame's step from the previous one (this-from-previous) and
        its tracking pose (tracking-from-camera). ``current.track`` is
        ignored.

        The frame is tracked against the current tracking keyframe, not the
        previous frame, so odometry error adds up once per keyframe instead
        of once per frame; the step handed on is read off the two tracking
        poses. On TUM teddy frames 100 to 199 the raw chain's error fell from
        244 mm frame to frame to 39 to 50 mm. When that fails, the previous
        frame is tried from standing still, and this frame becomes the
        keyframe."""
        assert self._previous is not None and self._key is not None
        previous, key = self._previous, self._key
        if current.device is not None and key.device is not None:
            # A device that tracks itself gives the start.
            start = np.asarray(current.device) @ np.linalg.inv(key.device)
        else:
            start = self._from_key
        tracked = self._track(key, current, start)
        if tracked is not None:
            track = key.track @ np.linalg.inv(tracked.transform)
            step = np.linalg.inv(track) @ previous.track
            if self._plausible(step):
                self._from_key = tracked.transform
                if not within(tracked.transform, np.eye(4), KEYFRAME_MOVE_DEG, KEYFRAME_MOVE_M):
                    self._key, self._from_key = self._as_key(current, track), np.eye(4)
                return PairResult(True, step, tracked.information), track
        if current.device is not None and previous.device is not None:
            start = np.asarray(current.device) @ np.linalg.inv(previous.device)
        else:
            start = np.eye(4)
        fallback = odometry(self._o3d, previous.image, current.image, self._track_intrinsic, start, self._option)
        if fallback.success and self._plausible(fallback.transform):
            result = fallback
        else:
            # The start stands in, weakly; nothing wild is carried forward.
            result = PairResult(False, start, np.eye(6) * WEAK_INFORMATION)
        track = previous.track @ np.linalg.inv(result.transform)
        self._key, self._from_key = self._as_key(current, track), np.eye(4)
        return result, track

    def _track(self, key: _Tracked, current: _Tracked, start: np.ndarray) -> PairResult | None:
        """Current-from-key by odometry, or None when it fails.

        Odometry runs from the motion guess and, when ORB matches suggest a
        different start, from that too; the image matches then pick the
        result they agree with most. Depth alone cannot see a camera sliding
        along a floor that fills the view: on TUM teddy frames 900 to 999
        odometry from the guess alone tracked 23 of 101 degrees (188 mm off
        over 100 frames), and the vote brought it to 16 mm. Over four
        stretches of 100 frames the error went from 280 to 87 mm in all.
        Choosing by depth fit instead (ICP fitness) kept the wrong one."""
        pairs = matched_points(key.features, current.features, key.depth, current.depth, self._track_k)
        starts = [start]
        if pairs is not None:
            guess, inliers = rigid_ransac(pairs[0], pairs[1], self._rng)
            if inliers >= MIN_INLIERS and not within(guess, start, SAME_START_DEG, SAME_START_M):
                starts.insert(0, guess)
        results = [odometry(self._o3d, key.image, current.image, self._track_intrinsic, s, self._option) for s in starts]
        results = [r for r in results if r.success]
        if not results:
            return None
        if pairs is None or len(results) == 1:
            return results[0]
        return max(results, key=lambda r: agreement(r.transform, pairs))

    @staticmethod
    def _as_key(frame: _Tracked, track: np.ndarray) -> _Tracked:
        return _Tracked(frame.image, frame.depth, frame.features, frame.device, track)

    def _plausible(self, step: np.ndarray) -> bool:
        return plausible_step(step, self._config.max_step_deg, self._config.max_step_m)

    def _close_fragment(self) -> None:
        fragment = self._builder.close(self._fragment_cloud)
        self._fragments.append(fragment)

    def _fragment_cloud(self, positions: list[int], poses: list[np.ndarray]) -> Any:
        """The fragment's surface as a point cloud, in its own frame."""
        o3d = self._o3d
        volume = o3d.pipelines.integration.ScalableTSDFVolume(
            voxel_length=self._config.fragment_voxel_m,
            sdf_trunc=self._config.fragment_trunc_m,
            color_type=o3d.pipelines.integration.TSDFVolumeColorType.RGB8,
        )
        for position, pose in zip(positions, poses):
            frame = self._session.frame(self._session_index[position])
            depth = clean_depth(frame.depth_m, DEPTH_MIN_M, TRACK_MAX_M)
            color = o3d.geometry.RGBDImage.create_from_color_and_depth(
                o3d.geometry.Image(np.ascontiguousarray(frame.rgb)),
                o3d.geometry.Image(depth),
                depth_scale=1.0,
                depth_trunc=TRACK_MAX_M,
                convert_rgb_to_intensity=False,
            )
            volume.integrate(color, self._intrinsic, np.linalg.inv(pose))
        # Kept only for registration, whose finest ICP scale is a quarter of
        # its voxel: thin it to that now, or a long scan holds a dense room
        # per fragment in memory.
        return volume.extract_point_cloud().voxel_down_sample(self._config.registration_voxel_m / 4)

    def _fuse_all(self, check: Callable[[], None], report: Callable[[float], None]) -> Any:
        from ..fusion.tsdf_volume import TsdfVolume

        volume = TsdfVolume(self._config.voxel_m, self._config.trunc_m, DEPTH_MAX_M, color=True)
        width, height = self._session.size
        intr = {"fx": self._k[0, 0], "fy": self._k[1, 1], "cx": self._k[0, 2], "cy": self._k[1, 2], "width": float(width), "height": float(height)}
        positions = sorted(self._placed)
        for done, position in enumerate(positions, start=1):
            check()
            frame = self._session.frame(self._session_index[position])
            depth = clean_depth(frame.depth_m, DEPTH_MIN_M, DEPTH_MAX_M)
            volume.integrate(PosedDepthFrame(depth=depth, intrinsics=intr, pose=self._placed[position], color=frame.rgb))
            report(done / len(positions))
        return volume.extract()

    def _rgbd(self, rgb: np.ndarray, depth: np.ndarray) -> Any:
        o3d = self._o3d
        return o3d.geometry.RGBDImage.create_from_color_and_depth(
            o3d.geometry.Image(np.ascontiguousarray(rgb)),
            o3d.geometry.Image(depth),
            depth_scale=1.0,
            depth_trunc=TRACK_MAX_M,
            convert_rgb_to_intensity=True,
        )


def _gray(image: Any) -> np.ndarray:
    """The 8-bit grey of an intensity RGBDImage (ORB wants 8 bits)."""
    return np.clip(np.asarray(image.color) * 255.0, 0, 255).astype(np.uint8)


def _checker(should_cancel: Callable[[], bool] | None) -> Callable[[], None]:
    def check() -> None:
        if should_cancel is not None and should_cancel():
            raise Cancelled()

    return check
