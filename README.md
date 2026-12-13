<p align="center"><img src="docs/logo.png" alt="MONOCLE" width="380"></p>

Webcam-first 3D scanning suite. One ordinary webcam in, a printable mesh out. No
depth sensor, no markers required, everything on-device.

![MONOCLE 3D preview](docs/screenshots/01-preview.png)

The core experience is markerless: point or move a webcam at an object and
MONOCLE recovers geometry using monocular depth (and, for multi-view, a
feed-forward reconstruction model). It captures color, previews the result in a
real 3D viewport, and exports STL for printing plus color formats. There is also
a live depth preview that runs a depth model in the browser in real time.

## Status

Working, actively developed. Signed and notarized installers are published by CI
on a version tag: macOS (Apple Silicon), Windows, and Linux AppImage
(x64 and arm64/Raspberry Pi). The bundled interpreter needs macOS 12.3 or newer:
it ships the OpenBLAS build of numpy/scipy, not the macOS-14-only Accelerate one,
and scipy's libraries (which Open3D loads) are built for 12.3. What is
in place:

- Live in-renderer depth preview (onnxruntime-web on WebGPU, in a Web Worker).
- Single-view monocular depth to a colored mesh (Depth Anything V2, onnxruntime).
- The default Object scan, moving the camera or turning the object (ORB
  tracking against a map + Depth Anything V2 depth + Open3D TSDF fusion, with
  object masks from an empty-scene picture or the ISNet model). Both models
  ship in the installer, so it runs offline.
- A slower, higher-quality multi-view path (Depth Anything 3) offered as an
  optional download in Advanced. The ~3 GB PyTorch + DA3 pack installs on demand
  into app-data, where the platform supports it (Apple Silicon macOS 12.3+, x64
  Windows, x64 Linux). Once it is in, the Large model (1.6 GB, better camera
  placement) is a further optional download, licensed CC BY-NC 4.0 for
  non-commercial use only; the default Base model is Apache 2.0.
- A bq Ciclop laser scanner (or clone) over USB: classic laser scans with
  calibration, turntable scans carved from the object's outline at each
  known angle, or a depth camera facing the turntable, fused on the GPU at
  each known angle.
- Depth cameras: live scans from an Orbbec Astra Pro (OpenNI2, built
  separately for now) and imports of recordings (iPhone LiDAR via Stray
  Scanner, TUM, ETH3D), fused from measured depth with no model.
- Color capture and export to GLB, PLY, OBJ, USDZ and 3MF (for color printing),
  plus STL.
- A guided capture flow, a real 3D viewer, and a supervised Python sidecar.

See [docs/roadmap.md](docs/roadmap.md) for what is validated versus in progress,
and the known issues at the end of that file.

## Screenshots

| Capture                                         | 3D preview                                        |
| ----------------------------------------------- | ------------------------------------------------- |
| ![Capture view](docs/screenshots/02-camera.png) | ![3D preview](docs/screenshots/01-preview.png)    |
| ![First launch](docs/screenshots/00-setup.png)  | ![Ciclop scanner](docs/screenshots/04-ciclop.png) |

## Features

- **Realtime depth preview.** A live depth point cloud from the webcam, rendered
  as a displaced point grid updated per frame with temporal smoothing. WebGL2 is
  the guaranteed floor; WebGPU is used when available. A picker in the preview
  switches the model between Depth Anything V2 (default, fp16 on WebGPU) and
  Depth Anything 3 (fp32). DA2 is the better single-frame preview model; DA3's
  metric depth is converted to disparity so it reads with comparable contrast.
- **Scan presets, with advanced overrides.** One picker maps a benefit-worded
  choice to a capture strategy, backend, quality tier, and color on/off: Quick
  depth snapshot, Object scan (multi-view), and a Synthetic test for checking the
  pipeline. An Advanced disclosure pins the backend, quality, or color without
  leaving the chosen preset.
- **One design system.** Colors, type (IBM Plex and Space Mono), spacing and
  icons come from one set of tokens and a self-hosted icon set, documented in
  [docs/DESIGN.md](docs/DESIGN.md).
- **Color and print-ready export.** Vertex color is captured from the frame. The
  sidecar writes STL, colored PLY, GLB (for the viewer and interchange), OBJ
  with its material, USDZ for AR, and 3MF for color 3D printing (not on arm64
  Linux, which has no lib3mf build).
- **Guided capture.** A HUD shows captured-versus-target frames and gates
  keyframes by sharpness and motion so blurry frames are skipped.
- **A real 3D viewer.** Orbit, zoom, shaded/wireframe/points modes, point-size
  and background controls, and reset view.

## Layout

```
apps/
  desktop/          Electron + Vue 3 app, supervises the sidecar
packages/
  protocol/         @monoclejs/protocol JSON-RPC framing + sidecar contract
configs/
  tsconfig/         shared TypeScript config
sidecar/            Python inference process (depth, fusion, meshing, export)
  monocle_eval/     evaluation harness: synthetic fixtures, metrics, benchmarks
                    (development only, not shipped)
scripts/            model fetch, signed build
docs/               architecture, roadmap, build/release, design, SLAM, screenshots
```

`@monoclejs/protocol` publishes to npm independently. The desktop app is
private.

## Quick start

Prerequisites: Node 22.12+, pnpm 10+, Python 3.11+ (3.12 recommended for the
sidecar extras).

```
pnpm install
pnpm build:libs            # build the libraries (pnpm build builds everything)
pnpm --filter @monoclejs/desktop fetch:models   # live-depth models (needed for the live preview in dev)
pnpm dev:desktop           # launch the app with hot reload
```

The app auto-starts the inference engine. For real reconstruction install the
sidecar extras:

```
cd sidecar
python3 -m venv .venv
.venv/bin/pip install -e '.[walk,dev]'     # what installers ship: the Object scan and Ciclop
.venv/bin/pip install -e '.[multiview]'    # optional: torch and Depth Anything 3
```

The app's supervisor uses a `MONOCLE_PYTHON` override if set. Otherwise a
packaged app prefers its bundled interpreter, then `sidecar/.venv`; in
development `sidecar/.venv` comes first, since it usually has more extras than
the bundle. System Python is the last resort. For a self-contained build that
needs no local Python, `pnpm --filter @monoclejs/desktop bundle:python` bundles a
relocatable interpreter with the sidecar installed; see
[docs/BUILD.md](docs/BUILD.md).

## Scanning

On first launch MONOCLE asks what you scan with (a webcam, a Ciclop scanner,
or a depth camera recording) and how. The Scan step names that choice at the
top, with Change to pick again. Settings and the last camera used are
remembered between launches.

The app has two steps, Scan and Result, and shows one action at a time. Start
the camera, choose what moves, press Start scan, and follow the prompt in the
panel and the guidance at the bottom of the camera view. When enough frames are
in, Finish scan and Build the 3D model. Presets, Advanced overrides, machine
details, and diagnostics live behind the Settings button in the header; the
default needs none of them. Camera, Depth, and 3D switch the viewport.

- **Object scan** (default) asks what will move, per scan:
  - **Move the camera**: keep the object still and carry the camera around it.
    On a machine with a usable GPU this runs Depth Anything 3, which estimates
    poses and depth for all views at once (up to 16 views on Apple Silicon,
    fewer if memory runs short, and the object engine if even that fails; the
    result then says so, and building again retries Depth Anything 3). Its
    views are fused at two pixels of their footprint on the object, so the
    detail Depth Anything 3 resolves is kept. **Refine camera positions**
    (Settings, Tracking; on by default) then has COLMAP match features
    across the 16 views and up to 150 frames between them, and runs Depth
    Anything 3 again at the positions it finds. On the TUM teddy recording
    this cut the mesh's median error against the Kinect geometry from 6.2
    to 3.6 mm and adds about a minute. When the photos have too little
    texture to match, the scan keeps Depth Anything 3's own positions and
    the result says so.
    Otherwise frames are tracked against a map of the whole scene and refined
    by bundle adjustment. ISNet picks out the object in each frame; the object and a
    margin around it are fused (the margin carves away depth errors), and
    whatever falls outside the object's outline in most views is dropped.
  - **Turn the object**: put the camera on a stand and turn the object on a
    turntable or lazy Susan. The scan starts by capturing the empty scene (take
    the object away, press Capture empty scene, put it back); what differs from
    that picture is the object. If the object cannot be moved, Skip uses ISNet
    instead, which is slower and may keep your hand or the turntable top.
    Frames are tracked against a map of the object alone, refined by bundle
    adjustment, and only the object's pixels are fused. Keep your hands out of
    view while turning.

  The depth model is a choice: Automatic (Depth Anything 3 for a moving
  camera when the machine has a GPU for it), Depth Anything V2, or Depth
  Anything 3. A turned object always uses V2.

  Both then crop to the axis the cameras circled, cut away the surface the
  object stood on, and clean the result into a colored mesh, smoothing and
  decimating shape only so the colours stay the ones the camera measured. The
  mesh is stood upright: on the table it stood on when finishing found one,
  else on the circle the cameras made, else on the cameras' horizon (a
  hand-held camera barely rolls). Turntable scans stand on their calibrated
  axis; room scans keep the first camera's frame. Absolute scale is
  monocular (an arbitrary unit), so treat measurements as an estimate. The
  output mesh is not guaranteed watertight. Imported video always runs as a
  moving camera, since it has no empty scene. The first scan of a session
  loads ISNet, which on Apple Silicon compiles for Core ML once (about 35 s).

- **Quick depth snapshot** turns one sharp frame into a colored depth mesh. It is
  a single-view 2.5D surface, not a full 360 model.
- **Photogrammetry** turns many overlapping photos of a still object into a
  model. Move the camera, not the object. Two engines, picked under Settings,
  Photogrammetry (Automatic picks for you):
  - **Apple Object Capture** on a Mac with macOS 12 or later: a textured
    model from the photos alone, through a small Swift helper bundled with
    the app (`apps/desktop/native/objcap`). Up to 200 photos; the result
    keeps the texture in a GLB and an OBJ with its maps, besides the usual
    vertex-coloured files.
  - **COLMAP** on any computer: COLMAP places the cameras from the photos,
    then Depth Anything gives the depth at those cameras and the views are
    fused like an Object scan. Depth Anything 3 (when installed) predicts
    with the cameras COLMAP found; Depth Anything V2 is fitted to COLMAP's
    points instead and comes out coarser. If COLMAP cannot place most of
    the photos, the result says so.
- **Depth Anything 3 (whole scene)** (Settings, Advanced) runs DA3 on every
  frame without the object mask, for scenes rather than objects. Its output
  is a choice: a mesh, a point cloud, a COLMAP project (cameras and points,
  to train a splat elsewhere), or a Gaussian splat. A splat is made two
  ways: **Quick** works with any DA3 size and places one Gaussian per
  confident depth pixel, sized to its footprint, in the standard 3DGS PLY
  any splat viewer opens; **Learned** is DA3 Giant's own splat head. Giant
  is a 5.4 GB non-commercial download and needs about 12 GB of graphics
  memory to spare: on a 16 GB M1 it ran out of memory even on two views,
  in half precision, so Automatic makes a quick splat there. The app's
  viewer shows a splat as its coloured centres.
- **Synthetic test** (Settings, Advanced) produces a known mesh with no camera,
  to verify the pipeline end to end.
- **Ciclop 3D scanner.** Plug in the board by USB and press Connect; the
  scanner's camera is picked under Camera like any other. The panel turns
  the table, tests each laser, and says how the camera is mounted (on its
  side on a stock Ciclop). Three modes:
  - **Turntable**: the lasers stay off, the table turns the object in 24,
    36, or 48 exact steps with a frame at each, and the shape is carved from
    the object's outline in every view at its known angle. No model and no
    calibration needed; the views correct the platform's geometry
    themselves. Hollows a view cannot see into (the inside of a cup) come
    back filled.
  - **Laser scan**: the classic method. At each step the camera sees each
    laser's line on the object, and the line is triangulated against the
    laser's plane. Sizes are in millimetres. Calibrate once from the panel,
    with the printed chessboard (camera, platform, and lasers) or on the
    empty platform (lasers only); until then a stock Ciclop's measurements
    are used and the result says so. Scan in a dim room.
  - **Depth camera on the turntable**: an Orbbec Astra or another OpenNI2
    sensor stands 0.6 to 0.8 m from the platform in place of the webcam.
    Calibrate once with a flat board (a hardback book) standing on the
    platform; the table turns it through nine stops and the turntable's
    axis is worked out from them. A scan then turns the object in 60, 120 or
    180 steps and fuses the measured depth at each known angle, on the GPU
    (or the CPU without WebGPU), with the surface growing in the viewport.
    No model and no camera tracking: the motor angle places every view.

  MONOCLE talks to the Horus firmware the board ships with (0.2, 115200
  baud); nothing is flashed. The turntable mode has scanned on a real Ciclop;
  the laser mode has been checked against a simulated board and synthetic
  scans only, and the depth camera mode against a simulated board and a
  simulated depth sensor (`apps/desktop/scripts/depth-turntable-e2e.mjs`).

- **Depth camera.** Import a Stray Scanner export (iPhone with LiDAR) or a
  TUM or ETH3D RGB-D folder, or scan live with an Orbbec Astra Pro through
  OpenNI2 (built from `sidecar/native/openni2/build.sh`; not bundled yet).
  A live scan needs **Markerless tracking (experimental)** in Settings: say
  whether you are scanning an object, a person or a room, start the depth
  camera, and walk around the subject. The app tracks the camera from the
  depth on the GPU and fuses as you go, showing the surface so far and
  saying when to slow down or show more shape. When the depth comes with a
  colour image registered to it, tracking uses the colour too and the model
  comes out coloured. The scan records its frames, and Finish fuses them
  again in a volume fitted to the subject, a few times finer than the live
  one (a teddy bear scanned as a person: 8 mm live, 3.2 mm rebuilt, in 13 s).
  Measured depth is fused
  directly, so the scale is real. A Stray Scanner recording is placed where
  the phone tracked itself. A recording without camera positions (TUM,
  ETH3D) also needs Markerless tracking, which works out the camera path from
  the depth (odometry with loop closure). The switch is off by default
  because that kind of tracking sits close to existing patents (see
  `docs/FUSION-PLAN.md`, section 2). Live tracking is checked end to end on
  public recordings played back as the sensor
  (`apps/desktop/scripts/depth-handheld-e2e.mjs`), not yet on the Astra.

Then preview in 3D and save. If very little surface fused (dim light, blur, or
a subject that moved, which is what happens when you scan your own head), the
result says so and suggests what to change instead of passing off a scrap as a
scan. STL is the print target; choose PLY or GLB to keep
color, or 3MF for color printing.

## Architecture

Light inference (the live depth preview) runs in the renderer via
onnxruntime-web on WebGPU; heavy inference (multi-view reconstruction, TSDF
fusion, meshing, export) runs in a supervised Python sidecar over JSON-RPC.
A depth sensor streams at full rate through a utility process straight to a
renderer worker, where `packages/fusion` fuses it on the GPU.

The only workspace library the app depends on is `@monoclejs/protocol`, the
JSON-RPC contract it speaks to the sidecar. Detail in
[docs/architecture.md](docs/architecture.md).

## Building and releasing

Installers for macOS (Apple Silicon, signed and notarized), Windows (NSIS), and
Linux (AppImage, x64 + arm64) are built by GitHub Actions on a version tag. Code
signing and the full list of GitHub secrets are documented in
[docs/BUILD.md](docs/BUILD.md). For a local build:

```
pnpm --filter @monoclejs/desktop package          # unsigned installer
pnpm --filter @monoclejs/desktop package:bundled  # self-contained, bundles Python
scripts/build-signed.sh                            # signed (env-driven), see docs/BUILD.md
```

## Development

- `pnpm build` / `pnpm test` / `pnpm typecheck` / `pnpm exec prettier --check .`
  run across the workspace via Turborepo.
- `pnpm --filter @monoclejs/desktop screenshots` regenerates the README shots.
- Reconstruction quality is measured, not eyeballed. From `sidecar/` with the
  walk extra installed:
  - `python -m pytest tests -m walk` runs the default Object scan end to end on
    a synthetic orbit and fails if it regresses (also a CI job).
  - `python -m monocle_eval baseline` renders every synthetic fixture (exact
    depth, poses, and masks) and writes the scoreboard to `sidecar/.eval/`.
    `--engine walk,object,object-bg` compares the shipped engine with the
    Phase 3 object engine; `--reuse-depth` infers Depth Anything V2 once per
    fixture. The committed numbers are in
    [docs/baseline/](docs/baseline/README.md).
  - `python -m monocle_eval bench` times the ONNX models on the CPU and Core ML
    providers; `pnpm --filter @monoclejs/desktop bench:live-depth` times the
    in-app WebGPU path.
  - To score a real capture, start the app with `MONOCLE_KEEP_SESSIONS=1`,
    scan, quit (the kept folder is printed), then run
    `python -m monocle_eval score-capture <folder>/frames`.
- Contribution rules, including no AI attribution in commits, are in
  [CLAUDE.md](CLAUDE.md).

## Licensing

Code is MIT. Model weights carry their own licenses, which differ from the code
and from each other; the sidecar records each backend's weight license and a
commercial-use flag so a shippable build can exclude non-commercial weights.
Depth Anything V2 Small is Apache-2.0. The ISNet object mask model the default
scan bundles is the `onnx-community/ISNet-ONNX` conversion, labelled AGPL-3.0;
it runs as a separate model file, unmodified. Re-check any weight license at
the version you pin.

The Ciclop support contains no code from Horus (GPL-2.0). It speaks the
firmware's serial protocol and reimplements the published scanning and
calibration method.
