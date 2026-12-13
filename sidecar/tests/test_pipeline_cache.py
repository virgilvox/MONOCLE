"""Stage and array caches: hits, misses, invalidation, and crash safety."""

from __future__ import annotations

import numpy as np
import pytest

from monocle_sidecar.pipelines.cache import (
    ArrayCache,
    StageCache,
    hash_array,
    hash_file,
    stage_key,
)


def test_keys_change_with_version_params_or_inputs_and_ignore_dict_order():
    base = stage_key("fuse", 1, {"a": 1, "b": 2}, ["x"])
    assert stage_key("fuse", 1, {"b": 2, "a": 1}, ["x"]) == base
    assert stage_key("fuse", 2, {"a": 1, "b": 2}, ["x"]) != base
    assert stage_key("fuse", 1, {"a": 1, "b": 3}, ["x"]) != base
    assert stage_key("fuse", 1, {"a": 1, "b": 2}, ["y"]) != base
    assert stage_key("finish", 1, {"a": 1, "b": 2}, ["x"]) != base


def test_a_stage_builds_once_then_hits(tmp_path):
    cache = StageCache(tmp_path)
    calls = []

    def build(folder):
        calls.append(folder)
        (folder / "out.txt").write_text("done")
        return {"frames": 3}

    first = cache.get_or_build("fuse", "k1", build)
    second = cache.get_or_build("fuse", "k1", build)
    assert first == second and len(calls) == 1
    assert (first / "out.txt").read_text() == "done"
    assert StageCache.meta(first) == {"frames": 3}


def test_a_discarded_entry_is_built_again(tmp_path):
    cache = StageCache(tmp_path)
    calls = []

    def build(folder):
        calls.append(folder)
        return {}

    cache.get_or_build("fuse", "k", build)
    cache.discard("fuse", "k")
    assert cache.get("fuse", "k") is None
    cache.get_or_build("fuse", "k", build)
    assert len(calls) == 2
    cache.discard("fuse", "missing")  # nothing there is not an error


def test_a_failed_build_leaves_nothing_behind(tmp_path):
    cache = StageCache(tmp_path)

    def build(folder):
        (folder / "partial.txt").write_text("half")
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        cache.get_or_build("fuse", "k1", build)
    assert cache.get("fuse", "k1") is None
    assert list((tmp_path / "fuse").iterdir()) == []


def test_an_entry_without_status_is_not_a_hit_and_gets_rebuilt(tmp_path):
    cache = StageCache(tmp_path)
    leftover = cache.entry("fuse", "k1")
    leftover.mkdir(parents=True)
    (leftover / "stale.txt").write_text("from a crash")
    assert cache.get("fuse", "k1") is None
    folder = cache.get_or_build("fuse", "k1", lambda f: (f / "fresh.txt").write_text("ok") and None)
    assert (folder / "fresh.txt").exists() and not (folder / "stale.txt").exists()


def test_content_hashes_ignore_names_but_not_bytes(tmp_path):
    a, b, c = tmp_path / "a.png", tmp_path / "b.png", tmp_path / "c.png"
    a.write_bytes(b"same")
    b.write_bytes(b"same")
    c.write_bytes(b"diff")
    assert hash_file(a) == hash_file(b) != hash_file(c)
    x = np.zeros((2, 3), np.float32)
    assert hash_array(x) != hash_array(x.reshape(3, 2))
    assert hash_array(x) != hash_array(x.astype(np.float64))


def test_array_cache_round_trips_and_misses_cleanly(tmp_path):
    cache = ArrayCache(tmp_path / "depth")
    assert cache.get("k") is None
    data = np.arange(6, dtype=np.float32).reshape(2, 3)
    cache.put("k", data)
    np.testing.assert_array_equal(cache.get("k"), data)
    (tmp_path / "depth" / "bad.npy").write_bytes(b"not numpy")
    assert cache.get("bad") is None
