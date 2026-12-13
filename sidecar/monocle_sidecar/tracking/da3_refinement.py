"""DA3's second pass: refine its camera poses with COLMAP, predict again at them.

Measured on TUM teddy (16 views, DA3-BASE, depth scored against the Kinect
with one global scale, 12 December 2026):

=====================================  ===============
DA3 run                                median depth err
=====================================  ===============
images only (DA3 finds the cameras)    17.7 mm
given its own poses back               16.9 mm
given COLMAP-refined poses             14.9 mm
given the true poses                   14.6 mm
=====================================  ===============

COLMAP placed 12 of the 16 views from 150 frames of the capture; the other
four kept DA3's poses. So refinement gets almost all of what true poses
would. Where COLMAP cannot place enough views (a textureless object, too
little overlap), the first pass stands and the reason becomes a warning.

Only a moving camera is refined. A turned object's background stands still,
so unmasked frames would pull every pose towards a camera that never moved,
and masking 150 frames costs more than the scan.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from ..models.depth import da3_windows
from ..models.depth.da3_budget import spread
from ..models.depth.da3_windows import View
from ..sfm.refine import Frame, Refinement, camera_centre, refine_poses

# Frames COLMAP gets in all, the DA3 views included. 60 placed 2 to 9 of
# teddy's 16 views; 150 placed 12 (see the module docstring).
HELPER_FRAMES = 150


def refine_and_repredict(
    paths: list[Path],
    chosen: list[int],
    images: list[np.ndarray],
    predicted: list[View],
    predictor: Any,
    window: int,
    progress: Callable[[float, str], None],
    should_cancel: Callable[[], bool],
) -> tuple[list[View], Refinement]:
    """``predicted`` again at refined poses, or unchanged with the reason.

    ``paths`` are every frame of the capture, ``chosen`` the indices of the
    DA3 views among them, ``images`` and ``predicted`` those views' pixels
    and first-pass results. ``progress`` takes 0..1 over this step.
    """
    refinement = refine_views(
        paths, chosen, images, predicted, lambda fraction, stage: progress(0.6 * fraction, stage), should_cancel
    )
    if not refinement.changed:
        return predicted, refinement
    progress(0.6, f"Depth Anything 3 at {refinement.refined} refined camera positions")
    extrinsics = normalised(refinement.cfws)
    intrinsics = np.asarray(refinement.ks)

    def run(indices: list[int]) -> list[View]:
        if should_cancel():
            from ..backends.base import Cancelled

            raise Cancelled()
        return predictor([images[i] for i in indices], extrinsics=extrinsics[indices], intrinsics=intrinsics[indices])

    by_view = da3_windows.predict_within_memory(len(images), window, run, getattr(predictor, "release", lambda: None))
    if len(by_view) != len(images):
        # A window lost views: the first pass had them all.
        refinement.note = "Depth Anything 3 could not finish the second pass; kept the first"
        refinement.refined = 0
        return predicted, refinement
    progress(1.0, "second pass done")
    return [by_view[i] for i in range(len(images))], refinement


def refine_views(
    paths: list[Path],
    chosen: list[int],
    images: list[np.ndarray],
    predicted: list[View],
    progress: Callable[[float, str], None],
    should_cancel: Callable[[], bool],
) -> Refinement:
    """COLMAP's poses for DA3's views (see :func:`refine_and_repredict` for
    the arguments), with up to :data:`HELPER_FRAMES` frames of the capture
    linking them. The lenses come back at each photo's own resolution."""
    ks = [full_resolution_k(k, depth, image) for (depth, k, _), image in zip(predicted, images)]
    cfws = [np.asarray(cfw, dtype=np.float64) for _, _, cfw in predicted]
    taken = set(chosen)
    helpers = [Frame(i, paths[i]) for i in spread(len(paths), HELPER_FRAMES) if i not in taken]
    return refine_poses(
        [Frame(i, image) for i, image in zip(chosen, images)],
        ks,
        cfws,
        helpers=helpers,
        progress=lambda fraction, stage: progress(fraction, f"matching features: {stage}"),
        should_cancel=should_cancel,
    )


def full_resolution_k(k: np.ndarray, depth: np.ndarray, image: np.ndarray) -> np.ndarray:
    """DA3's intrinsics are for its depth map (about 504 pixels across); the
    same lens at the photo's own size."""
    out = np.array(k, dtype=np.float64)
    out[0] *= image.shape[1] / depth.shape[1]
    out[1] *= image.shape[0] / depth.shape[0]
    return out


def normalised(cfws: list[np.ndarray]) -> np.ndarray:
    """The poses with the cameras' median distance from their centre at 1.

    DA3 divides given translations by their median camera distance and
    clamps that at 0.1; poses in DA3's own small units would hit the clamp.
    """
    if len(cfws) == 0:
        return np.zeros((0, 4, 4))
    centres = np.array([camera_centre(cfw) for cfw in cfws])
    spread = float(np.median(np.linalg.norm(centres - centres.mean(axis=0), axis=1)))
    out = np.array([np.asarray(cfw, dtype=np.float64) for cfw in cfws])
    if spread > 0:
        out[:, :3, 3] /= spread
    return out
