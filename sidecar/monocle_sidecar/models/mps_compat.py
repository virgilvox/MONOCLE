"""Run torch models on Apple GPUs (MPS) under older torch and older macOS.

On macOS 12 the newest torch that still enables MPS is the 2.4 line (2.5 needs
macOS 13, 2.9 needs 14). Depth Anything 3 is written against newer torch and
breaks there in four places, each patched here:

1. ``torch.cuda.is_bf16_supported()`` raises without CUDA before 2.5; DA3 calls
   it unconditionally to pick an autocast dtype. Patched to answer False.
2. ``torch.autocast(device_type="mps")`` is rejected before 2.5, even when
   disabled. Patched to a no-op context on MPS, so the model runs in float32.
3. ``int ** float_tensor`` takes MPS's int64 pow, which macOS before 13.2 lacks
   (DA3's RoPE and position embeddings). Patched to promote the int base.
4. ``scaled_dot_product_attention`` on MPS before 2.5 materializes the whole
   score matrix. Over a dozen views that is several gigabytes in one block,
   enough to push a 16 GB machine into swap. Patched to run the queries in
   slices with a bounded score buffer; the result is the same.

``limit_mps_memory`` caps what MPS may allocate. The default cap is 1.7 times
the recommended working set, which on a 16 GB Mac is more than the machine
has; a model that outgrows the cap here fails with an out-of-memory error
instead of freezing the computer.

Everything is idempotent and leaves CUDA and CPU behavior alone.
"""

from __future__ import annotations

import contextlib
import os
from typing import Any

# Share of the recommended GPU working set MPS may use (high), and where it
# starts returning memory to the system (low). The low mark must not exceed
# the high one.
MPS_HIGH_WATERMARK = "0.5"
MPS_LOW_WATERMARK = "0.4"

# Bytes of attention scores computed at once by the sliced attention.
SDPA_SLICE_BYTES = 256 * 2**20

_PATCHED_FLAG = "_monocle_mps_compat"


def limit_mps_memory() -> None:
    """Cap MPS allocations. Takes effect only before MPS first allocates, so
    call it before moving a model to the GPU. An explicit user setting wins."""
    # Set as a pair: one of ours beside a user's own value can put the low mark
    # above the high one, which torch rejects.
    high = "PYTORCH_MPS_HIGH_WATERMARK_RATIO"
    low = "PYTORCH_MPS_LOW_WATERMARK_RATIO"
    if high not in os.environ and low not in os.environ:
        os.environ[high] = MPS_HIGH_WATERMARK
        os.environ[low] = MPS_LOW_WATERMARK


def torch_version(torch: Any) -> tuple[int, int]:
    """(major, minor) of the installed torch, e.g. (2, 4)."""
    parts = str(torch.__version__).split("+")[0].split(".")
    return int(parts[0]), int(parts[1])


def needs_patches(torch: Any) -> bool:
    """True on the torch line that predates MPS autocast and sliced attention."""
    return torch_version(torch) < (2, 5)


def apply(torch: Any) -> bool:
    """Patch ``torch`` for DA3 on MPS when it is older than 2.5. Returns True
    when the patches are in place (now or from an earlier call)."""
    if getattr(torch, _PATCHED_FLAG, False):
        return True
    if not needs_patches(torch):
        return False
    _patch_bf16_check(torch)
    _patch_autocast(torch)
    _patch_rpow(torch)
    _patch_attention(torch)
    setattr(torch, _PATCHED_FLAG, True)
    return True


def _patch_bf16_check(torch: Any) -> None:
    if torch.cuda.is_available():
        return
    torch.cuda.is_bf16_supported = lambda *args, **kwargs: False


def _patch_autocast(torch: Any) -> None:
    original = torch.autocast

    class MpsSafeAutocast(original):  # type: ignore[misc, valid-type]
        def __new__(cls, device_type: str, *args: Any, **kwargs: Any) -> Any:
            if device_type == "mps":
                return contextlib.nullcontext()
            return original(device_type, *args, **kwargs)

    torch.autocast = MpsSafeAutocast


def _patch_rpow(torch: Any) -> None:
    original = torch.Tensor.__rpow__

    def float_base_rpow(self: Any, other: Any) -> Any:
        if isinstance(other, int) and not isinstance(other, bool) and self.is_floating_point():
            other = float(other)
        return original(self, other)

    torch.Tensor.__rpow__ = float_base_rpow


def slice_rows(q_shape: tuple[int, ...], k_len: int, element_size: int, budget: int) -> int:
    """How many query rows fit the score budget for one attention call."""
    batch_heads = 1
    for dim in q_shape[:-2]:
        batch_heads *= dim
    per_row = max(1, batch_heads * k_len * element_size)
    return max(1, budget // per_row)


def attention_in_slices(
    torch: Any, attention: Any, q: Any, k: Any, v: Any, rows: int, attn_mask: Any = None, **kwargs: Any
) -> Any:
    """``attention`` over ``rows`` queries at a time, joined back together.
    Each query row attends to every key, so slicing the queries is exact."""
    parts = []
    for start in range(0, q.shape[-2], rows):
        mask = attn_mask[..., start : start + rows, :] if attn_mask is not None else None
        parts.append(attention(q[..., start : start + rows, :], k, v, attn_mask=mask, **kwargs))
    return torch.cat(parts, dim=-2)


def _patch_attention(torch: Any) -> None:
    functional = torch.nn.functional
    original = functional.scaled_dot_product_attention

    def sliced_attention(
        q: Any,
        k: Any,
        v: Any,
        attn_mask: Any = None,
        dropout_p: float = 0.0,
        is_causal: bool = False,
        **kwargs: Any,
    ) -> Any:
        rows = slice_rows(tuple(q.shape), k.shape[-2], q.element_size(), SDPA_SLICE_BYTES)
        if q.device.type != "mps" or is_causal or rows >= q.shape[-2]:
            return original(
                q, k, v, attn_mask=attn_mask, dropout_p=dropout_p, is_causal=is_causal, **kwargs
            )
        return attention_in_slices(
            torch, original, q, k, v, rows, attn_mask=attn_mask, dropout_p=dropout_p, **kwargs
        )

    functional.scaled_dot_product_attention = sliced_attention
