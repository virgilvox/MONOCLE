"""Looking up model weights: override, cache, download."""

from __future__ import annotations

from pathlib import Path

import pytest

from monocle_sidecar.errors import MissingModel
from monocle_sidecar.models.weights import Weights, resolve_weights

WEIGHTS = Weights("org/model", "onnx/model.onnx", "MONOCLE_TEST_WEIGHTS", "test model", "abc123")


def test_the_override_wins_and_a_missing_one_is_an_error(monkeypatch, tmp_path: Path):
    file = tmp_path / "model.onnx"
    file.write_bytes(b"")
    monkeypatch.setenv(WEIGHTS.env_var, str(file))
    assert resolve_weights(WEIGHTS) == str(file)
    monkeypatch.setenv(WEIGHTS.env_var, str(tmp_path / "absent.onnx"))
    with pytest.raises(MissingModel, match=WEIGHTS.env_var):
        resolve_weights(WEIGHTS)


def test_the_cache_is_tried_offline_before_the_network(monkeypatch):
    hub = pytest.importorskip("huggingface_hub")
    monkeypatch.delenv(WEIGHTS.env_var, raising=False)
    calls = []

    def fake(repo, filename, revision=None, local_files_only=False):
        calls.append((repo, filename, local_files_only))
        assert revision == WEIGHTS.revision
        if local_files_only:
            raise OSError("not cached")
        return "/downloaded/model.onnx"

    monkeypatch.setattr(hub, "hf_hub_download", fake)
    assert resolve_weights(WEIGHTS) == "/downloaded/model.onnx"
    assert calls == [("org/model", "onnx/model.onnx", True), ("org/model", "onnx/model.onnx", False)]


def test_a_failed_download_names_the_model(monkeypatch):
    hub = pytest.importorskip("huggingface_hub")
    monkeypatch.delenv(WEIGHTS.env_var, raising=False)

    def offline(repo, filename, revision=None, local_files_only=False):
        raise OSError("connection timed out")

    monkeypatch.setattr(hub, "hf_hub_download", offline)
    with pytest.raises(MissingModel, match="Could not download the test model"):
        resolve_weights(WEIGHTS)
