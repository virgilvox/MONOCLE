"""Load the live preview's models before the first frame needs them.

A live scan starts while the user is still placing the object, and the first
frame used to wait about 40 s on an M1 for Depth Anything V2 to load and
ISNet's Core ML model to compile. Loading them on a background thread at the
start of the job moves that wait into the time the user spends placing.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from typing import Any

log = logging.getLogger(__name__)


def _depth() -> None:
    from .models.depth.da2_onnx import shared_model

    shared_model()


def _mask() -> None:
    import numpy as np

    from .models.mask.isnet_onnx import shared_model

    # One small run: Core ML compiles on the first inference, not on load.
    shared_model().probability(np.zeros((32, 32, 3), np.uint8))


LOADERS: tuple[Callable[[], None], ...] = (_depth, _mask)

# The warm-up most recently started, so a heavy job can wait for it.
_current: threading.Thread | None = None
# Long enough for ISNet's Core ML compile on an M1 (about 50 s with the depth
# model), short enough that a stuck load cannot hold a scan forever.
WAIT_S = 120.0


def _load_all(loaders: tuple[Callable[[], None], ...]) -> None:
    for load in loaders:
        try:
            load()
        except Exception as error:  # noqa: BLE001 - the scan itself reports a missing model
            log.info("warm-up skipped %s: %s", load.__name__, error)


def start(loaders: tuple[Callable[[], None], ...] | None = None) -> Any:
    """Load ``loaders`` (default :data:`LOADERS`) on a daemon thread and return
    the thread. Failures are logged, not raised: the scan meets them again and
    reports them properly."""
    global _current
    chosen = LOADERS if loaders is None else loaders
    thread = threading.Thread(target=_load_all, args=(chosen,), name="monocle-warmup", daemon=True)
    thread.start()
    _current = thread
    return thread


def wait(timeout: float = WAIT_S) -> None:
    """Block until the running warm-up, if any, finishes (or ``timeout``).

    Call before a GPU-heavy job such as Depth Anything 3: a Core ML compile on
    a thread and a DA3 pass at the same time is the overlap that once took an
    8 GB machine down."""
    thread = _current
    if thread is not None and thread.is_alive():
        log.info("waiting for the model warm-up before a heavy job")
        thread.join(timeout)
