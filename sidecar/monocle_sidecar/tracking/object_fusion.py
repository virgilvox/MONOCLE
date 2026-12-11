"""The object-scan engine: frames in, a fused mesh of the object out.

``LiveWalkFusion`` chains each frame to the previous one with a two-view
essential matrix and fuses the whole view. Phase 1 showed where that breaks:
turning the object in front of a still camera (the still room dominates the
matches), objects with few features of their own, and exports that are 94 to
99% table and wall. This engine composes three parts:

* :class:`~.frame.FrameObserver` prepares each image. With a mask provider,
  keypoints come only from the object (``track_on="object"``), so a turned
  object tracks against itself. Depth is still inferred on the whole image;
  Phase 1 measured that Depth Anything V2 breaks on blacked-out backgrounds.
* :class:`~.tracker.ObjectTracker` places frames against a triangulated map.
* Deferred, masked fusion (here). A keyframe is fused once it leaves the
  tracker's adjustment window, at its refined pose, with its own
  disparity-to-depth fit (:mod:`.depth_fit`). What is fused follows what was
  tracked. A turned object fuses only its own pixels (``fuse_on="object"``):
  the room does not turn with it. A moving camera fuses the object plus a
  margin of its surroundings (``"around-object"``): the background pixels
  carve free space in front of the table and wall, and that is what removes
  the depth model's errors at the object. Fusing the object alone on Depth
  Anything V2 orbits scored F 0.38 against 0.63 with the margin (finding 5).
  The margin's table and plate are then taken out of the mesh by projecting
  it into the fused keyframes' masks (:mod:`.silhouette`). ``"scene"`` fuses
  every pixel and keeps it. :meth:`finish` fuses the rest.

Interface: ``add_frame``, ``placed_poses``, and ``frame_count`` as on
LiveWalkFusion, plus ``mesh`` and ``finish``. Unlike LiveWalkFusion,
``add_frame`` does not return the mesh: extracting it costs about half a
second on a full volume, so a live preview calls :meth:`mesh` at its own pace.
``tracking`` reports ``"starting"``, ``"tracking"``, or ``"lost"`` after each
frame, for capture feedback.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..fusion.frames import PosedDepthFrame
from .depth_fit import frame_affine, relative_scale
from .frame import FrameObserver, MaskProvider, drop_depth_edges
from .point_map import Keyframe
from .silhouette import SilhouetteView, grow, keep_inside_silhouettes
from .tracker import ObjectTracker


class ObjectScanFusion:
    """Incremental object scan. See the module docstring for the method.

    ``fuse_on`` defaults to ``"object"`` when tracking the object and
    ``"around-object"`` when tracking the scene. Tracking settings (``ratio``,
    ``min_inliers``, ``window``, ...) pass through to
    :class:`~.tracker.ObjectTracker`.
    """

    def __init__(
        self,
        depth_runner: Any = None,
        frames_dir: Path | None = None,
        mask_provider: MaskProvider | None = None,
        track_on: str = "object",
        fuse_on: str | None = None,
        voxel_size: float = 0.004,
        sdf_trunc: float = 0.016,
        depth_trunc: float = 3.0,
        n_features: int = 2000,
        **tracking: Any,
    ) -> None:
        if fuse_on is None:
            fuse_on = "object" if track_on == "object" else "around-object"
        if track_on not in ("object", "scene") or fuse_on not in ("object", "around-object", "scene"):
            raise ValueError("track_on must be 'object' or 'scene'; fuse_on 'object', 'around-object', or 'scene'")
        from ..fusion.tsdf_volume import TsdfVolume

        # Constructing the volume imports Open3D, which pins its OpenMP before cv2.
        self._volume = TsdfVolume(voxel_size, sdf_trunc, depth_trunc, color=True)
        import cv2

        if depth_runner is None:
            from ..depth_runner import DepthRunner

            depth_runner = DepthRunner(frames_dir=frames_dir)
        track_masked = track_on == "object" and mask_provider is not None
        self._fuse_masked = fuse_on != "scene" and mask_provider is not None
        # Fused keyframes' masks, kept only when the margin fuses surroundings
        # that the silhouette check has to take out again.
        self._carve_margin = fuse_on == "around-object" and mask_provider is not None
        self._views: list[SilhouetteView] = []
        fuse_region = "around-object" if fuse_on == "around-object" else "object"
        self._observer = FrameObserver(cv2, depth_runner, mask_provider, n_features, track_masked, fuse_region)
        self._tracker = ObjectTracker(cv2, start_on_object=track_masked, **tracking)
        self.frame_count = 0
        self.tracking = "starting"
        # The depth scale each keyframe was fused at, relative to the shared
        # affine, for the harness and diagnostics.
        self.depth_scales: dict[int, float] = {}

    @property
    def placed_poses(self) -> dict[int, np.ndarray]:
        """Camera-from-world of every placed frame by its add_frame position."""
        return self._tracker.placed_poses

    def add_frame(self, image_path: Path) -> None:
        """Track one frame and fuse the keyframes that have settled. Fusion lags
        the newest frames by the tracker's window."""
        frame = self._observer.observe(Path(image_path), self.frame_count)
        self.frame_count += 1
        self.tracking = self._tracker.track(frame)
        for keyframe in self._tracker.settled():
            if not keyframe.fused:
                self._fuse(keyframe)

    def mesh(self) -> Any:
        """The surface fused so far, or None before the first keyframe settles."""
        return keep_inside_silhouettes(self._volume.extract(), self._views)

    def finish(self) -> Any:
        """Fuse every keyframe still in the window and return the final mesh."""
        for keyframe in self._tracker.map.keyframes:
            if not keyframe.fused:
                self._fuse(keyframe)
        return keep_inside_silhouettes(self._volume.extract(), self._views)

    def _fuse(self, keyframe: Keyframe) -> None:
        frame = keyframe.frame
        keyframe.fused = True
        keyframe.frame = None  # the depth and color are no longer needed
        if frame is None:
            return
        point_map = self._tracker.map
        shared = self._tracker.affine
        affine = frame_affine(
            shared,
            frame.disparity,
            frame.step,
            keyframe.cfw,
            keyframe.pixels,
            point_map.xyz[keyframe.point_ids],
            point_map.observation_counts()[keyframe.point_ids] >= 2,
            unknown_scale=keyframe.scale,
        )
        if affine is None:
            return
        depth = drop_depth_edges(affine.depth(frame.disparity))
        if self._fuse_masked and frame.grid_mask is not None:
            depth = np.where(frame.grid_mask, depth, 0.0).astype(np.float32)
        self._volume.integrate(
            PosedDepthFrame(depth=depth, intrinsics=frame.intr, pose=keyframe.cfw, color=frame.rgb)
        )
        if self._carve_margin and frame.object_grid is not None:
            k_grid = frame.k.copy()
            k_grid[:2] /= frame.step
            self._views.append(SilhouetteView(np.array(keyframe.cfw), k_grid, grow(frame.object_grid)))
        self.depth_scales[keyframe.index] = relative_scale(affine, shared, frame.disparity)
