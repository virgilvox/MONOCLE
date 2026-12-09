"""One camera frame, prepared for tracking and fusion.

Tracking runs on the full camera image (Phase 1: the 214 px depth grid cost
9 to 18 degrees of rotation error per 10 degree step). Depth and color live on
the coarser grid the depth model's output is sampled to; ``step`` converts.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from ..geometry.two_view import camera_matrix, keypoint_array

# ``(path, full-resolution rgb) -> bool mask`` of the object at the image's
# size; None means the object is not in view.
MaskProvider = Callable[[Path, np.ndarray], "np.ndarray | None"]

# Keypoints closer than this to the silhouette mix object and background in
# their descriptor patch; on a turned object the background part does not move
# with it. ORB's patch is 31 px, so stay most of a patch inside.
DETECT_ERODE_PX = 9
# Grid pixels trimmed off the fused silhouette, where depth bleeds between the
# object and what is behind it. Depth Anything V2 ramps smoothly across the
# silhouette instead of jumping, so the edge test misses those skirts: at 1 the
# turntable box mesh was 20% off the object, at 2 it was 4% (3 cost shape).
FUSE_ERODE_PX = 2
# Grid pixels of background kept around the object when the camera moves
# (``fuse_region="around-object"``). Fused, they carve free space in front of
# the background, which removes the depth model's errors at the object: on the
# Depth Anything V2 orbits, fusing only the object scored F 0.38, the object
# plus 8 px 0.63, plus 20 px or the whole frame 0.64 (finding 5 in
# docs/baseline/object-engine.md). On a turned object the background does not
# move with it, so there the mask stays tight.
FUSE_MARGIN_PX = 8
FUSE_REGIONS = ("object", "around-object")
# A grid pixel whose depth differs from a neighbour by more than this fraction
# sits on a depth edge (flying pixels between surfaces) and gets no depth.
EDGE_JUMP = 0.06


@dataclass
class Frame:
    """What the tracker and fusion need from one image.

    ``pixels`` and ``descriptors`` are the ORB keypoints at full resolution;
    ``k`` is the full-resolution camera matrix. ``disparity``, ``rgb``,
    ``intr``, and ``grid_mask`` are on the depth grid, ``step`` pixels apart.
    ``grid_mask`` is the region to fuse: the eroded object mask, or the object
    plus a margin (see ``FUSE_MARGIN_PX``); None without a mask provider.
    ``object_grid`` is the object mask itself on the grid, for the silhouette
    check after fusion (:mod:`.silhouette`).
    """

    index: int
    step: int
    pixels: np.ndarray
    descriptors: np.ndarray | None
    k: np.ndarray
    disparity: np.ndarray
    rgb: np.ndarray
    intr: dict
    grid_mask: np.ndarray | None
    object_grid: np.ndarray | None = None


class FrameObserver:
    """Turns image paths into :class:`Frame` s.

    Args:
        cv2: the OpenCV module (imported by the caller after Open3D).
        depth_runner: ``run(image) -> (disparity, rgb, intr)`` on the depth grid.
        mask_provider: ``(path, rgb) -> bool mask`` of the object, or None.
        n_features: ORB keypoints per frame.
        keypoints_on_object: detect keypoints only inside the (eroded) mask.
        fuse_region: ``"object"`` fuses the eroded mask, ``"around-object"``
            the mask plus ``FUSE_MARGIN_PX`` of what surrounds it.
    """

    def __init__(
        self,
        cv2: Any,
        depth_runner: Any,
        mask_provider: MaskProvider | None,
        n_features: int,
        keypoints_on_object: bool,
        fuse_region: str = "object",
    ) -> None:
        if fuse_region not in FUSE_REGIONS:
            raise ValueError(f"fuse_region must be one of {FUSE_REGIONS}, got {fuse_region!r}")
        self._cv2 = cv2
        self._depth = depth_runner
        self._masks = mask_provider
        self._orb = cv2.ORB_create(n_features)
        self._on_object = keypoints_on_object and mask_provider is not None
        self._fuse_region = fuse_region

    def observe(self, path: Path, index: int) -> Frame:
        from PIL import Image

        cv2 = self._cv2
        with Image.open(path) as handle:
            image = handle.convert("RGB")
        disparity, rgb_grid, intr = self._depth.run(image)
        full = np.asarray(image, dtype=np.uint8)
        step = max(1, int(round(full.shape[1] / disparity.shape[1])))
        mask = _object_mask(self._masks, path, full)

        detect_mask = None
        if self._on_object and mask is not None:
            detect_mask = _erode(cv2, mask, DETECT_ERODE_PX).astype(np.uint8) * 255
        gray = cv2.cvtColor(full, cv2.COLOR_RGB2GRAY)
        keypoints, descriptors = self._orb.detectAndCompute(gray, detect_mask)

        grid_mask = None
        grid = None
        if mask is not None:
            grid = mask[::step, ::step][: disparity.shape[0], : disparity.shape[1]]
            if self._fuse_region == "around-object":
                grid_mask = _dilate(cv2, grid, FUSE_MARGIN_PX)
            else:
                grid_mask = _erode(cv2, grid, FUSE_ERODE_PX)

        k = camera_matrix(intr)
        k[:2] *= step  # the grid intrinsics are the full ones divided by step
        return Frame(
            index=index,
            step=step,
            pixels=keypoint_array(keypoints),
            descriptors=descriptors if len(keypoints) else None,
            k=k,
            disparity=disparity,
            rgb=rgb_grid,
            intr=intr,
            grid_mask=grid_mask,
            object_grid=grid,
        )


def _object_mask(provider: MaskProvider | None, path: Path, full: np.ndarray) -> np.ndarray | None:
    """The provider's mask, checked against the image. A provider that sees no
    object gets an empty mask, not None: None would mean "no masking" and let
    the whole room be tracked and fused."""
    if provider is None:
        return None
    mask = provider(path, full)
    if mask is None:
        return np.zeros(full.shape[:2], dtype=bool)
    mask = np.asarray(mask, dtype=bool)
    if mask.shape != full.shape[:2]:
        raise ValueError(f"mask for {Path(path).name} is {mask.shape}, the image is {full.shape[:2]}")
    return mask


def drop_depth_edges(depth: np.ndarray, jump: float = EDGE_JUMP) -> np.ndarray:
    """Zero pixels whose depth jumps by more than ``jump`` (relative) to any
    4-neighbour, or that border a pixel with no depth."""
    padded = np.pad(depth, 1, mode="edge")
    center = padded[1:-1, 1:-1]
    worst = np.zeros_like(center)
    for dy, dx in ((0, 1), (2, 1), (1, 0), (1, 2)):
        neighbour = padded[dy : dy + center.shape[0], dx : dx + center.shape[1]]
        gap = np.where(neighbour > 0, np.abs(neighbour - center), np.inf)
        worst = np.maximum(worst, gap)
    with np.errstate(invalid="ignore", divide="ignore"):
        edge = worst > jump * np.maximum(center, 1e-6)
    return np.where(edge, 0.0, depth).astype(np.float32)


def _erode(cv2: Any, mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0:
        return mask.astype(bool)
    kernel = np.ones((2 * radius + 1, 2 * radius + 1), np.uint8)
    return cv2.erode(mask.astype(np.uint8), kernel).astype(bool)


def _dilate(cv2: Any, mask: np.ndarray, radius: int) -> np.ndarray:
    kernel = np.ones((2 * radius + 1, 2 * radius + 1), np.uint8)
    return cv2.dilate(mask.astype(np.uint8), kernel).astype(bool)
