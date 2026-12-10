"""Whether a scan came out usable, judged on the fused mesh before cleanup.

Cleanup keeps the main body and decimates, so a scan that fused almost
nothing still ends as a tidy small mesh that looks like a result. The fused
mesh tells the truth. Measured: a real plant (ETH3D, depth camera) fused 187k
triangles; a dim, blurred self-scan with a moving subject fused 2.2k, as
scattered pieces. Connectedness is no guide (the plant's thin leaves leave it
only 15% one piece), so the test is how much surface fused at all.
"""

from __future__ import annotations

from typing import Any

# Fewer fused triangles than this means the views did not agree on a surface.
MIN_FUSED_TRIANGLES = 5000

# The warnings a result can carry, mirrored in @monoclejs/protocol ScanWarning.
SPARSE = "sparse"


def assess(mesh: Any) -> list[str]:
    """Warnings for a fused mesh; empty when it looks like a scan."""
    if len(mesh.triangles) < MIN_FUSED_TRIANGLES:
        return [SPARSE]
    return []
