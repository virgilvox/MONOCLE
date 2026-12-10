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


def test_a_heavy_job_waits_for_the_running_warm_up():
    import threading

    release = threading.Event()
    done = []

    def slow():
        release.wait(5)
        done.append(True)

    warmup.start((slow,))
    threading.Timer(0.1, release.set).start()
    warmup.wait(timeout=5)
    assert done == [True]


def test_waiting_with_no_warm_up_returns_at_once():
    warmup.wait(timeout=0.01)
