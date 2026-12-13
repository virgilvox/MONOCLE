"""Falling back to the object engine when DA3 runs out of memory."""

from __future__ import annotations

from pathlib import Path

import pytest

from monocle_sidecar.errors import EmptyResult, OutOfMemory
from monocle_sidecar.tracking.fallback import FallbackOnMemory


class _Engine:
    def __init__(self, fail_with: Exception | None = None) -> None:
        self.seen: list[str] = []
        self.fail_with = fail_with
        self.placed_poses = {}
        self.frame_count = 0
        self.tracking = "tracking"

    def add_frame(self, path: Path) -> None:
        self.seen.append(Path(path).name)
        self.frame_count += 1
        self.placed_poses[self.frame_count - 1] = "pose"

    def mesh(self) -> str:
        return "partial"

    def finish(self) -> str:
        if self.fail_with is not None:
            raise self.fail_with
        return f"mesh of {len(self.seen)}"


def test_the_primary_engine_runs_when_it_fits():
    primary = _Engine()
    engine = FallbackOnMemory(primary, lambda: pytest.fail("no fallback needed"))
    for name in ("a.png", "b.png"):
        engine.add_frame(Path(name))
    assert engine.finish() == "mesh of 2" and not engine.fell_back


def test_out_of_memory_replays_every_frame_into_the_fallback():
    fallback = _Engine()
    engine = FallbackOnMemory(_Engine(OutOfMemory("no room")), lambda: fallback)
    for name in ("a.png", "b.png", "c.png"):
        engine.add_frame(Path(name))
    assert engine.finish() == "mesh of 3"
    assert engine.fell_back and fallback.seen == ["a.png", "b.png", "c.png"]
    # The poses the finishing stages read are the fallback's.
    assert engine.placed_poses is fallback.placed_poses


def test_cancel_stops_the_replay_into_the_fallback():
    from monocle_sidecar.backends.base import Cancelled

    stop = {"now": False}

    class _Slow(_Engine):
        def add_frame(self, path: Path) -> None:
            super().add_frame(path)
            stop["now"] = True  # the user pressed Cancel during the first frame

    fallback = _Slow()
    engine = FallbackOnMemory(_Engine(OutOfMemory("no room")), lambda: fallback)
    for name in ("a.png", "b.png", "c.png"):
        engine.add_frame(Path(name))
    with pytest.raises(Cancelled):
        engine.finish(should_cancel=lambda: stop["now"])
    assert fallback.seen == ["a.png"]


def test_the_cancel_check_reaches_a_primary_that_takes_it():
    asked: list[bool] = []

    class _Cancellable(_Engine):
        def finish(self, progress=None, should_cancel=None):
            asked.append(should_cancel())
            return "mesh"

    engine = FallbackOnMemory(_Cancellable(), lambda: pytest.fail("no fallback"))
    assert engine.finish(should_cancel=lambda: False) == "mesh"
    assert asked == [False]


def test_other_failures_are_not_hidden():
    engine = FallbackOnMemory(_Engine(EmptyResult("nothing")), lambda: pytest.fail("no fallback"))
    engine.add_frame(Path("a.png"))
    with pytest.raises(EmptyResult):
        engine.finish()


def test_a_fallback_result_says_so_and_is_provisional():
    from monocle_sidecar.tracking.fallback import OUT_OF_MEMORY

    fallback = _Engine()
    fallback.warnings = ["tracking-gaps"]
    engine = FallbackOnMemory(_Engine(OutOfMemory("no room")), lambda: fallback)
    engine.add_frame(Path("a.png"))
    assert engine.warnings == [] and not engine.provisional
    engine.finish()
    assert engine.warnings == ["tracking-gaps", OUT_OF_MEMORY]
    assert engine.provisional
