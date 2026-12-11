"""Package folders the sidecar adds after the interpreter's own (the DA3 pack).

The Depth Anything 3 pack is installed with ``pip --target`` into app data, and
pip installs every dependency there again: numpy, Open3D, OpenCV, even a copy
of this package. Put on PYTHONPATH, those copies came first and replaced the
interpreter's tested ones. Open3D 0.20 from the pack fused every scan to an
empty mesh on macOS 12 (December 2026). Added here with ``site.addsitedir``,
the pack comes after the interpreter's own packages, so it only supplies what
the interpreter lacks (torch, torchvision, the DA3 runtime).

The app sets ``MONOCLE_EXTRA_SITE`` to one or more folders separated by the
platform's path separator.
"""

from __future__ import annotations

import os
import site
from collections.abc import Callable, Mapping

ENV = "MONOCLE_EXTRA_SITE"


def add_extra_site(
    environ: Mapping[str, str] = os.environ,
    add: Callable[[str], None] = site.addsitedir,
) -> list[str]:
    """Append each existing folder named in ``MONOCLE_EXTRA_SITE`` to sys.path.

    Returns the folders added. Missing folders are skipped: a pack removed
    while the app ran must not stop the sidecar from starting.
    """
    added = []
    for folder in environ.get(ENV, "").split(os.pathsep):
        if folder and os.path.isdir(folder):
            add(folder)
            added.append(folder)
    return added
