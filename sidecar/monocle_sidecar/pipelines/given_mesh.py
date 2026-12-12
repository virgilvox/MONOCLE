"""A surface fused in the app, finished and exported here.

The depth camera on the Ciclop's turntable is fused stop by stop in the
app's fusion worker, on the GPU, each stop placed by its motor angle
(docs/FUSION-PLAN.md, phase 3). The worker's mesh arrives staged in the
session as ``fused-mesh.ply`` beside ``depth-turntable.json``, the record of
the axis and the stops. This engine hands that mesh to the walk recipe's
finish and export stages like any other engine's fused mesh.

The mesh is in metres in the object frame, which is the camera frame at
angle 0: the first stop's camera frame, as the turntable hull gives its mesh.
It holds only what stood in the cylinder over the platform, so the finish
stage has no support surface to cut (``isolated``).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np

from ..errors import EmptyResult, InvalidParams

FUSED_MESH_FILE = "fused-mesh.ply"
RECORD_FILE = "depth-turntable.json"
RECORD_VERSION = 1
# A stop whose median frame read less than this share of the image is worth
# a warning: the object was out of range or the sensor was covered.
LOW_VALID_SHARE = 0.05


def has_given_mesh(frames_dir: Path | str) -> bool:
    """Whether the session holds a surface fused in the app."""
    return (Path(frames_dir) / FUSED_MESH_FILE).is_file()


def read_record(frames_dir: Path | str) -> dict[str, Any]:
    """The depth turntable record, checked for what this engine reads."""
    path = Path(frames_dir) / RECORD_FILE
    if not path.is_file():
        raise InvalidParams(f"{FUSED_MESH_FILE} has no {RECORD_FILE} beside it")
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise InvalidParams(f"{RECORD_FILE} cannot be read: {error}") from error
    if not isinstance(record, dict) or record.get("version") != RECORD_VERSION:
        raise InvalidParams(f"{RECORD_FILE} is not a version {RECORD_VERSION} record")
    stops = record.get("stops")
    if not isinstance(stops, list) or not stops:
        raise InvalidParams(f"{RECORD_FILE} lists no stops")
    for stop in stops:
        pose = np.asarray(stop.get("pose") if isinstance(stop, dict) else None, dtype=np.float64)
        if pose.shape != (4, 4) or not np.all(np.isfinite(pose)):
            raise InvalidParams(f"{RECORD_FILE} has a stop without a 4x4 pose")
    return record


class GivenMeshFusion:
    """The walk recipe's engine for a surface fused in the app."""

    # All the work, such as it is, happens in finish.
    finish_share = 1.0
    # Only the object was fused: nothing to cut away afterwards.
    isolated = True

    def __init__(self, frames_dir: Path | str) -> None:
        self._frames_dir = Path(frames_dir)
        self._record = read_record(self._frames_dir)
        self.frame_count = 0
        self.tracking = "tracking"

    @property
    def placed_poses(self) -> dict[int, np.ndarray]:
        """Camera from object per stop: the inverse of the recorded camera-to-object pose."""
        return {
            index: np.linalg.inv(np.asarray(stop["pose"], dtype=np.float64))
            for index, stop in enumerate(self._record["stops"])
        }

    @property
    def warnings(self) -> list[str]:
        stops = self._record["stops"]
        dim = [stop for stop in stops if float(stop.get("valid", 1.0)) < LOW_VALID_SHARE]
        if not dim:
            return []
        return [
            f"{len(dim)} of {len(stops)} stops read almost no depth: the object may be nearer "
            "than the sensor's 0.6 m, or out of its view."
        ]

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
            raise EmptyResult(
                "the depth camera fused no surface over the platform. Check that the object stands "
                "near the middle of the platform, in the depth camera's view, at least 0.6 m away."
            )
        report(1.0, "fused surface read")
        return mesh
