"""Apple Object Capture through the app's Swift helper.

The helper (``apps/desktop/native/objcap/objcap.swift``) wraps RealityKit's
``PhotogrammetrySession``: a folder of photos in, a textured model folder
out (``baked_mesh.obj`` + ``.mtl`` + PNG maps), progress as JSON lines on
stdout. The app builds it at package time and tells the sidecar where it is
with ``MONOCLE_OBJCAP_PATH``; without it this engine is unavailable.

Measured on an M1 with 16 GB (December 2026): 60 webcam frames of TUM teddy
at ``reduced`` took about a minute and placed 47 of them; peak memory was
465 to 825 MB, so it runs beside the app comfortably.
"""

from __future__ import annotations

import json
import os
import platform
import shutil
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from ..backends.base import Cancelled
from ..errors import EmptyResult, MissingComponent

HELPER_ENV = "MONOCLE_OBJCAP_PATH"
DETAILS = ("preview", "reduced", "medium", "full", "raw")
DEFAULT_DETAIL = "medium"
# A ceiling so a wedged session cannot hang a scan; "raw" on 200 photos
# takes tens of minutes even on fast Macs.
TIMEOUT_S = 90 * 60
POLL_S = 0.25


@dataclass
class CaptureResult:
    """The model folder and what the session said along the way."""

    folder: Path
    obj: Path
    seconds: float
    skipped: list[int] = field(default_factory=list)


def helper_path() -> Path | None:
    """The helper binary, when this machine can run it."""
    if platform.system() != "Darwin":
        return None
    value = os.environ.get(HELPER_ENV)
    if not value:
        return None
    path = Path(value)
    return path if path.is_file() and os.access(path, os.X_OK) else None


def available() -> bool:
    """Whether Object Capture can run here: macOS 12+ and the helper."""
    if helper_path() is None:
        return False
    major = int((platform.mac_ver()[0] or "0").split(".")[0])
    return major >= 12


def run_object_capture(
    photos: Path,
    out_folder: Path,
    detail: str = DEFAULT_DETAIL,
    progress: Callable[[float, str], None] | None = None,
    should_cancel: Callable[[], bool] | None = None,
) -> CaptureResult:
    """Model the photos in ``photos`` into ``out_folder``.

    The photos are taken in order (``sequential`` ordering), as frames of a
    video sweep are, which lets the session match neighbours first.
    """
    helper = helper_path()
    if helper is None:
        raise MissingComponent(
            "Object Capture needs macOS 12 or later and MONOCLE's helper; use the COLMAP engine instead"
        )
    if detail not in DETAILS:
        raise ValueError(f"detail must be one of {', '.join(DETAILS)}")
    report = progress or (lambda fraction, message: None)
    cancel = should_cancel or (lambda: False)
    if out_folder.exists():
        shutil.rmtree(out_folder)
    out_folder.mkdir(parents=True)
    command = [str(helper), str(photos), str(out_folder), "--detail", detail, "--ordering", "sequential"]
    child = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    started = time.monotonic()
    events = Events()
    try:
        _follow(child, events, report, cancel, started)
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
    if events.error:
        raise EmptyResult(f"Object Capture failed: {events.error}")
    obj = out_folder / "baked_mesh.obj"
    if not obj.exists():
        raise EmptyResult("Object Capture finished without a model: the photos may not overlap enough")
    return CaptureResult(out_folder, obj, time.monotonic() - started, events.skipped)


@dataclass
class Events:
    error: str | None = None
    skipped: list[int] = field(default_factory=list)
    done: bool = False

    def take(self, line: str, report: Callable[[float, str], None]) -> None:
        try:
            event = json.loads(line)
        except ValueError:
            return
        kind = event.get("event")
        if kind == "progress":
            report(float(event.get("fraction", 0.0)), "Object Capture")
        elif kind == "error":
            self.error = str(event.get("message", "unknown error"))
        elif kind in ("skippedSample", "invalidSample"):
            self.skipped.append(int(event.get("id", -1)))
        elif kind in ("done", "complete"):
            self.done = True


def _follow(
    child: subprocess.Popen,
    events: Events,
    report: Callable[[float, str], None],
    cancel: Callable[[], bool],
    started: float,
) -> None:
    import selectors

    assert child.stdout is not None
    selector = selectors.DefaultSelector()
    selector.register(child.stdout, selectors.EVENT_READ)
    while True:
        if cancel():
            raise Cancelled()
        if time.monotonic() - started > TIMEOUT_S:
            raise EmptyResult("Object Capture took longer than 90 minutes")
        if selector.select(POLL_S):
            line = child.stdout.readline()
            if line:
                events.take(line, report)
                continue
        if child.poll() is not None:
            for line in child.stdout:
                events.take(line, report)
            if child.returncode != 0 and events.error is None:
                events.error = f"the helper stopped (exit {child.returncode})"
            return
