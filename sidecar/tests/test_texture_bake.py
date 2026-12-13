"""Texture baking for the COLMAP photogrammetry engine."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from monocle_sidecar.photogrammetry import texture_bake as tb


@dataclass
class View:
    path: Path
    k: np.ndarray
    cfw: np.ndarray


def _wall(n: int = 8) -> tuple[np.ndarray, np.ndarray]:
    """A 1 m square wall at z = 2 facing a camera at the origin, as a grid."""
    xs = np.linspace(-0.5, 0.5, n)
    grid = np.array([[x, y, 2.0] for y in xs for x in xs], np.float32)
    faces = []
    for r in range(n - 1):
        for c in range(n - 1):
            a = r * n + c
            # Wound to face the camera (normal towards -z).
            faces += [[a, a + n, a + 1], [a + 1, a + n, a + n + 1]]
    return grid, np.array(faces, np.uint32)


def _photo(tmp_path: Path) -> View:
    """The wall's left half red, right half blue, seen head on."""
    w = h = 200
    image = np.zeros((h, w, 3), np.uint8)
    image[:, : w // 2] = (220, 30, 30)
    image[:, w // 2 :] = (30, 30, 220)
    path = tmp_path / "frame_00000.png"
    Image.fromarray(image).save(path)
    k = np.array([[200.0, 0, w / 2], [0, 200.0, h / 2], [0, 0, 1]])
    return View(path, k, np.eye(4))


def test_barycentric_finds_corners_and_clamps_outside_points():
    tri = np.array([[[0, 0], [1, 0], [0, 1]]] * 3, float)
    points = np.array([[0, 0], [0.25, 0.25], [2, 2]], float)
    out = tb.barycentric(points, tri)
    assert out[0] == pytest.approx([1, 0, 0])
    assert out[1] == pytest.approx([0.5, 0.25, 0.25])
    assert out[2].min() >= 0 and out[2].sum() == pytest.approx(1)


def test_rasterize_covers_a_triangle_and_nothing_else():
    pytest.importorskip("cv2")
    faces = np.array([[0, 1, 2]], np.uint32)
    uvs = np.array([[0, 0], [1, 0], [0, 1]], np.float32)
    face_of, _ = tb.rasterize_uv(faces, uvs, 32)
    # Lower-left half in uv is the upper-left... rows run from v = 1 down.
    assert face_of[31, 0] == 0
    assert face_of[0, 31] == -1
    assert 0.4 < (face_of == 0).mean() < 0.6


def test_a_wall_takes_the_colours_of_the_photo_that_sees_it(tmp_path):
    pytest.importorskip("xatlas")
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    vertices, faces = _wall()
    texture = tb.bake_texture(vertices, faces, None, np.eye(4), [_photo(tmp_path)], size=256)
    assert texture.coverage > 0.95
    # Sample the texture at each vertex's uv: left vertices red, right blue.
    rows = ((1 - texture.uvs[:, 1]) * 255).astype(int).clip(0, 255)
    cols = (texture.uvs[:, 0] * 255).astype(int).clip(0, 255)
    colours = texture.image[rows, cols].astype(int)
    left = texture.vertices[:, 0] < -0.2
    right = texture.vertices[:, 0] > 0.2
    assert (colours[left, 0] > 150).mean() > 0.9 and (colours[left, 2] < 80).mean() > 0.9
    assert (colours[right, 2] > 150).mean() > 0.9 and (colours[right, 0] < 80).mean() > 0.9


def test_a_view_behind_the_surface_paints_nothing(tmp_path):
    pytest.importorskip("xatlas")
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    vertices, faces = _wall()
    view = _photo(tmp_path)
    # The camera turned round: the wall is behind it.
    behind = View(view.path, view.k, np.diag([-1.0, 1.0, -1.0, 1.0]))
    grey = np.full((len(vertices), 4), 128, np.uint8)
    texture = tb.bake_texture(vertices, faces, grey, np.eye(4), [behind], size=64)
    assert texture.coverage == 0.0
    # Unseen texels fall back to the vertex colour.
    assert abs(int(np.median(texture.image)) - 128) <= 2


def test_the_textured_model_is_written_as_glb_and_obj(tmp_path):
    pytest.importorskip("xatlas")
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    vertices, faces = _wall(4)
    texture = tb.bake_texture(vertices, faces, None, np.eye(4), [_photo(tmp_path)], size=64)
    written = tb.write_textured(texture, tmp_path)
    assert Path(written["glbTextured"]).stat().st_size > 0
    obj = Path(written["objTextured"])
    assert (obj.parent / "scan.mtl").exists() and (obj.parent / "scan_texture.png").exists()
    import trimesh

    loaded = trimesh.load(obj, process=False, force="mesh")
    assert len(loaded.faces) == len(texture.faces)
