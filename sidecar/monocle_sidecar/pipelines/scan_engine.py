"""Which fusion engine an Object scan runs, chosen by what moved.

The user says how they captured, per scan (the request's ``motion``):

    camera  the camera circled a still object. LiveWalkFusion, the shipped
            engine. With Depth Anything V2 depth it scores higher on orbits
            than ObjectScanFusion (docs/baseline/object-engine.md, finding 5),
            so it stays until that is solved.
    object  the object turned in front of a still camera. ObjectScanFusion,
            tracking only the object, with masks from the difference against
            the empty-scene frames the app captures before the object goes in.
            LiveWalkFusion places none of these frames: the still room
            dominates its matches.

The Object scan stages and the live preview both build their engine here, so
the preview shows what the final scan will run.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from ..core.project import background_name, list_background
from ..errors import InvalidParams, NoBackground

MOTIONS = ("camera", "object")
# Requests from before the choice existed meant a moving camera.
DEFAULT_MOTION = "camera"
# ObjectScanFusion does not return a mesh per frame (extraction costs about
# half a second), so the live preview extracts one at most this often.
PREVIEW_INTERVAL_S = 2.0


def require_motion(params: dict[str, Any]) -> str:
    """The request's ``motion``, defaulting to a moving camera."""
    motion = params.get("motion") or DEFAULT_MOTION
    if motion not in MOTIONS:
        raise InvalidParams(f"motion must be one of {', '.join(MOTIONS)}, got {motion!r}")
    return str(motion)


def build_engine(motion: str, frames_dir: Path, depth_runner: Any) -> Any:
    """The fusion engine for ``motion`` over the capture in ``frames_dir``."""
    if motion == "camera":
        from ..live import LiveWalkFusion

        return LiveWalkFusion(depth_runner=depth_runner, frames_dir=frames_dir)
    if motion == "object":
        from ..tracking.object_fusion import ObjectScanFusion

        return ObjectScanFusion(
            depth_runner=depth_runner,
            frames_dir=frames_dir,
            mask_provider=background_masks(frames_dir),
            track_on="object",
        )
    raise InvalidParams(f"motion must be one of {', '.join(MOTIONS)}, got {motion!r}")


def background_masks(frames_dir: Path) -> Any:
    """A mask provider from the capture's empty-scene frames."""
    import numpy as np
    from PIL import Image

    from ..models.mask.background_diff import BackgroundDifference

    paths = list_background(frames_dir)
    if not paths:
        raise NoBackground(
            f"a turn-the-object scan needs the empty scene ({background_name(0)} ...) in "
            f"{frames_dir}: capture it before putting the object in, without moving the camera"
        )
    frames = []
    for path in paths:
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
