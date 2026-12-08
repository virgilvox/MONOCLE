"""Batch TSDF fusion: a list of posed depth frames in, one mesh out.

A thin wrapper over :class:`fusion.tsdf_volume.TsdfVolume` for recipes that
have every frame up front, plus the scale-aware parameter choice for depth in
arbitrary units.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .tsdf_volume import TsdfVolume

if TYPE_CHECKING:
    from .frames import PosedDepthFrame

_METRIC_DEFAULTS = {"voxel_size": 0.004, "sdf_trunc": 0.02, "depth_trunc": 3.0}


def integrate_depth_frames(
    frames: list[PosedDepthFrame],
    voxel_size: float = 0.004,
    sdf_trunc: float = 0.02,
    depth_trunc: float = 3.0,
) -> Any:
    """Fuse posed depth frames and extract the mesh once.

    The volume fuses color when any frame has it. ``depth_trunc`` must sit above
    the farthest surface wanted; Open3D silently drops depth beyond it.

    Raises:
        RuntimeError: if Open3D is not installed.
        ValueError: if ``frames`` is empty.
    """
    if not frames:
        raise ValueError("integrate_depth_frames needs at least one frame.")
    volume = TsdfVolume(
        voxel_size, sdf_trunc, depth_trunc, color=any(frame.color is not None for frame in frames)
    )
    for frame in frames:
        volume.integrate(frame)
    return volume.extract()


def suggest_fusion_params(frames: list[PosedDepthFrame]) -> dict[str, float]:
    """Scale-appropriate TSDF parameters from the frames' own depth statistics.

    The metric defaults assume a small object in meters. Depth in arbitrary
    units (Depth Anything 3's relative depth) would make those constants far too
    fine or too coarse, so the voxel is sized to about 1/256 of the median depth
    and the truncation band to five voxels. Falls back to the metric defaults
    when the depths carry no signal.
    """
    import numpy as np

    samples = []
    for frame in frames:
        depth = np.asarray(frame.depth, dtype=np.float64)
        valid = depth[depth > 0]
        if valid.size:
            step = max(1, valid.size // 4096)
            samples.append(valid[::step])
    if not samples:
        return dict(_METRIC_DEFAULTS)
    depths = np.concatenate(samples)
    characteristic = float(np.median(depths))
    if not np.isfinite(characteristic) or characteristic <= 0:
        return dict(_METRIC_DEFAULTS)
    voxel = characteristic / 256.0
    return {
        "voxel_size": voxel,
        "sdf_trunc": 5.0 * voxel,
        "depth_trunc": float(np.quantile(depths, 0.995)) * 1.25,
    }
