"""Turn recordings from other tools into RGB-D sessions (:mod:`.session`).

TUM RGB-D layout (TUM, ETH3D SLAM): ``associated.txt`` pairs ``rgb/`` and
``depth/`` PNGs by timestamp, ``calibration.txt`` holds ``fx fy cx cy``, and
depth is 16-bit at 5000 units per meter.

Stray Scanner (iPhone and iPad LiDAR, MIT licensed, free): an export folder
with ``rgb.mp4``, ``depth/000000.png`` (16-bit millimeters, 256 x 192),
``confidence/000000.png`` (0 low, 1 medium, 2 high), ``camera_matrix.csv``
(the video's 3 x 3 intrinsics), and ``odometry.csv`` (``timestamp, frame, x,
y, z, qx, qy, qz, qw``: ARKit camera-to-world). ARKit cameras look down -Z
with +Y up; OpenCV's look down +Z with +Y down, so the pose is turned about
its x axis. The low-resolution depth is upsampled to the color size kept.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path

import numpy as np

from .session import RgbdFrame, SessionWriter

TUM_DEPTH_SCALE = 5000.0
# Stray depth below this confidence (0 low, 1 medium, 2 high) is dropped.
STRAY_MIN_CONFIDENCE = 1
# Stray color is kept at this width; its 1920 px video is far finer than
# its 256 px depth.
STRAY_WIDTH = 640
# ARKit camera axes to OpenCV's: flip y and z.
ARKIT_TO_OPENCV = np.diag([1.0, -1.0, -1.0, 1.0])


def quaternion_matrix(qx: float, qy: float, qz: float, qw: float) -> np.ndarray:
    """Rotation matrix of a unit quaternion (x, y, z, w)."""
    w, x, y, z = np.array([qw, qx, qy, qz], dtype=np.float64) / np.linalg.norm([qw, qx, qy, qz])
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def _rows(path: Path) -> list[list[str]]:
    lines = Path(path).read_text().splitlines()
    return [line.replace(",", " ").split() for line in lines if line.strip() and not line.startswith("#")]


def read_tum(folder: Path, every: int = 1) -> Iterator[RgbdFrame]:
    from PIL import Image

    folder = Path(folder)
    fx, fy, cx, cy = (float(v) for v in _rows(folder / "calibration.txt")[0][:4])
    k = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]], dtype=np.float64)
    for row in _rows(folder / "associated.txt")[::every]:
        with Image.open(folder / row[1]) as handle:
            rgb = np.asarray(handle.convert("RGB"), dtype=np.uint8)
        with Image.open(folder / row[3]) as handle:
            depth = (np.asarray(handle, dtype=np.float64) / TUM_DEPTH_SCALE).astype(np.float32)
        yield RgbdFrame(rgb, depth, k)


def arkit_pose(x: float, y: float, z: float, qx: float, qy: float, qz: float, qw: float) -> np.ndarray:
    """OpenCV camera-from-world from an ARKit camera-to-world row."""
    world_from_camera = np.eye(4)
    world_from_camera[:3, :3] = quaternion_matrix(qx, qy, qz, qw)
    world_from_camera[:3, 3] = (x, y, z)
    return np.linalg.inv(world_from_camera @ ARKIT_TO_OPENCV)


def read_stray(folder: Path, every: int = 1, width: int = STRAY_WIDTH) -> Iterator[RgbdFrame]:
    import cv2
    from PIL import Image

    folder = Path(folder)
    k_video = np.array([[float(v) for v in row] for row in _rows(folder / "camera_matrix.csv")[:3]])
    odometry = {}
    for row in _rows(folder / "odometry.csv"):
        try:
            odometry[int(float(row[1]))] = [float(v) for v in row[2:9]]
        except (ValueError, IndexError):
            continue  # the header
    video = cv2.VideoCapture(str(folder / "rgb.mp4"))
    try:
        index = 0
        while True:
            ok, bgr = video.read()
            if not ok:
                break
            depth_file = folder / "depth" / f"{index:06d}.png"
            if index % every == 0 and depth_file.exists():
                scale = width / bgr.shape[1]
                height = int(round(bgr.shape[0] * scale))
                rgb = cv2.cvtColor(cv2.resize(bgr, (width, height), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
                with Image.open(depth_file) as handle:
                    depth = np.asarray(handle, dtype=np.float32) / 1000.0
                confidence_file = folder / "confidence" / f"{index:06d}.png"
                if confidence_file.exists():
                    with Image.open(confidence_file) as handle:
                        depth = np.where(np.asarray(handle) >= STRAY_MIN_CONFIDENCE, depth, 0.0)
                depth = cv2.resize(depth.astype(np.float32), (width, height), interpolation=cv2.INTER_NEAREST)
                k = k_video.copy()
                k[:2] *= scale
                pose = arkit_pose(*odometry[index]) if index in odometry else None
                yield RgbdFrame(rgb, depth, k, pose)
            index += 1
    finally:
        video.release()


READERS = {"tum": read_tum, "stray": read_stray}


def detect_format(folder: Path) -> str:
    folder = Path(folder)
    if (folder / "associated.txt").exists() and (folder / "calibration.txt").exists():
        return "tum"
    if (folder / "rgb.mp4").exists() and (folder / "odometry.csv").exists():
        return "stray"
    raise ValueError(f"{folder} is neither a TUM RGB-D folder nor a Stray Scanner export")


def import_recording(
    source: Path,
    session: Path,
    every: int = 1,
    should_cancel: Callable[[], bool] = lambda: False,
) -> int:
    """Convert a recording into a session folder. Returns the frame count.

    Raises:
        Cancelled: ``should_cancel`` returned True; checked once per frame.
    """
    from ..backends.base import Cancelled

    kind = detect_format(source)
    writer = SessionWriter(session, kind)
    count = 0
    for frame in READERS[kind](source, every):
        if should_cancel():
            raise Cancelled("import cancelled")
        writer.add(frame)
        count += 1
    return count
