# MONOCLE sidecar

The inference process the desktop app supervises. It speaks JSON-RPC 2.0 over
stdio using the same Content-Length framing as `@monoclejs/protocol`, so the app
and sidecar share one contract.

## Design

- **Dependency-free core.** `health` and `listBackends` run on a bare Python
  3.11+ interpreter, so the app can start the engine and show available backends
  before any model is downloaded.
- **Swappable backends.** `models.toml` declares each backend's metadata and the
  module to lazy-import. A new model is a new file in `backends/` plus a toml
  entry, never a change to the server.
- **License-aware.** Each backend records the weight license and a
  `commercial_use` flag, so a shippable build can exclude non-commercial weights.

## Layout

```
monocle_sidecar/
  __main__.py        serve over stdio
  rpc.py             framing + JSON-RPC dispatch
  server.py          method wiring: health, listBackends, reconstruct, prepareMedia,
                     liveReconstruct, ciclopCalibrate, depthSensors, cancel
  warmup.py          load the live preview's models before the first frame needs them
  extra_site.py      the DA3 pack's folder, added after the interpreter's own packages
  progress.py        a job's overall progress, built from its stages
  jobs.py            long requests as cancellable jobs, keyed by the app's jobId
  errors.py          typed failures whose kind reaches the app as error data
  registry.py        loads models.toml, lazy-imports backends
  params.py          RPC param validation with clear, method-naming errors
  core/
    project.py       the capture folder: frame order, intrinsics, fallback camera
    compute.py       onnxruntime providers per model role (measured, see docs/baseline)
  fusion/
    tsdf_volume.py   incremental TSDF volume shared by live and batch fusion
    tsdf.py          batch fusion and scale-aware voxel sizing
    cleanup.py       repair, keep the main body, smooth, decimate
  outputs/
    mesh_export.py   quality tiers, the y-up export frame, finish + write
    export*.py       STL, PLY, GLB, 3MF, OBJ, USDZ writers
  geometry/
    two_view.py      ORB ratio matches, essential-matrix pose, pose chaining
    pnp.py           PnP RANSAC pose from 3D-2D matches, back-projection
    bundle.py        windowed bundle adjustment (numpy, Schur complement, Huber)
  tracking/          the object engine, used by every Object scan
    frame.py         a frame prepared for tracking: masked ORB, depth grid, edges
    point_map.py     map points tracked across keyframes, the bundle window
    guided.py        match map points to keypoints near where a pose projects them
    tracker.py       ObjectTracker: start the map, seed and refine PnP, relocalize, adjust
    depth_fit.py     a frame's depth against the map: scale check, per-frame affine
    object_fusion.py ObjectScanFusion: observer + tracker + deferred masked fusion
    silhouette.py    drop fused surface outside the object's masks (moving camera)
    multiview_object.py MultiViewObjectFusion: one Depth Anything 3 pass, fused
  rgbd/              depth cameras: measured depth, no depth model
    session.py       the RGB-D session folder (frame_*, depth_* in mm, poses)
    importers.py     TUM / ETH3D folders and Stray Scanner (iPhone LiDAR) exports
    scan.py          RgbdScanFusion: RGB-D odometry against keyframes, TSDF
  models/
    weights.py       find a model's ONNX weights: override, cache, download
    depth/da2_onnx.py  Depth Anything V2: weights, preprocessing, one shared session
    depth/da3_multiview.py  Depth Anything 3 as a multi-view depth and pose predictor
    depth/da3_runtime.py  Depth Anything 3 at run time: torch, checkpoint, device, views
    mps_compat.py    patches that run DA3 on the GPU with torch 2.4 (macOS 12)
    mask/background_diff.py  object masks for a still camera from an empty-scene frame
    mask/isnet_onnx.py ISNet salient-object model (AGPL conversion), one shared session
    mask/salient.py  object masks from ISNet when there is no empty scene
  finishing/         stages from fused mesh to printable object (plan section 4.6)
    support_plane.py the axis the cameras circled; the plane the object stands on
    crop.py          drop what lies far from that axis (walls, distant table)
    plate_cut.py     cut the plate, board, or table away from the mesh
    isolate.py       crop then cut, run by the walk recipe's finish stage
  pipelines/
    cache.py         content-addressed stage outputs and per-frame arrays
    walk.py          the Object scan recipe: fuse, finish, export as cached stages
    scan_engine.py   the fusion engine for what moved (camera or object), shared
                     by the recipe and the live preview
  depth_runner.py    DepthRunner: per-frame Depth Anything V2 disparity on the fusion grid
  live.py            LiveWalkFusion (the engine before Phase 3, kept as the
                     harness's comparison baseline)
  media/             a video or photo folder to keyframes: ingest, select, stage
  ciclop/            the Ciclop scanner
    calibrate.py     calibration from the captured sweep: camera, platform, laser planes
    triangulate.py   stripe pixels to points on the object
    scan.py          a laser scan's point cloud from every step's stripes
    turntable.py     a turntable scan without the lasers: views at known angles
    silhouette_fit.py  the platform geometry fitted to the views' silhouettes
    hull.py          the visual hull and its color from the views
    turntable_engine.py  TurntableHullFusion, the engine for a turntable scan
  sensors/           live depth sensors (OpenNI2 over ctypes, a fake for tests)
    serve.py         the helper process that owns a sensor and streams it
                     (the app's sensor relay runs it)
    wire.py          the helper's frame stream: depth, colour, meta, failure
    replay.py        a recorded scan played back as a sensor
    listing.py       depthSensors: is OpenNI2 built, which sensors are in
    registration.py  depth moved into the color camera's pixels
  backends/
    base.py          the Backend interface (+ require_mesh_output guard)
    depth_anything_v2.py  the quick depth snapshot: one frame to a mesh
    walkaround.py    the Object scan, and the turntable and depth camera scans
    ciclop_laser.py  the Ciclop laser scan
    multiview.py     Depth Anything 3 whole scene: frames, inference, mesh fusion
    da3_outputs.py   native DA3 exports (point cloud, COLMAP, Gaussian splat)
    synthetic.py     a parametric sphere with no dependencies, for diagnostics
  pose/
    gates.py         the pinned live and offline feature-matching gate sets
  models.toml        backend registry
```

## Running

Health and listing need nothing extra:

```
python3 -m monocle_sidecar   # then speak framed JSON-RPC on stdin
```

The heavy paths need their extras:

```
pip install -e '.[walk]'         # what installers ship: the Object scan and Ciclop
pip install -e '.[multiview]'    # optional: torch and Depth Anything 3
pip install -e '.[color-print]'  # optional lib3mf for colored 3MF export
pip install -e '.[dev]' && pytest -m "not walk and not slow"
```

Installers do not freeze the sidecar. `apps/desktop/scripts/bundle-python.mjs`
installs it into a relocatable python-build-standalone interpreter that ships
in the app's resources; see [docs/BUILD.md](../docs/BUILD.md).

## Tests

The suite has three tiers, chosen with markers (unknown markers are an error):

```
pytest -m "not walk and not slow"   # fast: pure logic, fakes, synthetic data
pytest -m walk                      # the Object scan end to end on synthetic fixtures
pytest -m slow                      # loads real Depth Anything V2 or ISNet weights
```

The fast tier runs with only pytest, numpy and Pillow installed. A test that
needs OpenCV, Open3D, onnxruntime or scipy skips itself when the library is
missing, so install the walk extra (and scipy) to run all of it. `slow` tests
also skip when the weights are not cached; on a small machine run them on
their own, since each one holds a model in memory.

## Reconstruction outputs and device

`reconstruct` reads two optional `ReconstructParams` fields beyond the mesh
defaults:

- `output` picks the product. `mesh` (the default) fuses depth into a watertight
  TSDF surface and writes the STL/PLY/GLB/OBJ/USDZ matrix, adding a colored 3MF
  when the optional `color-print` extra (lib3mf) is installed. `pointCloud`,
  `colmap`, and `gaussian` are the native Depth Anything 3 exports and run only on
  the `depth-anything-3` backend: a colored point cloud plus camera poses (GLB), a
  COLMAP sparse model, or a 3D Gaussian splat PLY. Every other backend produces a
  mesh only and rejects a non-mesh `output` with a clear error. `gaussian` needs a
  Gaussian-capable checkpoint (`giant` or nested-giant); requesting it against
  BASE or LARGE fails before inference.
- `device` (`auto`|`cpu`|`mps`|`cuda`) forces the heavy-path compute device,
  overriding the backend's configured device. `auto` picks CUDA, then Apple MPS,
  then CPU. An explicit accelerator that is unavailable logs a warning and falls
  back to the best available device rather than failing.
