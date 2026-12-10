"""How many views one Depth Anything 3 pass may take, and what to do when a
pass still runs out of GPU memory.

DA3 holds every view in memory at once, so its peak grows with the view
count. On a 16 GB M1 under the MPS cap (see ``models/mps_compat.py``) 16 views
at 504 px fit and 24 do not. Other work in the same process (the live
preview's Core ML models) and other apps shrink that margin, so a pass that
fits one day can fail the next. A failed pass is retried on half the views,
evenly spread, down to :data:`MIN_VIEWS`; fewer views give a coarser scan, not
a failed one.
"""

from __future__ import annotations

import gc
import logging
from collections.abc import Callable
from typing import TypeVar

from ...errors import OutOfMemory

log = logging.getLogger(__name__)

# Views per pass by torch device. CUDA cards vary too much to pin, and the
# backend's own frame cap (40) applies there.
MAX_VIEWS_BY_DEVICE = {"mps": 16, "cpu": 16}
DEFAULT_MAX_VIEWS = 40
# Below this a pass has too little overlap to pose the cameras together.
MIN_VIEWS = 4

T = TypeVar("T")


def max_views(device: str) -> int:
    """The most views one pass starts with on ``device`` (``mps``, ``cuda``, ``cpu``)."""
    return MAX_VIEWS_BY_DEVICE.get(device, DEFAULT_MAX_VIEWS)


def spread(total: int, limit: int) -> list[int]:
    """At most ``limit`` indices spread evenly over ``total`` items, ends included."""
    if total <= limit:
        return list(range(total))
    if limit <= 1:
        return [0]
    last = total - 1
    return sorted({round(i * last / (limit - 1)) for i in range(limit)})


def attempts(total: int, cap: int) -> list[int]:
    """The view counts to try, largest first: the cap (or every view, if fewer),
    then halves down to :data:`MIN_VIEWS`."""
    count = min(total, cap)
    out = [count]
    while count // 2 >= MIN_VIEWS:
        count //= 2
        out.append(count)
    return out


def is_out_of_memory(error: BaseException) -> bool:
    """True for torch's MPS and CUDA out-of-memory failures."""
    return "out of memory" in str(error).lower()


def run_within_memory(
    total: int,
    cap: int,
    run: Callable[[list[int]], T],
    release: Callable[[], None] = lambda: None,
) -> tuple[list[int], T]:
    """Call ``run`` with evenly spread view indices, fewer each time it runs
    out of memory. Returns the indices that worked and ``run``'s result.

    ``release`` frees the device's cached memory between attempts. It runs
    after the failed attempt's exception (and the tensors its traceback holds)
    has been dropped, which is when that memory can actually be returned.

    Raises:
        OutOfMemory: even :data:`MIN_VIEWS` views did not fit.
    """
    tried = attempts(total, cap)
    for number, count in enumerate(tried):
        indices = spread(total, count)
        try:
            return indices, run(indices)
        except Exception as error:
            if not is_out_of_memory(error):
                raise
            log.warning("Depth Anything 3 ran out of memory on %d views", count)
        # Only an out-of-memory failure gets here, its traceback now released.
        gc.collect()
        release()
        if number + 1 < len(tried):
            log.warning("retrying on %d views", tried[number + 1])
    raise OutOfMemory(
        f"Depth Anything 3 ran out of GPU memory even on {tried[-1]} views. "
        "Close other apps and try again, or pick a lighter method in Advanced."
    )
