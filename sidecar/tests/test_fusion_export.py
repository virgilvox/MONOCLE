"""Tests for the write_all export matrix and the shared mesh cleanup.

The write_all tests run on the pure-numpy floor: they force the optional libs
(Open3D, trimesh, lib3mf) to look absent so only the stdlib STL + PLY writers are
exercised, which is the guaranteed-present path. clean_mesh needs Open3D and is
skipped when it is not installed.
"""

from __future__ import annotations

import struct
import sys
from pathlib import Path

import pytest

from monocle_sidecar.outputs import export


def _square(np):
    """A unit square (two triangles) with distinct per-vertex colors."""
    vertices = np.array(
        [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
        dtype=np.float64,
    )
    faces = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int64)
    colors = np.array(
        [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]], dtype=np.uint8
    )
    return vertices, faces, colors


def _force_libs_absent(monkeypatch) -> None:
    """Make the optional exporters see their libraries as missing."""
    for name in ("open3d", "trimesh", "lib3mf"):
        monkeypatch.setitem(sys.modules, name, None)


def test_stl_is_millimeters_and_reports_printed_size(monkeypatch, tmp_path: Path) -> None:
    np = pytest.importorskip("numpy")
    _force_libs_absent(monkeypatch)
    # A 0.1 m square: in raw meters a slicer would read it as 0.1 mm (1000x small).
    vertices = np.array(
        [[0.0, 0.0, 0.0], [0.1, 0.0, 0.0], [0.1, 0.1, 0.0], [0.0, 0.1, 0.0]],
        dtype=np.float64,
    )
    faces = np.array([[0, 1, 2], [0, 2, 3]], dtype=np.int64)

    result = export.write_all(tmp_path, "scan", vertices, faces)

    # The STL is scaled to millimeters so the print is a sensible size.
    data = Path(result["meshPath"]).read_bytes()
    x0, _, _ = struct.unpack_from("<3f", data, 84 + 12)  # first vertex of first triangle
    xs = [struct.unpack_from("<3f", data, 84 + 12 + 12 * v)[0] for v in range(3)]
    assert max(xs) == pytest.approx(100.0)  # 0.1 m -> 100 mm

    # The reported printed size is in millimeters and matches.
    box = result["boundingBoxMm"]
    assert box["x"] == pytest.approx(100.0)
    assert box["y"] == pytest.approx(100.0)
    assert box["z"] == pytest.approx(0.0)


def test_write_all_numpy_path_writes_stl_and_colored_ply(monkeypatch, tmp_path: Path) -> None:
    np = pytest.importorskip("numpy")
    _force_libs_absent(monkeypatch)
    vertices, faces, colors = _square(np)

    result = export.write_all(tmp_path, "scan", vertices, faces, colors=colors)

    # STL: valid binary header with a triangle count matching the input faces.
    stl = Path(result["meshPath"])
    assert stl.exists()
    data = stl.read_bytes()
    triangle_count = struct.unpack_from("<I", data, 80)[0]
    assert triangle_count == 2
    assert len(data) == 84 + triangle_count * 50

    # PLY: the stdlib fallback carries per-vertex color.
    ply = Path(result["pointCloudPath"])
    assert ply.exists()
    text = ply.read_text(encoding="utf-8")
    assert "property uchar red" in text
    assert "255 0 0" in text

    assert result["vertexCount"] == 4
    assert result["triangleCount"] == 2
    assert result["hasColor"] is True
    # No trimesh -> no GLB -> preview falls back to the STL.
    assert result["previewPath"] == result["meshPath"]
    # STL, PLY, OBJ, and USDZ are the stdlib-only floor (no heavy deps); GLB and
    # 3MF are omitted here because trimesh and lib3mf are forced absent.
    assert set(result["artifacts"]) == {"stl", "ply", "obj", "usdz"}


def test_write_all_skips_3mf_when_lib3mf_absent(monkeypatch, caplog, tmp_path: Path) -> None:
    """With only lib3mf missing, 3MF is omitted (with a log) but nothing else is.

    lib3mf has no wheel on some platforms (arm64 Linux), so the colored 3MF must
    degrade to a logged skip while the STL/PLY, and the GLB when trimesh is
    present, are still written. trimesh ships wheels everywhere, so it is required
    here rather than skipped: this pins the "3MF is the only casualty" behavior.
    """
    np = pytest.importorskip("numpy")
    pytest.importorskip("trimesh")
    # Force only lib3mf to look absent; leave trimesh/open3d importable.
    monkeypatch.setitem(sys.modules, "lib3mf", None)
    vertices, faces, colors = _square(np)

    with caplog.at_level("INFO", logger="monocle_sidecar.outputs.export_3mf"):
        result = export.write_all(tmp_path, "scan", vertices, faces, colors=colors)

    # write_all succeeded and the STL/PLY floor plus the GLB are present.
    assert Path(result["meshPath"]).exists()
    assert Path(result["pointCloudPath"]).exists()
    assert "stl" in result["artifacts"]
    assert "ply" in result["artifacts"]
    assert "glb" in result["artifacts"]
    # The 3MF is the only casualty and it is omitted, not fatal.
    assert "threeMF" not in result["artifacts"]
    assert not (tmp_path / "scan.3mf").exists()
    # The skip is logged clearly rather than swallowed silently.
    assert any("lib3mf" in rec.message and "3MF" in rec.message for rec in caplog.records)


def test_write_all_without_color_reports_no_color(monkeypatch, tmp_path: Path) -> None:
    np = pytest.importorskip("numpy")
    _force_libs_absent(monkeypatch)
    vertices, faces, _ = _square(np)

    result = export.write_all(tmp_path, "scan", vertices, faces)

    assert result["hasColor"] is False
    assert result["previewPath"] == result["meshPath"]
    ply = Path(result["pointCloudPath"])
    assert "property uchar red" not in ply.read_text(encoding="utf-8")


def test_clean_mesh_keeps_largest_component() -> None:
    o3d = pytest.importorskip("open3d")
    from monocle_sidecar.fusion.cleanup import clean_mesh

    # A big sphere plus a tiny far-away sphere: cleanup should discard the speck.
    big = o3d.geometry.TriangleMesh.create_sphere(radius=1.0, resolution=20)
    small = o3d.geometry.TriangleMesh.create_sphere(radius=0.1, resolution=6)
    small.translate((10.0, 0.0, 0.0))
    combined = big + small
    big_triangles = len(big.triangles)

    cleaned = clean_mesh(combined, keep_largest=True)

    assert cleaned.has_vertex_normals()
    # Only the big sphere's component survives (repair may drop a few triangles).
    assert len(cleaned.triangles) <= big_triangles
    assert len(cleaned.triangles) > len(small.triangles)


def test_clean_mesh_decimates_to_budget() -> None:
    o3d = pytest.importorskip("open3d")
    from monocle_sidecar.fusion.cleanup import clean_mesh

    sphere = o3d.geometry.TriangleMesh.create_sphere(radius=1.0, resolution=40)
    target = 200
    cleaned = clean_mesh(sphere, target_triangles=target)

    # Quadric decimation lands near the budget, never far above it.
    assert len(cleaned.triangles) <= target * 1.2


def test_clean_mesh_smooths_shape_but_keeps_colours() -> None:
    o3d = pytest.importorskip("open3d")
    import numpy as np

    from monocle_sidecar.fusion.cleanup import clean_mesh

    sphere = o3d.geometry.TriangleMesh.create_sphere(radius=0.1, resolution=40)
    colours = np.zeros((len(sphere.vertices), 3))
    colours[::2] = 1.0  # a fine black and white pattern smoothing would grey out
    sphere.vertex_colors = o3d.utility.Vector3dVector(colours)
    before = np.asarray(sphere.vertices).copy()
    cleaned = clean_mesh(sphere, keep_largest=False, smooth_iterations=5)
    assert not np.allclose(np.asarray(cleaned.vertices), before)
    assert np.allclose(np.asarray(cleaned.vertex_colors), colours)


def test_decimation_keeps_measured_colours() -> None:
    o3d = pytest.importorskip("open3d")
    import numpy as np

    from monocle_sidecar.fusion.cleanup import clean_mesh

    sphere = o3d.geometry.TriangleMesh.create_sphere(radius=0.1, resolution=80)
    v = np.asarray(sphere.vertices)
    checker = (np.floor(v[:, 0] / 0.01) + np.floor(v[:, 1] / 0.01)) % 2
    sphere.vertex_colors = o3d.utility.Vector3dVector(np.repeat(checker[:, None], 3, axis=1))
    cleaned = clean_mesh(sphere, keep_largest=False, target_triangles=len(sphere.triangles) // 5)
    colours = np.asarray(cleaned.vertex_colors)
    # Every colour is one the scan measured, not a grey blend of neighbours.
    assert np.all((colours < 1e-6) | (colours > 1 - 1e-6))


def test_a_thin_bridge_does_not_cost_the_piece_beyond_it() -> None:
    o3d = pytest.importorskip("open3d")
    import numpy as np

    from monocle_sidecar.fusion.cleanup import clean_mesh

    # A big sheet and a small one sharing one edge with a third sheet, so
    # that edge is non-manifold. Repairing it first would cut the small sheet
    # loose and the piece filter would then drop it.
    vertices = np.array(
        [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [1, 0, 0.3], [1, 1, 0.3], [1.0, 0.0, -0.3], [1.0, 1.0, -0.3]],
        dtype=np.float64,
    )
    triangles = np.array([[0, 1, 2], [0, 2, 3], [1, 4, 5], [1, 5, 2], [1, 2, 6], [2, 7, 6]])
    mesh = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(vertices), o3d.utility.Vector3iVector(triangles))
    cleaned = clean_mesh(mesh, keep_largest=True)
    remaining = np.asarray(cleaned.vertices)
    # Something of each flap is still there.
    assert np.any(remaining[:, 2] > 0.2)
    assert np.any(remaining[:, 2] < -0.2)


def test_srgb_to_linear_u8_matches_the_spec() -> None:
    np = pytest.importorskip("numpy")
    from monocle_sidecar.outputs.export_glb import srgb_to_linear_u8

    out = srgb_to_linear_u8(np.array([[0, 0, 0], [255, 255, 255], [188, 188, 188]], dtype=np.uint8))
    assert out[0].tolist() == [0, 0, 0]
    assert out[1].tolist() == [255, 255, 255]
    # sRGB 188 is ~0.737, which maps to ~0.5 linear, i.e. ~128 back in uint8.
    assert 120 <= int(out[2][0]) <= 136


def test_glb_has_a_matte_material_and_linear_colours(tmp_path: Path) -> None:
    """A GLB with no material falls back to glTF's fully metallic default,
    which other viewers draw nearly black. The export must carry a matte one."""
    pytest.importorskip("trimesh")
    import json
    import struct

    from monocle_sidecar.outputs.export_glb import write_glb

    path = tmp_path / "scan.glb"
    verts = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)]
    assert write_glb(path, verts, [(0, 1, 2)], [(188, 188, 188)] * 3)
    data = path.read_bytes()
    total = struct.unpack_from("<I", data, 8)[0]
    assert total == len(data)
    length = struct.unpack_from("<I", data, 12)[0]
    assert length % 4 == 0
    doc = json.loads(data[20 : 20 + length])
    primitive = doc["meshes"][0]["primitives"][0]
    material = doc["materials"][primitive["material"]]
    assert material["pbrMetallicRoughness"]["metallicFactor"] == 0.0
    assert material["doubleSided"] is True
    assert "COLOR_0" in primitive["attributes"]

    # Read COLOR_0 from the binary chunk: sRGB 188 is stored linear, about 128.
    accessor = doc["accessors"][primitive["attributes"]["COLOR_0"]]
    view = doc["bufferViews"][accessor["bufferView"]]
    binary = data[20 + length + 8 :]
    start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    assert accessor["componentType"] == 5121 and accessor["normalized"] is True
    assert 120 <= binary[start] <= 136


def test_matte_material_leaves_a_material_alone() -> None:
    import json
    import struct

    from monocle_sidecar.outputs.export_glb import with_matte_material

    doc = json.dumps({"asset": {"version": "2.0"}, "meshes": [{"primitives": [{"attributes": {}, "material": 0}]}],
                      "materials": [{"name": "own"}]}).encode()
    doc += b" " * (-len(doc) % 4)
    glb = struct.pack("<III", 0x46546C67, 2, 20 + len(doc)) + struct.pack("<II", len(doc), 0x4E4F534A) + doc
    assert with_matte_material(glb) == glb


def test_matte_material_rejects_other_files() -> None:
    from monocle_sidecar.outputs.export_glb import with_matte_material

    with pytest.raises(ValueError):
        with_matte_material(b"\x00" * 32)


def test_colored_3mf_is_written_and_reads_back(tmp_path: Path) -> None:
    """With lib3mf present the colored 3MF must actually be produced. It used to
    fail silently: per-triangle colors without the object-level property the 3MF
    spec requires, which lib3mf 2.5 rejects at write time."""
    lib3mf = pytest.importorskip("lib3mf")
    from monocle_sidecar.outputs.export import write_all

    vertices = [(0.0, 0.0, 0.0), (0.01, 0.0, 0.0), (0.0, 0.01, 0.0), (0.0, 0.0, 0.01)]
    triangles = [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)]
    colors = [(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0)]
    result = write_all(tmp_path, "tetra", vertices, triangles, colors=colors)

    path = Path(result["artifacts"]["threeMF"])
    assert path.exists()
    wrapper = lib3mf.get_wrapper()
    model = wrapper.CreateModel()
    model.QueryReader("3mf").ReadFromFile(str(path))
    objects = model.GetMeshObjects()
    assert objects.MoveNext()
    mesh = objects.GetCurrentMeshObject()
    assert mesh.GetTriangleCount() == 4
    assert mesh.GetTriangleProperties(0).ResourceID != 0


def test_fused_meshes_export_y_up_as_a_rotation_not_a_mirror() -> None:
    """Fusion works in OpenCV axes (y down); exports are y up like the viewer and
    the snapshot. The conversion must be a proper rotation so winding holds."""
    import numpy as np

    from monocle_sidecar.outputs.mesh_export import VIEWER_FROM_OPENCV, to_viewer_frame

    assert np.linalg.det(VIEWER_FROM_OPENCV) == pytest.approx(1.0)
    # A point below the camera's optical axis (OpenCV +y) ends up below (-y).
    np.testing.assert_allclose(to_viewer_frame(np.array([[0.1, 0.2, 0.5]])), [[0.1, -0.2, -0.5]])
    np.testing.assert_allclose(to_viewer_frame(to_viewer_frame(np.eye(3))), np.eye(3))


def test_an_export_stands_on_the_origin() -> None:
    """The fused frame's origin is the first camera; exported, the scan floated
    half a metre away and below the floor in AR Quick Look and glTF viewers."""
    np = pytest.importorskip("numpy")
    from monocle_sidecar.outputs.mesh_export import place_on_ground

    points = np.array([[-0.04, -0.29, -0.71], [0.21, -0.001, -0.47], [0.1, -0.1, -0.6]])
    placed = place_on_ground(points)
    low, high = placed.min(axis=0), placed.max(axis=0)
    assert low[1] == pytest.approx(0.0)
    assert (low[0] + high[0]) / 2 == pytest.approx(0.0)
    assert (low[2] + high[2]) / 2 == pytest.approx(0.0)
    # A translation only: every distance is kept.
    np.testing.assert_allclose(placed - placed[0], points - points[0])
    assert place_on_ground(np.zeros((0, 3))).shape == (0, 3)


def test_the_exported_scan_files_stand_on_the_origin(tmp_path: Path) -> None:
    np = pytest.importorskip("numpy")
    o3d = pytest.importorskip("open3d")
    from monocle_sidecar.outputs.mesh_export import export_fused_mesh

    box = o3d.geometry.TriangleMesh.create_box(0.2, 0.3, 0.1)
    # In the fusion frame (y down), half a metre in front of the camera.
    box.translate((0.3, 0.1, 0.5))
    result = export_fused_mesh(box, tmp_path, want_color=False)
    written = o3d.io.read_triangle_mesh(result["pointCloudPath"])
    vertices = np.asarray(written.vertices)
    assert vertices[:, 1].min() == pytest.approx(0.0, abs=1e-6)
    assert vertices[:, 1].max() == pytest.approx(0.3, abs=1e-6)
    assert vertices[:, 0].min() == pytest.approx(-0.1, abs=1e-6)
    # The recorded transform takes the fused mesh exactly onto the files.
    transform = np.asarray(result["exportFromFused"])
    fused = np.asarray(box.vertices)
    np.testing.assert_allclose(fused @ transform[:3, :3].T + transform[:3, 3], vertices, atol=1e-6)


def test_every_fused_recipe_shares_one_quality_table() -> None:
    from monocle_sidecar.outputs.mesh_export import QUALITY_TRIANGLES, triangle_budget

    assert triangle_budget("fast") < triangle_budget("balanced") < triangle_budget("high")
    assert triangle_budget("ultra") == QUALITY_TRIANGLES["balanced"]
