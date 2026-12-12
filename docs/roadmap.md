# Roadmap

Milestones are ordered by dependency, not date. Each builds on the last.

## Where it stands (v1.2.0)

Installers: macOS arm64 (macOS 12 or newer), Windows x64, and Linux AppImage
(x64 and arm64), with an in-app updater. Each release is built by
`.github/workflows/release.yml` from a version tag and lands on GitHub as a
draft to publish by hand. Every installer bundles its Python engine and both
ONNX models it needs, so the Object scan and the Ciclop scans work offline.

Scanners and methods:

- **Webcam, Object scan** (the default): masks the object against the empty
  scene, or with ISNet, takes depth from Depth Anything V2 (or Depth Anything 3
  when its pack is installed, the machine has a GPU and the camera moves), and
  fuses the masked views.
- **Webcam, Depth Anything 3 whole scene and the quick depth snapshot.**
- **Ciclop**: a turntable scan (the camera pose is fitted to the object's
  silhouettes, then a visual hull is carved and meshed) and the classic laser
  scan (calibrated triangulation of both lasers). The board is driven over Web
  Serial.
- **Depth cameras**: live capture from an OpenNI2 sensor such as the Orbbec
  Astra Pro, and imports of Stray Scanner, TUM and ETH3D recordings, fused
  with measured depth and no model. Stray Scanner recordings are fused at the
  poses the phone saved. Recordings without poses (a handheld Astra, TUM,
  ETH3D) need Markerless tracking (experimental) in Settings, which places
  them by RGB-D odometry with loop closure (`rgbd/fragments.py`); it is off
  by default (see [FUSION-PLAN.md](FUSION-PLAN.md), section 2).

## Open work

- **Hardware checks.** The live depth path is tested on synthetic data; the
  Astra Pro's color to depth registration uses nominal values and needs a real
  scan to confirm. The laser scan needs a calibration on a real Ciclop. The
  turntable fit on the owner's Ciclop found the axis about 9 degrees off
  vertical; the laser calibration should account for it.
- **Unreachable code.** The two-pass, loop-closed walk-around (`pose/`,
  `backends/walkaround.py` second pass, about 1,100 lines of tests) is no longer
  on any scan path. Remove it or wire it back behind a method.
- **Test gaps.** The Ciclop driver is tested only against a fake that mirrors
  it; Vue components have no harness; see
  [research/full-review-2026-12-10.md](research/full-review-2026-12-10.md)
  section 5.
- **Depth Anything 3 pack.** On Windows the pack installs torch from PyPI,
  which has no GPU build (suspected, not checked). Large (the retrained 1.1
  checkpoint) is an opt-in, verified download in Settings with its
  non-commercial licence shown, and both the Object scan and the whole-scene
  DA3 method take the size. Giant still downloads inside the scan with no
  progress.
- **Outputs.** The Gaussian splat and COLMAP outputs of Depth Anything 3 are
  wired but unproven on real scans.

## M0: Foundation and running shell (done)

- pnpm + Turborepo monorepo, shared TS config.
- `@monoclejs/core` and `@monoclejs/mesh-io`: a TypeScript five-stage engine and
  mesh serializers. Since removed from the repo; they never joined the app's
  scan path (reconstruction settled in the Python sidecar).
- `@monoclejs/protocol`: JSON-RPC framing, client, sidecar contract.
- Electron + Vue app: live webcam capture, device selection, GPU capability
  detection, scan-method picker, supervised sidecar with health handshake.
- Python sidecar: dependency-free health and backend listing over stdio.

## M1: Markerless depth pipeline (done)

Done:

- Reconstruction harness: `reconstruct` runs on a worker thread and is genuinely
  cancellable over the protocol, with progress and log notifications streamed.
- Synthetic backend: a dependency-free STL producer that exercises the entire
  capture-to-STL path today, so the plumbing is provable before the models land.
- App path: reconstruct-and-export wired end to end. Main allocates the session
  directories; the renderer picks a backend, watches progress, and saves the STL.
  Verified across the language boundary against the real spawned sidecar.

Also done (implemented, pending runtime validation with the extras and weights
installed, since those are not available in the build environment):

- Frame staging: captured keyframes are encoded to PNG and written to the
  session frames directory in the main process; reconstruction runs against that
  session. Verified by typecheck and build.
- Depth Anything V2 backend: single-view monocular depth to mesh via onnxruntime
  (numpy, pillow), needing only the `depth` extra. Back-projects the depth grid
  and triangulates it, dropping discontinuous quads. Scale is relative and
  documented as such.
- TSDF fusion: Open3D `ScalableTSDFVolume` integration and mesh export behind the
  `reconstruct` extra, with the posed-depth-frame contract.
- Depth Anything 3 multi-view backend: loads frames, runs the model behind an
  isolated call, fuses via TSDF, exports STL. The DA3 API is isolated and flagged
  for verification against the pinned package.

Runtime-validated (in a Python 3.12 venv with the extras installed):

- Depth path: the Depth Anything V2 Small ONNX weights download and run through
  onnxruntime on real frames, producing a valid binary STL. No code changes were
  needed.
- Fusion path: Open3D `integrate_depth_frames` and `write_mesh` produce a valid
  STL from posed depth frames. One real bug was fixed here: the `depth_trunc`
  default dropped surfaces at the cutoff, yielding an empty mesh.

Multi-view (Depth Anything 3): now runs end to end on this machine. xformers is
not required (the package falls back to pure PyTorch), so it installs with
`--no-deps` plus the runtime deps in the `multiview` extra. An OpenMP/Open3D
segfault was fixed by importing Open3D before cv2. The default checkpoint is the
Apache-2.0 DA3-BASE; DA3-LARGE/GIANT (CC-BY-NC) are opt-in via `MONOCLE_DA3_CKPT`.
On this macOS 12 box it runs on CPU (no MPS until macOS 14+), a few tens of
seconds for a handful of views.

Note: onnxruntime has no macOS 12 wheel for Python 3.13, so the sidecar venv uses
Python 3.12; the app's supervisor already prefers `sidecar/.venv`.

## M2: Live preview, color, quality, and UX (done)

- In-renderer realtime depth preview: onnxruntime-web on WebGPU in a Web Worker,
  a static point grid displaced by a depth texture with temporal smoothing, and a
  WebGL2 floor. Validated in a packaged-style build.
- Color end to end: vertex color capture, and STL / colored PLY / GLB / 3MF
  export.
- Mesh quality: edge-aware depth denoise and flying-pixel culling on the
  single-view path; shared Open3D cleanup (largest component, Taubin smooth,
  quadric decimation, normals) on multi-view.
- UX: one scan-preset picker, a capture HUD with sharpness/motion keyframe gating
  plus a manual capture override, an in-app 3D viewer with a toolbar, engine
  auto-start, and save-by-format with reveal in Finder.

### M2 audit and hardening (done)

A deep audit drove these fixes: a custom `app://` scheme so the live-depth model
loads in packaged builds (B1); a stdout/fd-1 redirect so native library logs
cannot corrupt the JSON-RPC stream (B2); a reconstruct timeout with sidecar
restart (B3); tracked restart timer and kill-before-respawn to avoid orphaned
processes (H1); temp-containment guards on all renderer-supplied paths (H2);
worker teardown on crash (H3); sRGB-to-linear vertex color for glTF (M1);
adaptive keyframe thresholds plus a manual capture button (M3); and guarded mesh
parsing (M5).

### Known issues

Full ranked list in [AUDIT.md](AUDIT.md) (functional) and [UX-AUDIT.md](UX-AUDIT.md)
(design). The headline items:

- Release blocker (resolved): a relocatable Python with the `depth` extra is now
  bundled per platform (`scripts/bundle-python.mjs`), so a shipped build
  reconstructs without a local setup. See [AUDIT.md](AUDIT.md) and
  [BUILD.md](BUILD.md).
- Multi-view color is dropped when DA3's depth resolution differs from the source
  frame (M7); resize instead of dropping.
- Live-depth off WebGPU now runs the fp32 wasm model with COOP/COEP
  multi-threading, but the worker still does not auto-restart after a crash.
- Resolved: the unused TS `core` and `mesh-io` packages are removed from the
  repo, and the test-effort inversion toward them is moot.
- Smaller: viewer point-cloud rebuild (M6), LiveDepthView renders while hidden
  and lacks context-loss handling (L1), preset/backend frame-count mismatch.

### UI/UX and design system (done)

A centralized design system and a precision-optics identity are in place:
`tokens.css` holds every design token, `theme.ts` is the single palette source
the chrome and the Three.js surfaces share, fonts and icons are self-hosted, and
the camera and 3D surfaces carry instrument framing. Accessibility gaps
(focus-visible, tab roles, contrast, reduced motion, status by shape) are closed.
See [DESIGN.md](DESIGN.md); the audit that drove it is [UX-AUDIT.md](UX-AUDIT.md).

## M3: Additional methods

- Pose / SLAM: the `poses.json` seam and the MASt3R stub were removed in the
  overhaul (no backend used them); pose lives with each recipe. See
  [SLAM.md](SLAM.md).
- Object masking for turned-object scans (done: empty-scene difference, ISNet).
- Turntable method (done: the Ciclop over Web Serial, silhouette pose fit and
  visual hull, plus the laser scan).
- Depth cameras (done: OpenNI2 live capture and RGB-D recording imports).
- Not planned: a marker-mat fallback.

## M4: Output and polish

- Mesh cleanup: largest-connected-component filter, decimation.
- Gaussian-splat appearance pass exported next to the mesh.
- Packaging: macOS arm64 build, Linux arm64 AppImage, in-app auto-update via
  electron-updater, and a release gate that starts the bundled engine (all
  done).

## Cross-cutting

- Keep every publishable package independently useful and tested.
- Re-check model-weight licenses at each pinned version.
- No scan method forks the engine; each is a set of backends.
