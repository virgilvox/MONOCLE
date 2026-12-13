"""An incremental TSDF volume: integrate posed depth frames one at a time,
extract the surface whenever it is wanted.

The live engine extracts after every frame for the preview; batch recipes
integrate everything and extract once. Both go through this class, so live and
offline fuse identically.

Open3D is imported on construction with its log level turned down: it logs to
stdout, which is the JSON-RPC channel.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import numpy as np

from ..errors import MissingComponent

if TYPE_CHECKING:
    from .frames import PosedDepthFrame

OPEN3D_HINT = (
    "TSDF fusion needs Open3D. Install the 'reconstruct' extra: "
    "pip install 'monocle-sidecar[reconstruct]'."
)


def require_open3d() -> Any:
    """Import Open3D quietly, or raise a message naming the extra to install."""
    try:
        import open3d as o3d
    except ImportError as exc:
        raise MissingComponent(OPEN3D_HINT) from exc
    o3d.utility.set_verbosity_level(o3d.utility.VerbosityLevel.Error)
    return o3d


class TsdfVolume:
    """A scalable (hashed) TSDF volume in meters.

    Args:
        voxel_size: voxel edge length.
        sdf_trunc: signed-distance truncation band.
        depth_trunc: depth at or beyond this is ignored; keep it above the
            farthest surface you want fused.
        color: fuse RGB. Frames without color then contribute black.
    """

    def __init__(self, voxel_size: float, sdf_trunc: float, depth_trunc: float, color: bool = True) -> None:
        o3d = require_open3d()
        self._o3d = o3d
        integration = o3d.pipelines.integration
        self._volume = integration.ScalableTSDFVolume(
            voxel_length=float(voxel_size),
            sdf_trunc=float(sdf_trunc),
            color_type=integration.TSDFVolumeColorType.RGB8 if color else integration.TSDFVolumeColorType.NoColor,
        )
        self.voxel_size = float(voxel_size)
        self.sdf_trunc = float(sdf_trunc)
        self.depth_trunc = float(depth_trunc)
        self.color = color
        self.frames = 0

    def integrate(self, frame: PosedDepthFrame) -> None:
        """Fuse one frame. ``frame.pose`` is camera-from-world."""
        o3d = self._o3d
        intr = frame.intrinsics
        pinhole = o3d.camera.PinholeCameraIntrinsic(
            width=int(intr["width"]),
            height=int(intr["height"]),
            fx=float(intr["fx"]),
            fy=float(intr["fy"]),
            cx=float(intr["cx"]),
            cy=float(intr["cy"]),
        )
        depth = np.ascontiguousarray(frame.depth, dtype=np.float32)
        if self.color and frame.color is not None:
            color = np.ascontiguousarray(frame.color, dtype=np.uint8)
        else:
            color = np.zeros((*depth.shape, 3), dtype=np.uint8)
        rgbd = o3d.geometry.RGBDImage.create_from_color_and_depth(
            o3d.geometry.Image(color),
            o3d.geometry.Image(depth),
            depth_scale=1.0,
            depth_trunc=self.depth_trunc,
            convert_rgb_to_intensity=False,
        )
        self._volume.integrate(rgbd, pinhole, np.ascontiguousarray(frame.pose, dtype=np.float64))
        self.frames += 1

    def extract(self) -> Any | None:
        """The fused surface as an Open3D TriangleMesh with normals, or None
        before any frame has been integrated."""
        if self.frames == 0:
            return None
        mesh = self._volume.extract_triangle_mesh()
        mesh.compute_vertex_normals()
        return mesh
