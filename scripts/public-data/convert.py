"""Convert public datasets into the inputs MONOCLE's test runs read.

    python convert.py ycb RAW_OBJECT_DIR OUT_DIR [--cameras NP1,NP2,NP3,NP4,NP5]
    python convert.py tum RAW_SEQUENCE_DIR OUT_DIR [--every 1]
    python convert.py ring RAW_RING_DIR OUT_DIR

``ycb`` and ``tum`` write a depth recording in the sensor relay's format
(``recording.json``, ``frames.jsonl``, ``depth/NNNNNN.png`` in 16-bit
millimetres; see apps/desktop/src/main/sensorRelay/recorder.ts) with four
optional fields per frame that a live recording does not have: ``pose``
(camera to world, 16 numbers row-major, the dataset's own), ``k`` (that
frame's ``[fx, fy, cx, cy]``, for a rig of several sensors), ``color`` (a JPEG
registered to the depth image), and ``degrees`` (the turntable angle).

``ring`` turns a Middlebury ring (colour views on a circle around an object,
with calibrated cameras) into a webcam turntable session for the sidecar:
``frame_NNNNN.png`` and ``turntable.json`` with each view's angle about the
ring's axis.

Needs numpy and Pillow, and h5py for YCB. Sources:
  YCB (Berkeley turntable rig): http://ycb-benchmarks.s3-website-us-east-1.amazonaws.com/
  TUM RGB-D: https://cvg.cit.tum.de/data/datasets/rgbd-dataset
  Middlebury multi-view: https://vision.middlebury.edu/mview/data/
"""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

FORMAT = "monocle-depth-recording"
VERSION = 1
# TUM's calibrated Freiburg 3 colour camera; its depth is registered to it.
TUM_FR3_K = (535.4, 539.2, 320.1, 247.6)
TUM_DEPTH_PER_M = 5000.0
# BigBIRD and YCB depth is in tenths of a millimetre.
YCB_DEPTH_PER_M = 10000.0
YCB_ANGLES = range(0, 360, 3)


class RecordingWriter:
    def __init__(self, out: Path, sensor: dict, source: str) -> None:
        self.out = out
        (out / "depth").mkdir(parents=True, exist_ok=True)
        (out / "color").mkdir(exist_ok=True)
        self.sensor = sensor
        self.source = source
        self.count = 0
        self.lines = (out / "frames.jsonl").open("w", encoding="utf-8")

    def add(self, depth_m: np.ndarray, pose: np.ndarray, color: np.ndarray | None, **extra) -> None:
        name = f"{self.count:06d}"
        mm = np.clip(np.round(depth_m * 1000.0), 0, 65535).astype(np.uint16)
        Image.fromarray(mm).save(self.out / "depth" / f"{name}.png")
        record = {
            "file": f"depth/{name}.png",
            "index": self.count,
            "hostTime": 0,
            "deviceTimeUs": 0,
            "pose": [float(v) for v in np.asarray(pose).reshape(-1)],
            **extra,
        }
        if color is not None:
            Image.fromarray(color).save(self.out / "color" / f"{name}.jpg", quality=90)
            record["color"] = f"color/{name}.jpg"
        self.lines.write(json.dumps(record) + "\n")
        self.count += 1

    def close(self, **manifest) -> None:
        self.lines.close()
        body = {
            "format": FORMAT,
            "version": VERSION,
            "sensor": self.sensor,
            "source": self.source,
            "startedAt": None,
            "endedAt": None,
            "frames": self.count,
            **manifest,
        }
        (self.out / "recording.json").write_text(json.dumps(body, indent=2) + "\n", encoding="utf-8")


def k_matrix(fx: float, fy: float, cx: float, cy: float) -> list[list[float]]:
    return [[fx, 0.0, cx], [0.0, fy, cy], [0.0, 0.0, 1.0]]


def register_color(
    depth_m: np.ndarray, k_depth: np.ndarray, rgb_from_depth: np.ndarray, k_rgb: np.ndarray, rgb: np.ndarray
) -> np.ndarray:
    """Colour for every depth pixel: its point seen by the colour camera."""
    h, w = depth_m.shape
    v, u = np.mgrid[0:h, 0:w]
    z = depth_m
    x = (u - k_depth[0, 2]) / k_depth[0, 0] * z
    y = (v - k_depth[1, 2]) / k_depth[1, 1] * z
    pts = np.stack([x, y, z, np.ones_like(z)], -1).reshape(-1, 4) @ rgb_from_depth.T
    with np.errstate(divide="ignore", invalid="ignore"):
        pu = np.round(k_rgb[0, 0] * pts[:, 0] / pts[:, 2] + k_rgb[0, 2]).astype(np.int64)
        pv = np.round(k_rgb[1, 1] * pts[:, 1] / pts[:, 2] + k_rgb[1, 2]).astype(np.int64)
    ok = (z.reshape(-1) > 0) & (pts[:, 2] > 0) & (pu >= 0) & (pu < rgb.shape[1]) & (pv >= 0) & (pv < rgb.shape[0])
    out = np.zeros((h * w, 3), np.uint8)
    out[ok] = rgb[pv[ok], pu[ok]]
    return out.reshape(h, w, 3)


def fit_axis(centres: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """Axis (unit, pointing to the cameras' side), centre and radius of the
    circle a camera travels around a turntable."""
    mean = centres.mean(0)
    _, _, vt = np.linalg.svd(centres - mean)
    normal = vt[2]
    a, b = vt[0], vt[1]
    p = np.stack([(centres - mean) @ a, (centres - mean) @ b], 1)
    # Algebraic circle fit in the plane.
    design = np.column_stack([p, np.ones(len(p))])
    sol, *_ = np.linalg.lstsq(design, (p**2).sum(1), rcond=None)
    cx, cy = sol[0] / 2, sol[1] / 2
    radius = math.sqrt(sol[2] + cx * cx + cy * cy)
    centre = mean + cx * a + cy * b
    return normal, centre, radius


# --- YCB / BigBIRD -----------------------------------------------------------


def convert_ycb(raw: Path, out: Path, cameras: list[str]) -> None:
    import h5py

    calib = h5py.File(raw / "calibration.h5", "r")
    table_from_ref = {a: h5py.File(raw / "poses" / f"NP5_{a}_pose.h5", "r")["H_table_from_reference_camera"][()] for a in YCB_ANGLES}

    # The turntable's axis in the table frame: the reference camera circles it.
    centres = np.array([table_from_ref[a][:3, 3] for a in YCB_ANGLES])
    axis, centre, radius = fit_axis(centres)
    if axis[2] < 0:
        axis = -axis
    # The platter top: where the axis meets the table plane z = 0.
    platter = centre - axis * (centre[2] / axis[2])

    first = cameras[0]
    k0 = calib[f"{first}_depth_K"][()]
    sensor = {"name": "PrimeSense Carmine 1.09 (YCB rig)", "uri": "ycb", "width": 640, "height": 480, "k": k0.tolist()}
    writer = RecordingWriter(out, sensor, f"YCB {raw.name}, cameras {','.join(cameras)}")
    for a in YCB_ANGLES:
        for cam in cameras:
            depth = h5py.File(raw / f"{cam}_{a}.h5", "r")["depth"][()].astype(np.float64) / YCB_DEPTH_PER_M
            depth *= float(calib[f"{cam}_depth_scale"][()][0])
            ir_from_ref = calib[f"H_{cam}_ir_from_NP5"][()]
            rgb_from_ref = calib[f"H_{cam}_from_NP5"][()]
            world_from_cam = table_from_ref[a] @ np.linalg.inv(ir_from_ref)
            k_d = calib[f"{cam}_depth_K"][()]
            rgb = np.asarray(Image.open(raw / f"{cam}_{a}.jpg").convert("RGB"))
            color = register_color(depth, k_d, rgb_from_ref @ np.linalg.inv(ir_from_ref), calib[f"{cam}_rgb_K"][()], rgb)
            writer.add(
                depth,
                world_from_cam,
                color,
                degrees=a,
                camera=cam,
                k=[k_d[0, 0], k_d[1, 1], k_d[0, 2], k_d[1, 2]],
            )
        print(f"angle {a}", flush=True)
    writer.close(
        turntable={"axis": axis.tolist(), "platter": platter.tolist(), "cameraRadius": radius},
        reference={"mesh": "poisson/nontextured.ply", "frame": "world"},
    )


# --- TUM RGB-D ---------------------------------------------------------------


def _stamped(path: Path) -> list[tuple[float, list[str]]]:
    rows = []
    for line in path.read_text().splitlines():
        if line.startswith("#") or not line.strip():
            continue
        parts = line.split()
        rows.append((float(parts[0]), parts[1:]))
    return rows


def _quat_matrix(qx: float, qy: float, qz: float, qw: float) -> np.ndarray:
    x, y, z, w = qx, qy, qz, qw
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def convert_tum(raw: Path, out: Path, every: int) -> None:
    # Only Freiburg 3 images come undistorted with one published pinhole;
    # fr1 and fr2 need their distortion removed first, which this does not do.
    if "freiburg3" not in raw.name:
        raise SystemExit(f"{raw.name}: only TUM Freiburg 3 sequences are supported (fr1 and fr2 are distorted)")
    rgb = _stamped(raw / "rgb.txt")
    depth = _stamped(raw / "depth.txt")
    truth = _stamped(raw / "groundtruth.txt")
    rgb_t = np.array([t for t, _ in rgb])
    truth_t = np.array([t for t, _ in truth])
    fx, fy, cx, cy = TUM_FR3_K
    sensor = {"name": "Kinect (TUM fr3)", "uri": "tum", "width": 640, "height": 480, "k": k_matrix(fx, fy, cx, cy)}
    writer = RecordingWriter(out, sensor, f"TUM RGB-D {raw.name}")
    kept = 0
    for i, (t, (depth_file,)) in enumerate(depth):
        if i % every:
            continue
        j = int(np.argmin(np.abs(rgb_t - t)))
        g = int(np.argmin(np.abs(truth_t - t)))
        if abs(rgb_t[j] - t) > 0.02 or abs(truth_t[g] - t) > 0.01:
            continue
        values = [float(v) for v in truth[g][1]]
        pose = np.eye(4)
        pose[:3, :3] = _quat_matrix(*values[3:7])
        pose[:3, 3] = values[:3]
        d = np.asarray(Image.open(raw / depth_file), dtype=np.float64) / TUM_DEPTH_PER_M
        color = np.asarray(Image.open(raw / rgb[j][1][0]).convert("RGB"))
        writer.add(d, pose, color, hostTime=t)
        kept += 1
    writer.close()
    print(f"{kept} frames")


# ICL-NUIM's TUM-format release: depth in 1/5000 m, a pinhole with fy given
# as -480 in the original renderer's y-up convention and +480 for these
# image-down PNGs, and ground truth stamped with the frame number. Its poses
# keep the renderer's y-up camera: reprojecting depth between frames agrees
# to 7 mm with y flipped and is off by 30 to 60 mm without. Flipping y in the
# world as well (S P S) keeps each pose a proper rotation.
ICL_K = (481.2, 480.0, 319.5, 239.5)
ICL_FLIP = np.diag([1.0, -1.0, 1.0, 1.0])
# The frame numbers ICL stamps its frames with, as seconds: it renders a
# 30 Hz Kinect, and a replay (sensors/replay.py) keeps the recorded pace.
ICL_FPS = 30.0


def convert_icl(raw: Path, out: Path, every: int) -> None:
    pairs = _stamped(raw / "associations.txt")
    truth = {int(t): values for t, values in _stamped(raw / "groundtruth.freiburg")}
    fx, fy, cx, cy = ICL_K
    sensor = {"name": "ICL-NUIM (synthetic Kinect noise)", "uri": "icl", "width": 640, "height": 480, "k": k_matrix(fx, fy, cx, cy)}
    writer = RecordingWriter(out, sensor, f"ICL-NUIM {raw.name}")
    kept = 0
    for i, (t, (depth_file, _, rgb_file)) in enumerate(pairs):
        if i % every or int(t) not in truth:
            continue
        values = [float(v) for v in truth[int(t)]]
        pose = np.eye(4)
        pose[:3, :3] = _quat_matrix(*values[3:7])
        pose[:3, 3] = values[:3]
        pose = ICL_FLIP @ pose @ ICL_FLIP
        d = np.asarray(Image.open(raw / depth_file), dtype=np.float64) / TUM_DEPTH_PER_M
        color = np.asarray(Image.open(raw / rgb_file).convert("RGB"))
        writer.add(d, pose, color, hostTime=t / ICL_FPS)
        kept += 1
    writer.close()
    print(f"{kept} frames")


# --- Middlebury ring ---------------------------------------------------------


def _turn_sign(centres: np.ndarray, axis: np.ndarray, centre: np.ndarray) -> float:
    """+1 when consecutive camera centres turn anticlockwise about ``axis``
    (the median step), -1 otherwise."""
    rel = centres - centre
    steps = np.einsum("ij,j->i", np.cross(rel[:-1], rel[1:]), axis)
    return 1.0 if np.median(steps) >= 0 else -1.0


def convert_ring(raw: Path, out: Path) -> None:
    par = next(raw.glob("*_par.txt"))
    lines = par.read_text().split("\n")[1:]
    views = []
    for line in lines:
        parts = line.split()
        if len(parts) != 22:
            continue
        name = parts[0]
        values = np.array([float(v) for v in parts[1:]])
        k = values[:9].reshape(3, 3)
        r = values[9:18].reshape(3, 3)
        t = values[18:21]
        views.append((name, k, r, t))
    centres = np.array([-r.T @ t for _, _, r, t in views])
    axis, centre, _ = fit_axis(centres)
    # The fitted axis has an arbitrary sign. Orient it so the cameras turn
    # positively in the order they were shot, the same for every ring.
    if _turn_sign(centres, axis, centre) < 0:
        axis = -axis
    # Angle of each camera about the axis, from the first.
    ref = centres[0] - centre
    ref -= axis * (ref @ axis)
    ref /= np.linalg.norm(ref)
    other = np.cross(axis, ref)
    angles = []
    out.mkdir(parents=True, exist_ok=True)
    for i, (name, k, _, _) in enumerate(views):
        c = centres[i] - centre
        angles.append(math.degrees(math.atan2(c @ other, c @ ref)) % 360.0)
        Image.open(raw / name).convert("RGB").save(out / f"frame_{i:05d}.png")
    # A turntable turns the object, not the camera: the object's angle is the
    # camera's angle about the axis, negated.
    turned = [(-a) % 360.0 for a in angles]
    (out / "turntable.json").write_text(json.dumps({"version": 1, "angles": turned, "calibration": None}), encoding="utf-8")
    k = views[0][1]
    w, h = Image.open(raw / views[0][0]).size
    (out / "intrinsics.json").write_text(
        json.dumps({"fx": k[0, 0], "fy": k[1, 1], "cx": k[0, 2], "cy": k[1, 2], "width": w, "height": h}),
        encoding="utf-8",
    )
    (out / "ring.json").write_text(
        json.dumps(
            {
                "source": f"Middlebury {raw.name}",
                "axis": axis.tolist(),
                "centre": centre.tolist(),
                "views": [{"name": n, "k": k.tolist(), "r": r.tolist(), "t": t.tolist()} for n, k, r, t in views],
            }
        ),
        encoding="utf-8",
    )
    print(f"{len(views)} views, angles {min(turned):.0f} to {max(turned):.0f}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("kind", choices=["ycb", "tum", "icl", "ring"])
    parser.add_argument("raw", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--cameras", default="NP1,NP2,NP3,NP4,NP5")
    parser.add_argument("--every", type=int, default=1)
    args = parser.parse_args()
    if args.kind == "ycb":
        convert_ycb(args.raw, args.out, args.cameras.split(","))
    elif args.kind == "tum":
        convert_tum(args.raw, args.out, args.every)
    elif args.kind == "icl":
        convert_icl(args.raw, args.out, args.every)
    else:
        convert_ring(args.raw, args.out)


if __name__ == "__main__":
    main()
