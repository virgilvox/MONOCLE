"""Calibrating a Ciclop from a rendered chessboard sweep, and from laser
lines on the empty platform."""

from __future__ import annotations

import json
from dataclasses import replace

import numpy as np
import pytest

from monocle_sidecar.ciclop.calibrate import Pattern, calibrate_chessboard, calibrate_empty_platform
from monocle_sidecar.ciclop.calibration import Camera, nominal
from monocle_sidecar.ciclop.synthetic import project, write_calibration_sweep
from monocle_sidecar.ciclop.triangulate import platform_to_camera
from monocle_sidecar.errors import EmptyResult, TooFewFrames

SWEEP = list(range(-72, 73, 8))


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
def sweep(tmp_path_factory):
    truth = _truth()
    pattern = Pattern(origin_height=12.0)
    folder = tmp_path_factory.mktemp("sweep")
    write_calibration_sweep(folder, truth, pattern, SWEEP)
    return folder, truth, pattern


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


def test_too_few_views_of_the_pattern_is_reported(tmp_path) -> None:
    truth = _truth()
    write_calibration_sweep(tmp_path, truth, Pattern(), [-88, 88, 89, 90])
    with pytest.raises(TooFewFrames, match="pattern was found"):
        calibrate_chessboard(tmp_path, nominal(960, 1280), Pattern())


def test_empty_platform_lines_fix_the_laser_planes(tmp_path) -> None:
    truth = nominal(960, 1280)
    # Laser lines on the bare platform, from the true planes.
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
    step = {"angle": 0.0, "width": 960, "height": 1280, "lasers": lasers}
    (tmp_path / "laser_00000.json").write_text(json.dumps(step), encoding="utf-8")

    # Start from planes that are off; the lines put them back.
    off = replace(truth, lasers=tuple(replace(p, distance=p.distance + 15.0) for p in truth.lasers))
    cal = calibrate_empty_platform(tmp_path, off)
    assert cal.source == "empty-platform"
    assert cal.report["warnings"] == []
    for found, real in zip(cal.lasers, truth.lasers):
        assert abs(abs(found.normal @ real.normal) - 1.0) < 1e-6
        assert abs(abs(found.distance) - abs(real.distance)) < 1e-6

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
