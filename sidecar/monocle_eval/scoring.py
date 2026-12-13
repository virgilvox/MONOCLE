"""Scoring one run: the exported mesh against the fixture's true object, and
the depth model's drift against true depth.

Surfaces are compared twice. "Tracked" aligns the mesh by the similarity that
best maps the estimated camera track onto the true one, so it charges pose
and scale error as well as shape. "Refined" adds a rigid ICP on top and
measures shape alone.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from .align import Alignment, transform_points
from .depth_sources import RecordingDepth, stride_for
from .fixtures import Fixture
from .metrics import depth_drift, mesh_health, object_region, surface_metrics

# F-score distance threshold.
TAU_M = 0.005
_SAMPLES = 30_000
# The object crop: its true bounds grown by this margin.
_CROP_MARGIN_M = 0.02
# Points at or below this height belong to the plate or table, not the object.
_FLOOR_Z_M = 0.003
_ICP_MAX_DIST_M = 0.01


def score_mesh(
    fixture: Fixture, mesh_path: Path, alignment: Alignment | None, export_from_fused: Any = None
) -> tuple[dict, dict | None]:
    """``(health, surface)`` for an exported mesh; surface is None without a
    track to align by or with an empty mesh.

    Exports are levelled, turned y up and stood on the origin; the track lives
    in the fusion (OpenCV) frame. ``export_from_fused`` (the result's
    ``exportFromFused``) is undone; without it only the y-up turn is, which is
    its own inverse.
    """
    import trimesh

    from monocle_sidecar.outputs.mesh_export import to_viewer_frame

    recon = trimesh.load(mesh_path, force="mesh", process=False)
    if export_from_fused is None:
        recon.vertices = to_viewer_frame(np.asarray(recon.vertices))
    else:
        recon.vertices = transform_points(np.linalg.inv(np.asarray(export_from_fused)), np.asarray(recon.vertices))
    health = mesh_health(np.asarray(recon.vertices), np.asarray(recon.faces))
    if alignment is None or len(recon.faces) == 0:
        return health, None

    truth_mesh = trimesh.load(fixture.object_mesh_path, force="mesh")
    truth = _sample(truth_mesh, _SAMPLES)
    # The base rests on the plate and is never seen; do not count it as missed.
    truth = truth[truth[:, 2] > _FLOOR_Z_M]
    points = transform_points(alignment.matrix, _sample(recon, _SAMPLES))
    lo, hi = truth_mesh.bounds
    region = object_region(points, lo, hi, _CROP_MARGIN_M, _FLOOR_Z_M)
    on_object = points[region]
    surface: dict[str, Any] = {
        "outside_fraction": float(1.0 - region.mean()),
        "scale": alignment.scale,
        "tracked": surface_metrics(on_object, truth, TAU_M),
        "refined": None,
    }
    if len(on_object) >= 100:
        surface["refined"] = surface_metrics(_icp(on_object, truth), truth, TAU_M)
    return health, surface


def recorded_depth_drift(fixture: Fixture, runner: RecordingDepth) -> dict[str, Any]:
    """How far the recorded model depth strays from true depth on the object."""
    depths, masks = {}, {}
    for index in runner.outputs:
        depth = fixture.depth(index)
        step = stride_for(*depth.shape)
        depths[index] = depth[::step, ::step]
        masks[index] = fixture.mask(index)[::step, ::step]
    return depth_drift(runner.outputs, depths, masks)


def _sample(mesh: Any, count: int) -> np.ndarray:
    import trimesh

    points, _ = trimesh.sample.sample_surface(mesh, count, seed=0)
    return np.asarray(points, dtype=np.float64)


def _icp(source: np.ndarray, target: np.ndarray) -> np.ndarray:
    """Rigidly refine ``source`` onto ``target``."""
    import open3d as o3d

    src = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(source))
    tgt = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(target))
    reg = o3d.pipelines.registration.registration_icp(
        src,
        tgt,
        _ICP_MAX_DIST_M,
        np.eye(4),
        o3d.pipelines.registration.TransformationEstimationPointToPoint(),
    )
    return transform_points(np.asarray(reg.transformation), source)
