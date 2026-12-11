# MONOCLE overhaul plan

Status: proposal, December 2026. Written against `main` at `01c2cd1` (v1.1.1).

This plan comes from four code audits and seven research passes. The evidence
behind every claim lives in:

- `docs/research/notes/MONOCLE code and UX audit/` (pipeline math, app code,
  UX, fixed-camera object scanning, pipeline patterns and print review,
  screenshot observations)
- `docs/research/notes/MONOCLE models sensors and M1 GPU/` (architecture
  review, monocular depth, multi-view and SLAM, depth cameras, M1 GPU)
- `docs/research/MONOCLE models sensors and M1 GPU.md` (synthesis of the
  second set)

File references below are `path:line` at `01c2cd1`.

---

## 1. Where things stand

MONOCLE has a polished shell around a pipeline that is fighting its own use
case.

**What is good and should survive**

- The Electron process model: sandboxed renderer, typed preload, custom
  `app://` protocol, token-gated file access, a supervised Python sidecar with
  backoff, timeouts and tests (`main/sidecar.ts`, `sidecar.test.ts`).
- The JSON-RPC protocol package with version guarding.
- The `PosedDepthFrame` fusion contract (`fusion/frames.py`), the export
  writers, the media ingest and keyframe selection modules.
- The design system (tokens, theme shared with three.js, icons, a11y work).
- The capture HUD's plain-language guidance ("too blurry", "slow down").
- The release engineering: wheel-tag gate, signed builds, pinned model hashes.

**What is broken or wrong**

Confirmed bugs (each verified by running code or a repro script):

| #   | Bug                                                                                                                      | Where                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| B1  | Snapshot maps disparity linearly to depth, up to 33% relief error                                                        | `backends/depth_anything_v2.py:242-254`              |
| B2  | Snapshot mesh is mirrored (det = -1) with inward normals, hidden by `DoubleSide`                                         | `backends/_depth_grid.py:33-36`                      |
| B3  | DA3 pack install fails for everyone: relative HF redirect passed to `https.get`                                          | `main/da3/pack.ts:422-427`                           |
| B4  | Live depth view renders too dark (no `colorspace_fragment` in custom shader)                                             | `LiveDepthView.vue:85-91`                            |
| B5  | Live reconstruct mesh drops vertex color in shaded mode                                                                  | `MeshViewer.vue:359-366`, `lib/meshLoading.ts:61-66` |
| B6  | Viewer re-frames the camera on every live mesh update                                                                    | `MeshViewer.vue:225-234,338-353`                     |
| B7  | No `'error'` listener on sidecar stdin; EPIPE can crash main                                                             | `main/sidecar.ts:308-310`                            |
| B8  | "Run synthetic test" switches preset and wipes all Advanced overrides                                                    | `App.vue:138-142`, `stores/capture.ts:90-94`         |
| B9  | `loopClosure` param builds the estimator with loop closure off                                                           | `backends/walkaround.py:215-220`                     |
| B10 | Global cancel: stopping live cancels any concurrent job                                                                  | `rpc.py:101-105`                                     |
| B11 | Local `cv2` fails to import in `sidecar/.venv` and `resources/python` (source-built OpenCV linked to a deleted OpenBLAS) | local environment                                    |
| B12 | Double-click on Start leaks a capture interval and a session                                                             | `useCaptureLoop.ts:38-40`                            |
| B13 | Live mesh updates have no ordering or session guard                                                                      | `useLiveReconstruction.ts:48-75`                     |

False claims in the UI: "Watertight and printable" (`lib/outputs.ts:35`, but
`fill_holes` is never enabled), "CPU only reconstruction" (onnxruntime 1.19.2
on this Mac reports `CoreMLExecutionProvider`; the app forces CPU at
`depth_anything_v2.py:200`), and a Reconstruct hint pointing at a preset that no
longer exists.

**The three structural problems**

1. **The scan method does not match the hardware.** The copy says "walk the
   camera around an object" (`presets.ts:33`). A laptop or monitor webcam user
   will turn the object instead. The tracker matches features across the whole
   frame with no mask (`pose/visual_odometry.py:163`, `live.py:155`), so a still
   background reads as "no camera motion". Every object-capture tool that
   supports a moving object masks it first (Apple, KIRI, Artec, Metashape,
   Meshroom docs). MONOCLE has no notion of "the object" at all, and the fused
   result includes the table and background (the verified "good" scan was a
   0.87 m body in a 0.4 m-depth scene).
2. **The pipeline has no engine.** Each backend reimplements frames to mesh;
   live reconstruct is a fifth copy inside `server.py`. The pose seam
   (`poses.json`, `PoseEstimator`) is dead in production, about 1,000 lines of
   loop-closure code are unreachable, the ORB/essential step exists three times,
   intrinsics are guessed three different ways. This is why the default scan
   regressed silently twice.
3. **The UI is the pipeline config, not a scanning flow.** One scrolling sidebar
   of nine cards in engineering order, model names on the first screen, the
   camera button below the fold, Reconstruct at the bottom, and a review step
   that can only look. The field (Apple Object Capture, RealityScan, Scaniverse,
   Polycam, Creality Scan, Skanect) converges on Capture, Process, Review,
   Export with model choice hidden.

---

## 2. Product decisions this plan assumes

These shape everything below. Section 11 lists the ones I need you to confirm.

1. **Default scan = camera still, object turns.** By hand or on a lazy Susan.
   This is what a desktop webcam affords, it is what Skanect and KIRI recommend
   for fixed sensors, and it makes pose an object-relative problem that masking
   solves cleanly.
2. **Second mode = move the camera** (USB webcam on a cable, phone-as-webcam,
   or imported video). Same pipeline, different pose source.
3. **Third mode = marker turntable.** A printed ChArUco board under the object
   gives exact pose and true metric scale with no ML. This is the "it just
   works and prints at the right size" path and the strongest answer to
   monocular scale ambiguity.
4. **Quick snapshot becomes a 2.5D relief** with a solid back plate, because a
   zero-thickness sheet is not printable.
5. **Every scan is a persistent project** that can be reprocessed and re-edited.
6. **Model choice disappears from the main flow.** The user picks Fast or
   Detailed after capture. Models, devices and packs move to Settings.
7. **Print output is a first-class result:** cropped, floor removed, closed,
   flat base, real scale, placed on the build plate, validated before export.
8. **Licensing stays commercial-clean by default.** Only Apache/MIT/BSD
   weights ship or auto-download. Non-commercial models (DA3 Large/Giant, Depth
   Pro 2, VGGT, Pi3, MoGe-3, RMBG-2.0) are never defaults.
9. **macOS 12 remains supported** as a CPU + Core ML tier. GPU torch, MLX and
   newer onnxruntime light up on macOS 14+/15+ as an upgrade tier. (Your Mac
   can go straight to macOS 15, 26 or 27.)

---

## 3. Target architecture

### 3.1 Process model (unchanged in shape)

Keep Electron + Vue + supervised Python sidecar. Every engine dependency that
matters (Open3D, OpenCV, onnxruntime with Core ML, sensor SDKs, torch for the
optional quality path) is Python. A native Swift helper is only worth it later
as an optional Apple Object Capture backend speaking the same RPC contract.

What changes is what lives in each process:

| Concern                | Today                                   | Target                                                                                |
| ---------------------- | --------------------------------------- | ------------------------------------------------------------------------------------- |
| Webcam capture         | Renderer, 200 ms poll, whole-frame gate | Renderer, `requestVideoFrameCallback`, mask-aware gate, frames written into a project |
| Live depth preview     | Separate tab, own model stack           | Optional overlay on the capture screen                                                |
| Object mask            | None                                    | Sidecar, per frame, from a user framing box                                           |
| Pose, depth, fusion    | Per-backend scripts                     | Sidecar stage pipeline with cached outputs                                            |
| Live coverage feedback | Frame count / 40                        | Sidecar streams per-frame tracking state and view angle                               |
| Print finishing        | None                                    | Sidecar stages driven by Review edits                                                 |
| RGB-D sensors          | None                                    | Sidecar sources, one process per SDK                                                  |

### 3.2 Project format

Adopt a project folder, borrowing nerfstudio's `transforms.json` for cameras
and poses (the closest thing to a standard) and Polycam's depth convention
(16-bit PNG, millimetres, 0 = invalid).

```
<scan>.monocle/
  project.json        # app metadata, capture mode, user edits as parameters
                      #   (crop box, floor plane, scale factor, orientation)
  transforms.json     # intrinsics (+ origin: calibrated|exif|estimated|guessed),
                      #   per-frame file paths, timestamps, poses once solved
  images/000000.png   # color
  masks/000000.png    # object mask (8-bit)
  depth/000000.png    # sensor depth, uint16 mm (RGB-D sources only)
  cache/<stage>/<hash>/  # stage outputs keyed by params hash (section 3.3)
  exports/            # user exports
```

Projects live under the app's user data (a "Scans" library), not the OS temp
dir. That also fixes the temp-wide read allowlist (`main/paths.ts:11-17`): the
renderer gets opaque project ids, never paths.

The renderer writes real intrinsics: request `resizeMode: 'none'`, record
`getSettings()` width and height, and store an estimated K with
`origin: "estimated"` (or `"calibrated"` after a ChArUco calibration, see 4.3).

### 3.3 Stage pipeline with cached outputs

Copy Meshroom's caching idea, but as a fixed list of stages, not a node graph.
Each stage has a typed params object, declared inputs, and writes to
`cache/<stage>/<sha1(stage, stage_version, params, input_hashes)>/` with an
atomically written `status.json`. Changing a crop only reruns the finishing
stages. Adding a stage code version to the hash fixes Meshroom's known
stale-cache problem.

Stages:

```
ingest -> mask -> depth -> pose -> scale -> fuse -> mesh -> finish -> export
```

- **ingest**: frames from a source into `images/` + `transforms.json`.
- **mask**: object mask per frame (section 4.2).
- **depth**: per-frame depth. A `DepthModel` (DA2, later DA3-small or a metric
  model) or sensor depth passthrough.
- **pose**: per-frame camera-from-object pose. Implementations: masked PnP
  tracker (default), ChArUco board, whole-frame tracker (move-camera), DA3
  multi-view (quality), RGB-D odometry (sensors), external `transforms.json`.
- **scale**: per-frame depth alignment to the pose map (mono only), plus the
  global metric scale (board, known dimension, or sensor).
- **fuse**: masked, edge-culled, weighted TSDF integration.
- **mesh**: marching cubes from the volume; optional Poisson for closure.
- **finish**: crop, floor removal, close, base, scale, orient, validate.
- **export**: STL, 3MF, GLB, PLY, OBJ, USDZ in one canonical frame.

Each current backend becomes a recipe of stage implementations under its
existing id, so the protocol and UI keep working during migration:

| Recipe id                              | Stages                                                                     |
| -------------------------------------- | -------------------------------------------------------------------------- |
| `depth-anything-v2-small` (snapshot)   | sharpest frame, DA2, inverse-depth window, relief mesh, solid back, export |
| `depth-anything-v2-walk` (object scan) | mask, DA2, masked PnP pose, per-frame scale, TSDF, finish, export          |
| `turntable-charuco` (new)              | mask, DA2, board pose, board-plane scale, TSDF, finish, export             |
| `depth-anything-3`                     | DA3 multi-view depth+pose (with `conf` filter), TSDF, finish, export       |
| `rgbd-scan` (new)                      | sensor depth, RGB-D odometry or board pose, metric TSDF, finish, export    |

Live reconstruct stops being a separate engine: it is the object-scan recipe
run against a growing project with a throttled `extract()`.

### 3.4 Sidecar layout

```
sidecar/monocle_sidecar/
  __main__.py              # entry; env and OpenMP pin in one place
  rpc/                     # framing, dispatch, jobs.py (per-job id and cancel)
  handlers/                # one module per RPC method
  core/
    project.py             # project.json + transforms.json read/write, the ONE frame lister and intrinsics loader
    types.py               # CameraModel, Frame, SourceInfo, StageResult
    compute.py             # ComputeContext: onnx providers / torch device per platform
    deps.py                # require_open3d/cv2/onnxruntime/torch with one hint table
    cache.py               # params hashing, atomic status.json
    cancel.py
  sources/                 # session_dir, video, image_folder, rgbd_recording, sensors/* (extras)
  models/
    depth/                 # base.py (DepthModel, kind = disparity | depth | metric), da2_onnx.py, da3_onnx.py
    mask/                  # birefnet_onnx.py, isnet_onnx.py, background_diff.py
    multiview/             # da3_torch.py (cached model, conf output)
  geometry/                # two_view.py (single ORB/E impl), pnp.py, charuco.py, scale_align.py, intrinsics.py, sharpness.py
  tracking/                # masked_pnp.py, whole_frame.py, board.py, rgbd_odometry.py, loop/ (opt-in refine)
  fusion/                  # tsdf_volume.py (incremental, used by batch AND live), weights.py
  finish/                  # crop.py, floor.py, close.py (Poisson + trim), base.py (manifold3d), orient.py, validate.py (trimesh)
  outputs/                 # mesh_export.py (canonical frame, units, quality table), formats/*
  pipelines/               # runner.py, recipes.py, recipes.toml (replaces models.toml)
```

Rules: no module imports another module's private helpers; the pose package
never imports fusion; every stage has a contract test with fakes that runs in
the numpy-only CI tier.

### 3.5 Protocol v2

- `PipelineInfo` replaces `BackendInfo`: `accepts` (source kinds), `outputs`,
  `runtimes` (`{runtime: onnx|torch|native, devices: [...]}`), `live`,
  `license`, `speed` (fast|detailed). The renderer derives every label and
  option from this; delete hard-coded backend ids in `scanEngine.ts`,
  `outputs.ts`, `capability.ts`, `presets.ts`.
- Project methods: `createProject`, `listProjects`, `openProject`,
  `processProject({id, recipe, quality})`, `applyEdits({id, edits})`,
  `exportProject({id, format})`.
- Jobs: every long call returns a `jobId`; `cancel({jobId})`; progress and
  errors carry the `jobId` and a typed `code`. Errors cross IPC as
  `{ok:false, code, message}` results, which removes every regex on error text
  (`sidecar.ts:187`, `stores/capture.ts:196,230`, `lib/errors.ts:10-56`).
- Live feedback notification per frame: `{jobId, frame, tracking: ok|lost|
insufficient_motion|object_out_of_view|too_close|too_far, azimuth,
elevation, coverage}`.
- `health` reports the real onnxruntime providers and torch device without
  importing torch on the read loop.
- Bump `PROTOCOL_VERSION`.

### 3.6 Renderer layout

```
renderer/src/
  screens/       CaptureScreen.vue, ProcessScreen.vue, ReviewScreen.vue, ExportScreen.vue, LibraryScreen.vue
  features/
    capture/     CameraView, FramingBox, CaptureHud, CoverageRing, useCaptureLoop, useKeyframeGate, encoder worker
    live-depth/  overlay, useLiveDepth, worker
    viewer/      scene.ts, loaders.ts, controls.ts, cropBox.ts, MeshViewer.vue (render on demand)
    process/     ProcessProgress.vue
    review/      ReviewTools.vue (crop, floor, close, scale, orient)
    export/      ExportPanel.vue (intent buttons)
    settings/    SettingsWindow.vue (models, packs, compute, this machine, diagnostics)
  stores/        project.ts, captureSession.ts, settings.ts, engine.ts, packs.ts
  lib/           pure helpers with tests
```

`App.vue` becomes a router shell. Orchestration (begin, stop, process) moves to
a `useScanSession` composable and the project store.

---

## 4. Reconstruction pipeline design

### 4.1 Pose for "camera still, object turns" (the new default)

Based on how Meshroom, Metashape, Apple, KIRI and the in-hand scanning
literature solve it: mask the object, treat the object as the world, and take
pose only from object pixels.

1. **Empty-scene frame.** Before the object goes in (or by asking the user to
   lift it for a second), grab 1-2 s of background. Metashape builds masks
   exactly this way for fixed cameras.
2. **Mask** = background difference AND a salient-object model (BiRefNet-lite
   or ISNet, MIT/Apache, ONNX via onnxruntime) AND a depth cut from DA2,
   cleaned with morphology. Never rembg's default model (now RMBG-2.0, CC BY-NC).
3. **Features** on the full-resolution or 640 px frame (not the 214 px depth
   grid; that cut keypoint coverage from 85% to 34% in a test), restricted to
   the mask: `detectAndCompute(gray, mask)`.
4. **Bootstrap** the first pair with the existing essential-matrix code plus a
   homography check for flat objects (ORB-SLAM's model selection).
5. **Track** every later frame with PnP RANSAC against 3D points back-projected
   from the last N keyframes (a small local map), not just the previous frame.
   This is how ORB-SLAM tracks and DF-VO's fallback; it handles near-pure
   rotation and planar objects that break the essential matrix.
6. **Per-frame scale.** Fit each frame's own inverse-depth affine
   (`1/z = a_k * disp + b_k`) against the PnP inlier points it sees, reusing
   `scale_align.fit_scale_shift`. This replaces the single frozen affine, which
   cannot absorb DA2's per-frame scale flicker (a 10% drift already exceeds the
   3 cm truncation band and produces double shells).
7. **Lost tracking** (inliers drop, typically on a re-grip): stop integrating,
   report `tracking: lost`, relocalize against all keyframes. Never integrate a
   guessed pose.
8. **Hands.** The mask excludes skin regions that move independently; an
   optional box-prompted tracker (SAM 2.1 tiny video ONNX or EdgeTAM, both
   Apache) is a later upgrade if hands are a real problem.
9. Express the result as a virtual camera orbiting a still object, so fusion
   code is shared with every other mode.

### 4.2 Fusion

- Integrate only masked pixels.
- Cull silhouette skirts and borders before integration (reuse the snapshot's
  `quad_keep_mask` depth-jump test and border trim, `_depth_grid.py:39-66`).
- Drop grazing-angle pixels (view ray vs depth-gradient normal). This gets most
  of Curless and Levoy weighting without changing volume type.
- Crop the volume to the masked object's 3D bounds after the first pairs.
- Size voxels from the object's extent, not a fixed 6 mm.
- Keep `ScalableTSDFVolume` on CPU (Open3D has no Mac GPU path). Move to
  `VoxelBlockGrid` only if per-pixel weights become necessary.
- Extract the mesh once at the end offline; throttle extraction live.
- DA3 path: drop low-`conf` pixels before fusion, as DA3's own exporter does.

### 4.3 Marker turntable mode

- Print a ChArUco board (generated in-app as a PDF at known size) and lay it on
  a lazy Susan under the object.
- OpenCV `aruco` detects the board each frame; `solvePnP` gives object pose
  with true metric translation.
- The board plane fixes DA2's scale and shift per frame directly, and is the
  floor plane for removal and the print base.
- The same board doubles as a one-time intrinsics calibration
  (`calibrateCameraCharuco`), stored as `origin: "calibrated"`.
- Coverage is the board's rotation angle, so the HUD can show an exact ring.

### 4.4 Move-the-camera mode

Keep whole-frame tracking (the background helps here) with the same PnP local
map, mask only at fusion time, and warn or switch modes when the background is
still while the object moves (matches concentrated inside the mask).

### 4.5 Quick snapshot (relief)

- Fix B1: interpolate in inverse depth, `z = 1 / lerp(1/far, 1/near, d)`.
- Fix B2: back-project to `(x, -y, -z)` and re-check winding.
- Mask the subject, extrude to a flat back plate with manifold3d, export as a
  closed solid.

### 4.6 Print finishing chain (Review screen drives it)

Permissive libraries only (verified licenses and macOS 11 wheels):

1. Crop to the user's box (or the default from the framing mask).
2. Floor removal: RANSAC plane (Open3D `segment_plane`), or the ChArUco plane.
3. Close: screened Poisson (Open3D) with low-density trimming, or TSDF hole
   fill. Warn that closing invents geometry for unseen areas, as Creality does.
4. Flat base: cut at the floor plane and union a slab with manifold3d (Apache).
5. Scale: from the board, from a sensor, or from one dimension the user types.
6. Orient: floor plane down, Z-up for slicers, +Y up for glTF, one canonical
   frame applied in `outputs/mesh_export.py` (today the TSDF mesh is upside
   down in GLB and stands on its depth axis in STL).
7. Validate with trimesh (watertight, winding consistent, is_volume) and show
   the result next to the export button. Never claim "watertight" unless this
   passed.

Avoid pymeshlab (GPL-3) and pymeshfix (now AGPL-3) in the shipped app.

### 4.7 Capture feedback that means something

- Keyframe gate on the framing box region, not the whole frame (a small
  turning object in a still scene may never pass a whole-frame motion test).
- Replace the mean-intensity motion test with median Lucas-Kanade flow inside
  the box (DF-VO and Meshroom both gate on motion in pixels).
- Coverage ring from the sidecar's per-frame azimuth/elevation, in the style of
  Apple's capture dial. Prompt a flip pass at about 100% (Apple's
  `beginNewScanPassAfterFlip` pattern), then merge passes with Open3D FPFH +
  RANSAC + point-to-plane ICP scaled to object size, with a manual coarse
  alignment fallback for symmetric objects.
- Distance and framing cues from mask size and position.
- Replace "focus 57" with sharp/soft.

---

## 5. Compute plan

> **Measured in Phase 1 ([docs/baseline](baseline/README.md)):** the
> onnxruntime 1.19 Core ML provider makes Depth Anything V2 slower (1343 ms vs
> 901 ms CPU at 518 px; it takes 534 of 662 nodes), while in-app WebGPU runs it
> in 115 ms vs 284 ms CPU at 308 px. ISNet on Core ML is 6x faster than CPU.
> Read the depth bullets below in that light: Core ML is for the mask model;
> depth acceleration on macOS 12 should come from WebGPU or a native Core ML
> model.

**Now, on macOS 12 (no upgrade):**

- Route every ONNX session through `core/compute.py`. On macOS request
  `["CoreMLExecutionProvider", "CPUExecutionProvider"]` with MLProgram format,
  static input shapes and a model cache dir; log which provider actually ran.
  Verified available in onnxruntime 1.19.2 in both local interpreters.
- Benchmark DA2-small and the mask model per frame: CPU vs Core ML (sidecar) vs
  WebGPU (renderer). Apple's own Core ML DA2-small runs about 33 ms on an M1
  Max Neural Engine, so expect a large win over CPU.
- Renderer: real WebGPU detection in the worker (`requestAdapter()` and
  `shader-f16`), aspect-correct input (multiples of 14), try
  `enableGraphCapture` for the static-shape model, `VideoTexture` instead of
  per-frame `getImageData`.
- MeshViewer renders on demand.

**Upgrade tier (macOS 15+ recommended):**

- PyTorch 2.15 with MPS for DA3 multi-view, `PYTORCH_ENABLE_MPS_FALLBACK=1`,
  no float64 on device.
- onnxruntime 1.24+ (lift the `<1.20` pin in the upgrade build only).
- Optional MLX runtime for ports that exist.
- Electron past 43.

**Ship two macOS builds or one with tiers.** Recommended: one installer with a
macOS 12 floor whose bundled Python stays on the macOS-11-tagged wheels, plus
the downloadable "Detailed" pack gated to macOS 14+ (as the DA3 pack is today).
The release wheel-tag gate stays.

**What stays CPU everywhere:** Open3D TSDF and meshing. Only revisit with a
custom Metal or WebGPU fusion kernel if profiling shows fusion dominates after
Core ML depth lands.

---

## 6. UX plan

### 6.1 Flow

1. **Launch** opens the Library if scans exist, otherwise Capture. The camera
   auto-starts on the last device.
2. **First run** asks one question: "How will you scan?" with _Turn the object
   (camera stays still)_ as the default, _Move the camera_, and _Turntable with
   printed board_. Remembered, changeable from a chip on the capture screen.
3. **Capture screen**: full-bleed camera; drag a framing box around the
   object; one large Start/Stop button over the viewport; HUD with guidance,
   coverage ring, distance and framing cues, auto-capture toggle and shutter;
   optional depth overlay; camera picker as a small corner dropdown; "Use a
   video or photos instead" as a secondary link. Stop goes straight to Process.
4. **Process screen**: _Fast_ or _Detailed_ with a time estimate for this
   machine, one Process button, progress with stage, ETA and Cancel over the
   viewport. "Detailed" offers its download in place if missing.
5. **Review screen**: the model with crop box, Remove floor, Close holes (with
   the "invents unseen surfaces" note), Set size (type one real dimension),
   Orient, and "Add more frames" which returns to Capture with the project
   kept. Edits are parameters, so they rerun only finishing stages.
6. **Export screen**: _For 3D printing_ (STL or 3MF, validated, with size in
   mm), _With color_ (GLB), _Other formats_ (PLY, OBJ, USDZ, and native DA3
   outputs where available).
7. **Library**: project cards with thumbnail, state (unprocessed, processing,
   done), reprocess, duplicate, delete.
8. **Settings window**: models and packs, compute (shows the real provider),
   this machine, diagnostics (engine log, synthetic test that never touches
   user settings).

The header stepper becomes real navigation: Capture, Process, Review, Export.

### 6.2 Delete from the main flow

Preset cards' "Runs:" line and tag chips; the pre-capture Output select; the
Live depth tab and its DA2/DA3 toggle; the "Live reconstruct (experimental)"
checkbox (live becomes the preview during capture once it is good, otherwise a
setting); the Your machine card; the duplicate Diagnostics; one of the three
engine status displays; the stale synthetic hint.

### 6.3 Components

- Split `ReconstructPanel.vue` into `ProcessProgress.vue` and `ExportPanel.vue`.
- Split `MeshViewer.vue` script into `scene.ts`, `loaders.ts`, `controls.ts`,
  `cropBox.ts`; fix B4-B6 there with unit tests on the extracted pure parts
  (material choice, should-reframe decision).
- Split `stores/capture.ts` into project, capture session and settings stores.

---

## 7. Quality and test strategy

The project's history shows the default scan breaking without any test
noticing (CI installs only `pytest numpy pillow`, `ci.yml:40-47`; `test_live.py`
says it does not assert a mesh forms). Fix that first, then refactor under it.

**Fixtures**

1. **Synthetic turntable sequences.** Render 3-4 known meshes (textured cube,
   mug, figurine-like shape, a flat object) rotating in front of a fixed camera
   with Open3D offscreen or pyrender: color, exact depth, exact poses, masks.
   Saved as MONOCLE projects. Variants: with background, with a still
   background plus table, with a ChArUco board.
2. **Real captures.** Record and commit (or store in a release asset) three
   short real webcam captures: turn-the-object, move-the-camera, turntable with
   board. These are the ground truth for "does it work on a real webcam".

**Metrics** (Tanks and Temples style, computed with point-cloud-utils, MIT)

- Pose: rotation and translation error vs known poses.
- Geometry: Chamfer distance and F-score at a threshold after alignment.
- Print: watertight, is_volume, bounding-box size within tolerance of truth.
- Health: placed-frame ratio, single-body fraction, triangle count range.
- Feeding ground-truth depth isolates "depth got worse" from "fusion got worse".

**CI tiers**

- _numpy tier_ (every push): stage contract tests with fakes, project format,
  cache hashing, finishing math, protocol.
- _walk tier_ (every push, cached models): the default recipe on one synthetic
  and one real fixture with metric thresholds.
- _nightly_: all recipes, all fixtures, metric trend logged.

**App tests to add**: download with relative 307 and hash mismatch (B3),
transport send after child exit (B7), capture loop double start (B12), live
mesh update ordering (B13), synthetic test preserves settings (B8), IPC guards,
viewer pure helpers (B4-B6).

---

## 8. Phased roadmap

Each phase ends green and shippable. Phases 0-2 are mostly invisible to users
but make everything after them safe.

### Phase 0: stop the bleeding (small, ship as 1.1.2)

- Fix B1-B8 and B12-B13.
- Rebuild the local Python envs from wheels (B11), and add a CI step that
  imports `cv2` from the bundled interpreter on a clean runner.
- Truth in UI: enable a real closure or drop "watertight"; machine card reports
  real onnxruntime providers; remove the stale hint; per-mode capture copy
  ("Keep the camera still and turn the object slowly" as default).
- Fix B9 by deleting the `loopClosure` param until loop closure is a supported
  refine pass.
- Electron hardening: IPC sender validation, fuses
  (`runAsNode`/`nodeOptions`/`nodeCliInspect` off, ASAR integrity on), `Reveal`
  limited to saved paths, `'error'` handler on stdin.

Exit: release builds pass, and the four "false claims" are gone.

### Phase 1: measure before changing the method

- Build the synthetic turntable fixtures and record the three real captures.
- Add the metrics harness and the walk CI tier with today's code as the
  baseline.
- Answer the key open question with data: does today's pipeline fail on
  turn-the-object captures (expected, not yet proven), and how much does DA2's
  per-frame scale actually drift on a real capture?
- Core ML benchmark (CPU vs Core ML vs WebGPU) for DA2-small and two mask
  model candidates on this M1.

Exit: a dashboard of baseline numbers per recipe per fixture, and the decision
data for Phase 3.

### Phase 2: the engine

In this order, each step keeping the walk tier green:

1. `core/project.py`: one frame lister and intrinsics loader; renderer writes
   intrinsics. Legacy `frame_*.png` folders still load.
2. `models/depth/da2_onnx.py` public with cached session; `core/compute.py`
   with Core ML.
3. `geometry/two_view.py` replaces the three ORB/E copies.
4. `fusion/tsdf_volume.py` incremental volume used by batch and live; single
   extraction offline; `outputs/mesh_export.py` with one quality table and the
   canonical export frame.
5. `pipelines/` runner with params-hash cache; re-express snapshot, walk and
   DA3 as recipes under the same ids. Live becomes the walk recipe on a growing
   project.
6. `rpc/jobs.py`: job ids, per-job cancel, typed errors. Protocol v2
   (`PipelineInfo`, project methods, feedback notification).
7. Retire dead seams: `needs_poses`/`poses.json` stage, `IdentityPoseEstimator`,
   the MASt3R stub; move `orb_pgo`/`loop_closure`/`pose_graph` to
   `tracking/loop/` as an opt-in refine or delete.

Exit: one engine, every recipe on it, metrics unchanged or better.

### Phase 3: object-centric reconstruction

1. Mask stage (background diff + BiRefNet-lite/ISNet + depth cut) and masked
   fusion with edge culling and volume crop.
2. Masked PnP tracker with local map, homography-aware bootstrap, full-res
   features, lost-tracking handling.
3. Per-frame scale alignment from PnP inliers.
4. ChArUco turntable recipe plus in-app board PDF and calibration.
5. Snapshot relief with solid back.
6. Finishing chain (section 4.6) as stages.
7. Flip pass merge.

Exit: on the real turn-the-object capture, one closed body of the object only
(no table), within tolerance of true size on the board fixture, watertight
STL that slices cleanly.

Progress (2026-12-08): items 1 (background-difference masks, masked fusion
with edge culling), 2, and 3 are built as `ObjectScanFusion` and measured in
[baseline/object-engine.md](baseline/object-engine.md). Two findings change
the design above: on a moving camera the tracker should follow the whole
scene and only fusion is masked, and the bootstrap needs no homography (the
first masked frame becomes the world). In the app since 2026-12-08 for
turned objects: the user picks what moves per scan, and turning the object
starts with an empty-scene step. The finishing chain's crop and floor
removal (section 4.6 steps 1 and 2) are built from the camera path alone and
run in every Object scan.

Progress (2026-12-09): finding 5 is solved (a moving camera fuses the object
plus a margin, then drops surface outside its masks; orbits with the model
0.38 to 0.64 against 0.54 shipped), so both capture choices now run the
object engine. ISNet masks moving-camera scans and turntables whose empty
scene was skipped (item 1's model mask; no depth cut yet). It keeps the
plate under the object, which the support cut does not always remove.

### Phase 4: the new UX

1. Project storage and Library; opaque ids over IPC.
2. Capture, Process, Review, Export screens; stepper as navigation; Settings
   window; deletions from 6.2.
3. Framing box, mask-aware gate, coverage ring and feedback states from the
   sidecar, flip prompt.
4. Review tools wired to `applyEdits`; Export intent buttons with validation.
5. Regenerate screenshots; rewrite README and architecture docs.

Exit: a first-time user goes from launch to a validated STL without opening
Settings, in one pass, on the default mode.

Progress (2026-12-09), part of item 2: the sidebar is two steps, Scan and
Result, and the viewport follows them (camera, then 3D); Camera / Depth / 3D
is a small switch inside the viewport. Settings (presets, Advanced, this
machine, diagnostics) moved behind a header button. The Scan panel shows one
phase at a time with one filled call to action (Start, Capture the empty
scene, The object is back, Finish, Build the 3D model), and a turned-object
scan lists its three phases. The HUD is a bottom pill with plain guidance.
App.vue went from 607 lines to a shell over `useScanSession`, `StageView`,
`CapturePanel`, `ResultPanel`, and `SettingsPanel`. Verified at 1440x900 and
1280x720 with no scrolling. Still to do from this phase: Library, Review
tools, Export validation, and a result verdict that says when a scan came
out broken and why.

### Phase 5: acceleration and better models

- Ship Core ML as the default provider on macOS where the benchmark wins.
- Evaluate (all Apache): DA3-SMALL ONNX for preview and per-frame depth, Video
  Depth Anything Small for temporally consistent depth, DA3METRIC-LARGE or
  MapAnything for metric scale. Adopt only what beats the Phase 1 baseline on
  the fixtures.
- "Detailed" pack: DA3-BASE multi-view on windows of keyframes with overlap
  alignment, on macOS 14+ MPS, Windows and Linux.
- Fix the DA3 pack restart-kills-jobs issue and hash-pin its pip install.

Progress (2026-12-09): DA3 runs on MPS on macOS 12 with torch 2.4.1 and the
patches in `models/mps_compat.py`, so the "Detailed" pack is no longer
limited to macOS 14. DA3-BASE over 16 views is the final engine for a moving
camera when a GPU is present (orbits F 0.90 to 0.99 against 0.64; HANDOFF
"DA3 on the GPU"). Still to do here: windows past 16 views, turntables, and
a live preview from DA3-SMALL with the tracker's poses.

### Phase 6: depth cameras

Record-then-import first, live second, each SDK in its own process, all behind
optional extras:

1. RGB-D recording source and `rgbd-scan` recipe, tested on synthetic depth
   fixtures (already produced in Phase 1).
2. Orbbec via `pyorbbecsdk2` (macOS 11+ wheel, Astra 2, Gemini 2/330 series,
   Femto). Smoke-test on this M1 first.
3. iPhone LiDAR via Record3D (depth plus pose already attached).
4. Kinect v1 via libfreenect (Homebrew arm64 Monterey bottle, thin ctypes
   binding).
5. OAK-D via depthai.
6. RealSense on Windows/Linux (no prebuilt macOS 12 option).
7. Kinect v2 Windows/Linux only; Azure Kinect is discontinued (Femto Bolt
   replaces it through the Orbbec path).

Revised 2026-12-10: the owner's sensor is an original Astra Pro, which no
Orbbec SDK covers on Apple Silicon, so OpenNI2 stays (built from source with a
patched PS1080 driver) and comes first; Kinect v1 joins through libfreenect's
OpenNI2 driver. The owner wants classical measured-depth scanning for these
sensors. The plan for live capture, registration, and the three scan modes is
[DEPTH-CAMERAS.md](DEPTH-CAMERAS.md).

Progress (2026-12-09): item 1 is in (`sidecar/monocle_sidecar/rgbd/`). An
RGB-D session is a capture folder plus `depth_*.png` in millimeters; Import
turns a TUM / ETH3D folder or a Stray Scanner export (iPhone LiDAR, which
replaces Record3D in item 3: free, MIT, and plain files) into one, and any
session runs `RgbdScanFusion`. Tested on real ETH3D data with ground truth:
`plant_1` 0.56 degrees worst and 2.1 mm path error; `mannequin_head` loses
track at frame 146 (blur, a flat close-up). Next: loop closure with a pose
graph, then live capture from Orbbec (item 2).

With metric depth, the scale stage is skipped and tracking uses RGB-D odometry
or the ChArUco board.

### Added 2026-12-10: the Ciclop scanner

At the owner's request, ahead of live depth cameras: a bq Ciclop over Web
Serial, as a laser scanner (Horus's method, reimplemented: renderer finds
the lines, the `ciclop-laser` backend triangulates, chessboard or
empty-platform calibration) and as a motorized turntable for the turned
object path. Details in HANDOFF "Ciclop scanner". Next here: real hardware,
then the turntable's exact angles as poses for the object engine.

---

## 9. What gets deleted

- `live.py` as a separate engine (absorbed into stages).
- `_run_live` in `server.py`.
- `pose/pipeline.py` stage, `poses.json` writer, `IdentityPoseEstimator`,
  `pose/mast3r.py` stub (unless a CUDA path is ever wanted).
- Two of the three ORB/essential implementations; duplicate frame globs,
  intrinsics loaders, `_require_open3d`, writers, quality tables, device
  detection.
- `models.toml` (replaced by `recipes.toml`).
- Renderer hard-coded backend ids; `MachineAdvisor` in the workflow; the
  Live depth tab; `useStageTabs` (replaced by screens).
- `docs/KICKOFF-redesign.md` and other superseded docs once the new
  architecture doc lands.

---

## 10. Risks

| Risk                                                     | Mitigation                                                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Masked PnP on low-texture objects finds too few features | ChArUco mode as the reliable fallback; depth-assisted ICP on the masked point cloud as a second pose source |
| DA2 scale flicker too large even with per-frame fit      | Video Depth Anything Small (temporally consistent, Apache) as the depth model for scans                     |
| Mask model too slow on CPU                               | Core ML provider; background difference alone is cheap and strong with a fixed camera                       |
| Hands corrupt the mask                                   | Lost-tracking gate on re-grip; box-prompted SAM 2.1 tiny or EdgeTAM later                                   |
| Core ML EP falls back to CPU for DA2 ops                 | Measured in Phase 1; WebGPU depth from the renderer is the alternative                                      |
| Refactor breaks the default scan again                   | Phase 1 metrics gate every Phase 2 step                                                                     |
| Symmetric objects misalign on flip merge                 | Manual coarse alignment in Review                                                                           |
| Electron 43 is the last for macOS 12                     | Decide the support floor before Phase 4                                                                     |
| Model licenses change                                    | Re-verify at every model adoption; licenses recorded in `recipes.toml`                                      |

---

## 11. Decisions I need from you

Answered 2026-12-08:

- **Capture mode is the user's choice**, made per scan: turn the object or
  move the camera. The app asks rather than guessing.
- **AGPL is acceptable.** The project is open source and not sold, so
  AGPL-labeled models (the ISNet ONNX) can ship. Revisit if that changes.

Still open:

1. ~~Default capture mode.~~ Answered above.
2. **macOS floor.** Keep macOS 12 (CPU + Core ML tier, Electron capped at 43)
   or raise to 14 and drop the dual-tier complexity? Separately: upgrading your
   own Mac to 15+ unlocks GPU torch for testing the Detailed path.
3. ~~Commercial-clean licensing as a hard rule.~~ Answered above: open-source
   licenses, AGPL included, are fine.
4. **Scope of the first release from this plan.** Suggested: Phases 0-1 as
   1.1.2, Phases 2-3 as 1.2, Phase 4 as 2.0.
5. **Printed board.** OK to make a printable ChArUco sheet part of the product?

---

## 12. Sources

Research notes listed at the top contain every citation. Key external
references:

- Apple Object Capture guidance and flip passes (WWDC23 session 10191;
  `ObjectCaptureSession.beginNewScanPassAfterFlip`).
- RealityScan, Scaniverse, Polycam, KIRI, Creality Scan, Revo Scan, Skanect
  help centers for capture, crop, scale and turntable flows.
- Meshroom/AliceVision manual (masking static backgrounds, minimum motion, node
  cache by params hash); Metashape background masking.
- ORB-SLAM (local-map tracking, PnP relocalization, homography vs fundamental
  selection); DF-VO (depth-scaled essential matrix, PnP fallback, flow gate).
- Depth Anything V2 paper (affine-invariant inverse depth); Video Depth
  Anything and FlashDepth (DA2 per-frame flicker).
- Curless and Levoy volumetric fusion (weighting, edge down-weighting, hole
  filling); Open3D RGBD integration, VoxelBlockGrid, global registration and
  ICP tutorials.
- nerfstudio `transforms.json`; Polycam raw export depth convention; Tanks and
  Temples evaluation.
- Licenses verified from repos and PyPI: BiRefNet (MIT), ISNet/U2Net (Apache),
  SAM 2 / EdgeTAM / MobileSAM (Apache), RMBG-2.0 (CC BY-NC), BundleSDF and
  FoundationPose (NVIDIA non-commercial), open3d and trimesh (MIT),
  manifold3d (Apache), pymeshlab (GPL-3), pymeshfix (AGPL-3).
- onnxruntime Core ML execution provider docs; PyTorch MPS macOS floors from
  source per release; Apple macOS compatibility lists.
