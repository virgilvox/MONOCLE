"""Write and read synthetic fixture folders.

A fixture folder is a capture session the shipped pipeline can read directly
(``frame_00000.png`` ... plus ``intrinsics.json``) with ground truth beside it in
the project format the overhaul plan adopts (docs/OVERHAUL-PLAN.md section 3.2):

    frame_00000.png      color, as the app stages it
    intrinsics.json      fx, fy, cx, cy, width, height
    transforms.json      nerfstudio-style cameras: camera-to-object, OpenGL axes
    depth/frame_00000.png  true z-depth, uint16 millimeters, 0 = no surface
    masks/frame_00000.png  true object mask, 8-bit, 255 = object
    object.ply           the true object surface, object frame, meters
    fixture.json         what generated it; written last, so its presence means
                         the folder is complete

transforms.json is the single source of truth for poses. The loader converts
back to the OpenCV camera-from-object matrices the pose code uses.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np

from .scenes import FixtureSpec

# Bump when rendering changes in a way that changes the pixels, so cached
# fixture folders are regenerated instead of silently reused.
GENERATOR_VERSION = 2
# The empty-scene reference for still-camera masks (see models/mask/background_diff.py).
BACKGROUND_FILE = "background.png"

# OpenCV camera axes (x right, y down, z forward) to OpenGL (x right, y up,
# z back) and back; the matrix is its own inverse.
_CV_TO_GL = np.diag([1.0, -1.0, -1.0, 1.0])


def opencv_to_nerfstudio(camera_from_object: np.ndarray) -> np.ndarray:
    """OpenCV camera-from-object to nerfstudio's camera-to-world (OpenGL axes)."""
    return np.linalg.inv(camera_from_object) @ _CV_TO_GL


def nerfstudio_to_opencv(transform_matrix: np.ndarray) -> np.ndarray:
    """Inverse of :func:`opencv_to_nerfstudio`."""
    return np.linalg.inv(np.asarray(transform_matrix, dtype=np.float64) @ _CV_TO_GL)


@dataclass
class Fixture:
    """A fixture folder on disk, with ground truth loaded on demand."""

    root: Path
    name: str
    object_name: str
    mode: str
    capture: dict
    intrinsics: dict
    frames: list[Path]
    camera_from_object: list[np.ndarray]

    @property
    def object_mesh_path(self) -> Path:
        return self.root / "object.ply"

    def depth(self, index: int) -> np.ndarray:
        """True z-depth in meters (float32), 0 where no surface."""
        from PIL import Image

        with Image.open(self.root / "depth" / self.frames[index].name) as handle:
            millimeters = np.asarray(handle, dtype=np.float64)
        return (millimeters / 1000.0).astype(np.float32)

    def mask(self, index: int) -> np.ndarray:
        from PIL import Image

        with Image.open(self.root / "masks" / self.frames[index].name) as handle:
            return np.asarray(handle) > 127

    def background(self) -> np.ndarray:
        """The empty scene from the first frame's camera (plate in, object out)."""
        from PIL import Image

        with Image.open(self.root / BACKGROUND_FILE) as handle:
            return np.asarray(handle.convert("RGB"))

    def rgb(self, index: int) -> np.ndarray:
        from PIL import Image

        with Image.open(self.frames[index]) as handle:
            return np.asarray(handle.convert("RGB"))


def _is_current(root: Path, spec: FixtureSpec) -> bool:
    meta_path = root / "fixture.json"
    if not meta_path.exists():
        return False
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    return meta.get("generator_version") == GENERATOR_VERSION and meta.get("spec") == _spec_dict(spec)


def _spec_dict(spec: FixtureSpec) -> dict:
    return json.loads(json.dumps(asdict(spec)))


def _clear_render(root: Path) -> None:
    """Delete a previous render's frames, depth, and masks under ``root``."""
    for pattern in ("frame_*.png", "depth/frame_*.png", "masks/frame_*.png"):
        for path in root.glob(pattern):
            path.unlink()


def write_fixture(spec: FixtureSpec, parent: Path, overwrite: bool = False) -> Path:
    """Render ``spec`` into ``parent/<name>`` unless an identical one is there."""
    import open3d as o3d
    from PIL import Image

    from .render import SceneRenderer

    root = Path(parent) / spec.name
    if not overwrite and _is_current(root, spec):
        return root
    meta_path = root / "fixture.json"
    if meta_path.exists():
        meta_path.unlink()
    # A longer earlier render would leave extra frames that the recipes list
    # from the folder but the ground truth no longer covers.
    _clear_render(root)
    (root / "depth").mkdir(parents=True, exist_ok=True)
    (root / "masks").mkdir(parents=True, exist_ok=True)

    renderer = SceneRenderer(spec.object_name, spec.capture, spec.seed)
    intr = spec.capture.intrinsics()
    frames = []
    for index in range(len(renderer)):
        frame = renderer.render(index)
        name = f"frame_{index:05d}.png"
        Image.fromarray(frame.rgb).save(root / name)
        millimeters = np.clip(np.round(frame.depth * 1000.0), 0, 65535).astype(np.uint16)
        Image.fromarray(millimeters).save(root / "depth" / name)
        Image.fromarray((frame.mask * 255).astype(np.uint8)).save(root / "masks" / name)
        frames.append(
            {
                "file_path": name,
                "depth_file_path": f"depth/{name}",
                "mask_path": f"masks/{name}",
                "transform_matrix": opencv_to_nerfstudio(frame.camera_from_object).tolist(),
            }
        )

    Image.fromarray(renderer.render(0, with_object=False).rgb).save(root / BACKGROUND_FILE)
    (root / "intrinsics.json").write_text(json.dumps(intr, indent=2), encoding="utf-8")
    transforms = {
        "camera_model": "OPENCV",
        "fl_x": intr["fx"],
        "fl_y": intr["fy"],
        "cx": intr["cx"],
        "cy": intr["cy"],
        "w": int(intr["width"]),
        "h": int(intr["height"]),
        "depth_unit_scale_factor": 0.001,
        "frames": frames,
    }
    (root / "transforms.json").write_text(json.dumps(transforms, indent=1), encoding="utf-8")
    object_part = next(part for part in renderer.parts if part.is_object)
    o3d.io.write_triangle_mesh(str(root / "object.ply"), object_part.mesh)
    meta = {
        "generator_version": GENERATOR_VERSION,
        "spec": _spec_dict(spec),
    }
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return root


def load_fixture(root: Path) -> Fixture:
    root = Path(root)
    meta = json.loads((root / "fixture.json").read_text(encoding="utf-8"))
    transforms = json.loads((root / "transforms.json").read_text(encoding="utf-8"))
    intrinsics = json.loads((root / "intrinsics.json").read_text(encoding="utf-8"))
    spec = meta["spec"]
    return Fixture(
        root=root,
        name=spec["name"],
        object_name=spec["object_name"],
        mode=spec["capture"]["mode"],
        capture=spec["capture"],
        intrinsics=intrinsics,
        frames=[root / f["file_path"] for f in transforms["frames"]],
        camera_from_object=[nerfstudio_to_opencv(f["transform_matrix"]) for f in transforms["frames"]],
    )
