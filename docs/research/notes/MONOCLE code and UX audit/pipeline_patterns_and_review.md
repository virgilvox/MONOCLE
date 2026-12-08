# Pipeline patterns, scan projects, print review, and quality testing for MONOCLE

Research date: 2026-12-07. Sources marked "(not fetched this session)" are cited from prior knowledge of a stable primary URL and should be spot checked before quoting in the final report. Everything else was fetched or queried directly in this session. PyPI data was pulled from the PyPI JSON API (`https://pypi.org/pypi/<name>/json`) on 2026-12-07, and two wheels (open3d 0.20.0, manifold3d 3.5.5) were downloaded and inspected with `otool -l`.

## 1. Pipeline architecture: stages, intermediate artifacts, caching, swappable components

### Takeaway

The pattern worth copying is Meshroom's: each stage is a node with declared inputs, outputs and parameters, its output folder is `{cache}/{nodeType}/{uid}` where uid is a SHA1 of the sorted (name, value) pairs of the parameters that invalidate it plus upstream uids, and a status JSON is written beside the outputs. For a small app, a linear list of stages (frames, poses, depth, fuse, mesh, cleanup) with that hash-keyed folder scheme gives free caching and re-processing without a graph editor. Swappability comes from a common stage interface and a config object (nerfstudio style), not from each backend reimplementing frames to mesh.

### Cited Findings

- Meshroom computes a node UID by hashing the sorted list of (attribute name, attribute uid) for every enabled attribute that invalidates, then appends the node type "to prevent ending up with two identical UIDs for different node types"; `self._uid = hashValue(uidAttributes)`. [Meshroom baseNode.py](https://github.com/alicevision/Meshroom/blob/develop/meshroom/core/node/baseNode.py)
- `hashValue` is `hashlib.sha1(str(value).encode('utf-8')).hexdigest()`. [Meshroom core/**init**.py](https://github.com/alicevision/Meshroom/blob/develop/meshroom/core/__init__.py)
- The node output folder template is `"{cache}/{nodeType}/{uid}"`, filled in `_computeInternalFolder`. [Meshroom baseNode.py](https://github.com/alicevision/Meshroom/blob/develop/meshroom/core/node/baseNode.py)
- Every attribute description has an `invalidate` flag (default `True`) meaning "whether changing this attribute invalidates cached results"; outputs are non-invalidating. A connected (linked) attribute's uid is derived from the upstream node's uid (`hashValue((self.name, self.node._uid))`), so a change upstream changes every downstream folder. [Meshroom core/attribute.py](https://github.com/alicevision/Meshroom/blob/develop/meshroom/core/attribute.py), [Meshroom desc/attribute.py](https://github.com/alicevision/Meshroom/blob/develop/meshroom/core/desc/attribute.py)
- Each node chunk writes a status JSON into the node folder and writes it atomically (write to a temporary "writing" path, then `renameWritingToFinalPath`); the UI polls the status file's mtime to refresh. [Meshroom chunk.py](https://github.com/alicevision/Meshroom/blob/develop/meshroom/core/node/chunk.py)
- nerfstudio: "The Pipeline is composed of two major components, namely the DataManager and the Model." The DataManager loads data and produces RayBundle/RayGT; the Model renders rays. Their stated goal is "for any NeRF paper to be implemented as a Pipeline" by "mixing and matching components". Other component types: DataParser, Field. [nerfstudio pipelines guide](https://docs.nerf.studio/developer_guides/pipelines/index.html)
- nerfstudio separates the DataParser (reads a dataset format into a common in-memory structure) from everything else; components are configured through dataclass configs (see [Customizable configs](https://docs.nerf.studio/developer_guides/config.html), not fetched this session). [nerfstudio pipelines guide](https://docs.nerf.studio/developer_guides/pipelines/index.html)
- Open3D's reconstruction system is four CLI-selectable stages run from one `config.json`: `--make` (fragments from the RGBD sequence), `--register` (register fragments, detect loop closure), `--refine` (refine rough registrations), `--integrate` (integrate RGBD into the final mesh), plus optional `--slac` and `--slac_integrate`. Config keys in the tutorial: `path_dataset`, `path_intrinsic`, `depth_max` (3.0), `voxel_size` (0.05), `depth_diff_max` (0.07), `preference_loop_closure_odometry`, `preference_loop_closure_registration`, `tsdf_cubic_size` (3.0), `icp_method` ("color"), `global_registration` ("ransac"). [Open3D system overview](https://www.open3d.org/docs/release/tutorial/reconstruction_system/system_overview.html)
- Open3D's pipeline follows Choi et al. 2015 with ideas from Park et al. 2017; stage pages: make fragments, register fragments, refine registration, integrate scene. [Open3D reconstruction system index](https://www.open3d.org/docs/release/tutorial/reconstruction_system/index.html)
- COLMAP writes its sparse model as `cameras`, `images`, `points3D` (binary `.bin` or text `.txt`), a format reused by GLOMAP and most splatting tools as input. [COLMAP output format](https://colmap.github.io/format.html) (not fetched this session; URL surfaced in search)
- ORB-SLAM3 runs Tracking, Local Mapping and Loop Closing/Map Merging as separate threads sharing an Atlas of maps. [ORB-SLAM3 paper, arXiv 2007.11898](https://arxiv.org/abs/2007.11898) (not fetched this session)
- pycolmap 4.2.1 ships macOS wheels tagged `macosx_14_0_arm64` only (cp310 to cp313), so it cannot be a dependency under a macOS 11/12 floor. [PyPI pycolmap JSON](https://pypi.org/pypi/pycolmap/json)

### Inferences

- Minimal version for MONOCLE: a `Stage` protocol with `name`, `params` (dataclass), `inputs` (named artifacts), `outputs`, and `run(ctx)`. A runner computes `uid = sha1(stage_name, sorted invalidating params, upstream uids, stage code version)` and writes to `project/cache/<stage>/<uid>/` with a `status.json` (state, timings, error, metrics). If the folder exists with status `success`, skip. This is Meshroom's scheme without the graph UI.
- Add a stage code version to the hash (Meshroom does not, which is a known source of stale caches when the binary changes); this is MONOCLE's own decision, not a Meshroom pattern.
- Backends (DA3, walk-around, live TSDF) should become alternative implementations of one or two stages (pose estimation, depth estimation) feeding shared fuse/mesh/cleanup stages, mirroring nerfstudio's DataParser/Model split and Open3D's make/register/integrate split. That removes the duplicated frames to mesh code.
- Write status atomically (temp file then rename), as Meshroom does, so the Electron side can poll or watch files safely even if the sidecar dies.
- ORB-SLAM3's thread split maps onto MONOCLE's live mode: a fast tracking loop (per frame) separate from slower mapping/integration, so the preview never blocks on fusion.

### Gaps

- Did not fetch gsplat or Brush docs this session; their stage structure (COLMAP or transforms.json in, trained splat out) is from prior knowledge only and is omitted.
- Did not confirm the exact file names Open3D writes for intermediates (fragments ply, pose graph json); the overview page does not list them.
- GLOMAP specifics (global SfM as a drop-in for COLMAP's mapper) not fetched.

## 2. Session/project format: persisting captures for re-processing

### Takeaway

nerfstudio `transforms.json` is the closest thing to a de facto standard for RGB(-D) + intrinsics + poses, and its depth convention (16-bit PNG, millimeters, 0 = unknown) matches Polycam and Polyform. MONOCLE should store a project folder with `transforms.json` (OpenCV intrinsics, camera-to-world matrices), `images/`, optional `depth/` (uint16 mm) and `masks/`, plus its own `project.json` for app metadata and a `cache/` of stage outputs. Avoid TUM's 5000 scale.

### Cited Findings

- transforms.json intrinsics at top level (or per frame): `camera_model` (OPENCV or OPENCV_FISHEYE), `fl_x`, `fl_y`, `cx`, `cy`, `w`, `h`, `k1`, `k2`, `k3`, `k4`, `p1`, `p2`. If a field is set per frame every frame must set it; per-frame `camera_model` is not supported. [nerfstudio data conventions](https://docs.nerf.studio/quickstart/data_conventions.html)
- Per frame: `file_path`, `transform_matrix` (4x4 camera-to-world), optional `depth_file_path`, optional `mask_path`. [nerfstudio data conventions](https://docs.nerf.studio/quickstart/data_conventions.html)
- Camera convention is OpenGL/Blender: +X right, +Y up, +Z back, look direction -Z; COLMAP/OpenCV flips Y and Z. World up is +Z. [nerfstudio data conventions](https://docs.nerf.studio/quickstart/data_conventions.html)
- Depth images are 16-bit or 32-bit in millimeters, "consistent with Polyform"; zero means unknown; scale adjustable via `depth_unit_scale_factor`. Masks: single channel, black = ignore, same resolution, all-or-none. [nerfstudio data conventions](https://docs.nerf.studio/quickstart/data_conventions.html)
- TUM RGB-D: 640x480 16-bit PNG depth "scaled by a factor of 5000" (5000 = 1 m), 0 = missing; groundtruth.txt lines are `timestamp tx ty tz qx qy qz qw`, timestamps in Unix seconds, `#` comments allowed. [TUM file formats](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/file_formats)
- Open3D's reconstruction system expects color in an `image` subfolder and depth in a `depth` subfolder, synchronized and registered, plus an intrinsic JSON referenced by `path_intrinsic` (empty means PrimeSense factory intrinsics). [Open3D system overview](https://www.open3d.org/docs/release/tutorial/reconstruction_system/system_overview.html)
- Polycam raw export (iOS LiDAR, Developer Mode required, only for captures made after enabling it) contains `raw.glb`, `thumbnail.jpg`, `polycam.mp4`, `mesh_info.json`, and `keyframes/` with `images`, `corrected_images` (undistorted, produced during pose optimization), `cameras`, `corrected_cameras`, `depth` (16-bit PNG, mm), `confidence`. [Polyform/neverwhere raw data structure (third party)](https://neverwhere.readthedocs.io/en/v0.0.1-rc1/environments/catalogue/raw_data_structure.html); [Polycam help: raw data](https://learn.poly.cam/hc/en-us/articles/38276871185044-How-to-Extract-Raw-Data-and-What-Is-Included)
- Record3D `.r3d` is a zip containing a JSON `metadata` file with `poses` (and since 1.10 `perFrameIntrinsicCoeffs`; `initPose` stored as qx, qy, qz, qw, x, y, z) and LZFSE-compressed depth frames (256x192 LiDAR, 640x480 FaceID). Community sources only; no official spec found. [record3d issue #7](https://github.com/marek-simonik/record3d/issues/7); [instant-ngp record3d2nerf.py](https://huggingface.co/camenduru/instant-ngp/blob/main/scripts/record3d2nerf.py)
- COLMAP sparse model (`cameras`, `images`, `points3D`) is the other common interchange; it stores world-to-camera quaternion + translation per image. [COLMAP format](https://colmap.github.io/format.html) (not fetched this session)

### Inferences

- Recommended layout (MONOCLE decision, built from the above):
  ```
  MyScan.monocle/
    project.json        app metadata: schema version, created, device, capture mode, backend choices, user edits (crop box, scale, orientation)
    transforms.json     nerfstudio-compatible intrinsics + per-frame camera-to-world poses
    images/000001.png
    depth/000001.png    uint16, millimeters, 0 = invalid
    masks/000001.png    optional
    cache/<stage>/<uid>/ outputs + status.json
    exports/            STL/3MF/OBJ the user saved
  ```
- Writing transforms.json means a capture can be opened directly in nerfstudio, gsplat or Brush for debugging, and imported datasets (Polycam raw, Record3D) can be converted into the same format by small importer modules.
- Monocular webcam depth from a network is relative or metric-ish; store it as float32 (`.npy` or 32-bit) if it is not metric, and only write uint16 mm when scale is known. nerfstudio allows 32-bit depth.
- Keep user edits (crop box, plane, scale factor, up axis) as parameters in `project.json` rather than baking them into the mesh, so re-processing reapplies them. They become invalidating params of the cleanup stage.
- Store poses in one convention internally (OpenCV) and convert at the transforms.json boundary; the OpenGL vs OpenCV flip is the most common bug in these importers.

### Gaps

- Apple Object Capture input format (image folder with optional depth and gravity in HEIC metadata) was not fetched; Apple docs pages did not load in search.
- ScanNet `.sens` format not researched.
- No official Record3D or Polycam spec; both rely on community docs.

## 3. Review/edit for printable output

### Takeaway

The print-prep chain is: crop box, RANSAC ground plane removal, Poisson with density trimming (Open3D, MIT), largest component, repair/fill (trimesh, MIT), make manifold and add a flat base by boolean union with a slab (manifold3d, Apache 2.0), scale from a known dimension, orient flat side down, then check watertight/winding/volume before export. Avoid pymeshlab (GPL-3) and pymeshfix (now AGPL-3) in a shipped app. Open3D 0.20.0 and manifold3d 3.5.5 dylibs verified to target macOS 11.0 on arm64.

### Cited Findings

- Poisson reconstruction "assumes that the PointCloud has normals"; `estimate_normals` normals "might not be consistently oriented"; `orient_normals_consistent_tangent_plane` fixes orientation via an MST. Poisson returns per-vertex `densities`; the example removes vertices below the 0.01 quantile with `remove_vertices_by_mask`. Higher `depth` gives more detail. [Open3D surface reconstruction](https://www.open3d.org/docs/release/tutorial/geometry/surface_reconstruction.html)
- Open3D `PointCloud.segment_plane(distance_threshold, ransac_n, num_iterations)` returns plane coefficients and inlier indices for ground removal. [Open3D point cloud tutorial](https://www.open3d.org/docs/release/tutorial/geometry/pointcloud.html) (not fetched this session)
- trimesh.repair offers `fill_holes` (fan-based, "may result in bad answers if the holes are non convex"), `fix_normals` ("really only meaningful on watertight meshes"), `fix_winding`, `fix_inversion`, `broken_faces` (faces that break watertightness), `stitch`. [trimesh.repair docs](https://trimesh.org/trimesh.repair.html)
- Manifold promises "guaranteed manifold output without caveats or edge cases" for Booleans, Apache-2.0, Python package `manifold3d`. It rejects non-manifold input with an error status; `Merge` fixes slightly non-manifold meshes, and serious cases need external repair. Also offers smooth refinement and an SDF level-set mesher. [Manifold README](https://github.com/elalish/manifold)

License and wheel verification (PyPI JSON API, 2026-12-07):

| Package             | Version                      | License (PyPI metadata)               | macOS arm64 wheel tag                             | Notes                                                              |
| ------------------- | ---------------------------- | ------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------ |
| open3d              | 0.20.0 (uploaded 2026-09-16) | MIT                                   | `macosx_11_0_arm64`, cp310 to cp313               | `otool` on cp311 wheel: libOpen3D, pybind, libtbb all `minos 11.0` |
| manifold3d          | 3.5.5 (2026-11-13)           | Apache Software License               | `macosx_11_0_arm64` and `macosx_10_14_universal2` | `otool`: `minos 11.0`                                              |
| trimesh             | 5.2.2 (2026-11-22)           | MIT                                   | pure Python `py3-none-any`                        | requires Python >= 3.10                                            |
| fast-simplification | 0.2.0                        | MIT                                   | `macosx_11_0_arm64`                               | decimation                                                         |
| point-cloud-utils   | 0.34.0                       | MIT                                   | `macosx_11_0_arm64`                               | Chamfer, Hausdorff, sampling                                       |
| mapbox-earcut       | 2.1.0                        | ISC                                   | `macosx_11_0_arm64`                               | trimesh polygon triangulation dep                                  |
| pyrender            | 0.1.45                       | MIT                                   | pure Python                                       | needs pyglet/OSMesa for offscreen                                  |
| pymeshlab           | 2025.7.post1                 | GPL3                                  | `macosx_11_0_arm64`                               | GPL, avoid in shipped app                                          |
| pymeshfix           | 0.18.1                       | GNU Affero GPL v3                     | `macosx_11_0_arm64`                               | was GPLv3 at 0.17.0; now AGPL, avoid                               |
| meshlib             | 3.2.0.75                     | LicenseRef-MeshLib (proprietary/dual) | `macosx_12_0_arm64`                               | macOS 12 floor, non-OSI license                                    |
| pycolmap            | 4.2.1                        | (BSD per repo, not checked)           | `macosx_14_0_arm64` only                          | excluded by OS floor                                               |
| onnxruntime         | 1.32.0                       | MIT (not checked this run)            | `macosx_14_0_arm64` only                          | matches known minos-14 problem                                     |

Sources: [open3d](https://pypi.org/pypi/open3d/json), [manifold3d](https://pypi.org/pypi/manifold3d/json), [trimesh](https://pypi.org/pypi/trimesh/json), [fast-simplification](https://pypi.org/pypi/fast-simplification/json), [point-cloud-utils](https://pypi.org/pypi/point-cloud-utils/json), [mapbox-earcut](https://pypi.org/pypi/mapbox-earcut/json), [pyrender](https://pypi.org/pypi/pyrender/json), [pymeshlab](https://pypi.org/pypi/pymeshlab/json), [pymeshfix](https://pypi.org/pypi/pymeshfix/json), [pymeshfix 0.17.0](https://pypi.org/pypi/pymeshfix/0.17.0/json), [meshlib](https://pypi.org/pypi/meshlib/json), [pycolmap](https://pypi.org/pypi/pycolmap/json), [onnxruntime](https://pypi.org/pypi/onnxruntime/json)

### Inferences

- Concrete cleanup stage (all permissive):
  1. Crop: user drags an oriented bounding box in the Three.js viewer; sidecar applies `crop` with an `OrientedBoundingBox` (Open3D) before meshing.
  2. Ground: `segment_plane` on the cropped cloud; the plane normal defines "up", the inliers are removed, and the plane height is kept as the base level.
  3. Mesh: Poisson (depth 8 to 10 for desktop objects), trim low-density vertices by quantile, keep the largest connected component.
  4. Repair: trimesh `merge_vertices`, `fix_normals`, `fill_holes`; check `is_watertight`, `is_winding_consistent`, `is_volume`.
  5. Solidify and base: convert to `manifold3d.Manifold` (after `Merge`); if that fails, fall back to SDF/level-set remeshing or voxel remesh. Cut at the ground plane with a half-space and union a slab of user-chosen thickness to make a flat base. Booleans in Manifold are guaranteed manifold.
  6. Scale: user picks two points (or a bounding box edge) and types a real length; apply a uniform scale factor stored in `project.json`.
  7. Orient: rotate so the ground plane normal is +Z and the base sits at Z = 0 (place on build plate).
  8. Export: STL and 3MF (trimesh can export both).
- Poisson already produces a closed surface before trimming; trimming creates the open boundary at the bottom, which the plane cut + slab union then closes. That is cheaper and more reliable than generic hole filling.
- Slicers (PrusaSlicer, Bambu) report open edges, non-manifold edges, and flipped normals; MONOCLE can report the same counts from trimesh before export so users are not surprised by slicer repair. (Slicer behavior is not sourced in this session.)

### Gaps

- Did not fetch PrusaSlicer, Bambu Studio, Meshmixer, or Blender 3D Print Toolbox docs; their specific check lists are unsourced here.
- Did not verify trimesh's self-intersection detection; trimesh has no built-in robust self-intersection test to my knowledge, which is a reason to route through Manifold.
- onnxruntime and pycolmap license fields were not re-read in this run.
- Did not check whether `manifold3d` exposes `Merge` under that exact name in the Python bindings.

## 4. Testing reconstruction quality

### Takeaway

The standard metric is precision/recall/F-score at a distance threshold after aligning reconstruction to ground truth (Tanks and Temples), with Chamfer distance as a simpler companion. A cheap CI set for MONOCLE: render synthetic turntable sequences of a few known meshes (with known intrinsics, poses, and depth) using Open3D offscreen rendering, run the pipeline headless, align with ICP, and assert F-score and Chamfer thresholds; supplement with two or three real captures stored as projects and checked against a measured or scanned reference.

### Cited Findings

- Tanks and Temples: reconstructions must be exactly aligned to ground truth because SfM output has arbitrary scale and orientation (Open3D and their script do it automatically). Precision P(d) = percent of reconstructed points within d of ground truth; recall R(d) = percent of ground-truth points within d of reconstruction; F(d) = 2PR/(P+R), which goes to 0 if either does. Script lives in `python_toolbox/evaluation` of the TanksAndTemples repo. [Tanks and Temples tutorial](https://www.tanksandtemples.org/tutorial/)
- point-cloud-utils (MIT, arm64 wheels) provides Chamfer and Hausdorff distance and mesh sampling, usable for these metrics without GPL deps. [PyPI point-cloud-utils](https://pypi.org/pypi/point-cloud-utils/json)
- DTU MVS benchmark uses accuracy and completeness (mean distances) against structured-light scans. [DTU MVS dataset](https://roboimagedata.compute.dtu.dk/?page_id=36) (not fetched this session)

### Inferences

- CI harness design:
  - Fixtures: 3 to 5 meshes (a cube with known size for scale tests, a figurine-like shape with concavities, a thin feature object). Render 36 to 72 views on a turntable ring at two elevations with Open3D's `OffscreenRenderer` or pyrender, saving RGB, uint16 mm depth, and poses as a MONOCLE project (transforms.json). This exercises the same loader as real captures.
  - Tests per stage, since stages have fixed inputs and outputs: pose stage gets ATE vs known poses; fuse/mesh stage gets F-score at tau = 1 to 2 percent of object diagonal and Chamfer; cleanup stage gets `is_watertight`, `is_volume`, bounding box within tolerance of the known scale.
  - Use ground-truth depth to test fusion/meshing in isolation, then swap in the depth network output to test the full path. This splits "the model got worse" from "fusion got worse".
  - Store metric values in a JSON baseline and fail on regression beyond a margin, rather than exact numbers, since GPU/CPU nondeterminism moves results slightly.
- This directly targets the memory note about the DA3 vs walk-around regression: a golden test on a turntable fixture would have flagged the default backend swap.
- Offscreen rendering on macOS CI runners needs testing; Open3D's offscreen renderer uses Filament and may need a headless EGL path on Linux. Not verified here.

### Gaps

- No primary source fetched for how Meshroom, COLMAP or nerfstudio run their own regression CI.
- Did not verify Open3D `OffscreenRenderer` works headless on GitHub macOS arm64 runners.
- No source found for an existing webcam-scanner regression suite to copy.

## 5. Live feedback and coverage display

### Takeaway

Apple's Object Capture shows a capture dial around the object indicating which angular regions still need images, plus discrete feedback states (too far, object out of view). MONOCLE can reproduce this cheaply: bin each accepted frame's camera direction relative to the object center into azimuth/elevation cells and render a ring or sphere heatmap, alongside a live raycast or point preview of the TSDF.

### Cited Findings

- Guided Capture automatically captures images and LiDAR data, gives feedback during capture, and tells the user whether to flip the object. [WWDC23 Meet Object Capture for iOS](https://developer.apple.com/videos/play/wwdc2023/10191?time=603); [WWDC notes](https://wwdcnotes.com/notes/wwdc23/10191)
- `ObjectCaptureView` shows a dial indicating areas that still require scanning and visual guidance on regions needing more images. [ObjectCaptureView docs](https://developer.apple.com/documentation/realitykit/objectcaptureview.md)
- `ObjectCaptureSession.Feedback` enumerates states such as object too far and bounding box out of view, during which auto capture pauses. [ObjectCaptureSession.Feedback](https://developer.apple.com/documentation/realitykit/objectcapturesession/feedback-swift.enum.md)
- Unity's AR Companion object capture workflow reports a coverage percentage estimating how much of the object has been scanned. [Unity object capture workflow](https://docs.unity3d.com/Packages/com.unity.ar-companion-core@1.0/manual/object-capture-workflow.html)
- KinectFusion renders live feedback by raycasting the TSDF volume from the current pose each frame. [KinectFusion paper, Newcombe et al. 2011](https://www.microsoft.com/en-us/research/publication/kinectfusion-real-time-dense-surface-mapping-and-tracking/) (not fetched this session)

### Inferences

- Coverage model: object center from the crop box or first-frame depth centroid; for each accepted frame compute the unit vector from center to camera, convert to (azimuth, elevation), increment a cell in a 24 x 6 grid; coverage percent = filled cells / reachable cells. Draw as a ring under the object (Object Capture dial) plus top/bottom indicators for elevation. This is a tiny pure function and easy to unit test.
- Feedback states should be an enum emitted by the sidecar per frame (too fast/blurry, too close/far, object out of crop, tracking lost, duplicate view), mirroring `ObjectCaptureSession.Feedback`, so the renderer only maps states to UI text.
- Auto capture (accept a keyframe only when it adds coverage and passes blur/tracking checks) replaces staging every frame as PNG and keeps the project small.

### Gaps

- Polycam's live coverage UI is not publicly documented; no source found.
- Did not fetch KinectFusion or Open3D VoxelBlockGrid docs for live raycast cost on CPU.
