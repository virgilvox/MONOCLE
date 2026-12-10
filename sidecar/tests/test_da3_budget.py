"""Fitting a Depth Anything 3 pass into GPU memory."""

from __future__ import annotations

import pytest

from monocle_sidecar.errors import OutOfMemory, error_kind
from monocle_sidecar.models.depth import da3_budget

OOM = RuntimeError("MPS backend out of memory (MPS allocated: 4.38 GB, max allowed: 5.33 GB)")


def test_the_view_cap_follows_the_device():
    assert da3_budget.max_views("mps") == 16
    assert da3_budget.max_views("cpu") == 16
    assert da3_budget.max_views("cuda") == da3_budget.DEFAULT_MAX_VIEWS


def test_views_spread_evenly_and_keep_both_ends():
    assert da3_budget.spread(5, 10) == [0, 1, 2, 3, 4]
    assert da3_budget.spread(52, 4) == [0, 17, 34, 51]
    assert len(da3_budget.spread(52, 16)) == 16


def test_attempts_halve_down_to_the_minimum():
    assert da3_budget.attempts(52, 16) == [16, 8, 4]
    assert da3_budget.attempts(10, 16) == [10, 5]
    assert da3_budget.attempts(3, 16) == [3]


def test_a_pass_that_fits_runs_once():
    calls: list[int] = []
    kept, result = da3_budget.run_within_memory(52, 16, lambda idx: calls.append(len(idx)) or "ok")
    assert result == "ok" and calls == [16] and len(kept) == 16


def test_running_out_of_memory_retries_on_fewer_views_and_frees_memory_between():
    calls: list[int] = []
    released: list[int] = []

    def run(idx: list[int]) -> str:
        calls.append(len(idx))
        if len(idx) > 8:
            raise OOM
        return "fits"

    kept, result = da3_budget.run_within_memory(52, 16, run, lambda: released.append(1))
    assert calls == [16, 8] and result == "fits"
    assert kept == da3_budget.spread(52, 8)
    assert released == [1]


def test_other_failures_are_not_retried():
    calls: list[int] = []

    def run(idx: list[int]) -> None:
        calls.append(len(idx))
        raise ValueError("bad image")

    with pytest.raises(ValueError):
        da3_budget.run_within_memory(52, 16, run)
    assert calls == [16]


def test_no_room_at_all_is_a_typed_failure():
    def run(idx: list[int]) -> None:
        raise OOM

    with pytest.raises(OutOfMemory) as caught:
        da3_budget.run_within_memory(52, 16, run)
    assert error_kind(caught.value) == "out-of-memory"
    assert "4 views" in str(caught.value)
