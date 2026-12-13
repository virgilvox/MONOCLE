"""Structure from motion: the COLMAP job, its client, and pose refinement."""

from __future__ import annotations

import json

import numpy as np
import pytest

from monocle_sidecar.errors import InvalidParams
from monocle_sidecar.models.depth.da3_options import Da3Options
from monocle_sidecar.sfm import client, refine
from monocle_sidecar.sfm.refine import Frame


def _pose(angle_deg: float, centre) -> np.ndarray:
    """Camera-from-world of a camera at ``centre`` turned about y."""
    a = np.radians(angle_deg)
    r = np.array([[np.cos(a), 0, -np.sin(a)], [0, 1, 0], [np.sin(a), 0, np.cos(a)]])
    out = np.eye(4)
    out[:3, :3] = r
    out[:3, 3] = -r @ np.asarray(centre, float)
    return out


def test_da3_options_default_to_refining():
    assert Da3Options.from_params({}) == Da3Options(None, True)
    assert Da3Options.from_params({"checkpoint": "large", "refinePoses": False}) == Da3Options("large", False)
    assert Da3Options.from_params({"checkpoint": ""}).checkpoint is None
    with pytest.raises(InvalidParams):
        Da3Options.from_params({"refinePoses": "yes"})


def test_camera_centre_inverts_the_pose():
    cfw = _pose(30, (1.0, 2.0, 3.0))
    assert np.allclose(refine.camera_centre(cfw), (1.0, 2.0, 3.0))


def test_similarity_recovers_a_known_transform():
    rng = np.random.default_rng(1)
    source = rng.normal(size=(8, 3))
    truth = _pose(40, (0.3, -0.2, 0.5))
    target = [2.5 * truth[:3, :3] @ p + (1.0, 2.0, 3.0) for p in source]
    scale, rotation, offset = refine.similarity_onto(list(source), target)
    assert scale == pytest.approx(2.5)
    assert np.allclose(rotation, truth[:3, :3])
    assert np.allclose(offset, (1.0, 2.0, 3.0))


def test_moving_the_world_keeps_what_the_camera_sees():
    cfw = _pose(20, (0.1, 0.0, -1.0))
    onto = (2.0, _pose(35, (0, 0, 0))[:3, :3], np.array([0.5, -1.0, 2.0]))
    moved = refine.move_pose(cfw, onto)
    point = np.array([0.2, 0.3, 1.5])
    before = cfw[:3, :3] @ point + cfw[:3, 3]
    scale, rotation, offset = onto
    after = moved[:3, :3] @ (scale * rotation @ point + offset) + moved[:3, 3]
    # Same direction, distance scaled: the same pixel.
    assert np.allclose(after, scale * before)


def test_rotation_between_poses():
    assert refine.rotation_between(_pose(10, (0, 0, 0)), _pose(25, (1, 1, 1))) == pytest.approx(15.0)


def test_request_names_frames_by_capture_position(tmp_path):
    image = np.zeros((6, 8, 3), np.uint8)
    mask = np.zeros((6, 8), bool)
    mask[2:4, 2:6] = True
    from PIL import Image

    helper_path = tmp_path / "helper.png"
    Image.fromarray(np.full((6, 8, 3), 9, np.uint8)).save(helper_path)
    request = refine.write_request(
        tmp_path / "job", [Frame(10, image, mask), Frame(2, image, None)], [Frame(5, helper_path)]
    )
    assert request["names"] == ["frame000002.png", "frame000005.png", "frame000010.png"]
    photos = tmp_path / "job" / "images"
    assert sorted(p.name for p in photos.iterdir()) == request["names"]
    # Masks exist for every photo once any has one; unmasked ones keep all.
    masks = tmp_path / "job" / "masks"
    assert np.asarray(Image.open(masks / "frame000010.png.png")).sum() == 8 * 255
    assert np.asarray(Image.open(masks / "frame000002.png.png")).min() == 255
    assert np.asarray(Image.open(photos / "frame000005.png"))[0, 0, 0] == 9


def test_parse_answer_reads_poses_and_failures(tmp_path):
    failed = client.parse_answer({"ok": False, "error": "no overlap"})
    assert not failed.ok and failed.error == "no overlap"
    answer = {
        "ok": True,
        "images": {"a.png": {"cfw": np.eye(4).tolist(), "k": np.eye(3).tolist(), "width": 8, "height": 6, "observations": 40}},
        "points": 12,
        "reprojection_px": 0.5,
    }
    parsed = client.parse_answer(answer, tmp_path)
    assert parsed.ok and parsed.points == 12 and parsed.images["a.png"].observations == 40
    np.savez(tmp_path / "samples.npz", **{"a.png.u": np.ones(2), "a.png.v": np.ones(2), "a.png.z": np.ones(2)})
    u, v, z = parsed.samples("a.png")
    assert len(z) == 2 and parsed.samples("b.png") is None


def _views(count: int):
    images = [np.zeros((6, 8, 3), np.uint8) for _ in range(count)]
    ks = [np.diag([10.0, 10.0, 1.0]) for _ in range(count)]
    cfws = [_pose(10 * i, (np.sin(i), 0, np.cos(i))) for i in range(count)]
    return [Frame(i, image) for i, image in enumerate(images)], ks, cfws


def test_refinement_keeps_da3_poses_without_colmap(monkeypatch):
    def unavailable(*args, **kwargs):
        raise client.SfmUnavailable("COLMAP (pycolmap) is not installed in this Python")

    monkeypatch.setattr(refine, "run_sfm", unavailable)
    views, ks, cfws = _views(5)
    result = refine.refine_poses(views, ks, cfws)
    assert not result.changed and "pycolmap" in result.note and not result.available
    assert all(np.allclose(a, b) for a, b in zip(result.cfws, cfws))


def test_refinement_brings_colmap_poses_into_da3s_frame(monkeypatch):
    views, ks, cfws = _views(6)
    # COLMAP's frame: DA3's moved by a similarity, and view 1 corrected.
    truth = [c.copy() for c in cfws]
    truth[1] = _pose(14, (np.sin(1), 0, np.cos(1)))
    onto = (0.5, _pose(25, (0, 0, 0))[:3, :3], np.array([1.0, 0.0, -2.0]))
    colmap = {v.name: refine.move_pose(t, onto) for v, t in zip(views, truth)}

    def fake(request, progress=None, should_cancel=None):
        return client.SfmResult(
            ok=True,
            images={n: client.SfmImage(c, np.diag([11.0, 11.0, 1.0]), 8, 6, 100) for n, c in colmap.items()},
            points=500,
            reprojection_px=0.4,
        )

    monkeypatch.setattr(refine, "run_sfm", fake)
    result = refine.refine_poses(views, ks, cfws)
    assert result.refined == 6
    assert refine.rotation_between(result.cfws[1], truth[1]) < 0.5
    assert refine.rotation_between(result.cfws[0], cfws[0]) < 0.5
    assert result.ks[0][0, 0] == 11.0


def test_refinement_needs_enough_placed_views(monkeypatch):
    views, ks, cfws = _views(8)

    def fake(request, progress=None, should_cancel=None):
        placed = {v.name: client.SfmImage(c, np.eye(3), 8, 6, 100) for v, c in list(zip(views, cfws))[:3]}
        return client.SfmResult(ok=True, images=placed, points=100, reprojection_px=0.4)

    monkeypatch.setattr(refine, "run_sfm", fake)
    result = refine.refine_poses(views, ks, cfws)
    assert not result.changed and "3 of 8" in result.note


def test_refinement_rejects_a_bad_adjustment(monkeypatch):
    views, ks, cfws = _views(5)
    monkeypatch.setattr(
        refine, "run_sfm", lambda *a, **k: client.SfmResult(ok=True, images={}, points=1, reprojection_px=9.0)
    )
    assert "disagreed" in refine.refine_poses(views, ks, cfws).note


def _render_corner(pose: np.ndarray, k: np.ndarray, size=(480, 640)) -> np.ndarray:
    """A room corner (three textured walls) seen by a pinhole camera, by
    casting a ray per pixel. Random blobs give SIFT something to find."""
    h, w = size
    rng = np.random.default_rng(7)
    texture = rng.integers(0, 255, (3, 64, 64)).astype(np.uint8)
    ys, xs = np.mgrid[0:h, 0:w]
    rays = np.stack([(xs - k[0, 2]) / k[0, 0], (ys - k[1, 2]) / k[1, 1], np.ones_like(xs, float)], -1)
    r, t = pose[:3, :3], pose[:3, 3]
    origin = -r.T @ t
    dirs = rays @ r  # world directions (R^T d for each row)
    image = np.zeros((h, w), np.uint8)
    best = np.full((h, w), np.inf)
    for axis in range(3):
        # Wall at coordinate 0 along ``axis``, spanning 0..2 m on the others.
        with np.errstate(divide="ignore", invalid="ignore"):
            depth = (0.0 - origin[axis]) / dirs[..., axis]
        hit = origin + depth[..., None] * dirs
        others = [a for a in range(3) if a != axis]
        uv = hit[..., others]
        ok = (depth > 0) & (depth < best) & np.all((uv >= 0) & (uv < 2), axis=-1)
        cells = np.clip((uv / 2 * 64).astype(int), 0, 63)
        image[ok] = texture[axis][cells[..., 0][ok], cells[..., 1][ok]]
        best[ok] = depth[ok]
    return np.repeat(image[..., None], 3, axis=-1)


def _look_at(centre, target) -> np.ndarray:
    forward = np.asarray(target, float) - centre
    forward /= np.linalg.norm(forward)
    right = np.cross(forward, [0.0, 1.0, 0.0])
    right /= np.linalg.norm(right)
    down = np.cross(forward, right)
    r = np.stack([right, down, forward])
    out = np.eye(4)
    out[:3, :3] = r
    out[:3, 3] = -r @ centre
    return out


@pytest.mark.slow
def test_colmap_maps_a_rendered_corner(tmp_path):
    pytest.importorskip("pycolmap")
    from PIL import Image

    k = np.array([[500.0, 0, 320], [0, 500.0, 240], [0, 0, 1]])
    poses, names = [], []
    (tmp_path / "images").mkdir()
    for i, a in enumerate(np.linspace(0.25, 1.3, 12)):
        centre = np.array([3.0 * np.cos(a), 1.6, 3.0 * np.sin(a)])
        pose = _look_at(centre, (0.4, 0.6, 0.4))
        name = f"frame{i:06d}.png"
        Image.fromarray(_render_corner(pose, k)).save(tmp_path / "images" / name)
        poses.append(pose)
        names.append(name)
    result = client.run_sfm(
        {"op": "map", "images": str(tmp_path / "images"), "work": str(tmp_path / "work"), "names": names}
    )
    assert result.ok, result.error
    assert len(result.images) >= 10
    placed = [n for n in names if n in result.images]
    first, last = placed[0], placed[-1]
    est = refine.rotation_between(result.images[first].cfw, result.images[last].cfw)
    true = refine.rotation_between(poses[names.index(first)], poses[names.index(last)])
    assert est == pytest.approx(true, abs=1.0)
    # The sparse depths are written per photo for the depth fit.
    assert result.samples(first) is not None and len(result.samples(first)[2]) > 50
    answer = json.loads((tmp_path / "work" / "result.json").read_text())
    assert answer["reprojection_px"] < 2.0
