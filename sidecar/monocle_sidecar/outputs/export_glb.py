"""The GLB, for the in-app viewer and interchange, through trimesh when it is
installed. glTF wants linear vertex colors; the frames are sRGB."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from ..geometry_io import Vec3


def srgb_to_linear_u8(rgb: Any) -> Any:
    """Convert an (N, 3) uint8 sRGB array to linear-encoded uint8 (glTF COLOR_0)."""
    import numpy as np

    c = np.asarray(rgb, dtype=np.float64) / 255.0
    linear = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return np.clip(np.round(linear * 255.0), 0, 255).astype(np.uint8)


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
    mesh.export(str(path))
    return True
