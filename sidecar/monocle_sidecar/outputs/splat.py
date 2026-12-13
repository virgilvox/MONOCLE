"""Gaussian splats: a quick one from any depth, and a preview of any splat.

A splat PLY is the format 3D Gaussian Splatting viewers read (SuperSplat,
Spark, Polycam, gsplat, Luma): one binary vertex per Gaussian with
``x y z``, ``nx ny nz`` (unused, zero), ``f_dc_0..2`` (colour as the DC
spherical harmonic), ``opacity`` (as a logit), ``scale_0..2`` (log of the
radius along each axis) and ``rot_0..3`` (a quaternion, w first).

Depth Anything 3 Giant predicts real Gaussians with its splat head
(``backends/da3_outputs.export_gaussian``). Every other checkpoint, and
every depth source, can still make a **quick splat**: one round Gaussian
per confident depth pixel, as large as the pixel's footprint at its depth
and the colour of the photo there. It is not optimised the way a trained
splat is, so it looks like a dense, soft point cloud rather than a
photoreal scene; it loads in every splat viewer and costs nothing beyond
the depth pass.

The app's viewer draws meshes and point clouds, not splats, so every splat
also gets a coloured point GLB (:func:`write_preview`).

Frames: a splat PLY keeps Depth Anything 3's world frame (OpenCV axes, y
down), as DA3's own splat export and 3DGS scenes trained on COLMAP data do;
splat viewers expect that. The preview GLB is turned y up and stood on the
origin like every other MONOCLE export (``outputs/mesh_export.py``).
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import numpy as np

# The DC spherical harmonic's constant: colour = 0.5 + C0 * f_dc.
SH_C0 = 0.28209479177387814
# Quick splats stay under this many Gaussians: a million is about 60 MB
# and loads smoothly in web viewers.
MAX_SPLATS = 1_000_000
# Opacity of a quick splat's Gaussians. Fully opaque discs show their
# edges; a little translucency blends neighbours from different views.
QUICK_OPACITY = 0.9
# Radius of a quick splat's Gaussian in pixel footprints. Above 0.5 they
# overlap enough to close the gaps between pixels of one view.
FOOTPRINT_RADIUS = 0.7

FIELDS = (
    ["x", "y", "z", "nx", "ny", "nz", "f_dc_0", "f_dc_1", "f_dc_2", "opacity"]
    + [f"scale_{i}" for i in range(3)]
    + [f"rot_{i}" for i in range(4)]
)

View = tuple[np.ndarray, np.ndarray, np.ndarray]  # depth, K, camera-from-world


def quick_splat(views: Sequence[View], colours: Sequence[np.ndarray], max_splats: int = MAX_SPLATS) -> dict[str, np.ndarray]:
    """Gaussians from posed depth maps: ``views`` as (depth HxW, K, cfw) with
    0 where there is no depth, ``colours`` the matching HxWx3 uint8 images
    (resized to each depth map). Returns arrays for :func:`write_splat`."""
    pixels = sum(int(np.count_nonzero(depth > 0)) for depth, _, _ in views)
    if pixels == 0:
        raise ValueError("no depth to make a splat from")
    # Keep every n-th pixel in each direction to stay under the cap; each
    # Gaussian then covers n pixels.
    stride = max(1, int(np.ceil(np.sqrt(pixels / max_splats))))
    centres, rgbs, radii = [], [], []
    for (depth, k, cfw), colour in zip(views, colours):
        sub = depth[::stride, ::stride]
        ys, xs = np.nonzero(sub > 0)
        if len(ys) == 0:
            continue
        z = sub[ys, xs].astype(np.float64)
        u = xs * stride
        v = ys * stride
        camera = np.stack([(u - k[0, 2]) / k[0, 0] * z, (v - k[1, 2]) / k[1, 1] * z, z], axis=1)
        world_from_camera = np.linalg.inv(np.asarray(cfw, dtype=np.float64))
        centres.append(camera @ world_from_camera[:3, :3].T + world_from_camera[:3, 3])
        rgbs.append(np.asarray(colour)[v, u, :3])
        radii.append(FOOTPRINT_RADIUS * stride * z / k[0, 0])
    xyz = np.concatenate(centres)
    rgb = np.concatenate(rgbs).astype(np.float64) / 255.0
    radius = np.concatenate(radii)
    count = len(xyz)
    return {
        "xyz": xyz.astype(np.float32),
        "f_dc": ((rgb - 0.5) / SH_C0).astype(np.float32),
        "opacity": np.full(count, _logit(QUICK_OPACITY), dtype=np.float32),
        "scale": np.repeat(np.log(radius)[:, None], 3, axis=1).astype(np.float32),
        "rotation": np.tile(np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32), (count, 1)),
    }


def write_splat(path: Path, splat: dict[str, np.ndarray]) -> int:
    """Write a binary little-endian 3DGS PLY; returns the Gaussian count."""
    count = len(splat["xyz"])
    table = np.zeros(count, dtype=[(name, "<f4") for name in FIELDS])
    for axis, name in enumerate("xyz"):
        table[name] = splat["xyz"][:, axis]
    for i in range(3):
        table[f"f_dc_{i}"] = splat["f_dc"][:, i]
        table[f"scale_{i}"] = splat["scale"][:, i]
    for i in range(4):
        table[f"rot_{i}"] = splat["rotation"][:, i]
    table["opacity"] = splat["opacity"]
    header = ["ply", "format binary_little_endian 1.0", f"element vertex {count}"]
    header += [f"property float {name}" for name in FIELDS]
    header += ["end_header"]
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("wb") as handle:
        handle.write(("\n".join(header) + "\n").encode("ascii"))
        handle.write(table.tobytes())
    return count


def read_splat_points(path: Path) -> tuple[np.ndarray, np.ndarray]:
    """Centres (N x 3) and colours (N x 3 uint8) of a 3DGS PLY, from any
    writer: the vertex properties are read by name from the header."""
    data = Path(path).read_bytes()
    end = data.index(b"end_header\n") + len(b"end_header\n")
    lines = data[:end].decode("ascii").splitlines()
    if "format binary_little_endian 1.0" not in lines:
        raise ValueError("only binary little-endian splat PLYs are read")
    count = next(int(line.split()[2]) for line in lines if line.startswith("element vertex"))
    kinds = {"float": "<f4", "double": "<f8", "uchar": "u1", "int": "<i4", "uint": "<u4", "short": "<i2", "ushort": "<u2"}
    dtype = [(line.split()[2], kinds[line.split()[1]]) for line in lines if line.startswith("property ")]
    table = np.frombuffer(data, dtype=dtype, count=count, offset=end)
    xyz = np.stack([table["x"], table["y"], table["z"]], axis=1).astype(np.float32)
    if "f_dc_0" in table.dtype.names:
        dc = np.stack([table[f"f_dc_{i}"] for i in range(3)], axis=1)
        rgb = np.clip(0.5 + SH_C0 * dc, 0.0, 1.0) * 255.0
    else:
        rgb = np.stack([table[c] for c in ("red", "green", "blue")], axis=1)
    return xyz, rgb.astype(np.uint8)


def write_preview(splat_path: Path, glb_path: Path, max_points: int = 400_000) -> int:
    """A coloured point GLB of a splat's centres, for the app's viewer, y up
    and standing on the origin; returns the point count. Thinned evenly
    above ``max_points``."""
    import trimesh

    from .mesh_export import place_on_ground, to_viewer_frame

    xyz, rgb = read_splat_points(splat_path)
    xyz = place_on_ground(to_viewer_frame(xyz)).astype(np.float32)
    if len(xyz) > max_points:
        keep = np.linspace(0, len(xyz) - 1, max_points).astype(int)
        xyz, rgb = xyz[keep], rgb[keep]
    alpha = np.full((len(rgb), 1), 255, dtype=np.uint8)
    cloud = trimesh.PointCloud(xyz, colors=np.hstack([rgb, alpha]))
    Path(glb_path).parent.mkdir(parents=True, exist_ok=True)
    Path(glb_path).write_bytes(trimesh.Scene(cloud).export(file_type="glb"))
    return len(xyz)


def _logit(p: float) -> float:
    return float(np.log(p / (1.0 - p)))
