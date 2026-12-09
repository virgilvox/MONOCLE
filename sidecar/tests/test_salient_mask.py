"""Masks from a salient-object model: post-processing and the ISNet runner."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from monocle_sidecar.models.mask import isnet_onnx
from monocle_sidecar.models.mask.salient import MIN_AREA_FRACTION, SalientMask, mask_from_probability


def _blob(shape, box, value=0.9):
    probability = np.zeros(shape, dtype=np.float32)
    y0, y1, x0, x1 = box
    probability[y0:y1, x0:x1] = value
    return probability


def test_the_largest_salient_region_is_the_object():
    pytest.importorskip("cv2")
    probability = _blob((120, 160), (40, 100, 50, 120))
    probability[5:15, 5:15] = 0.95  # a smaller bright thing elsewhere
    mask = mask_from_probability(probability)
    assert mask is not None
    assert mask[70, 80] and not mask[10, 10]


def test_nothing_salient_means_no_object_in_view():
    pytest.importorskip("cv2")
    assert mask_from_probability(np.zeros((120, 160), np.float32)) is None
    assert mask_from_probability(np.full((120, 160), 0.4, np.float32)) is None


def test_a_speck_is_not_an_object():
    pytest.importorskip("cv2")
    side = int(np.sqrt(MIN_AREA_FRACTION * 120 * 160)) - 1
    assert mask_from_probability(_blob((120, 160), (10, 10 + side, 10, 10 + side))) is None


def test_the_provider_runs_its_segmenter_per_frame():
    pytest.importorskip("cv2")
    seen = []

    def segmenter(rgb):
        seen.append(rgb.shape)
        return _blob(rgb.shape[:2], (20, 60, 20, 60))

    provider = SalientMask(segmenter)
    mask = provider(Path("frame_00000.png"), np.zeros((80, 100, 3), np.uint8))
    assert mask is not None and mask.shape == (80, 100)
    assert seen == [(80, 100, 3)]


def test_isnet_input_is_the_conversions_preprocessing():
    rgb = np.zeros((48, 64, 3), np.uint8)
    rgb[..., 0] = 128
    rgb[..., 1] = 255
    tensor = isnet_onnx.to_input(rgb)
    assert tensor.shape == (1, 3, 1024, 1024) and tensor.dtype == np.float32
    assert np.allclose(tensor[0, 0], 0.0)
    assert np.allclose(tensor[0, 1], (255 - 128) / 256)
    assert np.allclose(tensor[0, 2], -0.5)


def test_isnet_output_comes_back_at_the_frame_size_in_range():
    out = np.full((1, 1, 1024, 1024), 1.2, np.float32)
    out[..., :512] = -0.1
    prob = isnet_onnx.to_frame(out, 48, 64)
    assert prob.shape == (48, 64)
    assert prob.min() == 0.0 and prob.max() == 1.0


def test_isnet_loads_once_per_process(monkeypatch, tmp_path):
    weights = tmp_path / "isnet.onnx"
    weights.write_bytes(b"")
    monkeypatch.setenv(isnet_onnx.WEIGHTS.env_var, str(weights))
    monkeypatch.setattr(isnet_onnx, "_shared", {})
    built = []

    class Fake:
        def __init__(self, path):
            built.append(path)

    monkeypatch.setattr(isnet_onnx, "ISNet", Fake)
    first = isnet_onnx.shared_model()
    assert isnet_onnx.shared_model() is first
    assert built == [str(weights)]


@pytest.mark.walk
def test_isnet_finds_a_plain_object_on_a_plain_background():
    pytest.importorskip("onnxruntime")
    pytest.importorskip("cv2")
    try:
        model = isnet_onnx.shared_model()
    except Exception as error:  # noqa: BLE001 - no weights, no network
        pytest.skip(f"ISNet weights unavailable: {error}")
    rgb = np.full((240, 320, 3), 200, np.uint8)
    yy, xx = np.mgrid[:240, :320]
    disc = (yy - 120) ** 2 + (xx - 160) ** 2 < 60**2
    rgb[disc] = (180, 30, 30)
    mask = SalientMask(model.probability)(None, rgb)
    assert mask is not None
    iou = (mask & disc).sum() / (mask | disc).sum()
    assert iou > 0.8
