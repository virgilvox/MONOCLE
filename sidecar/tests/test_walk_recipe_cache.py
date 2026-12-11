"""The walk recipe's stage cache, end to end with the real depth model.

A second Object scan of the same frames at another quality must reuse the fused
volume and never run the depth model; a live scan's depth must carry over to the
Object scan that follows it.
"""

from __future__ import annotations

import pytest

pytestmark = pytest.mark.walk


@pytest.fixture(scope="module")
def frames(tmp_path_factory):
    pytest.importorskip("open3d")
    pytest.importorskip("cv2")
    pytest.importorskip("onnxruntime")
    from monocle_eval.fixtures import load_fixture, write_fixture
    from monocle_eval.scenes import fixture_spec
    from monocle_sidecar.models.depth.da2_onnx import resolve_model_path

    try:
        resolve_model_path()
    except Exception as error:  # noqa: BLE001 - no weights, no network
        pytest.skip(f"Depth Anything V2 weights unavailable: {error}")
    return load_fixture(write_fixture(fixture_spec("orbit-box"), tmp_path_factory.mktemp("fx")))


def _reconstruct(fixture, out_dir, cache_dir, quality):
    from monocle_sidecar.backends.walkaround import WalkaroundBackend
    from monocle_sidecar.registry import Registry

    backend = WalkaroundBackend(Registry.load().config("depth-anything-v2-walk"))
    params = {
        "framesDir": str(fixture.root),
        "outputDir": str(out_dir),
        "cacheDir": str(cache_dir),
        "quality": quality,
        "color": True,
    }
    return backend.reconstruct(params, lambda *_: None, lambda: False)


def test_a_new_quality_reruns_only_finish_and_export(frames, tmp_path, monkeypatch):
    from monocle_sidecar.models.depth import da2_onnx

    cache = tmp_path / "cache"
    first = _reconstruct(frames, tmp_path / "out1", cache, "balanced")
    assert len(list((cache / "depth").glob("*.npy"))) == len(frames.frames)
    assert len(list((cache / "fuse").iterdir())) == 1

    def no_model(*_args, **_kwargs):
        raise AssertionError("the depth model ran on a cached capture")

    monkeypatch.setattr(da2_onnx.DepthAnythingV2, "disparity", no_model)
    second = _reconstruct(frames, tmp_path / "out2", cache, "fast")
    assert len(list((cache / "fuse").iterdir())) == 1
    assert len(list((cache / "finish").iterdir())) == 2
    # Cropped to the object, the box is under both tiers' budgets, so the
    # counts can tie; what matters is that finish reran without fusing again.
    assert second["triangleCount"] <= first["triangleCount"]


def test_live_depth_carries_over_to_the_object_scan(frames, tmp_path, monkeypatch):
    from monocle_sidecar.depth_runner import DepthRunner
    from monocle_sidecar.live import LiveWalkFusion
    from monocle_sidecar.models.depth import da2_onnx

    cache = tmp_path / "cache"
    live = LiveWalkFusion(depth_runner=DepthRunner(frames_dir=frames.root, cache_dir=cache), frames_dir=frames.root)
    for path in frames.frames:
        live.add_frame(path)

    def no_model(*_args, **_kwargs):
        raise AssertionError("the depth model ran again after the live scan")

    monkeypatch.setattr(da2_onnx.DepthAnythingV2, "disparity", no_model)
    result = _reconstruct(frames, tmp_path / "out", cache, "balanced")
    assert result["triangleCount"] > 0
