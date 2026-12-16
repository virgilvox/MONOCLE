"""What the quality tiers' decimation (and the 5 Taubin passes) cost on a dense,
detailed mesh, like a 2 mm DA3 fusion (235k triangles on TUM teddy)."""

import sys
from pathlib import Path
import time

import numpy as np
import open3d as o3d

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "sidecar"))
from monocle_sidecar.outputs.mesh_export import finish_fused_mesh  # noqa: E402

R = 0.10


def relief(p, amp, wavelength):
    k = 2 * np.pi / wavelength
    return amp * np.sin(k * p[:, 0]) * np.sin(k * p[:, 1]) * np.sin(k * p[:, 2])


mesh = o3d.geometry.TriangleMesh.create_sphere(radius=R, resolution=200)  # ~80k
mesh = mesh.subdivide_loop(1)
v = np.asarray(mesh.vertices)
unit = v / np.linalg.norm(v, axis=1, keepdims=True)
on = unit * R
amp, wl = 0.0015, 0.012  # 1.5 mm bumps, 12 mm wavelength (about 6 voxels at 2 mm)
height = relief(on, amp, wl)
mesh.vertices = o3d.utility.Vector3dVector(unit * (R + height)[:, None])
# a colour checker of 6 mm squares
check = ((np.floor(on[:, 0] / 0.006) + np.floor(on[:, 1] / 0.006) + np.floor(on[:, 2] / 0.006)) % 2)[:, None]
mesh.vertex_colors = o3d.utility.Vector3dVector(np.where(check > 0, 0.9, 0.1).repeat(3, axis=1))
print("input triangles", len(mesh.triangles))

for quality in ("high", "balanced", "fast"):
    t = time.perf_counter()
    out = finish_fused_mesh(o3d.geometry.TriangleMesh(mesh), quality)
    dt = time.perf_counter() - t
    w = np.asarray(out.vertices)
    r = np.linalg.norm(w, axis=1)
    u = w / r[:, None]
    truth = R + relief(u * R, amp, wl)
    err = np.abs(r - truth)
    # relief kept: regress measured bump on true bump
    kept = float(np.dot(r - R, truth - R) / np.dot(truth - R, truth - R))
    col = np.asarray(out.vertex_colors)[:, 0]
    grey = float(((col > 0.3) & (col < 0.7)).mean())
    print(f"{quality:9s} tris {len(out.triangles):7d}  mean err {err.mean()*1000:.3f} mm  p95 {np.percentile(err,95)*1000:.3f} mm  "
          f"max {err.max()*1000:.3f} mm  relief kept {kept:.2f}  grey vertices {grey:.1%}  {dt:.1f}s")
