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
    chosen = LOADERS if loaders is None else loaders
    thread = threading.Thread(target=_load_all, args=(chosen,), name="monocle-warmup", daemon=True)
    thread.start()
    return thread
