"""Walk tier: the Phase 3 object engine, end to end, on synthetic captures.

On a turntable the shipped engine places none of the frames (the still room
outvotes the turning object); ObjectScanFusion, given the object's mask, tracks
the object against itself. On an orbit it tracks the whole scene. Either way it
fuses only the object. Floors sit under the measured values
(docs/baseline/object-engine.md) with room for platform differences in ORB and
RANSAC.
"""

from __future__ import annotations

import numpy as np
import pytest

pytestmark = pytest.mark.walk

# Measured with exact depth and true masks: 36/36 placed, 0.38 deg per step,
# tracked F 1.00, 0% of the mesh off the object.
GT_MIN_PLACED_RATIO = 0.95
GT_MAX_ROT_ERR_DEG = 1.0
GT_MIN_TRACKED_FSCORE = 0.9
GT_MAX_OFF_OBJECT = 0.05
# Orbit, tracking the scene, measured: 36/36, 0.05 deg per step, F 0.99, 0% off.
ORBIT_GT_MAX_ROT_ERR_DEG = 0.3


def _render(tmp_path_factory, name):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    pytest.importorskip("trimesh")
    from monocle_eval.fixtures import load_fixture, write_fixture
    from monocle_eval.scenes import fixture_spec

    return load_fixture(write_fixture(fixture_spec(name), tmp_path_factory.mktemp("fixtures")))


@pytest.fixture(scope="module")
def turntable_box(tmp_path_factory):
    return _render(tmp_path_factory, "turntable-box")


@pytest.fixture(scope="module")
def orbit_box(tmp_path_factory):
    return _render(tmp_path_factory, "orbit-box")


def test_turned_object_reconstructs_with_exact_depth(turntable_box, tmp_path):
    from monocle_eval.runner import run_fixture

    record = run_fixture(turntable_box, "gt", tmp_path, engine="object")
    assert record["error"] is None
    pose = record["pose"]
    assert pose["placed_ratio"] >= GT_MIN_PLACED_RATIO, pose
    assert pose["rel_rot_err_median_deg"] <= GT_MAX_ROT_ERR_DEG, pose
    surface = record["surface"]
    assert surface["tracked"]["fscore"] >= GT_MIN_TRACKED_FSCORE, surface
    assert surface["outside_fraction"] <= GT_MAX_OFF_OBJECT, surface


def test_moving_camera_tracks_the_scene_and_fuses_the_object(orbit_box, tmp_path):
    from monocle_eval.runner import run_fixture

    record = run_fixture(orbit_box, "gt", tmp_path, engine="object")
    assert record["error"] is None
    pose = record["pose"]
    assert pose["placed_ratio"] >= GT_MIN_PLACED_RATIO, pose
    assert pose["rel_rot_err_median_deg"] <= ORBIT_GT_MAX_ROT_ERR_DEG, pose
    surface = record["surface"]
    assert surface["tracked"]["fscore"] >= GT_MIN_TRACKED_FSCORE, surface
    # The shipped engine's orbit meshes are 98% table and wall.
    assert surface["outside_fraction"] <= GT_MAX_OFF_OBJECT, surface


def test_tracking_state_and_world_anchor(turntable_box):
    from monocle_eval.depth_sources import GroundTruthDepth
    from monocle_sidecar.tracking.object_fusion import ObjectScanFusion

    index = {p.name: i for i, p in enumerate(turntable_box.frames)}
    engine = ObjectScanFusion(
        depth_runner=GroundTruthDepth(turntable_box),
        mask_provider=lambda path, rgb: turntable_box.mask(index[path.name]),
    )
    assert engine.tracking == "starting"
    engine.add_frame(turntable_box.frames[0])
    # Tracking only the object, the first frame with enough of it is the world.
    assert engine.tracking == "tracking"
    np.testing.assert_allclose(engine.placed_poses[0], np.eye(4))
    for path in turntable_box.frames[1:4]:
        engine.add_frame(path)
    assert engine.tracking == "tracking"
    # Fusion waits for frames to leave the adjustment window; finish fuses them.
    assert engine.depth_scales == {}
    mesh = engine.finish()
    assert len(mesh.triangles) > 0
    assert set(engine.depth_scales) == {0, 1, 2, 3}


def test_without_a_mask_the_object_engine_tracks_the_scene(turntable_box):
    """No mask means whole-frame tracking: on a turntable the still room wins
    and nothing past the anchor places, the failure masks exist to fix."""
    from monocle_eval.depth_sources import GroundTruthDepth
    from monocle_sidecar.tracking.object_fusion import ObjectScanFusion

    engine = ObjectScanFusion(depth_runner=GroundTruthDepth(turntable_box))
    for path in turntable_box.frames[:6]:
        engine.add_frame(path)
    assert engine.tracking == "starting"
    assert engine.placed_poses == {}


@pytest.fixture(scope="module")
def orbit_mug(tmp_path_factory):
    pytest.importorskip("onnxruntime")
    from monocle_sidecar.models.depth.da2_onnx import resolve_model_path

    try:
        resolve_model_path()
    except Exception as error:  # noqa: BLE001 - no weights, no network
        pytest.skip(f"Depth Anything V2 weights unavailable: {error}")
    return _render(tmp_path_factory, "orbit-mug")


# Finding 5: fusing only the mug's pixels on a Depth Anything V2 orbit scored
# tracked F 0.11 (shape 0.40); the mug plus a margin of its surroundings 0.74
# (shape 0.86). The shipped engine scores 0.47.
ORBIT_DA2_MIN_TRACKED_FSCORE = 0.5


def test_moving_camera_with_model_depth_fuses_a_margin_around_the_object(orbit_mug, tmp_path):
    from monocle_eval.runner import run_fixture

    record = run_fixture(orbit_mug, "da2", tmp_path, engine="object")
    assert record["error"] is None
    surface = record["surface"]
    assert surface["tracked"]["fscore"] >= ORBIT_DA2_MIN_TRACKED_FSCORE, surface
    assert surface["outside_fraction"] <= GT_MAX_OFF_OBJECT, surface
