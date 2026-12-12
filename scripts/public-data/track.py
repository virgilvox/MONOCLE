"""Score an RGB-D engine's camera path against a recording's ground truth.

    python track.py RECORDING_DIR [--engine keyframe|fragments] [--every 1]
        [--first N] [--camera NP3] [--mesh OUT.ply] [--poses OUT.json]

The recording (see convert.py) is replayed straight into the engine, frame by
frame, without its poses. The placed poses are then aligned to the truth with
one similarity transform (``monocle_eval.metrics.pose_metrics``) and the
absolute trajectory error is reported, with the scale the alignment needed
(a metric engine should land near 1). TUM's published results put working
systems at 2 to 5 cm on fr3 sequences.

Run from the repo with the sidecar's Python.
"""

from __future__ import annotations

import argparse
import inspect
import json
import resource
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "sidecar"))

from monocle_eval.metrics import pose_metrics  # noqa: E402
from monocle_sidecar.rgbd.session import RgbdFrame  # noqa: E402


class RecordingSession:
    """The part of ``rgbd.session.Session`` the engines read, served from a
    recording: frame ``i`` is the ``i``-th kept line."""

    def __init__(self, recording: Path, records: list[dict], sensor_k: np.ndarray) -> None:
        self._recording = recording
        self._records = records
        self._sensor_k = sensor_k
        first = Image.open(recording / records[0]["file"])
        self.size = first.size
        self.k = self._k(records[0])

    def _k(self, record: dict) -> np.ndarray:
        if "k" not in record:
            return self._sensor_k
        fx, fy, cx, cy = record["k"]
        return np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]], dtype=np.float64)

    def frame(self, index: int) -> RgbdFrame:
        record = self._records[index]
        depth = np.asarray(Image.open(self._recording / record["file"]), dtype=np.float32) / 1000.0
        rgb = np.asarray(Image.open(self._recording / record["color"]).convert("RGB"))
        return RgbdFrame(rgb=rgb, depth_m=depth, k=self._k(record))

    def __len__(self) -> int:
        return len(self._records)


def kept_records(recording: Path, camera: str | None, every: int, first: int | None) -> list[dict]:
    """The frames to replay: one camera's, then every ``every``-th of those."""
    records = [json.loads(line) for line in (recording / "frames.jsonl").read_text().splitlines() if line.strip()]
    if camera:
        records = [r for r in records if r.get("camera") == camera]
    records = [r for r in records if "color" in r]
    records = records[::every]
    return records[:first] if first else records


def build_engine(kind: str, session: RecordingSession):
    if kind == "keyframe":
        from monocle_sidecar.rgbd.scan import RgbdScanFusion

        return RgbdScanFusion(session)
    from monocle_sidecar.rgbd.fragments import FragmentScanFusion

    return FragmentScanFusion(session)


def accepts_progress(engine) -> bool:
    return "progress" in inspect.signature(engine.finish).parameters


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("recording", type=Path)
    parser.add_argument("--engine", choices=["keyframe", "fragments"], default="keyframe")
    parser.add_argument("--every", type=int, default=1)
    parser.add_argument("--first", type=int)
    parser.add_argument("--camera")
    parser.add_argument("--mesh", type=Path)
    parser.add_argument("--poses", type=Path)
    args = parser.parse_args()

    manifest = json.loads((args.recording / "recording.json").read_text())
    records = kept_records(args.recording, args.camera, args.every, args.first)
    session = RecordingSession(args.recording, records, np.array(manifest["sensor"]["k"], dtype=np.float64))
    engine = build_engine(args.engine, session)

    started = time.perf_counter()
    for i in range(len(session)):
        engine.add_frame(Path(f"frame_{i:05d}.png"))
        if i % 200 == 0:
            print(f"frame {i} of {len(session)}, {time.perf_counter() - started:.0f} s", flush=True)
    last = [""]

    def progress(ratio: float, label: str) -> None:
        # One line per change of stage or each tenth, with the peak memory so
        # far (ru_maxrss is bytes on macOS, kilobytes on Linux).
        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        peak_gb = peak / 2**30 if sys.platform == "darwin" else peak / 2**20
        key = f"{label} {int(ratio * 10)}"
        if key != last[0]:
            last[0] = key
            print(f"finish {ratio:.0%} {label}, {time.perf_counter() - started:.0f} s, peak {peak_gb:.1f} GB", flush=True)

    mesh = engine.finish(progress) if accepts_progress(engine) else engine.finish()
    seconds = time.perf_counter() - started

    # Truth is camera-from-world; recordings store world-from-camera, row-major.
    truth = {i: np.linalg.inv(np.array(r["pose"], dtype=np.float64).reshape(4, 4)) for i, r in enumerate(records) if "pose" in r}
    estimated = {int(i): np.asarray(p, dtype=np.float64) for i, p in engine.placed_poses.items()}
    scores, alignment = pose_metrics(estimated, truth, len(records))
    scores["scale"] = None if alignment is None else alignment.scale
    scores["seconds"] = round(seconds, 1)
    scores["engine"] = args.engine
    print(json.dumps(scores, indent=1))
    if args.poses:
        args.poses.write_text(json.dumps({str(i): p.tolist() for i, p in estimated.items()}))
    if args.mesh and mesh is not None:
        import open3d as o3d

        o3d.io.write_triangle_mesh(str(args.mesh), mesh)


if __name__ == "__main__":
    main()
