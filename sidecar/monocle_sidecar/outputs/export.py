"""Write a reconstructed mesh to disk in the shape the app expects.

Two entry points:

- write_all(out_dir, name, vertices, triangles, colors): the format matrix. It
  always writes a binary STL and a colored PLY using only geometry_io (no heavy
  deps), then adds a GLB (via trimesh), a color 3MF (via lib3mf), an OBJ and a
  USDZ when they can be written. Each format's writer is its own module
  (export_ply, export_glb, export_3mf, export_obj, export_usdz). Missing libraries are skipped, never fatal, so
  the STL + PLY floor is guaranteed. Returns a ReconstructResult dict.
- write_mesh(mesh, out_dir): the Open3D convenience used by the fusion round-trip
  test, writing an existing TriangleMesh straight to STL and PLY.

The GLB is the best 3D-viewer preview when color exists (it carries per-vertex
color); otherwise the STL is the preview.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from ..errors import MissingComponent
from ..geometry_io import Vec3, write_binary_stl
from .export_3mf import write_3mf
from .export_glb import write_glb
from .export_ply import write_ply

_log = logging.getLogger(__name__)


def write_all(
    out_dir: str | Path,
    name: str,
    vertices: Any,
    triangles: Any,
    colors: Any | None = None,
) -> dict[str, Any]:
    """Write STL/PLY (always) plus GLB/3MF (when their libs exist).

    Args:
        out_dir: directory to write into. Created if missing.
        name: base filename without extension.
        vertices: (N, 3) array-like of float vertex positions in meters.
        triangles: (M, 3) array-like of int vertex indices, one row per triangle.
        colors: optional (N, 3) array-like of uint8 per-vertex RGB. When given,
            the PLY carries color, a colored GLB is emitted if trimesh is present,
            and a color 3MF if lib3mf is present.

    Returns:
        A ReconstructResult dict: meshPath (STL), pointCloudPath (PLY),
        vertexCount, triangleCount, hasColor, previewPath, and an artifacts map of
        every file actually written.
    """
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)

    verts = _as_vertex_list(vertices)
    tris = _as_triangle_list(triangles)
    cols = _as_color_list(colors) if colors is not None else None
    # The pipeline works in meters. STL and 3MF are 3D-printing formats whose
    # de-facto unit is the millimeter, so a slicer reads a raw-meters STL 1000x
    # too small (a 0.1 m object prints as 0.1 mm). Export those two in millimeters
    # so a print comes out at a sensible size; the viewer formats (GLB, USDZ) keep
    # the glTF/USD meters convention, and PLY/OBJ stay in meters as source data.
    verts_mm = [(x * 1000.0, y * 1000.0, z * 1000.0) for x, y, z in verts]

    artifacts: dict[str, str] = {}

    stl_path = out / f"{name}.stl"
    write_binary_stl(stl_path, _triangle_soup(verts_mm, tris))
    artifacts["stl"] = str(stl_path)

    ply_path = out / f"{name}.ply"
    write_ply(ply_path, verts, tris, cols)
    artifacts["ply"] = str(ply_path)

    glb_path = out / f"{name}.glb"
    if write_glb(glb_path, verts, tris, cols):
        artifacts["glb"] = str(glb_path)

    if cols is not None:
        threemf_path = out / f"{name}.3mf"
        if write_3mf(threemf_path, verts_mm, tris, cols, name):
            artifacts["threeMF"] = str(threemf_path)

    obj_path = out / f"{name}.obj"
    if _write_obj(obj_path, verts, tris, cols):
        artifacts["obj"] = str(obj_path)

    usdz_path = out / f"{name}.usdz"
    if _write_usdz(usdz_path, verts, tris, cols):
        artifacts["usdz"] = str(usdz_path)

    has_color = cols is not None
    preview = artifacts.get("glb") if has_color else None
    preview = preview or artifacts["stl"]

    return {
        "meshPath": str(stl_path),
        "pointCloudPath": str(ply_path),
        "vertexCount": len(verts),
        "triangleCount": len(tris),
        "hasColor": has_color,
        "previewPath": preview,
        # Printed-size dimensions in millimeters (the STL/3MF scale), so the app
        # can show the physical size. Monocular scale is only an estimate.
        "boundingBoxMm": _bounding_box(verts_mm),
        "artifacts": artifacts,
    }


def _bounding_box(verts: list[Vec3]) -> dict[str, float] | None:
    """The x/y/z extent of the vertices, or None for an empty mesh."""
    if not verts:
        return None
    xs = [v[0] for v in verts]
    ys = [v[1] for v in verts]
    zs = [v[2] for v in verts]
    return {
        "x": round(max(xs) - min(xs), 2),
        "y": round(max(ys) - min(ys), 2),
        "z": round(max(zs) - min(zs), 2),
    }


def _as_vertex_list(vertices: Any) -> list[Vec3]:
    return [(float(v[0]), float(v[1]), float(v[2])) for v in vertices]


def _as_triangle_list(triangles: Any) -> list[tuple[int, int, int]]:
    return [(int(t[0]), int(t[1]), int(t[2])) for t in triangles]


def _as_color_list(colors: Any) -> list[tuple[int, int, int]]:
    return [(int(c[0]), int(c[1]), int(c[2])) for c in colors]


def _triangle_soup(
    verts: list[Vec3], tris: list[tuple[int, int, int]]
) -> list[tuple[Vec3, Vec3, Vec3]]:
    """Expand an indexed mesh into the flat triangle list write_binary_stl wants."""
    return [(verts[a], verts[b], verts[c]) for a, b, c in tris]


def _write_obj(
    path: Path,
    verts: list[Vec3],
    tris: list[tuple[int, int, int]],
    cols: list[tuple[int, int, int]] | None,
) -> bool:
    """Write a Wavefront OBJ (with a sibling MTL). Geometry-only or per-vertex color.

    OBJ carries no depth-model dependency, so it is always attempted; a failure is
    logged and the artifact simply omitted, matching the other optional writers.
    """
    from .export_obj import write_obj

    try:
        return write_obj(path, verts, tris, cols)
    except Exception as error:  # noqa: BLE001 - best-effort writer; the mesh floor stands
        _log.warning("OBJ export failed for %s: %s", path, error)
        return False


def _write_usdz(
    path: Path,
    verts: list[Vec3],
    tris: list[tuple[int, int, int]],
    cols: list[tuple[int, int, int]] | None,
) -> bool:
    """Write a USDZ for Apple AR Quick Look. Best-effort, like the 3MF writer."""
    from .export_usdz import write_usdz

    try:
        return write_usdz(path, verts, tris, cols)
    except Exception as error:  # noqa: BLE001 - best-effort writer; the mesh floor stands
        _log.warning("USDZ export failed for %s: %s", path, error)
        return False


def _require_open3d() -> Any:
    """Import Open3D or raise a message pointing at the 'reconstruct' extra."""
    try:
        import open3d as o3d  # noqa: F401
    except ImportError as exc:
        raise MissingComponent(
            "Writing a fused mesh needs Open3D. Install the 'reconstruct' extra: "
            "pip install 'monocle-sidecar[reconstruct]'."
        ) from exc
    return o3d


def write_mesh(
    mesh: Any,
    out_dir: str | Path,
    name: str = "scan",
    also_ply: bool = True,
) -> dict[str, Any]:
    """Write an Open3D TriangleMesh as STL and optionally PLY.

    Args:
        mesh: an open3d.geometry.TriangleMesh, ideally with normals computed.
        out_dir: directory to write into. Created if missing.
        name: base filename without extension.
        also_ply: also write a PLY alongside the STL and report its path.

    Returns:
        A ReconstructResult dict with meshPath, pointCloudPath, vertexCount and
        triangleCount.
    """
    o3d = _require_open3d()

    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)

    # STL needs triangle normals to be well formed; compute them if absent.
    if not mesh.has_triangle_normals():
        mesh.compute_triangle_normals()

    mesh_path = out / f"{name}.stl"
    o3d.io.write_triangle_mesh(str(mesh_path), mesh)

    point_cloud_path: str | None = None
    if also_ply:
        ply_path = out / f"{name}.ply"
        o3d.io.write_triangle_mesh(str(ply_path), mesh)
        point_cloud_path = str(ply_path)

    return {
        "meshPath": str(mesh_path),
        "pointCloudPath": point_cloud_path,
        "vertexCount": len(mesh.vertices),
        "triangleCount": len(mesh.triangles),
    }
