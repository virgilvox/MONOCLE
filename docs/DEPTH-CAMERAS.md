# Depth cameras: plan

Live scanning with measured depth: no depth model, true millimetres. The first
sensor is the owner's Orbbec Astra Pro, then Kinect v1. Recordings (Stray
Scanner, TUM, ETH3D) already import and fuse through `rgbd/`; this plan adds
live capture and better classical reconstruction. The sources are in
`docs/research/notes/MONOCLE depth cameras/`: `sensor-drivers.md` (drivers,
registration, shipping) and `scanning-methods.md` (pipelines, parameters).

## Where it stands (2026-12-10)

Done and committed:

- `sidecar/native/openni2/build.sh` builds OpenNI2 for Apple Silicon with the
  PS1080 driver patched for the Astra (`2bc5:0401`) and Astra Pro
  (`2bc5:0403`). Apple clang 14 builds it as is.
- `monocle_sidecar/sensors/openni2.py` reads depth over ctypes: 640x480 at
  30 fps in millimetres, mirroring off, the pinhole from the sensor's fields of
  view (fx = fy = 570.3).
- The sensor runs in a helper process, `python -m monocle_sidecar.sensors.serve`,
  that streams frames over a pipe (`sensors/wire.py`) and exits when its
  stdin closes, or 3 s later if the driver hangs while closing.
  `sensors/feed.py` starts it and keeps about 1.5 s of frames; `pairing.py`
  picks the frame nearest a color frame's time or the per-pixel median of a
  still window. `sensors/fake.py` renders Astra-like depth (noise growing with
  the square of distance, nothing under 0.6 m, holes at edges) for tests.
- Sidecar methods `depthSensors` and `depthStream` (job kind `depth`, notes
  `depthPreview`, a new `device` error kind) are wired through main, preload
  and the shared types.
- Setup offers "Depth camera" with "Live depth camera" next to "Import a
  recording". The Scan step then shows the depth camera panel: it finds the
  sensor, previews its depth (near is warm, far is blue, no reading is dark),
  reads out the nearest and middle distance, and says when the object is too
  near, too far or not reading. Development builds can simulate a sensor.
  Checked in the app with the owner's Astra Pro.
- Capture (step 3, the software side). `depthStage` writes the depth nearest
  a staged color frame's grab time (or the median of a still window) as
  `depth_NNNNN.png`, registered into the color camera's pixels
  (`sensors/registration.py`, `sensors/stage.py`), and the first call writes
  `rgbd.json` and the color intrinsics, which makes the folder an RGB-D
  session for `RgbdScanFusion`. The renderer keeps one depth sensor for the
  whole app (`useDepthSensor`, provided by `App.vue`) so the stream outlives
  its panel; Start scan starts the stream if it is not running and waits for
  its first frame, the capture loop calls `depth.stage` after each kept
  frame (`useCaptureLoop`'s `onStaged`), the camera runs at 640x480 and the
  sensor's own color camera is picked when none was, and the AI live mesh is
  off for this method. Registration is the nominal one: the color camera's
  intrinsics from the Astra Pro's published field of view and no baseline
  between the cameras. Whether that lines up on the real sensor, or the
  sensor's own registration does better, is the hardware check still to do.

Measured on the owner's Astra Pro (firmware 5.8.22, ConstShift 200, plugged in
through two Dell dock hubs and a USB 2.0 hub):

- Opens with no root, no kext, no entitlement. The depth interface has no
  macOS driver, so libusb claims it.
- Depth and the UVC color camera stream together at 640x480 (four 6 s runs,
  no dropped depth frame). Through these hubs the driver sometimes logs
  dropped USB packets; plugging into the Mac directly is the first thing to
  try if frames go missing.
- The firmware mirrors depth unless told not to.
- After a program releases the sensor it re-enumerates on USB for about a
  second; `find_devices` waits for it.
- The first frame after start can be empty while the projector comes up.
- Nothing nearer than about 0.6 m reads (the spec minimum, confirmed only
  roughly: an arm in front of it gave 0.2% of pixels).
- The sensor accepts depth-to-color registration, but whether it lines up
  with the UVC camera is not checked yet: the two probes ran seconds apart
  while the sensor was moved.

Not checked yet: depth accuracy against a tape measure, warm-up drift,
registration, the IR stream, emitter control.

## Architecture

**Depth in its own process.** A sensor helper (`python -m
monocle_sidecar.sensors.serve`) owns the device and streams frames to the
sidecar over a pipe: a small header (index, device time, host wall time, size)
and the raw 16-bit depth. Reasons: OpenNI2 is native code that can crash, it
changes the working directory while loading drivers, it claims the device
exclusively, and it has no hot-plug on macOS (a replug needs a fresh
initialize). A crash or a replug then costs one helper restart, not the
sidecar and its jobs. The sidecar keeps the last second of frames in a ring
buffer.

**Color from the renderer.** The Astra Pro's color is an ordinary UVC webcam;
the app already lists it, follows hot-plug, and stages frames. In depth-camera
mode the camera is picked by name ("Astra Pro HD Camera") and asked for
640x480. Each staged color frame carries its capture time (wall clock in ms,
`performance.timeOrigin + performance.now()`); the sidecar writes the depth
frame nearest that time beside it as `depth_NNNNN.png`. Both stamps use the
same system clock. The latency difference between the two streams is measured
once on hardware and subtracted. When the object is still (turntable steps,
the empty scene), the sidecar writes the per-pixel median of the frames in a
short window instead, which also cuts noise.

**Registration.** A session needs depth in the color camera's pixels (the
`rgbd/` contract). In order of preference:

1. The sensor's own depth-to-color registration, if it lines up with the UVC
   image (check with a chessboard: board corners in color against the board's
   depth edges).
2. Software registration from a one-time calibration: depth intrinsics from
   the sensor, color intrinsics and the depth-to-color transform from a
   ChArUco or chessboard seen by both (depth edges or the IR stream if it can
   be read). Stored per sensor serial number.

**Session.** Unchanged format: `frame_*.png`, `depth_*.png`, `intrinsics.json`
(the color camera), `rgbd.json` (`source: "astra-pro"`), and for the
turntable `sensor_poses.json` with `"pose_source": "turntable"` in `rgbd.json`
so the engine trusts those poses outright instead of using them as guesses.

**Protocol.** New sidecar methods: `depthSensors` (is the runtime built, which
sensors are connected), `depthStream` (a job: starts the helper, sends preview
notes with a downsampled depth image and the share of pixels in range, ends on
cancel), and `depthStage` (frame index plus capture time, or a still window:
writes the depth beside the color frame). The renderer's preview shows depth
over the color image and says when the object is closer than 0.6 m.

## Scan modes and engines

1. **Ciclop turntable with the Astra** (most accurate, the first mode to
   build). The board turns in exact steps; at each stop the color frame and
   the median of about 9 depth frames are staged. Poses come from the angles
   and a turn axis calibrated once per camera placement with the chessboard on
   the platform (`ciclop/calibrate.py` already fits the platform from a board
   sweep). Depth is gated to the cylinder above the platform and fused at 2 mm.
   After the turn: self-calibrate the axis from the views, refine with colored
   ICP only when the correction is small (under 1.5 degrees and 3 mm), close
   the loop with a pose graph, fuse again, color, cut and cap the base. The
   Astra stands on its own tripod with the nearest surface at least 0.6 m
   away; the Ciclop's own camera mount is too close.
2. **Hand-held camera.** `RgbdScanFusion` as today for the first guess, then
   frame-to-model: align each frame to a render of the fused model at the last
   pose (`VoxelBlockGrid.ray_cast`, or `RaycastingScene` on an extracted mesh,
   about 30 ms; `cv2.rgbd.FastICPOdometry` does the alignment in about 56 ms).
   Loop closure offline with fragments and a pose graph.
3. **Hand-turned object, fixed camera.** The empty scene's depth is captured
   first; the object is the depth that differs from it by more than about 2 cm
   inside the working volume. Only the object is tracked, against its own
   fused model, with the color term (turned objects are often symmetric).

All three clean depth the same way: drop pixels whose 3x3 depth range exceeds
1.5% of their distance, erode one pixel, bilateral filter for tracking only.
`cv2.kinfu` is not an option: the pip wheel builds it as nonfree and it
refuses to start.

## Order of work

1. **Hardware checks** with the probe tools: depth against a tape measure at
   0.6, 1.0, and 1.5 m; registration against a chessboard; IR stream; emitter
   control; 20 minutes of warm-up drift on a wall; the latency between color
   and depth.
2. **Sensor helper and preview.** Done (see above).
3. **Registration and staging.** Staging is done with nominal registration.
   Left: check it against a chessboard on the real sensor, and the first real
   hand-held Astra scan through `RgbdScanFusion`.
4. **Ciclop turntable with the Astra**, with axis calibration and the
   turntable engine.
5. **Hand-turned mode** with the empty-scene depth mask.
6. **Frame-to-model tracking and loop closure** for hand-held scans.
7. **Shipping.** Bundle the OpenNI2 folder in the app's resources, sign every
   library, and check a notarized build loads the driver. Linux (CMake, a udev
   rule for `2bc5:0403`) and Windows (Orbbec's kernel driver) builds.
8. **Kinect v1** through libfreenect's OpenNI2 driver in the same drivers
   folder (Homebrew has an arm64 build for macOS 12), so it reuses all of the
   above. Kinect v2 stays experimental on Apple Silicon.

What to tell users, from the research: overall size within about 1%, surfaces
to about 1 to 2 mm, details under about 5 mm are lost, and objects under
about 15 cm belong on the Ciclop's laser scan instead.
