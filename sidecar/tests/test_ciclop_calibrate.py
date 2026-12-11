"""Calibrating a Ciclop from a rendered chessboard sweep, and from laser
lines on the empty platform.

Rendering and reading the sweep needs OpenCV; those tests skip without it.
The empty-platform method and the checks are plain numpy."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

from monocle_sidecar.ciclop.calibrate import (
    Pattern,
    calibrate_chessboard,
    calibrate_empty_platform,
    fit_laser,
)
from monocle_sidecar.ciclop.calibration import Camera, laser_plane_through_axis, nominal
from monocle_sidecar.ciclop.fit import Plane
from monocle_sidecar.ciclop.scan import scan_points
from monocle_sidecar.ciclop.synthetic import Cylinder, project, synthetic_scan, write_calibration_sweep
from monocle_sidecar.ciclop.triangulate import platform_to_camera
from monocle_sidecar.errors import EmptyResult, InvalidParams, TooFewFrames

SWEEP = list(range(-72, 73, 8))
PATTERN = Pattern(origin_height=12.0)


@pytest.fixture(scope="module")
def cv2():
    return pytest.importorskip("cv2")


def _truth():
    """A scanner that differs from the nominal one in every way calibration
    measures: focal length, axis tilt, platform position, laser planes, and
    turning direction."""
    from monocle_sidecar.ciclop.calibration import laser_plane_through_axis, platform_rotation

    base = nominal(960, 1280)
    up = np.array([0.0, -np.cos(np.radians(8)), -np.sin(np.radians(8))])
    center = np.array([3.0, 85.0, 330.0])
    lasers = (
        laser_plane_through_axis(np.array([-120.0, 5.0, 10.0]), center + 2.0, up),
        laser_plane_through_axis(np.array([110.0, -5.0, 0.0]), center - 3.0, up),
    )
    camera = replace(base.camera, fx=1380.0, fy=1380.0)
    return replace(
        base,
        camera=camera,
        rotation=platform_rotation(up),
        translation=center,
        lasers=lasers,
        direction=-1.0,
        source="chessboard",
    )


@pytest.fixture(scope="module")
def sweep(tmp_path_factory, cv2):
    truth = _truth()
    folder = tmp_path_factory.mktemp("sweep")
    write_calibration_sweep(folder, truth, PATTERN, SWEEP)
    return folder, truth, PATTERN


def _sweep_turned_at(folder: Path, rendered: list[float], labelled: list[float]) -> None:
    """A sweep whose platform stood at ``rendered`` angles while the staged
    steps say ``labelled``: a motor that slipped, or turned at another rate."""
    write_calibration_sweep(folder, _truth(), PATTERN, rendered)
    for index, angle in enumerate(labelled):
        path = folder / f"laser_{index:05d}.json"
        step = json.loads(path.read_text(encoding="utf-8"))
        path.write_text(json.dumps({**step, "angle": float(angle)}), encoding="utf-8")


def test_a_chessboard_sweep_recovers_the_scanner(sweep) -> None:
    folder, truth, pattern = sweep
    cal = calibrate_chessboard(folder, nominal(960, 1280), pattern)

    assert cal.source == "chessboard"
    assert cal.report["poses"] >= 15
    assert cal.camera.fx == pytest.approx(truth.camera.fx, rel=0.01)
    assert np.degrees(np.arccos(np.clip(cal.up @ truth.up, -1, 1))) < 0.5
    assert np.linalg.norm(cal.translation - truth.translation) < 1.5
    assert cal.direction == truth.direction
    assert cal.report["turnRate"] == pytest.approx(1.0, abs=0.02)
    for found, real in zip(cal.lasers, truth.lasers):
        assert found is not None and real is not None
        assert abs(abs(found.normal @ real.normal) - 1.0) < 1e-3
        # The planes agree where they matter: true laser points across the
        # scan volume lie on the fitted plane, to within the pose error the
        # rendered corners leave (about half a millimeter at the volume's edge).
        assert np.abs(_on_plane_in_volume(real, truth) @ found.normal - found.distance).max() < 1.0
    assert cal.report["warnings"] == []


def _on_plane_in_volume(plane, cal) -> np.ndarray:
    """Points of a laser plane within 60 mm of the axis, 0 to 150 mm up."""
    axis_points = platform_to_camera(np.array([[0.0, 0.0, z] for z in (0.0, 75.0, 150.0)]), cal)
    across = np.cross(plane.normal, cal.up)
    points = []
    for base in axis_points:
        on_plane = base - (plane.normal @ base - plane.distance) * plane.normal
        points += [on_plane + k * across for k in (-60.0, 0.0, 60.0)]
    return np.array(points)


def test_too_few_views_of_the_pattern_is_reported(tmp_path, cv2) -> None:
    truth = _truth()
    write_calibration_sweep(tmp_path, truth, PATTERN, [-88, 88, 89, 90])
    with pytest.raises(TooFewFrames, match="pattern was found"):
        calibrate_chessboard(tmp_path, nominal(960, 1280), PATTERN)


def test_a_sweep_without_the_pattern_height_is_refused_before_any_image_is_read(tmp_path) -> None:
    from monocle_sidecar.ciclop.job import run_calibration

    # Nothing here is an image: reading one would fail differently.
    (tmp_path / "calibration_00000.png").write_bytes(b"not an image")
    step = {"angle": 0.0, "width": 960, "height": 1280, "lasers": []}
    (tmp_path / "laser_00000.json").write_text(json.dumps(step), encoding="utf-8")

    with pytest.raises(InvalidParams, match="Bottom corners up is not set. Measure from the platform"):
        calibrate_chessboard(tmp_path, nominal(960, 1280), Pattern())
    for pattern in (None, {}, {"originHeight": 0}, {"columns": 11, "originHeight": 0.0}):
        params = {"framesDir": str(tmp_path), "method": "chessboard", "pattern": pattern}
        with pytest.raises(InvalidParams, match="Bottom corners up"):
            run_calibration(params, lambda *_: None, lambda: False)
    with pytest.raises(InvalidParams, match="originHeight must be a length"):
        run_calibration(
            {"framesDir": str(tmp_path), "method": "chessboard", "pattern": {"originHeight": -3}},
            lambda *_: None,
            lambda: False,
        )


def test_a_turntable_that_never_turned_fails_the_calibration(tmp_path, cv2) -> None:
    # The motor had no power: every view shows the pattern at angle zero,
    # while the steps record the sweep the app asked for.
    _sweep_turned_at(tmp_path, [0.0] * len(SWEEP), SWEEP)
    with pytest.raises(EmptyResult, match="turntable did not turn"):
        calibrate_chessboard(tmp_path, nominal(960, 1280), PATTERN)


def test_a_turn_rate_far_from_one_fails_and_a_near_one_warns(tmp_path, cv2) -> None:
    far = tmp_path / "far"
    _sweep_turned_at(far, [0.8 * a for a in SWEEP], SWEEP)
    with pytest.raises(EmptyResult, match=r"turned 0\.8\d degrees for each degree asked"):
        calibrate_chessboard(far, nominal(960, 1280), PATTERN)

    near = tmp_path / "near"
    _sweep_turned_at(near, [0.93 * a for a in SWEEP], SWEEP)
    cal = calibrate_chessboard(near, nominal(960, 1280), PATTERN)
    assert cal.report["turnRate"] == pytest.approx(0.93, abs=0.02)
    assert any("degrees per degree asked" in w for w in cal.report["warnings"])


def test_the_corner_search_runs_the_fast_check_and_refines_only_a_found_board(tmp_path, cv2, monkeypatch) -> None:
    from monocle_sidecar.ciclop import calibrate

    image = tmp_path / "calibration_00000.png"
    cv2.imwrite(str(image), np.full((1280, 960), 90, np.uint8))
    flags_seen: list[int] = []
    refined: list[bool] = []
    real_find = cv2.findChessboardCorners
    monkeypatch.setattr(
        cv2, "findChessboardCorners", lambda img, size, flags: flags_seen.append(flags) or real_find(img, size, flags=flags)
    )
    monkeypatch.setattr(cv2, "cornerSubPix", lambda *a: refined.append(True) or a[1])

    assert calibrate.find_corners(image, PATTERN) is None
    assert flags_seen and all(f & cv2.CALIB_CB_FAST_CHECK for f in flags_seen)
    assert refined == []


def _platform_lines(truth) -> list[dict]:
    """Each laser's line across the bare platform, as stripe pixels."""
    up, origin = truth.up, truth.translation
    lasers = []
    for laser, plane in enumerate(truth.lasers):
        direction = np.cross(plane.normal, up)
        # A point on both the laser plane and the platform plane.
        a = np.vstack([plane.normal, up, direction])
        b = np.array([plane.distance, up @ origin, direction @ origin])
        on_both = np.linalg.solve(a, b)
        line = on_both + np.linspace(-80, 80, 100)[:, None] * direction
        u, v = project(line, truth)
        lasers.append({"laser": laser, "u": u.tolist(), "v": v.tolist()})
    return lasers


def _write_lines(folder: Path, lasers: list[dict]) -> dict:
    step = {"angle": 0.0, "width": 960, "height": 1280, "lasers": lasers}
    (folder / "laser_00000.json").write_text(json.dumps(step), encoding="utf-8")
    return step


def test_empty_platform_lines_fix_the_laser_planes(tmp_path) -> None:
    # The lasers sit nowhere near the stock 100 mm beside the camera (one is
    # 120 mm out, raised and set forward), but their fans are upright. The
    # camera and platform are known, as after a chessboard calibration.
    truth = _truth()
    lasers = _platform_lines(truth)
    step = _write_lines(tmp_path, lasers)

    # Start from planes that are off; the lines put them back.
    off = replace(truth, lasers=tuple(replace(p, distance=p.distance + 15.0) for p in truth.lasers))
    cal = calibrate_empty_platform(tmp_path, off)
    assert cal.source == "empty-platform"
    assert not cal.measured
    assert cal.report["warnings"] == []
    for found, real in zip(cal.lasers, truth.lasers):
        assert abs(abs(found.normal @ real.normal) - 1.0) < 1e-6
        # The same plane: true laser points across the scan volume lie on it.
        assert np.abs(_on_plane_in_volume(real, truth) @ found.normal - found.distance).max() < 1e-6

    # With one line missing, that laser keeps its plane and the report says so.
    step["lasers"] = [lasers[0], {"laser": 1, "u": [], "v": []}]
    (tmp_path / "laser_00000.json").write_text(json.dumps(step), encoding="utf-8")
    cal = calibrate_empty_platform(tmp_path, off)
    assert cal.lasers[1] == off.lasers[1]
    assert cal.report["warnings"] == ["The right laser was not seen; it keeps its previous plane."]

    # With neither, there is nothing to calibrate.
    step["lasers"] = [{"laser": 0, "u": [], "v": []}, {"laser": 1, "u": [], "v": []}]
    (tmp_path / "laser_00000.json").write_text(json.dumps(step), encoding="utf-8")
    with pytest.raises(EmptyResult, match="neither laser"):
        calibrate_empty_platform(tmp_path, off)


def test_an_empty_platform_calibration_scans_the_object_at_its_size(tmp_path) -> None:
    # A stock camera and platform, with lasers mounted 130 mm out instead of
    # 100. Planes through a guessed 100 mm position tilt and swell a 20 mm
    # cylinder past 30 mm; upright planes through the lines do not.
    stock = nominal(960, 1280)
    center = stock.translation
    lasers = tuple(laser_plane_through_axis(np.array([x, 0.0, 0.0]), center, stock.up) for x in (-130.0, 130.0))
    truth = replace(stock, lasers=lasers)
    _write_lines(tmp_path, _platform_lines(truth))

    cal = calibrate_empty_platform(tmp_path, stock)
    cylinder = Cylinder()
    cloud = scan_points(synthetic_scan(truth, cylinder, steps=24), cal)
    radius = np.hypot(cloud.points[:, 0] - cylinder.center[0], cloud.points[:, 1] - cylinder.center[1])
    assert np.median(radius) == pytest.approx(cylinder.radius, abs=0.5)


def test_a_laser_plane_needs_enough_points_on_it_after_the_robust_fit() -> None:
    rng = np.random.default_rng(3)
    previous = Plane(normal=np.array([1.0, 0.0, 0.0]), distance=5.0)
    # 400 points scattered through the volume: a three-point plane catches a
    # few dozen of them, which is no laser.
    scatter = rng.uniform(-60, 60, (400, 3)) + np.array([0.0, 60.0, 320.0])
    plane, entry, warning = fit_laser(scatter, previous, "left")
    assert plane is previous
    assert entry["rms"] is None and entry["points"] < 50
    assert warning is not None and "did not lie on one plane" in warning

    # A real stripe on a plane, with the same scatter around it, still fits.
    normal = np.array([0.8, 0.0, -0.6])
    grid = rng.uniform(-50, 50, (300, 2))
    e1, e2 = np.array([0.0, 1.0, 0.0]), np.cross(normal, [0.0, 1.0, 0.0])
    on_plane = 30.0 * normal + grid[:, :1] * e1 + grid[:, 1:] * e2
    plane, entry, warning = fit_laser(np.vstack([on_plane, scatter]), previous, "left")
    assert warning is None
    assert abs(abs(plane.normal @ normal) - 1.0) < 1e-6
    assert entry["points"] >= 300

    plane, entry, warning = fit_laser(on_plane[:20], previous, "right")
    assert plane is previous and "was not seen" in warning


def test_a_camera_at_another_size_keeps_its_field_of_view() -> None:
    camera = Camera(fx=1430, fy=1430, cx=480, cy=620, width=960, height=1280)
    half = camera.for_image(480, 640)
    assert (half.fx, half.cx, half.cy) == (715, 240, 310)


def test_the_calibrate_method_answers_json_the_scan_accepts(sweep) -> None:
    from monocle_sidecar.ciclop.calibration import from_json
    from monocle_sidecar.ciclop.job import run_calibration
    from monocle_sidecar.errors import InvalidParams

    folder, truth, pattern = sweep
    notes: list[dict] = []
    answer = run_calibration(
        {"framesDir": str(folder), "method": "chessboard", "pattern": {"originHeight": 12.0}},
        lambda _m, note: notes.append(note),
        lambda: False,
    )
    assert from_json(answer).direction == truth.direction
    assert notes[-1]["ratio"] == 1.0 and notes[-1]["stage"] == "calibrate"
    with pytest.raises(InvalidParams, match="method"):
        run_calibration({"framesDir": str(folder), "method": "guess"}, lambda *_: None, lambda: False)
    with pytest.raises(InvalidParams, match="pattern.rows"):
        run_calibration(
            {"framesDir": str(folder), "method": "chessboard", "pattern": {"rows": 1}},
            lambda *_: None,
            lambda: False,
        )
