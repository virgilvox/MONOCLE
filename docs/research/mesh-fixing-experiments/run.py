"""Run synthetic scenes through MONOCLE's finish steps and report what each step removes."""

from __future__ import annotations

import json
import sys
from pathlib import Path
import time

import numpy as np
import open3d as o3d

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "sidecar"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from monocle_sidecar.finishing.isolate import isolate_object  # noqa: E402
from monocle_sidecar.finishing.level import choose_up, horizon_up  # noqa: E402
from monocle_sidecar.finishing.verdict import assess  # noqa: E402
from monocle_sidecar.outputs.mesh_export import finish_fused_mesh  # noqa: E402
from scenes import Scene, circle, copy, fuse, red_count  # noqa: E402

WHITE, RED, GREY = (0.9, 0.9, 0.9), (0.9, 0.1, 0.1), (0.4, 0.4, 0.4)


def lathe(profile, n=128):
    """Revolve an (r, z) polyline about z into a triangle mesh."""
    profile = np.asarray(profile, float)
    angles = np.linspace(0, 2 * np.pi, n, endpoint=False)
    verts = []
    for r, z in profile:
        for a in angles:
            verts.append((r * np.cos(a), r * np.sin(a), z))
    tris = []
    m = len(profile)
    for i in range(m - 1):
        for j in range(n):
            a, b = i * n + j, i * n + (j + 1) % n
            c, d = (i + 1) * n + (j + 1) % n, (i + 1) * n + j
            tris += [(a, b, c), (a, c, d)]
    mesh = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(np.array(verts)), o3d.utility.Vector3iVector(np.array(tris)))
    return mesh


def torus_xz(center, major, minor):
    t = o3d.geometry.TriangleMesh.create_torus(torus_radius=major, tube_radius=minor, radial_resolution=64, tubular_resolution=24)
    t.rotate(o3d.geometry.get_rotation_matrix_from_xyz((np.pi / 2, 0, 0)), center=(0, 0, 0))
    t.translate(center)
    return t


def table(r=0.2):
    return lathe([(0, 0.0), (r, 0.0)], n=128)


def mug():
    return lathe([(0, 0.0), (0.04, 0.0), (0.04, 0.10), (0.034, 0.10), (0.034, 0.006), (0, 0.006)])


def components(mesh):
    if len(mesh.triangles) == 0:
        return []
    _, counts, areas = mesh.cluster_connected_triangles()
    return sorted([round(float(a) * 1e4, 2) for a in np.asarray(areas)], reverse=True)[:6]  # cm^2


def describe(mesh, note=""):
    v = np.asarray(mesh.vertices)
    return {
        "note": note,
        "triangles": len(mesh.triangles),
        "redVertices": red_count(mesh),
        "zMin_mm": round(float(v[:, 2].min()) * 1000, 1) if len(v) else None,
        "zMax_mm": round(float(v[:, 2].max()) * 1000, 1) if len(v) else None,
        "xyMax_mm": round(float(np.hypot(v[:, 0], v[:, 1]).max()) * 1000, 1) if len(v) else None,
        "pieces_cm2": components(mesh),
    }


def finish_steps(name, fused, cfws, quality="balanced"):
    rows = [describe(fused, "fused (raw)")]
    warnings = assess(fused)
    mesh = copy(fused)
    t0 = time.perf_counter()
    iso = isolate_object(mesh, cfws)
    t1 = time.perf_counter()
    rows.append(describe(mesh, f"after isolate (axis={'yes' if iso.axis else 'no'}, crop r={None if iso.crop_radius is None else round(iso.crop_radius*1000)} mm, support={'z=%.1f mm top=%.1f mm' % (iso.support.offset*1000, iso.support.top*1000) if iso.support else 'none'})"))
    if len(mesh.triangles) == 0:
        rows.append({"note": "EmptyResult raised: nothing left"})
        return {"scene": name, "warnings": warnings, "steps": rows}
    finished = finish_fused_mesh(mesh, quality)
    t2 = time.perf_counter()
    rows.append(describe(finished, f"after clean_mesh ({quality})"))
    up = choose_up(None, None if iso.support is None else iso.support.normal, None if iso.axis is None else iso.axis.up, horizon_up(cfws))
    tilt = None if up is None else round(float(np.degrees(np.arccos(np.clip(abs(up @ np.array([0, 0, 1.0])), -1, 1)))), 2)
    return {"scene": name, "warnings": warnings, "steps": rows, "upErrorDeg": tilt,
            "isolate_s": round(t1 - t0, 3), "clean_s": round(t2 - t1, 3)}


def run(name, scene, cfws, quality="balanced"):
    t = time.perf_counter()
    fused = fuse(scene, cfws)
    fuse_s = time.perf_counter() - t
    out = finish_steps(name, fused, cfws, quality)
    out["fuse_s"] = round(fuse_s, 1)
    print(json.dumps(out, indent=1), flush=True)
    return fused


if __name__ == "__main__":
    which = sys.argv[1:] or ["mug_attached", "mug_gap", "figure_base", "long_box", "plate", "two_objects"]
    cams = circle()
    if "mug_attached" in which:
        s = Scene().add(table(), GREY, "table").add(mug(), WHITE, "mug").add(torus_xz((0.06, 0, 0.05), 0.022, 0.005), RED, "handle")
        run("mug, handle attached, on a table", s, cams)
    if "mug_gap" in which:
        # the handle as fusion leaves it when depth at both joints was rejected: a 5 mm gap
        s = Scene().add(table(), GREY, "table").add(mug(), WHITE, "mug").add(torus_xz((0.072, 0, 0.05), 0.022, 0.005), RED, "handle")
        run("mug, handle separated by 5 mm gap, on a table", s, cams)
    if "figure_base" in which:
        base = lathe([(0, 0.0), (0.045, 0.0), (0.045, 0.006), (0, 0.006)])
        body = lathe([(0, 0.006), (0.012, 0.006), (0.012, 0.10), (0, 0.10)])
        # masked capture: only the object fused, no table (turntable top masked out)
        s = Scene().add(base, RED, "base").add(body, WHITE, "figure")
        run("figurine on a 6 mm display base, table masked out", s, cams)
    if "long_box" in which:
        box = o3d.geometry.TriangleMesh.create_box(0.50, 0.05, 0.05).translate((-0.25, -0.025, 0.0))
        box = box.subdivide_midpoint(4)
        cols = np.where(np.abs(np.asarray(box.vertices)[:, 0]) > 0.2, 1, 0)
        s = Scene().add(table(0.35), GREY, "table").add(box, WHITE, "box")
        run("50 cm long box, cameras 35 cm from axis", s, cams)
    if "plate" in which:
        plate = lathe([(0, 0.0), (0.11, 0.0), (0.12, 0.018), (0.124, 0.018), (0.112, 0.004), (0, 0.004)])
        s = Scene().add(table(0.25), GREY, "table").add(plate, RED, "plate")
        run("dinner plate lying on a table", s, circle(radius=0.40, height=0.30, target=(0, 0, 0.0)))
    if "two_objects" in which:
        big = lathe([(0, 0.0), (0.04, 0.0), (0.04, 0.10), (0, 0.10)])
        small = lathe([(0, 0.0), (0.012, 0.0), (0.012, 0.03), (0, 0.03)]).translate((0.08, 0.0, 0.0))
        s = Scene().add(table(), GREY, "table").add(big, WHITE, "big").add(small, RED, "small")
        run("two objects: a 8 cm can and a 2.4 cm cap beside it", s, cams)
