"""The scan engine for a Ciclop turntable scan without lasers.

Frames are collected as they come; everything happens in ``finish``, because
the geometry is corrected from all the views together:

1. the stock geometry, or the scanner's calibration, as the starting point;
2. the platform's axis, center and turn direction corrected so the views'
   object masks agree (:mod:`.silhouette_fit`);
3. the visual hull at 1.5 mm, its surface, its colors (:mod:`.hull`).

The mesh is given in the first view's camera frame, in meters, as every
other engine gives it. It holds only the object (the hull starts at the
platform surface), so the finish stage's support cut is skipped
(``isolated``).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..errors import EmptyResult, InvalidParams
from .calibration import nominal
from .hull import color_from_views, hull_surface, visual_hull
from .silhouette_fit import fit_geometry
from .turntable import Geometry, geometry_from_calibration, read_turntable


class TurntableHullFusion:
    # Most of the work is in finish.
    finish_share = 0.7
    # The mesh is only the object: nothing to cut away afterwards.
    isolated = True

    def __init__(self, frames_dir: Path, mask_provider: Any) -> None:
        self._up: np.ndarray | None = None
        self._record = read_turntable(frames_dir)
        self._mask_provider = mask_provider
        self._rgbs: list[np.ndarray] = []
        self._masks: list[np.ndarray | None] = []
        self._angles: list[float] = []
        self._placed: dict[int, np.ndarray] = {}
        self.geometry: Geometry | None = None
        self.frame_count = 0
        self.tracking = "tracking"

    @property
    def placed_poses(self) -> dict[int, np.ndarray]:
        return self._placed

    @property
    def up(self) -> np.ndarray | None:
        """The platform's up in the mesh's frame, once finished (finishing/level)."""
        return self._up

    def add_frame(self, image_path: Path) -> None:
        from PIL import Image

        index = int(Path(image_path).stem.split("_")[-1])
        if index >= len(self._record.angles_deg):
            raise InvalidParams(f"frame {index} has no turntable angle; the scan's angle record is incomplete")
        with Image.open(image_path) as handle:
            rgb = np.asarray(handle.convert("RGB"), dtype=np.uint8)
        self._rgbs.append(rgb)
        self._masks.append(self._mask_provider(Path(image_path), rgb))
        self._angles.append(float(self._record.angles_deg[index]))
        self.frame_count += 1

    def mesh(self) -> None:
        return None

    def finish(self, progress: Any = None) -> Any:
        report = progress or (lambda _ratio, _message: None)
        seen = sum(mask is not None for mask in self._masks)
        if seen < 3:
            raise EmptyResult(
                f"the object was found in only {seen} of {len(self._masks)} views. Check it sits on the "
                "platform in view, and capture the empty platform before placing it."
            )
        height, width = self._rgbs[0].shape[:2]
        calibration = self._record.calibration
        # Only the chessboard sweep measures the camera and platform; an
        # empty-platform calibration fits the lasers alone, so its geometry is
        # still searched from the views.
        measured = calibration is not None and calibration.measured
        base = geometry_from_calibration(calibration if measured else nominal(width, height), width, height)
        report(0.05, "fitting the platform to the views")
        geometry = fit_geometry(base, self._masks, self._angles, search=not measured)
        self.geometry = geometry
        report(0.6, "carving the shape from its outlines")
        occupancy, grid = visual_hull(self._masks, self._angles, geometry)
        report(0.8, "building the surface")
        mesh = hull_surface(occupancy, grid)
        if mesh is None or len(mesh.triangles) == 0:
            raise EmptyResult(
                "the views' outlines share no shape: the object may have moved on the platform, or the "
                "scanner's camera was moved after calibration."
            )
        color_from_views(mesh, self._rgbs, self._masks, self._angles, geometry)
        report(0.95, "placing the views")
        first = geometry.camera_from_object(self._angles[0])
        # The platform's normal (object z) in the frame the mesh ends up in.
        self._up = first[:3, :3] @ np.array([0.0, 0.0, 1.0])
        mesh.transform(first)
        mesh.scale(0.001, center=(0.0, 0.0, 0.0))
        to_object = np.linalg.inv(first)
        for position, angle in enumerate(self._angles):
            pose = geometry.camera_from_object(angle) @ to_object
            pose[:3, 3] /= 1000.0
            self._placed[position] = pose
        return mesh
