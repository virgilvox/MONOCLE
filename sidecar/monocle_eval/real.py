"""Real RGB-D sequences in the TUM RGB-D layout (also used by ETH3D SLAM).

A sequence folder holds ``rgb/`` and ``depth/`` PNGs, ``associated.txt``
pairing them by timestamp (``t_rgb rgb/x.png t_depth depth/x.png``),
``calibration.txt`` (``fx fy cx cy``), and ``groundtruth.txt``
(``t tx ty tz qx qy qz qw``, camera-to-world). ETH3D ships the color and
ground truth in its ``_mono`` zip and the depth in its ``_rgbd`` zip; unzip
both into the same folder. Depth PNGs are 16-bit; ``DEPTH_SCALE`` units per
meter (5000 for both TUM and ETH3D).

Download (from the repo's ``sidecar`` folder)::

    mkdir -p .eval/real && cd .eval/real
    for z in rgbd mono; do
      curl -LO https://www.eth3d.net/data/slam/datasets/mannequin_head_$z.zip
      unzip -o mannequin_head_$z.zip -d mannequin_head
    done
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from monocle_sidecar.rgbd.importers import quaternion_matrix

DEPTH_SCALE = 5000.0
# A frame takes the ground-truth pose nearest in time, if within this.
MAX_GT_GAP_S = 0.02


@dataclass
class RealSequence:
    root: Path
    rgb: list[Path]
    depth: list[Path]
    times: np.ndarray
    k: np.ndarray
    # Camera-from-world per frame index, where ground truth covers it.
    camera_from_world: dict[int, np.ndarray]

    def depth_m(self, index: int) -> np.ndarray:
        from PIL import Image

        with Image.open(self.depth[index]) as handle:
            return (np.asarray(handle, dtype=np.float64) / DEPTH_SCALE).astype(np.float32)


def _rows(path: Path) -> list[list[str]]:
    return [line.split() for line in path.read_text().splitlines() if line.strip() and not line.startswith("#")]


def load_sequence(root: Path) -> RealSequence:
    """Read a TUM-layout sequence. ``root`` may be the sequence folder or a
    folder holding exactly one."""
    root = Path(root)
    if not (root / "associated.txt").exists():
        inner = [p for p in root.iterdir() if (p / "associated.txt").exists()]
        if len(inner) != 1:
            raise FileNotFoundError(f"no associated.txt in {root}")
        root = inner[0]
    pairs = _rows(root / "associated.txt")
    rgb = [root / row[1] for row in pairs]
    depth = [root / row[3] for row in pairs]
    times = np.array([float(row[0]) for row in pairs])
    fx, fy, cx, cy = (float(v) for v in _rows(root / "calibration.txt")[0][:4])
    k = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]], dtype=np.float64)

    poses: dict[int, np.ndarray] = {}
    gt_file = root / "groundtruth.txt"
    if gt_file.exists():
        gt = np.array([[float(v) for v in row[:8]] for row in _rows(gt_file)])
        for index, t in enumerate(times):
            nearest = int(np.argmin(np.abs(gt[:, 0] - t)))
            if abs(gt[nearest, 0] - t) > MAX_GT_GAP_S:
                continue
            world_from_camera = np.eye(4)
            world_from_camera[:3, :3] = quaternion_matrix(*gt[nearest, 4:8])
            world_from_camera[:3, 3] = gt[nearest, 1:4]
            poses[index] = np.linalg.inv(world_from_camera)
    return RealSequence(root, rgb, depth, times, k, poses)
