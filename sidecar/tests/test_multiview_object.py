"""MultiViewObjectFusion: one joint prediction of depth and poses, fused."""

from __future__ import annotations

import numpy as np
import pytest
from PIL import Image

from monocle_sidecar.tracking import multiview_object as mvo


def test_picks_views_evenly_and_keeps_both_ends():
    assert mvo.pick_views(5, 16) == [0, 1, 2, 3, 4]
    picked = mvo.pick_views(36, 16)
    assert len(picked) == 16 and picked[0] == 0 and picked[-1] == 35


def test_scales_the_object_to_its_nominal_depth():
    far = np.full((4, 4), 2.0, np.float32)
    mask = np.zeros((4, 4), bool)
    mask[1:3, 1:3] = True
    near = far.copy()
    near[mask] = 0.8
    # The first view with the object decides; a view without it is skipped.
    assert mvo.object_scale([far, near], [np.zeros((4, 4), bool), mask]) == pytest.approx(0.5)
    assert mvo.object_scale([far], [None]) == pytest.approx(0.2)
    with pytest.raises(ValueError):
        mvo.object_scale([far], [np.zeros((4, 4), bool)])


def test_scaling_a_pose_moves_only_its_translation():
    cfw = np.eye(4)
    cfw[:3, 3] = (1.0, 2.0, 3.0)
    scaled = mvo.scaled_pose(cfw, 0.5)
    assert np.allclose(scaled[:3, 3], (0.5, 1.0, 1.5))
    assert np.allclose(scaled[:3, :3], np.eye(3))
    assert cfw[0, 3] == 1.0  # the input is untouched


def _plane_views(tmp_path, count=3):
    """Frames of a flat wall 1 m away, seen from cameras slid sideways."""
    paths, predicted = [], []
    h, w = 48, 64
    k = np.array([[60.0, 0, w / 2], [0, 60.0, h / 2], [0, 0, 1]])
    for i in range(count):
        path = tmp_path / f"frame_{i:05d}.png"
        # Each frame's gray level names it, so a predictor can tell them apart.
        Image.fromarray(np.full((h, w, 3), 100 + i, np.uint8)).save(path)
        paths.append(path)
        cfw = np.eye(4)
        cfw[0, 3] = -0.02 * i
        predicted.append((np.full((h, w), 1.0, np.float32), k, cfw))
    return paths, predicted


def test_fuses_the_predicted_views(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    paths, predicted = _plane_views(tmp_path)
    calls = []

    def predictor(images):
        calls.append(len(images))
        return predicted

    engine = mvo.MultiViewObjectFusion(predictor, fuse_on="scene")
    for path in paths:
        engine.add_frame(path)
    assert engine.mesh() is None  # nothing fuses before finish
    mesh = engine.finish()
    assert calls == [3]
    assert len(mesh.triangles) > 0
    assert sorted(engine.placed_poses) == [0, 1, 2]
    # Scaled so the wall (the whole view, without masks) sits at 0.4 m.
    assert engine.placed_poses[2][0, 3] == pytest.approx(-0.04 * 0.4)


def test_a_short_prediction_is_an_error(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    paths, predicted = _plane_views(tmp_path)
    engine = mvo.MultiViewObjectFusion(lambda images: predicted[:1], fuse_on="scene")
    for path in paths:
        engine.add_frame(path)
    with pytest.raises(RuntimeError, match="1 views for 3 images"):
        engine.finish()


def test_a_turned_object_is_posed_from_blanked_images(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    paths, predicted = _plane_views(tmp_path, 2)
    seen = []

    def predictor(images):
        seen.append([int(image[0, 0, 0]) for image in images])
        return predicted

    def masks(_path, rgb):
        mask = np.zeros(rgb.shape[:2], bool)
        mask[10:30, 20:40] = True
        return mask

    engine = mvo.MultiViewObjectFusion(predictor, masks, fuse_on="object", blank_background=True)
    for path in paths:
        engine.add_frame(path)
    engine.finish()
    assert seen == [[mvo.BLANK_GRAY, mvo.BLANK_GRAY]]  # nothing outside the mask


def test_a_pass_out_of_memory_is_retried_in_smaller_windows(tmp_path):
    """The fusion keeps every view when DA3 cannot fit them all at once."""
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    paths, predicted = _plane_views(tmp_path, count=12)
    seen: list[int] = []

    def predictor(images):
        seen.append(len(images))
        if len(images) > 8:
            raise RuntimeError("MPS backend out of memory")
        return [predicted[int(image[0, 0, 0]) - 100] for image in images]

    engine = mvo.MultiViewObjectFusion(predictor, fuse_on="scene")
    for path in paths:
        engine.add_frame(path)
    assert len(engine.finish().triangles) > 0
    assert seen == [12, 8, 8]
    assert len(engine.placed_poses) == 12


def test_cancel_stops_between_depth_anything_3_attempts(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    from monocle_sidecar.backends.base import Cancelled

    paths, predicted = _plane_views(tmp_path, count=12)
    seen: list[int] = []
    stop = {"now": False}

    def predictor(images):
        seen.append(len(images))
        stop["now"] = True  # Cancel pressed while this pass ran
        raise RuntimeError("MPS backend out of memory")

    engine = mvo.MultiViewObjectFusion(predictor, fuse_on="scene")
    for path in paths:
        engine.add_frame(path)
    with pytest.raises(Cancelled):
        engine.finish(should_cancel=lambda: stop["now"])
    assert seen == [12]  # no retry in smaller windows


def test_cancel_stops_between_views(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    from monocle_sidecar.backends.base import Cancelled

    paths, predicted = _plane_views(tmp_path, count=4)
    masked: list[str] = []

    def masks(path, rgb):
        masked.append(path.name)
        return np.ones(rgb.shape[:2], bool)

    engine = mvo.MultiViewObjectFusion(lambda images: pytest.fail("no DA3 pass after Cancel"), masks)
    for path in paths:
        engine.add_frame(path)
    with pytest.raises(Cancelled):
        engine.finish(should_cancel=lambda: len(masked) >= 2)
    assert len(masked) == 2

    # And while fusing: the views placed before Cancel stay, no more.
    engine = mvo.MultiViewObjectFusion(lambda images: predicted, fuse_on="scene")
    for path in paths:
        engine.add_frame(path)
    with pytest.raises(Cancelled):
        engine.finish(should_cancel=lambda: len(engine.placed_poses) >= 1)
    assert len(engine.placed_poses) == 1


def test_no_object_in_any_view_is_an_empty_result(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    from monocle_sidecar.errors import EmptyResult

    paths, predicted = _plane_views(tmp_path)
    engine = mvo.MultiViewObjectFusion(
        lambda images: predicted, mask_provider=lambda path, image: None, fuse_on="around-object"
    )
    for path in paths:
        engine.add_frame(path)
    with pytest.raises(EmptyResult, match="not found"):
        engine.finish()


def test_a_view_whose_mask_missed_the_object_carves_nothing(tmp_path):
    pytest.importorskip("open3d")
    cv2 = pytest.importorskip("cv2")
    import numpy as np

    paths, predicted = _plane_views(tmp_path, count=4)
    full = np.ones((48, 64), bool)
    masks = {paths[0].name: full, paths[1].name: full, paths[2].name: full, paths[3].name: np.zeros((48, 64), bool)}
    engine = mvo.MultiViewObjectFusion(
        lambda images: predicted, mask_provider=lambda path, image: masks[path.name], fuse_on="around-object"
    )
    for path in paths:
        engine.add_frame(path)
    assert len(engine.finish().triangles) > 0
    assert len(engine._views) == 3  # the empty mask is not a silhouette


def test_more_frames_than_one_pass_are_spread_to_the_view_cap(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    paths, predicted = _plane_views(tmp_path, count=20)
    seen: list[int] = []

    def predictor(images):
        seen.append(len(images))
        return [predicted[int(image[0, 0, 0]) - 100] for image in images]

    engine = mvo.MultiViewObjectFusion(predictor, fuse_on="scene")
    for path in paths:
        engine.add_frame(path)
    engine.finish()
    assert seen == [mvo.MAX_VIEWS]
    assert sorted(engine.placed_poses) == mvo.pick_views(20)


def test_voxels_are_two_pixels_of_footprint_at_the_object_depth():
    k = np.array([[400.0, 0, 252], [0, 400.0, 189], [0, 0, 1]])
    # 0.4 m / 400 px = 1 mm a pixel; two pixels.
    assert mvo.voxel_for([k, k]) == pytest.approx(0.002)


def test_voxel_size_stays_within_its_bounds():
    wide = np.array([[40.0, 0, 32], [0, 40.0, 24], [0, 0, 1]])
    narrow = np.array([[4000.0, 0, 32], [0, 4000.0, 24], [0, 0, 1]])
    assert mvo.voxel_for([wide]) == mvo.VOXEL_RANGE_M[1]
    assert mvo.voxel_for([narrow]) == mvo.VOXEL_RANGE_M[0]


def test_views_without_a_focal_length_are_an_error():
    with pytest.raises(ValueError, match="focal"):
        mvo.voxel_for([np.zeros((3, 3))])


def test_fuses_at_the_size_the_views_resolve(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    paths, predicted = _plane_views(tmp_path)
    engine = mvo.MultiViewObjectFusion(lambda images: predicted, fuse_on="scene")
    for path in paths:
        engine.add_frame(path)
    assert engine.voxel_size is None  # sized once DA3 has run
    engine.finish()
    voxel = mvo.voxel_for([k for _, k, _ in predicted])
    assert engine.voxel_size == pytest.approx(voxel)
    assert engine.truncation == pytest.approx(mvo.TRUNCATION_VOXELS * voxel)


def test_a_given_voxel_size_is_kept(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    paths, predicted = _plane_views(tmp_path)
    engine = mvo.MultiViewObjectFusion(lambda images: predicted, fuse_on="scene", voxel_size=0.005)
    for path in paths:
        engine.add_frame(path)
    engine.finish()
    assert engine.voxel_size == pytest.approx(0.005)


class _PosedPredictor:
    """Records how it was called; a posed call returns depth 2 m."""

    accepts_poses = True

    def __init__(self, predicted):
        self.predicted = predicted
        self.calls = []

    def __call__(self, images, extrinsics=None, intrinsics=None):
        self.calls.append(extrinsics)
        if extrinsics is None:
            return self.predicted
        return [(np.full_like(d, 2.0), k, cfw) for (d, k, _), cfw in zip(self.predicted, extrinsics)]


def test_refined_poses_run_depth_anything_again(tmp_path, monkeypatch):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    from monocle_sidecar.sfm import refine
    from monocle_sidecar.tracking import da3_refinement

    paths, predicted = _plane_views(tmp_path, count=4)
    seen = {}

    def fake_refine(views, ks, cfws, helpers=None, progress=None, should_cancel=None):
        seen["views"] = [v.position for v in views]
        seen["k"] = ks[0]
        moved = [c.copy() for c in cfws]
        moved[1][0, 3] -= 0.01
        return refine.Refinement(moved, ks, 4, 0.0, 0.5)

    monkeypatch.setattr(da3_refinement, "refine_poses", fake_refine)
    predictor = _PosedPredictor(predicted)
    engine = mvo.MultiViewObjectFusion(predictor, fuse_on="scene", refine_poses=True)
    for path in paths:
        engine.add_frame(path)
    engine.finish()
    assert seen["views"] == [0, 1, 2, 3]
    # DA3's lens is for its depth map; COLMAP gets it at the photo's size.
    assert seen["k"][0, 0] == pytest.approx(60.0)
    assert predictor.calls[0] is None and predictor.calls[1] is not None
    # Translations go to DA3 normalised to a median camera spread of 1.
    centres = [refine.camera_centre(c) for c in predictor.calls[1]]
    spread = np.median(np.linalg.norm(np.array(centres) - np.mean(centres, axis=0), axis=1))
    assert spread == pytest.approx(1.0)
    assert engine.refinement.refined == 4 and engine.warnings == []


def test_a_refinement_that_did_nothing_becomes_a_warning(tmp_path, monkeypatch):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    from monocle_sidecar.sfm import refine
    from monocle_sidecar.tracking import da3_refinement

    paths, predicted = _plane_views(tmp_path)
    monkeypatch.setattr(
        da3_refinement,
        "refine_poses",
        lambda views, ks, cfws, **kw: refine.Refinement(cfws, ks, 0, 0.0, 0.0, "COLMAP placed 1 of 3 views"),
    )
    predictor = _PosedPredictor(predicted)
    engine = mvo.MultiViewObjectFusion(predictor, fuse_on="scene", refine_poses=True)
    for path in paths:
        engine.add_frame(path)
    engine.finish()
    assert predictor.calls == [None]
    assert engine.warnings == ["poses-not-refined"]


def test_a_turned_object_is_not_refined(tmp_path, monkeypatch):
    from monocle_sidecar.tracking import da3_refinement

    monkeypatch.setattr(da3_refinement, "refine_poses", lambda *a, **k: pytest.fail("refined a turned object"))
    engine = mvo.MultiViewObjectFusion(_PosedPredictor([]), blank_background=True, refine_poses=True)
    assert not engine._refines()
    plain = mvo.MultiViewObjectFusion(lambda images: [], refine_poses=True)
    assert not plain._refines()  # a predictor that cannot take poses
