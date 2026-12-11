"""Score a mesh against a reference and render preview images of meshes.

    python score.py compare RESULT.ply REFERENCE.ply [--crop-below 0.005]
    python score.py render OUT.png MESH [MESH ...] [--titles a,b]

``compare`` samples both surfaces and reports accuracy (result to reference),
completeness (reference to result) and F-scores at 2 and 5 mm, in the frame
both meshes share. ``render`` draws each mesh from three sides, side by side,
with simple shading, for a quick look without a 3D viewer.

Run with the sidecar's Python (trimesh, scipy, matplotlib).
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import trimesh
from scipy.spatial import cKDTree

SAMPLES = 200_000


def load(path: Path) -> trimesh.Trimesh:
    mesh = trimesh.load(path, force="mesh", process=False)
    if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) == 0:
        raise SystemExit(f"{path} has no triangles")
    return mesh


def compare(result: Path, reference: Path, crop_below: float | None) -> dict:
    a = load(result)
    b = load(reference)
    pa = a.sample(SAMPLES)
    pb = b.sample(SAMPLES)
    if crop_below is not None:
        # The reference has no underside below the platter; neither should count.
        pa = pa[pa[:, 2] > crop_below]
        pb = pb[pb[:, 2] > crop_below]
    acc = cKDTree(pb).query(pa)[0]
    comp = cKDTree(pa).query(pb)[0]

    def f(t: float) -> float:
        p = float((acc < t).mean())
        r = float((comp < t).mean())
        return 0.0 if p + r == 0 else 2 * p * r / (p + r)

    return {
        "result": str(result),
        "reference": str(reference),
        "accuracy_mm": {"mean": acc.mean() * 1e3, "median": float(np.median(acc)) * 1e3, "p95": float(np.percentile(acc, 95)) * 1e3},
        "completeness_mm": {"mean": comp.mean() * 1e3, "median": float(np.median(comp)) * 1e3, "p95": float(np.percentile(comp, 95)) * 1e3},
        "fscore": {"2mm": f(0.002), "5mm": f(0.005)},
    }


def _view(mesh: trimesh.Trimesh, rotation: np.ndarray, size: int) -> np.ndarray:
    """A shaded orthographic picture of the mesh's vertices, z-buffered."""
    v = (mesh.vertices - mesh.bounds.mean(0)) @ rotation.T
    n = mesh.vertex_normals @ rotation.T
    extent = np.abs(v[:, :2]).max() * 1.05
    px = ((v[:, 0] / extent + 1) * 0.5 * (size - 1)).astype(int)
    py = ((1 - (v[:, 1] / extent + 1) * 0.5) * (size - 1)).astype(int)
    shade = np.clip(0.25 + 0.75 * np.abs(n @ np.array([0.3, 0.4, 0.87])), 0, 1)
    depth = np.full((size, size), -np.inf)
    image = np.ones((size, size))
    order = np.argsort(v[:, 2])
    r = max(1, size // 300)
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            x = np.clip(px[order] + dx, 0, size - 1)
            y = np.clip(py[order] + dy, 0, size - 1)
            z = v[order, 2]
            closer = z >= depth[y, x]
            depth[y[closer], x[closer]] = z[closer]
            image[y[closer], x[closer]] = shade[order][closer]
    return image


def _rot(axis: str, degrees: float) -> np.ndarray:
    t = np.radians(degrees)
    c, s = np.cos(t), np.sin(t)
    if axis == "x":
        return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
    if axis == "y":
        return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def render(out: Path, meshes: list[Path], titles: list[str] | None, up: str) -> None:
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    # Turn the mesh so `up` points up on screen, then look from three sides.
    base = {"z": _rot("x", -90), "-y": np.eye(3) @ _rot("x", 180), "y": np.eye(3)}[up]
    views = [_rot("y", a) @ _rot("x", e) @ base for a, e in [(0, 20), (120, 20), (240, 20)]]
    fig, axes = plt.subplots(len(meshes), 3, figsize=(12, 4 * len(meshes)), squeeze=False)
    for row, path in enumerate(meshes):
        mesh = load(path)
        for col, rotation in enumerate(views):
            ax = axes[row][col]
            ax.imshow(_view(mesh, rotation, 600), cmap="gray", vmin=0, vmax=1)
            ax.axis("off")
        label = titles[row] if titles else path.name
        axes[row][0].set_title(f"{label}  ({len(mesh.faces):,} triangles)", loc="left", fontsize=11)
    fig.tight_layout()
    fig.savefig(out, dpi=80)
    print(out)


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("compare")
    c.add_argument("result", type=Path)
    c.add_argument("reference", type=Path)
    c.add_argument("--crop-below", type=float, default=None)
    r = sub.add_parser("render")
    r.add_argument("out", type=Path)
    r.add_argument("meshes", type=Path, nargs="+")
    r.add_argument("--titles", default=None)
    r.add_argument("--up", default="z", choices=["z", "y", "-y"])
    args = parser.parse_args()
    if args.cmd == "compare":
        print(json.dumps(compare(args.result, args.reference, args.crop_below), indent=1))
    else:
        render(args.out, args.meshes, args.titles.split(",") if args.titles else None, args.up)


if __name__ == "__main__":
    main()
