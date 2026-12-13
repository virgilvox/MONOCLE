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

The live preview always runs ObjectScanFusion. The final scan of a moving
camera runs MultiViewObjectFusion instead when Depth Anything 3 can run on a
GPU (:func:`final_engine_kind`): one DA3 pass gives every view depth and a
pose at one scale, which scored F 0.90 to 0.99 on the orbit fixtures against
0.63 for ObjectScanFusion. Turned objects stay on ObjectScanFusion: with the
room standing still, DA3 decides the camera never moved.

A Ciclop turntable scan records the angle of every view (``turntable.json``)
and runs its own engine, the visual hull at those angles
(:mod:`..ciclop.turntable_engine`): tracking a turned object from monocular
depth placed 4 of 24 views on a real scan.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from ..core.project import list_background
from ..errors import InvalidParams
from ..models.depth.da3_options import Da3Options

MOTIONS = ("camera", "object")
# Requests from before the choice existed meant a moving camera.
DEFAULT_MOTION = "camera"
# Where masks come from: the empty scene, or the salient-object model.
MASK_SOURCES = ("empty-scene", "isnet")
# ObjectScanFusion does not return a mesh per frame (extraction costs about
# half a second), so the live preview extracts one at most this often.
PREVIEW_INTERVAL_S = 2.0
_TRACK_ON = {"camera": "scene", "object": "object"}
# Final-scan engines; the env var forces one (for testing on a CPU-only box).
ENGINE_KINDS = ("object-scan", "da3", "rgbd", "turntable")
ENGINE_ENV = "MONOCLE_FINAL_ENGINE"
# The depth model the user asked for (the request's ``depthModel``): ``auto``
# takes DA3 for a moving camera on a GPU, ``da2`` always runs the object engine
# on Depth Anything V2, ``da3`` runs DA3 for a moving camera even on a CPU.
DEPTH_MODELS = ("auto", "da2", "da3")
DEFAULT_DEPTH_MODEL = "auto"


def require_motion(params: dict[str, Any]) -> str:
    """The request's ``motion``, defaulting to a moving camera."""
    motion = params.get("motion") or DEFAULT_MOTION
    if motion not in MOTIONS:
        raise InvalidParams(f"motion must be one of {', '.join(MOTIONS)}, got {motion!r}")
    return str(motion)


def require_depth_model(params: dict[str, Any]) -> str:
    """The request's ``depthModel``, defaulting to ``auto``."""
    model = params.get("depthModel") or DEFAULT_DEPTH_MODEL
    if model not in DEPTH_MODELS:
        raise InvalidParams(f"depthModel must be one of {', '.join(DEPTH_MODELS)}, got {model!r}")
    return str(model)


def require_markerless(params: dict[str, Any]) -> bool:
    """The request's ``markerless``: whether the user turned on Markerless
    tracking (experimental) in Settings. Off when the request leaves it out."""
    value = params.get("markerless", False)
    if not isinstance(value, bool):
        raise InvalidParams(f"markerless must be true or false, got {value!r}")
    return value


def da3_installed() -> bool:
    import importlib.util

    return importlib.util.find_spec("torch") is not None and importlib.util.find_spec("depth_anything_3") is not None


def mask_source(motion: str, frames_dir: Path) -> str:
    """``"empty-scene"`` for a turned object with its empty scene captured,
    else ``"isnet"``. A moving camera has no empty scene to compare against."""
    if motion == "object" and list_background(frames_dir):
        return "empty-scene"
    return "isnet"


def da3_on_gpu() -> bool:
    """Whether Depth Anything 3 is installed and torch has a GPU for it. On a
    CPU it is ten times slower; the object engine is the better trade there."""
    if not da3_installed():
        return False
    import os

    os.environ.setdefault("PYTORCH_ENABLE_MPS_FALLBACK", "1")
    try:
        import torch
    except Exception:  # noqa: BLE001 - e.g. a wheel built for a newer macOS
        return False

    mps = getattr(torch.backends, "mps", None)
    return bool(torch.cuda.is_available() or (mps is not None and mps.is_available()))


def final_engine_kind(
    motion: str,
    gpu_check: Any = da3_on_gpu,
    depth_model: str = DEFAULT_DEPTH_MODEL,
    installed_check: Any = da3_installed,
) -> str:
    """``"da3"`` for a moving camera when DA3 runs on a GPU, else
    ``"object-scan"``; ``depth_model`` lets the user choose (see
    :data:`DEPTH_MODELS`). A turned object always runs the object engine:
    with the room still, DA3 decides the camera never moved. :data:`ENGINE_ENV`
    overrides everything. A capture with measured depth always runs ``"rgbd"``
    (see :func:`is_depth_capture`)."""
    import os

    from ..errors import MissingComponent

    forced = os.environ.get(ENGINE_ENV)
    if forced:
        if forced not in ENGINE_KINDS:
            raise InvalidParams(f"{ENGINE_ENV} must be one of {', '.join(ENGINE_KINDS)}, got {forced!r}")
        return forced
    if motion != "camera" or depth_model == "da2":
        return "object-scan"
    if depth_model == "da3":
        if not installed_check():
            raise MissingComponent(
                "Depth Anything 3 is not installed. Download it in Settings, or pick Depth Anything V2."
            )
        return "da3"
    return "da3" if gpu_check() else "object-scan"


def is_depth_capture(frames_dir: Path) -> bool:
    """Whether the capture came from a depth camera (an RGB-D session)."""
    from ..rgbd.session import is_rgbd

    return is_rgbd(frames_dir)


def engine_kind(motion: str, frames_dir: Path, depth_model: str = DEFAULT_DEPTH_MODEL) -> str:
    """The final engine for this capture: measured depth wins over models.

    The one place the choice is made, so the stage cache key and the engine
    that runs always agree. A surface already fused in the app (the depth
    camera on the turntable) is finished as it is."""
    from .given_mesh import has_given_mesh

    if has_given_mesh(frames_dir):
        return "given-mesh"
    if is_depth_capture(frames_dir):
        return "rgbd"
    if motion == "object" and is_turntable_capture(frames_dir):
        return "turntable"
    kind = final_engine_kind(motion, depth_model=depth_model)
    if kind == "rgbd":
        raise InvalidParams(f"{ENGINE_ENV}=rgbd needs a depth-camera session, and {frames_dir} has no depth frames")
    return kind


def is_turntable_capture(frames_dir: Path) -> bool:
    """Whether a turntable recorded the angle of every view."""
    from ..ciclop.turntable import has_turntable

    return has_turntable(frames_dir)


def rgbd_pose_source(frames_dir: Path, markerless: bool) -> str:
    """Where a depth-camera session's camera poses come from
    (docs/FUSION-PLAN.md, section 2).

    ``"device"`` when the device recorded a pose for nearly every frame (an ARKit
    phone): the default, and nothing is estimated. ``"markerless"`` when it
    did not and the user turned markerless tracking on: the poses are then
    estimated from the depth. Otherwise there is no pose source, and
    :class:`NoPoses` says how to get one."""
    from ..errors import NoPoses
    from ..rgbd.device_poses import has_device_poses
    from ..rgbd.session import Session

    if has_device_poses(Session(frames_dir)):
        return "device"
    if markerless:
        return "markerless"
    raise NoPoses(
        "This depth recording has no camera poses. Turn on Markerless tracking (experimental) in "
        "Settings to estimate them from the depth."
    )


def build_rgbd_engine(frames_dir: Path, markerless: bool = False, live: bool = False) -> Any:
    """The engine for a depth-camera session (see :func:`rgbd_pose_source`).

    Markerless, the final scan runs the fragment engine (odometry, loop
    closure, re-fusion), which places nothing until it finishes; the live
    preview runs the keyframe tracker instead, which places frames as they
    come. Both track the whole frame, which is right for a moving camera: a
    turned object on a depth camera will take its pose from the motor angle
    (FUSION-PLAN phase 3)."""
    from ..rgbd.session import Session

    session = Session(frames_dir)
    if rgbd_pose_source(frames_dir, markerless) == "device":
        from ..rgbd.device_poses import DevicePoseFusion

        return DevicePoseFusion(session)
    if live:
        from ..rgbd.scan import RgbdScanFusion

        return RgbdScanFusion(session)
    from ..rgbd.fragments import FragmentScanFusion

    return FragmentScanFusion(session, fragment_config(session.source))


# Imported recordings keep every frame of the stream; a live scan keeps the
# frames its motion gate passes, which can be a good deal further apart.
FULL_RATE_SOURCES = frozenset({"tum", "stray"})


def fragment_config(source: str) -> Any:
    """The fragment engine's settings for a session from ``source``: the
    frame-step limit is tight for a full-rate recording and wide for frames
    a live scan kept."""
    from ..rgbd.fragments import FragmentConfig

    if source in FULL_RATE_SOURCES:
        return FragmentConfig()
    return FragmentConfig(max_step_deg=30.0, max_step_m=0.3)


def build_final_engine(
    motion: str,
    frames_dir: Path,
    depth_runner: Any,
    depth_model: str = DEFAULT_DEPTH_MODEL,
    markerless: bool = False,
    da3: Da3Options | None = None,
) -> Any:
    """The engine the final scan runs (see :func:`engine_kind`). ``da3`` is
    the user's Depth Anything 3 choices, for the DA3 engine only."""
    da3 = da3 or Da3Options()
    kind = engine_kind(motion, frames_dir, depth_model)
    if kind == "given-mesh":
        from .given_mesh import GivenMeshFusion

        return GivenMeshFusion(frames_dir)
    if kind == "rgbd":
        return build_rgbd_engine(frames_dir, markerless)
    if kind == "turntable":
        from ..ciclop.turntable_engine import TurntableHullFusion

        return TurntableHullFusion(frames_dir, _mask_provider(motion, frames_dir))
    if kind == "object-scan":
        return build_engine(motion, frames_dir, depth_runner)
    from .. import warmup
    from ..models.depth.da3_multiview import Da3Predictor
    from ..tracking.fallback import FallbackOnMemory

    warmup.wait()
    from ..tracking.multiview_object import MultiViewObjectFusion

    engine = MultiViewObjectFusion(
        Da3Predictor(da3.checkpoint),
        mask_provider=_mask_provider(motion, frames_dir),
        fuse_on="around-object" if motion == "camera" else "object",
        refine_poses=da3.refine_poses and motion == "camera",
    )
    # A machine whose GPU cannot fit even the smallest DA3 pass still gets a
    # scan, from the object engine.
    return FallbackOnMemory(engine, lambda: build_engine(motion, frames_dir, depth_runner))


def build_engine(motion: str, frames_dir: Path, depth_runner: Any, markerless: bool = False) -> Any:
    """The live-preview fusion engine for ``motion`` over the capture in
    ``frames_dir`` (and the object engine the final scan falls back to)."""
    if motion not in MOTIONS:
        raise InvalidParams(f"motion must be one of {', '.join(MOTIONS)}, got {motion!r}")
    if is_depth_capture(frames_dir):
        return build_rgbd_engine(frames_dir, markerless, live=True)
    from ..tracking.object_fusion import ObjectScanFusion

    return ObjectScanFusion(
        depth_runner=depth_runner,
        frames_dir=frames_dir,
        mask_provider=_mask_provider(motion, frames_dir),
        track_on=_TRACK_ON[motion],
    )


def _mask_provider(motion: str, frames_dir: Path) -> Any:
    if mask_source(motion, frames_dir) == "empty-scene":
        return background_masks(frames_dir)
    from ..models.mask.salient import SalientMask

    return SalientMask()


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
