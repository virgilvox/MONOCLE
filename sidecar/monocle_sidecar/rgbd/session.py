"""The RGB-D session folder: an ordinary capture folder plus depth.

Every depth source (an imported recording, a live camera) writes the same
layout, so one reconstruction reads them all and the RGB-only engines still
run on the color frames:

    frame_00000.png      color, as in every capture
    depth_00000.png      16-bit depth in millimeters, registered to the color
                         frame (same size and intrinsics); 0 is no reading
    intrinsics.json      the color camera's fx, fy, cx, cy, width, height
    rgbd.json            {"source": "...", "depth_unit_m": 0.001}
    sensor_poses.json    optional: {"0": 4x4 camera-from-world, ...} from a
                         device that tracks itself (ARKit), in meters

Millimeters in 16 bits reach 65 m at 1 mm steps, more than any consumer
sensor, and PNG keeps them lossless.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..core.project import INTRINSICS_FILE

DEPTH_UNIT_M = 0.001
META_FILE = "rgbd.json"
POSES_FILE = "sensor_poses.json"
DEPTH_GLOB = "depth_*.png"


def frame_name(index: int) -> str:
    return f"frame_{index:05d}.png"


def depth_name(index: int) -> str:
    return f"depth_{index:05d}.png"


@dataclass
class RgbdFrame:
    """One color frame with registered metric depth."""

    rgb: np.ndarray  # (H, W, 3) uint8
    depth_m: np.ndarray  # (H, W) float32 meters, 0 = no reading
    k: np.ndarray  # (3, 3) color intrinsics
    pose: np.ndarray | None = None  # camera-from-world from the device, if any


def is_rgbd(folder: Path) -> bool:
    """Whether ``folder`` holds an RGB-D session."""
    return (Path(folder) / META_FILE).exists()


def depth_to_png(depth_m: np.ndarray) -> np.ndarray:
    """Meters to the stored 16-bit millimeters (clipped, 0 kept as no reading)."""
    mm = np.round(np.nan_to_num(depth_m, nan=0.0, posinf=0.0, neginf=0.0) / DEPTH_UNIT_M)
    return np.clip(mm, 0, np.iinfo(np.uint16).max).astype(np.uint16)


def depth_from_png(stored: np.ndarray) -> np.ndarray:
    return (np.asarray(stored, dtype=np.float32) * np.float32(DEPTH_UNIT_M)).astype(np.float32)


class SessionWriter:
    """Writes frames into a session folder, numbering them from 0."""

    def __init__(self, folder: Path, source: str) -> None:
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self._source = source
        self._count = 0
        self._poses: dict[str, list[list[float]]] = {}
        self._k: np.ndarray | None = None

    def add(self, frame: RgbdFrame) -> int:
        from PIL import Image

        if frame.depth_m.shape != frame.rgb.shape[:2]:
            raise ValueError(f"depth {frame.depth_m.shape} is not registered to color {frame.rgb.shape[:2]}")
        if self._k is None:
            self._k = np.asarray(frame.k, dtype=np.float64)
            self._write_meta(frame.rgb.shape[1], frame.rgb.shape[0])
        index = self._count
        Image.fromarray(frame.rgb).save(self.folder / frame_name(index))
        Image.fromarray(depth_to_png(frame.depth_m)).save(self.folder / depth_name(index))
        if frame.pose is not None:
            self._poses[str(index)] = np.asarray(frame.pose, dtype=np.float64).tolist()
            (self.folder / POSES_FILE).write_text(json.dumps(self._poses), encoding="utf-8")
        self._count += 1
        return index

    def _write_meta(self, width: int, height: int) -> None:
        assert self._k is not None
        write_session_meta(self.folder, self._k, width, height, {"source": self._source})


def write_session_meta(
    folder: Path, k: np.ndarray, width: int, height: int, meta: dict[str, object]
) -> None:
    """Write ``intrinsics.json`` (the color camera) and ``rgbd.json``, which
    marks the folder as an RGB-D session. ``meta`` must name a ``source``;
    other keys are kept as a record of how the depth was made."""
    k = np.asarray(k, dtype=np.float64)
    intrinsics = {
        "fx": float(k[0, 0]),
        "fy": float(k[1, 1]),
        "cx": float(k[0, 2]),
        "cy": float(k[1, 2]),
        "width": int(width),
        "height": int(height),
    }
    (Path(folder) / INTRINSICS_FILE).write_text(json.dumps(intrinsics), encoding="utf-8")
    record = {**meta, "depth_unit_m": DEPTH_UNIT_M}
    (Path(folder) / META_FILE).write_text(json.dumps(record), encoding="utf-8")


class Session:
    """Reads a session folder written by :class:`SessionWriter`."""

    def __init__(self, folder: Path) -> None:
        self.folder = Path(folder)
        if not is_rgbd(self.folder):
            raise FileNotFoundError(f"{self.folder} is not an RGB-D session (no {META_FILE})")
        meta = json.loads((self.folder / META_FILE).read_text(encoding="utf-8"))
        self.source = str(meta.get("source", "unknown"))
        intr = json.loads((self.folder / INTRINSICS_FILE).read_text(encoding="utf-8"))
        self.k = np.array([[intr["fx"], 0, intr["cx"]], [0, intr["fy"], intr["cy"]], [0, 0, 1]], dtype=np.float64)
        self.size = (int(intr["width"]), int(intr["height"]))
        poses_file = self.folder / POSES_FILE
        raw = json.loads(poses_file.read_text(encoding="utf-8")) if poses_file.exists() else {}
        self.sensor_poses = {int(i): np.asarray(p, dtype=np.float64) for i, p in raw.items()}
        self.count = len(sorted(self.folder.glob(DEPTH_GLOB)))

    def frame(self, index: int) -> RgbdFrame:
        from PIL import Image

        with Image.open(self.folder / frame_name(index)) as handle:
            rgb = np.asarray(handle.convert("RGB"), dtype=np.uint8)
        with Image.open(self.folder / depth_name(index)) as handle:
            depth = depth_from_png(np.asarray(handle))
        return RgbdFrame(rgb, depth, self.k.copy(), self.sensor_poses.get(index))
