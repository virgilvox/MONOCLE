"""Start the COLMAP child process (:mod:`.job`) and read its answer.

The child is the same interpreter as the sidecar, so a bundled build needs
nothing extra beyond pycolmap itself. Cancelling kills it; a crash or a
missing pycolmap comes back as :class:`SfmUnavailable` or a failed answer,
never as an exception from deep inside COLMAP.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from ..backends.base import Cancelled

# Poll interval for cancellation and progress while COLMAP runs.
POLL_S = 0.2
# A ceiling so a wedged child cannot hang a scan forever. COLMAP on 120
# webcam frames on an M1 takes a few minutes.
TIMEOUT_S = 30 * 60


class SfmUnavailable(RuntimeError):
    """pycolmap is not installed in this interpreter."""


@dataclass
class SfmImage:
    cfw: np.ndarray
    k: np.ndarray
    width: int
    height: int
    observations: int


@dataclass
class SfmResult:
    ok: bool
    error: str | None = None
    images: dict[str, SfmImage] = field(default_factory=dict)
    points: int = 0
    reprojection_px: float = 0.0
    work: Path | None = None

    def samples(self, name: str) -> tuple[np.ndarray, np.ndarray, np.ndarray] | None:
        """Pixel u, v and camera depth z of the sparse points photo ``name``
        sees (map only); None when there are none."""
        if self.work is None or not (self.work / "samples.npz").exists():
            return None
        with np.load(self.work / "samples.npz") as data:
            if f"{name}.z" not in data:
                return None
            return data[f"{name}.u"], data[f"{name}.v"], data[f"{name}.z"]


def available() -> bool:
    """Whether pycolmap can be imported by the child (checked without
    importing it here, where it would clash with Open3D)."""
    import importlib.util

    return importlib.util.find_spec("pycolmap") is not None


def run_sfm(
    request: dict[str, Any],
    progress: Callable[[float, str], None] | None = None,
    should_cancel: Callable[[], bool] | None = None,
) -> SfmResult:
    """Run one COLMAP job; ``request`` as :mod:`.job` documents it."""
    if not available():
        raise SfmUnavailable("COLMAP (pycolmap) is not installed in this Python")
    work = Path(request["work"])
    work.mkdir(parents=True, exist_ok=True)
    request_path = work / "request.json"
    request_path.write_text(json.dumps(request), encoding="utf-8")
    (work / "result.json").unlink(missing_ok=True)
    child = subprocess.Popen(
        [sys.executable, "-m", "monocle_sidecar.sfm.job", str(request_path)],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        cwd=str(Path(__file__).resolve().parents[2]),
    )
    started = time.monotonic()
    try:
        _follow(child, progress or (lambda fraction, stage: None), should_cancel or (lambda: False), started)
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()
    answer_path = work / "result.json"
    if not answer_path.exists():
        return SfmResult(ok=False, error=f"COLMAP stopped without an answer (exit {child.returncode})", work=work)
    return parse_answer(json.loads(answer_path.read_text(encoding="utf-8")), work)


def _follow(
    child: subprocess.Popen,
    progress: Callable[[float, str], None],
    should_cancel: Callable[[], bool],
    started: float,
) -> None:
    import os
    import selectors

    assert child.stdout is not None
    if os.name == "nt":
        # No select on pipes on Windows: read lines as they come; cancel is
        # checked between them.
        for line in child.stdout:
            _report(line, progress)
            if should_cancel():
                raise Cancelled()
        child.wait()
        return
    selector = selectors.DefaultSelector()
    selector.register(child.stdout, selectors.EVENT_READ)
    while True:
        if should_cancel():
            raise Cancelled()
        if time.monotonic() - started > TIMEOUT_S:
            raise RuntimeError("COLMAP took longer than 30 minutes")
        if selector.select(POLL_S):
            line = child.stdout.readline()
            if line:
                _report(line, progress)
                continue
        if child.poll() is not None:
            for line in child.stdout:
                _report(line, progress)
            return


def _report(line: str, progress: Callable[[float, str], None]) -> None:
    try:
        event = json.loads(line)
    except ValueError:
        return
    if isinstance(event, dict) and "fraction" in event:
        progress(float(event["fraction"]), str(event.get("stage", "")))


def parse_answer(answer: dict[str, Any], work: Path | None = None) -> SfmResult:
    """The child's ``result.json`` as an :class:`SfmResult`."""
    if not answer.get("ok"):
        return SfmResult(ok=False, error=str(answer.get("error") or "COLMAP failed"), work=work)
    images = {
        name: SfmImage(
            cfw=np.asarray(entry["cfw"], dtype=np.float64),
            k=np.asarray(entry["k"], dtype=np.float64),
            width=int(entry["width"]),
            height=int(entry["height"]),
            observations=int(entry["observations"]),
        )
        for name, entry in answer.get("images", {}).items()
    }
    return SfmResult(
        ok=True,
        images=images,
        points=int(answer.get("points", 0)),
        reprojection_px=float(answer.get("reprojection_px", 0.0)),
        work=work,
    )
