"""Fusion strategies (TSDF, point-map merge) that consume posed depth frames.

Kept separate from the geometry backends so any reconstruction model can pair
with any fusion strategy. The public surface is:

- frames.PosedDepthFrame: a depth frame plus its intrinsics and camera-from-world
  pose, the unit every strategy integrates.
- tsdf_volume.TsdfVolume: an incremental Open3D scalable TSDF volume, shared by
  the live engine and every batch recipe.
- tsdf.integrate_depth_frames: fuse a list of posed frames and extract once;
  tsdf.suggest_fusion_params sizes the voxel to depth in arbitrary units.
- cleanup.clean_mesh: repair a fused mesh, keep its largest component, and
  optionally smooth and decimate it.

Writing files is not fusion: see the ``outputs`` package.

The Open3D-backed functions defer their heavy imports and raise a clear error
naming the 'reconstruct' extra when Open3D is not installed.
"""
