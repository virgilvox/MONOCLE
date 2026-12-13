"""Export a textured model (Object Capture's OBJ) in every format.

Object Capture writes metres, y up, centred on the object. MONOCLE's
exports are metres, y up, standing on the origin
(``outputs/mesh_export.place_on_ground``), so the model is only moved.

Formats that carry a texture get it: a textured GLB (the app's preview, and
what most viewers want) and the OBJ with its MTL and PNG maps. The rest
(STL, PLY, 3MF, USDZ, a vertex-coloured GLB) come from the same
``write_all`` as every other scan, with each vertex coloured from the
texture under it.
"""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any

import numpy as np

from ..outputs.export import write_all
from ..outputs.mesh_export import ground_offset

NAME = "scan"
TEXTURED_GLB = f"{NAME}_textured.glb"
TEXTURED_OBJ_DIR = "textured_obj"


def export_textured(obj: Path, out_dir: Path, want_color: bool) -> dict[str, Any]:
    """Write ``obj`` (with its MTL and maps beside it) into ``out_dir``."""
    import trimesh

    mesh = trimesh.load(obj, process=False, force="mesh")
    if len(mesh.faces) == 0:
        from ..errors import EmptyResult

        raise EmptyResult("Object Capture returned an empty model")
    offset = ground_offset(np.asarray(mesh.vertices))
    mesh.apply_translation(offset)
    textured = isinstance(mesh.visual, trimesh.visual.TextureVisuals) and _texture(mesh) is not None
    colours = None
    if want_color and textured:
        colours = np.asarray(mesh.visual.to_color().vertex_colors)[:, :3].astype(np.uint8)
    out = Path(out_dir)
    result = write_all(out, NAME, np.asarray(mesh.vertices), np.asarray(mesh.faces), colors=colours)
    artifacts = dict(result.get("artifacts", {}))
    if textured:
        glb = out / TEXTURED_GLB
        glb.write_bytes(textured_glb(mesh))
        artifacts["glbTextured"] = str(glb)
        result["previewPath"] = str(glb)
        artifacts["objTextured"] = str(_copy_obj(obj, offset, out / TEXTURED_OBJ_DIR))
    result["artifacts"] = artifacts
    result["hasColor"] = bool(textured)
    result["textured"] = bool(textured)
    return result


def textured_glb(mesh: Any) -> bytes:
    """A GLB of ``mesh`` with its texture as a matte, full-strength base colour.

    trimesh carries an MTL's diffuse colour (Object Capture writes 0.4) into
    the GLB as a base colour factor, which darkens the texture to 40%; and a
    default PBR material reads as metal in some viewers. Both are replaced.
    """
    import trimesh

    material = trimesh.visual.material.PBRMaterial(
        baseColorTexture=_texture(mesh),
        baseColorFactor=[255, 255, 255, 255],
        metallicFactor=0.0,
        roughnessFactor=0.9,
        doubleSided=True,
    )
    copy = mesh.copy()
    copy.visual = trimesh.visual.TextureVisuals(uv=mesh.visual.uv, material=material)
    return trimesh.Scene(copy).export(file_type="glb")


def _texture(mesh: Any) -> Any:
    material = getattr(mesh.visual, "material", None)
    image = getattr(material, "image", None)
    if image is None:
        image = getattr(material, "baseColorTexture", None)
    return image


def _copy_obj(obj: Path, offset: np.ndarray, folder: Path) -> Path:
    """The OBJ moved by ``offset``, with its MTL and maps beside it.

    Only ``v`` lines change; UVs, normals and faces are kept as written."""
    folder.mkdir(parents=True, exist_ok=True)
    for sibling in obj.parent.iterdir():
        if sibling.suffix.lower() in (".mtl", ".png", ".jpg", ".jpeg"):
            shutil.copy2(sibling, folder / sibling.name)
    lines = []
    for line in obj.read_text(encoding="utf-8").splitlines():
        if line.startswith("v "):
            parts = line.split()
            x, y, z = (float(value) + float(delta) for value, delta in zip(parts[1:4], offset))
            line = " ".join(["v", f"{x:.6f}", f"{y:.6f}", f"{z:.6f}", *parts[4:]])
        lines.append(line)
    target = folder / f"{NAME}.obj"
    (folder / obj.name).unlink(missing_ok=True)
    target.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return target
