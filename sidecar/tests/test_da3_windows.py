"""Running Depth Anything 3 in anchored windows."""

from __future__ import annotations

import math

import numpy as np
import pytest

from monocle_sidecar.errors import OutOfMemory
from monocle_sidecar.models.depth import da3_windows as win
from monocle_sidecar.models.depth.da3_budget import spread

K = np.array([[60.0, 0, 32], [0, 60.0, 24], [0, 0, 1]])


def _rotation(axis, degrees):
    axis = np.asarray(axis, float) / np.linalg.norm(axis)
    a = math.radians(degrees)
    x = np.array([[0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    return np.eye(3) + math.sin(a) * x + (1 - math.cos(a)) * x @ x


def _orbit(count):
    """True camera-from-world poses circling the origin 0.5 m out, and depth."""
    views = []
    for i in range(count):
        r = _rotation([0, 1, 0], 360.0 * i / count)
        cfw = np.eye(4)
        cfw[:3, :3] = r
        cfw[:3, 3] = [0.0, 0.0, 0.5]
        views.append((np.full((48, 64), 0.5 + 0.01 * i, np.float32), K, cfw))
    return views


def _in_frame(view, s, m_rot, m_off):
    """``view`` as a pass would return it in a frame where X_r = s M X_w + m."""
    depth, k, cfw = view
    r_r, t_r = cfw[:3, :3], cfw[:3, 3]
    out = np.eye(4)
    out[:3, :3] = r_r @ m_rot
    out[:3, 3] = (r_r @ m_off + t_r) / s
    return depth / np.float32(s), k, out


def _runner(truth, frames, calls=None):
    """A predictor whose n-th pass answers in ``frames[n]``."""

    def run(indices):
        number = len(calls) if calls is not None else 0
        if calls is not None:
            calls.append(list(indices))
        s, m_rot, m_off = frames[min(number, len(frames) - 1)]
        return [_in_frame(truth[i], s, m_rot, m_off) for i in indices]

    return run


IDENTITY = (1.0, np.eye(3), np.zeros(3))


def test_everything_in_one_pass_when_it_fits():
    assert win.plan(12, 16) == [list(range(12))]


def test_windows_share_the_anchors_and_cover_every_view():
    passes = win.plan(36, 16)
    anchors = set(spread(36, win.ANCHORS))
    assert all(len(p) <= 16 for p in passes)
    assert set().union(*passes) == set(range(36))
    shared = set.intersection(*(set(p) for p in passes))
    assert len(shared) == win.ANCHORS
    assert shared == anchors
    # Interleaved: each window spans the whole capture, not one arc.
    for p in passes:
        assert min(p) == 0 and max(p) == 35


def test_a_window_too_small_for_its_anchors_is_refused():
    with pytest.raises(ValueError):
        win.plan(36, 6)


def test_windows_are_brought_into_the_first_pass_frame():
    truth = _orbit(36)
    frames = [IDENTITY, (2.5, _rotation([1, 2, 3], 40), np.array([0.3, -0.1, 0.2])), (0.7, _rotation([0, 0, 1], -75), np.array([-1.0, 0.5, 0.0]))]
    calls: list[list[int]] = []
    out = win.predict(36, 16, _runner(truth, frames, calls))
    assert len(calls) == 3
    assert sorted(out) == list(range(36))
    for i, (depth, _, cfw) in out.items():
        assert np.allclose(cfw, truth[i][2], atol=1e-6)
        assert np.allclose(depth, truth[i][0], atol=1e-5)


def test_a_window_that_lost_its_poses_is_dropped():
    truth = _orbit(36)
    calls: list[list[int]] = []
    good = _runner(truth, [IDENTITY], calls)

    def run(indices):
        views = good(indices)
        if len(calls) == 2:  # the second pass scrambles its rotations
            views = [(d, k, _scramble(cfw, n)) for n, (d, k, cfw) in enumerate(views)]
        return views

    out = win.predict(36, 16, run)
    second = set(calls[1]) - set(calls[0])
    assert second and not (second & set(out))
    assert set(calls[0]) | set(calls[2]) <= set(out)


def _scramble(cfw, n):
    out = np.array(cfw)
    out[:3, :3] = cfw[:3, :3] @ _rotation([1, 0, 0], 30.0 * n)
    return out


def test_out_of_memory_halves_the_window():
    truth = _orbit(36)
    sizes: list[int] = []
    released: list[int] = []
    good = _runner(truth, [IDENTITY])

    def run(indices):
        sizes.append(len(indices))
        if len(indices) > 8:
            raise RuntimeError("MPS backend out of memory")
        return good(indices)

    out = win.predict_within_memory(36, 16, run, lambda: released.append(1))
    assert sorted(out) == list(range(36))
    assert sizes[0] > 8 and max(sizes[1:]) == 8
    assert released == [1]


def test_a_window_below_two_anchor_sets_falls_back_to_one_spread_pass():
    truth = _orbit(36)
    sizes: list[int] = []
    good = _runner(truth, [IDENTITY])

    def run(indices):
        sizes.append(len(indices))
        if len(indices) > 4:
            raise RuntimeError("CUDA out of memory")
        return good(indices)

    out = win.predict_within_memory(36, 16, run)
    assert len(out) == 4
    assert sizes[-1] == 4


def test_nothing_fits_is_an_out_of_memory_error():
    def run(indices):
        raise RuntimeError("MPS backend out of memory")

    with pytest.raises(OutOfMemory):
        win.predict_within_memory(36, 16, run)


def test_other_errors_are_not_retried():
    def run(indices):
        raise RuntimeError("bad weights")

    with pytest.raises(RuntimeError, match="bad weights"):
        win.predict_within_memory(36, 16, run)
