"""Synthetic fixtures: capture paths, rendering, and the on-disk format.

The capture-path and texture tests are pure numpy. Rendering needs Open3D and is
skipped without it.
"""

from __future__ import annotations

from dataclasses import replace

import numpy as np
import pytest

from monocle_eval.fixtures import nerfstudio_to_opencv, opencv_to_nerfstudio
from monocle_eval.render import hash01
from monocle_eval.scenes import CaptureSpec, FixtureSpec, capture_path, look_at


def test_look_at_is_a_proper_rotation_facing_the_target():
    cfw = look_at(np.array([0.0, -0.33, 0.2]), np.array([0.0, 0.0, 0.05]))
    rotation = cfw[:3, :3]
    np.testing.assert_allclose(rotation @ rotation.T, np.eye(3), atol=1e-12)
    assert np.linalg.det(rotation) == pytest.approx(1.0)
    target_cam = cfw[:3, :3] @ np.array([0.0, 0.0, 0.05]) + cfw[:3, 3]
    assert target_cam[0] == pytest.approx(0.0, abs=1e-12)
    assert target_cam[1] == pytest.approx(0.0, abs=1e-12)
    assert target_cam[2] > 0
    # World up points up the image (negative camera y).
    assert (cfw[:3, :3] @ np.array([0.0, 0.0, 1.0]))[1] < 0


def test_turntable_is_an_orbit_seen_from_the_object():
    """Turning the object by +a in front of a still camera puts the camera at -a
    around the object: the two capture modes see the same views."""
    turntable = capture_path(CaptureSpec("turntable", frames=8))
    orbit = capture_path(CaptureSpec("orbit", frames=8, sweep_deg=-360.0))
    for (cfw_t, wfo_t), (cfw_o, wfo_o) in zip(turntable, orbit):
        np.testing.assert_allclose(cfw_t @ wfo_t, cfw_o @ wfo_o, atol=1e-12)


def test_nerfstudio_pose_round_trip():
    cfo = look_at(np.array([0.2, -0.3, 0.2]), np.array([0.0, 0.0, 0.05]))
    np.testing.assert_allclose(nerfstudio_to_opencv(opencv_to_nerfstudio(cfo)), cfo, atol=1e-12)
    # nerfstudio's camera looks down its -z.
    c2w = opencv_to_nerfstudio(cfo)
    forward_world = -c2w[:3, 2]
    expected = np.array([0.0, 0.0, 0.05]) - c2w[:3, 3]
    assert np.dot(forward_world, expected / np.linalg.norm(expected)) > 0.99


def test_texture_hash_is_stable_and_in_range():
    cells = np.array([[0, 0, 0], [1, 2, 3], [-4, 5, -6]])
    a = hash01(cells, seed=3)
    np.testing.assert_array_equal(a, hash01(cells, seed=3))
    assert ((a >= 0) & (a < 1)).all()
    assert not np.array_equal(a, hash01(cells, seed=4))


_SMALL = CaptureSpec("orbit", frames=3, width=160, height=120, fx=130.0)


def _renderer(capture: CaptureSpec, object_name: str = "box"):
    pytest.importorskip("open3d")
    from monocle_eval.render import SceneRenderer

    return SceneRenderer(object_name, capture)


def test_rendered_depth_agrees_with_pose_and_object_surface():
    """Back-project object pixels with the true depth and pose: they must land on
    the true object surface. This ties depth, intrinsics, and pose together."""
    o3d = pytest.importorskip("open3d")
    renderer = _renderer(_SMALL)
    frame = renderer.render(1)
    k = _SMALL.intrinsics()
    v, u = np.nonzero(frame.mask)
    z = frame.depth[v, u]
    cam = np.stack(((u + 0.5 - k["cx"]) / k["fx"] * z, (v + 0.5 - k["cy"]) / k["fy"] * z, z), axis=1)
    object_from_camera = np.linalg.inv(frame.camera_from_object)
    points = cam @ object_from_camera[:3, :3].T + object_from_camera[:3, 3]

    scene = o3d.t.geometry.RaycastingScene()
    scene.add_triangles(o3d.t.geometry.TriangleMesh.from_legacy(renderer.parts[0].mesh))
    distance = scene.compute_distance(o3d.core.Tensor(points.astype(np.float32))).numpy()
    assert np.median(distance) < 1e-4
    assert (distance < 1e-3).mean() > 0.98


def test_render_is_deterministic_and_masks_are_consistent():
    renderer = _renderer(_SMALL)
    a, b = renderer.render(0), renderer.render(0)
    np.testing.assert_array_equal(a.rgb, b.rgb)
    assert a.mask.any()
    assert (a.depth[a.mask] > 0).all()


def test_masked_capture_blacks_out_everything_but_the_object():
    frame = _renderer(replace(_SMALL, mode="turntable", masked=True)).render(1)
    assert (frame.rgb[~frame.mask] == 0).all()
    assert frame.rgb[frame.mask].mean() > 10


def test_fixture_round_trips_through_disk(tmp_path):
    pytest.importorskip("open3d")
    from monocle_eval.fixtures import load_fixture, write_fixture

    spec = FixtureSpec("tiny-orbit-box", "box", _SMALL)
    root = write_fixture(spec, tmp_path)
    fixture = load_fixture(root)
    assert [p.name for p in fixture.frames] == ["frame_00000.png", "frame_00001.png", "frame_00002.png"]
    assert fixture.object_mesh_path.exists()

    from monocle_eval.render import SceneRenderer

    expected = SceneRenderer("box", _SMALL).render(2)
    np.testing.assert_allclose(fixture.camera_from_object[2], expected.camera_from_object, atol=1e-9)
    np.testing.assert_array_equal(fixture.rgb(2), expected.rgb)
    np.testing.assert_array_equal(fixture.mask(2), expected.mask)
    # Depth is stored in whole millimeters.
    assert np.abs(fixture.depth(2) - expected.depth).max() <= 0.0005 + 1e-6

    # A current fixture is reused, not re-rendered.
    stamp = (root / "frame_00000.png").stat().st_mtime_ns
    write_fixture(spec, tmp_path)
    assert (root / "frame_00000.png").stat().st_mtime_ns == stamp


def test_the_empty_scene_frame_drops_only_the_object():
    pytest.importorskip("open3d")
    cv2 = pytest.importorskip("cv2")
    from monocle_eval.render import SceneRenderer

    renderer = SceneRenderer("box", replace(_SMALL, mode="turntable"))
    full = renderer.render(0)
    empty = renderer.render(0, with_object=False)
    assert not empty.mask.any()
    diff = np.abs(full.rgb.astype(int) - empty.rgb.astype(int)).sum(axis=2)
    near = cv2.dilate(full.mask.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
    assert diff[full.mask].mean() > 20  # the object is gone
    assert diff[~near].mean() < 12  # elsewhere only sensor noise differs
    assert diff[~near].mean() > 0  # ...which is fresh, not copied


def test_a_shorter_rerender_leaves_no_stale_frames(tmp_path):
    pytest.importorskip("open3d")
    from monocle_eval.fixtures import load_fixture, write_fixture

    write_fixture(FixtureSpec("shrinking", "box", _SMALL), tmp_path)
    shorter = replace(_SMALL, frames=2)
    root = write_fixture(FixtureSpec("shrinking", "box", shorter), tmp_path)
    assert sorted(p.name for p in root.glob("frame_*.png")) == ["frame_00000.png", "frame_00001.png"]
    assert len(list((root / "depth").glob("*.png"))) == 2
    assert len(list((root / "masks").glob("*.png"))) == 2
    assert len(load_fixture(root).frames) == 2


def test_ground_truth_depth_lands_on_the_engine_grid(tmp_path):
    pytest.importorskip("open3d")
    from PIL import Image

    from monocle_eval.depth_sources import GroundTruthDepth, stride_for
    from monocle_eval.fixtures import load_fixture, write_fixture

    capture = replace(_SMALL, width=640, height=480, fx=520.0, frames=2)
    fixture = load_fixture(write_fixture(FixtureSpec("gt-grid", "box", capture), tmp_path))
    runner = GroundTruthDepth(fixture)
    with Image.open(fixture.frames[1]) as image:
        disparity, rgb, intr = runner.run(image.convert("RGB"))
    step = stride_for(480, 640)
    assert step == 3
    assert disparity.shape == rgb.shape[:2] == (160, 214)
    assert intr["fx"] == pytest.approx(520.0 / 3)
    depth = fixture.depth(1)[::3, ::3]
    has_surface = depth > 0
    np.testing.assert_allclose(disparity[has_surface], 1.0 / depth[has_surface], rtol=1e-5)
