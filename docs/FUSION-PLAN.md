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

The owner first chose "both, markerless opt-in". In 1.3.1 the owner turned
markerless tracking on by default instead: without it a hand-held depth
scan cannot run, and the marker mat that would replace it is not built.
Poses that need no tracking are still used whenever a capture has them, and
the switch still turns markerless tracking off. The patent position below
is unchanged by that choice:

| Pose source                                 | Mode                             | Default       | Patent position                      |
| ------------------------------------------- | -------------------------------- | ------------- | ------------------------------------ |
| Motor angle about a calibrated axis         | Depth camera on the Ciclop       | yes           | outside every claim checked          |
| Device poses (ARKit) in the recording       | Stray Scanner import             | yes           | outside: the phone tracked itself    |
| Printed marker mat under the object         | Depth camera in the hand         | yes (phase 4) | outside every claim checked          |
| SDF tracking against the volume             | Depth camera in the hand, no mat | yes (1.3.1)   | inside US 9,251,590 and US 9,892,552 |
| Open3D RGB-D odometry (today's import path) | Imports without device poses     | yes (1.3.1)   | close to the ICP claims              |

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
  - records 16-bit PNG + frames.jsonl                          |
  - posts each frame on a MessagePort  ----------------------> fusion worker (renderer)
                                                                - one GPUDevice
                                                                - preprocess, confidence
                                                                - integrate (packed f16)
                                                                - raycast preview -> OffscreenCanvas
                                                                - surface nets on demand
                                                                - SDF tracker (opt-in)
                                                                - later: ORT depth model, same device
 after capture:
 rebuild in the fusion worker: re-fuse the kept frames at their poses in a
  volume fitted to the subject (finer voxels, higher weight cap), then the
  sidecar's finishing (Poisson, repair, export)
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

Before phase 2 the sidecar owned the sensor helper and sent 160x120 base64
previews at 5 Hz (`sensors/live.py`). The relay replaced that path, and the
sidecar's stream and depth staging were removed on 2026-12-12; the sidecar
only lists sensors now. The helper (`sensors/serve.py`, `wire.py`,
`openni2.py`, `fake.py`, `replay.py`) is the relay's.

## 4. The package

`packages/fusion/src`, one responsibility per module:

| Module                                                                  | What it does                                                                    | Status                            |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------- |
| `math/mat4`, `math/se3`                                                 | column-major rigid poses, SE(3) exponential, axis rotations                     | done                              |
| `math/eigen`, `math/normalEquations`                                    | symmetric eigen, packed 6x6 normal equations, Cholesky                          | done                              |
| `camera/intrinsics`, `camera/depthImage`, `camera/depthInput`           | pinholes per pyramid level, metres from raw depth, the raw unit and range       | done                              |
| `camera/preprocess`                                                     | bilateral filter, depth-edge removal, pyramid                                   | done, retune to the notes' values |
| `camera/noise`, `camera/normals`                                        | Nguyen axial and lateral noise, normals and incidence                           | done                              |
| `volume/grid`, `volume/tsdfVolume`, `volume/weights`, `volume/sampling` | dense TSDF, noise-weighted integrate, bilinear depth lookup, trilinear sampling | done                              |
| `mesh/surfaceNets`                                                      | closed, outward-facing mesh from the TSDF                                       | done                              |
| `raycast/raycast`                                                       | shaded preview image                                                            | done                              |
| `pose/turntable`                                                        | pose from motor angle, cylinder crop                                            | done                              |
| `calibrate/planes`, `calibrate/axisFromPlanes`, `calibrate/boardSweep`  | turntable axis from a board turned through motor angles, depth only             | done                              |
| `track/sdfTracker`, `track/motion`, `track/robust`                      | opt-in SDF tracking, 6-DOF or one axis (the one-axis turntable refinement too)  | done on CPU                       |
| `track/gate`                                                            | frame quality: inlier share, normalised residual, conditioning, pose jump       | phase 5                           |
| `session/backend`, `session/cpuBackend`, `session/fusionSession`        | one backend interface for both engines; frames placed by their pose source      | done                              |
| `gpu/*` (subpath `@monoclejs/fusion/gpu`)                               | WGSL kernels, the `GpuFusion` engine, the self-test and benchmark               | done                              |
| `eval/*`                                                                | ATE without scale, mesh accuracy and completeness                               | phase 6                           |
| `testing/scenes`, `testing/rigs`                                        | analytic scenes rendered to exact depth; a turntable rig with a known axis      | done                              |

## 5. Phases

Each phase ends green on: package tests, desktop tests, protocol tests, the
sidecar fast tier, typecheck by exit code, prettier.

### Phase 0: CPU reference (done)

The modules marked done above, 36 tests. Measured on synthetic scenes:

- A full turntable turn (24 views, poses from motor angles only, cylinder
  crop): mesh mean error under 0.6 mm, worst under 4 mm, 2 mm voxels.
- Axis calibration from a rendered board sweep: within 0.5 degree and 1.5 mm.
- Opt-in SDF tracking: 0.1 to 0.6 mm and under 0.1 degree per frame.

### Phase 1: GPU engine (done)

`packages/fusion/src/gpu`, kernels as WGSL strings beside one host class,
`GpuFusion`, which implements the same backend interface as the CPU
reference. `FusionSession` drives either backend and resolves each frame's
pose from its source: given with the frame, or the motor angle with the
cylinder crop. No source estimates a pose.

| Kernel          | Layout and dispatch                                                                                 | Measured on the M1, 256^3, 640x480 |
| --------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------- |
| convert         | u16 depth (two per u32) to f32 metres with the range cut                                            | in the integrate figure            |
| edges           | zero pixels on depth steps, as `removeDepthEdges`                                                   | in the integrate figure            |
| crop            | in place, the turntable cylinder, as `cropToCylinder`                                               | in the integrate figure            |
| confidence      | noise weight with the incidence cut, as `pixelConfidence`                                           | in the integrate figure            |
| integrate       | one invocation per voxel, 4x4x4 workgroups, distance and weight as `pack2x16float` in one u32       | 2.5 ms a frame with the above      |
| raycast preview | per pixel, manual trilinear over the packed buffer, steps by stored distance, writes an rgba8 image | 3.8 ms                             |
| surface nets    | cell pass with atomic append, quad pass, read back only the mesh                                    | 16.5 ms end to end, 66k vertices   |
| SDF tracker     | phase 5                                                                                             |                                    |

A live frame (integrate, then preview) takes 5.1 ms submitted and waited
for (p99 6.3 ms) and 4.1 ms a frame back to back, against the 8 ms budget.

The preview samples the packed buffer with manual trilinear interpolation
rather than an `r32float` texture with hardware filtering. It matches the CPU
raycast to 0.1 micrometre and already fits the budget, so the texture copy
stays an option for larger previews rather than a step.

Testing: the CPU reference is the oracle. `runGpuSelfTest(device)` (exported
from the `gpu` subpath, so the app can offer it as a GPU check) runs both
engines through `FusionSession` on two analytic scenarios: a camera orbiting
a still life (poses given), and a fixed camera over a turning platter (motor
angles, crop on). It compares the preprocessed frame, the volume, the mesh
and the preview, and measures the GPU mesh against the true surface.
`apps/desktop/scripts/gpu-parity.mjs` runs it in a bare Electron window (no
app build needed); `--bench` adds the timings above. GitHub's runners have no
GPU, so it runs on the M1 before a release; CI keeps the CPU tests, which
also cover the uniform layouts and the comparison maths.

Measured agreement (limits in `selfTest/checks.ts`): voxels observed by one
side only 2.3e-6 of the observed set, mean distance difference 1.1e-5 and
p99 2.5e-4 (half-float rounding), identical mesh topology with vertices
within 0.07 micrometre. The limits were checked against deliberate bugs: a
half-pixel rounding error in integrate and a flipped triangle winding both
fail the run.

### Phase 2: sensor relay and recording (built; exit check pending a quiet machine)

- `apps/desktop/src/main/sensorRelay/`: the relay is a `utilityProcess`
  (built to `out/main/relay.js`). It starts the sensor helper with the
  sidecar's interpreter, parses the wire format (`wire.ts`, a port of
  `wire.py`), and posts each frame on a MessagePort whose other end the page
  hands to the fusion worker (`workers/fusionWorker.ts`). Main forks the
  process and sets up the channel (`relayHost.ts`) but is not on the frame
  path. `MessagePortMain` cannot transfer an ArrayBuffer, so frames are
  copied by structured clone, about 0.2 ms at 640x480.
- Recording: given a capture session, the relay writes every frame to
  `recording/depth/NNNNNN.png` in the session's frames folder (16-bit mm, Up
  filter, zlib level 1), one line per frame to `recording/frames.jsonl` (file,
  index, host time, device time, and tags such as the turntable angle), and
  the sensor and its intrinsics to `recording/recording.json`. The simulated
  sensor's frames compress to about 330 KB, 0.6 GB a minute. Compression runs on libuv's thread pool: done synchronously it
  held the relay's event loop for 11 ms of each 33 ms frame, the pipe from
  the helper went undrained, and the sensor fell behind.
- The helper writes on its own thread through a one-second queue
  (`sensors/queued_writer.py`), so a reader that pauses briefly costs no
  frames. The simulated sensor keeps a fixed schedule and skips the frames it
  was late for, as a real sensor drops frames nobody read; it renders in
  12 ms instead of 45.
- While it streams, the relay holds a power save blocker, so App Nap cannot
  slow a scan whose window is behind another.
- The renderer starts and stops the relay through IPC (`sensorRelay` in the
  preload API, `useSensorRelay` in the page). A sensor opens for one process,
  so starting the relay stops the sidecar's depth stream and the reverse.
  The sidecar stream retires in phase 3, when depth staging for colour
  captures moves to the relay.

An audit of the relay found lifecycle gaps, fixed in `4382cd2`: a Stop during
a start, a helper whose interpreter cannot spawn, a second take overwriting
the first, an unbounded recorder queue, and a relay outliving its page or the
app's quit.

Exit: `node apps/desktop/scripts/relay-soak.mjs` streams the simulated
sensor through the built app for 5 minutes and checks that frames reach the
page at the sensor's rate with none missed and that the recording reads back
bit for bit. First 5-minute run (2026-12-11, M1, load average 10 to 16 from
other work): 8,988 frames at 30.0 fps, mean latency 11 ms from helper to
page, none lost after the helper, all recorded and read back bit for bit.
The simulated sensor itself skipped 4 frames (0.04%) during stalls of up to
170 ms; on its own at that load it skipped none in 10 s, with or without a
reader. Rerun on an idle machine to close the check.

### Phase 3: depth camera on the Ciclop (built; waiting on the owner's hardware)

Built as "Depth camera on the turntable", a third Ciclop mode. What differs
from the list below:

- The final model is the worker's GPU surface, finished and exported by the
  sidecar's walk recipe through the given-mesh engine
  (`sidecar/monocle_sidecar/pipelines/given_mesh.py`). Frames are not
  recorded during a scan, so there is nothing to re-fuse; an offline rebuild
  from a recording belongs to phase 6.
- The volume is the cylinder over the platform, 1.5 mm voxels, coarsened
  until it fits 256^3. The truncation is four voxels and at least 1 cm.
- The default is 120 stops (3 degrees); 60 and 180 are offered. Calibration
  checks at least five board views, a steps-per-degree scale within 5 % of
  one and an rms within 3 mm before it saves the axis.
- Without WebGPU the worker fuses on the CPU reference, slower but the same
  result; the scan record says which engine ran.
- The slip warning is not built.
- Calibration requires the board's plane to stand within 45 degrees of
  upright, and takes the axis point at the bottom of the board's own run of
  heights (`boardFoot`), so a table below the platter cannot pass for either.

Measured on the simulated turntable (M1, WebGPU, 120 stops): fused surface
within 0.36 mm median and 1.06 mm at the 95th percentile of the true shape,
height within 1 mm. The exit test on the Astra Pro is still to run.

Where the pieces live: `apps/desktop/src/renderer/src/workers/fusionWorker.ts`
and `workers/fusion/turntableHost.ts` (the worker: median of five frames per
stop, fuse, preview, calibrate, mesh), `lib/ciclop/depthTurntable.ts` (the
calibration checks and the scan record), `composables/useCiclopRun.ts`
(`calibrateDepth`, `runDepthTurntable`), `components/ciclop/CiclopDepth.vue`,
and in `components/depth/` the sensor controls the hand-held scan shares
(`DepthCameraControls.vue`) and `DepthFusionPreview.vue`. The relay passes each stop's angle to the sensor
helper, and the simulated sensor's turntable scene
(`sidecar/monocle_sidecar/sensors/fake_turntable.py`) turns its object to it.
`apps/desktop/scripts/depth-turntable-e2e.mjs` runs the whole flow in the
built app and measures the fused surface against the scene's exact shape.

The plan as written:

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
- The pose is the motor angle and nothing else. Refining the angle against
  the volume (the one-axis tracker) estimates a pose from the TSDF, so it sits
  behind the markerless opt-in with the rest of the tracker.
- Slip warning: compare live depth with the preview rendered at the
  commanded angle and warn when the residual rises above the sensor noise.
  It measures slip without estimating a pose; it goes to counsel with the
  rest before it ships.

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
- Colour latency matters here: the mat pose comes from the colour camera, and
  at handheld speed every 10 ms of colour-to-depth offset moves the pose about
  4 mm. Measure it first (open items) and pair frames by timestamp.

Exit: a handheld orbit of a test object fuses without visible doubling; pose
jitter under 1 mm and 0.2 degree on a still camera.

### Phase 5: markerless, opt-in

- GPU SDF tracker with the notes' validity rules, noise-normalised robust
  weights, the InfiniTAM LM schedule, and the quality gate (`track/gate`).
- Settings: "Markerless tracking (experimental)" off by default, with one line
  on what it does. Same switch gates Open3D odometry for imports without
  device poses.

Built on the sidecar side (2026-12-11), ahead of the GPU tracker:

- The Settings switch (Settings, Camera tracking) travels with every
  reconstruct and live request as `markerless`.
- Depth recordings are placed by `rgbd_pose_source` in
  `pipelines/scan_engine.py`: the device's own poses when nearly every frame
  has one (`rgbd/device_poses.py`, no odometry at all), the fragment engine
  when the switch is on, and otherwise a `no-poses` error that names the
  switch. Before this, Stray Scanner imports refined the ARKit poses with
  odometry, which broke rule 1 above.
- `rgbd/fragments.py` is Choi, Zhou and Koltun's robust reconstruction as
  Open3D's reconstruction system runs it: odometry between neighbours at full
  rate, 100-frame fragments with ORB-started loop pairs between keyframes,
  fragments registered and one pose graph with pruning, then every frame fused
  again at its final pose. Two departures, both measured on the rendered
  orbit: neighbouring fragments keep the odometry step (ICP on downsampled
  fragment clouds turned 0.5 mm of error into 8 mm), and loop candidates start
  from the odometry chain's prediction and are refused past 20 degrees or
  20 cm from it (global matching flipped a fragment 180 degrees onto a table
  and wall and still overlapped more than the true pose).
- Results carry pose-source warnings (`tracking-gaps`, `unclosed-loop`,
  `missing-poses`), since a mesh's shape does not show bad poses.

Measured on the whole TUM teddy loop: 445 mm of path error (target under
50 mm), 19 of 24 fragments within 25 mm on their own, 2.6 GB peak memory,
about 37 minutes on a loaded M1. The open problems are degenerate tracking
over a dominant floor and the loop-edge gate, which refuses the true
closures (see HANDOFF, 2026-12-11 later).

Exit: ETH3D plant_1 rigid ATE at or under the current odometry's (2.1 mm);
TUM fr3/cabinet tracked end to end.

GPU tracker and hand-held session built (2026-12-12):

- `gpu/tracker` tracks each frame against the `GpuFusion` volume in one
  submit: pyramid, Levenberg-Marquardt per level, a final scoring pass, the
  grade, and the fuse, with 560 bytes read back. 6.5 ms a frame on the M1
  at 640x480 with a 256^3 volume. Residuals are point-to-SDF distances
  divided by the gradient's length (projective distances overstate slanted
  surfaces), scaled by the sensor's depth noise with a 2 mm floor, Cauchy
  weighted, and skipped where a lookup touches a voxel at the band's clamp.
  A Gaussian motion prior around the prediction keeps unseen motions there.
- A colour term (rule 5 holds: calibration is fixed): each pixel's point is
  warped into the previous frame that tracked and compared by brightness,
  with occlusion checked against that frame's depth. The reference is an
  input frame, never the raycast (rule 4). Grading reads depth residuals
  only.
- `track/handheld`: fuse only frames graded good, keep poor frames' poses,
  lost after 5 failed frames, relocalise from the last pose then from
  keyframes ranked by depth thumbnail, wait 10 good frames before fusing
  again. Volume presets for object, person and room.
- `evaluate/trajectory`: ATE (Horn alignment) and RPE.
- Self-test scenarios: a tabletop orbit (1.7 mm worst) and a textured wall
  the camera slides along, where depth alone drifts without bound and the
  colour term holds 0.04 mm.

Measured live, no loop closure, room preset, ATE in mm (details and
commands in `scripts/public-data/README.md`): ICL-NUIM kt0 9.8 (444 with
depth only: the bare wall slide), kt2 9.1, TUM teddy 19.6, cabinet 14.3,
structure_notexture_far 22.1, long_office 21.6.

What did not work, so it is not tried again: dropping weak eigen-directions
(mixed units, dropped a real constraint), solution remapping in the whitened
basis (real weak constraints sit below a wall's spurious ones), not fusing
low-conditioning frames, a noise floor tied to the voxel (erased the depth
weighting that took teddy from 450 to 23 mm), colour keyframe references
(TUM's colour-to-depth registration error grows with baseline), and an
exposure gain from whole-frame brightness (a change of view reads as a
change of exposure).

In the app (2026-12-12), behind the opt-in switch:

- Setup's "Live depth camera" with Markerless tracking on asks whether the
  scan is of an object, a person or a room (the volume presets; the object
  preset reads depth to 2 m, person 3 m, room 4 m) and fuses as the camera
  moves. With the switch off the panel says to turn it on.
- The fusion worker runs it in `workers/fusion/handheldHost.ts`: the first
  frame's camera is the scan's frame, only the newest frame is tracked (the
  rest are counted as skipped), every frame's pose and grade is logged, and
  the preview is drawn at most 20 times a second. `trackingWatch.ts` turns
  the last 15 grades into the state shown (tracking, finding its place again,
  lost) and one line of advice: move slower, keep the subject in range, show
  more shape.
- Finish saves `depth-handheld.json` (each frame's pose, row-major, camera to
  scan frame, with its grade) and then `fused-mesh.ply`. The sidecar builds
  the model from that surface (`given_records.py` reads either record; a room
  is kept whole, an object or a person is cropped to the scan).
- `sensors/replay.py` plays a recording as the live sensor, and
  `apps/desktop/scripts/depth-handheld-e2e.mjs` drives the built app on it and
  scores the saved poses.
- Colour: a sensor may send each depth frame's registered colour image just
  before it (`COLR` on the helper's wire). The relay pairs the two and
  records the colour beside the depth; the worker decodes it only for frames
  it tracks and adds the colour term. A replay sends its recording's colour;
  OpenNI2 sensors send none yet.
- Coloured meshes: when the stream carries colour the volume keeps a colour
  per voxel (`GpuFusion` with `colour`, 4 bytes a voxel: RGB8 and an 8-bit
  count, as InfiniTAM keeps it). The integrate kernel, still one invocation
  per voxel, averages a frame's pixel into voxels within half the truncation
  of the measured surface, up to 32 views. Surface nets colour each vertex
  from its cell's corners. The GPU self-test fuses the textured wall and
  measures vertex colours against the texture: 0.5 levels in 255 on
  average. The PLY carries the colours to the sidecar, which exports them
  when colour output is on.

Live in the app at the sensor's 30 frames a second, depth and colour: ICL
kt0 8.2 mm (444 with depth alone), kt2 7.7, TUM teddy 15.5
(`scripts/public-data/README.md`).

- Recording: a hand-held scan records its frames into the capture session
  from Start to Finish (the relay's `record` and `endRecording`, while the
  stream goes on). The record names the take and its frame count.
- Rebuild: Finish fuses the recorded frames again (phase 6). Recording did
  not slow tracking: teddy held 28.7 frames a second with every frame
  written.

Left for this phase: colour from the Astra Pro (its colour camera is a UVC
webcam, so the depth-to-colour registration needs checking on the device
first), and the first scan with the owner's Astra Pro.

### Phase 6: evaluation and offline rebuild

- `packages/fusion/src/eval`: ATE with rigid alignment (no scale; the scale
  reported separately), F-score at 2 and 5 mm and Chamfer for meshes.
- `scripts/fetch-eval-data` for TUM fr3/cabinet (507 MB).
- The sidecar `monocle_eval` alignment gains a rigid mode for metric sources.
- The rebuild (built for hand-held scans, 2026-12-12) runs in the fusion
  worker rather than the sidecar: the GPU is there, and Open3D has no Metal
  backend. On Finish the page reads the take's files in batches
  (`sensorRelay.readRecording`, names checked against what the recorder
  writes) and the worker decodes and fuses them (`workers/fusion/
rebuildHost.ts`). Only frames the live scan fused go in, at the poses it
  gave them: a frame just relocalised can sit 140 mm off, and the live scan
  kept those out. The volume is fitted to where the scan looked, the point
  where the middle of each fused view met the surface, less 2 % strays at
  each end, plus a margin for the far side (`rebuildVolume`), at the finest
  voxel 24 million voxels allow, never finer than the preset's floor (1, 2
  or 5 mm). Weights cap at 256 rather than the live 64. The user can skip
  it and keep the live surface; a rebuild that fails keeps it too, and the
  panel says why.
- Measured in the app, replaying at 30 fps: TUM teddy (person preset) 8 mm
  live to 3.2 mm, 2,276 frames in 13 s, with fur, face and shirt folds the
  live surface smooths away; ICL kt2 (room) 20 mm to 13.5 mm in 5 s. Fusing
  teddy with the benchmark's motion-capture poses came out worse than with
  the tracked ones (doubled arms): its capture-to-camera offset, so tracking
  error is not what limits detail on this sequence.
- Pose refinement in the rebuild follows the same line as live tracking.
  Re-fusing with the recorded poses is outside the claims. SDF-2-SDF keyframe
  refinement (the largest published accuracy gain) estimates poses from TSDF
  data and ICP loop edges sit near Microsoft's ICP claims, so both run only
  with the markerless opt-in. The default modes do not need them: a motor
  angle or a mat pose does not drift.

### Phase 7: webcam and AI depth on the same core

Measured first (2026-12-12), on recordings with true depth: TUM teddy, YCB
mustard (an object at under a metre) and ICL kt2. Depth Anything V2 Small and
DA3 Small were run as the app runs them (ONNX, 518x392) and fitted to the
true depth in each model's own space: an affine in disparity for DA2, scale
or an affine in depth for DA3.

| Anchor                               | Median error at object range   | Within 5 % |
| ------------------------------------ | ------------------------------ | ---------- |
| Fitted per frame against the truth   | 36 to 68 mm (8 to 10 % AbsRel) | 35 to 60 % |
| Fitted per frame, a 2x2 grid of fits | 23 to 55 mm                    | 44 to 73 % |
| The previous frame's fit, held       | 71 to 257 mm                   | 9 to 31 %  |
| One fit for the whole sequence       | 80 to 660 mm                   | 7 to 32 %  |

A sensor is an order of magnitude better. DA2 fitted by scale alone fails
(its output is affine disparity, as the research said); DA3 does best as an
affine in depth. The fitted scale moves 4 to 70 % in half a second, so no
anchor can be held between frames.

Then the two uses that matter, on teddy with DA2 anchored per frame to the
truth (the best any anchoring can do):

- The GPU tracker loses 1,044 of 1,170 frames (316 mm ATE on the rest); on
  the sensor's depth at the same 15 fps it tracks at 18.7 mm. Model depth
  cannot drive the SDF tracker, so a live markerless webcam scan on it is
  dropped.
- Fused at the true poses (16 mm voxels, 80 mm truncation, edges masked),
  the bear is a recognisable blob and the floor shreds where views carve
  each other. Frame-by-frame fusion of model depth is not a model of record.

So phase 7 keeps the pose and the anchoring away from model depth, and uses
the GPU core for what it is good at:

1. Poses from sources that do not read model depth: the Ciclop's motor, the
   sidecar's feature tracker with bundle adjustment (`tracking/tracker.py`),
   or DA3's multi-view prediction, whose depth and poses share one scale.
2. Each keyframe's depth fitted against shared geometry (the tracker's
   bundle-adjusted landmarks, `tracking/depth_fit.py`; the Ciclop's platter
   plane), with a 2x2 grid where landmarks allow, edges and low DA3
   confidence masked, truncation sized to two or three times the fit's
   residual.
3. The sidecar writes those keyframes as a recording (depth in millimetres,
   colour, pose, fused flag), and the app fuses them with the rebuild host
   built for hand-held scans, generalised from a hand-held scan to any posed
   recording. The live view during a webcam scan stays the sidecar's
   preview until a pose source runs at frame rate.
4. ORT in the fusion worker is not needed for this: the sidecar already runs
   the models it fits. It comes back if a live pose source at frame rate
   (the marker mat, phase 4) makes per-frame model depth worth fusing live.

Scripts for the measurement are not in the repo; the numbers are what to
beat. The YCB and ICL recordings are in the test data
(`scripts/public-data/README.md`).

## 6. Open items needing the owner or hardware

- Astra Pro noise: a flat wall at 0.6, 0.8 and 1.0 m, to refit the noise
  model.
- Astra Pro colour latency against depth, for colour fusion and the mat.
- Minimum range: the Astra Pro needs 0.6 m, so on the Ciclop it sits about
  0.7 m from the platter and a 5 cm object spans about 48 pixels.
- A sphere and a cube of known size, scanned on the Ciclop, as the regression
  ground truth.
- For counsel: whether an off-by-default tracker is enough, or it should ship
  as a separate download. A toggle reduces inducement exposure but not the
  storage-medium claims or European supply of an essential means, because the
  binary still contains the tracker.
