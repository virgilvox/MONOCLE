"""The shared Depth Anything V2 model: lookup, caching, and output shape."""

from __future__ import annotations

from pathlib import Path

import pytest

from monocle_sidecar.errors import MissingModel
from monocle_sidecar.models.depth import da2_onnx


def test_env_path_wins_and_a_missing_one_is_an_error(monkeypatch, tmp_path: Path):
    weights = tmp_path / "model.onnx"
    weights.write_bytes(b"")
    monkeypatch.setenv(da2_onnx.ENV_MODEL_PATH, str(weights))
    assert da2_onnx.resolve_model_path() == str(weights)
    monkeypatch.setenv(da2_onnx.ENV_MODEL_PATH, str(tmp_path / "absent.onnx"))
    with pytest.raises(RuntimeError, match=da2_onnx.ENV_MODEL_PATH):
        da2_onnx.resolve_model_path()


def test_the_cache_is_tried_offline_before_the_network(monkeypatch):
    hub = pytest.importorskip("huggingface_hub")
    monkeypatch.delenv(da2_onnx.ENV_MODEL_PATH, raising=False)
    calls = []

    def fake_download(repo, filename, revision=None, local_files_only=False):
        calls.append(local_files_only)
        if local_files_only:
            raise OSError("not cached")
        return "/downloaded/model.onnx"

    monkeypatch.setattr(hub, "hf_hub_download", fake_download)
    assert da2_onnx.resolve_model_path() == "/downloaded/model.onnx"
    assert calls == [True, False]


def test_the_model_loads_once_per_process(monkeypatch, tmp_path: Path):
    weights = tmp_path / "model.onnx"
    weights.write_bytes(b"")
    monkeypatch.setenv(da2_onnx.ENV_MODEL_PATH, str(weights))
    monkeypatch.setattr(da2_onnx, "_shared", {})
    built = []

    class Fake:
        def __init__(self, path):
            built.append(path)

    monkeypatch.setattr(da2_onnx, "DepthAnythingV2", Fake)
    first = da2_onnx.shared_model()
    assert da2_onnx.shared_model() is first
    assert built == [str(weights)]


@pytest.mark.slow
def test_disparity_matches_the_frame_size():
    pytest.importorskip("onnxruntime")
    pytest.importorskip("PIL")
    np = pytest.importorskip("numpy")
    from PIL import Image

    try:
        model = da2_onnx.shared_model()
    except Exception as error:  # noqa: BLE001 - no weights, no network
        pytest.skip(f"Depth Anything V2 weights unavailable: {error}")
    image = Image.fromarray(np.full((48, 64, 3), 128, dtype=np.uint8))
    disparity = model.disparity(image)
    assert disparity.shape == (48, 64)
    assert disparity.dtype == np.float32
    assert model.providers[-1] == "CPUExecutionProvider"


def test_a_failed_download_is_a_missing_model(monkeypatch):
    hub = pytest.importorskip("huggingface_hub")
    monkeypatch.delenv(da2_onnx.ENV_MODEL_PATH, raising=False)

    def offline(repo, filename, revision=None, local_files_only=False):
        raise OSError("connection timed out")

    monkeypatch.setattr(hub, "hf_hub_download", offline)
    with pytest.raises(MissingModel, match="Could not download"):
        da2_onnx.resolve_model_path()
