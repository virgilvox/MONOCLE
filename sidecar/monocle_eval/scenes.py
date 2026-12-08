"""Synthetic scan scenes: the objects, the room, and the capture paths.

Units are meters. The world frame is right-handed with z up. The object stands
on a turntable plate whose top face is z = 0, centered on the origin; the table
top sits just below the plate. Camera poses use the OpenCV convention (x right,
y down, z forward), the one the pose and fusion code use.

This module is data and small geometry builders only. Rendering lives in
``render.py``.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np

# Thickness of the turntable plate. Its top is z = 0, so it spans [-PLATE_H, 0].
PLATE_HEIGHT = 0.01
PLATE_RADIUS = 0.10
# A plate carrying a printed board is larger, so the board shows around the object.
BOARD_PLATE_RADIUS = 0.16
TABLE_SIZE = 1.6
# The wall stands behind the object as seen from the turntable camera.
WALL_Y = 0.6


@dataclass(frozen=True)
class CaptureSpec:
    """How the scan is captured.

    Attributes:
        mode: ``orbit`` moves the camera around a still object; ``turntable``
            keeps the camera still and turns the object (and its plate) in front
            of a still room, which is what most desktop webcam users do.
        frames: number of keyframes, evenly spaced over ``sweep_deg``.
        sweep_deg: total rotation covered by the capture.
        radius: horizontal camera distance from the turntable axis.
        elevation_deg: camera elevation above the plate plane.
        target_height: height on the axis the camera looks at.
        width, height, fx: image size and focal length in pixels (square pixels,
            principal point at the image center).
        room: render the table and wall. Without them the background is empty.
        masked: paint everything outside the true object mask black, the
            "perfect segmentation" upper bound for an object-masked tracker.
        plate: ``plain`` or ``charuco`` (a ChArUco board printed on the plate).
    """

    mode: str
    frames: int = 36
    sweep_deg: float = 360.0
    radius: float = 0.33
    elevation_deg: float = 25.0
    target_height: float = 0.05
    width: int = 640
    height: int = 480
    fx: float = 520.0
    room: bool = True
    masked: bool = False
    plate: str = "plain"

    def intrinsics(self) -> dict[str, float]:
        return {
            "fx": self.fx,
            "fy": self.fx,
            "cx": self.width / 2.0,
            "cy": self.height / 2.0,
            "width": float(self.width),
            "height": float(self.height),
        }


@dataclass(frozen=True)
class FixtureSpec:
    """One named fixture: an object captured a particular way."""

    name: str
    object_name: str
    capture: CaptureSpec
    seed: int = 0
    notes: str = ""


@dataclass
class SceneGeometry:
    """A mesh to ray-cast plus how to texture it.

    ``moves_with_object`` meshes are given in the object frame and follow the
    turntable; the rest are static in the world frame.
    """

    name: str
    mesh: Any
    texture: str
    moves_with_object: bool
    is_object: bool = False
    extra: dict = field(default_factory=dict)


# --------------------------------------------------------------------------
# Objects. Each builder returns an Open3D TriangleMesh in the object frame with
# its base at z = 0 and its footprint centered on the axis.


def _o3d() -> Any:
    import open3d as o3d

    return o3d


def _seat(mesh: Any) -> Any:
    """Center the footprint on the axis and put the lowest point at z = 0."""
    vertices = np.asarray(mesh.vertices)
    lo, hi = vertices.min(axis=0), vertices.max(axis=0)
    mesh.translate((-(lo[0] + hi[0]) / 2.0, -(lo[1] + hi[1]) / 2.0, -lo[2]))
    mesh.compute_triangle_normals()
    mesh.compute_vertex_normals()
    return mesh


def _box(dx: float, dy: float, dz: float) -> Any:
    o3d = _o3d()
    mesh = o3d.geometry.TriangleMesh.create_box(dx, dy, dz)
    return _seat(mesh.subdivide_midpoint(2))


def make_box() -> Any:
    """A 10 x 8 x 12 cm carton: flat faces and sharp edges."""
    return _box(0.10, 0.08, 0.12)


def make_book() -> Any:
    """A 15 x 11 x 2.5 cm slab: low and flat, little vertical parallax."""
    return _box(0.15, 0.11, 0.025)


def make_mug() -> Any:
    """A 4 cm radius, 10 cm tall cylinder with a handle that breaks its symmetry."""
    o3d = _o3d()
    body = o3d.geometry.TriangleMesh.create_cylinder(radius=0.04, height=0.10, resolution=64, split=8)
    body.translate((0.0, 0.0, 0.05))
    handle = o3d.geometry.TriangleMesh.create_torus(
        torus_radius=0.025, tube_radius=0.007, radial_resolution=48, tubular_resolution=16
    )
    # The torus lies in the xy plane; stand it up in the xz plane beside the body.
    rotation = handle.get_rotation_matrix_from_xyz((np.pi / 2.0, 0.0, 0.0))
    handle.rotate(rotation, center=(0.0, 0.0, 0.0))
    handle.translate((0.052, 0.0, 0.05))
    return _seat(body + handle)


def make_blob() -> Any:
    """An organic, figurine-like lump: a sphere with low-frequency bumps."""
    o3d = _o3d()
    mesh = o3d.geometry.TriangleMesh.create_sphere(radius=1.0, resolution=48)
    vertices = np.asarray(mesh.vertices)
    azimuth = np.arctan2(vertices[:, 1], vertices[:, 0])
    polar = np.arccos(np.clip(vertices[:, 2], -1.0, 1.0))
    bumps = 1.0 + 0.18 * np.sin(3.0 * azimuth) * np.sin(2.0 * polar) + 0.08 * np.cos(5.0 * polar)
    scaled = vertices * bumps[:, None] * np.array([0.05, 0.045, 0.065])
    mesh.vertices = o3d.utility.Vector3dVector(scaled)
    return _seat(mesh)


OBJECTS = {
    "box": make_box,
    "book": make_book,
    "mug": make_mug,
    "blob": make_blob,
}


def make_object(name: str) -> Any:
    try:
        return OBJECTS[name]()
    except KeyError:
        raise KeyError(f"unknown object {name!r}; choose from {sorted(OBJECTS)}") from None


# --------------------------------------------------------------------------
# The room and the plate.


def make_plate(radius: float = PLATE_RADIUS) -> Any:
    o3d = _o3d()
    plate = o3d.geometry.TriangleMesh.create_cylinder(
        radius=radius, height=PLATE_HEIGHT, resolution=96, split=1
    )
    plate.translate((0.0, 0.0, -PLATE_HEIGHT / 2.0))
    plate.compute_triangle_normals()
    return plate


def make_table() -> Any:
    o3d = _o3d()
    table = o3d.geometry.TriangleMesh.create_box(TABLE_SIZE, TABLE_SIZE, 0.03)
    table.translate((-TABLE_SIZE / 2.0, -TABLE_SIZE / 2.0, -PLATE_HEIGHT - 0.03))
    table.compute_triangle_normals()
    return table


def make_wall() -> Any:
    o3d = _o3d()
    wall = o3d.geometry.TriangleMesh.create_box(TABLE_SIZE, 0.02, 1.0)
    wall.translate((-TABLE_SIZE / 2.0, WALL_Y, -PLATE_HEIGHT))
    wall.compute_triangle_normals()
    return wall


def build_scene(object_name: str, capture: CaptureSpec) -> list[SceneGeometry]:
    """Every mesh in the scene, object first."""
    parts = [
        SceneGeometry("object", make_object(object_name), "object", True, is_object=True),
        SceneGeometry(
            "plate",
            make_plate(BOARD_PLATE_RADIUS if capture.plate == "charuco" else PLATE_RADIUS),
            "charuco" if capture.plate == "charuco" else "plate",
            # On an orbit nothing moves; the plate is just part of the still set.
            moves_with_object=capture.mode == "turntable",
        ),
    ]
    if capture.room:
        parts.append(SceneGeometry("table", make_table(), "wood", False))
        parts.append(SceneGeometry("wall", make_wall(), "wall", False))
    return parts


# --------------------------------------------------------------------------
# Capture paths.


def look_at(eye: np.ndarray, target: np.ndarray, up=(0.0, 0.0, 1.0)) -> np.ndarray:
    """Camera-from-world 4x4 (OpenCV axes) for a camera at ``eye`` facing ``target``."""
    eye = np.asarray(eye, dtype=np.float64)
    forward = np.asarray(target, dtype=np.float64) - eye
    forward /= np.linalg.norm(forward)
    right = np.cross(forward, np.asarray(up, dtype=np.float64))
    right /= np.linalg.norm(right)
    down = np.cross(forward, right)
    world_from_camera = np.column_stack((right, down, forward))
    camera_from_world = np.eye(4)
    camera_from_world[:3, :3] = world_from_camera.T
    camera_from_world[:3, 3] = -world_from_camera.T @ eye
    return camera_from_world


def rotation_z(angle_rad: float) -> np.ndarray:
    c, s = np.cos(angle_rad), np.sin(angle_rad)
    transform = np.eye(4)
    transform[:2, :2] = [[c, -s], [s, c]]
    return transform


def _camera_eye(capture: CaptureSpec, azimuth_rad: float) -> np.ndarray:
    elevation = np.radians(capture.elevation_deg)
    horizontal = capture.radius
    return np.array(
        [
            horizontal * np.cos(azimuth_rad),
            horizontal * np.sin(azimuth_rad),
            capture.target_height + horizontal * np.tan(elevation),
        ]
    )


def capture_path(capture: CaptureSpec) -> list[tuple[np.ndarray, np.ndarray]]:
    """Per frame: (camera_from_world, world_from_object).

    On an orbit the object is fixed and the camera circles it. On a turntable the
    camera is fixed (looking toward the wall) and the object turns about z.
    """
    target = np.array([0.0, 0.0, capture.target_height])
    steps = np.radians(capture.sweep_deg) * np.arange(capture.frames) / capture.frames
    # The turntable camera faces +y, toward the wall.
    still_azimuth = -np.pi / 2.0
    path = []
    for step in steps:
        if capture.mode == "orbit":
            eye = _camera_eye(capture, still_azimuth + step)
            path.append((look_at(eye, target), np.eye(4)))
        elif capture.mode == "turntable":
            eye = _camera_eye(capture, still_azimuth)
            path.append((look_at(eye, target), rotation_z(step)))
        else:
            raise ValueError(f"unknown capture mode {capture.mode!r}")
    return path


# --------------------------------------------------------------------------
# The fixture set the baseline runs.


def _variants(object_name: str) -> list[FixtureSpec]:
    return [
        FixtureSpec(
            f"orbit-{object_name}",
            object_name,
            CaptureSpec("orbit"),
            notes="camera circles a still object in a room",
        ),
        FixtureSpec(
            f"turntable-{object_name}",
            object_name,
            CaptureSpec("turntable"),
            notes="still camera, object turns on a plate, still room behind",
        ),
        FixtureSpec(
            f"turntable-masked-{object_name}",
            object_name,
            CaptureSpec("turntable", masked=True),
            notes="as turntable, everything but the object blacked out (perfect mask)",
        ),
        FixtureSpec(
            f"turntable-charuco-{object_name}",
            object_name,
            CaptureSpec("turntable", plate="charuco"),
            notes="as turntable, with a ChArUco board printed on the plate",
        ),
    ]


BASELINE_FIXTURES: list[FixtureSpec] = [
    spec for name in ("box", "mug", "blob", "book") for spec in _variants(name)
]


def fixture_spec(name: str) -> FixtureSpec:
    for spec in BASELINE_FIXTURES:
        if spec.name == name:
            return spec
    raise KeyError(f"unknown fixture {name!r}")
