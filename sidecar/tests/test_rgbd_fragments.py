"""The markerless fragment engine and the device-pose engine."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.rgbd import session
from monocle_sidecar.rgbd.pair_registration import agreement, lift, plausible_step, rigid_fit, rigid_ransac, within


def _transform(angle_deg: float, axis: int, shift) -> np.ndarray:
    a = np.radians(angle_deg)
    c, s = np.cos(a), np.sin(a)
    i, j = [(1, 2), (0, 2), (0, 1)][axis]
    out = np.eye(4)
    out[i, i], out[i, j], out[j, i], out[j, j] = c, -s, s, c
    out[:3, 3] = shift
    return out


# --------------------------------------------------------------------------
# Pair registration


def test_a_rigid_fit_recovers_the_motion():
    rng = np.random.default_rng(0)
    source = rng.uniform(-0.5, 0.5, (40, 3))
    truth = _transform(25, 1, (0.1, -0.05, 0.3))
    target = source @ truth[:3, :3].T + truth[:3, 3]
    assert np.allclose(rigid_fit(source, target), truth, atol=1e-9)


def test_ransac_ignores_wrong_matches():
    rng = np.random.default_rng(1)
    source = rng.uniform(-0.5, 0.5, (60, 3))
    truth = _transform(140, 2, (0.2, 0.0, -0.1))  # past 90 degrees on purpose
    target = source @ truth[:3, :3].T + truth[:3, 3]
    target[:20] = rng.uniform(-0.5, 0.5, (20, 3))  # a third of the matches wrong
    found, inliers = rigid_ransac(source, target, np.random.default_rng(2))
    assert inliers >= 40
    assert np.allclose(found, truth, atol=1e-6)


def test_steps_no_camera_makes_are_implausible():
    # TUM teddy frames 1918 to 1921, where Open3D reported success.
    assert not plausible_step(_transform(147.9, 1, (0.0, 0.0, 0.375)))
    assert not plausible_step(_transform(2.0, 1, (0.0, 0.62, 0.0)))
    # Frames 1539 and 1929, inside the old 30 degree limit.
    assert not plausible_step(_transform(24.4, 1, (0.0, 0.0, 0.239)))
    assert not plausible_step(_transform(29.1, 1, (0.0, 0.0, 0.173)))
    # A hand-held step at 30 fps; a wider limit for frames taken far apart.
    assert plausible_step(_transform(1.5, 1, (0.012, 0.0, 0.0)))
    assert plausible_step(_transform(10.0, 1, (0.1, 0.0, 0.05)), 30.0, 0.3)


def test_within_measures_the_difference_from_a_reference():
    ref = _transform(40, 2, (1.0, 0.0, 0.0))
    assert within(ref @ _transform(5, 0, (0.05, 0.0, 0.0)), ref, 10, 0.1)
    assert not within(ref @ _transform(15, 0, (0.0, 0.0, 0.0)), ref, 10, 0.1)
    assert not within(ref @ _transform(0, 0, (0.0, 0.2, 0.0)), ref, 10, 0.1)


def test_agreement_counts_the_matches_a_transform_lands():
    rng = np.random.default_rng(3)
    source = rng.uniform(-0.5, 0.5, (30, 3))
    truth = _transform(20, 1, (0.05, 0.0, 0.1))
    target = source @ truth[:3, :3].T + truth[:3, 3]
    target[:10] += 0.1  # ten wrong matches
    assert agreement(truth, (source, target)) == 20
    assert agreement(np.eye(4), (source, target)) < 5


def test_points_without_depth_are_dropped_not_put_at_the_origin():
    depth = np.zeros((4, 4), np.float32)
    depth[1, 2] = 2.0
    k = np.array([[10.0, 0, 2], [0, 10.0, 2], [0, 0, 1]])
    xyz, valid = lift(np.array([[2.0, 1.0], [0.0, 0.0]]), depth, k)
    assert valid.tolist() == [True, False]
    assert np.allclose(xyz, [[0.0, -0.2, 2.0]])


# --------------------------------------------------------------------------
# The fragment pose graph


def test_loop_candidates_are_screened_by_where_the_chain_puts_them():
    o3d = pytest.importorskip("open3d")
    from monocle_sidecar.rgbd.fragment_graph import CANDIDATE_REACH_M, could_overlap, prepare

    rng = np.random.default_rng(0)
    plane = np.c_[rng.uniform(-0.5, 0.5, (4000, 2)), np.zeros(4000)]
    cloud = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(plane))
    a, b = prepare(o3d, cloud, 0.02), prepare(o3d, cloud, 0.02)
    # Placed on top of each other, or off by drift: tried.
    assert could_overlap(a, b, np.eye(4))
    assert could_overlap(a, b, _transform(0, 0, (0.1, 0.0, 0.0)))
    # Placed well apart: skipped without ICP.
    assert not could_overlap(a, b, _transform(0, 0, (0.0, 0.0, CANDIDATE_REACH_M + 0.3)))
    assert not could_overlap(a, b, _transform(0, 0, (5.0, 0.0, 0.0)))


def test_the_fragment_graph_prunes_a_loop_edge_that_disagrees():
    o3d = pytest.importorskip("open3d")
    from monocle_sidecar.rgbd.fragment_graph import Edge, optimise

    # Three fragments 10 cm apart along x. Each step is target-from-source.
    step = _transform(0, 0, (-0.1, 0.0, 0.0))
    info = np.eye(6) * 1000
    good_loop = _transform(0, 0, (-0.2, 0.0, 0.0))
    bad_loop = _transform(60, 2, (1.0, 2.0, 0.0))
    edges = [
        Edge(0, 1, step, info, uncertain=False),
        Edge(1, 2, step, info, uncertain=False),
        Edge(0, 2, good_loop, info, uncertain=True),
    ]
    poses, kept = optimise(o3d, 3, edges, 0.02)
    assert np.allclose(poses[2][:3, 3], (0.2, 0.0, 0.0), atol=1e-4)
    assert sum(e.uncertain for e in kept) == 1

    edges[2] = Edge(0, 2, bad_loop, info, uncertain=True)
    poses, kept = optimise(o3d, 3, edges, 0.02)
    assert np.allclose(poses[2][:3, 3], (0.2, 0.0, 0.0), atol=1e-3)
    assert sum(e.uncertain for e in kept) == 0


# --------------------------------------------------------------------------
# Whole engines on a rendered orbit


def _orbit_config():
    from monocle_sidecar.rgbd.fragments import FragmentConfig

    # 36 frames: three fragments of twelve, a keyframe every third frame.
    # The render's depth is dense with razor silhouettes, on which Open3D's
    # odometry stalls unless edges are dropped (see FragmentConfig); real
    # sensors track better with them kept.
    # Its frames are 10 degrees apart, so the step limit is widened.
    return FragmentConfig(
        frames_per_fragment=12, keyframe_every=3, strip_tracking_edges=True, max_step_deg=30.0, max_step_m=0.3
    )


@pytest.fixture(scope="module")
def orbit(tmp_path_factory):
    """The orbit-mug fixture as an RGB-D session, and its true poses."""
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    from monocle_eval.fixtures import load_fixture, write_fixture
    from monocle_eval.scenes import fixture_spec

    fixture = load_fixture(write_fixture(fixture_spec("orbit-mug"), tmp_path_factory.mktemp("fixtures")))
    folder = tmp_path_factory.mktemp("session")
    writer = session.SessionWriter(folder, "fixture")
    c = fixture.intrinsics
    k = np.array([[c["fx"], 0, c["cx"]], [0, c["fy"], c["cy"]], [0, 0, 1]])
    truth = fixture.camera_from_object
    for i in range(len(fixture.frames)):
        writer.add(session.RgbdFrame(fixture.rgb(i), fixture.depth(i), k, truth[i]))
    return folder, dict(enumerate(truth))


@pytest.mark.walk
def test_fragments_place_a_full_orbit(orbit):
    from monocle_eval.metrics import pose_metrics
    from monocle_sidecar.rgbd.fragments import FragmentScanFusion

    folder, truth = orbit
    blind = _WithoutPoses(session.Session(folder))
    engine = FragmentScanFusion(blind, _orbit_config())
    for i in range(len(truth)):
        engine.add_frame(folder / session.frame_name(i))
    assert engine.placed_poses == {}  # nothing is placed until the graph is solved
    progress = []
    mesh = engine.finish(lambda ratio, message: progress.append(ratio))
    pose, _ = pose_metrics(engine.placed_poses, truth, len(truth))
    assert pose["placed"] == len(truth)
    assert pose["ate_rmse_mm"] < 5.0
    assert len(mesh.triangles) > 0
    assert progress == sorted(progress) and progress[-1] == pytest.approx(1.0)
    # The orbit comes back to its start: the closing loop is found.
    assert engine.loop_edges >= 1 and engine.warnings == []


@pytest.mark.walk
def test_a_wild_odometry_result_is_refused_and_not_repeated(orbit, monkeypatch):
    from monocle_eval.metrics import pose_metrics
    from monocle_sidecar.rgbd import fragments
    from monocle_sidecar.rgbd.pair_registration import PairResult

    folder, truth = orbit
    engine_class = fragments.FragmentScanFusion
    real_track, real_odometry = engine_class._track, fragments.odometry
    at = {"frame": 0}
    track_starts, fallback_starts = {}, []

    def track(self, key, current, start):
        track_starts[at["frame"]] = start.copy()
        if at["frame"] == 3:  # Open3D "succeeds" with a 120 degree turn
            return PairResult(True, _transform(120, 1, (0.0, 0.0, 0.5)), np.eye(6))
        return real_track(self, key, current, start)

    def odometry(*args):
        if at["frame"] == 3:
            fallback_starts.append(args[4].copy())
        return real_odometry(*args)

    monkeypatch.setattr(engine_class, "_track", track)
    monkeypatch.setattr(fragments, "odometry", odometry)
    engine = engine_class(_WithoutPoses(session.Session(folder)), _orbit_config())
    for i in range(6):
        at["frame"] = i
        engine.add_frame(folder / session.frame_name(i))
    # The previous frame is tried next, from standing still, and the frame it
    # places becomes the keyframe the following frame starts from.
    assert len(fallback_starts) == 1 and np.allclose(fallback_starts[0], np.eye(4))
    assert np.allclose(track_starts[4], np.eye(4))
    engine.finish()
    placed = {i: engine.placed_poses[i] for i in range(6)}
    pose, _ = pose_metrics(placed, {i: truth[i] for i in range(6)}, 6)
    assert pose["ate_rmse_mm"] < 5.0


def test_tracking_keeps_the_alignment_the_image_matches_agree_with(orbit, monkeypatch):
    # Over a floor, odometry from the motion guess can settle on a wrong
    # pose the depth cannot tell apart; the ORB matches can.
    from monocle_sidecar.rgbd import fragments
    from monocle_sidecar.rgbd.pair_registration import PairResult

    folder, _ = orbit
    engine = fragments.FragmentScanFusion(_WithoutPoses(session.Session(folder)), _orbit_config())
    rng = np.random.default_rng(4)
    source = rng.uniform(-0.5, 0.5, (40, 3)) + (0.0, 0.0, 1.0)
    true = _transform(12, 1, (0.08, 0.0, 0.02))
    pairs = (source, source @ true[:3, :3].T + true[:3, 3])
    starts = []

    def odometry(o3d, source_image, target_image, intrinsic, start, option):
        starts.append(start.copy())
        return PairResult(True, start, np.eye(6))  # settles where it starts

    monkeypatch.setattr(fragments, "matched_points", lambda *args: pairs)
    monkeypatch.setattr(fragments, "odometry", odometry)
    tracked = engine._track(_frame(), _frame(), np.eye(4))
    assert len(starts) == 2 and np.allclose(tracked.transform, true, atol=1e-6)

    # A feature start next to the motion guess is the same start: one run.
    starts.clear()
    engine._track(_frame(), _frame(), true @ _transform(1, 0, (0.005, 0.0, 0.0)))
    assert len(starts) == 1


def test_tracking_without_matches_runs_odometry_from_the_guess(orbit, monkeypatch):
    from monocle_sidecar.rgbd import fragments
    from monocle_sidecar.rgbd.pair_registration import PairResult

    folder, _ = orbit
    engine = fragments.FragmentScanFusion(_WithoutPoses(session.Session(folder)), _orbit_config())
    guess = _transform(3, 1, (0.01, 0.0, 0.0))
    monkeypatch.setattr(fragments, "matched_points", lambda *args: None)
    monkeypatch.setattr(fragments, "odometry", lambda *args: PairResult(True, args[4], np.eye(6)))
    assert np.allclose(engine._track(_frame(), _frame(), guess).transform, guess)
    monkeypatch.setattr(fragments, "odometry", lambda *args: PairResult(False, args[4], np.eye(6)))
    assert engine._track(_frame(), _frame(), guess) is None


def _frame():
    from monocle_sidecar.rgbd.fragments import _Tracked
    from monocle_sidecar.rgbd.pair_registration import Features

    return _Tracked(None, np.zeros((4, 4), np.float32), Features(np.zeros((0, 2)), None), None, np.eye(4))


@pytest.mark.walk
def test_fragments_can_be_cancelled_while_finishing(orbit):
    from monocle_sidecar.backends.base import Cancelled
    from monocle_sidecar.rgbd.fragments import FragmentScanFusion

    folder, truth = orbit
    engine = FragmentScanFusion(_WithoutPoses(session.Session(folder)), _orbit_config())
    for i in range(len(truth)):
        engine.add_frame(folder / session.frame_name(i))
    with pytest.raises(Cancelled):
        engine.finish(should_cancel=lambda: True)


def test_device_poses_are_used_as_recorded(orbit):
    from monocle_sidecar.rgbd.device_poses import DevicePoseFusion, has_device_poses

    folder, truth = orbit
    recorded = session.Session(folder)
    assert has_device_poses(recorded)
    engine = DevicePoseFusion(recorded)
    for i in range(len(truth)):
        engine.add_frame(folder / session.frame_name(i))
    origin = np.linalg.inv(truth[0])
    assert np.allclose(engine.placed_poses[0], np.eye(4))
    for i, pose in engine.placed_poses.items():
        assert np.allclose(pose, truth[i] @ origin)
    assert len(engine.finish().triangles) > 0


def test_frames_without_a_device_pose_are_skipped(tmp_path):
    pytest.importorskip("open3d")
    from monocle_sidecar.rgbd.device_poses import DevicePoseFusion, has_device_poses

    rgb = np.zeros((24, 32, 3), np.uint8)
    k = np.array([[30.0, 0, 16], [0, 30.0, 12], [0, 0, 1]])
    writer = session.SessionWriter(tmp_path, "test")
    writer.add(session.RgbdFrame(rgb, np.full((24, 32), 0.5, np.float32), k, np.eye(4)))
    writer.add(session.RgbdFrame(rgb, np.full((24, 32), 0.5, np.float32), k, None))
    recorded = session.Session(tmp_path)
    assert not has_device_poses(recorded)
    engine = DevicePoseFusion(recorded)
    for i in range(2):
        engine.add_frame(tmp_path / session.frame_name(i))
    assert list(engine.placed_poses) == [0] and engine.skipped == 1
    assert engine.warnings == ["missing-poses"]


def test_markerless_warns_when_tracking_was_lost_or_never_checked(orbit):
    from monocle_sidecar.rgbd.fragments import FragmentScanFusion

    folder, _ = orbit
    engine = FragmentScanFusion(_WithoutPoses(session.Session(folder)))
    engine.frame_count = 200
    engine._fragments = [object()] * 3
    assert engine.warnings == ["unclosed-loop"]
    engine.loop_edges = 1
    engine.failed_steps = 2  # 1 percent is tolerated, the loops can fix it
    assert engine.warnings == []
    engine.empty_frames = 1
    assert engine.warnings == ["tracking-gaps"]


class _WithoutPoses:
    """A session with its device poses hidden, as a plain depth camera."""

    def __init__(self, inner: session.Session) -> None:
        self._inner = inner
        self.k, self.size, self.count = inner.k, inner.size, inner.count
        self.sensor_poses: dict = {}

    def frame(self, index: int) -> session.RgbdFrame:
        frame = self._inner.frame(index)
        frame.pose = None
        return frame
