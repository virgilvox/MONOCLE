"""Standing the finished mesh upright.

A scan is fused in the frame of one camera (the first frame's, or the
turntable camera's at angle 0), so it is exported tilted by however far that
camera looked down. Where the scan knows which way is up, the mesh is turned
so up is the export frame's up. Only a rotation about the origin: the
surface itself does not change.

Up comes from, in order of trust:

1. the engine: a turntable's calibrated axis (the depth camera's record, or
   the Ciclop geometry's platform normal);
2. the support plane finishing cut away (the table the object stood on);
3. the axis the cameras circled;
4. the cameras' horizon (:func:`horizon_up`): a hand-held camera barely
   rolls, so its sideways axis stays level and up is square to all of them.

A scan with none of these is left as fused. A room never gets the horizon:
on ICL-NUIM kt0, a room path with a steady roll, it was 26 degrees off
where the fused frame was level.
"""

from __future__ import annotations

from typing import Any

import numpy as np

# Up in the fusion frame: OpenCV camera axes, y down. ``to_viewer_frame``
# turns this into the export frame's +y.
FUSION_UP = np.array([0.0, -1.0, 0.0])
# The horizon is trusted only when the cameras' sideways axes lie close to one
# plane (smallest over middle eigenvalue of their scatter) and swing far
# enough in it (middle eigenvalue per camera; 0.1 is about 18 degrees either
# way). Measured on TUM teddy, cabinet, long office and structure far
# (12 December 2026): 0.8 to 4.2 degrees from true up, where the first
# camera's frame was 16 to 41 degrees off; flatness 0.033 or less.
HORIZON_MAX_FLATNESS = 0.05
HORIZON_MIN_SWING = 0.1


def choose_up(declared: Any, support_normal: Any, path_axis: Any, horizon: Any = None) -> np.ndarray | None:
    """The first usable up of ``declared`` (the engine's), ``support_normal``,
    ``path_axis`` and ``horizon``, as a unit vector; None when there is none."""
    for candidate in (declared, support_normal, path_axis, horizon):
        if candidate is None:
            continue
        vector = np.asarray(candidate, dtype=np.float64).reshape(-1)
        norm = float(np.linalg.norm(vector)) if vector.shape == (3,) else 0.0
        if np.isfinite(norm) and norm > 1e-9:
            return vector / norm
    return None


def horizon_up(cfws: list[np.ndarray]) -> np.ndarray | None:
    """Up as the direction square to every camera's sideways (x) axis, signed
    to agree with the cameras' own up; None when the cameras did not turn
    enough to pin it down. ``cfws`` are camera-from-world poses."""
    if len(cfws) < 3:
        return None
    rotations = [np.asarray(pose, dtype=np.float64)[:3, :3] for pose in cfws]
    sideways = np.array([r[0] for r in rotations])
    downs = np.array([r[1] for r in rotations])
    values, vectors = np.linalg.eigh(sideways.T @ sideways)
    if values[1] <= 0 or values[0] / values[1] > HORIZON_MAX_FLATNESS:
        return None
    if values[1] / len(rotations) < HORIZON_MIN_SWING:
        return None
    up = vectors[:, 0]
    return up if up @ -downs.mean(axis=0) >= 0 else -up


def level_rotation(up: np.ndarray) -> np.ndarray:
    """The smallest rotation taking ``up`` to :data:`FUSION_UP`, so the
    camera's heading is kept as far as it can be."""
    a = np.asarray(up, dtype=np.float64) / np.linalg.norm(up)
    b = FUSION_UP
    axis = np.cross(a, b)
    s = float(np.linalg.norm(axis))
    c = float(np.dot(a, b))
    if s < 1e-12:
        if c > 0:
            return np.eye(3)
        # Upside down: half a turn about the camera's x axis.
        return np.diag([1.0, -1.0, -1.0])
    k = axis / s
    skew = np.array([[0.0, -k[2], k[1]], [k[2], 0.0, -k[0]], [-k[1], k[0], 0.0]])
    return np.eye(3) + s * skew + (1.0 - c) * (skew @ skew)


def level_mesh(mesh: Any, up: np.ndarray | None) -> np.ndarray:
    """Rotate an Open3D mesh in place so ``up`` points up; returns the
    rotation (identity when ``up`` is None)."""
    if up is None:
        return np.eye(3)
    rotation = level_rotation(up)
    mesh.rotate(rotation, center=(0.0, 0.0, 0.0))
    return rotation
