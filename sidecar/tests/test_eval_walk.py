"""Walk tier: the default Object scan, end to end, on a synthetic orbit.

This is the regression gate the default scan never had. It renders a fixture
with known depth and poses, runs the shipped walk recipe through the same
backend entry point the app uses, and holds it to floors set just under the
measured Phase 1 numbers (docs/baseline/README.md). A change that breaks
tracking, scale, fusion, cleanup, or export fails here instead of on a user's
desk.

Needs the walk extra (OpenCV, Open3D, trimesh). The Depth Anything test also
needs the model weights and skips without them.
"""

from __future__ import annotations

import numpy as np
import pytest

pytestmark = pytest.mark.walk

# Floors for the camera-orbits-a-box fixture, set below the measured values with
# room for platform differences in ORB and RANSAC. Measured
# (docs/baseline/README.md): exact depth places 36/36 at 0.73 deg, shape
# F 0.61, tracked F 0.15; DA2 places 36/36, shape F 0.54. Before full-resolution
# tracking the same fixture placed 21/36 at 6.3 deg, which every floor rejects.
GT_MIN_PLACED_RATIO = 0.9
GT_MAX_ROT_ERR_DEG = 1.5
GT_MIN_SHAPE_FSCORE = 0.45
GT_MIN_TRACKED_FSCORE = 0.08
DA2_MIN_PLACED_RATIO = 0.9
DA2_MIN_SHAPE_FSCORE = 0.4


@pytest.fixture(scope="module")
def orbit_box(tmp_path_factory):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    pytest.importorskip("trimesh")
    from monocle_eval.fixtures import load_fixture, write_fixture
    from monocle_eval.scenes import fixture_spec

    root = tmp_path_factory.mktemp("fixtures")
    return load_fixture(write_fixture(fixture_spec("orbit-box"), root))


def test_orbit_with_exact_depth_reconstructs_the_object(orbit_box, tmp_path):
    from monocle_eval.runner import run_fixture

    record = run_fixture(orbit_box, "gt", tmp_path)
    assert record["error"] is None
    pose = record["pose"]
    assert pose["placed_ratio"] >= GT_MIN_PLACED_RATIO, pose
    assert pose["rel_rot_err_median_deg"] <= GT_MAX_ROT_ERR_DEG, pose
    assert record["surface"]["refined"]["fscore"] >= GT_MIN_SHAPE_FSCORE, record["surface"]
    assert record["surface"]["tracked"]["fscore"] >= GT_MIN_TRACKED_FSCORE, record["surface"]
    assert record["health"]["largest_fraction"] > 0.95, record["health"]


def test_placed_poses_start_at_the_anchor(orbit_box):
    """The first fused frame defines the world, so its pose is the identity."""
    from monocle_eval.depth_sources import GroundTruthDepth
    from monocle_sidecar.live import LiveWalkFusion

    engine = LiveWalkFusion(depth_runner=GroundTruthDepth(orbit_box), frames_dir=orbit_box.root)
    for path in orbit_box.frames[:4]:
        engine.add_frame(path)
    assert engine.placed_poses, "no frame placed in the first four"
    first = min(engine.placed_poses)
    np.testing.assert_allclose(engine.placed_poses[first], np.eye(4))
    assert set(engine.placed_poses) <= set(range(4))


def test_orbit_with_depth_anything(orbit_box, tmp_path):
    pytest.importorskip("onnxruntime")
    from monocle_eval.runner import run_fixture
    from monocle_sidecar.models.depth.da2_onnx import resolve_model_path

    try:
        resolve_model_path()
    except Exception as error:  # noqa: BLE001 - no weights, no network
        pytest.skip(f"Depth Anything V2 weights unavailable: {error}")

    record = run_fixture(orbit_box, "da2", tmp_path)
    assert record["error"] is None
    assert record["pose"]["placed_ratio"] >= DA2_MIN_PLACED_RATIO, record["pose"]
    assert record["surface"]["refined"]["fscore"] >= DA2_MIN_SHAPE_FSCORE, record["surface"]
