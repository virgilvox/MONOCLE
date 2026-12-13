"""A surface fused in the app (the depth camera on the turntable, or held in
the hand) goes through the walk recipe's finish and export without frames:
pipelines/given_mesh.py and given_records.py."""

from __future__ import annotations

import json
import struct
from pathlib import Path

import numpy as np
import pytest

from monocle_sidecar.backends.base import BackendConfig
from monocle_sidecar.errors import InvalidParams
from monocle_sidecar.pipelines.given_mesh import FUSED_MESH_FILE, GivenMeshFusion, has_given_mesh
from monocle_sidecar.pipelines.given_records import (
    HANDHELD_RECORD_FILE,
    TURNTABLE_RECORD_FILE,
    read_given_record,
    record_path,
)
from monocle_sidecar.pipelines.scan_engine import engine_kind


def _rotation_y(degrees: float) -> np.ndarray:
    a = np.radians(degrees)
    pose = np.eye(4)
    pose[0, 0], pose[0, 2], pose[2, 0], pose[2, 2] = np.cos(a), np.sin(a), -np.sin(a), np.cos(a)
    return pose


def _record(stops: list[dict] | None = None) -> dict:
    return {
        "version": 1,
        "axis": {"axis": [0, -1, 0], "point": [0, 0.1, 0.7], "direction": 1},
        "crop": {"radius": 0.1, "minHeight": 0.004, "maxHeight": 0.2},
        "grid": {"origin": [-0.1, -0.1, 0.6], "voxelSize": 0.0015, "dims": [134, 134, 134]},
        "engine": "gpu",
        "framesPerStop": 5,
        "stops": stops
        if stops is not None
        else [
            {"degrees": d, "frames": [d, d + 1], "valid": 0.4, "fused": True, "pose": _rotation_y(d).tolist()}
            for d in (0, 90, 180, 270)
        ],
    }


def _handheld(preset: str = "object", poses: list | None = None) -> dict:
    """A hand-held record: the camera steps along x, one frame lost."""
    if poses is None:
        poses = []
        for step in range(10):
            pose = np.eye(4)
            pose[0, 3] = 0.01 * step
            poses.append(pose.tolist())
        poses[4] = None
    return {
        "version": 1,
        "preset": preset,
        "grid": {"origin": [-0.4, -0.4, 0.4], "voxelSize": 0.003, "dims": [256, 256, 256]},
        "truncation": 0.015,
        "camera": {"fx": 570, "fy": 570, "cx": 320, "cy": 240, "width": 640, "height": 480},
        "depth": {"scale": 0.001, "minDepth": 0.3, "maxDepth": 2, "edges": None},
        "engine": "gpu",
        "skipped": 0,
        "frames": [
            {
                "frame": 100 + index,
                "hostTime": 1000 + index / 30,
                "status": "good" if pose is not None else "failed",
                "fused": pose is not None,
                "relocalised": False,
                "pose": pose,
            }
            for index, pose in enumerate(poses)
        ],
    }


def _ply(vertices: np.ndarray, faces: np.ndarray) -> bytes:
    """Binary PLY as the app's encodePly writes it."""
    header = (
        "ply\nformat binary_little_endian 1.0\n"
        f"element vertex {len(vertices)}\nproperty float x\nproperty float y\nproperty float z\n"
        f"element face {len(faces)}\nproperty list uchar int vertex_indices\nend_header\n"
    ).encode()
    body = vertices.astype("<f4").tobytes()
    body += b"".join(struct.pack("<B3i", 3, *face) for face in faces)
    return header + body


def _sphere(center=(0.0, 0.05, 0.7), radius=0.03) -> tuple[np.ndarray, np.ndarray]:
    o3d = pytest.importorskip("open3d")
    mesh = o3d.geometry.TriangleMesh.create_sphere(radius=radius, resolution=24)
    mesh.translate(center)
    return np.asarray(mesh.vertices), np.asarray(mesh.triangles)


def _stage(folder: Path, vertices: np.ndarray, faces: np.ndarray, record: dict | None = None) -> None:
    (folder / FUSED_MESH_FILE).write_bytes(_ply(vertices, faces))
    (folder / TURNTABLE_RECORD_FILE).write_text(json.dumps(record or _record()), encoding="utf-8")


def test_a_staged_mesh_is_finished_as_it_is(tmp_path):
    assert not has_given_mesh(tmp_path)
    (tmp_path / FUSED_MESH_FILE).write_bytes(b"ply\n")
    assert has_given_mesh(tmp_path)
    # It wins over the other engines, whatever the capture holds besides.
    assert engine_kind("object", tmp_path) == "given-mesh"


def test_the_record_must_carry_a_pose_for_every_stop(tmp_path):
    with pytest.raises(InvalidParams, match="no record beside it"):
        read_given_record(tmp_path)
    path = tmp_path / TURNTABLE_RECORD_FILE
    path.write_text("{", encoding="utf-8")
    with pytest.raises(InvalidParams, match="cannot be read"):
        read_given_record(tmp_path)
    path.write_text(json.dumps({**_record(), "version": 2}), encoding="utf-8")
    with pytest.raises(InvalidParams, match="version 1"):
        read_given_record(tmp_path)
    path.write_text(json.dumps(_record(stops=[])), encoding="utf-8")
    with pytest.raises(InvalidParams, match="no stops"):
        read_given_record(tmp_path)
    bad = _record()
    bad["stops"][1]["pose"] = [[1, 0], [0, 1]]
    path.write_text(json.dumps(bad), encoding="utf-8")
    with pytest.raises(InvalidParams, match="4x4 pose"):
        read_given_record(tmp_path)


def test_each_stop_is_placed_at_the_inverse_of_its_recorded_pose(tmp_path):
    stops = _record()["stops"]
    stops[2]["valid"] = 0.01
    (tmp_path / TURNTABLE_RECORD_FILE).write_text(json.dumps(_record(stops)), encoding="utf-8")
    engine = GivenMeshFusion(tmp_path)
    placed = engine.placed_poses
    assert sorted(placed) == [0, 1, 2, 3]
    for index, stop in enumerate(stops):
        assert np.allclose(placed[index] @ np.asarray(stop["pose"]), np.eye(4))
    assert engine.isolated
    assert engine.warnings == ["dim-stops"]


def test_a_turntable_record_knows_which_way_is_up(tmp_path):
    record = _record()
    record["axis"]["axis"] = [0, -0.8, -0.6]
    (tmp_path / TURNTABLE_RECORD_FILE).write_text(json.dumps(record), encoding="utf-8")
    assert np.allclose(GivenMeshFusion(tmp_path).up, [0, -0.8, -0.6])
    record["axis"]["axis"] = [0, 0, 0]
    (tmp_path / TURNTABLE_RECORD_FILE).write_text(json.dumps(record), encoding="utf-8")
    with pytest.raises(InvalidParams, match="axis"):
        GivenMeshFusion(tmp_path)


def test_a_handheld_record_leaves_up_to_finishing(tmp_path):
    (tmp_path / HANDHELD_RECORD_FILE).write_text(json.dumps(_handheld()), encoding="utf-8")
    assert GivenMeshFusion(tmp_path).up is None


def test_a_tilted_turntable_scan_is_exported_standing_up(tmp_path):
    o3d = pytest.importorskip("open3d")
    from monocle_sidecar.finishing.level import level_rotation
    from monocle_sidecar.pipelines.walk import run_walk_recipe

    # A 2 cm by 8 cm post on the platter, seen by a camera looking down 37
    # degrees: in the camera's frame the post leans along the axis.
    up = np.array([0.0, -0.8, -0.6])
    # Subdivided so smoothing has vertices to work on rather than corners to round off.
    post = o3d.geometry.TriangleMesh.create_box(0.02, 0.08, 0.02).subdivide_midpoint(4)
    post.translate((-0.01, -0.08, -0.01))  # standing along -y, base at the origin
    post.rotate(level_rotation(up).T, center=(0, 0, 0))
    post.translate((0.0, 0.05, 0.7))
    frames = tmp_path / "frames"
    frames.mkdir()
    record = _record()
    record["axis"]["axis"] = up.tolist()
    _stage(frames, np.asarray(post.vertices), np.asarray(post.triangles), record)
    result = run_walk_recipe(
        [], frames, tmp_path / "out", "balanced", False, lambda *_: None, lambda: False, motion="object"
    )
    mesh = o3d.io.read_triangle_mesh(result["meshPath"])
    extent = np.ptp(np.asarray(mesh.vertices), axis=0)
    # Exported in millimetres with y up: the post's 80 mm is its height.
    assert extent[1] == pytest.approx(80.0, abs=1.0)
    assert extent[0] == pytest.approx(20.0, abs=1.0)


def test_the_walk_recipe_finishes_and_exports_the_staged_surface(tmp_path):
    pytest.importorskip("open3d")
    from monocle_sidecar.backends.walkaround import WalkaroundBackend

    frames = tmp_path / "frames"
    out = tmp_path / "out"
    frames.mkdir()
    vertices, faces = _sphere()
    _stage(frames, vertices, faces)
    config = BackendConfig(
        id="depth-anything-v2-walk",
        label="walk",
        module="monocle_sidecar.backends.walkaround:WalkaroundBackend",
        license="Apache-2.0",
        commercial_use=True,
        mono=True,
        multiview=True,
        device="cpu",
        dtype="fp16",
    )
    result = WalkaroundBackend(config).reconstruct(
        {
            "framesDir": str(frames),
            "outputDir": str(out),
            "cacheDir": str(tmp_path / "cache"),
            "motion": "object",
            "quality": "balanced",
        },
        lambda *_: None,
        lambda: False,
    )
    assert result["triangleCount"] > 100
    import open3d as o3d

    mesh = o3d.io.read_triangle_mesh(result["meshPath"])
    extent = np.ptp(np.asarray(mesh.vertices), axis=0)
    # A 6 cm sphere stays a 6 cm sphere (exports are in millimetres):
    # finishing neither cut nor rescaled it.
    assert np.allclose(extent, 60.0, atol=6.0)


def test_an_empty_staged_surface_says_where_to_look(tmp_path):
    pytest.importorskip("open3d")
    from monocle_sidecar.errors import EmptyResult

    _stage(tmp_path, np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int64))
    with pytest.raises(EmptyResult, match="no surface over the platform"):
        GivenMeshFusion(tmp_path).finish()


def test_a_handheld_record_places_every_tracked_frame(tmp_path):
    record = _handheld()
    (tmp_path / HANDHELD_RECORD_FILE).write_text(json.dumps(record), encoding="utf-8")
    engine = GivenMeshFusion(tmp_path)
    placed = engine.placed_poses
    # The lost frame has no pose and is left out; the rest keep their places.
    assert sorted(placed) == [0, 1, 2, 3, 5, 6, 7, 8, 9]
    for index in placed:
        assert np.allclose(placed[index] @ np.asarray(record["frames"][index]["pose"]), np.eye(4))
    # An object stands on something finishing cuts away.
    assert not engine.isolated
    # One frame in ten is not worth a warning.
    assert engine.warnings == []


def test_a_frame_placed_but_not_fused_does_not_steer_the_crop(tmp_path):
    record = _handheld()
    # Relocalised and still settling: it has a pose but was not fused.
    record["frames"][4] = {**record["frames"][1], "fused": False, "relocalised": True}
    (tmp_path / HANDHELD_RECORD_FILE).write_text(json.dumps(record), encoding="utf-8")
    engine = GivenMeshFusion(tmp_path)
    assert 4 not in engine.placed_poses
    # It was tracked, so it does not count towards losing the camera.
    assert engine.warnings == []


def test_a_room_is_kept_whole_and_lost_tracking_is_reported(tmp_path):
    poses = [np.eye(4).tolist()] * 4 + [None] * 6
    (tmp_path / HANDHELD_RECORD_FILE).write_text(json.dumps(_handheld("room", poses)), encoding="utf-8")
    engine = GivenMeshFusion(tmp_path)
    assert engine.isolated
    assert engine.warnings == ["tracking-lost"]


def test_a_handheld_record_is_checked(tmp_path):
    path = tmp_path / HANDHELD_RECORD_FILE
    path.write_text(json.dumps({**_handheld(), "preset": "car"}), encoding="utf-8")
    with pytest.raises(InvalidParams, match="no scan preset"):
        read_given_record(tmp_path)
    path.write_text(json.dumps({**_handheld(), "frames": []}), encoding="utf-8")
    with pytest.raises(InvalidParams, match="no frames"):
        read_given_record(tmp_path)
    path.write_text(json.dumps(_handheld(poses=[None, None])), encoding="utf-8")
    with pytest.raises(InvalidParams, match="places no frame"):
        read_given_record(tmp_path)
    bad = _handheld()
    bad["frames"][2]["pose"] = [[1, 0, 0], [0, 1, 0]]
    path.write_text(json.dumps(bad), encoding="utf-8")
    with pytest.raises(InvalidParams, match="not 4x4"):
        read_given_record(tmp_path)


def test_the_newer_record_wins_when_both_are_there(tmp_path):
    import os

    turntable = tmp_path / TURNTABLE_RECORD_FILE
    handheld = tmp_path / HANDHELD_RECORD_FILE
    turntable.write_text(json.dumps(_record()), encoding="utf-8")
    handheld.write_text(json.dumps(_handheld()), encoding="utf-8")
    os.utime(turntable, ns=(1_000_000_000, 1_000_000_000))
    assert record_path(tmp_path) == handheld
    os.utime(handheld, ns=(500_000_000, 500_000_000))
    assert record_path(tmp_path) == turntable


def test_an_empty_handheld_surface_says_how_to_scan(tmp_path):
    pytest.importorskip("open3d")
    from monocle_sidecar.errors import EmptyResult

    (tmp_path / FUSED_MESH_FILE).write_bytes(_ply(np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int64)))
    (tmp_path / HANDHELD_RECORD_FILE).write_text(json.dumps(_handheld()), encoding="utf-8")
    with pytest.raises(EmptyResult, match="hand-held scan fused no surface"):
        GivenMeshFusion(tmp_path).finish()
