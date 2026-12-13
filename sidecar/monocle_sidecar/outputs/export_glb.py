"""The GLB, for the in-app viewer and interchange, through trimesh when it is
installed. glTF wants linear vertex colors; the frames are sRGB.

The mesh also gets an explicit matte material. Without one, glTF viewers fall
back to the spec's default material, which is fully metallic: three.js,
Windows 3D Viewer and online viewers then draw a scan nearly black, because a
metal with no environment map reflects nothing. The app's own viewer replaces
materials, which is why this never showed in the app."""

from __future__ import annotations

import json
import struct
from pathlib import Path
from typing import Any

from ..geometry_io import Vec3


def srgb_to_linear_u8(rgb: Any) -> Any:
    """Convert an (N, 3) uint8 sRGB array to linear-encoded uint8 (glTF COLOR_0)."""
    import numpy as np

    c = np.asarray(rgb, dtype=np.float64) / 255.0
    linear = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return np.clip(np.round(linear * 255.0), 0, 255).astype(np.uint8)


MATTE_MATERIAL: dict[str, Any] = {
    "name": "monocle-scan",
    "pbrMetallicRoughness": {
        "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
        "metallicFactor": 0.0,
        "roughnessFactor": 0.9,
    },
    # Scans are often open shells; show the inside rather than a hole.
    "doubleSided": True,
}

_GLB_MAGIC = 0x46546C67
_JSON_CHUNK = 0x4E4F534A


def with_matte_material(glb: bytes) -> bytes:
    """Return the GLB with every primitive that has no material given a matte one.

    Rewrites only the JSON chunk; the binary chunk is copied unchanged.
    """
    magic, version, _length = struct.unpack_from("<III", glb, 0)
    chunk_length, chunk_type = struct.unpack_from("<II", glb, 12)
    if magic != _GLB_MAGIC or chunk_type != _JSON_CHUNK:
        raise ValueError("not a GLB with a leading JSON chunk")
    doc = json.loads(glb[20 : 20 + chunk_length])
    rest = glb[20 + chunk_length :]
    primitives = [p for mesh in doc.get("meshes", []) for p in mesh.get("primitives", [])]
    bare = [p for p in primitives if "material" not in p]
    if not bare:
        return glb
    materials = doc.setdefault("materials", [])
    index = len(materials)
    materials.append(MATTE_MATERIAL)
    for primitive in bare:
        primitive["material"] = index
    text = json.dumps(doc, separators=(",", ":")).encode("utf-8")
    text += b" " * (-len(text) % 4)  # chunks are 4-byte aligned, padded with spaces
    header = struct.pack("<III", _GLB_MAGIC, version, 12 + 8 + len(text) + len(rest))
    return header + struct.pack("<II", len(text), _JSON_CHUNK) + text + rest


def write_glb(
    path: Path,
    verts: list[Vec3],
    tris: list[tuple[int, int, int]],
    cols: list[tuple[int, int, int]] | None,
) -> bool:
    """Write a GLB via trimesh when it is installed. Returns whether it was written."""
    try:
        import trimesh
    except ImportError:
        return False
    import numpy as np

    kwargs: dict[str, Any] = {}
    if cols is not None:
        # glTF COLOR_0 is defined in linear space, but the frame colors are sRGB,
        # so convert or the viewer renders them washed out. PLY and 3MF keep their
        # sRGB display convention, so only the GLB is converted.
        rgb = srgb_to_linear_u8(np.asarray(cols, dtype=np.uint8).reshape(-1, 3))
        alpha = np.full((len(rgb), 1), 255, dtype=np.uint8)
        kwargs["vertex_colors"] = np.concatenate((rgb, alpha), axis=1)
    mesh = trimesh.Trimesh(
        vertices=np.asarray(verts, dtype=np.float64),
        faces=np.asarray(tris, dtype=np.int64),
        process=False,
        **kwargs,
    )
    Path(path).write_bytes(with_matte_material(mesh.export(file_type="glb")))
    return True
