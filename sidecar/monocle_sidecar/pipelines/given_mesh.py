"""A surface fused in the app, finished and exported here.

The depth camera is fused in the app's fusion worker, on the GPU: on the
Ciclop's turntable stop by stop, each stop placed by its motor angle
(docs/FUSION-PLAN.md, phase 3), or held in the hand, each frame placed by
markerless tracking (phase 5). The worker's mesh arrives staged in the
session as ``fused-mesh.ply`` beside a record of how it was fused
(given_records.py). This engine hands that mesh to the walk recipe's finish
and export stages like any other engine's fused mesh.

The mesh is in metres in the scan frame: the camera frame at angle 0 on the
turntable, the first frame's camera for a hand-held scan.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..errors import EmptyResult, InvalidParams
from .given_records import read_given_record

FUSED_MESH_FILE = "fused-mesh.ply"


def has_given_mesh(frames_dir: Path | str) -> bool:
    """Whether the session holds a surface fused in the app."""
    return (Path(frames_dir) / FUSED_MESH_FILE).is_file()


class GivenMeshFusion:
    """The walk recipe's engine for a surface fused in the app."""

    # All the work, such as it is, happens in finish.
    finish_share = 1.0

    def __init__(self, frames_dir: Path | str) -> None:
        self._frames_dir = Path(frames_dir)
        self._record = read_given_record(self._frames_dir)
        self.frame_count = 0
        self.tracking = "tracking"

    @property
    def isolated(self) -> bool:
        """Finishing has nothing to cut away (see ``GivenRecord.isolated``)."""
        return self._record.isolated

    @property
    def placed_poses(self) -> dict[int, np.ndarray]:
        """Camera from scan frame per stop or placed frame: the inverse of each recorded pose."""
        return {index: np.linalg.inv(pose) for index, pose in self._record.poses.items()}

    @property
    def warnings(self) -> list[str]:
        return list(self._record.warnings)

    @property
    def up(self) -> np.ndarray | None:
        """Up in the scan frame, when the record knows it (finishing/level)."""
        return self._record.up

    def add_frame(self, _image_path: Path) -> None:
        raise InvalidParams("a mesh fused in the app takes no frames")

    def mesh(self) -> None:
        return None

    def finish(self, progress: Any = None) -> Any:
        from ..fusion.tsdf_volume import require_open3d

        report = progress or (lambda _ratio, _message: None)
        report(0.1, "reading the fused surface")
        mesh = require_open3d().io.read_triangle_mesh(str(self._frames_dir / FUSED_MESH_FILE))
        if len(mesh.triangles) == 0:
            raise EmptyResult(self._record.empty_message)
        report(1.0, "fused surface read")
        return mesh
