"""A turn-the-object capture through the Object scan, end to end.

The request the app sends: frames from a still camera with the object turning,
the empty scene captured first as ``background_*.png``, ``motion: "object"``,
and the real Depth Anything V2 model. The shipped engine places none of these
frames; the object engine must return a mesh of the object alone.
"""

from __future__ import annotations

import shutil

import numpy as np
import pytest

pytestmark = pytest.mark.walk


@pytest.fixture(scope="module")
def capture(tmp_path_factory):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    pytest.importorskip("onnxruntime")
    from monocle_eval.fixtures import BACKGROUND_FILE, load_fixture, write_fixture
    from monocle_eval.scenes import fixture_spec
    from monocle_sidecar.core.project import background_name
    from monocle_sidecar.models.depth.da2_onnx import resolve_model_path

    try:
        resolve_model_path()
    except Exception as error:  # noqa: BLE001 - no weights, no network
        pytest.skip(f"Depth Anything V2 weights unavailable: {error}")
    fixture = load_fixture(write_fixture(fixture_spec("turntable-box"), tmp_path_factory.mktemp("fx")))
    shutil.copy(fixture.root / BACKGROUND_FILE, fixture.root / background_name(0))
    return fixture


def _reconstruct(capture, out_dir, motion):
    from monocle_sidecar.backends.walkaround import WalkaroundBackend
    from monocle_sidecar.registry import Registry

    backend = WalkaroundBackend(Registry.load().config("depth-anything-v2-walk"))
    params = {"framesDir": str(capture.root), "outputDir": str(out_dir), "motion": motion, "color": True}
    return backend.reconstruct(params, lambda *_: None, lambda: False)


def test_a_turned_object_scans_as_the_object_alone(capture, tmp_path):
    import open3d as o3d

    result = _reconstruct(capture, tmp_path, "object")
    mesh = o3d.io.read_triangle_mesh(result["meshPath"])
    assert len(mesh.triangles) > 1000
    # Depth Anything V2 leaves the scale loose, but the room and the plate (a
    # 30 cm disc) are gone: what is left is about the box's size.
    reference = o3d.io.read_triangle_mesh(str(capture.object_mesh_path))
    box = np.ptp(np.asarray(reference.vertices), axis=0).max()
    scanned = np.ptp(np.asarray(mesh.vertices), axis=0).max() / 1000.0  # the STL is in millimeters
    assert 0.5 * box < scanned < 2.0 * box


def test_the_moving_camera_engine_cannot_scan_a_turned_object(capture, tmp_path):
    from monocle_sidecar.errors import EmptyResult

    with pytest.raises(EmptyResult):
        _reconstruct(capture, tmp_path, "camera")
