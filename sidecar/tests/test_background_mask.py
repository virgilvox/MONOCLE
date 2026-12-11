"""Masks from an empty-scene reference for still-camera captures."""

from __future__ import annotations

import numpy as np
import pytest

pytest.importorskip("cv2")

from monocle_sidecar.models.mask.background_diff import BackgroundDifference  # noqa: E402


def _scene(seed=0, noise=2.0):
    rng = np.random.default_rng(seed)
    base = rng.integers(40, 200, size=(120, 160, 3)).astype(np.float64)
    # Smooth the texture so it reads like a real table and wall.
    base = np.repeat(np.repeat(base[::8, ::8], 8, axis=0), 8, axis=1)[:120, :160]
    return base, rng, noise


def _noisy(image, rng, noise):
    return np.clip(image + rng.normal(0, noise, image.shape), 0, 255).astype(np.uint8)


def test_finds_the_object_and_fills_its_pinholes():
    base, rng, noise = _scene()
    frame = base.copy()
    frame[40:90, 60:110] = [220, 30, 30]  # a red box
    frame[64:67, 84:87] = base[64:67, 84:87]  # a speck matching the background
    masker = BackgroundDifference.from_frames([_noisy(base, rng, noise) for _ in range(5)])
    mask = masker(None, _noisy(frame, rng, noise))
    assert mask is not None
    truth = np.zeros(mask.shape, bool)
    truth[40:90, 60:110] = True
    iou = (mask & truth).sum() / (mask | truth).sum()
    assert iou > 0.9
    assert mask[65, 85]  # the pinhole inside the object is filled


def test_a_real_opening_stays_open():
    """The gap inside a handle shows the background; filling it would fuse the
    wall behind into the object."""
    base, rng, noise = _scene(seed=1)
    frame = base.copy()
    frame[30:100, 50:120] = [30, 30, 220]  # a ring ...
    frame[50:80, 70:100] = base[50:80, 70:100]  # ... around an 18% opening
    masker = BackgroundDifference(_noisy(base, rng, noise))
    mask = masker(None, _noisy(frame, rng, noise))
    assert mask is not None
    assert not mask[65, 85]
    assert mask[35, 55]


def test_an_empty_scene_has_no_object():
    base, rng, noise = _scene(1)
    masker = BackgroundDifference(_noisy(base, rng, noise))
    assert masker(None, _noisy(base, rng, noise)) is None


def test_a_soft_shadow_is_not_the_object():
    base, rng, noise = _scene(2)
    frame = base.copy()
    frame[40:90, 60:110] = [30, 200, 60]
    frame[90:110, 50:120] *= 0.8  # the object's shadow on the table, 20% darker
    masker = BackgroundDifference(_noisy(base, rng, noise))
    mask = masker(None, _noisy(frame, rng, noise))
    assert mask is not None
    assert mask[95:110, 50:120].mean() < 0.2


def test_mismatched_sizes_are_an_error():
    base, rng, noise = _scene(3)
    masker = BackgroundDifference(_noisy(base, rng, noise))
    with pytest.raises(ValueError, match="empty-scene reference"):
        masker(None, np.zeros((60, 80, 3), np.uint8))


def test_needs_a_reference_frame():
    with pytest.raises(ValueError):
        BackgroundDifference.from_frames([])


def _iou(mask, truth) -> float:
    return float((mask & truth).sum() / (mask | truth).sum())


@pytest.mark.parametrize("shots", [1, 5])
@pytest.mark.parametrize("coverage", [0.5, 0.7])
def test_an_object_filling_most_of_the_frame_is_still_found(coverage, shots):
    """Framed large for detail, the object is half the frame or more. The
    camera also shifted its exposure, and that shift must be measured on the
    background: over the whole frame it is the object's own change."""
    rng = np.random.default_rng(6)
    height, width = 120, 160
    base = np.empty((height, width, 3))
    base[:] = [150, 120, 100]  # wall
    base[int(height * 0.6) :] = [90, 80, 70]  # table
    side = np.sqrt(coverage)
    top, left = round(height * (1 - side) / 2), round(width * (1 - side) / 2)
    truth = np.zeros((height, width), bool)
    truth[top : height - top, left : width - left] = True
    frame = base.copy()
    frame[truth] = [60, 150, 200]
    masker = BackgroundDifference.from_frames([_noisy(base, rng, 3.0) for _ in range(shots)])
    mask = masker(None, _noisy(frame + [-6.0, 6.0, 14.0], rng, 3.0))
    assert mask is not None
    assert _iou(mask, truth) > 0.9


def test_an_object_standing_at_the_bottom_of_the_frame_is_found_at_half_coverage():
    """A toy on the table fills half the frame and runs off its bottom edge."""
    base, rng, noise = _scene(5)
    height, width = base.shape[:2]
    truth = np.zeros((height, width), bool)
    margin = round(width * 0.085)
    truth[round(height * 0.4) :, margin : width - margin] = True
    frame = base.copy()
    frame[truth] = [40, 160, 220]
    masker = BackgroundDifference.from_frames([_noisy(base, rng, noise) for _ in range(5)])
    mask = masker(None, _noisy(frame + [8.0, 4.0, -6.0], rng, noise))
    assert mask is not None
    assert abs(truth.mean() - 0.5) < 0.02
    assert _iou(mask, truth) > 0.9


def test_a_grainy_camera_that_shifts_its_exposure_still_finds_the_object():
    """Modelled on a Ciclop camera in a dim room: per-pixel grain of 35 levels
    on the dark table, 12 elsewhere, and the color shifts once the object is
    in. One threshold for the whole frame put the bar above the object."""
    rng = np.random.default_rng(7)
    height, width = 480, 640
    base = np.empty((height, width, 3))
    base[:] = [150, 70, 175]  # purple wall
    base[300:] = [60, 30, 80]  # dark table
    grain = np.full((height, width, 1), 12.0)
    grain[300:] = 35.0

    def shot(image, shift=(0, 0, 0)):
        noisy = image + np.asarray(shift) + rng.normal(0, 1, image.shape) * grain
        return np.clip(noisy, 0, 255).astype(np.uint8)

    masker = BackgroundDifference.from_frames([shot(base) for _ in range(5)])
    frame = base.copy()
    frame[180:380, 260:400] = [230, 150, 125]  # a salmon toy standing on the table
    mask = masker(None, shot(frame, shift=(-6, 6, 14)))
    assert mask is not None and mask.shape == (height, width)
    truth = np.zeros(mask.shape, bool)
    truth[180:380, 260:400] = True
    iou = (mask & truth).sum() / (mask | truth).sum()
    assert iou > 0.85
    assert masker(None, shot(base, shift=(-6, 6, 14))) is None  # the shift alone is no object
