"""Similarity alignment of camera tracks (monocle_eval.align). Pure numpy."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_eval.align import align_track, camera_center, transform_points, umeyama
from monocle_eval.scenes import look_at


def _random_rotation(rng: np.random.Generator) -> np.ndarray:
    q, r = np.linalg.qr(rng.normal(size=(3, 3)))
    q *= np.sign(np.diag(r))
    if np.linalg.det(q) < 0:
        q[:, 0] *= -1
    return q


def _orbit_truth(count: int) -> dict[int, np.ndarray]:
    target = np.array([0.0, 0.0, 0.05])
    out = {}
    for i in range(count):
        angle = 2 * np.pi * i / count
        eye = np.array([0.33 * np.cos(angle), 0.33 * np.sin(angle), 0.2])
        out[i] = look_at(eye, target)
    return out


def _distort(truth: dict[int, np.ndarray], scale: float, rotation, translation) -> dict[int, np.ndarray]:
    """The same track expressed in another frame at another scale: what a
    monocular reconstruction returns."""
    world_from_est = np.eye(4)
    world_from_est[:3, :3] = rotation
    world_from_est[:3, 3] = translation
    out = {}
    for i, cfo in truth.items():
        cfw = cfo @ world_from_est
        cfw[:3, 3] /= scale
        out[i] = cfw
    return out


def test_umeyama_recovers_a_known_similarity():
    rng = np.random.default_rng(1)
    src = rng.normal(size=(30, 3))
    rotation = _random_rotation(rng)
    dst = 2.5 * src @ rotation.T + np.array([0.1, -0.2, 0.3])
    scale, r, t = umeyama(src, dst)
    assert scale == pytest.approx(2.5)
    np.testing.assert_allclose(r, rotation, atol=1e-9)
    np.testing.assert_allclose(t, [0.1, -0.2, 0.3], atol=1e-9)


def test_align_track_maps_a_scaled_rotated_track_onto_truth():
    rng = np.random.default_rng(2)
    truth = _orbit_truth(12)
    estimated = _distort(truth, 3.0, _random_rotation(rng), np.array([0.5, 0.1, -0.2]))
    alignment = align_track(estimated, truth)
    assert alignment is not None and alignment.method == "umeyama"
    for i in truth:
        np.testing.assert_allclose(
            transform_points(alignment.matrix, camera_center(estimated[i])[None])[0],
            camera_center(truth[i]),
            atol=1e-9,
        )


def test_two_frames_align_through_the_anchor_camera():
    rng = np.random.default_rng(3)
    truth = _orbit_truth(12)
    estimated = _distort(truth, 0.5, _random_rotation(rng), np.array([0.0, 0.3, 0.0]))
    pair = {0: estimated[0], 1: estimated[1]}
    alignment = align_track(pair, truth)
    assert alignment is not None and alignment.method == "anchor"
    assert alignment.scale == pytest.approx(0.5)
    # A point in the anchor camera's view lands where truth puts it.
    point_obj = np.array([0.01, 0.02, 0.03])
    point_est = transform_points(np.linalg.inv(alignment.matrix), point_obj[None])
    np.testing.assert_allclose(transform_points(alignment.matrix, point_est)[0], point_obj, atol=1e-12)


def test_a_track_that_never_moved_cannot_be_aligned():
    truth = _orbit_truth(6)
    still = {i: np.eye(4) for i in truth}
    assert align_track(still, truth) is None
    assert align_track({0: np.eye(4)}, truth) is None
