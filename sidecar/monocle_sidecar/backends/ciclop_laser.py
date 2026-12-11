"""The Ciclop laser scan: stripes staged by the app, triangulated against the
scanner's calibration, meshed.

Params beyond the usual ``framesDir``, ``outputDir``, ``quality`` and ``color``:

    ciclop: {
      calibration: <the JSON from ciclopCalibrate, or null for a stock Ciclop>,
      lasers: [0, 1],          # which lasers' stripes to use
      roiDiameter: 200,        # the scan cylinder, mm
      roiHeight: 200,
    }

Writes the point cloud (``points.ply``, the scanner's real measurement) and a
Poisson mesh of it in every export format. Units: the scan is metric, so the
exported STL is the object's true size in millimeters.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..ciclop.calibration import from_json, nominal
from ..ciclop.scan import Roi, ScanCloud, scan_points
from ..ciclop.steps import list_steps, read_step
from ..errors import EmptyResult, InvalidParams, NoFrames
from ..progress import Progress
from .base import Backend, Cancelled, Notify, ShouldCancel, require_mesh_output

# Fewer points than this is a scan that saw nearly nothing.
MIN_POINTS = 500
# Poisson depth per quality tier: the octree depth, so detail doubles per step.
POISSON_DEPTH = {"fast": 8, "balanced": 9, "high": 10}
# Mesh vertices with the lowest Poisson density are surface the points never
# supported (it closes holes with a skin); drop this share of them.
LOW_DENSITY_SHARE = 0.04
VOXEL_M = 0.0004
NORMAL_RADIUS_M = 0.003
# Platform frame (z up) to the export frame (y up): a quarter turn about x.
VIEWER_FROM_PLATFORM = np.array([[1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0]])

LOAD_END = 0.35
MESH_END = 0.85


class CiclopLaserBackend(Backend):
    def reconstruct(self, params: dict[str, Any], notify: Notify, should_cancel: ShouldCancel) -> dict[str, Any]:
        require_mesh_output(params)
        frames_dir = Path(params["framesDir"])
        out_dir = Path(params["outputDir"])
        options = params.get("ciclop") or {}
        if not isinstance(options, dict):
            raise InvalidParams("ciclop must be an object")
        progress = Progress(notify)

        paths = list_steps(frames_dir)
        if not paths:
            raise NoFrames("no laser data was captured; run a laser scan with the Ciclop connected")
        steps = []
        for i, path in enumerate(paths):
            if should_cancel():
                raise Cancelled()
            steps.append(read_step(path))
            progress.at("load", LOAD_END * 0.3 * (i + 1) / len(paths), f"read step {i + 1} of {len(paths)}")

        raw = options.get("calibration")
        calibration = from_json(raw) if raw is not None else nominal(steps[0].width, steps[0].height)
        lasers = tuple(_lasers(options.get("lasers", [0, 1])))
        roi = Roi(
            diameter=_positive(options, "roiDiameter", Roi().diameter),
            height=_positive(options, "roiHeight", Roi().height),
        )

        def triangulated(count: int) -> None:
            if should_cancel():
                raise Cancelled()
            share = LOAD_END * (0.3 + 0.7 * count / len(steps))
            progress.at("backproject", share, f"triangulated step {count} of {len(steps)}")

        cloud = scan_points(steps, calibration, lasers, roi, progress=triangulated)
        if len(cloud.points) < MIN_POINTS:
            raise EmptyResult(
                f"the lasers gave {len(cloud.points)} points; check that they light the object, "
                "the room is dim enough to see them, and the object is inside the scan area"
            )

        want_color = bool(params.get("color", True)) and cloud.colors is not None
        quality = str(params.get("quality", "balanced"))
        progress.at("mesh", LOAD_END, "meshing the point cloud")
        out_dir.mkdir(parents=True, exist_ok=True)
        points_path = out_dir / "points.ply"
        mesh = mesh_cloud(cloud, quality, want_color, points_path)
        if should_cancel():
            raise Cancelled()

        progress.at("write", MESH_END, "writing outputs")
        from ..outputs.export import write_all
        from ..outputs.mesh_export import finish_fused_mesh

        mesh = finish_fused_mesh(mesh, quality)
        vertices = np.asarray(mesh.vertices, dtype=np.float64)
        triangles = np.asarray(mesh.triangles, dtype=np.int64)
        colors = None
        if want_color and mesh.has_vertex_colors():
            colors = np.clip(np.asarray(mesh.vertex_colors) * 255.0 + 0.5, 0, 255).astype(np.uint8)
        result = write_all(out_dir, "scan", vertices, triangles, colors=colors)
        result["pointCloudPath"] = str(points_path)
        if calibration.source == "nominal":
            result["warnings"] = ["uncalibrated"]
        elif calibration.measured:
            # Triangulated against a chessboard calibration: real millimeters.
            # An empty-platform one fits only the lasers, so it claims nothing.
            result["measured"] = True
        progress.at("write", 1.0, "done")
        return result


def mesh_cloud(cloud: ScanCloud, quality: str, want_color: bool, points_path: Path) -> Any:
    """A watertight surface over the scan's points, in meters in the export
    frame. Writes the cleaned point cloud on the way."""
    from ..fusion.tsdf_volume import require_open3d

    o3d = require_open3d()
    pcd = o3d.geometry.PointCloud()
    pcd.points = o3d.utility.Vector3dVector(cloud.points / 1000.0)
    if want_color and cloud.colors is not None:
        pcd.colors = o3d.utility.Vector3dVector(cloud.colors.astype(np.float64) / 255.0)
    # Each point's direction to the camera that saw it rides in the normals
    # slot through the downsample (which averages it per voxel) and the
    # outlier pass, so it still matches each point afterwards.
    pcd.normals = o3d.utility.Vector3dVector(cloud.views())
    pcd = pcd.voxel_down_sample(VOXEL_M)
    pcd, _ = pcd.remove_statistical_outlier(nb_neighbors=20, std_ratio=2.0)
    views = np.asarray(pcd.normals).copy()

    # Normals face the camera that saw each point: the camera only sees
    # surface that faces it. Away from the axis would leave a flat top's
    # vertical normals to chance, and Poisson doubles the surface there.
    pcd.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=NORMAL_RADIUS_M, max_nn=30))
    normals = np.asarray(pcd.normals)
    flip = np.einsum("ij,ij->i", normals, views) < 0
    normals[flip] *= -1.0
    pcd.normals = o3d.utility.Vector3dVector(normals)

    viewer = pcd.rotate(VIEWER_FROM_PLATFORM, center=(0.0, 0.0, 0.0))
    o3d.io.write_point_cloud(str(points_path), viewer)

    mesh, densities = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(
        viewer, depth=POISSON_DEPTH.get(quality, POISSON_DEPTH["balanced"])
    )
    densities = np.asarray(densities)
    if len(densities):
        mesh.remove_vertices_by_mask(densities < np.quantile(densities, LOW_DENSITY_SHARE))
    # Poisson closes the open bottom with a skin past the points; cut what
    # lies outside their bounds.
    box = viewer.get_axis_aligned_bounding_box()
    return mesh.crop(box)


def _lasers(value: Any) -> list[int]:
    if not isinstance(value, list) or not value or any(v not in (0, 1) for v in value):
        raise InvalidParams("ciclop.lasers must list laser 0, laser 1, or both")
    return sorted(set(int(v) for v in value))


def _positive(options: dict[str, Any], key: str, default: float) -> float:
    value = options.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not value > 0:
        raise InvalidParams(f"ciclop.{key} must be a positive number of millimeters")
    return float(value)
