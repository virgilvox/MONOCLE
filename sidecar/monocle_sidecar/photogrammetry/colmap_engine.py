"""Photogrammetry on any platform: COLMAP's cameras, a depth model's depth.

COLMAP (``sfm/``) places up to :data:`MAX_FRAMES` photos of the capture from
matched SIFT features, with no depth involved. The fusion that follows is
the Depth Anything 3 object engine (``tracking/multiview_object.py``) with
its predictor swapped for :class:`SfmDepthPredictor`, which returns
COLMAP's cameras and depth from one of two sources:

- ``da3``: Depth Anything 3 run at COLMAP's cameras (needs the DA3 pack).
  The posed pass is DA3's most accurate mode: 14.6 mm median depth error on
  TUM teddy at true poses, against 17.7 mm finding its own.
- ``da2``: Depth Anything V2 (always bundled), whose relative inverse depth
  is fitted per photo to the depths of COLMAP's triangulated points that
  photo sees (``pose/scale_align.fit_scale_shift``), the alignment
  SfM-guided depth work uses.

Masks, scale, voxel size, silhouettes and colour are the object engine's,
so the result finishes and exports like any other scan.

A turned object (a turntable, the Ciclop) is the same problem seen from the
object: once the still background is masked out of the matching, COLMAP
finds the cameras circling the object. So with ``turned`` every photo
COLMAP gets carries its object mask, and only the object is fused (the
background would land in a different place in every view).
"""

from __future__ import annotations

import hashlib
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from ..errors import EmptyResult
from ..models.depth.da3_budget import spread
from ..sfm.client import SfmResult, run_sfm
from ..sfm.refine import Frame, write_request
from ..tracking.da3_refinement import normalised
from ..tracking.multiview_object import MultiViewObjectFusion

# Photos COLMAP gets, spread over the capture.
MAX_FRAMES = 150
# Where finish's steps end within its progress: COLMAP, then the fusion.
SFM_END = 0.45
# Views fused per depth source. DA3 attends across its views, so 16 is one
# pass on 16 GB; DA2 runs per photo, so more views cost only time.
VIEWS = {"da3": 16, "da2": 32}
# A photo's depth fit needs this many triangulated points in it.
MIN_SAMPLES = 20
# Below this share of placed photos the result is flagged with this warning.
WELL_PLACED = 0.6
NOT_PLACED = "photos-not-placed"
DEPTH_SOURCES = ("auto", "da3", "da2")


def image_key(image: np.ndarray) -> str:
    return hashlib.sha1(np.ascontiguousarray(image).tobytes()).hexdigest()


def resolve_depth_source(choice: str) -> str:
    """``auto`` is DA3 when its pack is installed, else DA2."""
    if choice not in DEPTH_SOURCES:
        raise ValueError(f"depth must be one of {', '.join(DEPTH_SOURCES)}")
    if choice != "auto":
        return choice
    from ..pipelines.scan_engine import da3_installed

    return "da3" if da3_installed() else "da2"


class SfmDepthPredictor:
    """The object engine's predictor, at COLMAP's cameras.

    ``cameras`` maps each placed photo's pixels (by :func:`image_key`) to its
    COLMAP camera-from-world pose, its lens at the photo's resolution, and
    its sparse samples (u, v, depth) for the DA2 fit.
    """

    def __init__(self, cameras: dict[str, dict[str, Any]], source: str, checkpoint: str | None = None) -> None:
        self._cameras = cameras
        self._source = source
        self._checkpoint = checkpoint
        self._da3: Any = None
        self._da2: Any = None
        # DA3 normalises given translations by their spread; doing it once
        # over every placed camera keeps all passes in one frame.
        all_poses = [camera["cfw"] for camera in cameras.values()]
        self._normalised = dict(zip(cameras, normalised(all_poses)))

    def __call__(self, images: list[np.ndarray]) -> list[tuple[np.ndarray, np.ndarray, np.ndarray]]:
        keys = [image_key(image) for image in images]
        missing = [i for i, key in enumerate(keys) if key not in self._cameras]
        if missing:
            raise RuntimeError(f"{len(missing)} photos were not placed by COLMAP")
        if self._source == "da3":
            return self._da3_views(images, keys)
        return [self._da2_view(image, key) for image, key in zip(images, keys)]

    def release(self) -> None:
        if self._da3 is not None:
            self._da3.release()

    def _da3_views(self, images: list[np.ndarray], keys: list[str]) -> list[Any]:
        if self._da3 is None:
            from ..models.depth.da3_multiview import Da3Predictor

            self._da3 = Da3Predictor(self._checkpoint)
        return self._da3(
            images,
            extrinsics=np.asarray([self._normalised[key] for key in keys]),
            intrinsics=np.asarray([self._cameras[key]["k"] for key in keys]),
        )

    def _da2_view(self, image: np.ndarray, key: str) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        from PIL import Image

        from ..pose.scale_align import fit_scale_shift

        if self._da2 is None:
            from ..depth_runner import DepthRunner

            self._da2 = DepthRunner(mesh_max_dim=512)
        camera = self._cameras[key]
        disparity, _rgb, _intr = self._da2.run(Image.fromarray(image))
        disparity = np.asarray(disparity, dtype=np.float64)
        step = image.shape[1] / disparity.shape[1]
        k = np.array(camera["k"], dtype=np.float64)
        k[:2] /= step
        u, v, z = camera["samples"]
        cols = np.clip(np.round(u / step).astype(int), 0, disparity.shape[1] - 1)
        rows = np.clip(np.round(v / step).astype(int), 0, disparity.shape[0] - 1)
        depth = np.zeros(disparity.shape, dtype=np.float32)
        if len(z) >= MIN_SAMPLES:
            fit = fit_scale_shift(disparity[rows, cols], 1.0 / np.asarray(z, dtype=np.float64))
            inverse = fit.scale * disparity + fit.shift
            floor = 1.0 / (4.0 * float(np.max(z)))  # no depth past 4x the farthest point
            ok = inverse > floor
            depth[ok] = (1.0 / inverse[ok]).astype(np.float32)
        return depth, k, np.asarray(camera["cfw"], dtype=np.float64)


class SfmObjectFusion:
    """The walk recipe's engine for the COLMAP photogrammetry path."""

    finish_share = 0.95

    def __init__(
        self,
        mask_provider: Any = None,
        depth: str = "auto",
        checkpoint: str | None = None,
        sfm: Callable[..., SfmResult] = run_sfm,
        turned: bool = False,
    ) -> None:
        self._masks = mask_provider
        self._turned = turned
        self._source = resolve_depth_source(depth)
        self._checkpoint = checkpoint
        self._sfm = sfm
        self._paths: list[Path] = []
        self._inner: MultiViewObjectFusion | None = None
        self._placed_frames: list[int] = []
        self.frame_count = 0
        self.warnings: list[str] = []
        self.tracking = "tracking"

    @property
    def depth_source(self) -> str:
        return self._source

    @property
    def placed_poses(self) -> dict[int, np.ndarray]:
        if self._inner is None:
            return {}
        return {self._placed_frames[i]: pose for i, pose in self._inner.placed_poses.items()}

    @property
    def fused_views(self) -> list[Any]:
        """The views the fusion used, for the texture bake."""
        return [] if self._inner is None else self._inner.fused_views

    def add_frame(self, image_path: Path) -> None:
        self._paths.append(Path(image_path))
        self.frame_count += 1

    def mesh(self) -> Any:
        return None if self._inner is None else self._inner.mesh()

    def finish(
        self,
        progress: Callable[[float, str], None] | None = None,
        should_cancel: Callable[[], bool] | None = None,
    ) -> Any:
        report = progress or (lambda fraction, message: None)
        cancel = should_cancel or (lambda: False)
        frames = [self._frame(i) for i in spread(len(self._paths), MAX_FRAMES)]
        if self._turned:
            # Unmasked, a photo's background would match every other photo's
            # and pull its camera to the others' place: leave it out.
            frames = [frame for frame in frames if frame.mask is not None]
        if self._turned and not frames:
            raise EmptyResult(
                "the object could not be told from the background in any photo; capture the empty "
                "scene first, or light the object so it stands out"
            )
        with tempfile.TemporaryDirectory(prefix="monocle-sfm-") as scratch:
            report(0.0, f"COLMAP: placing {len(frames)} photos")
            result = self._sfm(
                write_request(Path(scratch), frames, []),
                lambda fraction, stage: report(SFM_END * fraction, f"COLMAP: {stage}"),
                cancel,
            )
            if not result.ok:
                raise EmptyResult(f"COLMAP could not place the photos: {result.error}")
            placed = [frame for frame in frames if frame.name in result.images]
            if len(placed) < 3:
                raise EmptyResult(
                    f"COLMAP placed {len(placed)} of {len(frames)} photos: move slower around the object, "
                    "keep it in view, and give it texture and light"
                )
            if len(placed) < WELL_PLACED * len(frames):
                self.warnings.append(NOT_PLACED)
            cameras = self._cameras(placed, result)
        self._placed_frames = [frame.position for frame in placed]
        self._inner = MultiViewObjectFusion(
            SfmDepthPredictor(cameras, self._source, self._checkpoint),
            mask_provider=self._masks,
            fuse_on="object" if self._turned else "around-object",
            max_views=VIEWS[self._source],
        )
        for frame in placed:
            self._inner.add_frame(self._paths[frame.position])
        return self._inner.finish(
            lambda fraction, message: report(SFM_END + (1.0 - SFM_END) * fraction, message), cancel
        )

    def _frame(self, position: int) -> Frame:
        """A photo for COLMAP; masked when the object turned, so the still
        background does not pin every camera to one place."""
        path = self._paths[position]
        if not self._turned or self._masks is None:
            return Frame(position, path)
        frame = Frame(position, path)
        return Frame(position, path, self._masks(path, frame.pixels()))

    def _cameras(self, placed: list[Frame], result: SfmResult) -> dict[str, dict[str, Any]]:
        cameras = {}
        for frame in placed:
            entry = result.images[frame.name]
            samples = result.samples(frame.name) if self._source == "da2" else None
            empty = np.zeros(0, dtype=np.float32)
            cameras[image_key(frame.pixels())] = {
                "cfw": entry.cfw,
                "k": entry.k,
                "samples": samples if samples is not None else (empty, empty, empty),
            }
        return cameras
