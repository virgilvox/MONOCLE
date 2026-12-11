"""Experimental live walk-around fusion: a mesh that forms as you scan.

This drives an incremental reconstruction so a preview can grow frame by frame
while the user moves the camera. For each new keyframe it estimates the camera
pose with ORB visual odometry, predicts up-to-scale depth with Depth Anything V2,
ties both onto a single metric scale, and integrates the posed depth into a
persistent TSDF volume, then extracts the current mesh.

The scale tie is the whole game. Monocular VO recovers translation only up to an
unknown scale, and monocular depth is affine-invariant, so fusing them naively
gives an incoherent volume (the cause of the old garbled scans). The engine now
calibrates one disparity-to-depth affine from the first well-conditioned pair and
freezes it, so every frame shares one metric, then derives each camera baseline
from that depth. See ``pose/metric_scale.py`` for the geometry.

It is honest about what it is: a preview, not metrology. VO has no loop closure,
so error still accumulates over a long path, and the absolute scale is arbitrary
(the first baseline defines the unit). But a fixed surface now lands in the same
place from every view, which is what lets the volume converge instead of smear.

The heavy dependencies (OpenCV, Open3D, onnxruntime) load lazily so the module
import stays cheap.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import numpy as np

from .core.project import intrinsics_for
from .fusion.frames import PosedDepthFrame
from .pose.gates import LIVE_GATES
from .pose.metric_scale import (
    calibrate_depth_affine,
    median_displacement,
    sample_nearest,
    translation_scale,
    triangulate,
)
from .geometry.two_view import (
    camera_matrix,
    compose_camera_from_world,
    hamming_matcher,
    keypoint_array,
    ratio_matches,
    relative_pose,
)


class DepthRunner:
    """Per-frame Depth Anything V2 disparity at a bounded working resolution.

    Returns the model's raw up-to-scale disparity (inverse depth) strided to the
    depth grid, NOT metric depth: the walk-around calibrates one global
    disparity-to-depth mapping across the whole capture, so mapping per frame
    here would be the very inconsistency that garbled fusion.

    With ``cache_dir``, each frame's grid disparity is stored under a key built
    from its pixels, the model, its input size, and the grid size. A live scan
    and the Object scan share the session's folder but not its entries: the
    live preview runs the model at a smaller input (``LIVE_INPUT_SIZE``), so
    the final scan computes its own depth. What the cache saves is a fuse that
    runs again on the same frames, after a cancel or with other settings.
    """

    def __init__(
        self,
        frames_dir: Path | None = None,
        mesh_max_dim: int = 224,
        cache_dir: Path | None = None,
        input_size: int | None = None,
    ) -> None:
        from .models.depth.da2_onnx import require_runtime, shared_model
        from .pipelines.cache import ArrayCache

        self._np = require_runtime()[0]
        from .models.depth.da2_onnx import INPUT_SIZE

        self._model = shared_model()
        self._mesh_max_dim = mesh_max_dim
        self._input_size = input_size or INPUT_SIZE
        # Real intrinsics live in framesDir/intrinsics.json; fall back to a guess
        # only when the capture did not write them.
        self._frames_dir = Path(frames_dir) if frames_dir is not None else Path(".")
        self._cache = ArrayCache(Path(cache_dir) / "depth") if cache_dir is not None else None
        model_path = Path(self._model.model_path)
        size = model_path.stat().st_size if model_path.exists() else 0
        # The input size is part of the key: a live preview's quicker depth
        # must not stand in for the final scan's.
        self._model_id = f"{model_path.name}:{size}:{self._input_size}"

    def run(self, image: Any) -> tuple[Any, Any, dict]:
        """Return (disparity, rgb, intrinsics) on the depth grid, aligned for fusion."""
        np = self._np
        width, height = image.size
        rgb = np.asarray(image, dtype=np.uint8)
        intrinsics = intrinsics_for(self._frames_dir, width, height)
        step = max(1, math.ceil(max(height, width) / max(1, self._mesh_max_dim)))
        disparity = self._grid_disparity(image, rgb, step)
        h, w = disparity.shape[:2]
        intr = {
            "fx": intrinsics["fx"] / step,
            "fy": intrinsics["fy"] / step,
            "cx": intrinsics["cx"] / step,
            "cy": intrinsics["cy"] / step,
            "width": float(w),
            "height": float(h),
        }
        return disparity, rgb[::step, ::step], intr

    def _grid_disparity(self, image: Any, rgb: Any, step: int) -> Any:
        key = None
        if self._cache is not None:
            from .pipelines.cache import hash_array, hash_bytes

            key = hash_bytes(f"{hash_array(rgb)}|{self._model_id}|{step}".encode())
            cached = self._cache.get(key)
            if cached is not None:
                return cached
        disparity = self._model.disparity(image, self._input_size)[::step, ::step].astype(self._np.float32)
        if self._cache is not None and key is not None:
            self._cache.put(key, disparity)
        return disparity


class LiveWalkFusion:
    """Incremental TSDF fusion of a monocular walk-around, one keyframe at a time.

    Call ``add_frame`` per keyframe; it returns the current fused mesh, or None
    until the pose track calibrates a metric scale (which needs one pair with real
    parallax) and the first geometry integrates. Experimental.
    """

    def __init__(
        self,
        depth_runner: DepthRunner | None = None,
        frames_dir: Path | None = None,
        voxel_size: float = 0.006,
        sdf_trunc: float = 0.03,
        depth_trunc: float = 3.0,
        n_features: int = 1500,
        # Gate defaults come from the shared live set; see pose/gates.py for why
        # they are looser than the offline path's.
        ratio: float = LIVE_GATES.ratio,
        min_matches: int = LIVE_GATES.min_matches,
        min_parallax_px: float = LIVE_GATES.min_parallax_px,
    ) -> None:
        import os

        # OpenMP coexistence. OpenCV, Open3D, and onnxruntime each ship their own
        # libomp; a bad init order can segfault Open3D's TSDF integration (OMP
        # #179) and a duplicate load can abort the process (OMP #15), either of
        # which kills the sidecar with no traceback. The real fix lives at the
        # sidecar entry point (__main__._pin_openmp_runtime imports Open3D before
        # any request can load cv2, and sets KMP_DUPLICATE_LIB_OK first). These
        # setdefaults and the Open3D-before-cv2 order below are a fallback for when
        # LiveWalkFusion is constructed directly (tests, embedding) without going
        # through that entry point.
        os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
        os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")

        from .fusion.tsdf_volume import TsdfVolume

        # Constructing the volume imports Open3D, which pins its OpenMP before cv2 loads.
        self._volume = TsdfVolume(voxel_size, sdf_trunc, depth_trunc, color=True)
        import cv2

        self._cv2 = cv2
        self._depth = depth_runner or DepthRunner(frames_dir=frames_dir)
        self._orb = cv2.ORB_create(n_features)
        self._matcher = hamming_matcher(cv2)
        self._ratio = ratio
        self._min_matches = min_matches
        self._min_parallax_px = min_parallax_px

        # One disparity-to-metric-depth affine, frozen once calibrated, shared by
        # every frame. Until it exists no frame can be placed in a common metric.
        self._affine = None
        # The first camera to integrate defines the world frame.
        self._cfw = np.eye(4, dtype=np.float64)
        self._prev: dict | None = None
        self.frame_count = 0
        # Camera-from-world pose of every integrated frame, keyed by its 0-based
        # position in the add_frame sequence. Read by the evaluation harness and
        # by diagnostics; fusion itself never reads it back.
        self.placed_poses: dict[int, np.ndarray] = {}

    def add_frame(self, image_path: Path) -> Any:
        """Integrate one keyframe and return the current mesh (None until it forms)."""
        from PIL import Image

        with Image.open(image_path) as handle:
            image = handle.convert("RGB")
        disparity, rgb, intr = self._depth.run(image)

        # Track on the full camera image; fuse on the coarser depth grid. Running
        # ORB on the depth grid (about 214 x 160 for a 640 x 480 webcam) left too
        # few matches for a stable essential matrix: on synthetic orbits with
        # exact depth it cost 9-18 degrees of rotation error per 10 degree step,
        # against under 3 at full resolution (sidecar/monocle_eval, Phase 1).
        full = np.asarray(image, dtype=np.uint8)
        step = grid_step(full.shape[:2], disparity.shape[:2])
        gray = self._cv2.cvtColor(full, self._cv2.COLOR_RGB2GRAY)
        keypoints, descriptors = self._orb.detectAndCompute(gray, None)
        k = camera_matrix(intr)
        k[:2] *= step  # the grid intrinsics are the full ones divided by step
        curr = {
            "index": self.frame_count,
            "step": step,
            "pts": keypoint_array(keypoints),
            "desc": descriptors,
            "k": k,
            "disparity": disparity,
            "rgb": rgb,
            "intr": intr,
        }
        self.frame_count += 1

        if self._prev is None:
            # Seed the track; the first frame integrates once the scale is known.
            self._prev = curr
            return self._current_mesh()

        # Advance the reference frame only when this one was placed. Keeping the
        # last successfully-tracked frame as the reference preserves the invariant
        # that self._cfw is exactly the pose of self._prev, so a dropped frame
        # never leaves the next motion composed onto a stale pose.
        if self._track_and_integrate(curr):
            self._prev = curr
        return self._current_mesh()

    def _track_and_integrate(self, curr: dict) -> bool:
        """Recover this frame's metric pose against the previous one and fuse it.

        Returns True when the frame was placed and integrated. On any failure (too
        few matches, too little parallax, degenerate pose, no trustworthy scale) it
        integrates nothing and returns False: dumping depth at a stale pose is what
        layered misaligned surfaces into the old scans.
        """
        prev = self._prev
        assert prev is not None
        match = self._match(prev, curr)
        if match is None:
            return False
        prev_pts, curr_pts = match
        # The parallax gate was tuned in depth-grid pixels; measure it there.
        if median_displacement(prev_pts, curr_pts) / curr["step"] < self._min_parallax_px:
            return False

        pose = self._recover_pose(prev_pts, curr_pts, curr["k"])
        if pose is None:
            return False
        rot, unit_t, inliers = pose
        prev_pts, curr_pts = prev_pts[inliers], curr_pts[inliers]

        points, valid = triangulate(curr["k"], rot, unit_t, prev_pts, curr_pts)
        if int(valid.sum()) < self._min_matches:
            return False
        # Matches are in full-image pixels; the disparity lives on the depth grid.
        prev_grid = prev_pts[valid] / prev["step"]
        unit_depths = points[valid, 2]

        anchor_pending = self._affine is None
        if anchor_pending:
            disp_samples = sample_nearest(prev["disparity"], prev_grid)
            affine = calibrate_depth_affine(disp_samples, unit_depths)
            if affine is None:
                return False
            self._affine = affine

        prev_metric = self._affine.depth(prev["disparity"])
        metric_depths = sample_nearest(prev_metric, prev_grid)
        scale = translation_scale(metric_depths, unit_depths)
        if scale is None:
            # Roll back a just-set affine so a later, better pair can calibrate.
            if anchor_pending:
                self._affine = None
            return False

        if anchor_pending:
            # The previous frame is the anchor: integrate it at the world origin.
            self._integrate_frame(prev, np.eye(4, dtype=np.float64))

        self._cfw = compose_camera_from_world(self._cfw, rot, unit_t * scale)
        self._integrate_frame(curr, self._cfw)
        return True

    def _match(self, prev: dict, curr: dict) -> tuple[np.ndarray, np.ndarray] | None:
        """Ratio-tested ORB correspondences as (prev_pts, curr_pts), or None."""
        matched = ratio_matches(self._matcher, prev["desc"], curr["desc"], self._ratio, self._min_matches)
        if matched is None:
            return None
        prev_idx, curr_idx = matched
        return prev["pts"][prev_idx], curr["pts"][curr_idx]

    def _recover_pose(
        self, prev_pts: np.ndarray, curr_pts: np.ndarray, k: np.ndarray
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
        """(R, unit_t, inlier_mask) for the current-from-previous motion, or None."""
        pose = relative_pose(self._cv2, prev_pts, curr_pts, k, self._min_matches)
        if pose is None:
            return None
        return pose.rot, pose.unit_t, pose.inliers

    def _integrate_frame(self, frame: dict, cfw: np.ndarray) -> None:
        """Build a metric PosedDepthFrame from a stored frame and integrate it."""
        assert self._affine is not None
        depth = self._affine.depth(frame["disparity"])
        posed = PosedDepthFrame(
            depth=depth, intrinsics=frame["intr"], pose=cfw, color=frame["rgb"]
        )
        self._volume.integrate(posed)
        self.placed_poses[frame["index"]] = np.array(cfw, dtype=np.float64, copy=True)

    def _current_mesh(self) -> Any:
        """The mesh so far, or None until at least one frame has been fused."""
        return self._volume.extract()


def grid_step(image_hw: tuple[int, int], grid_hw: tuple[int, int]) -> int:
    """The integer stride that took an image down to its depth grid.

    The depth runner strides by ``ceil(max(H, W) / max_dim)``; this recovers that
    stride from the two shapes alone, so the engine needs no copy of max_dim.
    """
    return max(1, math.ceil(max(image_hw) / max(1, max(grid_hw))))
