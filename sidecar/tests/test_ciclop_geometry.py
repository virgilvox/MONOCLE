"""The Ciclop laser geometry: fits, the nominal scanner, the calibration's
JSON form, and triangulation end to end on a computed scan."""

from __future__ import annotations

from dataclasses import replace

import numpy as np
import pytest

from monocle_sidecar.ciclop.calibration import from_json, nominal, to_json
from monocle_sidecar.ciclop.fit import fit_circle, fit_plane, ransac_line, ransac_plane
from monocle_sidecar.ciclop.scan import scan_points
from monocle_sidecar.ciclop.synthetic import Cylinder, project, synthetic_scan
from monocle_sidecar.ciclop.triangulate import platform_to_camera
from monocle_sidecar.errors import InvalidParams


def test_plane_and_circle_fits_recover_known_shapes() -> None:
    rng = np.random.default_rng(1)
    normal = np.array([0.2, -0.9, 0.4])
    normal /= np.linalg.norm(normal)
    e1 = np.cross(normal, [1.0, 0.0, 0.0])
    e1 /= np.linalg.norm(e1)
    e2 = np.cross(normal, e1)
    center = np.array([10.0, 50.0, 300.0])
    angles = rng.uniform(0, np.pi, 40)
    ring = center + 35.0 * (np.cos(angles)[:, None] * e1 + np.sin(angles)[:, None] * e2)

    plane = fit_plane(ring)
    assert abs(abs(plane.normal @ normal) - 1.0) < 1e-9
    found, radius, rms = fit_circle(ring, plane.normal)
    assert np.allclose(found, center, atol=1e-6)
    assert radius == pytest.approx(35.0)
    assert rms < 1e-9

    outliers = ring.copy()
    outliers[:5] += 40.0
    robust, inliers = ransac_plane(outliers, threshold=0.5)
    assert inliers.sum() == 35
    assert abs(abs(robust.normal @ normal) - 1.0) < 1e-9


def test_a_line_fit_keeps_the_line_and_drops_a_scatter() -> None:
    rng = np.random.default_rng(2)
    start, direction = np.array([0.0, 90.0, 320.0]), np.array([0.6, 0.0, 0.8])
    line = start + np.linspace(-60, 60, 80)[:, None] * direction
    scatter = rng.uniform(-80, 80, (20, 3)) + start
    on_line = ransac_line(np.vstack([line, scatter]), threshold=1.5)
    assert on_line[:80].all()
    assert on_line[80:].sum() <= 2
    # A blob with no line in it leaves most points off any line.
    blob = rng.uniform(-60, 60, (200, 3))
    assert ransac_line(blob, threshold=1.5).mean() < 0.2
    assert not ransac_line(np.zeros((1, 3)), threshold=1.5).any()


def test_the_nominal_scanner_looks_like_a_ciclop() -> None:
    cal = nominal(960, 1280)
    assert np.allclose(cal.rotation.T @ cal.rotation, np.eye(3))
    assert np.linalg.det(cal.rotation) == pytest.approx(1.0)
    # The platform center sits in the lower part of the portrait image.
    u, v = project(platform_to_camera(np.zeros((1, 3)), cal), cal)
    assert 400 < u[0] < 560 and 900 < v[0] < 1150
    # Both laser planes contain the axis and differ from each other.
    for plane in cal.lasers:
        assert plane is not None
        assert abs(plane.normal @ cal.translation - plane.distance) < 1e-9
        assert abs(plane.normal @ cal.up) < 1e-9
    assert abs(cal.lasers[0].normal @ cal.lasers[1].normal) < 0.99

    # A lower camera mode scales the camera; the geometry stays metric.
    half = nominal(480, 640)
    assert half.camera.fx == pytest.approx(cal.camera.fx / 2)


def test_calibration_json_round_trips_and_refuses_damage() -> None:
    cal = nominal(960, 1280)
    back = from_json(to_json(cal))
    assert np.allclose(back.rotation, cal.rotation)
    assert np.allclose(back.lasers[1].normal, cal.lasers[1].normal)
    assert back.camera == cal.camera

    damaged = to_json(cal)
    damaged["platform"]["rotation"] = [[1, 0, 0], [0, 1, 0], [0, 0, 5]]
    with pytest.raises(InvalidParams, match="rotation"):
        from_json(damaged)
    with pytest.raises(InvalidParams, match="version"):
        from_json({**to_json(cal), "version": 0})
    missing_laser = to_json(cal)
    missing_laser["lasers"][0] = None
    assert from_json(missing_laser).lasers[0] is None


def _radial_error(points: np.ndarray, cylinder: Cylinder) -> np.ndarray:
    return np.abs(np.hypot(points[:, 0] - cylinder.center[0], points[:, 1] - cylinder.center[1]) - cylinder.radius)


def test_a_computed_scan_triangulates_back_onto_the_object() -> None:
    cal = nominal(960, 1280)
    cylinder = Cylinder()
    cloud = scan_points(synthetic_scan(cal, cylinder, steps=24), cal)

    assert len(cloud.points) > 2000
    # The turntable surface was found and dropped; only the cylinder is left.
    assert cloud.platform_level == pytest.approx(0.0, abs=0.5)
    assert cloud.points[:, 2].min() > 0.5
    assert np.percentile(_radial_error(cloud.points, cylinder), 99) < 0.05
    # Both lasers contributed, with the object's color.
    assert set(np.unique(cloud.laser)) == {0, 1}
    assert cloud.colors is not None and tuple(cloud.colors[0]) == (200, 120, 40)


def test_a_wrong_turning_direction_smears_the_object() -> None:
    cal = nominal(960, 1280)
    cylinder = Cylinder()
    steps = synthetic_scan(cal, cylinder, steps=24)
    right = scan_points(steps, cal)
    flipped = scan_points(steps, replace(cal, direction=-1.0))
    # Only the steps near angle zero still land on the surface.
    assert (_radial_error(right.points, cylinder) < 1.0).mean() == 1.0
    assert (_radial_error(flipped.points, cylinder) < 1.0).mean() < 0.3


def test_only_the_chosen_lasers_are_used() -> None:
    cal = nominal(960, 1280)
    cloud = scan_points(synthetic_scan(cal, Cylinder(), steps=8), cal, lasers=(1,))
    assert set(np.unique(cloud.laser)) == {1}


def test_a_low_wide_object_keeps_its_top_with_a_measured_platform() -> None:
    # A 6 mm puck 120 mm across: its top holds more points than the ring of
    # platform left around it, so a search up from the bottom of the cloud
    # takes the top for the turntable. A chessboard calibration already puts
    # the turntable at z = 0, and the search stays there.
    cal = replace(nominal(960, 1280), source="chessboard")
    puck = Cylinder(center=(5.0, 0.0), radius=60.0, height=6.0, capped=True)
    cloud = scan_points(synthetic_scan(cal, puck, steps=36), cal)

    assert cloud.platform_level == pytest.approx(0.0, abs=0.5)
    top = np.abs(cloud.points[:, 2] - puck.height) < 0.01
    assert top.sum() > 1000
    assert cloud.points[:, 2].min() > 0.5


def test_each_point_knows_the_camera_that_saw_it() -> None:
    cal = nominal(960, 1280)
    can = Cylinder(capped=True)
    steps = synthetic_scan(cal, can, steps=12)
    cloud = scan_points(steps, cal)

    assert cloud.step.shape == (len(cloud.points),)
    assert cloud.eyes.shape == (len(steps), 3)
    # The camera sits about 90 mm above the platform and 300 mm away, so it
    # looks down on the 60 mm top: every top point's view direction climbs.
    views = cloud.views()
    top = np.abs(cloud.points[:, 2] - can.height) < 0.01
    assert top.sum() > 100
    assert (views[top, 2] > 0.05).all()
    # On the side, the view leaves the surface outward, toward the camera.
    side = ~top
    outward = cloud.points[side, :2] - np.array(can.center)
    assert (np.einsum("ij,ij->i", views[side, :2], outward) > 0).all()
