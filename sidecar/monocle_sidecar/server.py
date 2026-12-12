"""Wires the RPC methods to the registry. Transport-agnostic for testability."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from . import PROTOCOL_VERSION
from .backends.base import Cancelled
from .core.project import list_frames
from .jobs import CANCELLED_CODE, JobRunner
from .params import require_params
from .registry import Registry
from .rpc import FramedStream, RpcServer

# Live preview meshes kept on disk: the newest, and the one the app may still be reading.
LIVE_MESHES_KEPT = 2

__all__ = ["CANCELLED_CODE", "build_server"]


def build_server(stream: FramedStream, registry: Registry | None = None) -> RpcServer:
    server = RpcServer(stream)
    jobs = JobRunner(server)
    backends = registry or Registry.load()

    @server.method("health")
    def health(_params: Any, _request_id: Any) -> dict[str, Any]:
        return {
            "status": "ready",
            "protocolVersion": PROTOCOL_VERSION,
            "torchDevice": detect_device(),
        }

    @server.method("listBackends")
    def list_backends(_params: Any, _request_id: Any) -> list[dict[str, Any]]:
        return backends.describe_all()

    @server.method("reconstruct")
    def reconstruct(params: dict[str, Any], request_id: Any) -> Any:
        require_params(params, "reconstruct", "backend")

        def work(should_cancel: Any) -> Any:
            # Instantiate on the job thread, not the read loop: a first-time
            # instantiate imports the backend module, and a heavy import would
            # block the loop that has to receive cancel.
            backend = backends.instantiate(params["backend"])
            return backend.reconstruct(params, server.notify, should_cancel)

        return jobs.start(request_id, params, work)

    @server.method("prepareMedia")
    def prepare_media_method(params: dict[str, Any], request_id: Any) -> Any:
        # Ingest a dropped-in video or image folder into keyframes as a job, so a
        # long video decode does not block the read loop and can be cancelled.
        require_params(params, "prepareMedia", "source", "framesDir")

        def work(should_cancel: Any) -> Any:
            # Lazy import: keeps the dependency-free core (health, listBackends)
            # importable on a bare Python without numpy or imageio.
            from .media.prepare import prepare_media

            server.notify("progress", {"stage": "import", "ratio": 0.0, "message": "reading media"})
            count = prepare_media(
                Path(params["source"]),
                Path(params["framesDir"]),
                params.get("maxFrames"),
                should_cancel=should_cancel,
            )
            server.notify(
                "progress", {"stage": "import", "ratio": 1.0, "message": f"selected {count} keyframes"}
            )
            return {"frameCount": count}

        return jobs.start(request_id, params, work)

    @server.method("liveReconstruct")
    def live_reconstruct(params: dict[str, Any], request_id: Any) -> Any:
        # Incrementally fuse keyframes as they are staged and stream a growing
        # mesh, until the app cancels this job (which ends the live scan).
        require_params(params, "liveReconstruct", "framesDir", "outputDir")
        return jobs.start(request_id, params, lambda should_cancel: _run_live(params, server, should_cancel))

    @server.method("ciclopCalibrate")
    def ciclop_calibrate(params: dict[str, Any], request_id: Any) -> Any:
        # Calibrate a Ciclop from a staged chessboard sweep or empty-platform
        # laser lines; answers the calibration the app keeps for laser scans.
        require_params(params, "ciclopCalibrate", "framesDir", "method")

        def work(should_cancel: Any) -> Any:
            from .ciclop.job import run_calibration

            return run_calibration(params, server.notify, should_cancel)

        return jobs.start(request_id, params, work)

    @server.method("depthSensors")
    def depth_sensors(params: dict[str, Any], request_id: Any) -> Any:
        # Whether depth camera support is built and which sensors are plugged
        # in. A job, because listing starts a short-lived sensor helper.
        def work(_should_cancel: Any) -> Any:
            from .sensors.live import sensors_status

            return sensors_status()

        return jobs.start(request_id, params, work)

    @server.method("depthStream")
    def depth_stream(params: dict[str, Any], request_id: Any) -> Any:
        # Stream one depth sensor's previews until the app cancels this job.
        def work(should_cancel: Any) -> Any:
            from .sensors.live import run_depth_stream

            return run_depth_stream(params, server.notify, should_cancel)

        return jobs.start(request_id, params, work)

    @server.method("depthStage")
    def depth_stage(params: dict[str, Any], request_id: Any) -> Any:
        # Write the streaming sensor's depth beside one staged color frame.
        def work(_should_cancel: Any) -> Any:
            from .sensors.live import active_feed
            from .sensors.stage import stage_depth

            return stage_depth(params, active_feed())

        return jobs.start(request_id, params, work)

    @server.method("cancel")
    def cancel(params: Any, _request_id: Any) -> dict[str, Any]:
        # With a jobId, stop only that job; without one, stop everything.
        job_id = params.get("jobId") if isinstance(params, dict) else None
        cancelled = jobs.cancel(job_id)
        return {"cancelled": cancelled > 0}

    return server


def _run_live(params: dict[str, Any], server: RpcServer, should_cancel: Any) -> dict[str, Any]:
    """Poll the frames directory, fuse each new keyframe, stream mesh updates.

    Returns a summary when the app cancels (which ends a live scan).
    """
    from .depth_runner import DepthRunner
    from .outputs.mesh_export import write_preview
    from .pipelines.scan_engine import PreviewThrottle, build_engine, require_markerless, require_motion

    from . import warmup

    frames_dir = Path(params["framesDir"])
    out_dir = Path(params["outputDir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    warmup.start()

    # Depth goes into the session cache. It is keyed on the model's input
    # size, so the final scan, which runs the full size, computes its own.
    cache_dir = Path(params["cacheDir"]) if params.get("cacheDir") else None
    motion = require_motion(params)
    markerless = require_markerless(params)
    # Built at the first frame: a turned object's empty-scene frames are
    # captured after the live job starts and before the first object frame.
    fusion = None
    preview = None
    # Frames are tracked by name: staging writes can finish out of order, and a
    # count would skip a frame that lands behind one already processed.
    seen: set[str] = set()
    version = 0
    while not should_cancel():
        fresh = [path for path in list_frames(frames_dir) if path.name not in seen]
        if not fresh:
            time.sleep(0.25)
            continue
        if fusion is None:
            from .models.depth.da2_onnx import LIVE_INPUT_SIZE

            runner = DepthRunner(frames_dir=frames_dir, cache_dir=cache_dir, input_size=LIVE_INPUT_SIZE)
            fusion = build_engine(motion, frames_dir, runner, markerless)
            preview = PreviewThrottle(fusion)
        for path in fresh:
            if should_cancel():
                break
            try:
                mesh = preview.after_frame(fusion.add_frame(path))
            except Cancelled:
                raise  # maps to CANCELLED_CODE in the handler, not a skipped frame
            except Exception as error:  # noqa: BLE001 - a bad frame must not kill the job
                server.notify(
                    "log", {"level": "warn", "message": f"live: skipped {path.name}: {error}"}
                )
                mesh = None
            seen.add(path.name)
            if mesh is None or len(mesh.triangles) == 0:
                continue
            version += 1
            # Versioned paths so the app reads a complete file, never one mid-write.
            mesh_path = out_dir / f"live_{version:04d}.ply"
            write_preview(mesh, mesh_path)
            # The app may still be reading the one before; anything older is gone.
            stale = out_dir / f"live_{version - LIVE_MESHES_KEPT:04d}.ply"
            stale.unlink(missing_ok=True)
            server.notify(
                "meshUpdate",
                {
                    "meshPath": str(mesh_path),
                    "vertexCount": len(mesh.vertices),
                    "triangleCount": len(mesh.triangles),
                    "frameCount": fusion.frame_count,
                    "jobId": params.get("jobId"),
                },
            )

    return {"cancelled": True, "frameCount": fusion.frame_count if fusion is not None else 0}


def detect_device() -> str:
    try:
        import torch

        if torch.backends.mps.is_available():
            return "mps"
        if torch.cuda.is_available():
            return "cuda"
        return "cpu"
    except Exception:  # noqa: BLE001 - torch is optional; report absence plainly
        return "cpu (torch not installed)"
