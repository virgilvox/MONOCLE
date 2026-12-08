"""Frame preparation for the object tracker: masked keypoints and depth edges."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.tracking.frame import FrameObserver, drop_depth_edges


def test_depth_edges_and_holes_lose_their_neighbours():
    depth = np.full((6, 6), 0.4, dtype=np.float32)
    depth[:, 3:] = 0.6  # a 50% step between two surfaces
    depth[0, 0] = 0.0  # a hole
    out = drop_depth_edges(depth)
    assert (out[:, 2] == 0).all() and (out[:, 3] == 0).all()
    assert out[0, 1] == 0 and out[1, 0] == 0
    assert out[3, 1] == pytest.approx(0.4) and out[3, 5] == pytest.approx(0.6)


class _Depth:
    """A depth runner on a step-3 grid, like the real one for 640 px frames."""

    def run(self, image):
        w, h = image.size
        grid = np.ones(((h + 2) // 3, (w + 2) // 3), dtype=np.float32)
        intr = {"fx": 520.0 / 3, "fy": 520.0 / 3, "cx": 320.0 / 3, "cy": 240.0 / 3}
        return grid, np.zeros(grid.shape + (3,), np.uint8), intr


def _textured(path):
    from PIL import Image

    rng = np.random.default_rng(0)
    Image.fromarray(rng.integers(0, 256, size=(480, 640, 3), dtype=np.uint8)).save(path)


def test_keypoints_stay_inside_the_object_when_asked(tmp_path):
    cv2 = pytest.importorskip("cv2")
    path = tmp_path / "frame_00000.png"
    _textured(path)
    mask = np.zeros((480, 640), dtype=bool)
    mask[100:300, 200:400] = True

    on_object = FrameObserver(cv2, _Depth(), lambda p, rgb: mask, 1000, True).observe(path, 0)
    assert len(on_object.pixels) > 50
    x, y = on_object.pixels[:, 0], on_object.pixels[:, 1]
    assert ((x > 200) & (x < 400) & (y > 100) & (y < 300)).all()
    assert on_object.grid_mask is not None and on_object.grid_mask.shape == on_object.disparity.shape
    np.testing.assert_allclose(on_object.k[0, 0], 520.0)

    whole = FrameObserver(cv2, _Depth(), lambda p, rgb: mask, 1000, False).observe(path, 0)
    outside = ~((whole.pixels[:, 0] > 200) & (whole.pixels[:, 0] < 400))
    assert outside.any()


def test_a_provider_that_sees_no_object_masks_everything_out(tmp_path):
    # None from a mask provider means "no object here". It must not fall back
    # to the unmasked frame, which would track and fuse the room.
    cv2 = pytest.importorskip("cv2")
    path = tmp_path / "frame_00000.png"
    _textured(path)
    frame = FrameObserver(cv2, _Depth(), lambda p, rgb: None, 1000, True).observe(path, 0)
    assert len(frame.pixels) == 0 and frame.descriptors is None
    assert frame.grid_mask is not None and not frame.grid_mask.any()


def test_a_mask_at_the_wrong_size_is_refused(tmp_path):
    cv2 = pytest.importorskip("cv2")
    path = tmp_path / "frame_00000.png"
    _textured(path)
    half = np.ones((240, 320), dtype=bool)
    with pytest.raises(ValueError, match="240, 320"):
        FrameObserver(cv2, _Depth(), lambda p, rgb: half, 1000, True).observe(path, 0)
