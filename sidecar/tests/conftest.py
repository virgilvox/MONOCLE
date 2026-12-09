"""Suite-wide settings."""

from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def _object_engine_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    # On a machine with Depth Anything 3 and a GPU, a moving-camera scan's
    # final engine is DA3, a real model pass. Tests that want it say so.
    monkeypatch.setenv("MONOCLE_FINAL_ENGINE", "object-scan")
