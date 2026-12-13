"""Tests for the Depth Anything 3 multi-view backend and its registry entry.

These run without any model weights or the 'reconstruct' extra installed: the
backend must still be listable and must fail with a clear, actionable error.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from monocle_sidecar.registry import Registry


def _noop_notify(method: str, params: dict) -> None:
    pass


def test_reconstruct_without_extras_raises_helpful_error(tmp_path: Path) -> None:
    backend = Registry.load().instantiate("depth-anything-3")
    params = {"framesDir": str(tmp_path), "outputDir": str(tmp_path / "out")}

    with pytest.raises(RuntimeError, match="reconstruct"):
        backend.reconstruct(params, _noop_notify, lambda: False)


def test_registry_lists_depth_anything_3_multiview() -> None:
    infos = {info["id"]: info for info in Registry.load().describe_all()}

    assert "depth-anything-3" in infos
    entry = infos["depth-anything-3"]
    assert entry["capabilities"]["multiview"] is True
    # Default checkpoint is Apache-2.0 (DA3-BASE); CC-BY-NC weights are opt-in.
    assert entry["commercialUse"] is True

    # The other backends must still be registered.
    assert "synthetic" in infos
    assert "depth-anything-v2-small" in infos


def test_pad_extrinsic_promotes_3x4_to_4x4() -> None:
    np = pytest.importorskip("numpy")
    from monocle_sidecar.models.depth.da3_runtime import pad_extrinsic as _pad_extrinsic

    # DA3 hands back a (3, 4) [R | t] world->camera matrix.
    pose_3x4 = np.arange(12, dtype=np.float64).reshape(3, 4)
    result = _pad_extrinsic(pose_3x4)

    assert result.shape == (4, 4)
    # Top three rows are preserved verbatim; the added row is the homogeneous one.
    assert np.array_equal(result[:3], pose_3x4)
    assert np.array_equal(result[3], np.array([0.0, 0.0, 0.0, 1.0]))


def test_pad_extrinsic_passes_4x4_through() -> None:
    np = pytest.importorskip("numpy")
    from monocle_sidecar.models.depth.da3_runtime import pad_extrinsic as _pad_extrinsic

    pose = np.eye(4, dtype=np.float64)
    assert np.array_equal(_pad_extrinsic(pose), pose)


def test_pad_extrinsic_rejects_unexpected_shape() -> None:
    np = pytest.importorskip("numpy")
    from monocle_sidecar.models.depth.da3_runtime import pad_extrinsic as _pad_extrinsic

    with pytest.raises(RuntimeError, match="unexpected shape"):
        _pad_extrinsic(np.zeros((2, 2), dtype=np.float64))


def _prediction(conf):
    from types import SimpleNamespace

    import numpy as np

    n = len(conf)
    k = np.array([[10.0, 0, 2], [0, 10.0, 2], [0, 0, 1]])
    return SimpleNamespace(
        depth=np.ones((n, 4, 4), np.float32),
        intrinsics=np.stack([k] * n),
        extrinsics=np.stack([np.eye(4)[:3]] * n),
        conf=np.asarray(conf, np.float32),
    )


def test_low_confidence_pixels_are_dropped_like_da3s_own_export() -> None:
    pytest.importorskip("numpy")
    import numpy as np

    from monocle_sidecar.models.depth.da3_runtime import confidence_threshold, prediction_to_views

    # Confidence 1 to 32 over two views: the 40th percentile is the cut.
    conf = np.arange(1, 33, dtype=np.float32).reshape(2, 4, 4)
    threshold = confidence_threshold(conf)
    assert threshold == pytest.approx(np.percentile(conf, 40))
    views = prediction_to_views(_prediction(conf), [None, None])
    kept = np.stack([depth > 0 for depth, _, _ in views])
    assert np.array_equal(kept, conf >= threshold)
    # The cut is over both views at once: the first view, all low, loses most.
    assert kept[0].sum() < kept[1].sum()


def test_the_confidence_cut_has_a_floor_and_a_ceiling() -> None:
    pytest.importorskip("numpy")
    import numpy as np

    from monocle_sidecar.models.depth.da3_runtime import confidence_threshold

    # Half the pixels near no confidence: the 40th percentile is under the
    # floor, so the floor (1.05) decides and drops exactly that half.
    half = np.concatenate([np.full(8, 1.01), np.full(8, 5.0)])
    assert confidence_threshold(half) == pytest.approx(1.05)
    # Everything under the floor: the 90th-percentile ceiling still keeps the
    # top tenth rather than dropping every pixel.
    low = np.linspace(1.0, 1.04, 16)
    assert confidence_threshold(low) == pytest.approx(np.percentile(low, 90))
    # Uniform confidence keeps everything.
    assert confidence_threshold(np.full((2, 4, 4), 3.0)) == pytest.approx(3.0)


def test_a_prediction_without_confidence_keeps_every_pixel() -> None:
    pytest.importorskip("numpy")
    from types import SimpleNamespace

    import numpy as np

    from monocle_sidecar.models.depth.da3_runtime import prediction_to_views

    full = _prediction(np.ones((1, 4, 4)))
    bare = SimpleNamespace(depth=full.depth, intrinsics=full.intrinsics, extrinsics=full.extrinsics)
    (depth, _, _), = prediction_to_views(bare, [None])
    assert (depth > 0).all()


def test_large_is_the_retrained_checkpoint_and_prefers_the_apps_download(monkeypatch, tmp_path) -> None:
    from monocle_sidecar.models.depth import da3_runtime

    monkeypatch.delenv("MONOCLE_DA3_CKPT", raising=False)
    monkeypatch.delenv(da3_runtime.LARGE_CKPT_ENV, raising=False)
    assert da3_runtime.resolve_checkpoint("large") == "depth-anything/DA3-LARGE-1.1"
    monkeypatch.setenv(da3_runtime.LARGE_CKPT_ENV, str(tmp_path))
    assert da3_runtime.resolve_checkpoint("Large") == str(tmp_path)
    # Other sizes are untouched by it.
    assert da3_runtime.resolve_checkpoint("giant") == "depth-anything/DA3-GIANT-1.1"


def test_giant_prefers_the_apps_download(monkeypatch, tmp_path) -> None:
    from monocle_sidecar.models.depth import da3_runtime

    monkeypatch.delenv("MONOCLE_DA3_CKPT", raising=False)
    monkeypatch.delenv(da3_runtime.LARGE_CKPT_ENV, raising=False)
    monkeypatch.delenv(da3_runtime.GIANT_CKPT_ENV, raising=False)
    assert da3_runtime.resolve_checkpoint("giant") == "depth-anything/DA3-GIANT-1.1"
    monkeypatch.setenv(da3_runtime.GIANT_CKPT_ENV, str(tmp_path))
    assert da3_runtime.resolve_checkpoint("giant") == str(tmp_path)
    assert da3_runtime.resolve_checkpoint("large") == "depth-anything/DA3-LARGE-1.1"
