"""What the user chose for Depth Anything 3 in a scan request.

One value passed from the request down to the engine, instead of a growing
list of loose arguments:

- ``checkpoint``: the model size (``base``, ``large``, ``giant``, a Hugging
  Face id), resolved by :func:`.da3_runtime.resolve_checkpoint`. None is the
  default, DA3-BASE (Apache 2.0).
- ``refine_poses``: whether DA3's own camera poses are tightened with COLMAP
  and DA3 is run again at them (``sfm/refine.py``). On by default; the
  request's ``refinePoses: false`` turns it off.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from ...errors import InvalidParams


@dataclass(frozen=True)
class Da3Options:
    checkpoint: str | None = None
    refine_poses: bool = True

    @classmethod
    def from_params(cls, params: dict[str, Any]) -> Da3Options:
        """The options in a reconstruct request's params."""
        refine = params.get("refinePoses", True)
        if not isinstance(refine, bool):
            raise InvalidParams(f"refinePoses must be true or false, got {refine!r}")
        checkpoint = params.get("checkpoint") or None
        if checkpoint is not None and not isinstance(checkpoint, str):
            raise InvalidParams(f"checkpoint must be a string, got {checkpoint!r}")
        return cls(checkpoint=checkpoint, refine_poses=refine)
