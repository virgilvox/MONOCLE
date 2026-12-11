"""Check a bundled interpreter can run a scan before an installer ships.

Run with the bundled interpreter: ``<python> check-bundle.py <models dir>``.
It imports what the default scan imports (numpy, cv2, onnxruntime, Open3D),
writes every export format for a small colored mesh (3MF included: every
platform that runs this check has a lib3mf wheel), checks the bundled models
are there at their pinned sizes, then starts the engine the way the app does (``-s -m monocle_sidecar``, the user's
site-packages ignored) and completes a health call over its JSON-RPC pipe.
Exits non-zero with the reason on the first failure.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path

# Sizes pinned in bundle-python.mjs; a truncated or missing file fails here.
MODELS = {
    "depth-anything-v2-small.onnx": 99060839,
    "isnet.onnx": 176114856,
}
HEALTH_TIMEOUT_S = 120


def fail(message: str) -> None:
    sys.exit(f"FATAL: {message}")


def check_imports() -> None:
    import numpy

    import cv2
    import onnxruntime
    import open3d

    cv2.ORB_create().detect(numpy.zeros((64, 64), numpy.uint8), None)
    mesh = open3d.geometry.TriangleMesh.create_sphere(radius=1.0)
    if len(mesh.triangles) == 0:
        fail("Open3D imports but cannot build a mesh")
    print(
        f"imports: numpy {numpy.__version__}, cv2 {cv2.__version__}, onnxruntime "
        f"{onnxruntime.__version__}, open3d {open3d.__version__}"
    )


EXPECTED_ARTIFACTS = ("stl", "ply", "glb", "threeMF", "obj", "usdz")


def check_exports() -> None:
    """Every format the Save menu offers, written for a small colored mesh."""
    import numpy

    from monocle_sidecar.outputs.export import write_all

    vertices = numpy.array([[0, 0, 0], [0.05, 0, 0], [0, 0.05, 0], [0, 0, 0.05]], float)
    triangles = numpy.array([[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]])
    colors = numpy.full((4, 3), 200, numpy.uint8)
    with tempfile.TemporaryDirectory() as out:
        result = write_all(out, "scan", vertices, triangles, colors=colors)
        written = result.get("artifacts") or {}
        missing = [key for key in EXPECTED_ARTIFACTS if not written.get(key)]
        if missing:
            fail(f"exports not written: {', '.join(missing)}")
    print(f"exports: {', '.join(EXPECTED_ARTIFACTS)} written")


def check_models(models_dir: Path) -> None:
    for name, size in MODELS.items():
        path = models_dir / name
        if not path.is_file():
            fail(f"{path} is missing; bundle:python did not download it")
        if path.stat().st_size != size:
            fail(f"{path} is {path.stat().st_size} bytes, pinned at {size}")
    print(f"models: {', '.join(MODELS)} present at their pinned sizes")


def frame(message: dict) -> bytes:
    body = json.dumps(message).encode("utf-8")
    return f"Content-Length: {len(body)}\r\n\r\n".encode("ascii") + body


def read_frame(stream) -> dict:
    length = None
    while True:
        line = stream.readline()
        if not line:
            fail("the engine closed its output before answering")
        line = line.strip()
        if not line:
            break
        key, _, value = line.decode("ascii").partition(":")
        if key.lower() == "content-length":
            length = int(value)
    if length is None:
        fail("the engine answered without a Content-Length")
    return json.loads(stream.read(length))


def check_health() -> None:
    child = subprocess.Popen(
        [sys.executable, "-s", "-m", "monocle_sidecar"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    )
    try:
        assert child.stdin is not None and child.stdout is not None
        child.stdin.write(frame({"jsonrpc": "2.0", "id": 1, "method": "health", "params": {}}))
        child.stdin.flush()
        while True:
            message = read_frame(child.stdout)
            if message.get("id") == 1:
                break
        if "error" in message:
            fail(f"health failed: {message['error']}")
        print(f"engine health: {json.dumps(message['result'])[:200]}")
    finally:
        if child.stdin:
            child.stdin.close()
        try:
            child.wait(timeout=HEALTH_TIMEOUT_S)
        except subprocess.TimeoutExpired:
            child.kill()


def main() -> None:
    if len(sys.argv) != 2:
        fail("usage: check-bundle.py <models dir>")
    check_imports()
    check_exports()
    check_models(Path(sys.argv[1]))
    check_health()
    print("bundle check passed")


if __name__ == "__main__":
    main()
