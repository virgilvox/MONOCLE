"""Which engine the harness builds for a fixture, and what each tracks."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from monocle_eval.engines import ENGINES, engine_factory, needs_still_camera, tracking_target
from monocle_eval.fixtures import Fixture


def _fixture(mode: str) -> Fixture:
    return Fixture(
        root=Path("unused"),
        name=f"{mode}-box",
        object_name="box",
        mode=mode,
        capture={"mode": mode},
        intrinsics={},
        frames=[],
        camera_from_object=[],
    )


def test_object_engines_track_what_holds_still_relative_to_the_object():
    # The camera moves around a still scene: the whole scene is rigid with the object.
    assert tracking_target("orbit") == "scene"
    # The object turns in front of a still camera: only the object moves with itself.
    assert tracking_target("turntable") == "object"


def test_only_background_masks_need_a_still_camera():
    assert [e for e in ENGINES if needs_still_camera(e)] == ["object-bg"]


def test_background_masks_are_refused_on_a_moving_camera():
    with pytest.raises(ValueError, match="still camera"):
        engine_factory(_fixture("orbit"), "object-bg", depth_runner=None)


def test_an_unknown_engine_is_refused():
    with pytest.raises(ValueError, match="engine must be one of"):
        engine_factory(_fixture("orbit"), "nerf", depth_runner=None)


def test_the_factory_records_what_it_builds(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    fixture = _fixture("orbit")
    factory, built = engine_factory(fixture, "object", depth_runner=object())
    engine = factory(tmp_path)
    assert built == [engine]
    # An orbit fixture's object engine tracks the scene: without a mask on the
    # keypoints, the observer detects across the whole frame.
    assert engine._observer._on_object is False
    masks = engine._observer._masks
    assert masks is not None and callable(masks)


def test_true_masks_look_frames_up_by_name(tmp_path):
    from monocle_eval.engines import true_masks

    fixture = _fixture("turntable")
    fixture.frames = [tmp_path / "frame_00000.png", tmp_path / "frame_00001.png"]
    seen = []
    fixture.mask = lambda index: seen.append(index) or np.zeros((2, 2), bool)  # type: ignore[method-assign]
    provide = true_masks(fixture)
    provide(Path("/elsewhere/frame_00001.png"), np.zeros((2, 2, 3), np.uint8))
    assert seen == [1]


def test_isnet_masks_work_on_either_capture(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    from monocle_sidecar.models.mask.salient import SalientMask

    for mode in ("orbit", "turntable"):
        factory, _ = engine_factory(_fixture(mode), "object-isnet", depth_runner=object())
        engine = factory(tmp_path)
        assert isinstance(engine._observer._masks, SalientMask)
    # A moving camera fuses a margin around the object; a turned one only the object.
    orbit, _ = engine_factory(_fixture("orbit"), "object-isnet", depth_runner=object())
    assert orbit(tmp_path)._observer._fuse_region == "around-object"
    turned, _ = engine_factory(_fixture("turntable"), "object-isnet", depth_runner=object())
    assert turned(tmp_path)._observer._fuse_region == "object"
