"""Provider choice per model role, from the Phase 1 measurements."""

from __future__ import annotations

import pytest

from monocle_sidecar.core.compute import COREML, CPU, providers_for

MAC = [COREML, CPU]
LINUX = [CPU]


def test_depth_stays_on_the_cpu_even_where_core_ml_exists():
    # Core ML made Depth Anything V2 1.5x slower on onnxruntime 1.19.
    assert providers_for("depth", MAC) == [CPU]


def test_masks_prefer_core_ml_with_the_cpu_behind_it():
    assert providers_for("mask", MAC) == [COREML, CPU]


def test_a_provider_the_build_lacks_is_never_requested():
    assert providers_for("mask", LINUX) == [CPU]
    assert providers_for("mask", LINUX, override="coreml") == [CPU]


def test_overrides_force_every_role():
    assert providers_for("mask", MAC, override="cpu") == [CPU]
    assert providers_for("depth", MAC, override=" CoreML ") == [COREML, CPU]


@pytest.mark.parametrize("role, override", [("segmentation", None), ("depth", "gpu")])
def test_typos_are_errors_not_silent_fallbacks(role, override):
    with pytest.raises(ValueError):
        providers_for(role, MAC, override=override)
