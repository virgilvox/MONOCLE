"""Which fusion engine an Object scan runs, and where its object masks come from.

The user says how they captured, per scan (the request's ``motion``). Both
run ObjectScanFusion; what differs is what it tracks and fuses:

    camera  the camera circled a still object. Track the whole scene (it is
            rigid with the object) and fuse the object plus a margin of its
            surroundings. Masks come from ISNet. On the Depth Anything V2
            orbits this scores F 0.63 against 0.54 for LiveWalkFusion, the
            engine this replaced (docs/baseline/object-engine.md, finding 5).
    object  the object turned in front of a still camera. Track and fuse only
            the object. Masks come from the difference against the empty-scene
            frames the app captures before the object goes in, or from ISNet
            when the user skipped that step. LiveWalkFusion places none of
            these frames: the still room dominates its matches.

The Object scan stages and the live preview both build their engine here, so
the preview shows what the final scan will run.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from ..core.project import list_background
from ..errors import InvalidParams

MOTIONS = ("camera", "object")
# Requests from before the choice existed meant a moving camera.
DEFAULT_MOTION = "camera"
# Where masks come from: the empty scene, or the salient-object model.
MASK_SOURCES = ("empty-scene", "isnet")
# ObjectScanFusion does not return a mesh per frame (extraction costs about
# half a second), so the live preview extracts one at most this often.
PREVIEW_INTERVAL_S = 2.0
_TRACK_ON = {"camera": "scene", "object": "object"}


def require_motion(params: dict[str, Any]) -> str:
    """The request's ``motion``, defaulting to a moving camera."""
    motion = params.get("motion") or DEFAULT_MOTION
    if motion not in MOTIONS:
        raise InvalidParams(f"motion must be one of {', '.join(MOTIONS)}, got {motion!r}")
    return str(motion)


def mask_source(motion: str, frames_dir: Path) -> str:
    """``"empty-scene"`` for a turned object with its empty scene captured,
    else ``"isnet"``. A moving camera has no empty scene to compare against."""
    if motion == "object" and list_background(frames_dir):
        return "empty-scene"
    return "isnet"


def build_engine(motion: str, frames_dir: Path, depth_runner: Any) -> Any:
    """The fusion engine for ``motion`` over the capture in ``frames_dir``."""
    if motion not in MOTIONS:
        raise InvalidParams(f"motion must be one of {', '.join(MOTIONS)}, got {motion!r}")
    from ..tracking.object_fusion import ObjectScanFusion

    if mask_source(motion, frames_dir) == "empty-scene":
        masks = background_masks(frames_dir)
    else:
        from ..models.mask.salient import SalientMask

        masks = SalientMask()
    return ObjectScanFusion(
        depth_runner=depth_runner,
        frames_dir=frames_dir,
        mask_provider=masks,
        track_on=_TRACK_ON[motion],
    )


def background_masks(frames_dir: Path) -> Any:
    """A mask provider from the capture's empty-scene frames (at least one)."""
    import numpy as np
    from PIL import Image

    from ..models.mask.background_diff import BackgroundDifference

    frames = []
    for path in list_background(frames_dir):
        with Image.open(path) as handle:
            frames.append(np.asarray(handle.convert("RGB"), dtype=np.uint8))
    return BackgroundDifference.from_frames(frames)


class PreviewThrottle:
    """The mesh to show after each live frame, or None to keep the last one.

    LiveWalkFusion returns its mesh from ``add_frame``; that is passed through.
    An engine that returns None (ObjectScanFusion) is asked for ``mesh()`` at
    most every ``interval`` seconds.
    """

    def __init__(self, engine: Any, interval: float = PREVIEW_INTERVAL_S, clock: Any = time.monotonic) -> None:
        self._engine = engine
        self._interval = interval
        self._clock = clock
        self._last: float | None = None

    def after_frame(self, added: Any) -> Any:
        if added is not None:
            return added
        extract = getattr(self._engine, "mesh", None)
        if extract is None:
            return None
        now = self._clock()
        if self._last is not None and now - self._last < self._interval:
            return None
        self._last = now
        return extract()
