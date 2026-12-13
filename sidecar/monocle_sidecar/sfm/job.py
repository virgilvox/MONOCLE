"""The COLMAP child process (see the package docstring for why it is one).

    python -m monocle_sidecar.sfm.job REQUEST.json

The request (written by :mod:`.client`):

- ``op``: ``"map"``, find every pose from matched features.
- ``images``: folder of the photos, named as in ``names``.
- ``work``: folder for the database and the answer.
- ``names``: the photos to use, in capture order.
- ``masks``: optional folder of ``<name>.png`` masks; black is ignored, so a
  turned object's still background cannot pull the poses.
- ``cameras``: optional ``{name: {"k": 3x3, "width", "height"}}``; one
  entry (any name) fixes a known, calibrated lens. Without it COLMAP finds
  the focal length.
- ``max_features``: SIFT features per photo.

The answer, ``work/result.json``: ``ok``, ``error``, ``images`` (per name:
``cfw``, ``k``, ``observations``), ``points``, ``reprojection_px``. It
also writes ``work/samples.npz``: per photo, the pixel and camera depth of
every triangulated point it sees (``<name>.u``, ``.v``, ``.z``), which is
what pins a depth model's scale to the photos.

Progress goes to stdout as JSON lines ``{"stage", "fraction"}``.
"""

from __future__ import annotations

import json
import sys
import traceback
from pathlib import Path
from typing import Any

import numpy as np

# At or under this many photos every pair is matched; above it, each photo is
# matched with its neighbours in capture order (a hand-held sweep is ordered).
EXHAUSTIVE_MAX = 80
SEQUENTIAL_OVERLAP = 15
DEFAULT_FEATURES = 8192
PEAK_THRESHOLD = 0.004
MAX_IMAGE_SIZE = 1600


def say(stage: str, fraction: float) -> None:
    print(json.dumps({"stage": stage, "fraction": round(float(fraction), 3)}), flush=True)


def main(argv: list[str]) -> int:
    request = json.loads(Path(argv[1]).read_text(encoding="utf-8"))
    work = Path(request["work"])
    work.mkdir(parents=True, exist_ok=True)
    try:
        answer = run(request)
    except Exception as error:  # noqa: BLE001 - every failure becomes an answer
        answer = {"ok": False, "error": f"{type(error).__name__}: {error}", "trace": traceback.format_exc()}
    (work / "result.json").write_text(json.dumps(answer), encoding="utf-8")
    return 0


def run(request: dict[str, Any]) -> dict[str, Any]:
    import pycolmap

    op = request["op"]
    if op != "map":
        raise ValueError(f"unknown op {op!r}")
    work = Path(request["work"])
    images = Path(request["images"])
    names = list(request["names"])
    database = work / "database.db"
    if database.exists():
        database.unlink()

    say("features", 0.0)
    _extract(pycolmap, request, database, images, names)
    say("matching", 0.3)
    _match(pycolmap, database, len(names))
    say("poses", 0.6)
    reconstruction = _map(pycolmap, request, database, images, work)
    if reconstruction is None:
        return {"ok": False, "error": "COLMAP could not place the photos: too little overlap or texture"}
    say("writing", 0.95)
    answer = _answer(reconstruction)
    _write_samples(reconstruction, work / "samples.npz")
    say("done", 1.0)
    return answer


def _extract(pycolmap: Any, request: dict[str, Any], database: Path, images: Path, names: list[str]) -> None:
    reader = pycolmap.ImageReaderOptions()
    cameras = request.get("cameras") or {}
    if request.get("masks"):
        reader.mask_path = str(request["masks"])
    sift = pycolmap.SiftExtractionOptions()
    sift.max_num_features = int(request.get("max_features", DEFAULT_FEATURES))
    # Phone and 4K webcam frames are larger than features need; COLMAP
    # downsizes to this many pixels on the long side.
    sift.max_image_size = int(request.get("max_image_size", MAX_IMAGE_SIZE))
    # Webcam frames are small and scanned things are often soft (fabric,
    # plastic): COLMAP's default threshold left a plush bear at 640x480 with
    # about 1,100 features a frame. A lower one finds the weaker corners.
    sift.peak_threshold = float(request.get("peak_threshold", PEAK_THRESHOLD))
    if cameras:
        k = np.asarray(next(iter(cameras.values()))["k"], dtype=np.float64)
        mode = pycolmap.CameraMode.SINGLE
        reader.camera_model = "PINHOLE"
        reader.camera_params = f"{k[0, 0]},{k[1, 1]},{k[0, 2]},{k[1, 2]}"
    else:
        # One webcam, lens unknown: COLMAP finds the focal length.
        mode = pycolmap.CameraMode.SINGLE
        reader.camera_model = "SIMPLE_RADIAL"
    pycolmap.extract_features(
        str(database), str(images), image_list=names, camera_mode=mode,
        reader_options=reader, sift_options=sift, device=pycolmap.Device.cpu,
    )


def _match(pycolmap: Any, database: Path, count: int) -> None:
    if count <= EXHAUSTIVE_MAX:
        pycolmap.match_exhaustive(str(database), device=pycolmap.Device.cpu)
        return
    options = pycolmap.SequentialMatchingOptions()
    options.overlap = SEQUENTIAL_OVERLAP
    options.quadratic_overlap = True
    pycolmap.match_sequential(str(database), matching_options=options, device=pycolmap.Device.cpu)


def _map(pycolmap: Any, request: dict[str, Any], database: Path, images: Path, work: Path) -> Any:
    options = pycolmap.IncrementalPipelineOptions()
    options.min_model_size = 3
    # COLMAP may split a sweep into several models where the overlap thins.
    # Asking for one stops it after the first, which can be two photos;
    # build them all and keep the largest.
    options.multiple_models = True
    if request.get("cameras"):
        options.ba_refine_focal_length = False
        options.ba_refine_principal_point = False
        options.ba_refine_extra_params = False
    models = pycolmap.incremental_mapping(str(database), str(images), str(work / "sparse"), options)
    if not models:
        return None
    return max(models.values(), key=lambda model: model.num_reg_images())


def _answer(reconstruction: Any) -> dict[str, Any]:
    images: dict[str, Any] = {}
    for image_id in reconstruction.reg_image_ids():
        image = reconstruction.image(image_id)
        camera = reconstruction.camera(image.camera_id)
        cfw = np.eye(4)
        cfw[:3, :4] = image.cam_from_world.matrix()
        images[image.name] = {
            "cfw": cfw.tolist(),
            "k": np.asarray(camera.calibration_matrix(), dtype=np.float64).tolist(),
            "width": int(camera.width),
            "height": int(camera.height),
            "observations": int(image.num_points3D),
        }
    return {
        "ok": True,
        "error": None,
        "images": images,
        "points": int(reconstruction.num_points3D()),
        "reprojection_px": float(reconstruction.compute_mean_reprojection_error()),
    }


def _write_samples(reconstruction: Any, path: Path) -> None:
    arrays: dict[str, np.ndarray] = {}
    points = reconstruction.points3D
    for image_id in reconstruction.reg_image_ids():
        image = reconstruction.image(image_id)
        cfw = np.eye(4)
        cfw[:3, :4] = image.cam_from_world.matrix()
        u, v, z = [], [], []
        for point in image.points2D:
            if not point.has_point3D():
                continue
            xyz = points[point.point3D_id].xyz
            depth = float(cfw[2, :3] @ xyz + cfw[2, 3])
            if depth <= 0:
                continue
            u.append(point.xy[0])
            v.append(point.xy[1])
            z.append(depth)
        arrays[f"{image.name}.u"] = np.asarray(u, dtype=np.float32)
        arrays[f"{image.name}.v"] = np.asarray(v, dtype=np.float32)
        arrays[f"{image.name}.z"] = np.asarray(z, dtype=np.float32)
    np.savez(path, **arrays)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
