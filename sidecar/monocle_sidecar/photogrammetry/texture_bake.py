"""Bake a texture for a finished scan from the photos it was fused from.

The COLMAP photogrammetry engine fuses depth into a vertex-coloured mesh;
vertex colour is only as fine as the mesh. A texture keeps the photos'
own detail, as Object Capture's models do:

1. ``xatlas`` cuts the mesh into charts and lays them out in a square
   atlas (UVs).
2. Each texel is traced back to its point on the surface (barycentric
   coordinates inside the triangle that covers it).
3. Each fused view (``tracking.multiview_object.FusedView``) renders a
   depth map of the mesh by ray casting (Open3D). A texel's point is seen
   by a view when it lands in the photo, faces the camera, and is not
   behind the depth that view renders there.
4. The texel blends the seeing views' colours, weighted by how squarely
   each faces the surface (cosine to the power :data:`FACING_POWER`, which
   favours the frontal view without hard seams between views).
5. Texels no view sees take the mesh's vertex colour, and the colour runs
   a few texels past every chart's edge so filtering never shows the
   background between charts.

Points and poses are in the fusion frame; the exported mesh is turned into
it with the walk recipe's ``exportFromFused``.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

# Atlas edge in texels for each quality tier.
TEXTURE_SIZE = {"fast": 1024, "balanced": 2048, "high": 4096}
DEFAULT_SIZE = 2048
# Weight of a view: cos(angle between the surface normal and the ray)^this.
FACING_POWER = 4.0
# A view must face the surface at least this squarely (cosine) to count.
MIN_FACING = 0.15
# Depth test slack, as a share of the depth: a point within it of the
# rendered surface is on it, not behind it.
DEPTH_SLACK = 0.02
# Texels the colour runs past each chart's edge.
GUTTER_TEXELS = 4
# Views render depth at most this many pixels across; the depth test is
# coarse anyway and full-size renders cost seconds each.
DEPTH_RENDER_MAX = 640


@dataclass(frozen=True)
class BakedTexture:
    """A mesh with UVs and its texture: ``vertices`` (export frame),
    ``faces`` and ``uvs`` (one per vertex) index together; ``image`` is
    H x W x 3 uint8. ``coverage`` is the share of texels some photo saw."""

    vertices: np.ndarray
    faces: np.ndarray
    uvs: np.ndarray
    image: np.ndarray
    coverage: float


def bake_texture(
    vertices: np.ndarray,
    faces: np.ndarray,
    vertex_colours: np.ndarray | None,
    fused_from_export: np.ndarray,
    views: Sequence[Any],
    size: int = DEFAULT_SIZE,
) -> BakedTexture:
    """Bake a ``size`` x ``size`` texture for the mesh (export frame) from
    ``views`` (FusedView: path, k, cfw in the fusion frame)."""
    import xatlas

    vertices = np.asarray(vertices, dtype=np.float32)
    faces = np.asarray(faces, dtype=np.uint32)
    mapping, new_faces, uvs = xatlas.parametrize(vertices, faces)
    new_vertices = vertices[mapping]
    colours = None if vertex_colours is None else np.asarray(vertex_colours)[mapping][:, :3]

    face_of, bary = rasterize_uv(new_faces, uvs, size)
    covered = face_of >= 0
    texel_face = face_of[covered]
    weights = bary[covered]
    corners = new_vertices[new_faces[texel_face]]  # T x 3 x 3
    points_export = np.einsum("tc,tcd->td", weights, corners)
    normals_export = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])

    fused = np.asarray(fused_from_export, dtype=np.float64)
    points = points_export @ fused[:3, :3].T + fused[:3, 3]
    normals = normals_export @ fused[:3, :3].T
    normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)

    fused_vertices = new_vertices @ fused[:3, :3].T + fused[:3, 3]
    colour_sum, weight_sum = _blend_views(fused_vertices, new_faces, points, normals, views)

    image = np.zeros((size, size, 3), dtype=np.float32)
    seen = weight_sum > 0
    texels = np.zeros((len(points), 3), dtype=np.float32)
    texels[seen] = colour_sum[seen] / weight_sum[seen, None]
    if colours is not None:
        fallback = np.einsum("tc,tcd->td", weights, colours[new_faces[texel_face]].astype(np.float32))
        texels[~seen] = fallback[~seen]
    image[covered] = texels
    filled = covered.copy()
    if colours is None:
        filled[covered] = seen
    image = _run_past_edges(image, filled, GUTTER_TEXELS)
    coverage = float(seen.mean()) if len(seen) else 0.0
    return BakedTexture(
        vertices=new_vertices,
        faces=new_faces.astype(np.int64),
        uvs=uvs.astype(np.float32),
        image=np.clip(image + 0.5, 0, 255).astype(np.uint8),
        coverage=coverage,
    )


def rasterize_uv(faces: np.ndarray, uvs: np.ndarray, size: int) -> tuple[np.ndarray, np.ndarray]:
    """Which face covers each texel (-1 for none) and the texel centre's
    barycentric coordinates in it. Row 0 of the image is v = 1, as glTF and
    OBJ read textures."""
    import cv2

    pixel = np.stack([uvs[:, 0] * size, (1.0 - uvs[:, 1]) * size], axis=1)
    # cv2 draws in fixed point; the shift keeps sub-texel corners.
    shift = 4
    corners = np.round(pixel * (1 << shift)).astype(np.int32)
    # Face ids go in as colours; 3 channels of 8 bits hold 16.7 million.
    ids = np.zeros((size, size, 3), dtype=np.uint8)
    for index, face in enumerate(faces):
        value = index + 1
        colour = (value & 255, (value >> 8) & 255, (value >> 16) & 255)
        cv2.fillConvexPoly(ids, corners[face], colour, lineType=cv2.LINE_8, shift=shift)
    decoded = ids[..., 0].astype(np.int32) | (ids[..., 1].astype(np.int32) << 8) | (ids[..., 2].astype(np.int32) << 16)
    face_of = decoded - 1

    bary = np.zeros((size, size, 3), dtype=np.float32)
    rows, cols = np.nonzero(face_of >= 0)
    if len(rows):
        tri = pixel[faces[face_of[rows, cols]]]  # T x 3 x 2
        centre = np.stack([cols + 0.5, rows + 0.5], axis=1)
        bary[rows, cols] = barycentric(centre, tri)
    return face_of, bary


def barycentric(points: np.ndarray, tri: np.ndarray) -> np.ndarray:
    """Barycentric coordinates of 2D ``points`` (N x 2) in triangles
    ``tri`` (N x 3 x 2), clamped into the triangle (a texel centre on an
    edge's far side still takes the edge's colour)."""
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    v0, v1, v2 = b - a, c - a, points - a
    d00 = np.einsum("ij,ij->i", v0, v0)
    d01 = np.einsum("ij,ij->i", v0, v1)
    d11 = np.einsum("ij,ij->i", v1, v1)
    d20 = np.einsum("ij,ij->i", v2, v0)
    d21 = np.einsum("ij,ij->i", v2, v1)
    denom = d00 * d11 - d01 * d01
    denom = np.where(np.abs(denom) < 1e-12, 1e-12, denom)
    v = (d11 * d20 - d01 * d21) / denom
    w = (d00 * d21 - d01 * d20) / denom
    out = np.clip(np.stack([1.0 - v - w, v, w], axis=1), 0.0, 1.0)
    return out / np.maximum(out.sum(axis=1, keepdims=True), 1e-12)


def _blend_views(
    vertices: np.ndarray, faces: np.ndarray, points: np.ndarray, normals: np.ndarray, views: Sequence[Any]
) -> tuple[np.ndarray, np.ndarray]:
    from PIL import Image

    scene = _raycaster(vertices, faces)
    colour_sum = np.zeros((len(points), 3), dtype=np.float32)
    weight_sum = np.zeros(len(points), dtype=np.float32)
    for view in views:
        with Image.open(view.path) as handle:
            photo = np.asarray(handle.convert("RGB"), dtype=np.float32)
        height, width = photo.shape[:2]
        cfw = np.asarray(view.cfw, dtype=np.float64)
        k = np.asarray(view.k, dtype=np.float64)
        cam = points @ cfw[:3, :3].T + cfw[:3, 3]
        z = cam[:, 2]
        front = z > 1e-6
        u = np.full(len(points), -1.0)
        v = np.full(len(points), -1.0)
        u[front] = k[0, 0] * cam[front, 0] / z[front] + k[0, 2]
        v[front] = k[1, 1] * cam[front, 1] / z[front] + k[1, 2]
        inside = front & (u >= 0) & (u <= width - 1) & (v >= 0) & (v <= height - 1)
        centre = -cfw[:3, :3].T @ cfw[:3, 3]
        to_camera = centre - points
        to_camera /= np.maximum(np.linalg.norm(to_camera, axis=1, keepdims=True), 1e-12)
        facing = np.einsum("ij,ij->i", normals, to_camera)
        candidate = inside & (facing > MIN_FACING)
        if not candidate.any():
            continue
        depth, scale = _render_depth(scene, k, cfw, width, height)
        du = np.clip((u[candidate] * scale).astype(int), 0, depth.shape[1] - 1)
        dv = np.clip((v[candidate] * scale).astype(int), 0, depth.shape[0] - 1)
        rendered = depth[dv, du]
        visible = z[candidate] <= rendered * (1.0 + DEPTH_SLACK) + 1e-6
        index = np.nonzero(candidate)[0][visible]
        if not len(index):
            continue
        weight = facing[index] ** FACING_POWER
        colour_sum[index] += _sample(photo, u[index], v[index]) * weight[:, None]
        weight_sum[index] += weight
    return colour_sum, weight_sum


def _raycaster(vertices: np.ndarray, faces: np.ndarray) -> Any:
    import open3d as o3d

    scene = o3d.t.geometry.RaycastingScene()
    mesh = o3d.t.geometry.TriangleMesh()
    mesh.vertex.positions = o3d.core.Tensor(np.asarray(vertices, dtype=np.float32))
    mesh.triangle.indices = o3d.core.Tensor(np.asarray(faces, dtype=np.int32))
    scene.add_triangles(mesh)
    return scene


def _render_depth(scene: Any, k: np.ndarray, cfw: np.ndarray, width: int, height: int) -> tuple[np.ndarray, float]:
    """The view's z-depth of the mesh at reduced size, and the factor from
    photo pixels to its pixels. Inf where no surface is hit."""
    import open3d as o3d

    scale = min(1.0, DEPTH_RENDER_MAX / max(width, height))
    w, h = max(int(width * scale), 1), max(int(height * scale), 1)
    small = np.diag([scale, scale, 1.0]) @ k
    rays = o3d.t.geometry.RaycastingScene.create_rays_pinhole(
        intrinsic_matrix=o3d.core.Tensor(small),
        extrinsic_matrix=o3d.core.Tensor(cfw),
        width_px=w,
        height_px=h,
    )
    hit = scene.cast_rays(rays)["t_hit"].numpy()
    # Ray directions are not unit length along z: t_hit times the direction's
    # z in the camera frame is the z-depth.
    directions = rays.numpy()[..., 3:]
    z_dir = directions @ cfw[:3, :3].T
    return hit * z_dir[..., 2], scale


def _sample(photo: np.ndarray, u: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Bilinear colours of ``photo`` at pixel coordinates (u, v)."""
    height, width = photo.shape[:2]
    x0 = np.clip(np.floor(u).astype(int), 0, width - 1)
    y0 = np.clip(np.floor(v).astype(int), 0, height - 1)
    x1 = np.clip(x0 + 1, 0, width - 1)
    y1 = np.clip(y0 + 1, 0, height - 1)
    fx = (u - x0)[:, None]
    fy = (v - y0)[:, None]
    top = photo[y0, x0] * (1 - fx) + photo[y0, x1] * fx
    bottom = photo[y1, x0] * (1 - fx) + photo[y1, x1] * fx
    return top * (1 - fy) + bottom * fy


def _run_past_edges(image: np.ndarray, filled: np.ndarray, texels: int) -> np.ndarray:
    """Spread each filled texel's colour into empty neighbours, ``texels``
    rings deep, so texture filtering at a chart's edge stays on its colour."""
    import cv2

    image = image.copy()
    filled = filled.copy()
    kernel = np.ones((3, 3), np.float32)
    for _ in range(texels):
        total = cv2.filter2D(image * filled[..., None], -1, kernel, borderType=cv2.BORDER_CONSTANT)
        count = cv2.filter2D(filled.astype(np.float32), -1, kernel, borderType=cv2.BORDER_CONSTANT)
        grow = (~filled) & (count > 0)
        image[grow] = total[grow] / count[grow, None]
        filled |= grow
    return image


def write_textured(texture: BakedTexture, out_dir: Path, name: str = "scan") -> dict[str, str]:
    """A textured GLB and an OBJ with its MTL and PNG, as Object Capture's
    models are exported (``textured_export``); the artifact paths."""
    import trimesh
    from PIL import Image

    from .textured_export import TEXTURED_GLB, TEXTURED_OBJ_DIR, textured_glb

    out = Path(out_dir)
    image = Image.fromarray(texture.image)
    material = trimesh.visual.material.SimpleMaterial(image=image)
    mesh = trimesh.Trimesh(
        vertices=texture.vertices,
        faces=texture.faces,
        visual=trimesh.visual.TextureVisuals(uv=texture.uvs, material=material),
        process=False,
    )
    glb = out / TEXTURED_GLB
    glb.write_bytes(textured_glb(mesh))
    folder = out / TEXTURED_OBJ_DIR
    folder.mkdir(parents=True, exist_ok=True)
    texture_name = f"{name}_texture.png"
    image.save(folder / texture_name)
    (folder / f"{name}.mtl").write_text(
        f"newmtl material0\nKa 1 1 1\nKd 1 1 1\nKs 0 0 0\nillum 1\nmap_Kd {texture_name}\n", encoding="utf-8"
    )
    lines = [f"mtllib {name}.mtl", "usemtl material0"]
    lines += [f"v {x:.6f} {y:.6f} {z:.6f}" for x, y, z in texture.vertices]
    lines += [f"vt {s:.6f} {t:.6f}" for s, t in texture.uvs]
    lines += [f"f {a}/{a} {b}/{b} {c}/{c}" for a, b, c in texture.faces + 1]
    obj = folder / f"{name}.obj"
    obj.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {"glbTextured": str(glb), "objTextured": str(obj)}
