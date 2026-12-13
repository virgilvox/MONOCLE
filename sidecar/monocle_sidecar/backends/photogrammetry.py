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
the depth. The top-level ``motion`` says what moved: ``camera`` (default)
or ``object``, for a turntable such as the Ciclop's. A turned object is
masked out of its still background (by the empty-scene picture when the
capture has one, else ISNet) before either engine sees it.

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
        motion = str(params.get("motion", "camera"))
        if motion not in ("camera", "object"):
            raise InvalidParams(f"motion must be 'camera' or 'object', got {motion!r}")
        turned = motion == "object"
        if engine == "apple":
            detail = str(options.get("detail", object_capture.DEFAULT_DETAIL))
            masks = _turned_masks(frames_dir) if turned else None
            result = _apple(frames, out_dir, detail, want_color, notify, should_cancel, masks)
        else:
            depth = str(options.get("depth", "auto"))
            result = _colmap(
                frames, frames_dir, out_dir, params, depth, want_color, notify, should_cancel, turned
            )
        return {**result, "engine": engine}


def _turned_masks(frames_dir: Path) -> Any:
    from ..pipelines.scan_engine import _mask_provider

    return _mask_provider("object", frames_dir)


def _masked_copy(source: Path, target: Path, masks: Any) -> bool:
    """``source`` with everything but the object painted black, at
    ``target``; False when the object could not be found in it. Object
    Capture then sees only the object turn, as if the camera circled it."""
    import numpy as np
    from PIL import Image

    with Image.open(source) as handle:
        rgb = np.asarray(handle.convert("RGB"), dtype=np.uint8)
    mask = masks(source, rgb)
    if mask is None or not np.any(mask):
        return False
    Image.fromarray(np.where(np.asarray(mask, dtype=bool)[..., None], rgb, 0).astype(np.uint8)).save(
        target.with_suffix(".png")
    )
    return True


def _apple(
    frames: list[Path],
    out_dir: Path,
    detail: str,
    want_color: bool,
    notify: Notify,
    should_cancel: ShouldCancel,
    masks: Any = None,
) -> dict[str, Any]:
    from ..models.depth.da3_budget import spread
    from ..photogrammetry.textured_export import export_textured

    if detail not in object_capture.DETAILS:
        raise InvalidParams(f"detail must be one of {', '.join(object_capture.DETAILS)}, got {detail!r}")
    progress = Progress(notify)
    with tempfile.TemporaryDirectory(prefix="monocle-objcap-") as scratch:
        photos = Path(scratch) / "photos"
        photos.mkdir()
        # Links, not copies, unless the background has to go: the helper
        # reads the files where they are.
        kept = 0
        for index in spread(len(frames), MAX_APPLE_PHOTOS):
            source = frames[index]
            target = photos / source.name
            if masks is not None:
                kept += _masked_copy(source, target, masks)
                continue
            try:
                os.symlink(source.resolve(), target)
            except OSError:
                shutil.copy2(source, target)
            kept += 1
        if kept < MIN_PHOTOS:
            raise TooFewFrames(
                f"the object stood out from the background in only {kept} photos; capture the empty "
                "scene first, or light the object so it stands out"
            )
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
    turned: bool = False,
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

    motion = "object" if turned else "camera"
    engines: list[SfmObjectFusion] = []

    def engine(folder: Path) -> SfmObjectFusion:
        made = SfmObjectFusion(_mask_provider(motion, folder), depth, checkpoint, turned=turned)
        engines.append(made)
        return made

    result = run_walk_recipe(
        frames,
        frames_dir,
        out_dir,
        str(params.get("quality", "balanced")),
        want_color,
        notify,
        should_cancel,
        engine_factory=engine,
        motion=motion,
    )
    result = {**result, "depthSource": depth}
    views = engines[-1].fused_views if engines else []
    if want_color and views:
        notify("progress", {"stage": "write", "ratio": 1.0, "message": "baking the texture from the photos"})
        result = _with_texture(result, out_dir, views, str(params.get("quality", "balanced")))
    return result


def _with_texture(result: dict[str, Any], out_dir: Path, views: list[Any], quality: str) -> dict[str, Any]:
    """The result with a texture baked from the fused photos, as Object
    Capture's models have; unchanged when the bake fails (the vertex-coloured
    exports stand on their own)."""
    import logging

    import numpy as np
    import trimesh

    from ..photogrammetry.texture_bake import DEFAULT_SIZE, TEXTURE_SIZE, bake_texture, write_textured

    try:
        mesh = trimesh.load(result["pointCloudPath"], process=False, force="mesh")
        colours = getattr(mesh.visual, "vertex_colors", None)
        texture = bake_texture(
            np.asarray(mesh.vertices),
            np.asarray(mesh.faces),
            None if colours is None else np.asarray(colours),
            np.linalg.inv(np.asarray(result["exportFromFused"], dtype=np.float64)),
            views,
            TEXTURE_SIZE.get(quality, DEFAULT_SIZE),
        )
        written = write_textured(texture, out_dir)
    except Exception:  # noqa: BLE001 - a missing texture must not lose the scan
        logging.getLogger(__name__).exception("texture bake failed; keeping vertex colours")
        return result
    artifacts = {**result.get("artifacts", {}), **written}
    return {**result, "artifacts": artifacts, "previewPath": written["glbTextured"], "textured": True}
