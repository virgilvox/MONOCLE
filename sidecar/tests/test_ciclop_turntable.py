"""The Ciclop turntable scan without lasers: angle record, geometry fit, hull.

The views are drawn from a box standing on a platform whose geometry differs
from the stock Ciclop's the way the owner's did (turning the other way, the
axis leaning toward the camera), so the fit has something real to find.
"""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

# The carve and the fit draw with OpenCV; the surface and components use Open3D.
pytest.importorskip("cv2")
pytest.importorskip("open3d")

from monocle_sidecar.ciclop.calibration import nominal, to_json
from monocle_sidecar.ciclop.hull import allowed_misses, hull_surface, visual_hull
from monocle_sidecar.ciclop.silhouette_fit import adjusted, carve, fit_geometry
from monocle_sidecar.ciclop.turntable import (
    TURNTABLE_FILE,
    geometry_from_calibration,
    has_turntable,
    read_turntable,
)
from monocle_sidecar.errors import InvalidParams

WIDTH, HEIGHT = 240, 320
ANGLES = [i * 30.0 for i in range(12)]
# A 40 x 30 x 60 mm box, off the axis by 10 mm.
BOX = np.array([[x, y, z] for x in (-10.0, 30.0) for y in (-15.0, 15.0) for z in (0.0, 60.0)])


def stock():
    return geometry_from_calibration(nominal(WIDTH, HEIGHT), WIDTH, HEIGHT)


def truth():
    return adjusted(stock(), (3.0, -2.0, 6.0, 0.0), -stock().direction)


def box_masks(geometry) -> list[np.ndarray]:
    cv2 = pytest.importorskip("cv2")
    masks = []
    for angle in ANGLES:
        u, v, _ = geometry.project(BOX, angle)
        corners = np.round(np.stack([u, v], axis=1)).astype(np.int32)
        mask = np.zeros((HEIGHT, WIDTH), np.uint8)
        cv2.fillConvexPoly(mask, cv2.convexHull(corners), 1)
        masks.append(mask.astype(bool))
    return masks


def needs_hull_libraries() -> None:
    """The hull is carved and meshed with Open3D (no scipy: installers lack it)."""
    pytest.importorskip("open3d")


def write_record(folder: Path, angles, calibration=None) -> None:
    (folder / TURNTABLE_FILE).write_text(
        json.dumps({"version": 1, "angles": angles, "calibration": calibration}), encoding="utf-8"
    )


def test_the_record_gives_angles_and_an_optional_calibration(tmp_path: Path) -> None:
    assert not has_turntable(tmp_path)
    write_record(tmp_path, [0, 15, 30], to_json(nominal(WIDTH, HEIGHT)))
    record = read_turntable(tmp_path)
    assert has_turntable(tmp_path)
    assert record.angles_deg.tolist() == [0.0, 15.0, 30.0]
    assert record.calibration is not None and record.calibration.source == "nominal"


@pytest.mark.parametrize(
    "content",
    ["not json", json.dumps({"version": 2, "angles": [0]}), json.dumps({"version": 1, "angles": []})],
)
def test_a_bad_record_says_what_is_wrong(tmp_path: Path, content: str) -> None:
    (tmp_path / TURNTABLE_FILE).write_text(content, encoding="utf-8")
    with pytest.raises(InvalidParams, match=TURNTABLE_FILE):
        read_turntable(tmp_path)


def test_carving_tolerates_the_allowed_number_of_disagreeing_views() -> None:
    geometry = stock()
    point = np.array([[0.0, 0.0, 30.0]])
    masks = box_masks(geometry)
    assert carve(point, masks, ANGLES, geometry)[0]
    masks[0] = np.zeros_like(masks[0])
    assert not carve(point, masks, ANGLES, geometry)[0]
    assert carve(point, masks, ANGLES, geometry, misses=1)[0]
    assert allowed_misses(24) == 2 and allowed_misses(12) == 1 and allowed_misses(8) == 0


def test_the_fit_finds_the_turn_direction_and_the_tilt() -> None:
    masks = box_masks(truth())
    fitted = fit_geometry(stock(), masks, ANGLES)
    assert fitted.direction == truth().direction
    assert fitted.agreement is not None and fitted.agreement > 0.85
    up_fit, up_true = fitted.rotation[:, 2], truth().rotation[:, 2]
    # The search sees these small frames at 60 x 80 pixels; the stock axis is 6 degrees off.
    assert np.degrees(np.arccos(np.clip(up_fit @ up_true, -1, 1))) < 5.0
    # The distance is held, not fitted.
    assert np.linalg.norm(fitted.translation) == pytest.approx(np.linalg.norm(stock().translation))


def test_a_measured_calibration_only_chooses_the_direction() -> None:
    masks = box_masks(truth())
    base = replace(truth(), direction=-truth().direction)
    fitted = fit_geometry(base, masks, ANGLES, search=False)
    assert fitted.direction == truth().direction
    assert np.allclose(fitted.rotation, base.rotation)


def test_the_hull_of_the_box_has_its_size() -> None:
    needs_hull_libraries()
    geometry = truth()
    occupancy, grid = visual_hull(box_masks(geometry), ANGLES, geometry, voxel_mm=2.0)
    points = grid.at(np.argwhere(occupancy))
    extent = points.max(axis=0) - points.min(axis=0)
    # Twelve views carve a box to within a few voxels of itself.
    assert extent == pytest.approx([40.0, 30.0, 60.0], abs=6.0)
    mesh = hull_surface(occupancy, grid)
    assert mesh is not None and len(mesh.triangles) > 100


def test_an_empty_hull_has_no_surface() -> None:
    needs_hull_libraries()
    geometry = stock()
    occupancy, grid = visual_hull([np.zeros((HEIGHT, WIDTH), bool)] * 3, ANGLES[:3], geometry, voxel_mm=4.0)
    assert not occupancy.any()
    assert hull_surface(occupancy, grid) is None


def test_the_engine_places_every_view_and_meshes_the_object(tmp_path: Path) -> None:
    needs_hull_libraries()
    from PIL import Image

    from monocle_sidecar.ciclop.turntable_engine import TurntableHullFusion

    masks = box_masks(truth())
    write_record(tmp_path, ANGLES)
    lookup = {}
    for index, mask in enumerate(masks):
        path = tmp_path / f"frame_{index:05d}.png"
        rgb = np.where(mask[..., None], np.array([200, 40, 40], np.uint8), np.array([20, 20, 20], np.uint8))
        Image.fromarray(rgb.astype(np.uint8)).save(path)
        lookup[path.name] = mask
    engine = TurntableHullFusion(tmp_path, lambda path, _rgb: lookup[Path(path).name])
    for index in range(len(ANGLES)):
        engine.add_frame(tmp_path / f"frame_{index:05d}.png")
    assert engine.up is None  # known once the geometry is
    mesh = engine.finish()
    # The platform's normal, up in the camera's frame (OpenCV: -y), so
    # finishing can stand the object on its base.
    assert np.linalg.norm(engine.up) == pytest.approx(1.0)
    assert engine.up[1] < -0.8
    assert len(engine.placed_poses) == len(ANGLES)
    assert np.allclose(engine.placed_poses[0], np.eye(4), atol=1e-9)
    # Meters, in the first view's camera frame: about 32 cm in front of it.
    center = np.asarray(mesh.vertices).mean(axis=0)
    assert 0.25 < center[2] < 0.40
    colors = np.asarray(mesh.vertex_colors)
    assert colors[:, 0].mean() > 0.6


def test_the_engine_refuses_a_frame_without_an_angle(tmp_path: Path) -> None:
    from PIL import Image

    from monocle_sidecar.ciclop.turntable_engine import TurntableHullFusion

    write_record(tmp_path, [0.0])
    path = tmp_path / "frame_00001.png"
    Image.fromarray(np.zeros((HEIGHT, WIDTH, 3), np.uint8)).save(path)
    engine = TurntableHullFusion(tmp_path, lambda _p, _rgb: None)
    with pytest.raises(InvalidParams, match="no turntable angle"):
        engine.add_frame(path)


def test_a_turned_object_with_an_angle_record_runs_the_turntable_engine(tmp_path: Path) -> None:
    from monocle_sidecar.pipelines.scan_engine import engine_kind

    write_record(tmp_path, ANGLES)
    assert engine_kind("object", tmp_path, "auto") == "turntable"
    assert engine_kind("camera", tmp_path, "auto") != "turntable"


@pytest.mark.parametrize(("source", "searched"), [("chessboard", False), ("empty-platform", True)])
def test_only_a_chessboard_calibration_skips_the_geometry_search(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, source: str, searched: bool
) -> None:
    from monocle_sidecar.ciclop import turntable_engine
    from monocle_sidecar.ciclop.calibration import nominal, to_json

    calibration = to_json(nominal(WIDTH, HEIGHT))
    calibration["source"] = source
    write_record(tmp_path, ANGLES, calibration)
    seen: list[bool] = []

    class Stop(Exception):
        pass

    def fake_fit(base, masks, angles, *, search):
        seen.append(search)
        raise Stop

    monkeypatch.setattr(turntable_engine, "fit_geometry", fake_fit)
    masks = box_masks(truth())
    engine = turntable_engine.TurntableHullFusion(tmp_path, lambda path, _rgb: masks[0])
    for index in range(len(ANGLES)):
        path = tmp_path / f"frame_{index:05d}.png"
        cv2 = pytest.importorskip("cv2")
        cv2.imwrite(str(path), np.zeros((HEIGHT, WIDTH, 3), np.uint8))
        engine.add_frame(path)
    with pytest.raises(Stop):
        engine.finish()
    assert seen == [searched]

