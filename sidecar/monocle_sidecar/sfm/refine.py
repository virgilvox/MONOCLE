"""Tighten Depth Anything 3's camera poses with COLMAP.

DA3 places each camera from the images alone; on TUM teddy its relative
rotations were a median 4.3 degrees off, and on a narrow lens with a black
background 20. COLMAP maps the same photos from matched SIFT features with
bundle adjustment, which is far tighter where the photos have texture. Its
poses (and lens) then go back into DA3 as known cameras for a second pass,
which the DA3 paper and our teddy runs show beats DA3's own poses (teddy
depth error 20.9 mm unposed, 14.6 mm at true poses).

Triangulating at DA3's poses and adjusting from there was tried first and
failed: at 4 degrees off, COLMAP's reprojection checks rejected all but 14
points on teddy. Mapping from scratch does not depend on DA3 being close.

This is pose estimation from colour features, never from depth, so it is
allowed by default; the user can turn it off ("Refine camera positions").

COLMAP's frame and scale are its own, so its poses are brought onto DA3's
by a similarity fit of the camera centres: the second pass and the fusion
keep DA3's frame and scale. A view COLMAP did not place keeps DA3's pose.
When too few views were placed, nothing changes and the reason is reported.
"""

from __future__ import annotations

import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .client import SfmUnavailable, run_sfm

# A view needs this many triangulated points to trust its refined pose.
MIN_OBSERVATIONS = 30
# And the refinement needs at least this many such views, and this share of
# all of them: a mix of COLMAP and DA3 poses is only as good as the fit
# between the two frames, which needs a fair number of shared cameras.
MIN_VIEWS = 4
MIN_SHARE = 0.5
# The scan warning when refinement was possible but did not happen
# (ScanWarning in packages/protocol).
NOT_REFINED = "poses-not-refined"
# Bundle adjustment whose mean reprojection error is above this did not
# converge on a consistent geometry; keep DA3's poses.
MAX_REPROJECTION_PX = 4.0


@dataclass
class Frame:
    """One photo for COLMAP: its place in the capture, its pixels (or the
    file they are in, so many helper frames need not sit in memory), and
    an optional mask (True on the object) that keeps a still background
    out of the matching."""

    position: int
    image: np.ndarray | Path
    mask: np.ndarray | None = None

    def pixels(self) -> np.ndarray:
        if isinstance(self.image, np.ndarray):
            return self.image
        from PIL import Image

        with Image.open(self.image) as handle:
            return np.asarray(handle.convert("RGB"), dtype=np.uint8)

    @property
    def name(self) -> str:
        return f"frame{self.position:06d}.png"


@dataclass
class Refinement:
    """What refinement did. ``cfws`` are always usable: refined where it
    worked, DA3's own where it did not."""

    cfws: list[np.ndarray]
    #: Each view's lens at its image's resolution: COLMAP's where it placed
    #: the view, the given one otherwise.
    ks: list[np.ndarray]
    refined: int
    median_change_deg: float
    reprojection_px: float
    note: str | None = None
    #: False when COLMAP is not installed: nothing was tried, nothing to warn.
    available: bool = True

    @property
    def changed(self) -> bool:
        return self.refined > 0


def refine_poses(
    views: list[Frame],
    ks: list[np.ndarray],
    cfws: list[np.ndarray],
    helpers: list[Frame] | None = None,
    progress: Callable[[float, str], None] | None = None,
    should_cancel: Callable[[], bool] | None = None,
) -> Refinement:
    """Refined camera-from-world poses for ``views``.

    ``ks`` are each view's intrinsics at the image's own resolution and
    ``cfws`` DA3's camera-from-world poses.

    ``helpers`` are more frames from the same capture. DA3 sees 16 views
    spread over the whole sweep, too far apart for features to match; the
    frames between them link them up. On TUM teddy the 16 views alone
    placed 2; with 60 frames, 28 of 60 placed and their rotations were 0.86
    degrees from the truth (DA3's own: 4.3). Helper poses are not returned.
    """
    unchanged = [np.asarray(c, dtype=np.float64) for c in cfws]
    lenses = [np.asarray(k, dtype=np.float64) for k in ks]

    def kept(note: str | None, reprojection: float = 0.0) -> Refinement:
        return Refinement(unchanged, lenses, 0, 0.0, reprojection, note)

    with tempfile.TemporaryDirectory(prefix="monocle-refine-") as scratch:
        request = write_request(Path(scratch), views, helpers or [])
        try:
            result = run_sfm(request, progress, should_cancel)
        except SfmUnavailable as error:
            missing = kept(str(error))
            missing.available = False
            return missing
    if not result.ok:
        return kept(result.error)
    if result.reprojection_px > MAX_REPROJECTION_PX:
        return kept(
            f"the matched features disagreed ({result.reprojection_px:.1f} px); kept DA3's poses",
            result.reprojection_px,
        )
    good = [
        i for i, view in enumerate(views)
        if view.name in result.images and result.images[view.name].observations >= MIN_OBSERVATIONS
    ]
    if len(good) < max(MIN_VIEWS, MIN_SHARE * len(views)):
        return kept(
            f"COLMAP placed {len(good)} of {len(views)} views; kept DA3's poses", result.reprojection_px
        )
    placed = {i: result.images[views[i].name] for i in good}
    onto = similarity_onto(
        [camera_centre(placed[i].cfw) for i in good], [camera_centre(unchanged[i]) for i in good]
    )
    out = list(unchanged)
    out_ks = list(lenses)
    changes = []
    for i in good:
        out[i] = move_pose(placed[i].cfw, onto)
        out_ks[i] = placed[i].k
        changes.append(rotation_between(out[i], unchanged[i]))
    return Refinement(out, out_ks, len(good), float(np.median(changes)), result.reprojection_px)


def write_request(root: Path, views: list[Frame], helpers: list[Frame]) -> dict:
    """Write the photos and masks into ``root``; the job request for them.

    Names follow capture position, so COLMAP's neighbour matching (used
    above 80 photos) pairs frames that were taken one after another.
    """
    from PIL import Image

    photos = root / "images"
    photos.mkdir(parents=True)
    masks = root / "masks"
    by_name = {frame.name: frame for frame in [*helpers, *views]}
    has_masks = any(frame.mask is not None for frame in by_name.values())
    for name, frame in by_name.items():
        pixels = frame.pixels()
        Image.fromarray(np.asarray(pixels, dtype=np.uint8)).save(photos / name)
        if not has_masks:
            continue
        masks.mkdir(exist_ok=True)
        # COLMAP finds a photo's mask at <mask folder>/<photo name>.png, and
        # ignores features where it is black. A frame without a mask keeps
        # all its features.
        shape = pixels.shape[:2]
        mask = np.ones(shape, dtype=bool) if frame.mask is None else np.asarray(frame.mask, dtype=bool)
        Image.fromarray(mask.astype(np.uint8) * 255).save(masks / f"{name}.png")
    request: dict = {"op": "map", "images": str(photos), "work": str(root / "work"), "names": sorted(by_name)}
    if has_masks:
        request["masks"] = str(masks)
    return request


def camera_centre(cfw: np.ndarray) -> np.ndarray:
    """Where a camera-from-world pose's camera sits in the world."""
    cfw = np.asarray(cfw, dtype=np.float64)
    return -cfw[:3, :3].T @ cfw[:3, 3]


def similarity_onto(source: list[np.ndarray], target: list[np.ndarray]) -> tuple[float, np.ndarray, np.ndarray]:
    """``(s, R, t)`` minimising ``|s R x + t - y|`` over the pairs (Umeyama)."""
    x = np.asarray(source, dtype=np.float64)
    y = np.asarray(target, dtype=np.float64)
    mx, my = x.mean(axis=0), y.mean(axis=0)
    xc, yc = x - mx, y - my
    u, d, vt = np.linalg.svd(yc.T @ xc / len(x))
    sign = np.eye(3)
    if np.linalg.det(u) * np.linalg.det(vt) < 0:
        sign[2, 2] = -1.0
    rotation = u @ sign @ vt
    variance = (xc**2).sum() / len(x)
    scale = float(np.trace(np.diag(d) @ sign) / variance) if variance > 0 else 1.0
    return scale, rotation, my - scale * rotation @ mx


def move_pose(cfw: np.ndarray, onto: tuple[float, np.ndarray, np.ndarray]) -> np.ndarray:
    """A camera-from-world pose after its world is moved by ``onto``
    (``x' = s R x + t``): the camera sees the same thing from the new frame."""
    scale, rotation, translation = onto
    cfw = np.asarray(cfw, dtype=np.float64)
    out = np.eye(4)
    out[:3, :3] = cfw[:3, :3] @ rotation.T
    out[:3, 3] = scale * cfw[:3, 3] - out[:3, :3] @ translation
    return out


def rotation_between(a: np.ndarray, b: np.ndarray) -> float:
    """Angle in degrees between two poses' rotations."""
    relative = np.asarray(a, dtype=np.float64)[:3, :3] @ np.asarray(b, dtype=np.float64)[:3, :3].T
    cosine = (np.trace(relative) - 1.0) / 2.0
    return float(np.degrees(np.arccos(np.clip(cosine, -1.0, 1.0))))
