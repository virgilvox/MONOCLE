<p align="center"><img src="docs/logo.png" alt="MONOCLE" width="380"></p>

MONOCLE turns a webcam into a 3D scanner. Point a camera at an object, move
around it (or turn it), and get a coloured 3D model you can print, drop into
a game engine, or view in AR. It also drives a Ciclop turntable scanner and
depth cameras such as the Orbbec Astra. Everything runs on your own
computer; nothing is uploaded.

![MONOCLE showing a finished scan](docs/screenshots/01-preview.png)

## Download

Get the latest installer from
[Releases](https://github.com/virgilvox/MONOCLE/releases/latest):

| Computer                             | File              | Needs               |
| ------------------------------------ | ----------------- | ------------------- |
| Mac with Apple Silicon (M1 or later) | `.dmg`            | macOS 12.3 or later |
| Windows PC                           | `Setup .exe`      | 64-bit Windows      |
| Linux PC                             | `.AppImage`       | x64                 |
| Raspberry Pi and other arm64 Linux   | `-arm64.AppImage` | 64-bit OS           |

The installer has everything the default scans need, models included, so it
works offline. A few heavier models are optional downloads from inside the
app (see [Optional downloads](#optional-downloads)).

## What you can scan with

| You have                                      | You can                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| A webcam or phone-as-webcam                   | Scan objects by walking round them or turning them, shoot photogrammetry, or grab a quick depth relief |
| A bq Ciclop (or clone)                        | Laser scan, turntable scan, Depth Anything or photogrammetry on the turntable                           |
| An Orbbec Astra or other OpenNI2 depth camera | Scan live by hand, or stand it in front of the Ciclop turntable (Mac app for now)                      |
| An iPhone with LiDAR                          | Import a Stray Scanner recording, sized in real units                                                  |

## Example scans

Made by MONOCLE from public test recordings, so they can be checked against
the real shape.

| Depth camera, by hand                                                                              | Webcam with Depth Anything 3                                                                                     |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| ![Teddy bear, depth camera](docs/screenshots/scan-teddy-depth.png)                                 | ![Teddy bear, webcam](docs/screenshots/scan-teddy-webcam.png)                                                    |
| A teddy on a box, walked around with a Kinect for two minutes. 3 mm detail, in colour (TUM RGB-D). | The same walk with the depth thrown away: colour frames only, as a webcam gives. About 6 mm from the true shape. |
| **Depth camera on a turntable**                                                                    | **Webcam on a turntable**                                                                                        |
| ![Mustard bottle, depth camera on a turntable](docs/screenshots/scan-mustard-turntable.png)        | ![Temple model, webcam on a turntable](docs/screenshots/scan-temple-turntable.png)                               |
| A mustard bottle turned in 3 degree steps. Median 1 mm from the reference model (YCB).             | A plaster temple carved from its outline in 47 views, as the Ciclop's turntable mode does (Middlebury).          |

## How to scan

1. On first launch, pick what you scan with. You can change it later from the
   top of the Scan step.
2. Start the camera and press **Start scan**. The panel says what to do next,
   and the bottom of the camera view tells you when you are going too fast or
   the object is out of frame.
3. When enough views are in, press **Finish scan**, then **Build the 3D model**.
4. Look it over in the 3D view and save it in the format you need.

Tips that make the biggest difference:

- **Light it well and evenly.** Dim light means blur, and blur means a rough
  model.
- **Give it texture.** Plain, shiny or see-through objects are hard for every
  method. Matte spray, or a sheet of newspaper under the object, helps.
- **Keep the object still and move the camera all the way round**, slowly,
  each view overlapping the last. Or put the camera on a stand and turn the
  object; MONOCLE asks which you are doing.
- **Camera on its side or upside down?** Turn the image under Camera before
  you scan, so the model comes out upright.
- **Scanning yourself?** Holding the camera at arm's length and turning does
  not work: the camera turns with you, so it only ever sees your front. Sit
  on a swivel chair in front of a camera on a stand and choose **Turn the
  object**, or have someone carry the camera round you.

If a scan comes out poorly, the result says why and what to change.

## Scanning methods

**Object scan** (the default). A webcam and an object. Choose whether you
move the camera or turn the object. When you turn it, MONOCLE first takes a
picture of the empty scene so it can tell the object from the background.
You get a coloured mesh, stood upright, with the table cut away.

**Photogrammetry.** Many overlapping photos of a still object become a
textured model. On a Mac it uses Apple's Object Capture; on Windows and
Linux it uses COLMAP with Depth Anything for depth, and bakes a texture from
your photos. Slower than an Object scan, with the most detailed colour.

**Quick depth snapshot.** One frame becomes a depth relief of the front of
the object. Good for bas-relief prints and quick looks.

**Depth Anything 3, whole scene.** For rooms and scenes rather than single
objects. Besides a mesh it can make a point cloud, a COLMAP project, or a
Gaussian splat (a `.ply` that splat viewers open).

**Ciclop scanner.** Plug the board in by USB and press Connect. Nothing is
flashed; MONOCLE speaks the firmware the board ships with. Five modes:

- _Turntable_: the shape is carved from the object's outline at each exact
  step. No lasers, no calibration.
- _Depth Anything_: the same steps, with depth estimated in each photo, so
  dents and hollows that carving misses come through.
- _Photogrammetry_: the same steps, made into a textured model.
- _Laser scan_: the classic Ciclop method, in real millimetres. Calibrate
  once with the printed chessboard, and scan in a dim room.
- _Depth camera on the turntable_: an Astra in front of the platform, fused
  at each exact angle. Calibrate once with a flat board. Mac app for now.

**Depth cameras.** Measured depth, so the size is real. Scan live with an
Astra (Mac app for Apple Silicon), walking round an object, a person or a
room while the model grows on screen in colour (the Astra Pro's own colour
camera is used). The Depth tab shows what the sensor measures. Or import a
recording from Stray Scanner, TUM or ETH3D on any computer.

## What you get

Every scan saves as:

- **STL** for 3D printing
- **3MF** for colour 3D printing (not on arm64 Linux)
- **GLB** for the web, game engines and most 3D tools
- **OBJ** with its material, and **PLY** with vertex colour
- **USDZ** for AR Quick Look on iPhone and iPad

Photogrammetry scans also come with a textured GLB and OBJ. A webcam scan's
size is an estimate; laser and depth camera scans are measured.

## Optional downloads

From Settings you can add:

- **Depth Anything 3** (about 3 GB). Better camera placement and depth for
  webcam scans with a moving camera. Apple Silicon Macs, x64 Windows and x64
  Linux. Its Base model is Apache 2.0.
- **Depth Anything 3 Large** (1.6 GB). Places cameras better still.
- **Depth Anything 3 Giant** (5.4 GB). Makes Depth Anything 3's own learned
  splats. Needs a graphics card with about 12 GB to spare; a 16 GB Mac runs
  out of memory, and makes a quick splat instead.

Large and Giant are licensed CC BY-NC 4.0: free for non-commercial use only.

## Screenshots

| Capture                                         | 3D preview                                        |
| ----------------------------------------------- | ------------------------------------------------- |
| ![Capture view](docs/screenshots/02-camera.png) | ![3D preview](docs/screenshots/01-preview.png)    |
| ![First launch](docs/screenshots/00-setup.png)  | ![Ciclop scanner](docs/screenshots/04-ciclop.png) |

---

## For developers

### How it works

MONOCLE is an Electron and Vue 3 app with a Python engine, the sidecar,
beside it. The app handles the camera, the live depth preview (onnxruntime
on WebGPU), the Ciclop over Web Serial, and live depth camera fusion on the
GPU. The sidecar does the heavy work over JSON-RPC: depth models, camera
tracking, COLMAP, TSDF fusion with Open3D, cleanup and export. Installers
bundle a relocatable Python with the sidecar installed.

Scans run as cached stages (fuse, finish, export), so building again with
other settings reuses what it can. Quality is measured against ground
truth: `sidecar/monocle_eval` scores the engines on synthetic scenes with
exact depth and poses, and on public RGB-D recordings.

More in [docs/architecture.md](docs/architecture.md),
[docs/DEPTH-CAMERAS.md](docs/DEPTH-CAMERAS.md) and
[docs/FUSION-PLAN.md](docs/FUSION-PLAN.md).

### Repository layout

```
apps/desktop/       Electron + Vue 3 app; supervises the sidecar
  native/objcap/    Swift helper for Apple Object Capture
packages/protocol/  @monoclejs/protocol, the JSON-RPC contract with the sidecar
packages/fusion/    WebGPU depth fusion and tracking for depth cameras
sidecar/            Python engine: depth, tracking, COLMAP, fusion, export
  native/openni2/   OpenNI2 build for the Orbbec Astra on Apple Silicon
  monocle_eval/     evaluation harness (development only)
docs/               architecture, build and release, design, research
```

### Run from source

Needs Node 22.12+, pnpm 10+ and Python 3.12.

```
pnpm install
pnpm build:libs
pnpm --filter @monoclejs/desktop fetch:models   # live preview models

cd sidecar
python3.12 -m venv .venv
.venv/bin/pip install -e '.[walk,dev]'          # what installers ship
.venv/bin/pip install -e '.[multiview]'         # optional: torch and Depth Anything 3
cd ..

pnpm dev:desktop
```

For live depth cameras on a Mac, build OpenNI2 once with
`sidecar/native/openni2/build.sh`. In development the app uses the
sidecar's `.venv`; `MONOCLE_PYTHON` points it at another interpreter.

### Tests

```
pnpm typecheck && pnpm test && pnpm exec prettier --check .
cd sidecar && .venv/bin/python -m pytest -q
```

The sidecar's `walk` tests run the Object scan end to end on synthetic
scenes and fail on a regression. `python -m monocle_eval baseline` writes
the full scoreboard; the committed numbers are in
[docs/baseline/](docs/baseline/README.md).

### Building installers

GitHub Actions builds the installers on a version tag, signed and notarized
when the secrets are set. To build one locally:

```
pnpm --filter @monoclejs/desktop package:bundled   # self-contained installer
```

Signing and the release checks are in [docs/BUILD.md](docs/BUILD.md).
Contribution rules are in [CLAUDE.md](CLAUDE.md).

## Licensing

The code is MIT. Model weights and bundled tools have their own licences:

- Depth Anything V2 Small and Depth Anything 3 Base: Apache 2.0.
- Depth Anything 3 Large and Giant: CC BY-NC 4.0, optional downloads only.
- ISNet, the object mask model: AGPL-3.0, shipped as an unmodified model
  file.
- COLMAP (pycolmap): BSD. xatlas: MIT. OpenNI2: Apache 2.0.

The Ciclop support contains no code from Horus (GPL-2.0). It speaks the
firmware's serial protocol and reimplements the published scanning and
calibration method.

Tracking a depth camera without known camera positions sits close to
existing patents; see [docs/FUSION-PLAN.md](docs/FUSION-PLAN.md), section 2.
