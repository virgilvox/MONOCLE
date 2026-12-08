"""Jobs: per-job cancel and typed failures."""

from __future__ import annotations

import threading
import time

import pytest

from monocle_sidecar.backends.base import Cancelled
from monocle_sidecar.errors import EmptyResult, NoFrames, error_kind
from monocle_sidecar.jobs import CANCELLED_CODE, FAILED_CODE, JobRunner, job_key


class _Server:
    DEFERRED = object()

    def __init__(self):
        self.replies: dict = {}
        self.done = threading.Condition()

    def respond(self, request_id, result):
        with self.done:
            self.replies[request_id] = ("ok", result)
            self.done.notify_all()

    def respond_error(self, request_id, code, message, data=None):
        with self.done:
            self.replies[request_id] = ("error", code, message, data)
            self.done.notify_all()

    def wait(self, *ids, timeout=3.0):
        deadline = time.time() + timeout
        with self.done:
            while not all(i in self.replies for i in ids):
                remaining = deadline - time.time()
                assert remaining > 0, f"no reply for {ids}: {self.replies}"
                self.done.wait(remaining)


def _until_cancelled(should_cancel):
    while not should_cancel():
        time.sleep(0.005)
    raise Cancelled()


def test_cancelling_one_job_leaves_the_others_running():
    server = _Server()
    jobs = JobRunner(server)
    jobs.start(1, {"jobId": "live"}, _until_cancelled)
    jobs.start(2, {"jobId": "import"}, _until_cancelled)
    assert jobs.cancel("live") == 1
    server.wait(1)
    assert server.replies[1][1] == CANCELLED_CODE
    assert 2 not in server.replies
    assert jobs.active() == ["import"]
    assert jobs.cancel() == 1
    server.wait(2)


def test_cancelling_an_unknown_job_signals_nothing():
    jobs = JobRunner(_Server())
    assert jobs.cancel("nope") == 0


@pytest.mark.parametrize(
    "failure, kind",
    [(NoFrames("no frames found"), "no-frames"), (EmptyResult("empty"), "empty-result"), (ValueError("bug"), "internal")],
)
def test_failures_carry_their_kind(failure, kind):
    server = _Server()

    def work(_should_cancel):
        raise failure

    JobRunner(server).start(7, None, work)
    server.wait(7)
    status, code, message, data = server.replies[7]
    assert (status, code, data) == ("error", FAILED_CODE, {"kind": kind})
    assert message == str(failure)


def test_a_result_is_returned_and_the_job_forgotten():
    server = _Server()
    jobs = JobRunner(server)
    assert jobs.start(3, {"jobId": "r"}, lambda _c: {"meshPath": "x"}) is _Server.DEFERRED
    server.wait(3)
    assert server.replies[3] == ("ok", {"meshPath": "x"})
    deadline = time.time() + 1
    while jobs.active() and time.time() < deadline:
        time.sleep(0.005)
    assert jobs.active() == []


def test_job_key_prefers_the_app_job_id():
    assert job_key({"jobId": "live-3"}, 9) == "live-3"
    assert job_key({"jobId": ""}, 9) == 9
    assert job_key(None, 9) == 9
