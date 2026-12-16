# MONOCLE handoff

State of the project for a fresh session or a new contributor. Pair this with
[architecture.md](architecture.md), [roadmap.md](roadmap.md), and
[BUILD.md](BUILD.md). Read [CLAUDE.md](../CLAUDE.md) first: it is the rulebook
(no emojis-as-icons, no emdashes, no AI-cliche language or design, smart
separation of concerns, tested code, and never credit AI in commits).

## Overhaul in progress (December 2026)

Read [OVERHAUL-PLAN.md](OVERHAUL-PLAN.md) before changing anything. A full code,
math, and UX audit of v1.1.1 plus research on models, depth cameras, Apple
Silicon acceleration, and how other scanners work concluded:

- The default scan assumes the camera moves around a still object, but desktop
  webcam users turn the object. The tracker has no object mask, so a still
  background reads as "no motion" and the table and background are fused in.
- There is no pipeline engine: each backend reimplements frames to mesh, which
  is why the default scan regressed silently twice.
- The UI is the pipeline config, not a Capture, Process, Review, Export flow.
- Thirteen confirmed bugs (table in the plan, section 1), including a mirrored
  snapshot mesh, a linear disparity-to-depth map, and a DA3 pack download that
  fails for everyone on a relative Hugging Face redirect.

The evidence is in `docs/research/` (audit notes with `path:line` citations and
sourced research). Work proceeds in phases on branches named `overhaul/*`:
Phase 0 bug fixes and truth-in-UI, Phase 1 fixtures and metrics, Phase 2 the
stage engine, Phase 3 object-centric reconstruction, Phase 4 the new UX,
Phase 5 acceleration and models, Phase 6 depth cameras. Section 11 of the plan
records the owner's decisions: the user picks per scan whether the camera
moves or the object turns, and AGPL-licensed models are fine (the project is
open source and not sold). Still open: macOS floor, release grouping, printed
ChArUco board.

Two facts verified on this M1 (macOS 12.7.4) that change earlier assumptions:

- onnxruntime 1.19.2 in both `sidecar/.venv` and the bundled interpreter
  reports `CoreMLExecutionProvider`. GPU/Neural Engine depth is available on
  macOS 12 without torch; the sidecar just forced CPU.
- `import cv2` failed in both local interpreters: the locally built
  opencv-contrib linked an OpenBLAS from a deleted miniconda/Homebrew. Rebuild
  local envs from wheels (Phase 0). Release CI builds fresh and is not affected.

### After 1.3.2, on main, not released (2026-12-13 to 16)

- **Ciclop Depth Anything mode** (fifth mode, `ciclop-depth-anything`): the
  turntable photos go through the turned-object DA2 engine with empty-scene
  masks. `runTurntable({ angles: false })` leaves out the angle record, since
  `engine_kind` picks outline carving whenever one exists. The known angles
  are not used as poses yet; passing them in is the obvious next step.
- **Webcam image rotation** (`components/CameraRotation.vue`,
  `capture.cameraRotation`, saved): frames are turned before they are kept.
  The Ciclop keeps its own mounting setting (its calibration depends on it).
  No rotation for the live depth camera: colour and depth would part.
- **README example scans** rendered from the "MONOCLE scans by method"
  gallery models (public TUM, YCB, Middlebury recordings), with sources.
- **Local cleanup**: old agent worktrees, temp sessions, build output and
  scratch files removed. `sidecar/.eval` and the dev OpenNI2 build kept.
- Not yet tried on hardware: Astra colour alignment, the Ciclop Depth
  Anything mode, rotation.

### Release 1.3.2: colour depth scans, NaN exports, audit fixes (2026-12-13)

- **Every export of the owner's hand-held depth scan was NaN.** Quadric
  decimation left one non-finite vertex and the ground placement took the
  minimum over it. Finishing drops non-finite vertices (FINISH_VERSION 6).
- **Markerless stayed off for 1.3.0 users**: their saved settings held the
  old default. Settings are version 2; a version 1 save is read without it.
- **Colour for hand-held Astra scans.** The Astra Pro HD Camera starts with
  the depth stream; its frames go to the fusion worker as VideoFrames and
  pair with depth by read time (`workers/fusion/colourFeed.ts`). Registration
  is nominal (centred crop from the fields of view, no baseline); not yet
  checked on the owner's unit. The rebuild takes the live surface's colour
  by nearest vertex. Turntable depth is still depth only.
- **Depth tab with a depth camera** shows the sensor's depth and the fused
  surface; Camera shows its colour camera.
- **Audit** of each scanner in the built app (Playwright, fake camera,
  simulated board and sensor): Discard and start over for a webcam scan;
  one name for Quick depth snapshot; Settings no longer repeats the method
  list; the depth model list holds depth models only, with plainer V2 names;
  the frame counter stops at its target. Found and not fixed: the simulated
  depth sensor loses tracking at once, so the live hand-held path has no
  end-to-end check without a replay recording.

### Release 1.3.1: nothing to build by hand, texture, Ciclop photogrammetry (2026-12-13)

- **OpenNI2 ships in the Mac app.** `apps/desktop/scripts/build-openni2.mjs`
  runs `sidecar/native/openni2/build.sh` into `resources/openni2` (release
  workflow, macOS only); main passes it as `MONOCLE_OPENNI2_DIR` to the
  sidecar and the sensor relay. build.sh had a latent bug: `$TMPDIR` ends in
  a slash, so the libusb path rewrite never matched and the driver pointed
  into the build machine's temp folder. It now rewrites the recorded path
  and fails if any library links outside the bundle. Checked: the bundled
  runtime loads and finds the Astra Pro. Windows and Linux still have no
  live depth camera; the UI says to import a recording.
- **Giant is a download button** beside Large (`main/da3/extraWeights.ts`,
  pinned revision and sha256); the sidecar loads it from
  `MONOCLE_DA3_GIANT_CKPT`.
- **Turned-object photogrammetry** and a fourth Ciclop mode using it: the
  COLMAP engine masks every photo (photos without an object mask are
  dropped) and fuses the object only; Object Capture gets copies with the
  background painted black.
- **COLMAP photogrammetry bakes a texture** (`photogrammetry/texture_bake.py`:
  xatlas UVs, per-view ray-cast depth for visibility, cos^4 blend). Teddy:
  face and shirt stripes sharp; about 15 s.
- **Markerless tracking is on by default** (owner's call; patent note in
  FUSION-PLAN section 2 still stands).
- **narrow-orbit warning** (`finishing/orbit.py`, FUSE_VERSION 8): every
  camera within 90 degrees of the subject. Found from the owner's own
  1.3.0 scan: a self-scan holding the camera, which turned with the person
  (45 degrees, face only). Teddy's walk-around measures 180.
- README rewritten for makers first, developers after.

### Release 1.3.0: photogrammetry, pose refinement, splats (2026-12-12, night)

Published as v1.3.0 (main at `7ba1d6d`). All four installers built; the Mac
build compiled the Object Capture helper and passed the bundled pycolmap
check. Not yet installed and run from the release build: the first real
scan in the installed app is still to do.

What shipped:

- **COLMAP pose refinement for DA3** (`sidecar/monocle_sidecar/sfm/`,
  `tracking/da3_refinement.py`). On by default for DA3 with a moving camera,
  a toggle in Settings, Tracking. COLMAP maps the 16 DA3 views plus helper
  frames (150 in all) in a child process, a similarity on camera centres
  brings its poses into DA3's frame, and DA3 runs again posed. TUM teddy
  against the Kinect geometry: mesh median error 6.2 to 3.6 mm, p90 23.1 to
  15.8 mm, coverage median 12.2 to 10.6 mm. What made COLMAP work:
  `multiple_models=True` keeping the largest model, no custom init
  thresholds, and the helper frames (16 views alone are too sparse).
  Triangulating at DA3's own poses kept 14 points and is a dead end.
- **Photogrammetry method** (`backends/photogrammetry.py`,
  `photogrammetry/`). Apple Object Capture through the Swift helper
  (`apps/desktop/native/objcap`, built by `scripts/build-objcap.mjs`, macOS
  12 target), keeping its texture in GLB and OBJ; or COLMAP plus DA3 posed at
  COLMAP's cameras, or DA2 fitted to COLMAP's sparse points, on any platform.
  arm64 Linux has no pycolmap wheel, so there it has no engine.
- **Every DA3 output**: mesh, point cloud, COLMAP project, Gaussian splat.
  The quick splat (`outputs/splat.py`) works with any checkpoint (teddy: 80 s,
  262k Gaussians, standard 3DGS PLY that plyfile reads). The learned splat
  needs Giant, which does not fit on the 16 GB M1: fp16 weights alone are
  3.9 GB and two views ran out of memory even at a 0.65 MPS watermark. Do
  not retry Giant here without a new memory strategy (offloading, or
  running the trunk and the gs head separately).

CI on main needed two fixes after the push: the rendered calibration sweeps
in `packages/fusion` got a 30 s timeout (they ran past 5 s on the runner),
and the research notes were run through Prettier.

**Download size.** The Mac zip is 888 MB (1.8 GB unpacked). Measured from
the shipped app:

| Part                                                                              | Unpacked | Zipped |
| --------------------------------------------------------------------------------- | -------- | ------ |
| `app.asar` (renderer, mostly live-depth models and wasm)                          | 346 MB   | 249 MB |
| `Resources/models` (DA2 fp32 for the sidecar, ISNet fp32)                         | 262 MB   | 244 MB |
| Electron framework                                                                | 233 MB   | 90 MB  |
| Python: open3d, cv2, scipy, onnxruntime, numpy, pycolmap                          | 656 MB   | 215 MB |
| Python: open3d's unused extras (dash, plotly, pandas, sklearn, matplotlib, sympy) | 190 MB   | 45 MB  |

Waste worth removing, roughly 250 to 300 MB off the download:

- DA2 Small fp32 ships twice: 94.5 MB in the renderer for the wasm fallback
  and 94 MB in `Resources/models` for the sidecar. One copy, read by both.
- Five onnxruntime-web wasm builds (99 MB): `jsep` (WebGPU) and the plain
  threaded build are the two used; `jspi`, `asyncify`, and a second
  `asyncify` copy that Vite put in `assets/` are not.
- ISNet is fp32 (183 MB); an fp16 export would be about half, if its masks
  hold up (measure against the current masks first).
- open3d's dashboard dependencies can be uninstalled from the bundle after
  install (`bundle-python.mjs`), and `opencv-contrib-python` could become the
  headless build, if nothing imports the GUI parts.

### Hand-held depth scans in the app (2026-12-12, evening)

The GPU tracker now runs live in the app, behind Markerless tracking
(experimental). FUSION-PLAN phase 5, "In the app", has the design.

- Use: Setup, Depth camera, Live depth camera; turn on Markerless tracking in
  Settings; pick object, person or room; Start scan; Finish scan; Build the
  3D model. The surface fuses in the viewport as the camera moves.
- Worker: `workers/fusionWorker.ts` routes to `fusion/turntableHost.ts` or
  `fusion/handheldHost.ts`, one scan at a time. Page side:
  `composables/useHandheldScan.ts`, `components/depth/`.
- Saved: `depth-handheld.json` (poses, row-major camera to scan frame) and
  `fused-mesh.ply`. The sidecar's `pipelines/given_records.py` reads that or
  the turntable record.
- End to end: `node apps/desktop/scripts/depth-handheld-e2e.mjs
RECORDING_DIR --preset room` replays a recording as the sensor
  (`MONOCLE_REPLAY_DIR`, development builds only) and scores the app's poses.
  ICL kt2 5.3 mm, TUM teddy 18.2 mm, at 30 frames a second.
- The old depth-live path (`depthStream` previews, `depthStage` beside
  webcam frames) is removed from the sidecar, the protocol and the app;
  `depthSensors` remains for listing.
- Colour: frames may carry their registered colour (`COLR` on the helper's
  wire, paired in the relay); the worker tracks with it. Replays send it, so
  kt0's bare wall holds live at 8.2 mm. The Astra Pro sends none yet.
- Coloured meshes: with colour in the stream the volume keeps a colour per
  voxel (`GpuFusion` option `colour`) and the mesh, PLY and export carry it.
- Recording and rebuild: a hand-held scan records its frames into the
  session (`recording/` under the session's frames); Finish fuses the fused
  frames again in a volume fitted to the subject (`rebuildVolume`,
  `workers/fusion/rebuildHost.ts`, `lib/depth/handheldRebuild.ts`). Teddy
  8 mm live to 3.2 mm in 13 s; ICL kt2 20 to 13.5 mm in 5 s. "Use the live
  surface" skips it. The e2e checks both.
- Not done: colour from the Astra Pro's UVC camera, a first scan on the
  Astra Pro, loop closure in the rebuild (opt-in only, FUSION-PLAN phase 6).
- Object preset (0.768 m at 3 mm, depth to 2 m) on TUM teddy, depth only:
  15.6 mm ATE, 44 frames lost in one stretch where the camera looked away.
  Relocalising came back 140 mm off and settled within 7 frames; none of
  those frames was fused. So a rebuild must re-fuse only frames marked
  `fused`, never every placed pose.

### Webcam AI depth measured for phase 7 (2026-12-12, evening)

DA2 and DA3 Small, anchored per frame against true depth, still miss by 36
to 68 mm at object range; the GPU tracker loses 89 % of teddy frames on
that depth, and fusing it at true poses gives a blob. FUSION-PLAN phase 7
now holds the numbers and the design that follows: poses from the motor,
the feature tracker or DA3 multi-view, keyframe depth anchored to shared
geometry in the sidecar, written as a recording and fused by the rebuild
host. Also fixed: DA2's wasm fallback model could not load (missing weights
file), and the sidecar's old depth stream is gone.

### Markerless tracker on the GPU (2026-12-12, later)

The opt-in markerless pose source now exists as a GPU tracker plus a
hand-held session (FUSION-PLAN phase 5 has the design and the failed
variants). In the app since the evening entry above.

- Code: `packages/fusion/src/gpu/tracker/`, `gpu/wgsl/track*.ts`,
  `track/handheld/`, `track/outcome.ts`, `evaluate/trajectory.ts`.
- Harness: `node apps/desktop/scripts/track-recording.mjs RECORDING_DIR`
  scores a recording's tracked poses against its truth. The harness bundles
  the source on every run, so do not edit tracker code while a sweep runs.
- Public data: ICL-NUIM living room converts with `convert.py icl` (its
  poses need y flipped: S P S with S = diag(1, -1, 1, 1)).
- Results, live with no loop closure: 9 to 22 mm ATE on six ICL-NUIM and TUM
  sequences, none lost for long. Depth alone slid 444 mm along ICL kt0's bare
  wall; the colour term fixed it.
- GPU self-test (`gpu-parity.mjs`) adds two tracking scenarios; all pass.

Next (done the same day): the rebuild from recorded frames, above.

### Depth camera on the turntable, end to end (2026-12-12)

The GPU fusion core is now on the app's scan path. FUSION-PLAN phase 3 is
built as a third Ciclop mode, "Depth camera on the turntable": the owner's
Astra Pro faces the Ciclop's platform, the turntable turns the object, and
each stop is fused at the motor angle in the page's fusion worker (WebGPU,
or the CPU reference without it), with the surface growing in the viewport.
The sidecar then finishes and exports that surface through the walk recipe
(the given-mesh engine). Details and file map: FUSION-PLAN phase 3, and
architecture.md, "Depth camera on the turntable".

- Calibration: a flat board on the platform, nine stops from -60 to +60
  degrees, axis solved by `calibrateFromSweep`; refused unless at least five
  views were usable, steps per degree are within 5 % and the fit is within
  3 mm. Saved with the scanner settings and tied to the sensor and its image
  size.
- Without hardware: the simulated sensor has a turntable scene (a box with a
  ball on top) that turns to each stop's angle, which the relay now passes
  down the helper's stdin. `localStorage['monocle.depth.simulate'] = '1'`
  shows "Use a simulated depth camera" in a packaged build.
- `apps/desktop/scripts/depth-turntable-e2e.mjs` drives the whole flow in the
  built app and measures the fused surface against the scene's exact shape.
  On the M1 at 120 stops: calibration 7 s, scan 76 s, fused on WebGPU,
  surface error median 0.36 mm and 95th percentile 1.06 mm, height 185.7 mm
  against 185, model built and exported in about a second.
- Two calibration bugs it found, both of which would have hit real hardware:
  the board search could take a table seen from above for the board (it now
  requires an upright plane), and the axis point could land where the
  board's plane meets the table below the platter, which moved the crop
  cylinder down and cut the top off the object (the foot is now the bottom
  of the board's own run of heights, `boardFoot`).
- After a scan the viewport keeps the fused surface until the capture is
  cleared; the board panel hides the lasers and camera mounting in this mode.
- The relay soak now claims the frame port before the app does: the app
  creates its relay at startup and would otherwise take the frames.

Needs the owner's hardware: a scan on the Astra Pro and the Ciclop, and the
plan's exit test (a sphere of known diameter within 1 mm of its radius).
Not built: the slip warning, and an offline re-fuse of a recorded scan
(phase 6).

### Public recordings, pose sources and DA3 (2026-12-11, later)

Every scan mode was run on public recordings (`scripts/public-data/`), and
each failure was traced against ground truth in
[research/Why the public data scans failed.md](research/Why%20the%20public%20data%20scans%20failed.md).
The verdict: the GPU core with known poses works (YCB bottle 1.0 mm), DA3 is
read correctly and works on real captures, and the RGB-D tracker was the real
failure. Measured with `scripts/public-data/track.py` on the whole TUM fr3
teddy loop at full rate: the old keyframe tracker breaks partway round
(ATE 747 mm, a 110 degree jump between frames).

Done in this pass:

- **Pose sources follow FUSION-PLAN section 2.** Stray Scanner recordings are
  fused at the phone's own poses with no odometry (`rgbd/device_poses.py`).
  Recordings without poses need "Markerless tracking (experimental)" in
  Settings, which runs the new fragment engine (`rgbd/fragments.py`,
  `fragment.py`, `fragment_graph.py`, `pair_registration.py`); with it off
  they stop with a `no-poses` error that names the switch. A handheld live
  Astra scan is in the second group until phase 3 and 4 give it a pose.
- **Pose-source warnings** reach the result: `tracking-gaps`,
  `unclosed-loop`, `missing-poses`.
- **DA3**: low-confidence pixels are dropped with DA3's own export rule;
  Large and Giant map to the retrained 1.1 checkpoints; Large is an opt-in,
  verified download under the DA3 pack in Settings, shown with its CC BY-NC
  4.0 licence (its model card says Apache 2.0, the project README says CC
  BY-NC; the app shows the stricter one). The Object scan now takes the size
  too, not only the whole-scene method. This settles R42 for Large.
- **Relay lifecycle fixes** (`4382cd2`) and the public-data script fixes.

**Measured on the whole TUM teddy loop (2339 frames, markerless), not yet
good enough.** The fragment engine places every frame but the path is 445 mm
off (target under 50 mm); 19 of its 24 fragments are within 25 mm on their
own. Fixed on the way, each measured against the truth: Open3D's odometry
reports success on 20 to 148 degree steps where the camera moved 1 to 3
(steps over 10 degrees or 10 cm between frames of a full-rate recording are
now refused, and never reused as the next guess); tracking against a
keyframe instead of the previous frame (244 mm to 50 mm on frames 100 to
199); depth-edge stripping, right for fusion, made tracking 3.4 to 5.5 times
worse; tracking at half resolution is 4.2 times faster at the same error;
loop pairs inside a fragment at chosen gaps halve the odometry runs; pairs of
fragments too far apart to overlap are skipped (all 253 pairs took over two
hours). Peak memory fell from 21.4 GB to 2.6 GB.

Where the camera circles the bear above a flat floor, the floor dominates the
depth and cannot see motion within its own plane, so Open3D's odometry
tracked 20 to 30 percent of the turn (frames 900 to 999: 23 of 101 degrees).
Removing the floor fixed those stretches (26 mm) and broke others (frames 100
to 199: 51 mm became 231 mm). And because the chain can be 100 degrees off
between distant fragments, the loop-edge gate (within 20 degrees and 20 cm of
the chain's prediction) refuses the true closures, which need 40 to 105
degrees and up to 1.8 m; it lets only near-misses through, which bent the
joins.

**Tracking over a floor, researched and measured (2026-12-12).** Scratch
scripts, each over the same four stretches of 100 frames (100, 800, 900,
1400), scored rigidly against the truth:

- _Is the step underconstrained in depth?_ Gelfand et al.'s ICP stability
  measure (the condition number of the 6x6 point-to-plane covariance,
  "Geometrically stable sampling for the ICP algorithm", 3DIM 2003) is about
  14 on both a good stretch (800) and the bad one (900). It does not flag
  the failure, so a stability gate was not built.
- _Is the camera too fast?_ No: 800 and 900 both turn about 1.1 degrees a
  frame.
- _Smaller tracking keyframes?_ 7 cm/7 degrees fixes 900 (165 to 48 mm) and
  hurts 1400 (30 to 39 mm); no setting wins everywhere. Left at 20 cm/15
  degrees.
- _Frame-to-model (KinectFusion style)?_ Open3D's tensor `slam.Model` fails
  on this Mac (`FilterBilateral` not built for the CPU without IPP). The
  app's own geometric SDF tracker (`packages/fusion/src/track/sdfTracker.ts`,
  replayed on the CPU through a scratch esbuild driver) runs off at frame
  938 of the same stretch: matched pixels fell from 36,000 to 540 in four
  frames. Depth alone cannot hold this stretch whichever way it is tracked.
  The literature says the same: depth-only ICP fails on planar scenes, and
  object-scanning pipelines add a photometric term (Choi et al., "A Large
  Dataset of Object Scans", 2016).
- _Image features._ ORB matches with a rigid RANSAC as the odometry start:
  900 went from 188 to 16 mm and 800 from 22 to 13, but 100, 1400 and 1900
  got worse. Choosing per step between odometry from the motion guess and
  from the ORB start, by which result more ORB matches agree with (within
  2 cm), wins on three of four and is level on the fourth, at half
  resolution as the engine runs: 100: 50 to 38 mm, 800: 22 to 13, 900: 188
  to 16, 1400: 19.5 to 20 (280 to 87 mm in all). Choosing by depth fit (ICP
  fitness) instead picked the wrong one on 900. This is now the engine's
  step (`FragmentScanFusion._track`); odometry runs once when the two
  starts are within 2 degrees and 2 cm.
- _Frames 1900 to 1999_ are blind, not mistracked: 1 to 2 percent of pixels
  have depth under 3 m (median reading 5 to 7 m, the camera looks into the
  room). Half the steps fail with any method; they are reported as
  `tracking-gaps` and left to loop closure.

**The whole loop with the vote (2339 frames): 445 mm became 192 mm**, every
frame placed, median relative rotation error 0.53 degrees, 43 minutes under
load. 17 of the 24 fragments are within 15 mm on their own (before: 19 within
25 mm). The error has moved to the joins: of the 11 steps more than 5 degrees
or 50 mm off, 6 are on fragment boundaries (frames 300, 400, 1500, 1700, 1900,
2000), and fragments 1, 2, 15 and 19 (50 to 74 mm) hold the rest. That is
the loop-edge problem below, not tracking.

The ground-up comparison of 2026-12-12 ([research/Ground-up design against
MONOCLE.md](research/Ground-up%20design%20against%20MONOCLE.md), with the
design and methods survey beside it) ranks what to do next.

Next, in order (the comparison's order, section 4):

0. **Fuse solved poses on the GPU core** instead of Open3D's constant-weight
   volume in the sidecar: one fusion core, the owner's GPU request. Then DA3
   with the poses and intrinsics we already know (`inference` takes
   `extrinsics`, `intrinsics`, `use_ray_pose`; we pass none).
1. **Loop edges for markerless scans, by appearance.** Replace the
   prediction gate in `fragment_graph.py`: match the ORB features the
   keyframes already carry across fragments, verify with the 3D RANSAC in
   `pair_registration.py`, refine with coloured ICP, and let the line process
   prune (Choi 2015). FPFH global matching stays for textureless pairs.
   Check each accepted edge against the truth on teddy first; on a
   symmetric object a wrong closure can agree with the rest.
2. **Phase 3**: the Astra on the Ciclop, posed by motor angle.
3. **DA3 measurements and known poses.** Measure the confidence cut against
   TUM teddy (per-pixel error of kept against dropped pixels, and the fused
   surface against the Kinect's). Then pass the motor poses to DA3 on a
   Ciclop webcam scan: the turntable engine only carves hulls today.
4. **Fragment engine speed and the GPU.** Open3D's odometry was 91% of the
   time (profiled). Open3D's tensor odometry is faster but its image filters
   are not built for Apple CPUs, and Open3D has no Metal backend. Next: send
   the placed poses to the app and fuse on the WebGPU engine
   (`packages/fusion`, about 5 ms a frame on the M1) instead of the CPU, then
   the GPU tracker of phase 5. Fragment placement still takes about 20
   minutes under load.
5. **Small known gaps**: a failed odometry step on a fragment boundary still
   gets full weight in the fragment graph; `FusionSession` is not reset when
   the relay restarts; surface nets overflow is silent; the relay stamps
   turntable angles when a frame arrives, not when it was captured.

### Release 1.2.0 and what's left (2026-12-11)

The branch `overhaul/phase-0` (Phases 0 to 3, the Ciclop, depth cameras, and
the full review's fixes) was fast-forwarded into `main` and tagged **v1.2.0**
(`33b8bd7`). All four installer builds passed (macOS arm64, Windows x64, Linux
x64 and arm64) and CI is green on `main` (`608b36a`). The GitHub release is
still a **draft**, with the release notes as its body, until the owner has
tested the app locally. To publish:
`gh release edit v1.2.0 --draft=false`.

Three things happened on the way out:

- Before the first push, git-filter-repo's `--replace-text` rewrote the branch
  history over `main..overhaul/phase-0` to remove the
  owner's home folder path and scratch folder paths (they came from
  `docs/baseline/object-engine-runs.json` and research notes). The harness now
  writes run folders relative (`monocle_eval/report.py`). A local tag,
  `backup/pre-scrub-phase-0`, keeps the old history and must never be pushed.
- GitHub stopped accepting `macos-14` jobs, so the Mac build moved to
  `macos-15`. The wheel-tag gate in `release.yml` still fails any bundled
  wheel built for macOS 13 or later.
- The bare CI sidecar job (no Open3D) caught a test that only runs there
  (`test_fusion_contract.py`); fixed in `608b36a`.

Before tagging: desktop, protocol and the sidecar's fast and walk tiers pass,
typecheck and Prettier are clean, the bundle check (`scripts/check-bundle.py`)
passed on a local bundle with lib3mf added, and the owner's real Ciclop
turntable capture rebuilt the same mesh after the merge (25,112 triangles
against 25,145).

The next direction is set by
[research/Real time fusion and depth models.md](research/Real%20time%20fusion%20and%20depth%20models.md)
(2026-12-11): move the real-time loop into a WebGPU worker in the renderer
(frame-to-model ICP, TSDF, raycast; measured at about 11 ms per frame on the
M1), send depth as binary frames, and keep Python for the offline pass. Its
phases R0 to R6 replace the old Phase 4 to 6 order. Two owner decisions come
first: the KinectFusion tracking patent question, and the Electron version
(43 is the last that runs on macOS 12).

The patent question is settled in
[research/SDF tracking core and patents.md](research/SDF%20tracking%20core%20and%20patents.md)
and the owner's choice: poses come from a known source by default (the
Ciclop's motor angle, a marker mat, ARKit for imports) and SDF tracking is an
opt-in. [FUSION-PLAN.md](FUSION-PLAN.md) is the working plan. Done so far:
the CPU reference and GPU engine in `packages/fusion` (a live frame in 5.1 ms
at 256^3 on the M1, checked against the CPU by `scripts/gpu-parity.mjs`), and
the sensor relay that carries full-rate depth from the helper to a renderer
worker and records it (`main/sensorRelay/`, checked by
`scripts/relay-soak.mjs`). Next is phase 3, the depth camera on the Ciclop.

Left, in order:

1. **Hardware checks (need the owner).** Astra Pro color to depth
   registration uses nominal values (`sensors/registration.py`); one real live
   depth scan confirms it. The laser scan needs a chessboard calibration on the
   real Ciclop; the turntable fit found that Ciclop's axis about 9 degrees off
   vertical, which the calibration will measure.
2. **Real webcam captures.** One "Turn the object" scan plus the three Phase 1
   captures, with `MONOCLE_KEEP_SESSIONS=1`, then `score-capture`. The
   empty-scene mask and the turn gate are tuned on renders and one board
   capture.
3. **Unreachable code.** The two-pass walk-around (`pose/orb_pgo.py`,
   `pose/pose_graph.py`, `pose/loop_closure.py`, the second half of
   `backends/walkaround.py`, about 1,100 lines of tests) runs only when a test
   injects it. Remove it or put it behind a method.
4. **macOS floor is 12.3, not 12.0.** The shipped 1.2.0 bundle's scipy
   libraries are built for macOS 12.3 (`otool -l`, `LC_BUILD_VERSION minos`),
   and `import open3d` loads scipy through scikit-learn, so the engine fails on
   12.0 to 12.2. The wheel-tag gate in `release.yml` cannot see this: wheels
   tagged `macosx_11_0` can carry libraries built for a newer macOS. Add a gate
   that reads every bundled `.so` and `.dylib`'s minimum macOS, then either
   state 12.3 as the floor (README now does) or keep scipy out of the import.
5. **Review leftovers.** R41 (the DA3 pack may install CPU-only torch on
   Windows, unchecked), R42 (DA3 Large and Giant download inside the scan),
   R43's renderer items (progress notes carry no job id), and the review's
   test gaps for Vue components (no component harness yet).
6. **Earlier plan items still open.** ChArUco board, snapshot relief with a
   solid back, the finishing chain after crop and floor removal, Library and
   Review tools, DA3 windows aligned on geometry. See OVERHAUL-PLAN.md.

Open decisions for the owner (plan section 11): whether a printable ChArUco
sheet is part of the product.

### Full review (2026-12-10)

One independent reviewer read the whole app at `ede645a`:
[research/full-review-2026-12-10.md](research/full-review-2026-12-10.md),
4 high, 19 medium, 21 low. All of the high and medium findings are fixed, and
most of the low ones, except R41 and R42 above. R31 (no 3MF from installers)
is fixed by putting lib3mf in the walk extra wherever it has a wheel (every
installer but arm64 Linux). The doc drift in section 6 is corrected, the large
files in section 4 are split, and the test gaps in section 5 have tests except
the Vue components. Two things the review did not catch were found on the way:
`scripts/check-bundle.py` imported scipy, which installers do not ship, so the
release gate would have failed everywhere; and an empty-platform calibration
was trusted as measured by the turntable engine.

### Owner's bug report (2026-12-10)

The owner reported six problems; all are fixed and committed:

- The reconstruct bar showed 100% while the scan was still processing: each
  sidecar stage reported its own 0 to 1. Progress is now one overall ratio
  per job, and the bar never reads 100% until the result is in (`41144dd`).
- A finished scan did not show its result, and a failure jumped back to the
  Scan step with its message out of sight (`4d97e07`).
- A camera plugged in after launch only appeared after a restart. The list
  now follows `devicechange`, and unplugging the running camera stops it
  with a message (`d63fc0a`).
- Settings were lost at every restart, and nothing on first launch said
  what would run. Settings persist through a validating codec, and a
  first-run setup asks what the user scans with and how, with one line on
  the Scan step naming it (`38f96fe`). The depth model for an object scan
  is a user choice: Automatic, V2, or V3 (`dc8fbf3`).
- DA3 failed to reconstruct while DA2 worked: the DA3 pack (installed with
  `pip --target`) came first on the path, and its Open3D 0.20 fuses nothing
  on macOS 12. The pack now goes after the app's own packages and Open3D is
  pinned below 0.20 (`142d7f5`).

### Ciclop scanner (2026-12-10)

The owner has a bq Ciclop (Horus firmware 0.2, a GRBL fork, Logitech C270 on
its side). MONOCLE drives it two ways, chosen in setup:

- **Turntable (no lasers).** The run takes the empty platform, waits for
  the object, then turns 360 degrees in 24, 36, or 48 exact steps with one
  forced frame each, plus `intrinsics.json` and `turntable.json` (the motor
  angle of every frame and the calibration, rewritten after each frame).
  With `turntable.json` present and motion `object`, the sidecar runs
  `ciclop/turntable_engine.py` instead of Depth Anything: object masks from
  the empty platform, the platform geometry corrected so the masks agree
  (`silhouette_fit.py`: turn direction, axis tilt and roll, center; the
  distance stays fixed because outlines cannot tell it), a visual hull at
  1.5 mm that lets a voxel miss one view in twelve, a Poisson surface, and
  each vertex colored from its most frontal view (`hull.py`). No model
  runs; the owner's 24-view scan takes 15 s. The earlier path (Depth
  Anything V2 plus tracking) placed 4 of 24 views on that scan. A hull
  cannot see concavities: a cup comes back filled.
- **Laser scan.** The Horus method: at each step, a laser-off frame and one
  frame per laser; the renderer finds each line (`lib/ciclop/stripe.ts`:
  red channel of on minus off, blurred, a weighted peak per row) and stages
  only the line as `laser_NNNNN.json`. The `ciclop-laser` backend
  (`sidecar/monocle_sidecar/ciclop/`, `backends/ciclop_laser.py`)
  intersects each pixel's ray with the laser plane, undoes the turn, crops
  to the platform cylinder, drops the platform itself, and meshes with
  Poisson. Results are in millimetres; with a real calibration the result
  says the size is measured.
- **Calibration.** Printed pattern (Horus's chessboard sweep, -90 to 90
  degrees: corners give poses, the bottom corner's circle gives the
  platform, lines on the pattern give the laser planes, and the focal length
  is refined when enough views agree) or empty platform (the lasers' lines
  on the bare turntable; camera and platform keep a stock Ciclop's
  numbers). A failure says what to check; a laser that is not a straight
  line keeps its old plane with a warning.

Layers: the board protocol, a serialized command queue, and the Web Serial
transport are in `lib/ciclop/` (tested against `fakeHorus.ts`); main picks
the port (`main/serial.ts`, `serialPorts.ts`: one known USB serial vendor is
chosen without asking, several are offered to the user). The store
(`stores/ciclop.ts`) holds the connection and the persisted settings;
`useCiclopRun` runs sequences and always parks the board. Panels are in
`components/ciclop/`. MONOCLE contains no Horus code (Horus is GPL-2.0): it
speaks the firmware's serial protocol and reimplements the published
method. The firmware on the board is the owner's, unchanged.

Verified: sidecar tests on synthetic scans (a cylinder comes back at its
size; a rendered chessboard sweep gives the focal length within 1%, the
platform within 1.5 mm, and the laser planes within 1 mm across the scan
volume),
the board flow against the fake firmware, and the whole UI with a simulated
board and Chromium's fake camera (`localStorage['monocle.ciclop.simulate'] =
'1'` shows Simulate a board in a packaged build). Not verified, needs the
real scanner:

1. Port pick and the Horus banner on the owner's board (some clones answer
   differently; `protocol.ts::checkBanner`).
2. Turn direction and steps per degree. Pattern calibration measures both
   and warns; check that 90 degrees asked is 90 turned.
3. Stripe thresholds (`SCAN_STRIPE`, `CALIBRATION_STRIPE`) in a dim room,
   and the settle waits in `useCiclopRun` (`MOVE_SETTLE_MS`,
   `LASER_SETTLE_MS`) against the C270's exposure lag.
4. Which side is "left": the firmware's laser 1 is index 0, shown as Left.
5. Turn direction: the turntable fit found the owner's platform turning
   opposite to the stock calibration's `direction` (and its axis leaning 9
   degrees toward the camera). The laser scan uses `direction` as
   calibrated or stock; if a laser scan comes out smeared, check this first.

### Depth cameras: next step (2026-12-10)

The owner has an **Orbbec Astra Pro** plugged into this Mac: the depth
sensor is USB `2bc5:0403` (OpenNI2; Orbbec SDK v2 does not list it) and the
color is a separate UVC webcam, "Astra Pro HD Camera" (`2bc5:0501`), which
macOS lists like any camera. The owner wants classical measured-depth
scanning for it (and Kinect later), and OpenNI2 is acceptable. OpenNI2 has no
Homebrew formula; it has to be built for arm64. Research notes are in
`docs/research/notes/MONOCLE depth cameras/`. Checked locally: OpenCV's
`cv2.kinfu` is nonfree and refuses to start in the pip wheel;
`cv2.rgbd.FastICPOdometry` works (56 ms a frame pair); Open3D 0.19's
`RaycastingScene` renders a model view in about 30 ms, so frame-to-model
tracking is possible without the tensor pipeline.

The plan is [DEPTH-CAMERAS.md](DEPTH-CAMERAS.md). Done: OpenNI2 builds for
Apple Silicon (`sidecar/native/openni2/build.sh`) and `sensors/openni2.py`
reads the Astra Pro's depth at 640x480, 30 fps, with no root. The sensor runs
in a helper process the sidecar starts (`sensors/serve.py`, `feed.py`), and
the app has a "Live depth camera" method whose panel finds the sensor and
previews its depth with range advice (checked with the Astra Pro). Capture
is wired too (DEPTH-CAMERAS.md, step 3): each kept color frame gets the
sensor's depth beside it and the session builds through `RgbdScanFusion`.
Checked on synthetic frames only; the registration has not been checked on
the real sensor.
Recordings import today (Stray Scanner, TUM, ETH3D folders; see "Depth
cameras" below). A live sensor fits the same contract with no new engine:
a capture source writes `frame_*.png`, registered 16-bit `depth_*.png`, and
`rgbd.json` into the session folder, and `RgbdScanFusion` already fuses
that. The first source is the owner's Astra Pro through OpenNI2 in the
sidecar, with color from the renderer's camera paired by time; newer Orbbec
models would use `pyorbbecsdk2`. A turned object on a depth camera needs a depth mask against the
empty scene first (comment in `build_rgbd_engine`). Setup lists the
hardware.

### UI and scan verdict (2026-12-09)

- The user hit "MPS backend out of memory" on a 40-view scan: the app had made
  the standalone DA3 backend the default on a GPU. Now the default is always
  the object scan (`RECOMMENDED_BACKEND` in `lib/capability.ts`), which picks
  DA3 itself for a moving camera. DA3 runs at most 16 views on MPS
  (`models/depth/da3_budget.py`), halves on OOM down to 4, and then
  `tracking/fallback.py` replays the frames into the object engine. A new
  error kind `out-of-memory` carries guidance if all of that fails.
- The UI is two steps with one action at a time. `App.vue` is a shell over
  `useScanSession` (the order of operations), `StageView`, `CapturePanel`,
  `ResultPanel`, `SettingsPanel`, and `AppHeader`. Checked at 1440x900 and
  1280x720 with nothing scrolling. A Playwright probe that walks every state
  lives outside the repo; `scripts/screenshots.mjs` is the in-repo version.
- The finish stage judges the fused mesh (`finishing/verdict.py`): under 5000
  fused triangles is `sparse`, shown in the result with advice. Calibrated on
  a depth-camera plant (187k) against the owner's self-scan (2.2k).
- Audit leftovers closed: `engine_kind` is the one place the final engine is
  chosen (a forced `MONOCLE_FINAL_ENGINE=rgbd` on a webcam folder is now
  refused instead of keying the cache wrong); a DA3 scan waits for the live
  warm-up (`warmup.wait`) so a Core ML compile never overlaps a DA3 pass. The
  RGB-D engine tracks the whole frame, correct for imports (always a moving
  camera); live depth-camera capture of a turned object will need a depth
  mask against the empty scene first (comment in `build_rgbd_engine`).
- The owner's self-scan of their head (dim bar, camera moving, subject
  moving) failed with every engine: ISNet masks ranged from 2% to 41% of the
  frame and two views had none. That is the capture, not a bug. A person
  segmentation model would help head scans; the subject still has to hold
  still and someone else should carry the camera.

### Depth cameras (2026-12-09)

`sidecar/monocle_sidecar/rgbd/` is the classical path: measured depth, no
model. A session folder is an ordinary capture (`frame_*.png`) plus
`depth_*.png` (16-bit mm, registered to color), `rgbd.json`, and optional
`sensor_poses.json` (ARKit). `importers.py` reads TUM / ETH3D folders and
Stray Scanner exports; `media/prepare.py` routes such a folder there, so the
app's Import button takes it. `pipelines/scan_engine.engine_kind` sends every
RGB-D session to `rgbd/scan.py::RgbdScanFusion` (live and final): Open3D's
legacy RGB-D odometry against the last keyframe, a constant-velocity guess,
tracking on depth to 4 m and fusing to 1.5 m. Open3D's tensor SLAM does not
run here (its macOS CPU build lacks the bilateral filter it calls).

Real data with ground truth lives in `sidecar/.eval/real` (git-ignored; see
`monocle_eval/real.py` for the download). Results: ETH3D `plant_1`, 70 frames,
0.56 degrees worst, 2.1 mm path error, 0.26 s a frame, 25 s end to end to an
exported plant mesh; `mannequin_head` loses track at frame 146 of 664 (dark,
blurred, a flat close-up). Point-to-plane ICP against keyframe points
(`refine=True`) gets it to 192 but costs accuracy on clean data, so it is off.
On the same real sequences, from RGB alone: DA3-BASE on 16 frames, plant
0.9 degrees median and 20 mm, mannequin 5.4 degrees and 134 mm; the object
engine on 40 frames, plant 1.0 degrees and 27 mm, mannequin 16 of 40 placed.

### DA3 on the GPU (2026-12-09)

Depth Anything 3 runs on MPS on macOS 12 with torch 2.4.1 and four patches
(`models/mps_compat.py`): `torch.cuda.is_bf16_supported` answers False,
`torch.autocast` is a no-op on MPS, an int base to `**` becomes a float (no
int64 pow before macOS 13.2), and attention runs in query slices so its score
matrix stays bounded. The depth head decodes 2 views at a time on MPS
(`MPS_HEAD_CHUNK`). On 12 views at 504 px: DA3-SMALL 5 s, DA3-BASE 18 s on the
GPU, against 110 s or more on the CPU, with identical output.

`tracking/multiview_object.py::MultiViewObjectFusion` runs DA3 once over up to
16 evenly spread frames and fuses the result like the object engine (ISNet
masks, margin, silhouette check, object scaled to 0.4 m). It is the final
engine for a moving camera when DA3 has a GPU
(`pipelines/scan_engine.final_engine_kind`; `MONOCLE_FINAL_ENGINE` forces
either). Live preview stays on ObjectScanFusion. True-mask results on the
fixtures, F at 5 mm (tracked / after ICP), DA3-BASE, about 23 s each:

| fixture    | DA3         | ObjectScanFusion, DA2 |
| ---------- | ----------- | --------------------- |
| orbit-box  | 0.99 / 1.00 | see object-engine.md  |
| orbit-blob | 0.93 / 0.95 |                       |
| orbit-mug  | 0.90 / 0.92 | 0.64                  |
| orbit-book | 0.54 / 0.99 |                       |

The book's shape is right; its tracked score is an alignment offset. Limits:

- 16 views is the most one pass fits under the memory cap at 504 px (24 runs
  out; 36 crashes in Metal). Longer captures need overlapping windows joined
  on shared views (Sim(3)), then a loop closure.
- Turned objects: with the room still, DA3 places every camera together.
  Blanking the background fixes the poses (1.7 degrees) but the surface stays
  poor (F 0.26). Next to try: give DA3 the object tracker's poses
  (`extrinsics` input) so it only predicts depth.
- DA3 scale is arbitrary (about 2x on BASE); like the tracker, the object's
  median depth is set to 0.4 m. True size still needs a reference.

Research for what comes next is in the session notes summarized here. Speed:
DA3 in keyframe windows for the final mesh; DA3-SMALL given the tracker's
poses for live; fp16 weights; confidence-weighted TSDF; Poisson for a
watertight print. Depth cameras on macOS 12: start with iPhone LiDAR captures
imported from Stray Scanner (no driver, depth PNGs with ARKit poses), then
Orbbec Gemini 335 (`pyorbbecsdk2` has macosx_11_0 wheels; check whether it
needs root) or OAK-D (`depthai`). RealSense needs sudo on macOS 12. Small real
test data with ground truth: ETH3D SLAM `plant_1` (8 MB) and `mannequin_head`
(94 MB), TUM RGB-D `fr1/desk` (344 MB, CC BY 4.0), BOP HOPE val (154 MB plus
88 MB of meshes, CC BY-SA 4.0).

### Phase 0 status (branch `overhaul/phase-0`)

Done, each with tests:

- B1 snapshot depth is now linear in inverse depth; B2 snapshot mesh is a proper
  rotation, not a mirror; B9 dead `loopClosure` param removed (two-pass runs
  only when an estimator is injected in tests).
- B3 DA3 pack follows relative redirects (https only); B7 a dead sidecar stdin
  no longer crashes main.
- B4 live depth cloud color space; B5 live mesh shows vertex colors; B6 the
  live mesh is framed once per session instead of every update; B13 live mesh
  reads keep only the newest for the current session.
- B8 the synthetic test is a one-shot and no longer rewrites settings; B12
  double-click Start cannot open two sessions or orphan a capture timer.
- Copy: no watertight claim, no stale synthetic-preset hint, object scan says
  keep the object still, focus readout is sharp or soft focus.
- Electron: every IPC handler checks the sender frame (`main/ipcGuard.ts`),
  fuses flipped in `scripts/flip-fuses.cjs` (RunAsNode, NODE_OPTIONS, inspect,
  file:// privileges off; ASAR integrity not yet), Reveal only shows saved files.
  Side effect: Playwright cannot attach to a packaged build any more (it needs
  `--inspect`); the screenshot harness drives the unpackaged app and still works.
- Release CI loads cv2 and runs one ORB call from the bundled interpreter.

Deliberately left for Phase 1: the capability readout still says "CPU only",
which is true until Depth Anything V2 is moved to Core ML behind a benchmark.

### Phase 1 status (same branch)

Done. Read [baseline/README.md](baseline/README.md) for the numbers.

- `sidecar/monocle_eval`: synthetic fixtures (exact depth, poses, masks; four
  objects by orbit, turntable, turntable+mask, turntable+board), scoring, a
  Core ML benchmark, and `score-capture` for real captures. Not shipped.
- The tracker now runs ORB at full camera resolution. Orbit fixtures went from
  50% to 100% of frames placed and about 6 to under 1.3 degrees per step.
- CI `sidecar-walk` job runs the default recipe end to end with floors.
- Fixed along the way: colored 3MF never wrote with lib3mf 2.5; the live depth
  worker picked the WebGPU model without checking for an adapter. Live depth
  now shows the real backend and per-frame time.
- Decisions the data made: the Core ML provider (onnxruntime 1.19) slows depth
  down, so "CPU only" stays true and Phase 5 should look at WebGPU or native
  Core ML for depth; ISNet on Core ML is the mask model (BiRefNet-lite is out,
  and the ISNet ONNX on Hugging Face is labeled AGPL, which the owner has
  since accepted); turning the object needs mask plus PnP (Phase 3), a mask
  alone is not enough; apply masks to depth after inference, not to the image.
- Still open: three real webcam captures (needs a person at the camera; run
  the app with `MONOCLE_KEEP_SESSIONS=1`).

### Phase 2 status (same branch)

Mostly done; the remaining gap is listed last. Every step reproduced the
orbit-box Phase 1 numbers exactly (36/36 placed, 0.730 degrees, F 0.150
tracked, 0.607 shape), and the walk tier stayed green.

- `core/project.py`: the one frame lister, intrinsics reader, and 60 degree
  fallback camera (the opt-in pose path used a different guess before).
- `models/depth/da2_onnx.py`: one Depth Anything V2 session per process, shared
  by snapshot, walk, and live; weight lookup tries the HF cache offline first.
  `core/compute.py` picks providers per model role from the Phase 1 numbers.
- `geometry/two_view.py`: the ORB matching and essential-matrix code that
  live, visual odometry, and loop closure each carried.
- `fusion/tsdf_volume.py`: one incremental volume for live and batch.
  `outputs/` holds every writer plus `mesh_export.py` (one quality table, the
  y-up export frame for every fused mesh and the live preview).
- `pipelines/`: content-addressed stage cache. The Object scan runs as fuse,
  finish, export; another quality on the same frames reruns only finish and
  export (44.5 s to 3.5 s on orbit-box). Per-frame depth is cached by pixels,
  so a live scan's depth carries into the Object scan after it. The app passes
  `cacheDir` inside each session's temp root, so the cache dies with it.
- `jobs.py` and `errors.py`, protocol 2: long requests are named jobs with
  per-job cancel (ending live no longer kills an import), and failures carry a
  kind the renderer maps to guidance.
- Removed: the unused `needs_poses` / `poses.json` stage, the identity and
  MASt3R estimators, and the `slam` extra.
- Review fixes from the Phase 1 audit: the live preview no longer starves when
  notes outpace reads; the depth readout reports the backend that really runs;
  a dead sidecar pipe rejects requests instead of hanging; fused meshes export
  y up like the snapshot.
- Not done: the snapshot and DA3 recipes share the model, finish, and export
  modules but do not run on the stage cache yet, and live is still its own loop
  over the same engine rather than the walk recipe on a growing project. Both
  are mechanical next steps; neither blocks Phase 3.

### Phase 3 status (same branch, 2026-12-08)

The engine is built, measured, and in the app for turned objects. Read
[baseline/object-engine.md](baseline/object-engine.md) for the numbers.

- **In the app.** The Object scan's Capture panel asks "Move the camera" or
  "Turn the object" (`MotionChoice.vue`); the choice is fixed per session
  (`sessionMotion` in the capture store) and sent as `motion` on
  `reconstruct` and `liveReconstruct`. Turning the object starts with an
  empty-scene step: five frames staged as `background_NNNNN.png` (session
  `stageFrame` with `kind: 'background'`), whose median is both the keyframe
  gate's reference and the sidecar's mask source. The step can be skipped
  ("Skip, the object stays put"); the sidecar then masks with ISNet and the
  keyframe gate measures whole-frame change, so frames come less often. The gate then measures the
  changed share of the object's region (`lib/frameChange.ts`, a frame every
  6 to 8 degrees of turn) instead of whole-frame change, which kept a mug
  frame only every 25 to 30 degrees. `pipelines/scan_engine.py` runs
  ObjectScanFusion for both: `camera` tracks the scene with ISNet masks,
  `object` tracks the object with background-difference masks, or ISNet
  masks when the empty scene was skipped (the `no-background` error kind is
  gone). Imported media always runs as `camera`. LiveWalkFusion stays only
  as the harness's baseline.
  `tests/test_turntable_scan.py` (walk tier) runs a turntable capture with
  the real model through the backend: the object engine returns the box, the
  shipped engine fails. Not yet tried on a real webcam turntable.

- `sidecar/monocle_sidecar/tracking/`: `ObjectScanFusion` composes a frame
  observer (masked ORB, depth grid), `ObjectTracker` (a descriptor seed, then
  matching the local map by projected position in `guided.py`, PnP,
  relocalization, windowed bundle adjustment in `geometry/bundle.py`),
  `depth_fit.py` (each frame's depth fitted to triangulated points), and
  deferred fusion of only the object's pixels.
- It tracks whatever holds still relative to the object: the object on a
  turntable, the whole scene when the camera moves (`track_on`). The harness
  picks by fixture mode (`monocle_eval/engines.py`); the app will pick by
  capture mode.
- `models/mask/background_diff.py`: masks for a still camera from one
  empty-scene frame, no model and no license question.
- `finishing/`: the walk recipe's finish stage now finds the axis the
  cameras circled, crops to a cylinder around it, and cuts the support
  (plate, board, table) before cleanup. No axis (short arc, hand-held
  wander), no change. `FINISH_VERSION` was raised then (it has been raised since), so cached
  finishes rerun.
- Results: turntables from 0 frames placed to all 36 (mean F tracked 0.83
  exact depth, 0.55 Depth Anything V2); board turntables with empty-scene
  masks 0.99 and 0.44; orbits 0.97 and 0.38. The shipped engine on orbits
  went from 0.31 to 0.61 (exact) and 0.26 to 0.54 (model) from the finish
  stage alone, and from 98% table and wall to 0 to 13%.
- Open: on orbits with model depth the shipped engine now beats the object
  engine (0.54 against 0.38) despite 5 to 10 times the rotation error, so the
  object engine's fusion, not its tracking, is the problem there. See finding
  5 in the write-up.
- `add_frame` on the new engine does not return a mesh (extraction costs about
  0.5 s); call `mesh()` when a preview needs one.
- Next, in order: a real webcam turntable capture (the empty-scene mask and
  the turn gate are measured only on fixtures); finding 5 before the object
  engine takes over orbits; an ISNet mask (AGPL is fine) for moving-camera
  captures and for turntables without an empty scene; then the board recipe
  and the rest of the finishing chain (flat base, scale, orientation,
  validation). Depth Anything V2 is the accuracy limit elsewhere, which is
  Phase 5.

### Finding 5 and ISNet (2026-12-09)

- **Finding 5 solved.** The object engine lost to the shipped engine on Depth
  Anything V2 orbits because it fused only the object's pixels: the
  background near the silhouette is what carves the model's depth errors out
  of the volume. A moving camera now fuses the object plus an 8 grid pixel
  margin (`FUSE_MARGIN_PX`, `tracking/frame.py`), then drops fused surface
  outside the object's masks in most views (`tracking/silhouette.py`).
  Orbits with the model 0.38 to 0.64 (shipped 0.54), exact 0.97 to 0.99,
  0 to 2% off the object. The diagnosis (per-frame depth equal in both
  engines, the finish stage not involved, one setting at a time) is in
  finding 5.
- **ISNet** (`models/mask/isnet_onnx.py`, `models/mask/salient.py`) masks
  moving-camera scans and turntables without an empty scene. It scores with
  the true masks (orbits 0.64, turntables 0.59 with the model) but keeps the
  plate as part of the object (finding 8). Weight lookup for every model is
  in `models/weights.py`; `MONOCLE_ISNET_ONNX` overrides the ISNet file.
- The harness has an `object-isnet` engine; the runs are in
  [baseline/object-engine-isnet-runs.md](baseline/object-engine-isnet-runs.md).
  The full `walk,object,object-bg` table in object-engine-runs.md predates
  this and was not rerun (turntable code paths did not change).
- Every default-recipe walk test now runs ISNet, so CI's `sidecar-walk` job
  downloads it from Hugging Face next to Depth Anything V2.

### Audit after Phase 3 (2026-12-08)

An independent review plus the fixture runs found five problems; all are
fixed with tests.

- A mask provider returning None ("no object in view") meant "no masking":
  the whole room was tracked and fused. It now gives an empty mask, and a
  mask at the wrong size raises.
- The board fixtures relocalized to the board's quarter-turn twin (F 0.00 on
  the mug); fixed by matching the local map by position.
- A frame whose depth could not be measured snapped the depth scale back to
  the shared affine instead of keeping the drift.
- The two-view start reported "tracking" for a frame it had not placed.
- The tracker had no fast tests; `tests/test_object_tracker.py` now drives it
  on a synthetic turntable with no images (start, lost, scale band, drifted
  scale, relocalization threshold, look-alike points). Each test fails with
  its fix reverted.

### Audit after Phase 2 (2026-12-08)

A full review of the branch found 11 issues; all are fixed.

- The serious one: the root `.gitignore` rule `models/` also matched
  `sidecar/monocle_sidecar/models/`, so the Depth Anything V2 loader never
  reached git. A fresh checkout, CI, or a packaged build would have failed to
  import. The package is now re-included and committed, and the suite passes
  from a clean clone. If you add another source folder named `models`, add a
  `!` line for it.
- Live scan races: a stopped job's last mesh update could freeze the next
  scan's preview (notes now carry `jobId`); Stop during the start-up path check
  was lost (main now counts cancels per kind); the live loop could read a
  half-written frame and never retry it (frames are staged under a dot name and
  renamed, and the loop tracks frames by name).
- Live depth fell back to "not installed" when only the WebGPU model file was
  missing, and a wasm fallback stayed single-threaded. Both fixed; the choice
  is in `workers/backendChoice.ts` with tests.
- Smaller: a failed weights download is now typed `missing-model`; the
  exact-depth evaluation no longer needs the model weights; re-rendering a
  shorter fixture clears the old frames; a job leaves the active list before
  its answer goes out.

## What it is

Webcam-first 3D scanning suite. One ordinary webcam in, a printable mesh out. No
depth sensor, no markers required, everything on-device. First launch asks what
the user scans with: a webcam, a Ciclop 3D scanner, or a depth camera
recording. The webcam Object scan asks per scan whether the camera moves or the
object turns, and runs the object engine (Depth Anything depth, masked ORB
tracking with PnP and bundle adjustment, TSDF fusion of the object), or Depth
Anything 3 in one multi-view pass for a moving camera on a GPU. A single sharp
frame gives a quick 2.5D mesh. A Ciclop runs as a turntable for the same AI path
or as a laser scanner measured in millimetres. Depth recordings (Stray Scanner,
TUM, ETH3D) fuse measured depth. Plus a live depth preview, an optional live
mesh, a real 3D viewport, and export to STL/PLY/GLB/OBJ/USDZ/3MF.

## Status

Working and actively developed on Apple Silicon (macOS 12.7.4 / M1). Milestones
M0 through M2, an audit-hardening pass, the design system, the bundled
interpreter, live reconstruction, and the v1.x release line are all on `main`.

Released: **v1.1.1** (latest, tagged 2026-07-23). v1.1.0's installer shipped
from the commit just before the Object-scan repair landed, so its walk-around
always ran the two-pass estimator and real webcam captures died with
"walk-around could not establish a metric scale": the two-pass calibrator only
tries strictly consecutive frame pairs, dense webcam frames rarely clear its
3 px parallax gate, and unlike LiveWalkFusion it never holds the reference
frame to let parallax accumulate. v1.1.1 ships the LiveWalkFusion default
(commit 77174c9) plus the hardening pass described below.

The v1.0.x line fixed three separate ways the
shipped app broke on the macOS 11-13 support floor, each because CI builds on the
macos-14 runner where every wheel imports fine (so the old import-based gate was
blind): live-depth COOP/COEP broke WebGPU device acquisition (v1.0.1); onnxruntime
1.27 needed a macOS-14 libc++ symbol (v1.0.1 pinned `<1.20`); opencv 4.11+/5.0
ship macosx_13 arm64 wheels with an ffmpeg that references a macOS-13 AVFoundation
symbol (v1.0.3 pinned `>=4.10,<4.11`). The cure is a build-host-independent
release gate that scans every bundled wheel's own macOS platform tag and fails if
any required wheel targets macosx_13+ (the torch/DA3 stack is allow-listed since
it is macOS-14+ anyway). It caught v1.0.2 before publish. The gate lives in the
"Verify the bundled interpreter" step of `release.yml`.

Signed and notarized installers publish from CI on a `v*.*.*` tag: macOS `.dmg`
and `.zip` (Apple Silicon), a Windows NSIS installer, and Linux AppImage (x64
and arm64). Intel macOS is not built as of v1.1.1, and the "Intel" installers
on earlier releases never actually worked: electron-builder.yml hardcoded both
mac arches, so the Apple Silicon job emitted x64-named installers carrying an
arm64 Python bundle that cannot execute on an Intel mac, while the real Intel
CI job sat on the macos-13 runner pool, which GitHub retired in December 2025
(v1.1.0's Intel job was cancelled unbuilt; v1.1.1's queued forever). If Intel
is ever wanted for real, `macos-15-intel` exists through August 2027 and the
build needs per-arch `latest-mac.yml` merging on top. As of v1.1.0 **every platform ships the lean `walk` bundle** (DA2 +
Open3D, no torch): the macOS arm64 installer is ~680 MB, down from ~2.6 GB. The
heavy Depth Anything 3 stack (torch + DA3-BASE weights, ~3 GB) is no longer
bundled; the app downloads it on demand into user app-data (see the DA3 pack
below). The macOS bundle runs on macOS 12+: it ships the OpenBLAS build of
numpy/scipy (not the macOS-14-only Accelerate build), verified by a release step.
The mac entitlements enable `disable-library-validation` so the signed interpreter
can dlopen the runtime-installed DA3 pack.

The v1.1.1 hardening pass (four commits on `main`, all verified green):

- Renderer. Raw RPC plumbing no longer reaches the user: `lib/errors.ts`
  unwraps the Electron "Error invoking remote method" wrapper and the RpcError
  prefix and maps reconstruct, media-import, and DA3-install failures to plain
  language. Preset cards show which engine actually runs (a live "Runs:" line
  from `lib/scanEngine.ts`, the same resolution the store dispatches), the Live
  reconstruct toggle names its engine, a live scan keeps the camera on screen,
  and a finished result no longer yanks the user off a tab they picked mid-run.
  A liveReconstruct rejection is caught behind a session token so a late
  rejection from a stopped session cannot tear down a newer one. App.vue was
  split into six composables and the capture store's data tables moved into
  focused lib modules. Progress bars have accessible names and live regions.
- Model downloads. The DA3 pack's weights are pinned to a commit SHA with
  per-file size and sha256, hashed while streaming, and resumed with HTTP
  Range; its install marker (v2) records the hashes so a truncated install
  re-verifies instead of passing an existence check; both pip installs pin
  `depth-anything-3==0.1.1`. Dev `fetch:models` pins a revision and checks size
  and sha256, with no retry. The installer's ONNX models (Depth Anything V2 and
  ISNet) are pinned and hashed by `bundle-python.mjs`, which buffers each file
  whole. The sidecar's own fallback fetch (`models/weights.py`) pins the same
  revisions and does not hash.
- Sidecar. The backend import happens inside the worker thread, so cancel works
  during a heavy first load; liveReconstruct maps Cancelled to -32001 like the
  other handlers; export writers log failures instead of silently dropping
  artifacts; the live and offline match gates are pinned side by side in
  `pose/gates.py` (deliberately different, and now saying so); `params.py`
  turns missing params and inverted near/far windows into named errors.
- Dead weight removed: `@monoclejs/core`, `@monoclejs/mesh-io`, the Changesets
  flow, and the unused `canScan` store export.

Suites grew with the pass: desktop 100 to 152 tests, sidecar 169 to 198.

Runtime-validated on this machine:

- Depth Anything V2 single-view depth to a colored mesh (real ONNX inference).
- Open3D TSDF fusion and the export matrix (STL, colored PLY, GLB, 3MF).
- The Depth Anything V2 walk-around (the default Object scan until
  `ObjectScanFusion` replaced it; now the harness's baseline) fused a real
  capture into a bounded single body. That path is the greedy
  `live.py::LiveWalkFusion` engine: one disparity-to-depth affine calibrated from
  the first placed pair and frozen, each frame tracked against the last placed
  frame, every baseline derived from metric depth (`pose/metric_scale.py`), and
  nothing integrated on a tracking failure. Proven on a real 50-frame capture:
  a 0.867 m single connected body (measured in-memory; see the mm/STL gotcha in
  Environment notes). Still monocular, so absolute scale is arbitrary and a long
  orbit drifts (no loop closure).
- Depth Anything 3 multi-view runs on the M1 GPU on macOS 12 (2026-12-09):
  torch 2.4.1 is the last line with MPS there, and
  `sidecar/monocle_sidecar/models/mps_compat.py` patches the four places DA3
  breaks on it. See "DA3 on the GPU" below.
- Live depth preview (onnxruntime-web WebGPU in a Web Worker), in dev and in a
  packaged-style build via the `app://` scheme. A picker switches between Depth
  Anything V2 (default, the better single-frame model) and Depth Anything 3.
  DA3's metric depth is converted to capped disparity so it reads with contrast
  comparable to DA2 rather than a flat linear ramp.
- A relocatable bundled interpreter answers the health handshake over JSON-RPC.

Two packaged-build live-depth bugs were fixed this pass: under the `app://`
scheme a missing file rejects rather than returning 404, so the worker only
fetches a model's external-data sibling when the config declares one (the DA2
fp32 wasm fallback has none); and `package`/`package:bundled` now run
`fetch:models`, so a locally built installer no longer ships an empty models
directory. The UI also gained engine-failure recovery on the primary surface, a
WebGL-unavailable fallback in the viewer, elapsed/ETA on long reconstructions,
and keyboard/aria wiring on the tabs, camera select, and viewer.

Done since the early milestones: the design system and optics identity (now a
mesh mark, MONO/CLE wordmark, light optical-blue accent; see DESIGN.md), the
bundled interpreter, a depth-model picker with DA3 sizes, and most of the ranked
audit fixes. See Known issues below for what remains.

## Run it

Prerequisites: Node 22.12+, pnpm 10+, Python 3.11+ (3.12 for the sidecar extras).

```
pnpm install
pnpm build
pnpm --filter @monoclejs/desktop fetch:models   # live-depth model (needed for the live preview in dev)
pnpm dev:desktop
```

Sidecar (for real reconstruction):

```
cd sidecar
python3.12 -m venv .venv
.venv/bin/pip install -e '.[depth]'        # onnxruntime monocular depth
.venv/bin/pip install -e '.[reconstruct]'  # torch + Open3D fusion
.venv/bin/pip install -e '.[multiview]'    # Depth Anything 3 runtime deps
.venv/bin/pip install depth-anything-3 --no-deps   # DA3 itself, see note below
```

The app's supervisor prefers `sidecar/.venv` automatically and auto-starts the
engine on launch.

## Architecture

Monorepo (pnpm workspaces + Turborepo), scope `@monoclejs`.

```
apps/desktop/      Electron (main/preload/renderer) + Vue 3 app
packages/protocol/ JSON-RPC framing + the sidecar contract
packages/fusion/   TSDF fusion core: CPU reference and WebGPU kernels
sidecar/           Python inference: depth, fusion, meshing, export
scripts/           signed build; (screenshots + model fetch live under apps/desktop)
docs/              architecture, roadmap, build, screenshots, this handoff
```

The app depends on two workspace libraries: `@monoclejs/protocol` and
`@monoclejs/fusion` (the TSDF core: a CPU reference in TypeScript and the
WebGPU engine, see [FUSION-PLAN.md](FUSION-PLAN.md)). Scan recipes, offline
pose estimation, meshing finish and export run in the sidecar. The unused `core` and `mesh-io`
libraries (a TypeScript five-stage engine and mesh serializers that were never
on the app's scan path) have been removed from the repo. The app's typed event
`Emitter` is a local module at `apps/desktop/src/main/emitter.ts`. The desktop
app versions via git tags; there is no Changesets flow.

Inference is hybrid: light path (live depth preview) runs in the renderer via
onnxruntime-web on WebGPU with a WebGL2 floor; heavy path (multi-view, fusion,
meshing, export) runs in a supervised Python sidecar over JSON-RPC (Content-Length
framing). The app owns the sidecar lifecycle: spawn, health handshake, restart
with backoff, kill on quit, reconstruct timeout, cancel.

## Backends

Declared in `sidecar/monocle_sidecar/models.toml`. The first-run setup (or
Change on the Scan step) picks the method and, for an Object scan, the depth
model; Settings has a backend picker under Advanced:

- `synthetic` - writes a known sphere, no camera or model. The pipeline smoke
  test, run from Settings.
- `depth-anything-v2-small` - Apache-2.0, `depth` extra. Single-view depth mesh
  (the quick snapshot).
- `depth-anything-v2-walk` - the DEFAULT, the Object scan
  (`RECOMMENDED_BACKEND` in `lib/capability.ts`). `backends/walkaround.py` runs
  the cached walk recipe (`pipelines/walk.py`: fuse, finish, export), and
  `pipelines/scan_engine.py::engine_kind` picks the engine in one place: the
  RGB-D engine for a depth recording, DA3 multi-view for a moving camera when
  DA3 runs on a GPU (or when the user chose V3), otherwise the object engine
  (`tracking/object_fusion.py::ObjectScanFusion`). A turned object always
  runs the object engine. The request carries `motion` (`camera` or
  `object`) and `depthModel` (`auto`, `da2`, `da3`). An opt-in
  `_reconstruct_two_pass` (loop-closed `pose/orb_pgo.py`) is reached only when
  a test injects an estimator; it regressed on real captures. Needs the
  `depth` extra plus Open3D.
- `depth-anything-3` - the standalone multi-view backend, in the Settings
  picker; the Object scan reaches DA3 through the engine choice above
  instead. Requires the on-demand DA3 pack (below) or a dev venv with torch.
  Checkpoint size (base/large/giant) picks the model; base is Apache-2.0,
  large/giant are CC-BY-NC.
- `ciclop-laser` - triangulates a Ciclop laser scan (`ciclop/`, see "Ciclop
  scanner" above). Chosen by the Ciclop laser mode, never from the picker.

The on-demand **DA3 pack** (`apps/desktop/src/main/da3/`) downloads the multi-view
torch stack + DA3-BASE weights into user app-data (`<userData>/da3`) with the
bundled interpreter's own pip, so wheels match the platform. `support.ts` gates it
to platforms where torch has a GPU path (Apple Silicon macOS 12.3+, x64 Windows,
x64 Linux) and pins torch 2.4.1 on macOS 12 and 13 (`torchPins`); elsewhere the
UI shows a plain reason. `pack.ts` installs, downloads
weights with progress, and exposes `env()` (MONOCLE_EXTRA_SITE +
MONOCLE_DA3_CKPT; the sidecar appends the pack after the app's own packages so
its Open3D, numpy and OpenCV never shadow the app's, and PYTHONPATH is never
used); the supervisor takes a per-launch env function and restarts to pick up
the pack. UI is the `Da3PackPanel`, in Settings under Advanced and in the setup
when the user picks V3.

Live reconstruction (optional): a toggle on the Scan step streams a preview
mesh while capturing, through the `liveReconstruct` RPC (`server.py::_run_live`,
the engine from `scan_engine.build_engine` at a smaller depth size). The final
scan computes its own depth at full size.

## Environment notes (important)

- The sidecar venv is Python 3.12, not 3.13: onnxruntime has no macOS 12 wheel
  for 3.13. This box is macOS 12.7.4 (Darwin 21); the venv holds torch 2.4.1
  so DA3 runs on MPS. Newer torch installs but refuses MPS here.
- MPS memory: torch's default cap is 1.7 times the recommended working set,
  more than this 16 GB machine has. An uncapped run (several model jobs at
  once) crashed the machine on 2026-12-08. `mps_compat.limit_mps_memory` caps
  it at 0.5 so an oversized pass fails with an out-of-memory error. Run one
  heavy model job at a time.
- Depth Anything 3 installs with `--no-deps`: its pinned xformers and
  opencv-python do not build here and are not required (xformers falls back to
  pure PyTorch; cv2 comes from opencv-contrib-python). The `multiview` extra
  lists the real runtime deps. A real OpenMP/Open3D segfault was fixed by
  importing Open3D before cv2 in the multiview backend.
- The live-depth model and ort wasm live under
  `apps/desktop/src/renderer/public/models/` (gitignored) and are fetched by
  `pnpm --filter @monoclejs/desktop fetch:models`. The renderer is served from a
  custom `app://` scheme in packaged builds so absolute fetches resolve.
- Running in dev: the interpreter resolver (`main/python.ts`) prefers
  `sidecar/.venv` over the bundled interpreter when the app is not packaged,
  so `pnpm dev` in `apps/desktop` runs the full stack. `MONOCLE_PYTHON`
  overrides it (run electron-vite directly; Turbo strips the variable). In
  `ps` the venv interpreter shows the framework base path
  (`/Library/Frameworks/Python.framework/.../Python`), not `.venv/bin/python`;
  confirm the venv is active with `lsof -p <pid> | grep sidecar/.venv`.
- Verifying scan quality (learned the hard way): MEASURE THE IN-MEMORY open3d
  mesh, not the written file. STL/3MF export in MILLIMETERS (GLB/USDZ in meters)
  and STL stores unmerged per-triangle vertices, so reading `meshPath` back shows
  1000x the size, 3x the vertices, and every triangle as its own "component", an
  artifact, not garbage. Also CLEAR the sidecar `__pycache__` between edited runs
  (`find sidecar/monocle_sidecar -name __pycache__ -exec rm -rf {} +`) or a stale
  `.pyc` runs old code. Real captured frames survive under `/private/tmp/
monocle-scan-*/frames` for reproducing a scan without a webcam.
- Brand assets: `pnpm --filter @monoclejs/desktop render:brand` regenerates the
  app icon (`apps/desktop/build/icon.png`) and the README lockup (`docs/logo.png`)
  from the mesh mark with headless chromium.

## Testing, CI, release

- `pnpm typecheck` / `pnpm test` / `pnpm exec prettier --check .` across the
  workspace. Sidecar from `sidecar/`:
  `.venv/bin/python -m pytest -q -m "not walk and not slow"`. Markers are
  strict: `walk` runs the Object scan end to end on synthetic fixtures, `slow`
  loads real Depth Anything V2 or ISNet weights (see sidecar/README.md). Run
  any sidecar tier alone on this machine, never next to another model job or a
  big build.
  As of 2026-12-12: desktop 557 tests, sidecar full suite 654 passed and 4
  skipped (about 13 minutes on the M1).
- `.github/workflows/ci.yml` runs typecheck/test/format/build on push and PR.
- `.github/workflows/release.yml` builds installers for macOS (Apple Silicon
  only), Windows x64, and Linux AppImage (x64 + arm64) on a `v*.*.*` tag;
  code-signing secrets and the full list are in [BUILD.md](BUILD.md). Every platform bundles
  the lean `walk` interpreter (`--extras walk`). The "Verify the bundled
  interpreter" step is the release gate: it confirms numpy links OpenBLAS (not
  macOS-14 Accelerate) and scans every bundled wheel's macOS platform tag, failing
  the publish if any required wheel targets macosx_13+ (build-host-independent, so
  it catches what an import test on the macos-14 runner cannot).
- Screenshots: `pnpm --filter @monoclejs/desktop screenshots` drives the built
  app with Playwright-Electron (fake camera + synthetic reconstruction).

## Known issues

Ranked in [AUDIT.md](AUDIT.md) (functional) and [UX-AUDIT.md](UX-AUDIT.md)
(design). Most earlier headline items are fixed: the bundled interpreter, M7
multi-view color, live-depth worker auto-restart, the supervisor restart races,
the `app://` path traversal, the scan-reset and empty-mesh bugs, the macOS 11-13
release breakages (Status above), and the garbled Object scan. The Object-scan
regression is the important recent one: commit 6c66635 had swapped the default
onto the two-pass `orb_pgo` estimator, which garbled real captures; the fix
(commit 77174c9) pointed the default back at the proven `LiveWalkFusion` and
demoted the two-pass to opt-in. `ObjectScanFusion` has since replaced both as
the default. The installer is lean `walk` on every platform
(888 MB zip on mac arm64 as of 1.3.0; see "Download size" above); the DA3 multi-view stack is the on-demand pack, not
bundled.

Remaining, from the latest adversarial audit and earlier ranked lists:

- Webcam scans have no loop closure and an arbitrary scale (the object's
  median depth is set to 0.4 m); only a Ciclop laser scan with a real
  calibration and a depth recording are measured. Loop closure exists
  (`pose/orb_pgo.py` + `loop_closure.py` + `pose_graph.py`) but is opt-in and
  regressed on real captures. See [SLAM.md](SLAM.md).
- Live depth cameras: recordings import, live capture is not built (see
  "Depth cameras: next step" above).
- The live-depth worker assumes the model's depth output resolution equals the
  square input edge (true for DA2/DA3 today); a future export at a different
  resolution would misalign silently. Size the buffer from the reported
  width/height if that ever changes.
- Minor live-depth range robustness: invalid pixels use 0 as a "far" sentinel,
  which can nudge the auto-range low; a percentile-based normalization would be
  steadier than raw min/max if pulsing appears.
- The preset/backend frame-count nuance and validating COOP/COEP on a no-WebGPU
  target. (The `core`/`mesh-io` packaging honesty item is resolved: both
  packages are removed from the repo; see the Architecture note above.)
- The dev fp32 wasm-fallback model that `fetch:models` downloads
  (`onnx-community/depth-anything-v2-small-ONNX` `onnx/model.onnx`, 127 KB) is
  an external-data graph whose `model.onnx_data` sibling the script never
  fetches, and the rename to `model_fp32.onnx` would break the reference
  anyway, so that fallback likely cannot load. Either fetch the sibling
  without renaming or switch to the self-contained ~94 MB fp32 export in
  `onnx-community/depth-anything-v2-small` (the repo the bundler already
  uses). Found while pinning the download hashes; the pin now covers the
  same (broken) content, so fixing it means updating the pin too.

## Next focus

Follow [OVERHAUL-PLAN.md](OVERHAUL-PLAN.md), phase by phase. The earlier threads
(loop closure on a full orbit, Orbbec as a metric sensor, verifying v1.1.1 end to
end) are folded into it: loop closure becomes an opt-in refine pass after the
stage engine lands (Phase 2), the masked PnP tracker with per-frame depth scale
replaces the frozen-affine greedy chain (Phase 3), and depth cameras arrive as
record-then-import sources first (Phase 6, Orbbec via `pyorbbecsdk2` leading).
