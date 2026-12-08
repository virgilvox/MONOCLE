"""Long-running RPC requests as cancellable jobs.

A job runs on its own thread so the read loop stays free to receive ``cancel``.
Each job is keyed by the ``jobId`` the app put in the request params (falling
back to the JSON-RPC request id), so the app can cancel one job, say ending a
live scan, without stopping an import or a reconstruction running beside it.
``cancel`` without a ``jobId`` stops every job. The app always names one; the
broad form is for tools and tests, and shutdown simply ends the process.

Failures reach the app as JSON-RPC errors with ``data.kind`` set from
``errors.py``, so the UI can choose its guidance without parsing messages.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any

from .backends.base import Cancelled
from .errors import error_kind

# JSON-RPC error codes. Cancelled keeps its own code (the app treats it as a
# normal outcome); every other failure is a server error with a kind.
CANCELLED_CODE = -32001
FAILED_CODE = -32000

ShouldCancel = Callable[[], bool]
Work = Callable[[ShouldCancel], Any]


class JobRunner:
    """Starts jobs for an RpcServer and routes cancels to them."""

    def __init__(self, server: Any) -> None:
        self._server = server
        self._events: dict[Any, threading.Event] = {}
        self._lock = threading.Lock()

    def start(self, request_id: Any, params: dict[str, Any] | None, work: Work) -> Any:
        """Run ``work(should_cancel)`` on a thread and answer ``request_id`` with
        its result or error. Returns the server's DEFERRED sentinel."""
        job_id = job_key(params, request_id)
        event = threading.Event()
        with self._lock:
            self._events[job_id] = event

        def forget() -> None:
            with self._lock:
                if self._events.get(job_id) is event:
                    del self._events[job_id]

        def run() -> None:
            # The job leaves the active list before its answer goes out, so an
            # app that hears the answer never sees the job still listed.
            try:
                result = work(event.is_set)
            except Cancelled:
                forget()
                self._server.respond_error(request_id, CANCELLED_CODE, "cancelled", {"kind": "cancelled"})
            except Exception as error:  # noqa: BLE001 - every failure goes back to the app
                forget()
                self._server.respond_error(request_id, FAILED_CODE, str(error), {"kind": error_kind(error)})
            else:
                forget()
                self._server.respond(request_id, result)

        threading.Thread(target=run, daemon=True, name=f"job-{job_id}").start()
        return self._server.DEFERRED

    def cancel(self, job_id: Any | None = None) -> int:
        """Signal one job, or every job when ``job_id`` is None. Returns how many
        were signalled."""
        with self._lock:
            if job_id is None:
                targets = list(self._events.values())
            else:
                target = self._events.get(job_id)
                targets = [target] if target is not None else []
        for event in targets:
            event.set()
        return len(targets)

    def active(self) -> list[Any]:
        with self._lock:
            return list(self._events)


def job_key(params: dict[str, Any] | None, request_id: Any) -> Any:
    """The app's ``jobId`` when it sent one, else the request id."""
    job_id = (params or {}).get("jobId")
    return job_id if job_id not in (None, "") else request_id
