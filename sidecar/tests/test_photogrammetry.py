"""The Photogrammetry method: engine choice, Object Capture, the COLMAP path."""

from __future__ import annotations

import json
import os
import stat

import numpy as np
import pytest
from PIL import Image

from monocle_sidecar.backends import photogrammetry as pg
from monocle_sidecar.errors import InvalidParams, MissingComponent
from monocle_sidecar.photogrammetry import colmap_engine, object_capture
from monocle_sidecar.sfm import client


def test_auto_prefers_object_capture(monkeypatch):
    monkeypatch.setattr(object_capture, "available", lambda: True)
    monkeypatch.setattr(client, "available", lambda: True)
    assert pg.choose_engine("auto") == "apple"
    assert pg.choose_engine("colmap") == "colmap"


def test_auto_falls_back_to_colmap_and_explains_what_is_missing(monkeypatch):
    monkeypatch.setattr(object_capture, "available", lambda: False)
    monkeypatch.setattr(client, "available", lambda: True)
    assert pg.choose_engine("auto") == "colmap"
    with pytest.raises(MissingComponent, match="macOS 12"):
        pg.choose_engine("apple")
    monkeypatch.setattr(client, "available", lambda: False)
    with pytest.raises(MissingComponent):
        pg.choose_engine("auto")
    with pytest.raises(InvalidParams):
        pg.choose_engine("meshroom")


def test_the_helper_comes_from_the_environment(monkeypatch, tmp_path):
    monkeypatch.delenv(object_capture.HELPER_ENV, raising=False)
    assert object_capture.helper_path() is None
    helper = tmp_path / "objcap"
    helper.write_text("#!/bin/sh\n")
    helper.chmod(helper.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv(object_capture.HELPER_ENV, str(helper))
    monkeypatch.setattr(object_capture.platform, "system", lambda: "Darwin")
    assert object_capture.helper_path() == helper
    monkeypatch.setattr(object_capture.platform, "system", lambda: "Windows")
    assert object_capture.helper_path() is None


def test_helper_events_report_progress_errors_and_skips():
    events = object_capture.Events()
    seen = []
    for line in [
        '{"event": "progress", "fraction": 0.5}',
        '{"event": "skippedSample", "id": 3}',
        "not json",
        '{"event": "error", "message": "Camera alignment failed"}',
    ]:
        events.take(line, lambda fraction, message: seen.append(fraction))
    assert seen == [0.5] and events.skipped == [3] and events.error == "Camera alignment failed"


@pytest.mark.skipif(os.name == "nt", reason="the fake helper is a shell script")
def test_object_capture_runs_the_helper(monkeypatch, tmp_path):
    # A stand-in helper: writes a one-triangle model and the events the real one prints.
    helper = tmp_path / "objcap"
    helper.write_text(
        "#!/bin/sh\n"
        'printf "v 0 0 0\\nv 1 0 0\\nv 0 1 0\\nf 1 2 3\\n" > "$2/baked_mesh.obj"\n'
        'echo \'{"event": "progress", "fraction": 0.4}\'\n'
        'echo \'{"event": "done", "seconds": 1}\'\n'
    )
    helper.chmod(0o755)
    monkeypatch.setenv(object_capture.HELPER_ENV, str(helper))
    monkeypatch.setattr(object_capture.platform, "system", lambda: "Darwin")
    seen = []
    result = object_capture.run_object_capture(
        tmp_path, tmp_path / "model", "reduced", lambda fraction, message: seen.append(fraction)
    )
    assert result.obj.exists() and seen == [0.4]


def _textured_quad(folder):
    folder.mkdir()
    Image.fromarray(np.full((4, 4, 3), (200, 40, 40), np.uint8)).save(folder / "baked_mesh_tex0.png")
    (folder / "baked_mesh.mtl").write_text("newmtl m\nKd 0.4 0.4 0.4\nmap_Kd baked_mesh_tex0.png\n")
    (folder / "baked_mesh.obj").write_text(
        "mtllib baked_mesh.mtl\nusemtl m\n"
        "v -0.1 -0.2 0\nv 0.1 -0.2 0\nv 0.1 0.2 0\nv -0.1 0.2 0\n"
        "vt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\n"
        "f 1/1 2/2 3/3\nf 1/1 3/3 4/4\n"
    )
    return folder / "baked_mesh.obj"


def test_a_textured_model_exports_standing_on_the_origin(tmp_path):
    pytest.importorskip("trimesh")
    from monocle_sidecar.photogrammetry.textured_export import export_textured

    result = export_textured(_textured_quad(tmp_path / "model"), tmp_path / "out", True)
    assert result["textured"] and result["previewPath"].endswith("scan_textured.glb")
    glb = (tmp_path / "out" / "scan_textured.glb").read_bytes()
    size = int.from_bytes(glb[12:16], "little")
    material = json.loads(glb[20 : 20 + size])["materials"][0]["pbrMetallicRoughness"]
    # Full-strength texture, not the MTL's 0.4 grey.
    assert material["baseColorFactor"] == [1.0, 1.0, 1.0, 1.0] and material["metallicFactor"] == 0.0
    obj = (tmp_path / "out" / "textured_obj" / "scan.obj").read_text()
    ys = [float(line.split()[2]) for line in obj.splitlines() if line.startswith("v ")]
    assert min(ys) == pytest.approx(0.0)
    assert (tmp_path / "out" / "textured_obj" / "baked_mesh_tex0.png").exists()


def test_da2_depth_is_fitted_to_colmaps_points(monkeypatch):
    image = np.zeros((40, 40, 3), np.uint8)
    truth = np.linspace(1.0, 2.0, 400).reshape(20, 20)  # depth on a 20 x 20 grid

    class FakeRunner:
        def run(self, pil):
            # DA2's relative inverse depth: an unknown scale and shift of the truth.
            return 3.0 / truth + 0.5, None, None

    rows, cols = np.mgrid[0:20:3, 0:20:3]
    samples = (cols.ravel() * 2.0, rows.ravel() * 2.0, truth[rows, cols].ravel())
    camera = {"cfw": np.eye(4), "k": np.diag([40.0, 40.0, 1.0]), "samples": samples}
    predictor = colmap_engine.SfmDepthPredictor({colmap_engine.image_key(image): camera}, "da2")
    predictor._da2 = FakeRunner()
    [(depth, k, cfw)] = predictor([image])
    assert np.allclose(depth, truth, rtol=1e-3)
    assert k[0, 0] == pytest.approx(20.0)  # the lens at the depth grid's size


def test_a_photo_colmap_did_not_place_is_an_error():
    predictor = colmap_engine.SfmDepthPredictor({}, "da2")
    with pytest.raises(RuntimeError, match="not placed"):
        predictor([np.zeros((4, 4, 3), np.uint8)])


def test_the_colmap_engine_fuses_the_placed_photos(tmp_path):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    h, w = 48, 64
    paths = []
    for i in range(5):
        path = tmp_path / f"frame_{i:05d}.png"
        Image.fromarray(np.full((h, w, 3), 100 + i, np.uint8)).save(path)
        paths.append(path)
    k = np.array([[60.0, 0, w / 2], [0, 60.0, h / 2], [0, 0, 1]])

    def fake_sfm(request, progress, cancel):
        images = {}
        for name in request["names"][:4]:  # the last photo is not placed
            cfw = np.eye(4)
            cfw[0, 3] = -0.02 * int(name[5:11])
            images[name] = client.SfmImage(cfw, k, w, h, 100)
        return client.SfmResult(ok=True, images=images, points=400, reprojection_px=0.5)

    engine = colmap_engine.SfmObjectFusion(depth="da2", sfm=fake_sfm)

    class FlatRunner:
        def run(self, pil):
            return np.ones((h, w)), None, None

    original = colmap_engine.SfmDepthPredictor.__init__

    def with_flat_depth(self, *args, **kwargs):
        original(self, *args, **kwargs)
        self._da2 = FlatRunner()
        for camera in self._cameras.values():
            u, v = np.meshgrid(np.arange(0, w, 8.0), np.arange(0, h, 8.0))
            camera["samples"] = (u.ravel(), v.ravel(), np.ones(u.size))

    colmap_engine.SfmDepthPredictor.__init__ = with_flat_depth
    try:
        for path in paths:
            engine.add_frame(path)
        mesh = engine.finish()
    finally:
        colmap_engine.SfmDepthPredictor.__init__ = original
    assert len(mesh.triangles) > 0
    assert sorted(engine.placed_poses) == [0, 1, 2, 3]
    assert engine.warnings == []


def test_a_turned_object_masks_out_the_still_background(tmp_path):
    """On a turntable COLMAP must match the object only; a photo whose
    object was not found is left out rather than matched on the background."""
    h, w = 48, 64
    for i in range(4):
        Image.fromarray(np.full((h, w, 3), 90 + i, np.uint8)).save(tmp_path / f"frame_{i:05d}.png")
    seen = {}

    def masks(path, rgb):
        if path.name.endswith("00003.png"):
            return None
        mask = np.zeros(rgb.shape[:2], bool)
        mask[10:30, 20:40] = True
        return mask

    def fake_sfm(request, progress, cancel):
        seen["names"] = list(request["names"])
        seen["masks"] = request.get("masks")
        return client.SfmResult(ok=False, error="stop here")

    engine = colmap_engine.SfmObjectFusion(masks, depth="da2", sfm=fake_sfm, turned=True)
    for i in range(4):
        engine.add_frame(tmp_path / f"frame_{i:05d}.png")
    with pytest.raises(Exception, match="stop here"):
        engine.finish()
    assert len(seen["names"]) == 3
    assert seen["masks"] is not None


def test_a_turned_object_with_no_object_found_says_so(tmp_path):
    for i in range(3):
        Image.fromarray(np.zeros((16, 16, 3), np.uint8)).save(tmp_path / f"frame_{i:05d}.png")
    engine = colmap_engine.SfmObjectFusion(lambda path, rgb: None, depth="da2", turned=True)
    for i in range(3):
        engine.add_frame(tmp_path / f"frame_{i:05d}.png")
    with pytest.raises(Exception, match="empty scene"):
        engine.finish()


def test_object_capture_gets_the_object_on_black_for_a_turned_object(tmp_path):
    source = tmp_path / "frame_00000.png"
    Image.fromarray(np.full((8, 8, 3), 200, np.uint8)).save(source)

    def masks(path, rgb):
        mask = np.zeros((8, 8), bool)
        mask[2:4, 2:4] = True
        return mask

    assert pg._masked_copy(source, tmp_path / "out.png", masks)
    out = np.asarray(Image.open(tmp_path / "out.png"))
    assert out[3, 3].tolist() == [200, 200, 200]
    assert out[0, 0].tolist() == [0, 0, 0]
    assert not pg._masked_copy(source, tmp_path / "none.png", lambda path, rgb: None)
