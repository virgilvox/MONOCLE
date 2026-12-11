"""Turn recordings from other tools into RGB-D sessions (:mod:`.session`).

TUM RGB-D layout (TUM, ETH3D SLAM): ``associated.txt`` pairs ``rgb/`` and
``depth/`` PNGs by timestamp, ``calibration.txt`` holds ``fx fy cx cy``, and
depth is 16-bit at 5000 units per meter. A TUM sequence as downloaded has no
``associated.txt``, only ``rgb.txt`` and ``depth.txt`` listing each stream;
those are paired here by nearest timestamp, as TUM's ``associate.py`` does. It
has no ``calibration.txt`` either, and the intrinsics are not guessed: the
import says which file to add.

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

from ..errors import BadMedia
from .session import RgbdFrame, SessionWriter

TUM_DEPTH_SCALE = 5000.0
# Color and depth timestamps further apart than this (s) are not a pair;
# associate.py's default.
TUM_MAX_PAIR_GAP_S = 0.02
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


def tum_intrinsics(path: Path) -> np.ndarray:
    """The 3 x 3 camera matrix from a TUM ``calibration.txt``. Raises BadMedia
    naming the file when it is empty or not four numbers."""
    rows = _rows(path)
    try:
        fx, fy, cx, cy = (float(v) for v in rows[0][:4])
        if not (fx > 0 and fy > 0):
            raise ValueError
    except (IndexError, ValueError):
        raise BadMedia(
            f"{Path(path).name} needs the color camera's fx fy cx cy, four numbers on the first line"
        ) from None
    return np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]], dtype=np.float64)


def tum_pairs(folder: Path) -> list[tuple[str, str]]:
    """(color, depth) file pairs of a TUM recording, in time order: from
    ``associated.txt`` when it is there, else matched from ``rgb.txt`` and
    ``depth.txt``."""
    folder = Path(folder)
    associated = folder / "associated.txt"
    if associated.exists():
        return [(row[1], row[3]) for row in _rows(associated) if len(row) >= 4]
    return associate(_stamped(folder / "rgb.txt"), _stamped(folder / "depth.txt"))


def associate(
    color: list[tuple[float, str]], depth: list[tuple[float, str]], max_gap: float = TUM_MAX_PAIR_GAP_S
) -> list[tuple[str, str]]:
    """Pair color and depth frames by timestamp: closest pairs first, each
    frame used once, none further apart than ``max_gap``."""
    if not color or not depth:
        return []
    depth_times = np.array([t for t, _ in depth])
    candidates = []
    for i, (t, _) in enumerate(color):
        right = int(np.searchsorted(depth_times, t))
        for j in (right - 1, right):
            if 0 <= j < len(depth) and abs(depth_times[j] - t) <= max_gap:
                candidates.append((abs(depth_times[j] - t), i, j))
    used_color: set[int] = set()
    used_depth: set[int] = set()
    pairs = []
    for _, i, j in sorted(candidates):
        if i not in used_color and j not in used_depth:
            used_color.add(i)
            used_depth.add(j)
            pairs.append((i, j))
    return [(color[i][1], depth[j][1]) for i, j in sorted(pairs)]


def _stamped(path: Path) -> list[tuple[float, str]]:
    """``timestamp filename`` rows of a TUM stream list, sorted by time."""
    out = []
    for row in _rows(path):
        try:
            out.append((float(row[0]), row[1]))
        except (IndexError, ValueError):
            continue
    return sorted(out)


def read_tum(folder: Path, every: int = 1) -> Iterator[RgbdFrame]:
    from PIL import Image

    folder = Path(folder)
    k = tum_intrinsics(folder / "calibration.txt")
    for color, depth_file in tum_pairs(folder)[::every]:
        with Image.open(folder / color) as handle:
            rgb = np.asarray(handle.convert("RGB"), dtype=np.uint8)
        with Image.open(folder / depth_file) as handle:
            depth = (np.asarray(handle, dtype=np.float64) / TUM_DEPTH_SCALE).astype(np.float32)
        yield RgbdFrame(rgb, depth, k)


def arkit_pose(x: float, y: float, z: float, qx: float, qy: float, qz: float, qw: float) -> np.ndarray:
    """OpenCV camera-from-world from an ARKit camera-to-world row."""
    world_from_camera = np.eye(4)
    world_from_camera[:3, :3] = quaternion_matrix(qx, qy, qz, qw)
    world_from_camera[:3, 3] = (x, y, z)
    return np.linalg.inv(world_from_camera @ ARKIT_TO_OPENCV)


def read_stray(folder: Path, every: int = 1, width: int = STRAY_WIDTH) -> Iterator[RgbdFrame]:
    folder = Path(folder)
    if not (folder / "depth").is_dir():
        raise BadMedia(
            "this Stray Scanner export has no depth folder, so there is no measured depth to scan. "
            "Export the recording again from Stray Scanner with depth included."
        )
    import cv2
    from PIL import Image

    k_video = np.array([[float(v) for v in row] for row in _rows(folder / "camera_matrix.csv")[:3]])
    odometry = {}
    for row in _rows(folder / "odometry.csv"):
        try:
            odometry[int(float(row[1]))] = [float(v) for v in row[2:9]]
        except (ValueError, IndexError):
            continue  # the header
    video = cv2.VideoCapture(str(folder / "rgb.mp4"))
    undecodable = BadMedia(
        "rgb.mp4 in this Stray Scanner export could not be decoded. Copy the export again; "
        "if it still fails, the video may be damaged."
    )
    try:
        if not video.isOpened():
            raise undecodable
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
        if index == 0:
            raise undecodable
    finally:
        video.release()


READERS = {"tum": read_tum, "stray": read_stray}


def detect_format(folder: Path) -> str:
    """``"tum"`` or ``"stray"``. Raises ValueError for a folder that is
    neither, and BadMedia for a TUM recording that lacks its calibration."""
    folder = Path(folder)
    listed = (folder / "rgb.txt").exists() and (folder / "depth.txt").exists()
    if (folder / "associated.txt").exists() or listed:
        if not (folder / "calibration.txt").exists():
            raise BadMedia(
                "this looks like a TUM RGB-D recording, but it has no calibration.txt. Add one holding "
                "the color camera's fx fy cx cy on one line (the TUM Freiburg sequences publish theirs), "
                "then import the folder again."
            )
        return "tum"
    if (folder / "rgb.mp4").exists() and (folder / "odometry.csv").exists():
        return "stray"
    raise ValueError(f"{folder} is neither a TUM RGB-D folder nor a Stray Scanner export")


def frame_total(folder: Path, kind: str) -> int:
    """How many frames a recording holds, before any are skipped."""
    if kind == "tum":
        return len(tum_pairs(folder))
    return len(list((Path(folder) / "depth").glob("*.png")))


def import_recording(
    source: Path,
    session: Path,
    every: int = 1,
    should_cancel: Callable[[], bool] = lambda: False,
) -> int:
    """Convert a recording into a session folder. Returns the frame count.

    Raises:
        Cancelled: ``should_cancel`` returned True; checked once per frame.
        BadMedia: the recording cannot be read, or gave no frame with both
            color and depth.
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
    if count == 0:
        raise BadMedia(
            f"this {'TUM RGB-D' if kind == 'tum' else 'Stray Scanner'} recording has no frame with both "
            "color and depth to import"
        )
    return count
