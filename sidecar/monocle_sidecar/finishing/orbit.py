"""How far around the subject the cameras went.

A multi-view scan sees only what its cameras saw. When every camera sat in
a narrow arc, the far side of the subject was never seen and the result is
a relief of one side, however well the views were fused. The common way to
end up there is scanning yourself: the camera is held at arm's length and
turns with you, so the room moves and you do not (a user's self-scan of
52 frames, Dec 2026: every view within 42 degrees of the first).

The arc is the widest angle between two cameras as seen from the centre of
the fused mesh. Cameras inside the mesh's bounds are a room scan looking
outward, where the arc means nothing, and are not judged.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np

# An orbit narrower than this saw one side only (ScanWarning in packages/protocol).
NARROW_ORBIT = "narrow-orbit"
MIN_ORBIT_DEG = 90.0
MIN_CAMERAS = 3


def camera_centres(cfws: Sequence[np.ndarray]) -> np.ndarray:
    """World positions of cameras given camera-from-world poses."""
    return np.array([-np.asarray(p)[:3, :3].T @ np.asarray(p)[:3, 3] for p in cfws], dtype=np.float64)


def orbit_degrees(centres: np.ndarray, subject: np.ndarray) -> float:
    """The widest angle between two cameras seen from ``subject``."""
    directions = np.asarray(centres, dtype=np.float64) - np.asarray(subject, dtype=np.float64)
    directions /= np.maximum(np.linalg.norm(directions, axis=1, keepdims=True), 1e-12)
    cosines = np.clip(directions @ directions.T, -1.0, 1.0)
    return float(np.degrees(np.arccos(cosines.min())))


def orbit_warnings(vertices: np.ndarray, cfws: Sequence[np.ndarray]) -> list[str]:
    """``[NARROW_ORBIT]`` when the cameras circled less than
    :data:`MIN_ORBIT_DEG` of the subject, else nothing."""
    vertices = np.asarray(vertices, dtype=np.float64)
    if len(cfws) < MIN_CAMERAS or len(vertices) == 0:
        return []
    low, high = vertices.min(axis=0), vertices.max(axis=0)
    centres = camera_centres(cfws)
    inside = np.all((centres >= low) & (centres <= high), axis=1)
    if inside.mean() > 0.5:
        return []
    return [NARROW_ORBIT] if orbit_degrees(centres, (low + high) / 2.0) < MIN_ORBIT_DEG else []
