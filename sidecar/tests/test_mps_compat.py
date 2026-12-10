"""The torch < 2.5 patches that let Depth Anything 3 run on MPS on macOS 12."""

from __future__ import annotations

import types

import pytest

from monocle_sidecar.models import mps_compat


def _fake_torch(version: str) -> object:
    return types.SimpleNamespace(__version__=version)


def test_reads_the_torch_line() -> None:
    assert mps_compat.torch_version(_fake_torch("2.4.1")) == (2, 4)
    assert mps_compat.torch_version(_fake_torch("2.11.0+cpu")) == (2, 11)


def test_patches_only_torch_before_2_5() -> None:
    assert mps_compat.needs_patches(_fake_torch("2.4.1"))
    assert not mps_compat.needs_patches(_fake_torch("2.5.0"))
    # Newer torch is left untouched.
    assert mps_compat.apply(_fake_torch("2.11.0")) is False


def test_slices_fit_the_score_budget() -> None:
    # 1 batch x 12 heads x 11664 keys x 4 bytes = 559872 bytes per query row.
    rows = mps_compat.slice_rows((1, 12, 11664, 64), 11664, 4, 256 * 2**20)
    assert rows == 256 * 2**20 // (12 * 11664 * 4)
    assert mps_compat.slice_rows((1, 1, 4, 8), 4, 4, 1) == 1  # never zero


def test_caps_mps_memory_below_the_machine(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PYTORCH_MPS_HIGH_WATERMARK_RATIO", raising=False)
    monkeypatch.delenv("PYTORCH_MPS_LOW_WATERMARK_RATIO", raising=False)
    mps_compat.limit_mps_memory()
    import os

    high = float(os.environ["PYTORCH_MPS_HIGH_WATERMARK_RATIO"])
    low = float(os.environ["PYTORCH_MPS_LOW_WATERMARK_RATIO"])
    assert 0 < low <= high < 1


def test_a_user_memory_setting_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PYTORCH_MPS_HIGH_WATERMARK_RATIO", "0.8")
    monkeypatch.delenv("PYTORCH_MPS_LOW_WATERMARK_RATIO", raising=False)
    mps_compat.limit_mps_memory()
    import os

    assert os.environ["PYTORCH_MPS_HIGH_WATERMARK_RATIO"] == "0.8"
    # Ours are set as a pair or not at all: a 0.4 low mark beside a user's
    # 0.3 high one would be rejected by torch.
    assert "PYTORCH_MPS_LOW_WATERMARK_RATIO" not in os.environ


def test_sliced_attention_matches_whole_attention() -> None:
    torch = pytest.importorskip("torch")
    functional = torch.nn.functional
    gen = torch.Generator().manual_seed(0)
    q, k, v = (torch.randn(1, 2, 37, 8, generator=gen) for _ in range(3))
    mask = torch.randn(1, 2, 37, 37, generator=gen)
    whole = functional.scaled_dot_product_attention(q, k, v, attn_mask=mask)
    sliced = mps_compat.attention_in_slices(
        torch, functional.scaled_dot_product_attention, q, k, v, rows=5, attn_mask=mask
    )
    assert torch.allclose(whole, sliced, atol=1e-6)
