"""Fitting a frame's depth to map points: the scale check and per-frame affine."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.geometry.pnp import backproject
from monocle_sidecar.pose.metric_scale import DepthAffine
from monocle_sidecar.tracking.depth_fit import frame_affine, relative_scale, scale_to_points

K = np.array([[520.0, 0.0, 320.0], [0.0, 520.0, 240.0], [0.0, 0.0, 1.0]])
STEP = 4


def _scene(seed=0, n=80):
    """A frame's true inverse depth on the grid, and map points at its pixels."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:120, 0:160]
    true_depth = 0.35 + 0.05 * (xx / 160.0) + 0.02 * (yy / 120.0)
    grid = rng.integers([5, 5], [155, 115], size=(n, 2))
    pixels = grid.astype(float) * STEP
    z = true_depth[grid[:, 1], grid[:, 0]]
    world = backproject(pixels, z, K)  # camera at the world origin
    return true_depth, pixels, world


def test_scale_recovers_a_uniform_depth_error():
    true_depth, pixels, world = _scene()
    shared = DepthAffine(a=1.0, b=0.0)
    disparity = (1.0 / (true_depth * 0.8)).astype(np.float32)  # model reads 20% shallow
    assert scale_to_points(shared, disparity, STEP, np.eye(4), pixels, world) == pytest.approx(1.25, rel=0.01)


def test_scale_with_too_few_points_reports_the_fallback_and_absurd_scales_are_rejected():
    true_depth, pixels, world = _scene()
    shared = DepthAffine(a=1.0, b=0.0)
    disparity = (1.0 / true_depth).astype(np.float32)
    assert scale_to_points(shared, disparity, STEP, np.eye(4), pixels[:3], world[:3]) == 1.0
    # A tracker that last measured 1.2 passes it on rather than snapping back to 1.
    assert scale_to_points(shared, disparity, STEP, np.eye(4), pixels[:3], world[:3], unknown=1.2) == 1.2
    assert scale_to_points(shared, disparity, STEP, np.eye(4), pixels, world * 10.0) is None


def test_frame_affine_fits_scale_and_shift_from_triangulated_points():
    true_depth, pixels, world = _scene()
    # The model's disparity is an affine of the true inverse depth.
    disparity = ((1.0 / true_depth - 0.3) / 2.0).astype(np.float32)
    shared = DepthAffine(a=1.0, b=0.0)
    fitted = frame_affine(shared, disparity, STEP, np.eye(4), pixels, world, np.ones(len(pixels), bool))
    assert fitted.a == pytest.approx(2.0, rel=0.01)
    assert fitted.b == pytest.approx(0.3, rel=0.02)


def test_frame_affine_falls_back_to_rescaling_without_triangulated_points():
    true_depth, pixels, world = _scene()
    shared = DepthAffine(a=1.0, b=0.0)
    disparity = (1.0 / (true_depth * 0.8)).astype(np.float32)
    fitted = frame_affine(shared, disparity, STEP, np.eye(4), pixels, world, np.zeros(len(pixels), bool))
    assert relative_scale(fitted, shared, disparity) == pytest.approx(1.25, rel=0.01)
