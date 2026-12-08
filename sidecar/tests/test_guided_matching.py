"""Guided matching: map points matched to keypoints near their projection."""

from __future__ import annotations

import numpy as np

from monocle_sidecar.tracking.guided import _pairs_within, guided_matches, project

K = np.array([[500.0, 0.0, 320.0], [0.0, 500.0, 240.0], [0.0, 0.0, 1.0]])


def _descriptors(rng: np.random.Generator, n: int) -> np.ndarray:
    return rng.integers(0, 256, size=(n, 32), dtype=np.uint8)


def _flip_bits(descriptor: np.ndarray, count: int) -> np.ndarray:
    bits = np.unpackbits(descriptor.copy())
    bits[:count] ^= 1
    return np.packbits(bits)


def test_project_matches_the_pinhole_model_and_flags_points_behind():
    cfw = np.eye(4)
    cfw[:3, 3] = [0.0, 0.0, 1.0]
    pixels, in_front = project(np.array([[0.1, -0.2, 1.0], [0.0, 0.0, -2.0]]), cfw, K)
    assert np.allclose(pixels[0], [320 + 500 * 0.05, 240 - 500 * 0.1])
    assert in_front.tolist() == [True, False]


def test_pairs_within_agrees_with_brute_force():
    rng = np.random.default_rng(3)
    a = rng.uniform(-50, 700, size=(300, 2))
    b = rng.uniform(0, 640, size=(400, 2))
    i, j = _pairs_within(a, b, 6.0)
    found = set(zip(i.tolist(), j.tolist()))
    dist = np.linalg.norm(a[:, None] - b[None], axis=2)
    expected = set(zip(*np.nonzero(dist <= 6.0)))
    assert found == {(int(x), int(y)) for x, y in expected}


def test_position_picks_the_true_twin_among_identical_descriptors():
    # Four keypoints share one descriptor, as checkerboard corners do. A ratio
    # test over descriptors alone rejects all of them; by position each map
    # point finds its own.
    rng = np.random.default_rng(0)
    corner = _descriptors(rng, 1)[0]
    keypoints = np.array([[100.0, 100.0], [200.0, 100.0], [100.0, 200.0], [200.0, 200.0]])
    descriptors = np.tile(corner, (4, 1))
    projected = keypoints[[2, 0, 3]] + [1.5, -2.0]
    key_idx, point_idx = guided_matches(keypoints, descriptors, projected, np.tile(corner, (3, 1)))
    assert dict(zip(point_idx.tolist(), key_idx.tolist())) == {0: 2, 1: 0, 2: 3}


def test_far_keypoints_and_distant_descriptors_do_not_match():
    rng = np.random.default_rng(1)
    desc = _descriptors(rng, 2)
    keypoints = np.array([[100.0, 100.0], [300.0, 300.0]])
    projected = np.array([[100.0, 115.0], [301.0, 300.0]])  # the first is 15 px off
    point_desc = np.stack([desc[0], _flip_bits(desc[1], 90)])  # the second differs by 90 bits
    key_idx, _ = guided_matches(keypoints, desc, projected, point_desc)
    assert len(key_idx) == 0


def test_two_equally_good_keypoints_in_the_radius_are_ambiguous():
    rng = np.random.default_rng(2)
    desc = _descriptors(rng, 1)[0]
    keypoints = np.array([[100.0, 100.0], [103.0, 100.0]])
    key_idx, _ = guided_matches(keypoints, np.tile(desc, (2, 1)), np.array([[101.5, 100.0]]), desc[None])
    assert len(key_idx) == 0


def test_a_keypoint_claimed_twice_goes_to_the_closer_descriptor():
    rng = np.random.default_rng(4)
    desc = _descriptors(rng, 1)[0]
    keypoints = np.array([[100.0, 100.0]])
    projected = np.array([[101.0, 100.0], [99.0, 101.0]])
    point_desc = np.stack([_flip_bits(desc, 20), _flip_bits(desc, 5)])
    key_idx, point_idx = guided_matches(keypoints, desc[None], projected, point_desc)
    assert key_idx.tolist() == [0] and point_idx.tolist() == [1]


def test_nothing_to_match_returns_empty():
    desc = np.zeros((1, 32), np.uint8)
    for keypoints, descriptors, projected in (
        (np.zeros((0, 2)), desc[:0], np.zeros((1, 2))),
        (np.zeros((1, 2)), None, np.zeros((1, 2))),
        (np.zeros((1, 2)), desc, np.zeros((0, 2))),
    ):
        key_idx, point_idx = guided_matches(keypoints, descriptors, projected, desc[: len(projected)])
        assert len(key_idx) == 0 and len(point_idx) == 0
