"""Warming the live models up in the background."""

from __future__ import annotations

from monocle_sidecar import warmup


def test_every_loader_runs_even_after_one_fails():
    ran: list[str] = []

    def broken() -> None:
        ran.append("broken")
        raise FileNotFoundError("no weights")

    def fine() -> None:
        ran.append("fine")

    warmup.start((broken, fine)).join(timeout=5)
    assert ran == ["broken", "fine"]


def test_the_thread_does_not_hold_the_process_open():
    thread = warmup.start(())
    thread.join(timeout=5)
    assert thread.daemon
