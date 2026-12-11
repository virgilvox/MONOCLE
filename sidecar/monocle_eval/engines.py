"""The reconstruction engines the harness compares, built for one fixture.

    walk       LiveWalkFusion, the Object scan engine before ObjectScanFusion
               replaced it, kept for comparison
    object     ObjectScanFusion with the fixture's true masks: the tracker and
               fusion alone, with perfect segmentation
    object-bg  ObjectScanFusion with masks from the empty-scene frame
               (still-camera fixtures only)
    object-isnet  ObjectScanFusion with ISNet masks (salient object), what
               the app runs when there is no empty scene
    da3        MultiViewObjectFusion: Depth Anything 3 depth and poses from
               one pass over the frames, fused with the true masks
    da3-isnet  the same with ISNet masks

The object engines track whatever holds still relative to the object: the
object itself when it turns in front of a still camera, the whole scene when
the camera moves around it. On the orbit fixtures with Depth Anything V2
depth, tracking the scene cut the per-step rotation error from 0.4 to 1.5
degrees to 0.06 to 0.32, and placed all 36 blob frames where tracking the
object placed 23.
"""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np

from .fixtures import Fixture

ENGINES = ("walk", "object", "object-bg", "object-isnet", "da3", "da3-isnet")


def needs_still_camera(engine: str) -> bool:
    """Whether ``engine`` only works when the camera holds still."""
    return engine == "object-bg"


def tracking_target(mode: str) -> str:
    """What an object engine tracks for a capture mode (``orbit`` moves the
    camera, ``turntable`` turns the object)."""
    return "scene" if mode == "orbit" else "object"


def engine_factory(fixture: Fixture, engine: str, depth_runner: Any) -> tuple[Callable[[Path], Any], list[Any]]:
    """A ``fusion_factory`` for WalkaroundBackend, and the list each engine it
    builds is appended to, so the harness can read the poses back."""
    from monocle_sidecar.live import LiveWalkFusion
    from monocle_sidecar.models.mask.background_diff import BackgroundDifference
    from monocle_sidecar.models.mask.salient import SalientMask
    from monocle_sidecar.tracking.object_fusion import ObjectScanFusion

    if engine not in ENGINES:
        raise ValueError(f"engine must be one of {ENGINES}, got {engine!r}")
    if needs_still_camera(engine) and fixture.mode != "turntable":
        raise ValueError(f"{engine} needs a still camera; {fixture.name} moves it")
    built: list[Any] = []

    def factory(frames_dir: Path) -> Any:
        if engine == "walk":
            made = LiveWalkFusion(depth_runner=depth_runner, frames_dir=frames_dir)
        elif engine.startswith("da3"):
            from monocle_sidecar.models.depth.da3_multiview import Da3Predictor
            from monocle_sidecar.tracking.multiview_object import MultiViewObjectFusion

            made = MultiViewObjectFusion(
                Da3Predictor(),
                mask_provider=SalientMask() if engine == "da3-isnet" else true_masks(fixture),
                fuse_on="around-object" if fixture.mode == "orbit" else "object",
                blank_background=fixture.mode != "orbit",
                depth_from=os.environ.get("MONOCLE_EVAL_DA3_DEPTH", "blanked"),
            )
        else:
            masks: Any
            if engine == "object":
                masks = true_masks(fixture)
            elif engine == "object-bg":
                masks = BackgroundDifference(fixture.background())
            else:
                masks = SalientMask()
            made = ObjectScanFusion(
                depth_runner=depth_runner,
                frames_dir=frames_dir,
                mask_provider=masks,
                track_on=tracking_target(fixture.mode),
            )
        built.append(made)
        return made

    return factory, built


def true_masks(fixture: Fixture) -> Callable[[Path, np.ndarray], np.ndarray]:
    """A mask provider that returns the fixture's rendered object masks."""
    index = {path.name: i for i, path in enumerate(fixture.frames)}

    def provide(path: Path, _rgb: np.ndarray) -> np.ndarray:
        return fixture.mask(index[Path(path).name])

    return provide
