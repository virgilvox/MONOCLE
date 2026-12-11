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
  an optional downloaded pack, selectable in Advanced.
- **Object sweep.** Same models, object-centric capture with masking.
- **Ciclop laser scan.** `backends/ciclop_laser.py` over the
  `monocle_sidecar/ciclop/` package: laser lines found in the renderer are
  triangulated against calibrated laser planes, unturned by the table's
  angle, and meshed with Poisson. See "Ciclop scanner" below.
- **Turntable.** The Ciclop's turntable mode: fixed camera, exact steps, one
  frame each, through the turned-object path. The step angles are not yet
  used as poses.
- **Marker mat (fallback).** ChArUco/AprilTag pose plus silhouette carving or
  monocular-depth TSDF. Runs anywhere, including low-end hardware.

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

## Inference split (hybrid)

Inference is divided by weight class:

- **Renderer, light path.** Live monocular-depth preview and the interactive
  point-cloud viewport run in the renderer via transformers.js / onnxruntime-web
  on WebGPU, with a WASM+SIMD floor. Zero cross-process copies against the same
  webcam stream. WebGL2 is the guaranteed rendering layer.
- **Sidecar, heavy path.** Multi-view reconstruction (Depth Anything 3 class) and
  TSDF fusion / Poisson meshing run in a Python process on PyTorch MPS plus
  Open3D. The app supervises it and streams progress back.

## App shell

Electron, three processes:

- **main** owns the window, camera permissions, and the `SidecarSupervisor`.
- **preload** exposes a narrow typed `window.api` over `contextBridge`.
- **renderer** is the Vue app.

Security defaults: `contextIsolation` and `sandbox` on, `nodeIntegration` off, a
strict CSP, and a permission allowlist of media, plus Web Serial for the
app's own origin (the Ciclop board). The renderer is cross-origin
isolated (COOP/COEP set on both the packaged `app://` responses and the dev
server), which is safe because everything it loads is local and lets the
live-depth wasm fallback run multi-threaded off WebGPU.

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
