# Full review, 2026-12-10

Branch `overhaul/phase-0` at `ede645a`. Independent review of the whole app: Electron main and
preload, the Vue renderer, the protocol package, the Python sidecar, tests, docs, and the build and
release scripts. Nothing in the repo was changed apart from this file.

Line numbers refer to that commit. While the review ran, four live-depth files were edited in the
working tree by someone else (`LiveDepthView.vue`, `useLiveDepth.ts`, `liveDepthModel.ts`,
`liveDepthModel.test.ts`), so references into those four may be off by a few lines.

## 1. Summary

The webcam flow on macOS holds together: the IPC surface checks its senders, paths are confined to
the temp directory, job bookkeeping and cancel epochs are sound, and export units and axes are
right for webcam and Ciclop scans. The serious problems sit at the edges that were never run for
real. A Ciclop cannot complete a single move, because the driver sends a G-code the Horus firmware
rejects, and the fake board used by the tests accepts it. The default moving-camera scan needs a
176 MB mask model that is neither bundled nor pinned, so a fresh install fails offline. Video
import cannot work on Windows or Linux, and the Linux release jobs can publish AppImages with the
wrong interpreter. Below those are a set of Ciclop calibration and meshing errors found by
comparing against the Horus sources, several places where the UI says something that is not true,
and controls that have no effect.

Counts: 4 high, 19 medium, 21 low.

Checks run: `pnpm typecheck` passes. Desktop tests pass (289). Protocol tests pass (11). The
sidecar fast tier was stopped by me at 53 percent (252 passed, 2 skipped, none failed) once it
became clear that it loads real models on this machine; see T1 in section 5.

Confidence words: **Confirmed** means traced end to end or reproduced. **Suspected** means the
code path is plausible but one step was not proven. Where a finding is confirmed from source but
could not be run on the target (hardware, another OS, a packaged build), that is said.

## 2. Findings

### High

#### R1. Every Ciclop move fails on a real board: the driver sends `G4P0`, which Horus firmware 0.2 rejects

- **Where:** `apps/desktop/src/renderer/src/lib/ciclop/protocol.ts:10-13,58`,
  `apps/desktop/src/renderer/src/lib/ciclop/board.ts:157-162`,
  `apps/desktop/src/renderer/src/lib/ciclop/fakeHorus.ts:78`.
- **Scenario:** connect a Ciclop, press a jog button or Start scan. `moveTo` sends `M17`, `G1X...`,
  then `G4P0`. The board answers `error: Unsupported command`, `send` throws
  `BoardError(..., 'refused')` (`board.ts:117-119`), and the move is reported as refused. Jog, the
  turntable scan, the laser scan, and both calibrations all stop at their first move. Connecting
  still works, because the handshake sends only `G50`, `G1F` and `$120=`.
- **Evidence:** the firmware source (bqlabs/horus-fw, `gcode.c:153-163`) accepts only `G1` and
  `G50` and fails every other G word with `STATUS_GCODE_UNSUPPORTED_COMMAND`. Its README lists the
  implemented codes as G1, G50, M0, M2, M17, M18, M50, M70, M71. The comment in `protocol.ts:12`
  ("GRBL answers ok for a move once it is queued, not done") is also wrong for this fork: every
  line runs `laser_run()` (`gcode.c:715-717`), which calls `protocol_buffer_synchronize()`
  (`laser_control.c:84-92`), so the `ok` for `G1X` already arrives after the platform has stopped.
  The tests pass because `fakeHorus.ts:78` whitelists `G4P0`, and `board.test.ts:55` asserts that
  it is sent.
- **Confidence:** Confirmed against the firmware source. Not run on hardware. HANDOFF lists the
  Ciclop as unverified on hardware in general; this is a certain failure, not an open question.
- **Fix:** drop `waitForMoves` and the second `send` in `moveTo`. Make the fake reject any G or M
  word the firmware does not implement, with the firmware's `error: ` spelling, and add a test that
  fails if an unknown word is sent.

#### R2. The object mask model (ISNet) is not bundled or pinned, so the default scan downloads 176 MB on first use and fails offline

- **Where:** `sidecar/monocle_sidecar/models/weights.py:53-65`,
  `sidecar/monocle_sidecar/models/mask/isnet_onnx.py:31,77-85`,
  `sidecar/monocle_sidecar/pipelines/scan_engine.py:206-211`,
  `apps/desktop/scripts/bundle-python.mjs:44-52`, `apps/desktop/src/main/index.ts:54-61`,
  `README.md:26-27`.
- **Scenario:** a packaged build, first Object scan with "Move the camera", any imported video or
  photo folder, or "Turn the object" with the empty scene skipped. Online, the scan (or the live
  warm-up) stalls on a silent download of `onnx-community/ISNet-ONNX` from its moving `main`
  revision, with no progress and no hash check. Offline, the scan fails with `missing-model`,
  which the renderer words as "The depth model is not available. Reinstall the app"
  (`apps/desktop/src/renderer/src/lib/errors.ts:36-37`). Reinstalling does not help. With the live
  preview on, each frame's failure becomes a log line (`sidecar/monocle_sidecar/server.py:151-155`)
  and the preview stays empty with no error.
- **Evidence:** the bundler ships only the Depth Anything V2 ONNX, and main sets only
  `MONOCLE_DA2_ONNX` and `MONOCLE_DA3_CKPT`. A search for "isnet" across `apps/desktop/scripts`,
  `apps/desktop/src/main`, `.github` and `scripts` finds nothing. `resolve_weights` falls through
  to `hf_hub_download(repo, filename)` with no revision. The dev machine has the file in its
  Hugging Face cache, which hides this. README says the default scan "runs fully offline";
  HANDOFF line 576 says every Hugging Face fetch is pinned.
- **Confidence:** Confirmed by trace. Not run in a packaged build.
- **Fix:** bundle ISNet beside the DA2 model with a pinned revision, size and sha256, pass
  `MONOCLE_ISNET_ONNX` from main, and give `missing-model` wording that fits a failed download.

#### R3. A video cannot be imported on Windows or Linux

- **Where:** `apps/desktop/src/main/ipc.ts:112-125`.
- **Scenario:** on Windows or Linux, press "Video, photos, or depth recording". The dialog is a
  folder picker. A video file cannot be chosen, so video import has no path to completion on two
  of the three released platforms.
- **Evidence:** the dialog is opened with `properties: ['openFile', 'openDirectory']`. Electron's
  own typings in this repo say: "On Windows and Linux an open dialog can not be both a file
  selector and a directory selector, so if you set `properties` to `['openFile', 'openDirectory']`
  on these platforms, a directory selector will be shown"
  (`apps/desktop/node_modules/electron/electron.d.ts:7261-7263`). The comment at `ipc.ts:113-114`
  claims the opposite ("elsewhere the user picks a file").
- **Confidence:** Confirmed from Electron's documented behavior for the installed version. Not run
  on Windows or Linux.
- **Fix:** off macOS, offer two actions (video file, folder) or ask first which one the user
  wants. On macOS the filter also lets a single image be picked, which the sidecar rejects
  (`sidecar/monocle_sidecar/media/ingest.py:67-73`).

#### R4. Each Linux release job builds both architectures with its own runner's interpreter and publishes the same file names

- **Where:** `apps/desktop/electron-builder.yml:99-101`, `.github/workflows/release.yml:35-40,236`.
- **Scenario:** on a version tag, the x64 Linux job also emits an arm64 AppImage that carries an
  x86_64 `resources/python`, and the arm64 job (which ships without an interpreter by design)
  also emits an x64 AppImage with no interpreter. Both jobs publish with the same asset names, so
  whichever uploads last wins. A user who gets the wrong one has an engine that never starts,
  because the packaged app prefers a bundled interpreter (`apps/desktop/src/main/python.ts:86`).
- **Evidence:** the AppImage target hardcodes `arch: [x64, arm64]`. In the installed
  `app-builder-lib@25.1.8` (`out/targets/targetFactory.js:20-33`) a target's own arch list
  replaces the arch from the command line. The repo's own comment at
  `electron-builder.yml:67-73` records exactly this failure for macOS and fixed it there by
  removing the list.
- **Confidence:** Confirmed in the config and the library source. Published assets were not
  inspected, and which upload wins is a race.
- **Fix:** remove the arch list from the Linux target, as was done for mac.

### Medium

#### R5. A failed Ciclop run is silent in turntable mode

- **Where:** `apps/desktop/src/renderer/src/composables/useCiclopRun.ts:103-106`,
  `apps/desktop/src/renderer/src/components/ciclop/CiclopCalibrate.vue:159-161`,
  `apps/desktop/src/renderer/src/components/ciclop/CiclopScan.vue:110`.
- **Scenario:** a turntable scan fails (a refused command as in R1, the camera stopping, the board
  unplugged mid-run). `run()` stores the message in `run.error` and returns false. The scan ends
  with zero or few views and no message. In laser mode the message does appear, but inside the
  Calibration disclosure, which is collapsed once the scanner is calibrated.
- **Evidence:** `run.error` is rendered in one place, `CiclopCalibrate.vue:159`, and that
  component is mounted only in the laser branch of `CiclopScan.vue`.
- **Confidence:** Confirmed by trace.
- **Fix:** show `run.error` in `CiclopScan` for both modes, next to the Start button.

#### R6. Settings can unpin the laser backend while the app still says "Laser scan"; a full laser scan then fails at Build

- **Where:** `apps/desktop/src/renderer/src/lib/methods.ts:184-187`,
  `apps/desktop/src/renderer/src/stores/capture.ts:172-176,226-232`,
  `apps/desktop/src/renderer/src/components/SettingsPanel.vue:59,75,79`,
  `apps/desktop/src/renderer/src/components/AdvancedControls.vue:117-122`.
- **Scenario:** scanner is Ciclop, mode is laser. In Settings the user clicks any preset card,
  picks another model, or presses "Reset to defaults" (offered because the `ciclop-laser` pin
  counts as an override). The pin is cleared. The method line still reads Ciclop, Laser scan, and
  Start scan still runs the laser sweep (400 stops at the default step), staging only
  `laser_*.json`. Build is enabled (`hasCapture` counts laser steps) and runs the Object scan
  backend, which fails with "No frames to reconstruct yet".
- **Evidence:** `currentMethod` returns the Ciclop method from `scanner` and `ciclopMode` alone,
  while the backend comes from `backendOverride`. Nothing in Settings is gated on the scanner.
- **Confidence:** Confirmed by trace.
- **Fix:** derive the backend from the method while the scanner is a Ciclop (not from a pin the
  user can clear), or hide the preset and model controls for Ciclop methods.

#### R7. Pattern calibration accepts "Bottom corners up" at its default of 0, which cuts the base off every later scan

- **Where:** `apps/desktop/src/renderer/src/lib/ciclop/settings.ts:46-51`,
  `sidecar/monocle_sidecar/ciclop/calibrate.py:69,295`,
  `sidecar/monocle_sidecar/ciclop/job.py:76`, `sidecar/monocle_sidecar/ciclop/scan.py:91`.
- **Scenario:** the bottom row of inner corners sits 38 mm above the platform and the field is
  left at 0. The calibration succeeds with no warning, the platform origin lands 38 mm too high,
  and the scan keeps only points above 15 mm below that origin. A 60 mm cylinder comes back as
  the slice from 23 to 60 mm, marked as measured.
- **Evidence:** reproduced on synthetic sweeps. Horus refuses to start a calibration while this
  value is 0 (`gui/wizard/calibration_page.py:95`,
  `gui/workbench/calibration/pages/platform_extrinsics.py:87`).
- **Confidence:** Confirmed.
- **Fix:** require a value above 0 before the sweep, with a line saying how to measure it.

#### R8. Empty-platform calibration rests on a guessed laser position and can make scans worse while marking them measured

- **Where:** `sidecar/monocle_sidecar/ciclop/calibration.py:33`,
  `sidecar/monocle_sidecar/ciclop/calibrate.py:207,339-347`,
  `sidecar/monocle_sidecar/backends/ciclop_laser.py:110-114`.
- **Scenario:** the laser plane is taken through the fitted line on the platform and a fixed
  point 100 mm to the side of the camera. The camera sits only about 90 mm above the platform,
  so a sideways error in that guess tilts the plane steeply: 20 mm off gives 11.8 degrees. On a
  synthetic 20 mm radius cylinder the calibrated scan has a median radius of 35.9 mm, where the
  same data with no calibration gives 20.1 mm.
- **Evidence:** reproduced with `calibrate_empty_platform` and `scan_points`. The 100 mm figure
  does not come from Horus. The test uses `nominal()` as its truth
  (`sidecar/tests/test_ciclop_calibrate.py:94-118`), so it cannot fail on this. The result is
  flagged `measured: true` for any calibration that is not nominal, although this method leaves
  the camera and platform at stock values. The "uncalibrated" warning text recommends this method
  (`apps/desktop/src/renderer/src/lib/resultWarnings.ts:16-18`).
- **Confidence:** Confirmed for the sensitivity. The true laser offset on a Ciclop is not known
  here.
- **Fix:** take the plane as vertical through the fitted line, or measure the line at two
  heights. Do not report an empty-platform scan as measured.

#### R9. Pattern calibration accepts a turntable that never turned, and a wrong turn rate is only a warning

- **Where:** `sidecar/monocle_sidecar/ciclop/calibrate.py:130-139,290-313`,
  `apps/desktop/src/renderer/src/composables/useCiclopRun.ts:194-195`.
- **Scenario:** the motor supply is unplugged, so every view shows the same pose. The fit returns
  a platform axis 37 degrees off and a centre 72 mm off, with warnings, and the renderer stores
  it. Later scans use it and say measured. Separately, a platform that turns 0.9 degrees per
  degree asked gets a warning, but only the turn direction is stored
  (`sidecar/monocle_sidecar/ciclop/calibration.py:74-76`), so every scan is smeared.
- **Evidence:** reproduced with 19 identical views relabelled with the sweep angles.
- **Confidence:** Confirmed.
- **Fix:** fail when the fitted circle radius or swept arc is too small or the turn rate is far
  from 1. Consider storing and applying the measured rate.

#### R10. Laser scan normals are oriented away from the axis, so flat tops and inward-facing surfaces mesh wrongly

- **Where:** `sidecar/monocle_sidecar/backends/ciclop_laser.py:132-141`.
- **Scenario:** a can or box with a visible top. On the top face the normal is vertical, its dot
  product with the radial direction is noise, and the flip is random. The Poisson surface doubles
  up there.
- **Evidence:** reproduced through `mesh_cloud` on a synthetic can: 49.6 percent of top-face
  normals point down, and the mesh has 1.84 times the true top area within 1.5 mm of the top. The
  synthetic cylinder in the tests has no top cap.
- **Confidence:** Confirmed on synthetic data.
- **Fix:** keep the step index per point and orient each normal toward the camera centre as it
  was for that step.

#### R11. The chessboard search has no fast check, so a calibration that will fail is slow to say so and cannot be cancelled inside an image

- **Where:** `sidecar/monocle_sidecar/ciclop/calibrate.py:237-238`,
  `sidecar/monocle_sidecar/ciclop/job.py:38-43`.
- **Scenario:** the pattern is missing or the corner counts are wrong. Each of the 61 images gets
  an exhaustive search before the job can report "the pattern was found in N of M images". Cancel
  is polled only between images.
- **Evidence:** measured on 960 x 1280 synthetic images: 17.5 s per image with the wrong column
  count and 65 s with no pattern, against 0.08 s with `CALIB_CB_FAST_CHECK`. Horus passes that
  flag (`image_detection.py:79-80`). The machine was under heavy unrelated load when this was
  timed, so the ratio is the reliable part. At those times the job would pass the 15 minute limit
  in `apps/desktop/src/main/sidecar.ts:45` and report a timeout instead.
- **Confidence:** Confirmed for the missing flag and the cost ratio. Suspected for reaching the
  timeout on an idle machine.
- **Fix:** run a fast-check pass first and refine only where it succeeds.

#### R12. Finishing or removing the Depth Anything 3 pack restarts the engine and kills whatever is running

- **Where:** `apps/desktop/src/main/ipc.ts:215-226`, `apps/desktop/src/main/sidecar.ts:153-156`.
- **Scenario:** start the 3 GB download, then scan and build with the default method while it
  runs. When the install completes, `supervisor.restart()` kills the sidecar. The reconstruction
  fails with "Reconstruction failed: transport closed". A live scan loses its preview the same
  way (and triggers R20).
- **Evidence:** both handlers call `restart()` unconditionally. `install()` also returns at once
  when an install is already running or the pack is already present
  (`apps/desktop/src/main/da3/pack.ts:191-194`), so a second invoke restarts the engine
  immediately.
- **Confidence:** Confirmed by trace.
- **Fix:** restart only after a real install or removal, and wait until no job is running (or
  ask first).

#### R13. "Restart to update" and quitting delete unsaved scans, while the banner says "Your work is not affected"

- **Where:** `apps/desktop/src/renderer/src/components/UpdateBanner.vue:128-130`,
  `apps/desktop/src/main/updater.ts:71-75`, `apps/desktop/src/main/index.ts:115-126`,
  `apps/desktop/src/main/session.ts:157-167`.
- **Scenario:** a reconstruction has finished and has not been saved, or frames are captured and
  not yet built. The user presses "Restart to update". `quitAndInstall` quits, `will-quit` removes
  every session folder, and the result is gone. The same happens on a plain quit, with no prompt.
  On macOS, closing the window keeps the app alive but the new window starts with empty state, so
  the result is unreachable.
- **Confidence:** Confirmed by trace.
- **Fix:** ask before quitting or installing while an unsaved result or capture exists, and fix
  the banner text.

#### R14. Cancel does nothing while an Object scan is in its Depth Anything 3 stage

- **Where:** `sidecar/monocle_sidecar/pipelines/walk.py:193-203`,
  `sidecar/monocle_sidecar/tracking/multiview_object.py:141-187`,
  `sidecar/monocle_sidecar/tracking/fallback.py:56-68`.
- **Scenario:** a moving-camera scan on a GPU machine. The user presses Cancel during the build.
  The bar keeps running until the whole stage ends, then the job answers cancelled.
- **Evidence:** `should_cancel` is checked only in the `add_frame` loop, which for this engine
  just records paths. All the work is in `finish()`, which takes only a progress callback: masks,
  the DA3 pass, fusing, and on out-of-memory a replay of every frame through the object engine.
- **Confidence:** Confirmed by trace.
- **Fix:** pass `should_cancel` into `finish` and check it between views, between DA3 attempts,
  and in the fallback replay.

#### R15. Quality and Compute device in Advanced have no effect on the default Object scan

- **Where:** `sidecar/monocle_sidecar/outputs/mesh_export.py:21,29-31`,
  `sidecar/monocle_sidecar/pipelines/walk.py:100-101`,
  `sidecar/monocle_sidecar/backends/multiview.py:360`,
  `apps/desktop/src/renderer/src/components/AdvancedControls.vue:99-113`.
- **Scenario (quality):** the user picks High and rebuilds, and gets the same mesh. For this
  backend quality only sets a triangle cap of 40k, 150k or 400k. In
  `docs/baseline/object-engine-runs.json` none of the 56 `object` and `object-bg` runs exceeds
  34,070 triangles, so even Fast never decimates.
- **Scenario (device):** after a GPU out-of-memory error the user picks CPU. The Object scan
  still runs Depth Anything 3 on the GPU, because `device` is read only by the standalone
  `depth-anything-3` backend.
- **Confidence:** Confirmed by trace and by the baseline data.
- **Fix:** make quality drive voxel size or depth grid, pass device through to the Object scan's
  predictor, or hide each control where it does nothing.

#### R16. Stray Scanner imports come out upside down

- **Where:** `sidecar/monocle_sidecar/rgbd/scan.py:123-126`,
  `sidecar/monocle_sidecar/rgbd/importers.py:66-71`,
  `sidecar/monocle_sidecar/outputs/mesh_export.py:26,34-37`.
- **Scenario:** import an iPhone LiDAR recording. The first frame is placed at the device's
  absolute pose, so the fused mesh lives in ARKit's world, which has y up. Export then applies
  the half turn about x that assumes an OpenCV world with y down.
- **Evidence:** a point 0.2 m above the optical axis exports at y = -0.2 for a Stray pose and
  y = +0.2 for a TUM-style import (numpy snippet). `sidecar/tests/test_rgbd.py` never checks the
  exported orientation.
- **Confidence:** Confirmed by the math. No real recording was run.
- **Fix:** start the track at identity and use device poses only for relative motion, as later
  frames already do.

#### R17. Photo-folder import ignores EXIF orientation

- **Where:** `sidecar/monocle_sidecar/media/ingest.py:111-117`.
- **Scenario:** a folder of phone photos taken in portrait. Each is staged as sideways pixels
  with the orientation tag dropped. Mixed portrait and landscape shots end up turned 90 degrees
  from each other.
- **Evidence:** a JPEG with Orientation 6 that displays as 480 x 640 is staged as 640 x 480
  (PIL snippet).
- **Confidence:** Confirmed for staging. The cost to the result was not measured.
- **Fix:** apply `ImageOps.exif_transpose` before saving.

#### R18. The empty-scene mask finds no object once the object covers half the frame

- **Where:** `sidecar/monocle_sidecar/models/mask/background_diff.py:80-85,91-94`.
- **Scenario:** a turned object framed large, which is what a user does to get detail. The
  threshold is taken from the frame's own median change, so when the object is the majority the
  threshold rises above it. Every mask is None, the tracker never starts, and the scan ends with
  the empty-mesh error.
- **Evidence:** reproduced with `BackgroundDifference`: IoU 0.98 at 20 percent and 0.99 at 40
  percent coverage, None at 50, 55 and 70 percent.
- **Confidence:** Confirmed on synthetic frames.
- **Fix:** take the noise floor from the empty-scene frames or from the frame border.

#### R19. The "mostly empty" warning is an absolute triangle count, so a small-in-frame object always gets it

- **Where:** `sidecar/monocle_sidecar/finishing/verdict.py:15,22-25`.
- **Scenario:** an object under about a fifth of the frame width. A perfect fusion still shows
  "This scan came out mostly empty" with advice about light and motion.
- **Evidence:** ideal spheres fused from 24 exact views with the engine's own volume settings:
  168 px wide in a 1280 px frame gives 1,904 triangles and 222 px gives 3,504, both under the
  5,000 cut. 276 px gives 5,408.
- **Confidence:** Confirmed for ideal fusion. Real depth is rougher, so the real cut is lower.
- **Fix:** judge against the masked area, not a fixed count.

#### R20. A live-preview failure in the middle of a scan moves the sidebar to Result while the scan keeps running

- **Where:** `apps/desktop/src/renderer/src/lib/workflow.ts:37-41`,
  `apps/desktop/src/renderer/src/composables/useLiveReconstruction.ts:62-73`.
- **Scenario:** the live job rejects during a scan (engine restart as in R12, a crash). The
  handler sets `capture.reconstructError`, `currentStep` returns `result` for any error without
  looking at `scanning`, and the sidebar swaps to the Result step with a red "Reconstruction
  failed" line. The camera keeps capturing and the Finish scan button is on the hidden step.
- **Confidence:** Confirmed by trace.
- **Fix:** keep the step on `capture` while `scanning` is true, and show a live-preview failure
  as its own notice.

#### R21. The release gate does not check what a scan needs

- **Where:** `.github/workflows/release.yml:119,123-156`.
- **Scenario:** `bundle:python` is `continue-on-error`. The gate after it imports numpy and cv2
  only. It never imports onnxruntime or Open3D, never starts `monocle_sidecar`, and never checks
  that `resources/models/depth-anything-v2-small.onnx` exists. If the model download fails on a
  runner, the installer ships without it and the gate passes.
- **Confidence:** Confirmed by reading.
- **Fix:** have the gate spawn the sidecar, complete a health call, import the walk stack, and
  assert the model file is present.

#### R22. CI will fail on this branch, and most sidecar tests run in no CI job

- **Where:** `sidecar/tests/test_ciclop_calibrate.py:46-52,87`,
  `sidecar/monocle_sidecar/ciclop/synthetic.py:172`, `.github/workflows/ci.yml:41,47,70`.
- **Scenario:** the `sidecar` job installs only pytest, numpy and pillow. The Ciclop calibration
  tests have no `importorskip("cv2")` and their fixture imports cv2, so they error there. The
  branch is 79 commits ahead of `origin/main` with no upstream, so CI has not run on it. Separately, every test behind an `importorskip` of
  cv2, Open3D or onnxruntime that is not marked `walk` runs in neither job: the bare job skips
  them and the walk job selects only `-m walk`.
- **Confidence:** Confirmed by trace.
- **Fix:** guard the Ciclop tests, and run the unmarked tests in the job that has the extras.

#### R23. The sidecar starts with the user's own Python environment

- **Where:** `apps/desktop/src/main/sidecar.ts:100-104`,
  `apps/desktop/src/main/da3/pack.ts:269-273`.
- **Scenario:** a user has pip-installed packages for Python 3.12 in their user site (common on
  Linux), or has `PYTHONPATH` or `PYTHONHOME` set. The bundled interpreter puts the user site
  ahead of its own packages, so a different numpy or OpenCV shadows the bundled one and the engine
  fails at import. This is the failure class `extra_site.py` exists to avoid for the DA3 pack.
- **Evidence:** the child is spawned with `...process.env` and no `-s` or `-I`. The bundled
  interpreter reports `ENABLE_USER_SITE True` with user site
  `~/.local/lib/python3.12/site-packages` (checked with a one-line snippet).
- **Confidence:** Suspected. The precondition is checked; the shadowing itself was not
  reproduced.
- **Fix:** spawn with `-s`, and drop `PYTHONPATH`, `PYTHONHOME` and `PIP_*` from the child
  environment.

### Low

- **R24. Stop during a Ciclop run surfaces "unknown session: (temp path)".** `stopScan` ends the
  session while the current stop is still measuring; the late `stageFrame` throws in
  `apps/desktop/src/main/session.ts:171` and the raw text becomes `run.error`
  (`useCiclopRun.ts:105`). The webcam loop guards this (`useCaptureLoop.ts:72-74`); the Ciclop
  visit does not. Confirmed by trace.
- **R25. The supervisor counts one failed start twice and gives up after two launches instead of
  four.** A child that exits during the handshake fires `onExit` and then, through the rejected
  health request, `onFailure` (`apps/desktop/src/main/sidecar.ts:136-138,342-355`). Also, Stop
  then Start while a launch is pending lets the old launch's failure kill the new child.
  Reproduced with a fake child process: 2 spawns before "giving up", and a spurious error state
  followed by a third spawn.
- **R26. Camera unplugged during a scan: the reason is hidden.** `useCamera.ts:59-63` sets a
  clear message, but it renders only in `DeviceSelect`, which is hidden while scanning
  (`CapturePanel.vue:56-66`). The stage shows "No camera stream. Select a device and start the
  camera" under a "Scanning" badge, with no device control on screen. Confirmed by trace.
- **R27. A timeout is detected by matching the text "timed out".** `sidecar.ts:242` kills and
  restarts the engine for any error whose message contains those words. `weights.py:61` already
  works around one such case. Suspected for other sidecar errors.
- **R28. A cancel is detected by matching `/cancel/i`.** `stores/capture.ts:377,418` and
  `useLiveReconstruction.ts:72` drop any error whose text contains "cancel", such as a bad-media
  message that quotes a path with that word in it. The typed kind is available. Suspected.
- **R29. Temp files only go away at quit.** `ipc.ts:63` never passes `cleanup`, so every scan,
  import and calibration session (61 PNGs for a pattern sweep) stays until the app exits. The
  live preview writes a new `live_NNNN.ply` every update and prunes none
  (`sidecar/monocle_sidecar/server.py:159-161`). Confirmed by trace.
- **R30. A saved OBJ loses its material file.** The sidecar writes `scan.obj` and `scan.mtl`
  (`outputs/export_obj.py:43-52`); Save copies one file (`ipc.ts:198-202`). Confirmed.
- **R31. The released installer never writes 3MF.** The walk extras omit `lib3mf`
  (`sidecar/pyproject.toml:44-56`), `export.py:237-245` skips the format, and the log line that
  says so goes nowhere because the sidecar never configures logging. `README.md:36,68,198` lists
  3MF as a standard output. Confirmed by trace of the extras.
- **R32. RGB-D imports fail in confusing ways.** A Stray folder whose video cannot be decoded or
  that has no `depth/` imports as 0 frames, as a success, and the user sees "No frames to
  reconstruct yet" (`rgbd/importers.py:86-109`). A TUM dataset as downloaded (`rgb.txt`,
  `depth.txt`) is not recognized (`importers.py:117-123`), and an empty `calibration.txt` raises a
  raw `IndexError`. Confirmed with small snippets.
- **R33. A failed or cancelled import discards the previous capture.** `importMedia` zeroes
  `frameCount` before the sidecar call (`stores/capture.ts:396-407`), so after a failure the
  earlier scan can no longer be rebuilt, though its frames are still on disk. Confirmed.
- **R34. Dialogs are not attached to the window.** `ipc.ts:116,178,191` call `showOpenDialog` and
  `showSaveDialog` without a parent, so the window stays live under an open dialog. Starting a
  scan and then finishing an import swaps `sessionId` under the running scan. Suspected.
- **R35. Laser plane accepted at any inlier share.** In pattern calibration the 50 point minimum
  is checked before RANSAC, not on the inliers (`ciclop/calibrate.py:146-155`). 400 scattered
  points give a plane with 25 inliers and a report of "within 0.37 mm". Confirmed on synthetic
  data.
- **R36. A calibration is not tied to the camera rotation it was made at.**
  `CiclopBoard.vue:132` changes the rotation freely; `ciclop/calibration.py:49-63` reuses the
  camera when the size matches. Scans stay marked measured on wrong geometry. Confirmed by
  reading.
- **R37. The Ciclop camera size is only requested at camera start.** `App.vue:68` asks for
  1280 x 960 when the scanner is a Ciclop, but a camera already running at 720p keeps that size
  after the scanner is switched. Intrinsics are then rescaled from a different aspect.
  Suspected effect on accuracy.
- **R38. The fallback camera is 60 degrees across the width whatever the orientation**
  (`sidecar/monocle_sidecar/core/project.py:75-85`), so a portrait video gets a 92 degree
  vertical view. Suspected effect on results.
- **R39. Platform removal can take a low, wide object's top for the platform**
  (`ciclop/scan.py:94-111`), even with a calibration that already places the platform at z = 0.
  Suspected.
- **R40. Pattern inputs accept anything.** `CiclopCalibrate.vue:75-78` stores `Number('')`, which
  is 0, and the sidecar rejects it only after the three minute sweep (`ciclop/job.py:60-70`).
  Confirmed by reading.
- **R41. The DA3 pack installs torch from PyPI with no index.** On Windows that wheel has no GPU
  support, so the 3 GB download leaves `da3_on_gpu()` false (`da3/pack.ts:210-221`,
  `pipelines/scan_engine.py:83-97`). Suspected; PyPI was not checked.
- **R42. Depth Anything 3 Large and Giant download inside the scan** with no progress and
  against the 15 minute limit (`backends/multiview.py:241-251,326`). Suspected.
- **R43. Contract drift, minor.** `liveReconstruct` never reads `color`. `progress` notes carry no
  job id, so the renderer's single progress slot (`stores/engine.ts:36-38`) mixes concurrent jobs.
  `boundingBoxMm` can be JSON null where the type says object or absent. The stage `calibrate`
  has no label in `lib/progressDisplay.ts`. `sidecar-contract.ts:29` lists three job methods and
  there are four. An unknown backend id surfaces as a `KeyError` with kind `internal`
  (`registry.py:48-50`). Confirmed by reading.
- **R44. `will-navigate` allows any `app://` URL by string prefix** (`window.ts:42-45`), while
  `ipcGuard.ts:7-8` says to compare with a parser. The IPC guard itself checks the host, so this
  is defense in depth only.

## 3. UX observations

- **Wrong advice on two error kinds.** `missing-model` says "Reinstall the app" for what is now
  usually a failed download (R2). `missing-component` says "Try the default method" when the
  default method itself raised it for Depth model V3 without the pack
  (`lib/errors.ts:34-37`, `pipelines/scan_engine.py:124-127`). The sidecar's own message
  ("Download it in Settings, or pick Depth Anything V2") is better and is discarded.
- **The "Depth camera recording" scanner shows the webcam panel.** Camera select, "What moves"
  and Start scan all appear, with Import at the bottom (`CapturePanel.vue:73-120`). Only Import
  applies to that scanner.
- **"Stop scan" during a laser scan.** The button label depends on `frameCount`, which stays 0
  for laser steps, so it never becomes "Finish scan" (`CapturePanel.vue:195-198`).
- **"Wait for the calibration to finish"** is shown for any Ciclop run, including a scan
  (`CiclopScan.vue:61`).
- **The machine advisor promises Depth Anything 3 before the pack is installed.** On a GPU
  machine it says the Object scan "Uses Depth Anything 3 on the GPU when the camera moves" and
  rates the whole-scene method OK, with no check of the pack (`lib/capability.ts:84-97`).
- **Developer instructions in user-facing text.** "see sidecar/README" in the engine panel
  (`EngineStatus.vue:53-56`) and "run pnpm fetch:models" for a missing live-depth model
  (`useLiveDepth.ts:36`).
- **Raw camera errors.** `useCamera.ts:68` shows the browser's message as is ("Permission
  denied", "Requested device not found"), and an error with an empty message shows nothing. The
  result of `requestCameraAccess()` is ignored (`useScanSession.ts:48`).
- **An out-of-memory fallback leaves no trace.** A user who chose V3 gets a V2 result with no
  warning in the result (`tracking/fallback.py:60-68`).
- **Accessibility.** The workflow stepper uses `role="tab"` with no arrow-key handling and no
  tab panel association (`WorkflowStepper.vue:25-34`), unlike the stage tabs. The update
  progress bar has no accessible name (`UpdateBanner.vue:113-118`). The viewer's mode buttons
  show their state by color only, with no `aria-pressed` (`ViewerToolbar.vue:37-45`).
- **On macOS the import dialog lets a single image be picked** and the sidecar then rejects it
  as an unsupported file type.

## 4. CLAUDE.md rule violations

- **Emdash:** `apps/desktop/src/main/index.ts:60`.
- **Double hyphen as a dash:** `apps/desktop/scripts/bundle-python.mjs:281-282`,
  `sidecar/monocle_sidecar/backends/multiview.py:300`.
- **Emojis as icons:** none found. Icons come from the icon registry.
- **Formulaic phrasing:** none of the listed phrases. Borderline: the "A considered interface."
  paragraph at `README.md:62-66` reads as marketing copy, and "crucially" at
  `apps/desktop/electron-builder.yml:44`.
- **AI attribution in commits:** none in the 152 commits. `docs/KICKOFF-redesign.md` is a
  checked-in prompt addressed to an AI session; it is not attribution, but it is worth deciding
  whether it belongs in the docs.
- **Files that mix concerns:**
  - `sidecar/monocle_sidecar/backends/multiview.py` (612 lines): the backend adapter plus
    checkpoint resolution, model loading and device choice. `models/depth/da3_multiview.py:35-55`
    imports its private names, so the model layer depends on a backend's internals.
  - `sidecar/monocle_sidecar/live.py` (327): `DepthRunner` is production code used by final
    scans; `LiveWalkFusion` is the retired engine, used only by the eval harness and tests.
  - `sidecar/monocle_sidecar/backends/walkaround.py` (332): lines 157 onward are the two-pass
    path, reachable only when a test injects an estimator.
  - `apps/desktop/src/renderer/src/stores/capture.ts` (524): scan settings, the capture session,
    the reconstruct job and result, and save and reveal in one store.
  - `apps/desktop/src/main/da3/pack.ts` (488): the pack state machine, a pip runner, and a
    resumable hashing downloader.
  - `sidecar/monocle_sidecar/outputs/export.py` (389): the orchestrator with inline PLY, GLB and
    3MF writers, while OBJ and USDZ have their own modules.
  - `MeshViewer.vue` (547) and `LiveDepthView.vue` (446): each holds a three.js scene controller
    of 200 to 320 lines in the component script.
- **Not a rule, but in the same spirit:** `docs/baseline/object-engine-runs.json` contains the
  owner's absolute home path 88 times.

## 5. Test gaps

- **T1. The "fast" sidecar tier loads real models and has no `slow` marker.**
  `sidecar/tests/test_da2_model.py:56-70` loads the real Depth Anything V2 ONNX when it is
  cached, and `tests/test_live.py:26` and `tests/test_walkaround.py:191` run real engines; none
  is marked `walk`. `sidecar/pyproject.toml:115-117` registers only `walk`, so the documented
  `-m "not walk and not slow"` excludes nothing extra. Strict markers are off, so a mistyped
  marker moves a heavy test into the fast tier with a warning only.
- **T2. The Ciclop driver is tested only against a fake that mirrors it.** `fakeHorus.ts:72-78`
  accepts exactly the strings `protocol.ts` emits and answers at once. This is why R1 passes.
  Not simulated: an unknown command, a delayed `ok` for a move, a reply timeout, an alarm line, a
  banner split across chunks.
- **T3. Tests that cannot fail or only mirror the code.**
  - `sidecar/tests/test_rpc.py:71-89`: the writer is a private `BytesIO`, so stdout noise could
    never reach it. The real guard is the fd redirect in `__main__.py:34-36`, and no test spawns
    the module.
  - `sidecar/tests/test_walkaround.py:191-221`: accepts either a mesh or one of two errors.
  - `sidecar/tests/test_live.py:50-54`: asserts `len(mesh.triangles) >= 0`.
  - `sidecar/tests/test_multiview_outputs.py:343-349`: permanently skipped.
  - `apps/desktop/src/renderer/src/lib/liveDepthModel.test.ts:47-54`: asserts the fp32 fallback
    is single-file, the premise HANDOFF's known issue says is false.
  - `apps/desktop/src/renderer/src/styles/theme.test.ts:48-59` and
    `sidecar/tests/test_gates.py:27-49`: assert values equal their own definitions.
- **T4. Ciclop math tests that cannot see the defects above.** The empty-platform test uses the
  nominal scanner as truth (R8). The synthetic cylinder has no top cap (R10). No test covers a
  sweep that did not turn (R9), a zero origin height (R7), or the lens-distortion branch
  (`ciclop/triangulate.py:23-28`).
- **T5. Behavior with no test at all.**
  - Renderer: `useCiclopRun` (sequencing, "always parks"), `useScanSession` (order of
    operations, the double-start guard HANDOFF line 297 lists as tested), `useCaptureLoop`,
    `useLiveDepth`, the camera start, stop and unplug paths, the capture store's failure mapping,
    cancel, failed import and laser dispatch, the `engine` and `da3` stores, and every Vue
    component (vitest runs in node with no component harness).
  - Main: every handler in `ipc.ts`, `paths.ts::assertUnderTmp`, the `app://` containment in
    `index.ts:99-112`, `serial.ts`, `permissions.ts`, `window.ts`, `updater.ts`, the preload, and
    in `sidecar.ts` the healthy handshake, the version mismatch, the timeout path and the restart
    cap (R25).
  - Protocol: rejecting pending requests on transport close (`client.ts:62,119`).
  - Sidecar: `__main__.py`, and exported orientation for RGB-D imports (R16).
- **T6. About 1,100 lines of tests cover code the app cannot reach** (`test_loop_closure`,
  `test_orb_pgo`, `test_pose_graph`, `test_walkaround_integration`, and the two-pass half of
  `test_walkaround`).
- **T7. CI coverage.** See R22. The release workflow runs no tests or typecheck.

## 6. Doc drift

**README.md**

- `:26-27` "ships in the lean ~680 MB installer and runs fully offline": false for the default
  scan (R2).
- `:30` says the DA3 pack needs macOS 14+. `main/da3/support.ts:32` gates at 12.3. The comment at
  `shared/ipc.ts:133` has the same error.
- `:18` "macOS 11+" for the bundled interpreter; the release gate enforces 12.
- `:36,68,198` list 3MF as an output of every build (R31), and omit OBJ and USDZ, which the app
  offers.
- `:63-64` "optical-cyan accent ... Space Grotesk": the code uses Space Mono
  (`styles/tokens.css:67`).
- `:101` `pnpm build   # build the libraries`: root `build` builds everything; `build:libs` is
  the libraries.
- `:116-117` gives the interpreter order as override, bundled, venv, system. In development the
  venv wins (`main/python.ts:85`). `docs/BUILD.md:121-122` repeats it.
- The Licensing section does not mention ISNet, whose ONNX conversion is labelled AGPL-3.0
  (`models/mask/isnet_onnx.py:7-9`).

**docs/architecture.md**

- `:99-100` says the renderer is cross-origin isolated. `main/window.ts:69-77` says it is
  deliberately not.
- `:44` "Object sweep" and `:52-53` "Marker mat (fallback)" are listed as backends. No such code
  exists.
- `:82` "transformers.js": only onnxruntime-web is a dependency.

**docs/HANDOFF.md**

- `:576-581` "Every Hugging Face fetch ... pinned ... hashed while streaming, and retried with
  HTTP Range resume": the runtime fetch in `models/weights.py:54-58` has no revision or hash,
  `scripts/fetch-models.mjs` has no retry, and `bundle-python.mjs` buffers whole files.
- `:597-605` names `LiveWalkFusion` as the default engine; `scan_engine.py:190-203` builds
  `ObjectScanFusion`.
- `:419` "`FINISH_VERSION` is 2": it is 3 (`pipelines/walk.py:43`).
- `:717` says `env()` sets `PYTHONPATH`: it sets `MONOCLE_EXTRA_SITE`, and `pack.test.ts:121`
  asserts `PYTHONPATH` is never used. `docs/BUILD.md:134` repeats it.
- `:770-771` refer to a `slow` test tier that does not exist (T1).
- `:297,307` list the double-start guard as done with tests; `useScanSession` has no test file.

**Other**

- `docs/BUILD.md:35-37` says macOS is one job per architecture (there is one macOS job); `:49-51`
  says torch is bundled (it is not); `:125` describes the old default engine as fully offline.
- `docs/roadmap.md` is broadly stale: Intel installers, the two-pass default pipeline, items
  listed as open that are fixed, and the Web Serial turntable as future work.
- `docs/DESIGN.md:97-99` describes a four-step stepper; the code has two steps.
- `sidecar/README.md:24` lists four methods of seven, the layout omits `ciclop/`, `media/` and
  `warmup.py`, and `:103-105` recommends PyInstaller where the build uses a standalone
  interpreter.
- `apps/desktop/README.md:20` says the permission handler allows only media; Web Serial is also
  granted.
- `sidecar/monocle_sidecar/models.toml:34-39` describes the walk backend as the two-pass scan.
  `backends/multiview.py:9` says the registry has `commercial_use = false`; it says true.
- Stale docstrings: `pipelines/walk.py:13-15` and `live.py:61-64` say live depth carries into the
  final scan (the cache key includes the input size, so it does not);
  `backends/walkaround.py:5,100,139`; `monocle_eval/engines.py:3`.
- `apps/desktop/src/main/python.ts:15` mentions the removed `slam` extra.
- `apps/desktop/src/shared/ipc.ts:252` says install can resume; `da3/pack.ts:201` wipes the
  folder first.
- `apps/desktop/scripts/bundle-python.mjs:358` says a committed `.gitkeep` keeps
  `resources/models`; the directory is ignored by `.gitignore:21`.

## 7. Coverage

**Read closely**

- Docs: `CLAUDE.md`, `README.md`, `docs/architecture.md`, `docs/HANDOFF.md`, `docs/BUILD.md`,
  `docs/roadmap.md`, `sidecar/README.md`, both package READMEs.
- Protocol: all of `packages/protocol/src`.
- Main and preload: `index.ts`, `window.ts`, `permissions.ts`, `ipcGuard.ts`, `paths.ts`,
  `serial.ts`, `serialPorts.ts`, `sidecar.ts`, `ipc.ts`, `session.ts`, `python.ts`, `updater.ts`,
  `emitter.ts`, `da3/support.ts`, `da3/integrity.ts`, `da3/pack.ts`, `shared/ipc.ts`,
  `shared/jobs.ts`, `preload/index.ts`.
- Renderer: all five stores, every composable, `lib/ciclop/*`, and in `lib` the workflow,
  methods, presets, settings codec, errors, progress, duration, capability, guidance, outputs,
  mesh loading, viewer framing and live-depth model modules; `App.vue`; all components under
  `components/` and `components/ciclop/` except the icon and brand files; the depth worker.
- Sidecar: `__main__.py`, `server.py`, `rpc.py`, `jobs.py`, `errors.py`, `params.py`,
  `progress.py`, `warmup.py`, `registry.py`, `models.toml`, `live.py`, all of `core/`,
  `pipelines/`, `backends/`, `media/`, `rgbd/`, `outputs/`, `ciclop/`, `tracking/`, `fusion/`,
  `finishing/`, `models/weights.py`, `models/depth/`, `models/mask/`, `geometry/pnp.py`,
  `geometry/two_view.py`, `pose/metric_scale.py`, `pose/scale_align.py`.
- Build and release: both workflows, `electron-builder.yml`, the fuses script, the entitlements,
  `bundle-python.mjs`, `fetch-models.mjs`, `build-signed.sh`, the manifests, `pyproject.toml`.
- Tests: the Ciclop tests on both sides, `sidecar.test.ts`, `capture.test.ts`, the settings
  tests, `test_jobs`, `test_rpc`, `test_live_loop`, `test_ciclop_calibrate`.
- Reference sources (public, read only, kept outside the repo): bqlabs/horus-fw (`gcode.c`,
  `protocol.c`, `report.c`, `laser_control.c`, `motion_control.c`, `settings.c`, `defaults.h`,
  README) and the Horus Python sources for laser segmentation, point cloud generation, pattern
  detection, laser triangulation, platform extrinsics, calibration data and profile defaults.

**Skimmed**

- `geometry/bundle.py` (structure, algebra not re-derived), the remaining desktop tests by name,
  about 20 sidecar test files, `docs/DESIGN.md`, `screenshots.mjs`, `bench-live-depth.mjs`, the
  small presentational components (icons, brand mark, status indicator), `styles/`.

**Skipped**

- `pose/loop_closure.py`, `orb_pgo.py`, `pose_graph.py`, `visual_odometry.py`, `gates.py` (code
  the app's scan path does not reach), the body of `LiveWalkFusion`, `monocle_eval` internals,
  `docs/AUDIT.md`, `docs/UX-AUDIT.md`, `docs/SLAM.md`, `docs/OVERHAUL-PLAN.md`, `docs/baseline`
  beyond one data check, `render-brand.mjs`, published release assets, PyPI.

**Not done**

- Nothing was run on hardware, on Windows or Linux, or in a packaged build. The app was not
  launched. No model was loaded on purpose; the sidecar fast tier did load Depth Anything V2
  small through an unmarked test before it was stopped (T1).
- Small snippets (numpy, cv2, PIL, a fake child process for R25) were run from a scratch folder
  outside the repo. Timings in R11 were taken while the machine was under heavy load from
  unrelated processes.
