"""Placing frames against a triangulated map: the object scan's camera tracker.

Given prepared frames (:mod:`.frame`), the tracker decides where each camera
was and keeps the map those poses come from. It knows nothing about fusion.

* **PnP against a map.** Every frame after the first is placed by matching its
  keypoints to map points seen by recent keyframes and solving PnP, falling
  back to the whole map to relocalize after a lost stretch.
* **Bundle adjustment.** Map points start at the depth model's depth, which on
  a small object is a centimeter off: enough to put PnP degrees off (2 to 5
  per step on the fixtures, against 0.2 to 0.9 with exact depth). Each new
  keyframe triggers a windowed adjustment that triangulates the points from
  every view that saw them. The depth stays in as a weak prior that holds the
  scale: at a 5% sigma it held the model's errors in (1.8 to 2.8 degrees per
  step); at 50% the triangulation wins (0.6 to 1.3).

How the map starts: tracking the whole scene, the first pair with enough
parallax calibrates the depth model's affine by triangulation, as
LiveWalkFusion does. Tracking only the object, that essential matrix is
unreliable (5 to 23 degrees off on orbit-box: an object filling a tenth of the
frame is too narrow a view), so the first frame with enough object becomes the
world, its depth scaled so the object's median depth is the 0.4 m the fusion
constants assume. That takes the model's shift as zero; adjustment and each
frame's own depth fit correct what they can.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from ..geometry.bundle import bundle_adjust
from ..geometry.pnp import backproject, camera_to_world, solve_pnp
from ..geometry.two_view import hamming_matcher, ratio_matches, relative_pose
from ..pose.metric_scale import (
    TARGET_MEDIAN_DEPTH_M,
    DepthAffine,
    calibrate_depth_affine,
    median_displacement,
    sample_nearest,
    triangulate,
)
from .depth_fit import scale_to_points
from .frame import Frame, drop_depth_edges
from .point_map import Keyframe, PointMap

# A frame whose depth scale (against the map) jumps by more than this from the
# previous keyframe's is more likely misplaced than drifted, so it is not used.
# The band is per step: measured against the first frame it rejected real drift
# (the turntable book's scale climbed 1.17, 1.28, 1.37 as it turned edge-on).
SCALE_STEP_BAND = (0.8, 1.25)
# Relocalizing against the whole map must find this many times the usual
# inliers. A wrong match there costs every later frame: on the turntable book,
# an edge-on stretch lost two frames and the third relocalized on 22 inliers to
# a pose 122 degrees off. Missing a frame is cheap; a wrong one is not.
RELOCALIZE_INLIER_FACTOR = 3
# The object must cover at least this many depth-grid pixels to start on.
MIN_OBJECT_PIXELS = 50
# Bundle adjustment settings, from a sweep on the turntable and orbit fixtures
# with Depth Anything V2 depth (see the module docstring).
DEPTH_PRIOR_SIGMA = 0.5
HUBER_PX = 1.0


class ObjectTracker:
    """Places frames and keeps the map. ``track`` returns ``"starting"``,
    ``"tracking"``, or ``"lost"``.

    Args:
        cv2: the OpenCV module.
        start_on_object: start from one masked frame (object tracking) rather
            than a two-view calibration (scene tracking).
    """

    def __init__(
        self,
        cv2: Any,
        start_on_object: bool,
        ratio: float = 0.8,
        bootstrap_min_matches: int = 15,
        bootstrap_min_parallax_px: float = 2.5,
        min_inliers: int = 12,
        window: int = 8,
        adjust_iterations: int = 8,
    ) -> None:
        self._cv2 = cv2
        self._start_on_object = start_on_object
        self._matcher = hamming_matcher(cv2)
        self._ratio = ratio
        self._boot_min_matches = bootstrap_min_matches
        self._boot_min_parallax = bootstrap_min_parallax_px
        self._min_inliers = min_inliers
        self.window = window
        self._adjust_iterations = adjust_iterations
        self.map = PointMap()
        # The shared disparity-to-depth map fixed when the map starts.
        self.affine: DepthAffine | None = None
        self._k: np.ndarray | None = None
        self._anchor: Frame | None = None
        self._last_scale = 1.0
        # Camera-from-world of every placed frame by its index, refined as
        # adjustment runs.
        self.placed_poses: dict[int, np.ndarray] = {}

    def track(self, frame: Frame) -> str:
        if self.affine is None:
            started = self._start_object(frame) if self._start_on_object else self._start_two_view(frame)
            return "tracking" if started else "starting"
        return "tracking" if self._place(frame) else "lost"

    def settled(self) -> list[Keyframe]:
        """Keyframes outside the adjustment window: their poses no longer move."""
        return self.map.keyframes[: max(0, len(self.map.keyframes) - self.window)]

    # Starting the map ------------------------------------------------------

    def _start_object(self, frame: Frame) -> bool:
        """Make this frame the world if it shows enough of the object."""
        mask = frame.grid_mask
        if mask is None or int(mask.sum()) < MIN_OBJECT_PIXELS or len(frame.pixels) < self._min_inliers:
            return False
        disparity = frame.disparity[mask]
        disparity = disparity[np.isfinite(disparity) & (disparity > 0)]
        if disparity.size == 0:
            return False
        self.affine = DepthAffine(a=1.0 / (TARGET_MEDIAN_DEPTH_M * float(np.median(disparity))), b=0.0)
        return self._add_first_keyframe(frame)

    def _start_two_view(self, frame: Frame) -> bool:
        """Calibrate the depth affine from the first pair with enough parallax,
        then place the pair's second frame against the first."""
        anchor = self._anchor
        if anchor is None:
            self._anchor = frame
            return False
        matched = ratio_matches(
            self._matcher, anchor.descriptors, frame.descriptors, self._ratio, self._boot_min_matches
        )
        if matched is None:
            # The view has moved on from the anchor: start over from here.
            self._anchor = frame
            return False
        affine = self._calibrate(anchor, frame, matched)
        if affine is None:
            return False
        self.affine = affine
        self._anchor = None
        if not self._add_first_keyframe(anchor):
            return False
        self._place(frame)
        return True

    def _calibrate(self, anchor: Frame, frame: Frame, matched) -> DepthAffine | None:
        a_pts, f_pts = anchor.pixels[matched[0]], frame.pixels[matched[1]]
        if median_displacement(a_pts, f_pts) / frame.step < self._boot_min_parallax:
            return None
        pose = relative_pose(self._cv2, a_pts, f_pts, frame.k, self._boot_min_matches)
        if pose is None:
            return None
        a_in, f_in = a_pts[pose.inliers], f_pts[pose.inliers]
        points, valid = triangulate(frame.k, pose.rot, pose.unit_t, a_in, f_in)
        if int(valid.sum()) < self._boot_min_matches:
            return None
        samples = sample_nearest(anchor.disparity, a_in[valid] / anchor.step)
        return calibrate_depth_affine(samples, points[valid, 2])

    def _add_first_keyframe(self, frame: Frame) -> bool:
        self._k = frame.k
        none = np.zeros(0, dtype=np.int64)
        self._add_keyframe(frame, np.eye(4), 1.0, none, none)
        if len(self.map) >= self._min_inliers:
            return True
        # No keypoints landed on valid depth: nothing to track against yet.
        self.affine = None
        self.map = PointMap()
        self._last_scale = 1.0
        self.placed_poses.clear()
        return False

    # Placing frames --------------------------------------------------------

    def _place(self, frame: Frame) -> bool:
        """Place the frame against points seen by recent keyframes, or the whole
        map if that fails (relocalizing after a lost stretch)."""
        recent = self.map.keyframes[-self.window :]
        placed = self._locate(frame, self.map.seen_by(recent), self._min_inliers)
        if placed is None and len(self.map.keyframes) > self.window:
            placed = self._locate(
                frame, np.arange(len(self.map)), self._min_inliers * RELOCALIZE_INLIER_FACTOR
            )
        if placed is None:
            return False
        cfw, frame_idx, point_ids = placed
        scale = scale_to_points(
            self.affine, frame.disparity, frame.step, cfw, frame.pixels[frame_idx], self.map.xyz[point_ids]
        )
        lo, hi = SCALE_STEP_BAND
        if scale is None or not lo <= scale / self._last_scale <= hi:
            return False
        self._add_keyframe(frame, cfw, scale, frame_idx, point_ids)
        self._adjust()
        return True

    def _locate(self, frame: Frame, candidates: np.ndarray, min_inliers: int):
        frame_idx, point_ids = self.map.match(self._matcher, frame.descriptors, candidates, self._ratio)
        if len(frame_idx) < min_inliers:
            return None
        solved = solve_pnp(self._cv2, self.map.xyz[point_ids], frame.pixels[frame_idx], frame.k, min_inliers)
        if solved is None:
            return None
        return solved.cfw, frame_idx[solved.inliers], point_ids[solved.inliers]

    # Keyframes and adjustment ---------------------------------------------

    def _add_keyframe(
        self, frame: Frame, cfw: np.ndarray, scale: float, frame_idx: np.ndarray, point_ids: np.ndarray
    ) -> None:
        """Record the frame's matches as observations and start new points from
        its depth at every keypoint that matched nothing. The map takes depth
        at every keypoint, masked or not: tracking the scene while fusing only
        the object needs the scene's points."""
        position = len(self.map.keyframes)
        pixels = frame.pixels
        ids, observed = point_ids, pixels[frame_idx]
        if len(frame_idx):
            self.map.descriptors[point_ids] = frame.descriptors[frame_idx]
        if frame.descriptors is not None and len(pixels):
            depth = drop_depth_edges(self.affine.depth(frame.disparity) * np.float32(scale))
            z = sample_nearest(depth, pixels / frame.step)
            fresh = np.ones(len(pixels), dtype=bool)
            fresh[frame_idx] = False
            fresh &= z > 0
            world = camera_to_world(backproject(pixels[fresh], z[fresh], frame.k), cfw)
            new_ids = self.map.add_points(world, frame.descriptors[fresh], position, z[fresh])
            ids = np.concatenate((ids, new_ids))
            observed = np.vstack((observed, pixels[fresh]))
        self.map.keyframes.append(Keyframe(frame.index, cfw.copy(), ids, observed, frame=frame))
        self._last_scale = scale
        self.placed_poses[frame.index] = cfw.copy()

    def _adjust(self) -> None:
        count = len(self.map.keyframes)
        window = list(range(max(0, count - self.window), count))
        built = self.map.window_problem(self._k, window, huber_px=HUBER_PX, depth_sigma_rel=DEPTH_PRIOR_SIGMA)
        if built is None:
            return
        problem, slots, point_ids = built
        if problem.fixed.all():
            return
        result = bundle_adjust(problem, self._adjust_iterations)
        if not np.isfinite(result.final_cost) or result.final_cost > result.initial_cost:
            return
        moved = {position: result.poses[slot] for slot, position in enumerate(slots) if not problem.fixed[slot]}
        self.map.set_poses(moved)
        for position, cfw in moved.items():
            self.placed_poses[self.map.keyframes[position].index] = cfw.copy()
        self.map.xyz[point_ids] = result.points
        self.map.drop_observations(slots, point_ids, result.inliers)
