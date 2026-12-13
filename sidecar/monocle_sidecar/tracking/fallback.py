"""Run a second engine when the first runs out of memory.

Depth Anything 3 is the better engine where it fits, but how much GPU memory
is free changes from run to run. :class:`FallbackOnMemory` remembers the frames
it was given and, if the primary engine's ``finish`` raises
:class:`~monocle_sidecar.errors.OutOfMemory`, replays them into the fallback.
It speaks the engine interface the walk recipe uses (``add_frame``, ``mesh``,
``finish``, ``placed_poses``, ``frame_count``, ``tracking``).
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..backends.base import Cancelled
from ..errors import OutOfMemory
from ..progress import call_finish

log = logging.getLogger(__name__)

# The result's warning when the fallback built it (see ``resultWarnings.ts``).
OUT_OF_MEMORY = "da3-out-of-memory"


class FallbackOnMemory:
    def __init__(self, primary: Any, fallback: Callable[[], Any]) -> None:
        self._primary = primary
        self._make_fallback = fallback
        self._active = primary
        self._paths: list[Path] = []
        self.fell_back = False

    @property
    def placed_poses(self) -> dict[int, Any]:
        return self._active.placed_poses

    @property
    def warnings(self) -> list[str]:
        """The active engine's warnings, and :data:`OUT_OF_MEMORY` once the
        fallback has taken over."""
        own = list(getattr(self._active, "warnings", []))
        return own + [OUT_OF_MEMORY] if self.fell_back else own

    @property
    def provisional(self) -> bool:
        """Whether this result stands in for the one asked for. The walk
        recipe does not cache it, so asking again tries the primary again
        (after the user has closed other apps, say)."""
        return self.fell_back

    @property
    def frame_count(self) -> int:
        return self._active.frame_count

    @property
    def tracking(self) -> str:
        return self._active.tracking

    def add_frame(self, path: Path) -> Any:
        self._paths.append(Path(path))
        return self._active.add_frame(path)

    def mesh(self) -> Any:
        return self._active.mesh()

    @property
    def finish_share(self) -> float:
        """How much of the scan happens in finish, as the primary engine says."""
        return float(getattr(self._primary, "finish_share", 0.0))

    def finish(
        self,
        progress: Callable[[float, str], None] | None = None,
        should_cancel: Callable[[], bool] | None = None,
    ) -> Any:
        """The primary engine's result, or on running out of memory the
        fallback's after replaying every frame into it. ``should_cancel`` goes
        to whichever engine takes it and is polled between replayed frames."""
        report = progress or (lambda ratio, message: None)
        cancelled = should_cancel or (lambda: False)
        try:
            return call_finish(self._primary.finish, report, cancelled)
        except OutOfMemory as error:
            log.warning("%s; scanning with the object engine instead", error)
        self.fell_back = True
        self._active = self._make_fallback()
        for count, path in enumerate(self._paths, start=1):
            if cancelled():
                raise Cancelled()
            self._active.add_frame(path)
            report(count / len(self._paths), f"out of GPU memory: object engine, frame {count} of {len(self._paths)}")
        if cancelled():
            raise Cancelled()
        finish = getattr(self._active, "finish", None)
        return call_finish(finish, report, cancelled) if finish is not None else self._active.mesh()

