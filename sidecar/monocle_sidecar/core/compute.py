"""Where each model runs.

Provider order per model role comes from measurement on an M1 with the pinned
onnxruntime 1.19 (docs/baseline/README.md), not from what should be faster:

* depth (Depth Anything V2): CPU. The Core ML provider takes 534 of 662 nodes
  and the CPU/Core ML switching makes it 1.5x slower than CPU alone.
* mask (ISNet): Core ML first, 6x faster than CPU with matching output.

``MONOCLE_COMPUTE=cpu`` forces the CPU for every role (a fallback if Core ML
misbehaves on some machine); ``MONOCLE_COMPUTE=coreml`` tries Core ML for every
role (for benchmarking).
"""

from __future__ import annotations

import os
from collections.abc import Iterable
from typing import Any

CPU = "CPUExecutionProvider"
COREML = "CoreMLExecutionProvider"
ENV_OVERRIDE = "MONOCLE_COMPUTE"

_PREFERENCE: dict[str, tuple[str, ...]] = {
    "depth": (CPU,),
    "mask": (COREML, CPU),
}
_OVERRIDES: dict[str, tuple[str, ...]] = {
    "cpu": (CPU,),
    "coreml": (COREML, CPU),
}


def providers_for(role: str, available: Iterable[str], override: str | None = None) -> list[str]:
    """The providers to request for ``role``, best first, limited to ``available``.

    Always ends with the CPU, which every onnxruntime build has. Raises
    ValueError for an unknown role or override, so a typo is not a silent
    fallback.
    """
    if role not in _PREFERENCE:
        raise ValueError(f"unknown model role {role!r}; known: {', '.join(sorted(_PREFERENCE))}")
    if override:
        key = override.strip().lower()
        if key not in _OVERRIDES:
            raise ValueError(f"{ENV_OVERRIDE}={override!r}; expected one of {', '.join(_OVERRIDES)}")
        wanted = _OVERRIDES[key]
    else:
        wanted = _PREFERENCE[role]
    have = set(available)
    chosen = [provider for provider in wanted if provider in have]
    if CPU not in chosen:
        chosen.append(CPU)
    return chosen


def create_session(model_path: str, role: str) -> Any:
    """An onnxruntime session for ``model_path`` on the providers for ``role``."""
    import onnxruntime as ort

    providers = providers_for(role, ort.get_available_providers(), os.environ.get(ENV_OVERRIDE))
    return ort.InferenceSession(model_path, providers=providers)
