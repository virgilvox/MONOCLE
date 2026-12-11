"""A job's overall progress, built from its stages.

The app draws one bar per job from each progress note's ``ratio``. Stages used
to report their own 0 to 1, so the bar filled at the end of loading and then
sat at 100% through a minute of Depth Anything 3. Here every stage owns a band
of the job's 0 to 1 and reports within it, and the ratio never goes back.
"""

from __future__ import annotations

import inspect
from collections.abc import Callable
from typing import Any

from .backends.base import Notify

# A stage's own progress: a 0 to 1 ratio within the stage and what it is doing.
StageProgress = Callable[[float, str], None]


class Progress:
    def __init__(self, notify: Notify) -> None:
        self._notify = notify
        self._last = 0.0

    @property
    def ratio(self) -> float:
        """The last overall ratio reported."""
        return self._last

    def at(self, stage: str, ratio: float, message: str = "") -> None:
        """Report an overall ratio. A lower ratio than the last one holds the bar
        where it is instead of moving it back."""
        ratio = min(1.0, max(self._last, float(ratio)))
        self._last = ratio
        self._notify("progress", {"stage": stage, "ratio": ratio, "message": message})

    def band(self, stage: str, start: float, end: float) -> StageProgress:
        """A reporter for one stage that maps its own 0 to 1 onto start..end."""

        def report(ratio: float, message: str = "") -> None:
            clamped = min(1.0, max(0.0, float(ratio)))
            self.at(stage, start + (end - start) * clamped, message)

        return report


def call_finish(
    finish: Callable[..., Any],
    report: StageProgress,
    should_cancel: Callable[[], bool] | None = None,
) -> Any:
    """Call an engine's ``finish``, handing it ``report`` when it takes a
    ``progress`` argument and ``should_cancel`` when it takes one of that
    name. Engines that fuse frame by frame have little left to do there and
    need neither; an engine that does all its work there (Depth Anything 3)
    takes both, so Cancel stops it between views instead of after them."""
    try:
        parameters = inspect.signature(finish).parameters
    except (TypeError, ValueError):
        parameters = {}
    kwargs: dict[str, Any] = {}
    if "progress" in parameters:
        kwargs["progress"] = report
    if should_cancel is not None and "should_cancel" in parameters:
        kwargs["should_cancel"] = should_cancel
    return finish(**kwargs)
