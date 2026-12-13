"""Object scan from one multi-view pass of Depth Anything 3.

:class:`~.object_fusion.ObjectScanFusion` places frames one at a time with ORB
and fits Depth Anything V2's relative disparity to each frame separately. V2's
depth is not consistent between views, and that is most of what its meshes get
wrong. Depth Anything 3 takes all the views at once and returns depth and a
camera pose for each, in one frame and at one scale: on the orbit mug fixture,
DA3-BASE placed 12 of 12 views within 3 degrees, and one scale fit every depth
map to 1%.

This engine keeps the object engine's interface (``add_frame``, ``finish``,
``placed_poses``, ``frame_count``) so the walk recipe and its finishing run
unchanged. It collects frames, runs the predictor once in :meth:`finish`, and
fuses the way the object engine does: the object's pixels (a turned object) or
the object plus a margin that carves free space (a moving camera), with the
margin's surroundings removed again by the silhouette check.

DA3's scale is arbitrary (about twice true on DA3-BASE). As in the tracker,
the depth is scaled so the object's median depth in the first view with the
object in it is 0.4 m. The voxels are then sized to what the views resolve
there (:func:`voxel_for`), not fixed: DA3 always works at about 504 pixels
across, so a fixed size would be too coarse for some captures and too fine
for others.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from ..backends.base import Cancelled
from ..errors import EmptyResult
from ..fusion.frames import PosedDepthFrame
from ..models.depth import da3_windows
from ..models.depth.da3_budget import spread
from .frame import FUSE_ERODE_PX, FUSE_MARGIN_PX, MaskProvider, drop_depth_edges
from .silhouette import SilhouetteView, grow, keep_inside_silhouettes

# The object's median depth after rescaling; the tracker uses the same.
OBJECT_DEPTH_M = 0.4
# Views used at most, spread evenly over the capture. One pass of 16 is the
# default: 36 views in anchored windows of 16 measured F 0.94 / 0.87 / 0.97 on
# the orbit box / book / blob against 0.99 / 0.54 / 0.93 for 16 in one pass,
# at twice the time, and the book swung to 0.38 with six anchors. Windows add
# about 1 degree of pose error between passes; after refinement both land
# near 0.99. Windows still keep all 16 views when one pass runs out of memory.
MAX_VIEWS = 16
# Views per DA3 pass. The model attends across all views at once, so memory
# and time grow faster than the count; more views run as anchored windows
# (``models/depth/da3_windows.py``).
WINDOW = 16
# Where finish's steps end within its own progress: object masks (ISNet,
# about 1 s a view), the DA3 pass (most of the time), then fusing each view.
MASKS_END = 0.25
PREDICT_END = 0.9
# With pose refinement the first DA3 pass ends at REFINE_START, COLMAP and
# the second pass take up to REFINE_END (= PREDICT_END).
REFINE_START = 0.45
REFINE_END = PREDICT_END
# Voxel size in pixels of the views' footprint at the object's depth. Measured
# on TUM teddy colour (16 views, 12 December 2026): 4 mm at the 0.4 m scale
# was about four pixels and lost the face and ears; two pixels (2 mm) kept
# them and fused 235k triangles where 4 mm fused 50k. A plain fusion of the
# same views in real units at two pixels gave the same detail.
VOXEL_PIXELS = 2.0
# Bounds on that size, at the 0.4 m object scale: finer costs memory and
# time for detail DA3 does not resolve; coarser is the old fixed size's
# fault again.
VOXEL_RANGE_M = (0.001, 0.008)
# The TSDF's truncation, in voxels. DA3's depth is about 2 cm off on the
# object, so a band of a few voxels keeps each view's error as separate
# surfaces instead of averaging them. Scored against TUM teddy's Kinect
# geometry (12 December 2026; voxels 4.3 mm real): 4 voxels put the median
# fused point 8.8 mm from truth (p90 28.6), 8 voxels 6.2 (23.1), 12 voxels
# 5.2 (21.5), 16 voxels 5.3 (21.9); bear completeness within 10 mm went 36,
# 43, 43, 41 percent. 8 takes most of the gain with half the band of 12, so
# thin parts are less at risk of being averaged away.
TRUNCATION_VOXELS = 8.0
# A view's mask must cover this share of the image to count as a silhouette.
MIN_MASK_SHARE = 0.01

# What the background becomes when it is blanked for posing a turned object.
BLANK_GRAY = 0


# ``images -> [(depth HxW meters-ish, K 3x3, camera-from-world 4x4)]`` per view.
Predictor = Callable[[list[np.ndarray]], list[tuple[np.ndarray, np.ndarray, np.ndarray]]]


def pick_views(total: int, limit: int = MAX_VIEWS) -> list[int]:
    """At most ``limit`` indices spread evenly over ``total`` frames."""
    return spread(total, limit)


def object_scale(depths: list[np.ndarray], masks: list[np.ndarray | None]) -> float:
    """Factor that puts the object's median depth at :data:`OBJECT_DEPTH_M`,
    from the first view showing the object (the whole view without masks)."""
    for depth, mask in zip(depths, masks):
        region = depth > 0 if mask is None else (mask & (depth > 0))
        if region.any():
            return OBJECT_DEPTH_M / float(np.median(depth[region]))
    raise ValueError("no view has depth on the object")


def voxel_for(ks: list[np.ndarray], depth_m: float = OBJECT_DEPTH_M) -> float:
    """Voxel size for views with intrinsics ``ks`` seeing the object at
    ``depth_m``: :data:`VOXEL_PIXELS` of their median pixel footprint there,
    within :data:`VOXEL_RANGE_M`."""
    focal = float(np.median([0.5 * (k[0][0] + k[1][1]) for k in ks]))
    if not np.isfinite(focal) or focal <= 0:
        raise ValueError(f"the views have no usable focal length ({focal})")
    low, high = VOXEL_RANGE_M
    return float(np.clip(VOXEL_PIXELS * depth_m / focal, low, high))


def scaled_pose(cfw: np.ndarray, scale: float) -> np.ndarray:
    """A camera-from-world pose for a world scaled by ``scale``."""
    out = np.array(cfw, dtype=np.float64)
    out[:3, 3] *= scale
    return out



@dataclass(frozen=True)
class FusedView:
    """One view as it was fused: the photo, K at the photo's resolution, and
    the camera-from-world pose in the fusion frame."""

    path: Path
    k: np.ndarray
    cfw: np.ndarray


class MultiViewObjectFusion:
    """Collect frames, predict depth and poses jointly, fuse the object."""

    def __init__(
        self,
        predictor: Predictor,
        mask_provider: MaskProvider | None = None,
        fuse_on: str = "around-object",
        voxel_size: float | None = None,
        sdf_trunc: float | None = None,
        depth_trunc: float = 3.0,
        max_views: int = MAX_VIEWS,
        window: int = WINDOW,
        blank_background: bool = False,
        depth_from: str = "blanked",
        refine_poses: bool = False,
    ) -> None:
        """``voxel_size`` None sizes the voxels to the views (:func:`voxel_for`)
        once DA3 has run; ``sdf_trunc`` None is :data:`TRUNCATION_VOXELS` of it.
        ``refine_poses`` tightens DA3's poses with COLMAP and predicts again
        at them (``tracking/da3_refinement.py``); a moving camera only, and
        only with a predictor that takes poses."""
        if fuse_on not in ("object", "around-object", "scene"):
            raise ValueError("fuse_on must be 'object', 'around-object', or 'scene'")
        self._voxel_size = voxel_size
        self._sdf_trunc = sdf_trunc
        self._depth_trunc = depth_trunc
        self._volume: Any = None
        self._predict = predictor
        self._masks = mask_provider
        self._fuse_on = fuse_on
        self._max_views = max_views
        self._window = window
        self._blank_background = blank_background
        self._depth_from = depth_from
        self._refine = refine_poses
        self.warnings: list[str] = []
        #: What pose refinement did, once :meth:`finish` has run it.
        self.refinement: Any = None
        self._paths: list[Path] = []
        self._views: list[SilhouetteView] = []
        self._placed: dict[int, np.ndarray] = {}
        #: Each fused view's photo, its intrinsics at the photo's own size, and
        #: its camera-from-world pose in the fusion frame: what a texture
        #: bake needs (``photogrammetry/texture_bake.py``).
        self.fused_views: list[FusedView] = []
        self._finished = False
        self.frame_count = 0
        # Placement happens in one pass at the end; until then nothing is lost.
        self.tracking = "tracking"

    # All the work happens in finish: add_frame only remembers the path.
    finish_share = 0.95

    @property
    def placed_poses(self) -> dict[int, np.ndarray]:
        return self._placed

    def add_frame(self, image_path: Path) -> None:
        self._paths.append(Path(image_path))
        self.frame_count += 1

    def mesh(self) -> Any:
        """Nothing is fused until :meth:`finish`."""
        if not self._finished:
            return None
        return keep_inside_silhouettes(self._volume.extract(), self._views)

    def finish(
        self,
        progress: Callable[[float, str], None] | None = None,
        should_cancel: Callable[[], bool] | None = None,
    ) -> Any:
        """Run the whole scan. ``should_cancel`` is polled between views and
        before every Depth Anything 3 pass (each window, each retry after
        running out of memory); it raises Cancelled when set."""
        if not self._finished:
            self._fuse_all(progress or (lambda ratio, message: None), should_cancel or (lambda: False))
            self._finished = True
        return keep_inside_silhouettes(self._volume.extract(), self._views)

    def _fuse_all(self, progress: Callable[[float, str], None], should_cancel: Callable[[], bool]) -> None:
        import cv2
        from PIL import Image

        def check() -> None:
            if should_cancel():
                raise Cancelled()

        chosen = pick_views(len(self._paths), self._max_views)
        images = []
        for index in chosen:
            check()
            with Image.open(self._paths[index]) as handle:
                images.append(np.asarray(handle.convert("RGB"), dtype=np.uint8))
        masks = []
        for count, (i, image) in enumerate(zip(chosen, images), start=1):
            check()
            progress(MASKS_END * count / len(chosen), f"finding the object in view {count} of {len(chosen)}")
            masks.append(self._full_mask(self._paths[i], image))
        progress(MASKS_END, f"Depth Anything 3 on {len(chosen)} views")

        def run(indices: list[int]) -> list[tuple[np.ndarray, np.ndarray, np.ndarray]]:
            check()
            return self._predict_views([images[i] for i in indices], [masks[i] for i in indices], check)

        # Passes of at most one window each, smaller when one runs out of GPU
        # memory; views of a window that lost its poses are left out.
        by_view = da3_windows.predict_within_memory(
            len(images),
            self._window,
            run,
            getattr(self._predict, "release", lambda: None),
        )
        kept = sorted(by_view)
        predicted = [by_view[i] for i in kept]
        chosen = [chosen[i] for i in kept]
        images = [images[i] for i in kept]
        masks = [masks[i] for i in kept]
        if self._refines():
            predicted = self._refined(chosen, images, predicted, progress, should_cancel)

        grids = [_to_grid(cv2, mask, depth.shape) for mask, (depth, _, _) in zip(masks, predicted)]
        try:
            scale = object_scale([depth for depth, _, _ in predicted], grids)
        except ValueError as error:
            raise EmptyResult(
                "the object was not found in any view: frame it larger, with more light"
            ) from error
        self._volume = self._new_volume([k for _, k, _ in predicted])
        progress(PREDICT_END, "fusing the views")
        for count, (index, image, grid, (depth, k, cfw)) in enumerate(
            zip(chosen, images, grids, predicted), start=1
        ):
            check()
            self._fuse_view(cv2, index, image, grid, depth * np.float32(scale), k, scaled_pose(cfw, scale))
            progress(PREDICT_END + (1.0 - PREDICT_END) * count / len(chosen), f"fused view {count} of {len(chosen)}")

    def _refines(self) -> bool:
        return (
            self._refine
            and not self._blank_background
            and getattr(self._predict, "accepts_poses", False)
        )

    def _refined(
        self,
        chosen: list[int],
        images: list[np.ndarray],
        predicted: list[Any],
        progress: Callable[[float, str], None],
        should_cancel: Callable[[], bool],
    ) -> list[Any]:
        from .da3_refinement import refine_and_repredict

        span = REFINE_END - REFINE_START
        progress(REFINE_START, "refining camera positions")
        predicted, self.refinement = refine_and_repredict(
            self._paths,
            chosen,
            images,
            predicted,
            self._predict,
            self._window,
            lambda fraction, message: progress(REFINE_START + span * fraction, message),
            should_cancel,
        )
        if not self.refinement.changed and self.refinement.available:
            from ..sfm.refine import NOT_REFINED

            self.warnings.append(NOT_REFINED)
        return predicted

    def _new_volume(self, ks: list[np.ndarray]) -> Any:
        from ..fusion.tsdf_volume import TsdfVolume

        voxel = self._voxel_size if self._voxel_size is not None else voxel_for(ks)
        trunc = self._sdf_trunc if self._sdf_trunc is not None else TRUNCATION_VOXELS * voxel
        return TsdfVolume(voxel, trunc, self._depth_trunc, color=True)

    @property
    def voxel_size(self) -> float | None:
        """The voxel size fused at, once :meth:`finish` has run."""
        return None if self._volume is None else self._volume.voxel_size

    @property
    def truncation(self) -> float | None:
        """The TSDF truncation fused at, once :meth:`finish` has run."""
        return None if self._volume is None else self._volume.sdf_trunc

    def _predict_views(
        self,
        images: list[np.ndarray],
        masks: list[np.ndarray | None],
        check: Callable[[], None] = lambda: None,
    ) -> list[tuple[np.ndarray, np.ndarray, np.ndarray]]:
        """Depth and poses for every view. A turned object is posed from images
        with the background blanked: the still room would otherwise tell the
        model the camera never moved. ``check`` runs between model passes."""
        if not self._blank_background or any(mask is None for mask in masks):
            return self._checked(self._predict(images), len(images))
        blanked = [np.where(mask[..., None], image, BLANK_GRAY).astype(np.uint8) for image, mask in zip(images, masks)]
        posed = self._checked(self._predict(blanked), len(images))
        if self._depth_from == "blanked":
            return posed
        # Depth from the whole image, brought to the blanked pass's scale view
        # by view over the object.
        check()
        full = self._checked(self._predict(images), len(images))
        out = []
        for (depth_b, k, cfw), (depth_f, _, _), mask in zip(posed, full, masks):
            import cv2

            grid = _to_grid(cv2, mask, depth_b.shape)
            region = grid & (depth_b > 0) & (depth_f > 0)
            ratio = float(np.median(depth_b[region] / depth_f[region])) if region.any() else 1.0
            out.append((depth_f * np.float32(ratio), k, cfw))
        return out

    @staticmethod
    def _checked(predicted: list[Any], count: int) -> list[Any]:
        if len(predicted) != count:
            raise RuntimeError(f"the predictor returned {len(predicted)} views for {count} images")
        return predicted

    def _full_mask(self, path: Path, image: np.ndarray) -> np.ndarray | None:
        if self._masks is None or self._fuse_on == "scene":
            return None
        mask = self._masks(path, image)
        if mask is None:
            return np.zeros(image.shape[:2], dtype=bool)
        return np.asarray(mask, dtype=bool)

    def _fuse_view(
        self,
        cv2: Any,
        index: int,
        image: np.ndarray,
        grid: np.ndarray | None,
        depth: np.ndarray,
        k: np.ndarray,
        cfw: np.ndarray,
    ) -> None:
        height, width = depth.shape[:2]
        depth = drop_depth_edges(depth.astype(np.float32))
        if grid is not None:
            if self._fuse_on == "around-object":
                region = cv2.dilate(grid.astype(np.uint8), _square(FUSE_MARGIN_PX)).astype(bool)
            else:
                region = cv2.erode(grid.astype(np.uint8), _square(FUSE_ERODE_PX)).astype(bool)
            depth = np.where(region, depth, 0.0).astype(np.float32)
        color = cv2.resize(image, (width, height), interpolation=cv2.INTER_AREA)
        intr = {
            "fx": float(k[0, 0]),
            "fy": float(k[1, 1]),
            "cx": float(k[0, 2]),
            "cy": float(k[1, 2]),
            "width": float(width),
            "height": float(height),
        }
        self._volume.integrate(PosedDepthFrame(depth=depth, intrinsics=intr, pose=cfw, color=color))
        self._placed[index] = cfw
        full = np.diag([image.shape[1] / width, image.shape[0] / height, 1.0]) @ np.asarray(k, dtype=np.float64)
        self.fused_views.append(FusedView(self._paths[index], full, np.asarray(cfw, dtype=np.float64)))
        # A mask that missed the object (it happens to ISNet in dim light) would
        # carve the object away; such a view only adds depth, not a silhouette.
        if grid is not None and self._fuse_on == "around-object" and grid.mean() >= MIN_MASK_SHARE:
            self._views.append(SilhouetteView(cfw, np.array(k, dtype=np.float64), grow(grid)))


def _to_grid(cv2: Any, mask: np.ndarray | None, shape: tuple[int, ...]) -> np.ndarray | None:
    """``mask`` resized to the depth grid."""
    if mask is None:
        return None
    resized = cv2.resize(mask.astype(np.uint8), (shape[1], shape[0]), interpolation=cv2.INTER_NEAREST)
    return resized.astype(bool)


def _square(radius: int) -> np.ndarray:
    return np.ones((2 * radius + 1, 2 * radius + 1), np.uint8)
