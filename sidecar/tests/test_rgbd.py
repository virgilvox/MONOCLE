"""RGB-D sessions, importers, and the classical depth-camera scan."""

from __future__ import annotations

import json

import numpy as np
import pytest
from PIL import Image

from monocle_sidecar.rgbd import importers, session


def _frame(depth_m: float = 0.5, pose=None) -> session.RgbdFrame:
    rgb = np.random.default_rng(0).integers(0, 255, (24, 32, 3), dtype=np.uint8)
    k = np.array([[30.0, 0, 16], [0, 30.0, 12], [0, 0, 1]])
    return session.RgbdFrame(rgb, np.full((24, 32), depth_m, np.float32), k, pose)


def test_depth_is_stored_as_millimeters():
    stored = session.depth_to_png(np.array([[0.0, 0.5, 1.2345, np.nan, 99.0]], np.float32))
    assert stored.dtype == np.uint16
    assert stored.tolist() == [[0, 500, 1234, 0, 65535]]
    assert session.depth_from_png(stored)[0, 1] == pytest.approx(0.5)


def test_a_session_round_trips(tmp_path):
    writer = session.SessionWriter(tmp_path, "test")
    pose = np.eye(4)
    pose[0, 3] = 0.1
    writer.add(_frame(0.5))
    writer.add(_frame(0.7, pose))
    assert session.is_rgbd(tmp_path)
    read = session.Session(tmp_path)
    assert read.count == 2 and read.source == "test" and read.size == (32, 24)
    second = read.frame(1)
    assert second.depth_m[0, 0] == pytest.approx(0.7)
    assert np.allclose(second.pose, pose)
    assert read.frame(0).pose is None
    # The color frames are ordinary capture frames.
    assert (tmp_path / "frame_00000.png").exists()


def test_depth_must_be_registered_to_color(tmp_path):
    frame = _frame()
    frame.depth_m = frame.depth_m[:10]
    with pytest.raises(ValueError, match="not registered"):
        session.SessionWriter(tmp_path, "test").add(frame)


def test_arkit_poses_become_opencv_camera_from_world():
    # An ARKit camera at the origin looking down -Z sees a point 1 m ahead at
    # world (0, 0, -1); in OpenCV camera coordinates that is +Z.
    cfw = importers.arkit_pose(0, 0, 0, 0, 0, 0, 1)
    point = cfw @ np.array([0.0, 0.0, -1.0, 1.0])
    assert np.allclose(point[:3], (0, 0, 1))
    # And world up (+Y in ARKit) is image up (-Y in OpenCV).
    assert np.allclose((cfw[:3, :3] @ [0, 1, 0]), (0, -1, 0))


def test_imports_a_tum_folder(tmp_path):
    source = tmp_path / "tum"
    (source / "rgb").mkdir(parents=True)
    (source / "depth").mkdir()
    (source / "calibration.txt").write_text("30 30 16 12\n")
    rows = []
    for i in range(3):
        Image.fromarray(np.full((24, 32, 3), 50 * i, np.uint8)).save(source / "rgb" / f"{i}.png")
        Image.fromarray(np.full((24, 32), 2500 * (i + 1), np.uint16)).save(source / "depth" / f"{i}.png")
        rows.append(f"{i}.0 rgb/{i}.png {i}.0 depth/{i}.png")
    (source / "associated.txt").write_text("\n".join(rows))
    assert importers.detect_format(source) == "tum"
    assert importers.import_recording(source, tmp_path / "session") == 3
    read = session.Session(tmp_path / "session")
    assert read.frame(2).depth_m[0, 0] == pytest.approx(1.5)  # 7500 / 5000
    assert json.loads((tmp_path / "session" / "intrinsics.json").read_text())["fx"] == 30


def test_an_unknown_folder_is_refused(tmp_path):
    with pytest.raises(ValueError, match="neither"):
        importers.detect_format(tmp_path)


def _tum_as_downloaded(source):
    """A TUM sequence as its archive unpacks: rgb.txt and depth.txt list
    each stream with its own timestamps, and nothing pairs them."""
    (source / "rgb").mkdir(parents=True)
    (source / "depth").mkdir()
    color_rows, depth_rows = ["# color images", "# timestamp filename"], ["# depth maps"]
    for i in range(3):
        Image.fromarray(np.full((24, 32, 3), 50 * i, np.uint8)).save(source / "rgb" / f"{i}.png")
        Image.fromarray(np.full((24, 32), 2500 * (i + 1), np.uint16)).save(source / "depth" / f"{i}.png")
        color_rows.append(f"{10 + i * 0.1:.4f} rgb/{i}.png")
        depth_rows.append(f"{10 + i * 0.1 + 0.008:.4f} depth/{i}.png")
    depth_rows.append("99.0000 depth/stray.png")  # no color frame near it
    (source / "rgb.txt").write_text("\n".join(color_rows))
    (source / "depth.txt").write_text("\n".join(depth_rows))


def test_a_tum_sequence_as_downloaded_is_paired_by_time(tmp_path):
    from monocle_sidecar.errors import BadMedia

    source = tmp_path / "tum"
    _tum_as_downloaded(source)
    # Without a calibration the intrinsics are not guessed; the error says
    # which file to add.
    with pytest.raises(BadMedia, match="no calibration.txt"):
        importers.detect_format(source)

    (source / "calibration.txt").write_text("30 30 16 12\n")
    assert importers.detect_format(source) == "tum"
    assert importers.tum_pairs(source) == [(f"rgb/{i}.png", f"depth/{i}.png") for i in range(3)]
    assert importers.import_recording(source, tmp_path / "session") == 3
    assert session.Session(tmp_path / "session").frame(2).depth_m[0, 0] == pytest.approx(1.5)


def test_an_empty_tum_calibration_says_what_it_needs(tmp_path):
    from monocle_sidecar.errors import BadMedia

    source = tmp_path / "tum"
    _tum_as_downloaded(source)
    (source / "calibration.txt").write_text("\n")
    with pytest.raises(BadMedia, match="fx fy cx cy"):
        importers.import_recording(source, tmp_path / "session")
    (source / "calibration.txt").write_text("30 30\n")
    with pytest.raises(BadMedia, match="fx fy cx cy"):
        importers.import_recording(source, tmp_path / "session")


def test_a_tum_recording_with_no_pairs_is_an_error_not_zero_frames(tmp_path):
    from monocle_sidecar.errors import BadMedia

    source = tmp_path / "tum"
    _tum_as_downloaded(source)
    (source / "calibration.txt").write_text("30 30 16 12\n")
    (source / "depth.txt").write_text("50.0 depth/0.png\n")  # an hour after the color
    with pytest.raises(BadMedia, match="no frame with both color and depth"):
        importers.import_recording(source, tmp_path / "session")


def _stray_export(source, video: bool = True, depth: bool = True):
    """A Stray Scanner export's text files, with or without its video and depth."""
    source.mkdir(parents=True)
    (source / "camera_matrix.csv").write_text("120,0,64\n0,120,48\n0,0,1\n")
    (source / "odometry.csv").write_text("timestamp, frame, x, y, z, qx, qy, qz, qw\n0, 0, 0, 0, 0, 0, 0, 0, 1\n")
    if video:
        (source / "rgb.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42 not really a video")
    if depth:
        (source / "depth").mkdir()
        Image.fromarray(np.full((24, 32), 800, np.uint16)).save(source / "depth" / "000000.png")


def test_a_stray_export_without_depth_is_an_error_not_zero_frames(tmp_path):
    from monocle_sidecar.errors import BadMedia

    source = tmp_path / "stray"
    _stray_export(source, depth=False)
    assert importers.detect_format(source) == "stray"
    with pytest.raises(BadMedia, match="no depth folder"):
        importers.import_recording(source, tmp_path / "session")


def test_a_stray_video_that_will_not_decode_is_an_error_not_zero_frames(tmp_path):
    pytest.importorskip("cv2")
    from monocle_sidecar.errors import BadMedia

    source = tmp_path / "stray"
    _stray_export(source)
    with pytest.raises(BadMedia, match="could not be decoded"):
        importers.import_recording(source, tmp_path / "session")


def test_imports_a_stray_scanner_export(tmp_path):
    cv2 = pytest.importorskip("cv2")
    source = tmp_path / "stray"
    (source / "depth").mkdir(parents=True)
    (source / "confidence").mkdir()
    writer = cv2.VideoWriter(str(source / "rgb.mp4"), cv2.VideoWriter_fourcc(*"mp4v"), 30, (128, 96))
    lines = ["timestamp, frame, x, y, z, qx, qy, qz, qw"]
    for i in range(2):
        writer.write(np.full((96, 128, 3), 100, np.uint8))
        Image.fromarray(np.full((24, 32), 800, np.uint16)).save(source / "depth" / f"{i:06d}.png")
        confidence = np.full((24, 32), 2, np.uint8)
        confidence[0, 0] = 0  # one unsure reading, dropped
        Image.fromarray(confidence).save(source / "confidence" / f"{i:06d}.png")
        lines.append(f"{i / 30}, {i}, 0.0, 0.0, {0.1 * i}, 0, 0, 0, 1")
    writer.release()
    (source / "odometry.csv").write_text("\n".join(lines))
    (source / "camera_matrix.csv").write_text("120,0,64\n0,120,48\n0,0,1\n")

    frames = list(importers.read_stray(source, width=64))
    assert len(frames) == 2
    first = frames[0]
    assert first.rgb.shape == (48, 64, 3) and first.depth_m.shape == (48, 64)
    assert first.depth_m[0, 0] == 0 and first.depth_m[10, 10] == pytest.approx(0.8)
    assert first.k[0, 0] == pytest.approx(60)  # scaled with the color
    assert frames[1].pose is not None


def test_depth_outside_the_range_is_dropped():
    pytest.importorskip("open3d")
    from monocle_sidecar.rgbd.scan import clean_depth

    depth = np.full((8, 8), 0.5, np.float32)
    depth[0, 0] = 0.05
    depth[7, 7] = 3.0
    cleaned = clean_depth(depth, 0.1, 1.5)
    assert cleaned[0, 0] == 0 and cleaned[7, 7] == 0 and cleaned[4, 4] == pytest.approx(0.5)


@pytest.mark.walk
def test_scans_a_rendered_orbit_from_its_true_depth(tmp_path_factory):
    """With exact depth the classical scan should track the orbit closely."""
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    from monocle_eval.fixtures import load_fixture, write_fixture
    from monocle_eval.metrics import pose_metrics
    from monocle_eval.scenes import fixture_spec
    from monocle_sidecar.rgbd.scan import RgbdScanFusion

    fixture = load_fixture(write_fixture(fixture_spec("orbit-mug"), tmp_path_factory.mktemp("fixtures")))
    folder = tmp_path_factory.mktemp("session")
    writer = session.SessionWriter(folder, "fixture")
    c = fixture.intrinsics
    k = np.array([[c["fx"], 0, c["cx"]], [0, c["fy"], c["cy"]], [0, 0, 1]])
    for i in range(len(fixture.frames)):
        writer.add(session.RgbdFrame(fixture.rgb(i), fixture.depth(i), k))
    engine = RgbdScanFusion(session.Session(folder))
    for i in range(len(fixture.frames)):
        engine.add_frame(folder / session.frame_name(i))
    pose, _ = pose_metrics(engine.placed_poses, dict(enumerate(fixture.camera_from_object)), len(fixture.frames))
    assert pose["placed"] == len(fixture.frames)
    assert pose["rel_rot_err_max_deg"] < 0.5
    assert pose["ate_rmse_mm"] < 2.0
    assert len(engine.finish().triangles) > 0


def test_an_import_can_be_cancelled(tmp_path):
    from monocle_sidecar.backends.base import Cancelled

    source = tmp_path / "tum"
    (source / "rgb").mkdir(parents=True)
    (source / "depth").mkdir()
    (source / "calibration.txt").write_text("30 30 16 12\n")
    rows = []
    for i in range(3):
        Image.fromarray(np.zeros((24, 32, 3), np.uint8)).save(source / "rgb" / f"{i}.png")
        Image.fromarray(np.full((24, 32), 2500, np.uint16)).save(source / "depth" / f"{i}.png")
        rows.append(f"{i}.0 rgb/{i}.png {i}.0 depth/{i}.png")
    (source / "associated.txt").write_text("\n".join(rows))
    polls = iter([False, True])
    with pytest.raises(Cancelled):
        importers.import_recording(source, tmp_path / "session", should_cancel=lambda: next(polls))
    assert session.Session(tmp_path / "session").count == 1


def test_a_device_pose_seeds_odometry_with_relative_motion(tmp_path, monkeypatch):
    """ARKit's world drifts from ours: only its motion since the keyframe is used."""
    pytest.importorskip("open3d")
    from monocle_sidecar.rgbd import scan

    folder = tmp_path / "s"
    writer = session.SessionWriter(folder, "test")
    first, second = np.eye(4), np.eye(4)
    first[0, 3], second[0, 3] = 5.0, 5.01  # far from our origin, 1 cm apart
    writer.add(_frame(0.5, first))
    writer.add(_frame(0.5, second))
    engine = scan.RgbdScanFusion(session.Session(folder))
    starts = []
    odometry = engine._o3d.pipelines.odometry

    def fake(source, target, intrinsic, start, *rest):
        starts.append(np.array(start))
        return True, np.array(start), None

    monkeypatch.setattr(odometry, "compute_rgbd_odometry", fake)
    for i in range(2):
        engine.add_frame(folder / session.frame_name(i))
    expected = np.linalg.inv(np.linalg.inv(first)) @ np.linalg.inv(second)
    assert np.allclose(starts[0], expected)
    assert abs(starts[0][0, 3]) < 0.05  # 1 cm of motion, not 5 m of offset


def test_a_device_tracked_recording_exports_right_side_up(tmp_path):
    """An iPhone held level, its ARKit pose on the first frame, sees a wall
    only in the top half of the image: the exported scan has it above."""
    pytest.importorskip("open3d")
    from monocle_sidecar.outputs.mesh_export import to_viewer_frame
    from monocle_sidecar.rgbd import scan

    h, w = 48, 64
    k = np.array([[60.0, 0, w / 2], [0, 60.0, h / 2], [0, 0, 1]])
    depth = np.zeros((h, w), np.float32)
    depth[: h // 2 - 4] = 0.5
    rgb = np.random.default_rng(1).integers(0, 255, (h, w, 3), dtype=np.uint8)
    # ARKit's world is y up: a level camera at its origin.
    level = importers.arkit_pose(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0)
    folder = tmp_path / "s"
    session.SessionWriter(folder, "stray").add(session.RgbdFrame(rgb, depth, k, level))

    engine = scan.RgbdScanFusion(session.Session(folder))
    engine.add_frame(folder / session.frame_name(0))
    assert np.allclose(engine.placed_poses[0], np.eye(4))
    vertices = to_viewer_frame(np.asarray(engine.finish().vertices))
    assert len(vertices) > 0
    assert np.median(vertices[:, 1]) > 0.03  # above the optical axis, y up
