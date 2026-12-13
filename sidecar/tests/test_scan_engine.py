"""Choosing the fusion engine by what moved during capture."""

from __future__ import annotations

import numpy as np
import pytest
from PIL import Image

from monocle_sidecar.core.project import background_name, list_background, list_frames
from monocle_sidecar.errors import InvalidParams
from monocle_sidecar.models.depth.da3_options import Da3Options
from monocle_sidecar.pipelines import scan_engine
from monocle_sidecar.pipelines.scan_engine import PreviewThrottle, background_masks, mask_source, require_motion


def test_motion_defaults_to_a_moving_camera():
    assert require_motion({}) == "camera"
    assert require_motion({"motion": None}) == "camera"
    assert require_motion({"motion": "object"}) == "object"


def test_an_unknown_motion_is_refused():
    with pytest.raises(InvalidParams, match="motion must be one of camera, object"):
        require_motion({"motion": "turntable"})


def test_empty_scene_frames_are_not_capture_frames(tmp_path):
    for name in ("frame_00000.png", background_name(1), background_name(0)):
        (tmp_path / name).write_bytes(b"png")
    assert [p.name for p in list_frames(tmp_path)] == ["frame_00000.png"]
    assert [p.name for p in list_background(tmp_path)] == ["background_00000.png", "background_00001.png"]


def test_masks_come_from_the_empty_scene_only_for_a_turned_object_that_has_one(tmp_path):
    # A moving camera has no still background; a skipped empty scene leaves
    # nothing to compare against. Both fall back to ISNet.
    assert mask_source("camera", tmp_path) == "isnet"
    assert mask_source("object", tmp_path) == "isnet"
    (tmp_path / background_name(0)).write_bytes(b"png")
    assert mask_source("object", tmp_path) == "empty-scene"
    assert mask_source("camera", tmp_path) == "isnet"


def test_masks_come_from_the_median_empty_scene(tmp_path):
    pytest.importorskip("cv2")
    rng = np.random.default_rng(3)
    scene = rng.integers(60, 200, (120, 160, 3), dtype=np.uint8)
    for index in range(3):
        noisy = np.clip(scene.astype(int) + rng.integers(-3, 4, scene.shape), 0, 255).astype(np.uint8)
        Image.fromarray(noisy).save(tmp_path / background_name(index))
    # Someone's hand passed through one empty-scene frame; the median drops it.
    with Image.open(tmp_path / background_name(1)) as handle:
        hand = np.asarray(handle).copy()
    hand[10:40, 10:40] = 250
    Image.fromarray(hand).save(tmp_path / background_name(1))

    masks = background_masks(tmp_path)
    assert masks(None, scene) is None  # nothing in view
    frame = scene.copy()
    frame[50:90, 60:110] = (20, 200, 40)
    mask = masks(None, frame)
    assert mask is not None
    assert mask[70, 85] and not mask[25, 25]


def test_each_motion_builds_the_object_engine_with_its_masks(monkeypatch, tmp_path):
    built = []

    class ObjectScanFusion:
        def __init__(self, **kwargs) -> None:
            built.append(kwargs)

    from monocle_sidecar.models.mask.salient import SalientMask
    from monocle_sidecar.tracking import object_fusion

    monkeypatch.setattr(object_fusion, "ObjectScanFusion", ObjectScanFusion)
    monkeypatch.setattr(scan_engine, "background_masks", lambda _dir: "empty-scene masks")

    scan_engine.build_engine("camera", tmp_path, "runner")
    scan_engine.build_engine("object", tmp_path, "runner")  # empty scene skipped
    (tmp_path / background_name(0)).write_bytes(b"png")
    scan_engine.build_engine("object", tmp_path, "runner")
    camera, skipped, turned = built
    assert camera["track_on"] == "scene" and isinstance(camera["mask_provider"], SalientMask)
    assert skipped["track_on"] == "object" and isinstance(skipped["mask_provider"], SalientMask)
    assert turned["track_on"] == "object" and turned["mask_provider"] == "empty-scene masks"
    assert all(b["depth_runner"] == "runner" and b["frames_dir"] == tmp_path for b in built)


def test_an_unknown_motion_builds_nothing(tmp_path):
    with pytest.raises(InvalidParams):
        scan_engine.build_engine("turntable", tmp_path, "runner")


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class _Deferred:
    """An engine whose add_frame returns nothing, like ObjectScanFusion."""

    def __init__(self) -> None:
        self.extractions = 0

    def mesh(self) -> str:
        self.extractions += 1
        return f"mesh {self.extractions}"


def test_a_returned_mesh_passes_straight_through():
    throttle = PreviewThrottle(object(), clock=_Clock())
    assert throttle.after_frame("mesh") == "mesh"
    assert throttle.after_frame(None) is None  # no mesh() to ask


def test_a_deferred_engine_is_asked_for_a_mesh_at_most_every_interval():
    clock, engine = _Clock(), _Deferred()
    throttle = PreviewThrottle(engine, interval=2.0, clock=clock)
    assert throttle.after_frame(None) == "mesh 1"
    clock.now = 1.5
    assert throttle.after_frame(None) is None
    clock.now = 2.1
    assert throttle.after_frame(None) == "mesh 2"
    assert engine.extractions == 2


def test_the_fuse_key_names_the_motion_and_the_empty_scene(monkeypatch, tmp_path):
    from monocle_sidecar.pipelines import walk

    monkeypatch.setattr(
        "monocle_sidecar.models.depth.da2_onnx.resolve_model_path", lambda: tmp_path / "da2.onnx"
    )
    camera = walk._fuse_params("camera", tmp_path, "auto")
    assert camera["motion"] == "camera" and "background" not in camera
    assert camera["masks"] == "isnet"
    skipped = walk._fuse_params("object", tmp_path, "auto")
    assert skipped["masks"] == "isnet" and skipped != camera

    Image.fromarray(np.zeros((4, 4, 3), np.uint8)).save(tmp_path / background_name(0))
    first = walk._fuse_params("object", tmp_path, "auto")
    Image.fromarray(np.full((4, 4, 3), 9, np.uint8)).save(tmp_path / background_name(0))
    second = walk._fuse_params("object", tmp_path, "auto")
    assert first["engine"] == "object-scan" and first["masks"] == "empty-scene"
    assert first["background"] != second["background"]


def test_the_final_scan_of_a_moving_camera_runs_da3_on_a_gpu(monkeypatch):
    monkeypatch.delenv(scan_engine.ENGINE_ENV, raising=False)
    assert scan_engine.final_engine_kind("camera", gpu_check=lambda: True) == "da3"
    assert scan_engine.final_engine_kind("camera", gpu_check=lambda: False) == "object-scan"
    # A turned object stays on the object engine: the still room tells DA3
    # the camera never moved.
    assert scan_engine.final_engine_kind("object", gpu_check=lambda: True) == "object-scan"


def test_the_user_can_choose_the_depth_model_for_a_moving_camera(monkeypatch):
    from monocle_sidecar.errors import MissingComponent

    monkeypatch.delenv(scan_engine.ENGINE_ENV, raising=False)
    gpu = lambda: True  # noqa: E731
    assert scan_engine.final_engine_kind("camera", gpu, "da2") == "object-scan"
    # DA3 on request runs even without a GPU: slow, but the user's call.
    assert scan_engine.final_engine_kind("camera", lambda: False, "da3", installed_check=lambda: True) == "da3"
    with pytest.raises(MissingComponent, match="Download it in Settings"):
        scan_engine.final_engine_kind("camera", gpu, "da3", installed_check=lambda: False)
    # A turned object stays on the object engine whatever was asked for.
    assert scan_engine.final_engine_kind("object", gpu, "da3", installed_check=lambda: True) == "object-scan"


def test_an_unknown_depth_model_is_refused():
    with pytest.raises(InvalidParams, match="depthModel"):
        scan_engine.require_depth_model({"depthModel": "nerf"})
    assert scan_engine.require_depth_model({}) == "auto"


def test_the_final_engine_can_be_forced(monkeypatch):
    monkeypatch.setenv(scan_engine.ENGINE_ENV, "da3")
    assert scan_engine.final_engine_kind("object", gpu_check=lambda: False) == "da3"
    monkeypatch.setenv(scan_engine.ENGINE_ENV, "nerf")
    with pytest.raises(InvalidParams, match="MONOCLE_FINAL_ENGINE"):
        scan_engine.final_engine_kind("camera")


def test_the_fuse_cache_names_the_final_engine(monkeypatch, tmp_path):
    from monocle_sidecar.pipelines import walk

    monkeypatch.setattr("monocle_sidecar.models.depth.da2_onnx.resolve_model_path", lambda: tmp_path / "m.onnx")
    monkeypatch.setenv(scan_engine.ENGINE_ENV, "da3")
    assert walk._fuse_params("camera", tmp_path, "auto")["engine"] == "da3"
    monkeypatch.setenv(scan_engine.ENGINE_ENV, "object-scan")
    assert walk._fuse_params("camera", tmp_path, "auto")["engine"] == "object-scan"


def test_a_depth_camera_capture_runs_the_rgbd_engine(tmp_path, monkeypatch):
    from monocle_sidecar.pipelines import walk
    from monocle_sidecar.rgbd.session import RgbdFrame, SessionWriter

    assert scan_engine.engine_kind("camera", tmp_path) == "object-scan"
    k = np.array([[30.0, 0, 16], [0, 30.0, 12], [0, 0, 1]])
    SessionWriter(tmp_path, "test").add(
        RgbdFrame(np.zeros((24, 32, 3), np.uint8), np.full((24, 32), 0.5, np.float32), k)
    )
    # Measured depth wins whatever moved and whatever models are installed.
    monkeypatch.setenv(scan_engine.ENGINE_ENV, "da3")
    assert scan_engine.engine_kind("object", tmp_path) == "rgbd"
    # Without device poses the frames can only be placed by markerless
    # tracking, which is the user's to turn on; the key names the source.
    assert walk._fuse_params("camera", tmp_path, "auto", markerless=True) == {"engine": "rgbd", "poses": "markerless"}
    # The depth is part of what the fuse stage is keyed on.
    assert len(walk._input_hashes([], tmp_path)) == 2  # one depth file + intrinsics


def test_forcing_the_rgbd_engine_without_depth_is_refused(tmp_path, monkeypatch):
    from monocle_sidecar.pipelines import walk

    monkeypatch.setenv(scan_engine.ENGINE_ENV, "rgbd")
    with pytest.raises(InvalidParams, match="depth-camera"):
        scan_engine.engine_kind("camera", tmp_path)
    # The cache key and the engine come from the same choice, so neither can
    # name rgbd while the object engine runs.
    with pytest.raises(InvalidParams):
        walk._fuse_params("camera", tmp_path, "auto")
    with pytest.raises(InvalidParams):
        scan_engine.build_final_engine("camera", tmp_path, None)


def _depth_session(folder, poses):
    from monocle_sidecar.rgbd.session import RgbdFrame, SessionWriter

    k = np.array([[30.0, 0, 16], [0, 30.0, 12], [0, 0, 1]])
    writer = SessionWriter(folder, "test")
    for pose in poses:
        writer.add(RgbdFrame(np.zeros((24, 32, 3), np.uint8), np.full((24, 32), 0.5, np.float32), k, pose))


def test_a_depth_recording_without_poses_needs_markerless_tracking(tmp_path):
    from monocle_sidecar.errors import NoPoses
    from monocle_sidecar.pipelines import walk

    _depth_session(tmp_path, [None, None])
    # Refused before any work, by the cache key, with the fix in the message.
    with pytest.raises(NoPoses, match="Markerless tracking"):
        walk._fuse_params("camera", tmp_path, "auto")
    with pytest.raises(NoPoses):
        scan_engine.build_final_engine("camera", tmp_path, None)
    with pytest.raises(NoPoses):
        scan_engine.build_engine("camera", tmp_path, None)


def test_markerless_tracking_picks_the_fragment_engine_and_a_live_preview(tmp_path):
    pytest.importorskip("open3d")
    from monocle_sidecar.rgbd.fragments import FragmentScanFusion
    from monocle_sidecar.rgbd.scan import RgbdScanFusion

    _depth_session(tmp_path, [None, None])
    assert isinstance(scan_engine.build_final_engine("camera", tmp_path, None, markerless=True), FragmentScanFusion)
    # The fragment engine places nothing until it finishes, so the preview
    # runs the tracker that places frames as they come.
    assert isinstance(scan_engine.build_engine("camera", tmp_path, None, markerless=True), RgbdScanFusion)


def test_device_poses_are_the_default_and_need_no_tracking(tmp_path):
    pytest.importorskip("open3d")
    from monocle_sidecar.pipelines import walk
    from monocle_sidecar.rgbd.device_poses import DevicePoseFusion

    _depth_session(tmp_path, [np.eye(4), np.eye(4)])
    assert walk._fuse_params("camera", tmp_path, "auto") == {"engine": "rgbd", "poses": "device"}
    for markerless in (False, True):
        final = scan_engine.build_final_engine("camera", tmp_path, None, markerless=markerless)
        live = scan_engine.build_engine("camera", tmp_path, None, markerless=markerless)
        assert isinstance(final, DevicePoseFusion) and isinstance(live, DevicePoseFusion)


def test_markerless_must_be_a_boolean():
    assert scan_engine.require_markerless({}) is False
    assert scan_engine.require_markerless({"markerless": True}) is True
    with pytest.raises(InvalidParams, match="markerless"):
        scan_engine.require_markerless({"markerless": "yes"})


def test_the_da3_size_is_part_of_the_fuse_key(tmp_path, monkeypatch):
    from monocle_sidecar.models.depth import da3_runtime
    from monocle_sidecar.pipelines import walk

    monkeypatch.delenv("MONOCLE_DA3_CKPT", raising=False)
    monkeypatch.delenv(da3_runtime.LARGE_CKPT_ENV, raising=False)
    monkeypatch.setenv(scan_engine.ENGINE_ENV, "da3")
    base = walk._fuse_params("camera", tmp_path, "da3")
    large = walk._fuse_params("camera", tmp_path, "da3", da3=Da3Options("large"))
    assert base["da3_checkpoint"] == "depth-anything/DA3-BASE"
    assert large["da3_checkpoint"] == "depth-anything/DA3-LARGE-1.1"


def test_pose_refinement_is_part_of_the_fuse_key_for_a_moving_camera(tmp_path, monkeypatch):
    from monocle_sidecar.pipelines import walk

    monkeypatch.setenv(scan_engine.ENGINE_ENV, "da3")
    assert walk._fuse_params("camera", tmp_path, "da3")["da3_refine"] is True
    off = walk._fuse_params("camera", tmp_path, "da3", da3=Da3Options(refine_poses=False))
    assert off["da3_refine"] is False
    # A turned object is never refined, so the choice cannot change its scan.
    assert walk._fuse_params("object", tmp_path, "da3")["da3_refine"] is False


def test_the_frame_step_limit_follows_the_session_source():
    from monocle_sidecar.rgbd.pair_registration import MAX_STEP_DEG

    # A full-rate recording gets the tight limit; frames a live scan kept,
    # which can be far apart, get a wide one.
    assert scan_engine.fragment_config("tum").max_step_deg == MAX_STEP_DEG
    assert scan_engine.fragment_config("stray").max_step_deg == MAX_STEP_DEG
    assert scan_engine.fragment_config("openni2").max_step_deg == 30.0
    assert scan_engine.fragment_config("unknown").max_step_m == 0.3
