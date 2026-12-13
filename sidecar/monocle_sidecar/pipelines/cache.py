"""Content-addressed storage for stage outputs and per-frame arrays.

A stage output lives in ``<root>/<stage>/<key>/`` and counts only once its
``status.json`` exists. It is built in a hidden temporary folder and renamed
into place, so a crash or a concurrent run never leaves a half-written entry
that looks complete.

The key is a SHA-1 over the stage name, its code version, its parameters as
canonical JSON, and the keys or content hashes of its inputs. Bump a stage's
version whenever its output changes for the same inputs; that is what keeps a
cache from serving results of older code.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import uuid
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import numpy as np

STATUS_FILE = "status.json"
_CHUNK = 1 << 20


def hash_bytes(data: bytes) -> str:
    return hashlib.blake2b(data, digest_size=16).hexdigest()


def hash_file(path: Path | str) -> str:
    """Content hash of a file, independent of its name and timestamps."""
    digest = hashlib.blake2b(digest_size=16)
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(_CHUNK), b""):
            digest.update(chunk)
    return digest.hexdigest()


def hash_array(array: np.ndarray) -> str:
    """Content hash of an array, including its shape and dtype."""
    array = np.ascontiguousarray(array)
    digest = hashlib.blake2b(digest_size=16)
    digest.update(f"{array.dtype.str}{array.shape}".encode())
    digest.update(array.data)
    return digest.hexdigest()


def stage_key(stage: str, version: int, params: dict[str, Any], inputs: Sequence[str]) -> str:
    """The cache key for one stage run."""
    payload = json.dumps(
        {"stage": stage, "version": version, "params": params, "inputs": list(inputs)},
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha1(payload.encode("utf-8")).hexdigest()


class StageCache:
    """Stage outputs under ``root``."""

    def __init__(self, root: Path | str) -> None:
        self.root = Path(root)

    def entry(self, stage: str, key: str) -> Path:
        return self.root / stage / key

    def get(self, stage: str, key: str) -> Path | None:
        """The completed output folder, or None."""
        folder = self.entry(stage, key)
        return folder if (folder / STATUS_FILE).is_file() else None

    def get_or_build(self, stage: str, key: str, build: Callable[[Path], dict[str, Any] | None]) -> Path:
        """The output folder for ``key``, running ``build(folder)`` on a miss.

        ``build`` writes its files into the folder it is given and may return
        metadata, stored in ``status.json``. If it raises, nothing is cached.
        """
        hit = self.get(stage, key)
        if hit is not None:
            return hit
        final = self.entry(stage, key)
        final.parent.mkdir(parents=True, exist_ok=True)
        scratch = final.parent / f".{key}.{uuid.uuid4().hex}"
        scratch.mkdir()
        try:
            meta = build(scratch) or {}
            (scratch / STATUS_FILE).write_text(
                json.dumps({"stage": stage, "key": key, "meta": meta}, default=str), encoding="utf-8"
            )
            if final.exists():
                # An incomplete leftover from a crashed run; a complete one would
                # have been a hit above.
                shutil.rmtree(final, ignore_errors=True)
            try:
                os.replace(scratch, final)
            except OSError:
                # Another run finished the same key first; its output is equivalent.
                if self.get(stage, key) is None:
                    raise
        finally:
            shutil.rmtree(scratch, ignore_errors=True)
        return final

    def discard(self, stage: str, key: str) -> None:
        """Forget ``key``'s output, so the next ``get_or_build`` builds it again."""
        shutil.rmtree(self.entry(stage, key), ignore_errors=True)

    @staticmethod
    def meta(folder: Path) -> dict[str, Any]:
        return json.loads((folder / STATUS_FILE).read_text(encoding="utf-8")).get("meta", {})


class ArrayCache:
    """One ``.npy`` per key under ``root``, written atomically."""

    def __init__(self, root: Path | str) -> None:
        self.root = Path(root)

    def get(self, key: str) -> np.ndarray | None:
        path = self.root / f"{key}.npy"
        if not path.is_file():
            return None
        try:
            return np.load(path, allow_pickle=False)
        except (OSError, ValueError):
            return None

    def put(self, key: str, array: np.ndarray) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        scratch = self.root / f".{key}.{uuid.uuid4().hex}.npy"
        np.save(scratch, np.ascontiguousarray(array), allow_pickle=False)
        os.replace(scratch, self.root / f"{key}.npy")
