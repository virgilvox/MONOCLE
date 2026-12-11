"""Depth into the color camera's pixels: the warp, the nearest-wins rule,
crack filling, sizes, and the nominal Astra Pro parameters."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.sensors.registration import (
    fill_cracks,
    nominal_astra_pro,
    reproject,
    resize_nearest,
)

K = np.array([[500.0, 0, 64], [0, 500.0, 48], [0, 0, 1]])
SIZE = (128, 96)


def _shift(dx_m: float) -> np.ndarray:
    transform = np.eye(4)
    transform[0, 3] = dx_m
    return transform


def test_same_camera_is_unchanged():
    depth = np.zeros((96, 128), dtype=np.uint16)
    depth[20:40, 30:60] = 1200
    np.testing.assert_array_equal(reproject(depth, K, K, SIZE), depth)


def test_a_baseline_shifts_by_focal_times_baseline_over_depth():
    depth = np.zeros((96, 128), dtype=np.uint16)
    depth[40:50, 40:50] = 1000
    moved = reproject(depth, K, K, SIZE, _shift(0.02))  # 500 * 0.02 / 1.0 = 10 px
    assert np.array_equal(np.argwhere(moved)[:, 1].min(initial=999), 50)
    assert moved[45, 55] == 1000 and moved[45, 45] == 0


def test_the_nearer_surface_wins_where_two_land_on_one_pixel():
    depth = np.zeros((96, 128), dtype=np.uint16)
    depth[40:50, 40:50] = 500  # shifts 20 px, to 60..69
    depth[40:50, 50:60] = 1000  # shifts 10 px, to 60..69 as well
    moved = reproject(depth, K, K, SIZE, _shift(0.02))
    assert set(np.unique(moved[40:50, 60:70])) == {500}


def test_a_different_lens_scales_the_image():
    depth = np.full((96, 128), 1000, dtype=np.uint16)
    wide = np.array([[250.0, 0, 64], [0, 250.0, 48], [0, 0, 1]])
    seen = reproject(depth, K, wide, SIZE)
    # Half the focal length: the full depth image fills the middle half.
    assert seen[48, 64] == 1000 and seen[5, 5] == 0
    assert 0.2 < np.count_nonzero(seen) / seen.size < 0.3


def test_cracks_fill_only_between_agreeing_neighbours():
    depth = np.array([[1000, 0, 1010, 0, 2000]], dtype=np.uint16)
    assert fill_cracks(depth).tolist() == [[1000, 1005, 1010, 0, 2000]]
    edge = np.array([[0, 1000]], dtype=np.uint16)
    assert fill_cracks(edge).tolist() == [[0, 1000]]  # no wrap-around from the far side


def test_resize_nearest_never_blends():
    depth = np.array([[0, 1000], [2000, 3000]], dtype=np.uint16)
    big = resize_nearest(depth, 4, 4)
    assert set(np.unique(big)) == {0, 1000, 2000, 3000}
    assert big[0, 3] == 1000 and big[3, 0] == 2000


def test_nominal_astra_pro_has_square_pixels_and_keeps_its_aspect():
    registration = nominal_astra_pro()
    k = registration.k_for(640, 480)
    assert k[0, 0] == pytest.approx(k[1, 1], rel=0.01)
    assert 500 < k[0, 0] < 540
    assert registration.k_for(1280, 960)[0, 0] == pytest.approx(2 * k[0, 0])
    with pytest.raises(ValueError, match="640x480"):
        registration.k_for(1280, 720)
