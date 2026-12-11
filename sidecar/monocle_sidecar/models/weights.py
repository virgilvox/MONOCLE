"""Finding a model's ONNX weights: an override path, the Hugging Face cache, or
a download.

Every model the sidecar runs is looked up the same way, so a cached model
never waits on the network and a failed download always surfaces as
:class:`~monocle_sidecar.errors.MissingModel`, which the app turns into
guidance rather than raw hub text.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from ..errors import MissingComponent, MissingModel


@dataclass(frozen=True)
class Weights:
    """Where one model's weights live.

    Args:
        repo: the Hugging Face repository.
        filename: the file inside it.
        env_var: an environment variable that, when set, names a local file
            to use instead.
        label: what the model is, for messages ("depth model").
        revision: the commit to fetch. Pinned, so an upstream change cannot
            alter what a scan runs; it matches what the installer bundles.
    """

    repo: str
    filename: str
    env_var: str
    label: str
    revision: str | None = None


def resolve_weights(weights: Weights) -> str:
    """The path to ``weights``: the override, else the cache (offline), else a
    download. Raises MissingModel when none works, and MissingComponent when
    huggingface_hub is not installed and no override is set."""
    override = os.environ.get(weights.env_var)
    if override:
        if not Path(override).exists():
            raise MissingModel(f"{weights.env_var} points to a missing file: {override}")
        return override
    try:
        from huggingface_hub import hf_hub_download
    except ImportError as error:
        raise MissingComponent(
            f"The {weights.label} weights are unavailable: set {weights.env_var} to a local "
            f"{weights.repo} ONNX file, or install huggingface_hub to download it automatically."
        ) from error
    try:
        return hf_hub_download(weights.repo, weights.filename, revision=weights.revision, local_files_only=True)
    except Exception:  # noqa: BLE001 - not cached yet (the exception type varies by version)
        pass
    try:
        return hf_hub_download(weights.repo, weights.filename, revision=weights.revision)
    except Exception as error:  # noqa: BLE001 - offline, blocked, or the hub is down
        # Typed so the app shows its missing-model guidance rather than raw hub
        # text (which can say "timed out" and be mistaken for a scan timeout).
        raise MissingModel(
            f"Could not download the {weights.label} ({type(error).__name__}). Connect to the "
            f"internet once, or set {weights.env_var} to a local {weights.repo} ONNX file."
        ) from error
