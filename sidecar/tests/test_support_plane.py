"""Finding the plane an object stands on, from the camera path and the mesh."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.finishing.support_plane import Axis, camera_centers, camera_path_axis, find_support_plane

UP = np.array([0.0, 0.0, 1.0])
AXIS = Axis(up=UP, point=np.zeros(3))


def _circle(degrees: float, count: int = 36, radius: float = 0.33, height: float = 0.2) -> np.ndarray:
    angles = np.radians(np.linspace(0.0, degrees, count))
    return np.column_stack((radius * np.cos(angles), radius * np.sin(angles), np.full(count, height)))


def _tilt(points: np.ndarray, degrees: float) -> np.ndarray:
    a = np.radians(degrees)
    rot = np.array([[1.0, 0.0, 0.0], [0.0, np.cos(a), -np.sin(a)], [0.0, np.sin(a), np.cos(a)]])
    return points @ rot.T


def _plate(count: int, radius: float, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    """Points on a disc at z = 0 (a voxel's worth of noise), facing up."""
    r = radius * np.sqrt(rng.uniform(0, 1, count))
    a = rng.uniform(0, 2 * np.pi, count)
    points = np.column_stack((r * np.cos(a), r * np.sin(a), rng.normal(0, 0.0007, count)))
    return points, np.tile(UP, (count, 1))


def _box_surface(
    size: tuple[float, float, float], count: int, rng: np.random.Generator
) -> tuple[np.ndarray, np.ndarray]:
    """Points and normals on the sides and top of a box standing on z = 0
    (its base unseen)."""
    sx, sy, sz = size
    faces = [
        (sx * sy, UP, lambda u, v: np.column_stack(((u - 0.5) * sx, (v - 0.5) * sy, np.full_like(u, sz)))),
        (sx * sz, (0, 1, 0), lambda u, v: np.column_stack(((u - 0.5) * sx, np.full_like(u, sy / 2), v * sz))),
        (sx * sz, (0, -1, 0), lambda u, v: np.column_stack(((u - 0.5) * sx, np.full_like(u, -sy / 2), v * sz))),
        (sy * sz, (1, 0, 0), lambda u, v: np.column_stack((np.full_like(u, sx / 2), (u - 0.5) * sy, v * sz))),
        (sy * sz, (-1, 0, 0), lambda u, v: np.column_stack((np.full_like(u, -sx / 2), (u - 0.5) * sy, v * sz))),
    ]
    total = sum(area for area, _, _ in faces)
    points, normals = [], []
    for area, normal, make in faces:
        n = int(count * area / total)
        points.append(make(rng.uniform(0, 1, n), rng.uniform(0, 1, n)))
        normals.append(np.tile(np.asarray(normal, dtype=float), (n, 1)))
    return np.vstack(points), np.vstack(normals)


def _join(*parts: tuple[np.ndarray, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    return np.vstack([p for p, _ in parts]), np.vstack([n for _, n in parts])


def test_a_circle_of_cameras_gives_the_axis_pointing_to_their_side():
    axis = camera_path_axis(_circle(360), target=np.array([0.0, 0.0, 0.05]))
    assert axis.up == pytest.approx(UP, abs=1e-9)
    assert axis.radius == pytest.approx(0.33)
    assert axis.distance(np.array([[0.0, 0.0, -1.0], [0.1, 0.0, 0.3]])) == pytest.approx([0.0, 0.1], abs=1e-9)
    # Seen from above the cameras, the same circle's "up" points down.
    assert camera_path_axis(_circle(360), target=np.array([0.0, 0.0, 0.5])).up == pytest.approx(-UP, abs=1e-9)
    # A third of a circle, tilted: the axis still goes through the center.
    tilted = camera_path_axis(_tilt(_circle(120), 20.0), target=_tilt(np.array([[0.0, 0.0, 0.05]]), 20.0)[0])
    assert tilted.up == pytest.approx(_tilt(UP[None], 20.0)[0], abs=1e-9)
    assert tilted.distance(np.zeros((1, 3)))[0] == pytest.approx(0.0, abs=1e-9)


@pytest.mark.parametrize(
    "centers",
    [
        _circle(45),  # too short an arc to be a circle
        np.column_stack((np.linspace(-0.2, 0.2, 20), np.zeros(20), np.full(20, 0.2))),  # a line
        _circle(360, height=0.05),  # level with the object
        _circle(360, count=5),  # too few frames
    ],
    ids=["short-arc", "line", "level", "few"],
)
def test_no_axis_from_a_path_that_does_not_circle_above(centers):
    assert camera_path_axis(centers, target=np.array([0.0, 0.0, 0.05])) is None


def test_camera_centers_invert_the_poses():
    cfw = np.eye(4)
    cfw[:3, :3] = [[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]
    cfw[:3, 3] = [0.1, 0.2, 0.3]
    center = camera_centers([cfw])[0]
    assert cfw[:3, :3] @ center + cfw[:3, 3] == pytest.approx(np.zeros(3), abs=1e-12)


def test_a_fused_plate_under_a_box_is_found():
    rng = np.random.default_rng(0)
    vertices, normals = _join(_plate(6000, 0.16, rng), _box_surface((0.06, 0.06, 0.08), 4000, rng))
    plane = find_support_plane(vertices, normals, AXIS)
    assert plane is not None
    assert plane.offset == pytest.approx(0.0, abs=0.001)
    assert plane.normal == pytest.approx(UP, abs=0.01)
    assert plane.support_fraction > 0.5


def test_an_object_with_no_plate_under_it_has_no_support():
    # A box's top and a book's broad top are flat, but their sides lie below;
    # the bottom band of the sides has nothing below, but faces sideways.
    rng = np.random.default_rng(1)
    for size in ((0.06, 0.06, 0.08), (0.15, 0.11, 0.025)):
        assert find_support_plane(*_box_surface(size, 6000, rng), AXIS) is None


def test_the_plate_normal_is_refined_from_a_rough_axis():
    rng = np.random.default_rng(2)
    vertices, normals = _join(_plate(6000, 0.16, rng), _box_surface((0.06, 0.06, 0.08), 3000, rng))
    vertices, normals = _tilt(vertices, 4.0), _tilt(normals, 4.0)
    plane = find_support_plane(vertices, normals, AXIS)  # the axis estimate is 4 degrees off
    true_normal = _tilt(UP[None], 4.0)[0]
    assert np.degrees(np.arccos(plane.normal @ true_normal)) < 0.5
    assert np.abs(plane.height(_tilt(_plate(100, 0.16, rng)[0], 4.0))).max() < 0.004


def test_a_little_noise_below_the_plate_is_tolerated():
    rng = np.random.default_rng(3)
    noise = np.column_stack((rng.uniform(-0.1, 0.1, (150, 2)), np.full(150, -0.02)))  # under 2%
    vertices, normals = _join(
        _plate(6000, 0.16, rng), _box_surface((0.06, 0.06, 0.08), 3000, rng), (noise, np.tile(UP, (150, 1)))
    )
    plane = find_support_plane(vertices, normals, AXIS)
    assert plane is not None and plane.offset == pytest.approx(0.0, abs=0.001)


def test_a_warped_plate_with_a_drooping_rim_is_found_and_its_top_reported():
    # Model depth fuses a board as a wavy sheet several millimeters thick
    # whose rim bends down below it.
    rng = np.random.default_rng(5)
    plate, plate_normals = _plate(8000, 0.16, rng)
    radius = np.hypot(plate[:, 0], plate[:, 1])
    plate[:, 2] = 0.003 * np.sin(plate[:, 0] * 40.0) + rng.normal(0, 0.0015, len(plate))
    plate[:, 2] -= np.clip(radius - 0.13, 0.0, None) * 0.6  # 18 mm down at the rim
    vertices, normals = _join((plate, plate_normals), _box_surface((0.06, 0.06, 0.08), 3000, rng))
    plane = find_support_plane(vertices, normals, AXIS)
    # The droop's start pulls the fit down a little; what matters is that the
    # cut above the layer's top clears the whole sheet.
    assert plane is not None and abs(plane.offset) < 0.005
    assert 0.003 < plane.top < 0.012
    from monocle_sidecar.finishing.plate_cut import CUT_MARGIN_M

    assert (plane.height(plate) < plane.top + CUT_MARGIN_M).mean() > 0.97


def test_a_flat_top_over_its_own_walls_is_not_a_support_even_on_a_plate():
    # On a clean plate the plate wins; the box top, with the box under it,
    # never qualifies.
    rng = np.random.default_rng(6)
    vertices, normals = _join(_plate(3000, 0.16, rng), _box_surface((0.15, 0.11, 0.025), 9000, rng))
    plane = find_support_plane(vertices, normals, AXIS)
    assert plane is not None and abs(plane.offset) < 0.001


def test_a_plate_on_a_table_is_the_support_not_the_table():
    # Both qualify; the object stands on the higher one, and cutting there
    # takes the table too.
    rng = np.random.default_rng(7)
    table, table_normals = _plate(6000, 0.3, rng)
    table[:, 2] -= 0.01
    table_normals = table_normals[np.hypot(table[:, 0], table[:, 1]) > 0.17]
    table = table[np.hypot(table[:, 0], table[:, 1]) > 0.17]
    vertices, normals = _join(
        (table, table_normals), _plate(3000, 0.16, rng), _box_surface((0.06, 0.06, 0.08), 3000, rng)
    )
    plane = find_support_plane(vertices, normals, AXIS)
    assert plane is not None and abs(plane.offset) < 0.001
