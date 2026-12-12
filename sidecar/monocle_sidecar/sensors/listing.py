"""Which depth sensors are plugged in, for the app's ``depthSensors`` request.

The sidecar never loads OpenNI2 itself: a short-lived sensor helper
(``serve.py --list``) answers, so a driver crash cannot take the sidecar
down. Streaming is the app's sensor relay, which runs the same helper.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

from .openni2 import library_dir, library_file

LIST_TIMEOUT_S = 10.0
# The folder holding the monocle_sidecar package, for the helper's import path.
PACKAGE_ROOT = Path(__file__).resolve().parents[2]


def sensors_status(python: str | None = None) -> dict[str, Any]:
    """``{"runtime": "ready" | "not-built", "sensors": [...]}``, with ``error``
    when the helper could not list them."""
    if not library_file(library_dir()).exists():
        return {"runtime": "not-built", "sensors": []}
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(PACKAGE_ROOT), env.get("PYTHONPATH")]))
    try:
        done = subprocess.run(
            [python or sys.executable, "-m", "monocle_sidecar.sensors.serve", "--list"],
            capture_output=True,
            timeout=LIST_TIMEOUT_S,
            env=env,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return {"runtime": "ready", "sensors": [], "error": "Listing depth sensors timed out."}
    lines = [line for line in done.stdout.decode(errors="replace").splitlines() if line.startswith("{")]
    answer = json.loads(lines[-1]) if lines else {"error": "The sensor helper gave no answer."}
    if "error" in answer:
        return {"runtime": "ready", "sensors": [], "error": str(answer["error"])}
    return {"runtime": "ready", "sensors": answer.get("sensors", [])}
