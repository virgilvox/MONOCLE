"""The ciclop-laser backend end to end on a computed scan: staged stripe
files in, a metric mesh and point cloud out."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from monocle_sidecar.backends.base import BackendConfig, Cancelled
from monocle_sidecar.backends.ciclop_laser import CiclopLaserBackend
from monocle_sidecar.ciclop.calibration import nominal, to_json
from monocle_sidecar.ciclop.synthetic import Cylinder, synthetic_scan
from monocle_sidecar.errors import EmptyResult, InvalidParams, NoFrames

pytest.importorskip("open3d")

CONFIG = BackendConfig(
    id="ciclop-laser",
    label="Ciclop",
    module="",
    license="MIT",
    commercial_use=True,
    mono=False,
    multiview=True,
    device="cpu",
    dtype="fp32",
)


def _stage(folder: Path, steps) -> None:
    for i, step in enumerate(steps):
        data = {
            "angle": step.angle,
            "width": step.width,
            "height": step.height,
            "lasers": [
                {"laser": s.laser, "u": s.u.tolist(), "v": s.v.tolist(), "rgb": s.rgb.ravel().tolist()}
                for s in step.stripes
            ],
        }
        (folder / f"laser_{i:05d}.json").write_text(json.dumps(data), encoding="utf-8")


def _run(tmp_path: Path, ciclop: dict | None = None, cancel=lambda: False):
    notes: list[dict] = []
    params = {"framesDir": str(tmp_path / "frames"), "outputDir": str(tmp_path / "out"), "quality": "fast"}
    if ciclop is not None:
        params["ciclop"] = ciclop
    result = CiclopLaserBackend(CONFIG).reconstruct(params, lambda _m, note: notes.append(note), cancel)
    return result, notes


@pytest.fixture
def staged(tmp_path: Path) -> Path:
    (tmp_path / "frames").mkdir()
    _stage(tmp_path / "frames", synthetic_scan(nominal(960, 1280), Cylinder(), steps=72))
    return tmp_path


def test_a_laser_scan_meshes_the_object_at_its_real_size(staged: Path) -> None:
    result, notes = _run(staged)

    assert result["triangleCount"] > 500
    assert result["hasColor"] is True
    assert Path(result["pointCloudPath"]).name == "points.ply"
    assert Path(result["pointCloudPath"]).exists()
    # A 40 mm wide, 60 mm tall cylinder, y up in the export.
    box = result["boundingBoxMm"]
    assert box["x"] == pytest.approx(40.0, abs=3.0)
    assert box["y"] == pytest.approx(59.5, abs=3.0)
    assert box["z"] == pytest.approx(40.0, abs=3.0)
    # Without a calibration the scan says it used a stock Ciclop's numbers,
    # and does not claim a measured size.
    assert result["warnings"] == ["uncalibrated"]
    assert "measured" not in result
    ratios = [n["ratio"] for n in notes]
    assert ratios == sorted(ratios) and ratios[-1] == 1.0


def test_a_calibrated_scan_has_no_warning_and_one_laser_works(staged: Path) -> None:
    calibration = to_json(nominal(960, 1280))
    result, _ = _run(staged, {"calibration": {**calibration, "source": "chessboard"}, "lasers": [1]})
    assert "warnings" not in result
    assert result["measured"] is True
    assert result["triangleCount"] > 200


def test_an_empty_platform_calibration_does_not_claim_a_measured_size(staged: Path) -> None:
    # That method fits only the laser planes; the camera and platform are
    # still the stock guesses.
    calibration = to_json(nominal(960, 1280))
    result, _ = _run(staged, {"calibration": {**calibration, "source": "empty-platform"}})
    assert "measured" not in result
    assert "warnings" not in result


def test_a_flat_top_meshes_facing_up(tmp_path: Path) -> None:
    import open3d as o3d

    from monocle_sidecar.backends.ciclop_laser import mesh_cloud
    from monocle_sidecar.ciclop.scan import scan_points

    cal = nominal(960, 1280)
    can = Cylinder(capped=True)
    cloud = scan_points(synthetic_scan(cal, can, steps=72), cal)
    mesh = mesh_cloud(cloud, "fast", False, tmp_path / "points.ply")

    # Export frame: y up, meters. The top is the disc at 60 mm; stay clear of
    # its rim, where the side's normals blend in.
    def on_top(xyz: np.ndarray, below: float) -> np.ndarray:
        clear = np.hypot(xyz[:, 0] - can.center[0] / 1000.0, xyz[:, 2]) < 0.015
        return clear & (xyz[:, 1] > can.height / 1000.0 - below)

    pcd = o3d.io.read_point_cloud(str(tmp_path / "points.ply"))
    points, normals = np.asarray(pcd.points), np.asarray(pcd.normals)
    top = on_top(points, 0.0005)
    assert top.sum() > 50
    assert (normals[top, 1] > 0.9).mean() > 0.98

    mesh.compute_triangle_normals()
    centers = np.asarray(mesh.vertices)[np.asarray(mesh.triangles)].mean(axis=1)
    faces = on_top(centers, 0.0015)
    assert faces.sum() > 100
    assert (np.asarray(mesh.triangle_normals)[faces, 1] > 0.9).mean() > 0.95


def test_nothing_captured_and_nothing_seen_are_told_apart(tmp_path: Path) -> None:
    (tmp_path / "frames").mkdir()
    with pytest.raises(NoFrames):
        _run(tmp_path)
    empty = {"angle": 0.0, "width": 960, "height": 1280, "lasers": [{"laser": 0, "u": [], "v": []}]}
    (tmp_path / "frames" / "laser_00000.json").write_text(json.dumps(empty), encoding="utf-8")
    with pytest.raises(EmptyResult, match="lasers gave 0 points"):
        _run(tmp_path)


def test_bad_options_are_refused(staged: Path) -> None:
    with pytest.raises(InvalidParams, match="lasers"):
        _run(staged, {"lasers": [2]})
    with pytest.raises(InvalidParams, match="roiHeight"):
        _run(staged, {"roiHeight": -5})


def test_cancel_stops_the_scan(staged: Path) -> None:
    with pytest.raises(Cancelled):
        _run(staged, cancel=lambda: True)


def test_the_point_cloud_is_in_meters_y_up(staged: Path) -> None:
    import open3d as o3d

    result, _ = _run(staged)
    points = np.asarray(o3d.io.read_point_cloud(result["pointCloudPath"]).points)
    # Heights run up y from the platform to the 60 mm top.
    assert points[:, 1].min() > 0.0
    assert points[:, 1].max() == pytest.approx(0.060, abs=0.002)
