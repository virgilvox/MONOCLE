# Real-time fusion: implementation plan

Status: in progress, December 2026. Owner decision of 2026-12-11 applied.

Research behind it:

- `docs/research/SDF tracking core and patents.md` and its notes in
  `docs/research/notes/SDF tracking core and patents/`: patents, tracking and
  fusion maths, WebGPU measurements on the M1, evaluation data.
- `docs/research/Real time fusion and depth models.md`: the first pass
  (Skanect-class pipelines, libraries, monocular depth models).

## 1. What we are building

One depth-fusion core that every scan mode feeds: a depth camera on a
turntable, a depth camera in the hand, a recording imported from a phone, and
later the webcam with AI depth. It fuses at the sensor's frame rate on the
GPU, shows the surface growing while you scan, keeps every frame, and
rebuilds the final model from those frames after capture.

The core is a new package, `packages/fusion`: a CPU reference in TypeScript
(the oracle for tests and replays) and WebGPU kernels (the live path). The
CPU reference is about 200 times slower than the GPU on the M1 (794 ms
against 4 ms for one 256^3 integrate), which is fine for tests and the
reason the live path is WGSL rather than TypeScript, WASM or Rust.

## 2. Where the pose comes from

The patent check found that markerless real-time tracking against a fused
model is claimed by someone until 2031 to 2035 whichever way it is done:

- KinectFusion's ICP: Microsoft, to 2031-2032.
- Tracking against the TSDF itself: Microsoft US 9,251,590, to 2033, or 2028
  if its 2027 fee goes unpaid; Samsung US 9,892,552, to 2035.

The owner chose "both, markerless opt-in". Poses that need no tracking are
the default, and markerless tracking ships switched off:

| Pose source                                 | Mode                             | Default       | Patent position                      |
| ------------------------------------------- | -------------------------------- | ------------- | ------------------------------------ |
| Motor angle about a calibrated axis         | Depth camera on the Ciclop       | yes           | outside every claim checked          |
| Device poses (ARKit) in the recording       | Stray Scanner import             | yes           | outside: the phone tracked itself    |
| Printed marker mat under the object         | Depth camera in the hand         | yes (phase 4) | outside every claim checked          |
| SDF tracking against the volume             | Depth camera in the hand, no mat | opt-in        | inside US 9,251,590 and US 9,892,552 |
| Open3D RGB-D odometry (today's import path) | Imports without device poses     | opt-in        | close to the ICP claims              |

Known poses also need no loop closure: a motor angle or a marker pose does
not drift. That removes the hardest part of offline refinement for the
default modes.

### Design rules that keep the default path outside the claims

These are engineering rules, enforced in code review and noted where they
live:

1. Default pose sources never estimate a pose from the TSDF, from ICP, or
   from frame-to-frame alignment of depth. Only the motor angle, the device's
   own poses, or the marker mat.
2. SDF tracking runs only when the user turns it on, and the setting says
   what it is.
3. The integrate kernel runs one invocation per voxel over a 3D dispatch,
   never one thread per column sweeping through the z planes (US 8,587,583
   claims the sweep).
4. The preview raycast only draws. Its depth and normals never feed pose
   estimation, relocalisation or loop closure.
5. A colour term, when added, never re-estimates the colour-to-depth
   calibration during a scan (Xrpro US 11,265,526).

This is engineering hygiene from a research pass, not legal advice.

## 3. Architecture

```
 OpenNI2 depth (Astra Pro)       Ciclop (serial)          UVC colour
        |                              |                       |
 sensor helper (Python)          main: serial ports       renderer: getUserMedia
  stdout: wire frames                  |                       |
        |                              |                       |
 utilityProcess "sensor relay" --------+--- angles ----------->|
  - parses frames                                              |
  - records 16-bit PNG + frames.json                           |
  - posts each frame on a MessagePort  ----------------------> fusion worker (renderer)
                                                                - one GPUDevice
                                                                - preprocess, confidence
                                                                - integrate (packed f16)
                                                                - raycast preview -> OffscreenCanvas
                                                                - surface nets on demand
                                                                - SDF tracker (opt-in)
                                                                - later: ORT depth model, same device
 after capture:
 sidecar "rebuild" job: re-fuse every kept frame with final poses
  (uncapped weights), then the existing finishing (Poisson, repair, export)
```

Why this shape (numbers from the WebGPU notes):

- Frames cost 1.0 to 1.5 ms per hop at 614 KB; a utility process posting to
  the worker's port keeps the main process's JS thread off the path.
- A `GPUDevice` cannot cross threads, so everything that touches the volume,
  and later the depth model, lives in one worker.
- `mapAsync` costs about 2.6 ms in Chromium, so per-frame results come back
  one frame late through a ring of three staging buffers, never awaited.
- The whole Gauss-Newton loop of the opt-in tracker stays on the GPU (1.5 to
  4.9 ms a frame); a CPU solve with a readback per iteration costs 62 ms.

Today the sidecar owns the sensor helper and sends 160x120 base64 previews
at 5 Hz (`sensors/live.py`). That path is replaced by the relay; the helper
itself (`sensors/serve.py`, `wire.py`, `openni2.py`, `fake.py`) stays as is.

## 4. The package

`packages/fusion/src`, one responsibility per module:

| Module                                                                  | What it does                                                                     | Status                            |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------- |
| `math/mat4`, `math/se3`                                                 | column-major rigid poses, SE(3) exponential, axis rotations                      | done                              |
| `math/eigen`, `math/normalEquations`                                    | symmetric eigen, packed 6x6 normal equations, Cholesky                           | done                              |
| `camera/intrinsics`, `camera/depthImage`                                | pinholes per pyramid level, metres from raw depth                                | done                              |
| `camera/preprocess`                                                     | bilateral filter, depth-edge removal, pyramid                                    | done, retune to the notes' values |
| `camera/noise`, `camera/normals`                                        | Nguyen axial and lateral noise, normals and incidence                            | done                              |
| `volume/grid`, `volume/tsdfVolume`, `volume/weights`, `volume/sampling` | dense TSDF, noise-weighted integrate, bilinear depth lookup, trilinear sampling  | done                              |
| `mesh/surfaceNets`                                                      | closed, outward-facing mesh from the TSDF                                        | done                              |
| `raycast/raycast`                                                       | shaded preview image                                                             | done                              |
| `pose/turntable`                                                        | pose from motor angle, cylinder crop                                             | done                              |
| `calibrate/planes`, `calibrate/axisFromPlanes`, `calibrate/boardSweep`  | turntable axis from a board turned through motor angles, depth only              | done                              |
| `track/sdfTracker`, `track/motion`, `track/robust`                      | opt-in SDF tracking, 6-DOF or one axis                                           | done on CPU                       |
| `track/gate`                                                            | frame quality: inlier share, normalised residual, conditioning, pose jump        | phase 5                           |
| `session/fusionSession`                                                 | per-frame orchestration over a backend: preprocess, pose, gate, integrate, stats | phase 1                           |
| `gpu/*`                                                                 | WGSL kernels and their host wrappers, same interfaces as the CPU                 | phase 1                           |
| `eval/*`                                                                | ATE without scale, mesh accuracy and completeness                                | phase 6                           |
| `testing/scenes`                                                        | analytic scenes rendered to exact depth                                          | done                              |

## 5. Phases

Each phase ends green on: package tests, desktop tests, protocol tests, the
sidecar fast tier, typecheck by exit code, prettier.

### Phase 0: CPU reference (done)

The modules marked done above, 36 tests. Measured on synthetic scenes:

- A full turntable turn (24 views, poses from motor angles only, cylinder
  crop): mesh mean error under 0.6 mm, worst under 4 mm, 2 mm voxels.
- Axis calibration from a rendered board sweep: within 0.5 degree and 1.5 mm.
- Opt-in SDF tracking: 0.1 to 0.6 mm and under 0.1 degree per frame.

### Phase 1: GPU engine

`packages/fusion/src/gpu`, kernels as WGSL strings beside thin host classes.
Storage and kernels, following the measured choices:

| Kernel                   | Layout and dispatch                                                                                    | Budget on the M1            |
| ------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------- |
| upload + preprocess      | u16 depth in, f32 metres; edge mask; bilateral (tracking only)                                         | under 1 ms                  |
| confidence               | per-pixel noise weight with the incidence cut                                                          | under 0.5 ms                |
| integrate                | one invocation per voxel, 4x4x4 workgroups, distance and weight packed as `pack2x16float` in one u32   | about 2 ms at 256^3         |
| copy to sampling texture | packed buffer to an `r32float` 3D texture, distance only, every few frames                             | to measure                  |
| raycast preview          | hardware trilinear on the texture, step by stored distance                                             | 2 to 2.5 ms                 |
| surface nets             | two passes with atomic append, read back only the mesh                                                 | 12 ms GPU, 24 ms end to end |
| SDF tracker (phase 5)    | rows to seven `vec4` registers, two-pass tree reduction, single-invocation 6x6 solve, pose in a buffer | 1.5 to 4.9 ms               |

Testing: the CPU reference is the oracle. `apps/desktop/scripts/gpu-parity.mjs`
launches the built app hidden (as `bench-webgpu-tsdf.mjs` does), runs each
kernel on the shared synthetic scenes, and compares with the CPU results
within tolerances: integrate voxels within 1e-3 normalised, raycast depth
within half a voxel, mesh vertex counts equal. GitHub's runners have no GPU,
so this runs on the M1 before a release; CI keeps the CPU tests.

Exit: parity passes; 256^3 integrate plus preview under 8 ms a frame.

### Phase 2: sensor relay and recording

- `apps/desktop/src/main/sensorRelay/`: a `utilityProcess` that starts the
  sensor helper (same interpreter resolution as the sidecar), parses the wire
  format (a TypeScript port of `wire.py`), and posts frames to the fusion
  worker's port. One message type per wire kind; frames carry index, device
  time, host time.
- Recording in the relay: every frame to `depth/NNNNN.png` (16-bit mm, deflate
  level 1) plus `depth_frames.json` (index, host time, motor angle if any,
  pose if any). About 0.3 to 0.4 GB a minute.
- The renderer starts and stops the relay through IPC; the sidecar's
  `depthStream` job and its base64 previews are retired.

Exit: fake sensor streams to the worker at 30 fps with no drops for 5 minutes;
the recording reads back bit-exact.

### Phase 3: depth camera on the Ciclop (first user-facing result)

- Calibrate: stand any flat board on the platter; the app turns it from -60 to
  +60 degrees in 15 degree steps, keeping a median of five depth frames per
  stop, and solves the axis (`calibrateFromSweep`). The axis is stored with the
  scanner settings; the result screen shows the fit error and steps-per-degree
  check.
- Scan: step and shoot. At each stop, median of five frames, crop to the
  cylinder above the platter, integrate at `turntablePose(angle)`, update the
  preview. A full turn at 3 degree steps takes about a minute.
- Finish: GPU surface nets for the immediate result; the sidecar rebuild job
  re-fuses every kept frame with uncapped weights for the final model.
- The fake sensor gains a turntable scene with a known, non-symmetric object
  and reports its angle, so the flow is tested end to end without hardware.

Exit: on the fake turntable, the final mesh is within 1 mm mean of the true
surface; on the owner's Astra Pro, a sphere of known diameter scans within
1 mm of its radius.

### Phase 4: marker mat for handheld scans

- A printable mat: ArUco markers round the border of an A4 or Letter sheet,
  the object in the middle, generated as SVG and PDF by the app.
- Detection in the fusion worker: adaptive threshold, quads, marker decode
  against the dictionary, sub-pixel corners; pose by PnP over all detected
  corners with the package's own Gauss-Newton.
- Colour-to-depth calibration of the Astra Pro from plane pairs: the mat seen
  in colour (pose) and in depth (plane) at three or more tilts.
- Frames whose mat pose is poor (few markers, high reprojection error) are
  kept but not fused.

Exit: a handheld orbit of a test object fuses without visible doubling; pose
jitter under 1 mm and 0.2 degree on a still camera.

### Phase 5: markerless, opt-in

- GPU SDF tracker with the notes' validity rules, noise-normalised robust
  weights, the InfiniTAM LM schedule, and the quality gate (`track/gate`).
- Settings: "Markerless tracking (experimental)" off by default, with one line
  on what it does. Same switch gates Open3D odometry for imports without
  device poses.

Exit: ETH3D plant_1 rigid ATE at or under the current odometry's (2.1 mm);
TUM fr3/cabinet tracked end to end.

### Phase 6: evaluation and offline rebuild

- `packages/fusion/src/eval`: ATE with rigid alignment (no scale; the scale
  reported separately), F-score at 2 and 5 mm and Chamfer for meshes.
- `scripts/fetch-eval-data` for TUM fr3/cabinet (507 MB).
- The sidecar `monocle_eval` alignment gains a rigid mode for metric sources.
- The sidecar rebuild job reads the recording and poses, fuses with uncapped
  weights, and hands the mesh to finishing.

### Phase 7: webcam and AI depth on the same core

Per-keyframe metric anchoring of monocular depth, fused by the same engine,
with ORT running in the fusion worker on the shared device. Planned after the
depth camera path is proven.

## 6. Open items needing the owner or hardware

- Astra Pro noise: a flat wall at 0.6, 0.8 and 1.0 m, to refit the noise
  model.
- Astra Pro colour latency against depth, for colour fusion and the mat.
- Minimum range: the Astra Pro needs 0.6 m, so on the Ciclop it sits about
  0.7 m from the platter and a 5 cm object spans about 48 pixels.
- A sphere and a cube of known size, scanned on the Ciclop, as the regression
  ground truth.
