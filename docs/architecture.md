# Architecture

## Principle

Build the engine once. A scanning method is a set of backends, not a new
codebase. Everything below serves that rule.

## The five-stage engine

Status note: this five-stage engine is the conceptual model, not a literal code
path. Geometry and serialization run in the Python sidecar (see the inference
split), whose backends map onto these stages. A standalone TypeScript
implementation of the model (`@monoclejs/core`, with `@monoclejs/mesh-io` for
serializers) once lived in this repo but was never on the app's scan path and
has been removed. Read this section as the design the sidecar backends follow.

A scan is a stream of frames driven through five stages to a mesh:

```
CAPTURE -> POSE -> GEOMETRY -> FUSION -> MESH/EXPORT
```

Each stage is an interface:

- `PoseEstimator` recovers camera pose (and optionally intrinsics) per frame.
- `GeometryStage` produces per-frame cues: a foreground mask, a depth map, or both.
- `FusionVolume` accumulates posed frames (binary carve, TSDF, point-map merge).
- `Mesher` extracts a mesh from the fused volume.

The engine owns the control flow: it drives frames through the stages, emits
progress and error events, and returns a mesh. Swapping methods means swapping
backends, never editing the engine.

## Scanning methods (backends)

- **Object scan (default).** The `ObjectScanFusion` engine in
  `sidecar/monocle_sidecar/tracking/`: ORB tracking against a triangulated map
  with windowed bundle adjustment, Depth Anything V2 depth fitted per frame,
  and masked Open3D TSDF fusion. The user says what moves: a moving camera
  tracks the whole scene and masks with ISNet; a turned object tracks only
  itself and masks against an empty-scene picture (ISNet if skipped).
  `pipelines/scan_engine.py` makes that choice. Depth Anything 3 multi-view is
  an optional downloaded pack, selectable in Advanced. With a moving camera
  its poses are refined by COLMAP (`sfm/`, below) unless the user turns that
  off; `tracking/da3_refinement.py` runs DA3 again at the refined cameras.
- **Pose refinement and COLMAP.** `sfm/job.py` runs pycolmap (SIFT,
  exhaustive or sequential matching, incremental mapping, the largest
  model kept) in a child process, because pycolmap's OpenMP runtime clashes
  with Open3D's and OpenCV's. `sfm/client.py` starts it, streams its
  progress and cancels it; `sfm/refine.py` turns its answer into poses in
  the caller's frame (a similarity on the camera centres) and decides
  whether the result is good enough to use: enough views placed, enough
  points each, reprojection under 4 px. COLMAP matches colour features
  only, never depth.
- **Photogrammetry.** `backends/photogrammetry.py` picks an engine. Apple
  Object Capture (`photogrammetry/object_capture.py`) runs the Swift helper
  in `apps/desktop/native/objcap`, which speaks JSON lines on stdout, and
  `photogrammetry/textured_export.py` keeps its texture in a GLB and OBJ
  next to the vertex-coloured exports. The COLMAP engine
  (`photogrammetry/colmap_engine.py`) places the photos with `sfm/`, then
  feeds `MultiViewObjectFusion` depth from DA3 posed at COLMAP's cameras, or
  DA2 fitted to COLMAP's sparse points.
- **Depth Anything 3 outputs.** `backends/multiview.py` writes a mesh, a
  point cloud, a COLMAP project, or a Gaussian splat. Splats come from
  DA3 Giant's head (learned) or `outputs/splat.py` (quick: one Gaussian per
  confident pixel, any checkpoint), always with a point GLB preview for the
  viewer.
- **Ciclop laser scan.** `backends/ciclop_laser.py` over the
  `monocle_sidecar/ciclop/` package: laser lines found in the renderer are
  triangulated against calibrated laser planes, unturned by the table's
  angle, and meshed with Poisson. See "Ciclop scanner" below.
- **Turntable.** The Ciclop's turntable mode: fixed camera, exact steps, one
  frame each, and `turntable.json` with the angle of every frame. The
  `TurntableHullFusion` engine (`ciclop/turntable_engine.py`) fits the camera
  pose to the object's silhouettes from those angles (the calibration's
  geometry when there is one), carves a visual hull, and meshes it with
  Poisson. No depth model runs.
- **Depth cameras.** Measured depth, no model: live capture from an OpenNI2
  sensor (the sidecar's `sensors/` package streams it; each captured frame
  stages the depth nearest its grab time), and imports of Stray Scanner, TUM
  and ETH3D recordings. Live fusion takes full-rate depth from the sensor
  relay instead (below). `RgbdScanFusion` (`rgbd/`) tracks and fuses them. See
  [DEPTH-CAMERAS.md](DEPTH-CAMERAS.md).

## Ciclop scanner

The Ciclop is driven from the renderer, so capture timing and the camera stay
in one process:

- `renderer/src/lib/ciclop/`: the Horus serial protocol (`protocol.ts`), a
  board that serializes commands and waits for moves (`board.ts`,
  `lineQueue.ts`), the Web Serial transport (`webSerial.ts`), and a fake
  firmware for tests and the simulated board (`fakeHorus.ts`). Pure helpers:
  laser line finding (`stripe.ts`), stop sequences (`sequence.ts`),
  persisted settings (`settings.ts`), and camera intrinsics (`intrinsics.ts`).
- `stores/ciclop.ts` holds the connection and settings; `useCiclopRun`
  runs a sequence (turntable views, laser steps, calibration sweeps),
  stages its output, and always parks the board.
- `main/serial.ts` grants Web Serial to the app's own origin and answers
  Chromium's port chooser: one likely board is picked, several are offered
  to the user (`serialPorts.ts`).
- The sidecar never touches the hardware. A laser scan arrives as
  `laser_NNNNN.json` files (angle, image size, each laser's line pixels);
  calibration adds `calibration_NNNNN.png`. `ciclopCalibrate` returns the
  calibration JSON, which the app keeps and sends with each laser scan.

## Depth sensor relay

Live fusion needs every depth frame at the sensor's rate, which a JSON-RPC
preview cannot carry. The relay (`main/sensorRelay/`) moves frames from the
sensor helper to the page's fusion worker without the main process's JS
thread on the path:

```
sensor helper (Python) --stdout, wire.py format--> relay (utilityProcess)
  relay --MessagePort--> preload --window message--> page --> fusion worker
```

- `relayHost.ts` (main) forks the relay for each stream and hands one end of
  a `MessageChannelMain` to it and the other to the page. It holds a power
  save blocker while streaming so App Nap cannot slow the sensor's pacing.
- `relayProcess.ts` is the utility process: `relay.ts` runs the helper
  (`helper.ts`), decodes the stream (`wire.ts`), and posts each frame on the
  port. With a capture session it also records every frame (`recorder.ts`,
  `png16.ts`) to `recording/` in the session's frames folder: 16-bit PNGs
  in millimetres, `frames.jsonl`, and `recording.json`. A recording can
  also start and stop while the stream goes on (`record`, `endRecording`,
  asked over the parent port with a reply per id), into `recording-2` and
  on for later takes; a hand-held scan records this way from Start to
  Finish. `recordingRead.ts` reads a take's files back for the page, by
  names the recorder writes and nothing else. PNG decoding is shared with
  the worker (`shared/png16Read.ts`, the inflate passed in).
- The helper writes on its own thread through a one-second queue
  (`sensors/queued_writer.py`), so a reader that pauses briefly costs no
  frames. Frames lost before the relay show as gaps in the sensor's frame
  numbers, which the relay and the worker both count.
- The page uses it through `useSensorRelay` (created once in `App.vue` and
  provided to the components). `workers/fusionWorker.ts` keeps the stream's
  books (`lib/frameStream.ts`) and runs the fusion engine from
  `@monoclejs/fusion`: WebGPU when the adapter allows, the CPU reference
  otherwise. The page calls into it through `lib/fusionClient.ts`; the calls
  and reports are typed in `workers/fusion/protocol.ts`. The worker file only
  routes; two hosts hold the logic with no worker or GPU in them, so they run
  under vitest. `workers/fusion/turntableHost.ts` keeps a median of five
  frames per turntable stop, fuses at the motor angle, calibrates and meshes.
  `workers/fusion/handheldHost.ts` runs a hand-held scan: it tracks only the
  newest frame (frames that arrive while one is tracked replace each other),
  logs every frame's pose, draws the preview at most 20 times a second, and
  reports the tracking state with advice from `trackingWatch.ts` ("move
  slower", "too little shape in view"). `workers/fusion/rebuildHost.ts`
  fuses a finished hand-held scan again from its recorded frames, which the
  page reads and sends in batches (`lib/depth/handheldRebuild.ts`), in a
  volume fitted to the subject. One scan or rebuild runs at a time. The GPU
  engines are made in `engines.ts`, on one device (`gpuDevice.ts`) and one
  preview canvas (`previewCanvas.ts`).
- A sensor may send each depth frame's colour, registered to it, just before
  the frame (`COLR`). The relay attaches it to the frame and records it as
  `color/NNNNNN.jpg`; the hand-held host decodes it (`colourDecode.ts`) for
  the tracker's colour term. A replayed recording sends its colour; OpenNI2
  sensors send none.
- Frame tags (`setTags`) go into the recording and down the helper's stdin as
  JSON lines. The simulated sensor's turntable scene
  (`sensors/fake_turntable.py`) turns its object to the `degrees` tag, so the
  depth turntable scan runs without hardware.
- A sensor opens for one process. The sidecar opens it only to list sensors
  (`depthSensors`, through a short-lived helper), so starting the relay waits
  for a listing in progress to finish.

`apps/desktop/scripts/relay-soak.mjs` streams the simulated sensor through
the built app and checks the rate, losses, and the recording.
`apps/desktop/scripts/depth-turntable-e2e.mjs` runs a whole depth turntable
scan in the built app on a simulated board and sensor, and measures the fused
surface against the scene's exact shape.
`apps/desktop/scripts/depth-handheld-e2e.mjs` runs a hand-held scan in the
built app on a recording played back as the sensor (`sensors/replay.py`,
picked by setting `MONOCLE_REPLAY_DIR` for a development build), and scores
the poses the app tracked live against the recording's ground truth.

### Depth camera on the turntable

The Ciclop's third mode puts a depth camera where its webcam was. The
calibration sweep turns a flat board from -60 to +60 degrees and solves the
turntable axis in the depth camera's frame; the axis is saved with the
scanner settings. A scan steps the turntable, waits for it to settle, and
fuses a median of five frames at each stop at the pose given by the motor
angle (no pose is estimated from depth). The worker's surface is staged as
`fused-mesh.ply` with `depth-turntable.json` (the axis, crop, grid, engine
and each stop's pose); the sidecar finds them (`pipelines/given_mesh.py`)
and runs the walk recipe's finish and export on that surface.

## Inference split (hybrid)

Inference is divided by weight class:

- **Renderer, light path.** Live monocular-depth preview and the interactive
  point-cloud viewport run in the renderer via onnxruntime-web on WebGPU, with a
  WASM+SIMD floor. Zero cross-process copies against the same
  webcam stream. WebGL2 is the guaranteed rendering layer.
- **Sidecar, heavy path.** Multi-view reconstruction (Depth Anything 3 class) and
  TSDF fusion / Poisson meshing run in a Python process on PyTorch MPS plus
  Open3D. The app supervises it and streams progress back.

## App shell

Electron, three processes, plus a utility process while a depth sensor
streams:

- **main** owns the window, camera permissions, the `SidecarSupervisor`, and
  the sensor relay's host.
- **preload** exposes a narrow typed `window.api` over `contextBridge`, and
  passes the relay's frames port on to the page.
- **renderer** is the Vue app.
- **relay** (`out/main/relay.js`) streams a depth sensor to the renderer.

Security defaults: `contextIsolation` and `sandbox` on, `nodeIntegration` off, a
strict CSP, and a permission allowlist of media, plus Web Serial for the
app's own origin (the Ciclop board). The renderer is deliberately not
cross-origin isolated: COOP/COEP would let the live-depth wasm fallback run
multi-threaded, but broke WebGPU in the depth worker on Apple Silicon and the
whole live preview on macOS 12 (see `main/window.ts`).

## Sidecar protocol

`@monoclejs/protocol` defines JSON-RPC 2.0 with Content-Length framing and the
typed method contract (`health`, `listBackends`, `reconstruct`, `prepareMedia`,
`liveReconstruct`, `ciclopCalibrate`, `cancel`) plus `progress`, `log`, and `meshUpdate`
notifications. The supervisor speaks it over the child's stdio. Image payloads
are passed by temp-file path, never inline, to keep the pipe light.
`PROTOCOL_VERSION` (now 2) guards against app/sidecar drift.

The long methods run as jobs (`monocle_sidecar/jobs.py`). The supervisor
names each with a `jobId` and `cancel {jobId}` stops only that one, so ending a
live scan never aborts an import. A failure carries `data.kind` (`no-frames`,
`empty-result`, `missing-component`, ...; see `ErrorKind`), which main forwards
as a `[kind] ` message prefix (`shared/jobs.ts`) and the renderer maps to
guidance without parsing the message text. Reconstruct also takes a `cacheDir`
in the session folder for the stage cache (`monocle_sidecar/pipelines/`).

## Hardware targets

- **Apple Silicon (M1)** is the primary target: WebGPU in the renderer, PyTorch
  MPS in the sidecar. Apple Object Capture is a possible optional macOS engine.
- **Raspberry Pi 5** is a capture and carving node, not a transformer host.
  WebGPU is disabled there, so the renderer runs on WebGL2; heavy multi-view
  reconstruction is off the device unless an NPU hat is present.
