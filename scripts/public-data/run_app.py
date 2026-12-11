"""Run the app's own reconstruction on converted public data.

    python run_app.py rgbd RECORDING_DIR OUT_DIR [--camera NP3] [--every 1] [--motion object]
    python run_app.py webcam SESSION_DIR OUT_DIR --motion object|camera

``rgbd`` turns a recording (see convert.py) into an RGB-D capture session,
the same folder a live depth camera or an import produces, without the
dataset's poses: the app's live depth path has none. ``webcam`` runs a colour
session as it stands; with ``turntable.json`` and ``--motion object`` that is
the turntable engine, without it and ``--motion camera`` the default
walk-around engine (Depth Anything 3 on a GPU).

Both call ``run_walk_recipe``, the sidecar's reconstruct path, so the result
is what the app would export (GLB, OBJ, PLY, STL, 3MF, and a report).

Run from the repo with the sidecar's Python.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "sidecar"))

from monocle_sidecar.core.project import list_frames  # noqa: E402
from monocle_sidecar.pipelines.walk import run_walk_recipe  # noqa: E402
from monocle_sidecar.rgbd.session import RgbdFrame, SessionWriter  # noqa: E402


def session_from_recording(recording: Path, session: Path, camera: str | None, every: int) -> int:
    manifest = json.loads((recording / "recording.json").read_text())
    sensor_k = np.array(manifest["sensor"]["k"], dtype=np.float64)
    if session.exists():
        shutil.rmtree(session)
    writer = SessionWriter(session, manifest.get("source", "recording"))
    kept = 0
    seen = 0  # frames of the chosen camera, so --every thins that camera's frames
    lines = (recording / "frames.jsonl").read_text().splitlines()
    for line in lines:
        record = json.loads(line)
        if camera and record.get("camera") != camera:
            continue
        seen += 1
        if (seen - 1) % every:
            continue
        depth = np.asarray(Image.open(recording / record["file"]), dtype=np.float32) / 1000.0
        rgb = np.asarray(Image.open(recording / record["color"]).convert("RGB"))
        k = sensor_k
        if "k" in record:
            fx, fy, cx, cy = record["k"]
            k = np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1]], dtype=np.float64)
        writer.add(RgbdFrame(rgb=rgb, depth_m=depth, k=k))
        kept += 1
    return kept


def reconstruct(frames_dir: Path, out_dir: Path, motion: str) -> dict:
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True)
    notes: list[str] = []

    def notify(_method: str, params: dict) -> None:
        message = params.get("message") or params.get("stage")
        if message and (not notes or notes[-1] != message):
            notes.append(str(message))

    started = time.perf_counter()
    result = run_walk_recipe(
        list_frames(frames_dir),
        frames_dir,
        out_dir,
        "balanced",
        True,
        notify,
        lambda: False,
        motion=motion,
    )
    result["seconds"] = round(time.perf_counter() - started, 1)
    result["stages"] = notes
    (out_dir / "run.json").write_text(json.dumps(result, indent=1, default=str))
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("kind", choices=["rgbd", "webcam"])
    parser.add_argument("source", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--camera", default=None)
    parser.add_argument("--every", type=int, default=1)
    parser.add_argument("--motion", default="object", choices=["object", "camera"])
    args = parser.parse_args()
    if args.kind == "rgbd":
        session = args.out.with_name(args.out.name + "-session")
        frames = session_from_recording(args.source, session, args.camera, args.every)
        print(f"{frames} frames in {session}", flush=True)
        frames_dir = session
    else:
        frames_dir = args.source
    result = reconstruct(frames_dir, args.out, args.motion)
    print(json.dumps(result, indent=1, default=str))


if __name__ == "__main__":
    main()
