"""The object tracker's decisions, on a synthetic turntable with no images.

A plate of points turns in front of a still camera. Each frame's keypoints are
the visible points' projections with a little noise, each point keeps its own
random descriptor with a few bits flipped per view, and the depth grid is the
exact depth of the plate's plane. That isolates the tracker from ORB and from
the depth model, so each test can break one thing on purpose.
"""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.tracking.frame import Frame
from monocle_sidecar.tracking.tracker import ObjectTracker

cv2 = pytest.importorskip("cv2")

WIDTH, HEIGHT, STEP = 640, 480, 4
K = np.array([[500.0, 0.0, 320.0], [0.0, 500.0, 240.0], [0.0, 0.0, 1.0]])
ELEVATION_DEG = 35.0
DISTANCE_M = 0.4
STEP_DEG = 5.0


def _camera_from_turntable() -> np.ndarray:
    """A camera looking down at the plate's center, OpenCV axes."""
    e = np.radians(ELEVATION_DEG)
    eye = np.array([0.0, -DISTANCE_M * np.cos(e), DISTANCE_M * np.sin(e)])
    forward = -eye / np.linalg.norm(eye)
    right = np.cross(forward, [0.0, 0.0, 1.0])
    right /= np.linalg.norm(right)
    down = np.cross(forward, right)
    rot = np.stack([right, down, forward])
    cfw = np.eye(4)
    cfw[:3, :3] = rot
    cfw[:3, 3] = -rot @ eye
    return cfw


def _turn(degrees: float) -> np.ndarray:
    a = np.radians(degrees)
    out = np.eye(4)
    out[:2, :2] = [[np.cos(a), -np.sin(a)], [np.sin(a), np.cos(a)]]
    return out


class Turntable:
    """Points on the plane z = 0 within 12 cm of the axis, turning by
    ``STEP_DEG`` a frame."""

    def __init__(self, points: int = 600, seed: int = 0) -> None:
        self.rng = np.random.default_rng(seed)
        radius = 0.12 * np.sqrt(self.rng.uniform(0, 1, points))
        angle = self.rng.uniform(0, 2 * np.pi, points)
        self.points = np.column_stack((radius * np.cos(angle), radius * np.sin(angle), np.zeros(points)))
        self.descriptors = self.rng.integers(0, 256, size=(points, 32), dtype=np.uint8)
        self.camera = _camera_from_turntable()

    def pose(self, index: int) -> np.ndarray:
        """True camera-from-object pose of frame ``index``."""
        return self.camera @ _turn(STEP_DEG * index)

    def frame(
        self,
        index: int,
        visible: np.ndarray | None = None,
        disparity_gain: float = 1.0,
        descriptors: np.ndarray | None = None,
        grid_mask: np.ndarray | None = None,
    ) -> Frame:
        cfw = self.pose(index)
        ids = np.arange(len(self.points)) if visible is None else np.asarray(visible)
        cam = self.points[ids] @ cfw[:3, :3].T + cfw[:3, 3]
        pixels = cam[:, :2] / cam[:, 2:3] * [K[0, 0], K[1, 1]] + K[:2, 2]
        pixels += self.rng.normal(0, 0.2, pixels.shape)
        inside = (pixels[:, 0] > 0) & (pixels[:, 0] < WIDTH) & (pixels[:, 1] > 0) & (pixels[:, 1] < HEIGHT)
        if descriptors is None:
            descriptors = self._observed(ids)
        depth, plate = self._plane_depth(cfw)
        disparity = np.where(depth > 0, disparity_gain / np.maximum(depth, 1e-9), 0.0).astype(np.float32)
        grid_k = K.copy()
        grid_k[:2] /= STEP
        return Frame(
            index=index,
            step=STEP,
            pixels=pixels[inside],
            descriptors=descriptors[inside],
            k=K.copy(),
            disparity=disparity,
            rgb=np.zeros(depth.shape + (3,), np.uint8),
            intr={"fx": grid_k[0, 0], "fy": grid_k[1, 1], "cx": grid_k[0, 2], "cy": grid_k[1, 2]},
            grid_mask=plate if grid_mask is None else grid_mask,
        )

    def _observed(self, ids: np.ndarray) -> np.ndarray:
        """The points' descriptors with four bits flipped each, as a new view
        would change them."""
        bits = np.unpackbits(self.descriptors[ids], axis=1)
        flips = self.rng.integers(0, 256, size=(len(ids), 4))
        np.put_along_axis(bits, flips, 1 - np.take_along_axis(bits, flips, axis=1), axis=1)
        return np.packbits(bits, axis=1)

    def _plane_depth(self, cfw: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Z-depth of the plane z = 0 on the depth grid, and where it is the plate."""
        rows, cols = HEIGHT // STEP, WIDTH // STEP
        v, u = np.mgrid[0:rows, 0:cols].astype(np.float64) * STEP
        rays = np.stack(((u - K[0, 2]) / K[0, 0], (v - K[1, 2]) / K[1, 1], np.ones_like(u)), axis=-1)
        rot, trans = cfw[:3, :3], cfw[:3, 3]
        center = -rot.T @ trans
        world_rays = rays @ rot  # rows of R^T d
        with np.errstate(divide="ignore", invalid="ignore"):
            depth = -center[2] / world_rays[..., 2]
        depth = np.where(np.isfinite(depth) & (depth > 0), depth, 0.0)
        hit = center + world_rays * depth[..., None]
        plate = (depth > 0) & (np.hypot(hit[..., 0], hit[..., 1]) < 0.15)
        return depth, plate


def _step_error_deg(tracker: ObjectTracker, scene: Turntable, i: int, j: int) -> float:
    est = tracker.placed_poses[i][:3, :3] @ tracker.placed_poses[j][:3, :3].T
    true = scene.pose(i)[:3, :3] @ scene.pose(j)[:3, :3].T
    cos = (np.trace(est @ true.T) - 1.0) / 2.0
    return float(np.degrees(np.arccos(np.clip(cos, -1.0, 1.0))))


def test_tracks_a_turning_plate():
    scene = Turntable()
    tracker = ObjectTracker(cv2, start_on_object=True)
    states = [tracker.track(scene.frame(i)) for i in range(12)]
    assert states == ["tracking"] * 12
    assert np.allclose(tracker.placed_poses[0], np.eye(4))
    assert max(_step_error_deg(tracker, scene, i, i - 1) for i in range(1, 12)) < 0.3


def test_a_frame_too_small_or_without_depth_does_not_start_the_map():
    scene = Turntable()
    tracker = ObjectTracker(cv2, start_on_object=True)
    tiny = np.zeros((HEIGHT // STEP, WIDTH // STEP), dtype=bool)
    tiny[:4, :4] = True
    assert tracker.track(scene.frame(0, grid_mask=tiny)) == "starting"
    # Depth only in a corner where no keypoint lands: the map would be empty.
    no_depth = scene.frame(1, grid_mask=np.ones_like(tiny))
    no_depth.disparity[8:] = 0.0
    assert tracker.track(no_depth) == "starting"
    assert tracker.affine is None and len(tracker.map) == 0 and not tracker.placed_poses
    assert tracker.track(scene.frame(2)) == "tracking"
    assert list(tracker.placed_poses) == [2]


def test_a_frame_that_matches_nothing_is_lost_and_tracking_resumes():
    scene = Turntable()
    tracker = ObjectTracker(cv2, start_on_object=True)
    for i in range(4):
        tracker.track(scene.frame(i))
    stranger = scene.rng.integers(0, 256, size=(len(scene.points), 32), dtype=np.uint8)
    assert tracker.track(scene.frame(4, descriptors=stranger)) == "lost"
    assert 4 not in tracker.placed_poses
    assert tracker.track(scene.frame(5)) == "tracking"
    assert _step_error_deg(tracker, scene, 5, 3) < 0.3


def test_a_frame_whose_depth_jumps_is_rejected():
    scene = Turntable()
    tracker = ObjectTracker(cv2, start_on_object=True)
    for i in range(4):
        tracker.track(scene.frame(i))
    # The model suddenly reads everything 2.5 times deeper: a scale of 0.4
    # against the map, outside the per-step band.
    assert tracker.track(scene.frame(4, disparity_gain=0.4)) == "lost"
    assert tracker.track(scene.frame(5)) == "tracking"


def test_a_frame_with_no_depth_to_measure_keeps_the_drifted_scale():
    scene = Turntable()
    tracker = ObjectTracker(cv2, start_on_object=True)
    for i in range(3):
        tracker.track(scene.frame(i))
    # The model drifts 15% shallow: accepted, and remembered.
    assert tracker.track(scene.frame(3, disparity_gain=1.15)) == "tracking"
    assert tracker.map.keyframes[-1].scale == pytest.approx(1.15, rel=0.02)
    # A frame with no depth cannot be measured; it inherits the drift instead
    # of snapping back to the shared affine.
    assert tracker.track(scene.frame(4, disparity_gain=0.0)) == "tracking"
    assert tracker.map.keyframes[-1].scale == pytest.approx(1.15, rel=0.02)


@pytest.mark.parametrize(("returning", "expected"), [(300, "tracking"), (24, "lost")])
def test_relocalizing_against_the_whole_map_needs_three_times_the_evidence(returning, expected):
    # Frames 0-5 see region A, frames 4-13 region B; frame 14 sees A again,
    # which only keyframes outside the window know. Relocalizing needs 36
    # inliers (3 x 12): 300 returning points place it, 24 do not.
    scene = Turntable()
    region_a, region_b = np.arange(300), np.arange(300, 600)
    tracker = ObjectTracker(cv2, start_on_object=True, window=4)
    for i in range(14):
        visible = region_a if i < 4 else region_b if i >= 6 else None
        assert tracker.track(scene.frame(i, visible=visible)) == "tracking"
    assert tracker.track(scene.frame(14, visible=region_a[:returning])) == expected
    if expected == "tracking":
        assert _step_error_deg(tracker, scene, 14, 13) < 0.5


def test_look_alike_points_are_matched_by_position_not_added_again():
    # 500 of the 600 points share ten descriptors, as checkerboard corners do.
    # A ratio test cannot tell them apart; the unique hundred seed a pose, and
    # matching by projected position then finds the rest. Unmatched, each
    # frame would add every look-alike to the map again.
    scene = Turntable()
    shared = scene.rng.integers(0, 256, size=(10, 32), dtype=np.uint8)
    scene.descriptors[100:] = shared[np.arange(500) % 10]
    tracker = ObjectTracker(cv2, start_on_object=True)
    for i in range(6):
        assert tracker.track(scene.frame(i)) == "tracking"
    # Measured: 870 points with position matching, 3,097 without.
    assert len(tracker.map) < 1200
    assert len(tracker.map.keyframes[-1].point_ids) > 400
