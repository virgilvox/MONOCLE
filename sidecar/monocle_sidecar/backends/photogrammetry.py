"""The Photogrammetry method: a model from photos alone.

Request params beyond the usual ``framesDir``, ``outputDir``, ``quality``
and ``color`` sit under ``photogrammetry`` (PhotogrammetryOptions in
``packages/protocol``):

- ``engine``: ``auto`` (Object Capture where it runs, else COLMAP),
  ``apple`` or ``colmap``. See ``photogrammetry/``.
- ``detail``: Object Capture's level, ``preview`` to ``raw``
  (default ``medium``).
- ``depth``: the COLMAP engine's depth source, ``auto``, ``da3`` or ``da2``.
The top-level ``checkpoint`` is the Depth Anything 3 size, when DA3 gives
the depth.

The result says which engine ran (``engine``) and, for COLMAP, which depth
(``depthSource``), so the app can show what the scan was made with.
"""

from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

from ..core.project import require_frames
from ..errors import InvalidParams, MissingComponent, TooFewFrames
from ..params import require_params
from ..photogrammetry import object_capture
from ..progress import Progress
from ..sfm import client as sfm_client
from .base import Backend, Notify, ShouldCancel, require_mesh_output

ENGINES = ("auto", "apple", "colmap")
# Object Capture recommends 20 to 200 photos; a long video has more frames.
MAX_APPLE_PHOTOS = 200
MIN_PHOTOS = 10
CAPTURE_END = 0.92
# Object Capture left some photos out (ScanWarning in packages/protocol).
SKIPPED = "photos-skipped"


def choose_engine(choice: str) -> str:
    """The engine that will run for ``choice``, or why none can."""
    if choice not in ENGINES:
        raise InvalidParams(f"engine must be one of {', '.join(ENGINES)}, got {choice!r}")
    apple = object_capture.available()
    colmap = sfm_client.available()
    if choice == "apple" and not apple:
        raise MissingComponent("Object Capture runs on macOS 12 or later with MONOCLE's helper; choose COLMAP")
    if choice == "colmap" and not colmap:
        raise MissingComponent("COLMAP (pycolmap) is not installed in this build")
    if choice == "auto":
        if apple:
            return "apple"
        if colmap:
            return "colmap"
        raise MissingComponent("no photogrammetry engine here: Object Capture needs macOS, COLMAP needs pycolmap")
    return choice


class PhotogrammetryBackend(Backend):
    def reconstruct(self, params: dict[str, Any], notify: Notify, should_cancel: ShouldCancel) -> dict[str, Any]:
        require_mesh_output(params)
        require_params(params, "reconstruct", "framesDir", "outputDir")
        options = params.get("photogrammetry") or {}
        if not isinstance(options, dict):
            raise InvalidParams("photogrammetry must be an object")
        engine = choose_engine(str(options.get("engine", "auto")))
        frames_dir = Path(params["framesDir"])
        out_dir = Path(params["outputDir"])
        out_dir.mkdir(parents=True, exist_ok=True)
        frames = require_frames(frames_dir)
        if len(frames) < MIN_PHOTOS:
            raise TooFewFrames(f"photogrammetry needs at least {MIN_PHOTOS} photos from around the object")
        want_color = bool(params.get("color", True))
        if engine == "apple":
            detail = str(options.get("detail", object_capture.DEFAULT_DETAIL))
            result = _apple(frames, out_dir, detail, want_color, notify, should_cancel)
        else:
            depth = str(options.get("depth", "auto"))
            result = _colmap(frames, frames_dir, out_dir, params, depth, want_color, notify, should_cancel)
        return {**result, "engine": engine}


def _apple(
    frames: list[Path], out_dir: Path, detail: str, want_color: bool, notify: Notify, should_cancel: ShouldCancel
) -> dict[str, Any]:
    from ..models.depth.da3_budget import spread
    from ..photogrammetry.textured_export import export_textured

    if detail not in object_capture.DETAILS:
        raise InvalidParams(f"detail must be one of {', '.join(object_capture.DETAILS)}, got {detail!r}")
    progress = Progress(notify)
    with tempfile.TemporaryDirectory(prefix="monocle-objcap-") as scratch:
        photos = Path(scratch) / "photos"
        photos.mkdir()
        # Links, not copies: the helper reads the files where they are.
        for index in spread(len(frames), MAX_APPLE_PHOTOS):
            source = frames[index]
            target = photos / source.name
            try:
                os.symlink(source.resolve(), target)
            except OSError:
                shutil.copy2(source, target)
        capture = object_capture.run_object_capture(
            photos,
            Path(scratch) / "model",
            detail,
            progress.band("capture", 0.0, CAPTURE_END),
            should_cancel,
        )
        progress.at("write", CAPTURE_END, "writing outputs")
        result = export_textured(capture.obj, out_dir, want_color)
    if capture.skipped:
        result["warnings"] = [SKIPPED]
    progress.at("write", 1.0, "done")
    return result


def _colmap(
    frames: list[Path],
    frames_dir: Path,
    out_dir: Path,
    params: dict[str, Any],
    depth_choice: str,
    want_color: bool,
    notify: Notify,
    should_cancel: ShouldCancel,
) -> dict[str, Any]:
    from ..models.depth.da3_options import Da3Options
    from ..photogrammetry.colmap_engine import SfmObjectFusion, resolve_depth_source
    from ..pipelines.scan_engine import _mask_provider
    from ..pipelines.walk import run_walk_recipe

    try:
        depth = resolve_depth_source(depth_choice)
    except ValueError as error:
        raise InvalidParams(str(error)) from error
    checkpoint = Da3Options.from_params(params).checkpoint

    def engine(folder: Path) -> SfmObjectFusion:
        return SfmObjectFusion(_mask_provider("camera", folder), depth, checkpoint)

    result = run_walk_recipe(
        frames,
        frames_dir,
        out_dir,
        str(params.get("quality", "balanced")),
        want_color,
        notify,
        should_cancel,
        engine_factory=engine,
        motion="camera",
    )
    return {**result, "depthSource": depth}
