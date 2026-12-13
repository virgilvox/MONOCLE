# Camera pose sources for MONOCLE scans, and Depth Anything 3 with given versus self-estimated poses (December 2026)

Research date 2026-12-12. This note covers where each scan's camera poses can come from (Ciclop motor, printed markers, structure from motion, phone AR, the depth camera's tracker, other feed-forward models) and how to feed them into DA3 and fusion. It builds on earlier notes and does not repeat them; facts sourced there are referenced by shorthand. Nothing was run on the GPU or MPS. Read-only work on this machine: installed package source in `sidecar/.venv` (depth_anything_3 0.1.1, opencv-contrib-python 4.10.0.84, pycolmap 3.11.1), plus two sub-second Python imports that listed the `cv2.aruco` and `pycolmap` APIs.

Shorthand:

- `PKG` = installed `sidecar/.venv/lib/python3.12/site-packages/depth_anything_3/` (same code as upstream [src/depth_anything_3](https://github.com/ByteDance-Seed/Depth-Anything-3/tree/main/src/depth_anything_3)).
- `ISSUE n` = https://github.com/ByteDance-Seed/Depth-Anything-3/issues/n
- `DA3PAPER` = [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- `REFINE` = `docs/research/notes/Safe mesh repair and DA3 refinement/unposed_da3_refinement.md` (DA3 settings, chunking, BA hybrid recipe, scale, failure checks).
- `FULLCAP` = `docs/research/notes/Scan quality upgrades and DA3 tools/da3_full_capability.md` (section 3 pose conditioning, section 7 model comparison).
- `USAGE` = `docs/research/notes/da3-correct-usage.md` (inference() API, section 8 on poses and intrinsics).
- `CICLOP` = `docs/research/notes/Scan quality upgrades and DA3 tools/ciclop_laser_and_turntable.md` (Horus calibration, axis error budget).
- `DEPTHQ` = `docs/research/notes/Scan quality upgrades and DA3 tools/depth_camera_quality.md` (section 4: constraint-clean pose sources, fiducial mat design).
- `FFWD` = `docs/research/notes/Scan quality upgrades and DA3 tools/feedforward_models_and_depth_anchoring.md` (MapAnything inputs and numbers).
- `FIXEDCAM` = `docs/research/notes/MONOCLE code and UX audit/fixed_camera_object_scanning.md` (marker turntable, masking, Meshroom turntable advice).
- `PIPE` = `docs/research/notes/MONOCLE code and UX audit/pipeline_patterns_and_review.md` (Record3D and Polycam raw formats).
- `LOCAL` = MONOCLE measurements of 2026-12-12 (DA3-BASE, MPS, 16 views one pass, about 20 s): TUM teddy unposed cameras median 2.4 degrees, depth 20.9 mm after one global scale; true w2c extrinsics plus intrinsics passed in: 14.6 mm with no fit, 12.3 mm with one scale. Middlebury temple/dino (narrow lens, black background) unposed: cameras median 20 degrees off, focal 45 percent short; posed and masked temple noisy but placed, dino unusable. GPU SDF tracker on TUM teddy, object preset: 15.6 mm ATE. Project memory `da3-posed-results`, `gpu-tracker-findings`.
- "[inferred]" marks my reasoning. "[snippet]" marks a statement seen only in a search summary, not in the fetched source.

## 1. DA3 pose-conditioned inference: what it accepts, and what given poses buy

### Takeaway

DA3 takes poses all or nothing: world-to-camera extrinsics plus intrinsics for every view in the pass, or no camera input at all. Partial poses are not supported (maintainer, ISSUE 3), and intrinsics without extrinsics are ignored. Only relative pose and field of view reach the network: translations are re-expressed relative to view 0 and divided by the median camera distance, and the principal point is not encoded. The paper trains pose conditioning on 20 percent of samples and describes no pose-noise augmentation; I found no study of how DA3 degrades with inaccurate input poses. On the paper's benchmarks, DA3-BASE gains most where its own poses are weakest (HiRoom F1 25.9 to 71.4, ScanNet++ 47.2 to 67.8) and least on short dense video (7Scenes 49.9 to 50.6). Locally, true poses cut teddy depth error by 30 percent and turned the Middlebury failure into a usable result. MONOCLE currently never passes poses to DA3.

### Cited Findings

**What the API and network accept (installed 0.1.1 source)**

- `inference()` takes `extrinsics` (N, 4, 4) and `intrinsics` (N, 3, 3); the model forward builds a camera token only `if extrinsics is not None`. [PKG `api.py`, `model/da3.py` line 126](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/api.py)
- `_normalize_extrinsics` multiplies every extrinsic by the inverse of view 0's, then divides translations by the median camera-centre distance, clamped below at 0.1 (`torch.clamp(median_dist, min=1e-1)`). [PKG `api.py` lines 327 to 339](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/api.py)
- The camera encoder converts each w2c to c2w and encodes `[T, quat, fov_h, fov_w]`, with `fov_h = 2 atan((H/2)/fy)` and `fov_w = 2 atan((W/2)/fx)` at the processed image size. cx and cy are not in the encoding. [PKG `model/cam_enc.py`, `model/utils/transform.py` lines 19 to 38](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/model/utils/transform.py)
- The encoded tokens replace the camera-token slot of every view at layer `alt_start`. When a camera token is given, automatic reference-view selection is skipped (the selector runs only when `cam_token` is None), so view 0 stays the reference. Otherwise a learned reference token and a learned source token are used. [PKG `model/dinov2/vision_transformer.py` lines 314 to 331](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/model/dinov2/vision_transformer.py)
- After the forward pass, `_align_to_input_extrinsics_intrinsics` returns early when extrinsics are None (input intrinsics then have no effect at all). Otherwise it replaces the predicted K with the input K (at processed resolution) and runs Umeyama between predicted and input extrinsics, with RANSAC only when there are 10 or more views. With `align_to_input_ext_scale=True` (default) it returns the input extrinsics and divides depth by the fitted scale, so depth comes back in the input poses' units. [PKG `api.py` lines 341 to 365](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/api.py); also `USAGE` sections 1 and 8
- Partial poses: "Our model currently does not support partial pose as input." A contributor suggested putting the learned token in for views without poses; the maintainer replied: "since the network wasn't trained on such cases, we can't guarantee the reliability of the results." [ISSUE 3](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/3)
- DA3METRIC-LARGE has no camera encoder and is not pose-conditioned (ISSUE 188, ISSUE 104; `FULLCAP` section 3). DA3-Streaming takes no poses (ISSUE 264, open).

**Training and published gains**

- "Pose conditioning is randomly activated during training with probability 0.2." With known cameras, the token comes from an MLP on FOV, quaternion and translation; otherwise "a shared learnable token" is used. The paper does not say whether a subset of views can be posed, and does not mention noise added to input poses or any robustness test. [DA3PAPER sections 3.2 and 3.4](https://arxiv.org/html/2511.10647v1)
- DA3-Base, Table 3, without and with pose: HiRoom F1 25.9 / 71.4; ETH3D F1 49.5 / 66.7; DTU Chamfer 2.87 / 2.36 mm; 7Scenes F1 49.9 / 50.6; ScanNet++ F1 47.2 / 67.8. The paper: "Our model shows clear gains on most datasets except 7Scenes, where the limited video setting already saturates performance." [DA3PAPER](https://arxiv.org/html/2511.10647v1)
- With poses, model size matters less (Large DTU 1.23 mm vs Base 2.36 mm, Giant 1.85 mm), and ScaRF-SLAM's measured gain from conditioning on SLAM poses is 1 to 4 points precision and 1 to 3 mm. `FULLCAP` section 3
- Local: teddy depth 20.9 mm unposed after one fitted scale, 14.6 mm with true poses and no fit, 12.3 mm with one scale. Middlebury unposed cameras 20 degrees off and focal 45 percent short; given true cameras, temple placed but noisy. `LOCAL`

**Intrinsics alone, in DA3 and elsewhere**

- DA3 ignores intrinsics without extrinsics (code above; ISSUE 229 via `USAGE` section 1).
- In MapAnything, which does accept intrinsics alone, the multi-view inlier ratio goes 58.6 (images only) to 61.5 (with intrinsics), 76.8 (with poses) and 80.5 (both). Intrinsics alone are a small lever even where supported. `FFWD` Q2, citing [MapAnything](https://arxiv.org/html/2509.13414)

**Noisy input poses**

- A search for DA3 robustness to perturbed input poses found no paper, issue or ablation. The DA3 paper excerpts describe posed and unposed use but no perturbation results. [search, 2026-12-12; DA3PAPER](https://arxiv.org/html/2511.10647v1)

**MONOCLE today**

- The sidecar calls DA3 only as `model.inference(images)` or `model.inference(images, infer_gs=infer_gs)`; no call site passes extrinsics or intrinsics. [`sidecar/monocle_sidecar/backends/multiview.py` line 260](../../../../sidecar/monocle_sidecar/backends/multiview.py); [`sidecar/monocle_sidecar/models/depth/da3_multiview.py` line 44](../../../../sidecar/monocle_sidecar/models/depth/da3_multiview.py)

### Inferences

- **Where given poses help most.** The pattern in Table 3 plus the local runs: the gain tracks how badly DA3 places cameras on its own. It is largest for:
  - wide baselines and sparse views (HiRoom, ScanNet++);
  - turntables, where the static background contradicts the object's motion (section 2);
  - narrow lenses and plain or black backgrounds (Middlebury: unposed fails, posed places).
    It is smallest for short, dense, textured video (7Scenes). Even there, teddy gained 30 percent, so a webcam orbit is still worth posing.
- **Low texture.** No source isolates texture. Since conditioning replaces DA3's own camera estimate, low texture should behave like the black-background case: unposed pose degrades, posed depth still benefits. Depth itself on textureless surfaces is not fixed by poses.
- **Getting intrinsics in without poses.** The calibrated webcam K can only reach the network with extrinsics. Workable route: pass 1 unposed, then bundle adjustment with K fixed (`REFINE` section 3), then pass 2 with the refined extrinsics and the calibrated K. Feeding pass-1 extrinsics back unchanged with only K swapped is cheaper but untested. On a narrow lens, pass-1 translations were estimated with the wrong focal and are probably inconsistent with the true K.
- **Partial poses.** When markers are seen in only some frames:
  - (a) run the posed pass on the posed frames only;
  - (b) place the rest by PnP against points triangulated from the posed frames, then run one posed pass on all;
  - (c) run unposed, Sim(3)-align DA3's cameras to the posed subset (Umeyama on centres, as DA3 does internally), and use the aligned set as the posed input.
    Mixing learned and encoded tokens per view is untested and the maintainer warns against it.
- **Units trap.** Because of the 0.1 clamp, translations given in metres for a short arc (camera centres under 10 cm from view 0, median) are under-normalised: the network then sees a smaller baseline than it was trained on. Pass translations in millimetres, or check that the median centre distance from view 0 is well above 0.1 in the chosen units. The output depth comes back in the same units.
- **Reference view.** With poses, view 0 is the reference and the normalisation origin. Put a sharp, central view first.
- **Principal point.** cx and cy do not condition the network but are used for unprojection, so pass the calibrated K anyway.
- **What each source must deliver is unknown.** A cheap measurement would settle this: perturb teddy's true poses by 0.5, 1, 2 and 5 degrees and 5 to 20 mm, rerun the posed pass, and plot depth error. That gives the pose accuracy below which conditioning stops helping, and how far below DA3's own 2.4 degrees a source must be.

### Gaps

- No published or measured robustness of DA3 to noisy input poses.
- No paper result isolates pose conditioning by scene type (turntable, narrow lens, low texture) or for BASE beyond Table 3.
- Whether conditioning on DA3's own pass-1 cameras plus a calibrated K helps is unmeasured.

## 2. Turntable: poses from the motor angle, calibration, and why image-based pose fails

### Takeaway

On the Ciclop, the motor angle plus a one-time calibration of the platform pose gives every view's camera pose directly. Error comes only from calibration (axis direction and position) and missed steps, which the earlier note bounds at about 0.1 degrees and sub-millimetre for a good calibration, an order of magnitude better than DA3's 2.4 degrees on a good hand-held capture. MONOCLE's own turntable code already found that recovering rotations from images placed only 4 of 24 views. Image-based estimators fail on turntables because the static background says the camera never moved. A 2026 workshop paper shows an off-the-shelf SfM pipeline failing on single-axis sequences, and DA3 merges static rig parts into the object. Masking the static background (black, per the DA3 maintainer) fixes feature SfM and is the documented DA3 advice. The rotating platform top is part of the object frame and should be kept.

### Cited Findings

- **Turntable SfM is a distinct problem.** Kosaka, Higashino and Yamaguchi, "Turntable-Constrained Camera Pose Estimation" (CVPR 2026 Workshops, LY Corporation):
  - In single-axis sequences "all views share a common rotation axis and differ primarily by a single scalar angle".
  - "exploiting this structure during estimation is essential for physically consistent reconstructions".
  - The paper shows a failure mode of an off-the-shelf pipeline and proposes axis-projected rotations, structured essential-matrix estimation and global orbit refinement, "leaving the final minimal solver and robust objective open". No code or arXiv link is listed.
  - [LY research page](https://research.lycorp.co.jp/en/publications/2678); [CVF page](https://openaccess.thecvf.com/content/CVPR2026W/IMW/html/Kosaka_Turntable-Constrained_Camera_Pose_Estimation_CVPRW_2026_paper.html)
- **The same paper's supplement** [snippet] describes a turntable where "the object rotates about a fixed vertical axis while the camera remains static in the world frame", a setup that "intentionally reduces background features". COLMAP's recovered trajectories did not follow the true single circular orbit, and for real sequences the axis was pre-computed from COLMAP absolute rotations. [CVPRW 2026 supplemental](https://openaccess.thecvf.com/content/CVPR2026W/IMW/supplemental/Kosaka_Turntable-Constrained_Camera_Pose_CVPRW_2026_supplemental.pdf) (403 on fetch; numbers not read)
- **MONOCLE's existing turntable path** records the motor angle of every kept frame in `turntable.json`, with the platform pose from the laser calibration when present. Its docstring: "Recovering each view's rotation from the images failed on a real scan (4 of 24 views placed): monocular depth is not consistent enough between views to chain them. Known angles place every view." [`sidecar/monocle_sidecar/ciclop/turntable.py`](../../../../sidecar/monocle_sidecar/ciclop/turntable.py)
- **Static content in DA3 and SfM:**
  - A static counterweight at the same image position merged with the object (ISSUE 68).
  - DA3 "doesn't handle moving objects natively" (ISSUE 173).
  - For fixed matted rigs, the maintainer advises black backgrounds and passing camera poses (ISSUE 14).
  - All three via `FULLCAP` sections 3 and 10.
  - Meshroom's turntable tutorial masks the static background and ignores near-zero-motion matches (`FIXEDCAM` Q6).
- **Calibration and error budget** (not repeated here; see `CICLOP` "Calibration"):
  - Horus fits the platform pose (R, t) from a board sweep. MONOCLE's sweep fits the axis from one corner's circle.
  - Axis tilt δ moves a point at height h by up to h·δ (0.5 degrees gives 1.3 mm at 150 mm; 0.1 degrees gives 0.26 mm).
  - Axis offset e makes opposite views disagree by up to 2e.
  - Motor steps are 0.45 degrees; missed steps accumulate as a seam.
  - Recommended: one bundle adjustment over all board corners in all sweep poses, constrained to a single axis.
  - A per-stop check that board corners on the platter land where the commanded angle predicts flags slip (`DEPTHQ` section 4).
- **Masks are available cheaply on a fixed camera.** A background plate difference plus a crop cylinder around the calibrated axis: MONOCLE already crops meshes to that cylinder. [`sidecar/monocle_sidecar/finishing/crop.py`](../../../../sidecar/monocle_sidecar/finishing/crop.py); `FIXEDCAM` Q6

### Inferences

- **Pose formula.** Let T_cam_plat be the platform frame in camera coordinates from calibration (Horus "platform R, t"). Let θ_i be the motor angle of view i, signed by the motor direction. Define the object frame as the platform frame at θ = 0. Then the DA3 extrinsic (world-to-camera, OpenCV) is T_cam_obj(i) = T_cam_plat · Rz(θ_i), with z the platform axis. Camera centres then lie on one circle about the axis, which suits DA3's Umeyama step (RANSAC from 10 views).
- **Expected accuracy.** At the Ciclop's roughly 320 mm working distance (Horus notebook translation, `CICLOP`), a calibration with axis tilt under 0.1 degrees and axis position under 0.5 mm gives:
  - per-view rotation error at most about 0.1 degrees;
  - camera-centre error under about 1 mm;
  - angle error well under one 0.45 degree step, unless steps are missed.
    That beats DA3's own 2.4 degrees by more than 10 times, so turntable poses should always override DA3's.
- **Calibrating with a printed board, simplest robust recipe:**
  1. Calibrate intrinsics separately with a tilted hand-held ChArUco (`CICLOP`).
  2. Lay a ChArUco board flat on the platter.
  3. Step through a full turn (for example 24 stops) and solve the board pose by PnP at each stop.
  4. Fit the axis direction as the common axis of the relative rotations, and the axis point by a circle fit of the board origin.
  5. Fit the angle scale against commanded angles, and report per-stop residuals.
     A flat board gives the platform plane directly. The existing vertical-board sweep can be bundled the same way.
- **What to mask.** Mask only content that does not rotate: the background, the Ciclop frame, the lasers' housings. The platter and anything printed on it rotate with the object, so they are consistent with the motor poses and add texture, especially a ChArUco on the platter. Set masked pixels to black before DA3, per the maintainer tip.
- **Unposed DA3 on a turntable** is the wrong tool even with masking. With the background blacked out, the turntable becomes the Middlebury case (plain background), where unposed DA3 failed locally. Use motor poses whenever the motor is in the loop.
- **For classical SfM on turntable frames**, skip mapping: give COLMAP the motor poses, triangulate from masked features (`pycolmap.triangulate_points`), and bundle-adjust with pose priors only to absorb calibration error (section 4).

### Gaps

- No measurement of DA3 on a real turntable with and without background masking, posed or unposed.
- The Kosaka paper's quantitative tables were not readable (403); its failure-mode figures are known only from a search summary.
- No published accuracy of axis calibration from a flat board on a hobby turntable; the figures above are inferred from the `CICLOP` error budget.

## 3. Fiducial markers: ArUco, ChArUco and AprilTag mats under the object

### Takeaway

The sidecar already has everything needed. opencv-contrib-python 4.10.0.84 (Apache 2.0) exposes `CharucoDetector`, `ArucoDetector`, `CharucoBoard`, `GridBoard`, the AprilTag 36h11 dictionary, AprilTag-style corner refinement and `SOLVEPNP_IPPE_SQUARE`, so no new dependency is required. AprilTag's own C library is BSD 2-Clause if ever wanted. Per-marker accuracy is distance and angle dependent:

- In a 2026 ray-traced benchmark modelling the Logitech C270 at 640x480 with 50 mm markers at 0.5 to 1.5 m, AprilTag angles were about 0.1 degrees off, while ArUco depth had a 24.2 mm bias and 14.7 mm spread.
- A Vicon study of AprilTag found about 1 cm error facing the tag, growing sharply with camera yaw.

A board with dozens of corners should be much better than one tag, but I found no published webcam board accuracy at 0.3 to 1 m, so it must be measured (the Ciclop's commanded angles are a ready ground truth). Markers give metric scale for free from the printed square size. Phone scanners such as Qlone use a printed mat in exactly this role.

### Cited Findings

- **Sidecar check** (2026-12-12, sub-second import): `cv2.__version__` 4.10.0. `cv2.aruco` has `CharucoDetector`, `ArucoDetector`, `CharucoBoard`, `GridBoard`, `DICT_APRILTAG_36h11`, `DICT_4X4_50`, `estimatePoseCharucoBoard`, `interpolateCornersCharuco`, `calibrateCameraCharuco`, `CORNER_REFINE_APRILTAG` and `CORNER_REFINE_SUBPIX`. `cv2` has `solvePnPGeneric`, `SOLVEPNP_IPPE_SQUARE`, `calibrateHandEye`, `calibrateRobotWorldHandEye` and `drawFrameAxes`. The sidecar pins opencv-contrib-python to 4.10 for a macOS 11 wheel. No sidecar module uses aruco yet. [`sidecar/pyproject.toml` lines 19 to 24, 51 to 52](../../../../sidecar/pyproject.toml); grep of `sidecar/monocle_sidecar`
- **Licences:**
  - The opencv-contrib-python wheel metadata says "License: Apache 2.0"; the bundled OpenCV binary is under Apache 2.0 and the packaging scripts under MIT. [installed `opencv_contrib_python-4.10.0.84.dist-info/METADATA` and `LICENSE-3RD-PARTY.txt`; upstream PyPI page](https://pypi.org/project/opencv-contrib-python/4.10.0.84/)
  - AprilTag 3 is BSD 2-Clause, copyright the University of Michigan. [AprilRobotics/apriltag LICENSE](https://github.com/AprilRobotics/apriltag/blob/master/LICENSE.md)
- **FMAC (2026)**, ray-traced synthetic ground truth. Camera modelled on the "Logitech HD C270, 640x480, 50 mm markers, 500 to 1500 mm depth":
  - ArUco: detection 100 percent; X std 5.4 mm, Y std 3.8 mm, Z std 14.7 mm, Z mean bias 24.2 mm (overestimated); errors grow with distance, "much more accurate between 500 and 900 mm"; yaw error cyclic with about 90 degree period.
  - AprilTag: detection 99.74 percent; X and Y mean bias 0.62 mm; angles about 0.1 degrees mean absolute error; detects to 1500 mm.
  - STag: detection 84.27 percent; angular spread "significantly higher".
  - TopoTag: detection 57.65 percent; translation about 0.1 mm (X, Y) and 0.7 mm (Z), but only 500 to 1000 mm.
  - Conclusion: TopoTag most accurate in translation; AprilTag best in angles.
  - [FMAC arXiv 2601.07723](https://arxiv.org/html/2601.07723v1)
- **Abbas et al., "Analysis and Improvements in AprilTag Based State Estimation" (Sensors 2019)**, Vicon ground truth, camera 30 to 70 cm from the tag:
  - Facing the tag centre: "around 1.0 cm" error in x and "around 0.40 cm" in y.
  - At yaw 110 degrees and 70 cm: "around 16 cm for x = ±20 cm whereas at x = 0 cm, the error is only around 2 cm".
  - "the angular rotation of the camera (yaw angle) about its vertical axis is the primary source of error".
  - [PMC6960891](https://pmc.ncbi.nlm.nih.gov/articles/PMC6960891)
- **Aliani et al., "Optimising Camera-ChArUco Geometry ..." (Sensors 2026)**, OpenCV ChArUco plus PnP on a RealSense D435 RGB stream at 1920x1080, 15 mm squares, 25 to 60 cm, angles to ±60 degrees, stepper-motor ground truth:
  - "frontal views minimized mean error but exhibited higher variability";
  - oblique views reduce variability at the cost of larger mean error;
  - "Increasing working distance reduced repeatability, most prominently for depth-related components".
  - Per-setting numbers are only in figures.
  - [MDPI Sensors 26(4) 1310](https://www.mdpi.com/1424-8220/26/4/1310)
- **Earlier notes on markers:**
  - ChArUco corners are more accurate than marker corners and tolerate occlusion (`CICLOP`).
  - The classical ChArUco detector degrades in low light and motion blur (Deep ChArUco, `DEPTHQ` section 4).
  - Commercial scanners use marker turntables and coded targets: Revopoint, EinScan, ReconstructMe (`FIXEDCAM` Q3, `DEPTHQ` section 4).
  - Chequered paper under the object helps colour-aided trackers (ISPRS 2017, `DEPTHQ` section 4).
- **Qlone** [snippet]:
  - The classic mode uses a printed black-and-white checkerboard mat as the tracking marker, with an AR dome guiding the user around the object or the user turning the mat.
  - Mat scans process on the phone in seconds.
  - The standard mat limits objects to about 15 x 15 cm; larger mats print at A3 to A0.
  - Print tips: keep the white margins, use non-glossy, thick paper.
  - A newer mat-free iOS mode processes in Qlone's cloud.
  - [Qlone FAQ](https://www.qlone.pro/faq); [Qlone FAQ on DEV](https://dev.to/qlone/qlone-3d-scanner-faq-1lhj)

### Inferences

- **Mat design for MONOCLE:**
  - An A3 ChArUco board (for example 9 x 6 squares of 40 mm, AprilTag 36h11 or 4x4 markers) with a clear centre area for the object, so corners stay visible around it.
  - The ChArUco interpolated corners give better accuracy than marker corners; the AprilTag family gives better angle estimates per marker if markers are used alone.
  - Ask the user to measure one printed square with calipers or a ruler and enter it: home printers often scale pages, and the scale of every pose follows that number.
- **Per-frame pose quality to expect** (estimate; must be measured): at 0.4 to 0.8 m with 20 or more corners and a calibrated C270, sub-degree rotation and a few mm translation per frame, worst at grazing angles. The single-tag numbers above (0.1 degrees angle, 1 cm or worse translation) are the floor for a lone tag; a board averages many corners and has a long baseline across the image.
- **Validate on the Ciclop.** Put the mat on the platter, step through known angles, and compare PnP rotation differences against commanded angles. This gives MONOCLE's own per-frame accuracy table with no extra hardware.
- **Rejection rules per frame:**
  - fewer than about 8 to 12 corners;
  - reprojection RMS above about 1 px;
  - IPPE ambiguity, where the two solutions have similar error at frontal views;
  - motion blur (Laplacian variance relative to neighbours).
- **Refine the marker poses jointly.** Rather than trusting single-frame PnP, put all frames' corner observations into one bundle adjustment with the board as a fixed rigid object (`pycolmap.bundle_adjustment`, or OpenCV's calibration machinery). This removes per-frame jitter and gives a consistent ring of cameras.
- **The mat also helps DA3 and SfM unposed**: it is rigid, textured and moves with the object when the user turns it. Its plane is a scale and flatness check on DA3's output.
- **Partial visibility** (views from low elevations, the object occluding the board): handle with section 1's options (b) or (c).

### Gaps

- No published per-frame pose accuracy for a ChArUco or AprilTag board seen by a 640x480 or 1280x720 webcam at 0.3 to 1 m.
- The Kalaitzakis et al. 2021 real-world comparison of ARTag, AprilTag, ArUco and STag ([J. Intell. Robot. Syst.](https://link.springer.com/article/10.1007/s10846-020-01307-9)) was paywalled; its numbers were not read.
- Qlone's mat details come from search summaries of its FAQ, not a fetched page.

## 4. Structure from motion poses and hybrid DA3 plus bundle adjustment pipelines

### Takeaway

Classical SfM alone is a poor default for MONOCLE's 16 to 60 frame object captures:

- On sparse object views it fails often: CO3D AUC@30 at 10 frames is 25.3 for COLMAP with SuperPoint and SuperGlue, against 88.2 for VGGT feed-forward and 91.8 after VGGT plus BA.
- It wins only on many overlapping textured views, at higher cost: 77 percent of ETH3D views within 1 degree and 5 cm, against 47 percent for DA3, at 87.5 s.

The installed pycolmap 3.11.1 runs on macOS 12 CPU but has no global mapper (GLOMAP-style global mapping arrived with COLMAP 4.0, whose wheels need macOS 14). The right use of COLMAP in MONOCLE is as a bundle adjuster around feed-forward or known poses:

1. DA3 unposed.
2. LightGlue matches with ALIKED or DISK, restricted to neighbours by DA3's poses.
3. pycolmap bundle adjustment with the webcam K fixed.
4. A posed DA3 second pass.

The step-by-step recipe is `REFINE` section 3; this section adds the licence and runtime picture. The same BA, seeded with motor or marker poses and pose priors, absorbs calibration error for sections 2 and 3.

### Cited Findings

- **VGGT Table 1**, camera pose AUC@30 on 10 random frames per scene (RealEstate10K / CO3Dv2 / time on one H100):
  - Colmap+SPSG 45.2 / 25.3 / about 15 s; PixSfM 49.4 / 30.1 / well over 20 s.
  - PoseDiff 48.0 / 66.5; DUSt3R 67.7 / 76.7; MASt3R 76.4 / 81.8 / about 9 s; VGGSfM v2 78.9 / 83.4 / about 10 s.
  - CUT3R 75.3 / 82.8; FLARE 78.8 / 83.3; Fast3R 72.7 / 82.5.
  - VGGT feed-forward 85.3 / 88.2 / about 0.2 s; VGGT with BA 93.5 / 91.8 / about 1.8 s.
  - [VGGT arXiv 2503.11651](https://arxiv.org/html/2503.11651)
- **2026 NVS pose benchmark** on ETH3D (percent of views within 1 degree and 5 cm): DA3 47.22, COLMAP with 8192 features 77.39 at 87.5 s, MASt3R-SfM 31.40. The paper's conclusion: feed-forward initialisation plus classical refinement is the best efficiency and accuracy trade-off. `REFINE` section 3, citing [arXiv 2603.20428](https://arxiv.org/html/2603.20428)
- **Installed pycolmap 3.11.1 API** (listed 2026-12-12):
  - `Sift` and `SiftExtractionOptions`; `match_exhaustive`, `match_sequential`, `match_spatial`, `match_vocabtree`;
  - `incremental_mapping`, `IncrementalPipelineOptions`, `triangulate_points`;
  - `PosePrior`, `PosePriorCoordinateSystem`, `PosePriorBundleAdjustmentOptions`, `create_pose_prior_bundle_adjuster`;
  - `estimate_and_refine_absolute_pose`, `estimate_sim3d_robust`, `estimate_ba_covariance`;
  - `undistort_images`, `stereo_fusion`.
  - No global mapper is exposed.
- **pycolmap wheels**: 3.11.1 is the last with macosx_11_0_arm64; 3.12.6 and later ship only macosx_14_0_arm64. COLMAP 4.0.0 added ALIKED and LightGlue via ONNX and integrated GLOMAP as a global mapper. `REFINE` section 3, citing [PyPI](https://pypi.org/project/pycolmap/#files) and the [COLMAP changelog](https://colmap.github.io/changelog.html)
- **Matcher and feature licences** (GitHub API, 2026-12-12, plus earlier notes):
  - LightGlue Apache-2.0 [cvg/LightGlue](https://github.com/cvg/LightGlue).
  - XFeat Apache-2.0 [verlab/accelerated_features](https://github.com/verlab/accelerated_features).
  - RoMa code MIT [Parskatt/RoMa](https://github.com/Parskatt/RoMa).
  - DISK Apache-2.0 and ALIKED BSD-3-Clause; SuperPoint "follows a different, restrictive license" (`REFINE` section 3, citing the LightGlue README).
  - MASt3R "is licensed under the Creative Commons Attribution-NonCommercial-ShareAlike 4.0 license" [naver/mast3r LICENSE](https://github.com/naver/mast3r/blob/main/LICENSE).
  - The archived standalone pycolmap repo is BSD-3-Clause [colmap/pycolmap](https://github.com/colmap/pycolmap).
- **Speed data points:**
  - LightGlue on CPU (i7 10700K) runs about 20 pairs per second at 512 keypoints (`REFINE` section 3).
  - VGGT-X's epipolar alignment got most of BA's gain in 1.78 min against 157 min for full BA on hundreds of views (`REFINE` section 3).

### Inferences

- **Runtime for 16 to 60 webcam frames on the M1** (estimate, unmeasured):
  - DA3 passes: one 16-view pass is about 20 s, so 16 frames cost about 40 s for two passes. 60 frames need chunking (`REFINE` section 2): about 4 to 5 chunks per pass, roughly 3 min for two passes.
  - Matching: pairs within about ±4 to 5 orbit neighbours give about 100 pairs for 16 frames and about 300 for 60, so 5 to 15 s of LightGlue on CPU plus feature extraction.
  - BA over a few thousand tracks: seconds in pycolmap.
  - Total: about 1 min for 16 frames and about 3 to 4 min for 60, dominated by DA3.
- **Expected accuracy:** on a well-textured orbit, BA from DA3's 2.4 degree start should reach VGGT-plus-BA territory (sub-degree). On black or plain backgrounds, BA has fewer matches and may not converge; fixing K is what corrects DA3's focal error there. No object-scale measurement exists, so measure on teddy against ground truth (see project memory `verify-against-ground-truth`).
- **Pure COLMAP as a fallback** (`incremental_mapping` on SIFT with sequential matching) is worth offering only for long, textured, overlapping captures such as rooms with 60 or more frames. There it is the most accurate classical option, needs no GPU, and is BSD licensed.
- **With known poses** (turntable or mat), skip mapping:
  1. Build a reconstruction with the given cameras.
  2. Run `triangulate_points` on matched features.
  3. Run a pose-prior bundle adjustment that lets poses move only within the calibration's expected error.
     This refines calibration drift without trusting images over the motor.
- **Licence-clean stack:** pycolmap (BSD), LightGlue (Apache), ALIKED (BSD-3) or DISK (Apache) or XFeat (Apache). Avoid SuperPoint and MASt3R-SfM as defaults.

### Gaps

- No measured runtime of SIFT, ALIKED or LightGlue on an M1 CPU under torch 2.4.1.
- No published BA-on-DA3 result at object scale.
- Whether `incremental_mapping` in 3.11.1 uses `PosePrior` entries during mapping, or only in the separate pose-prior bundle adjuster, was not checked in source.

## 5. Phone poses: ARKit and ARCore from Record3D, Stray Scanner, Polycam and NeRF Capture

### Takeaway

Phone AR poses are metric and locally good, but they drift globally:

- ARKit drift was about 0.02 m per second against motion capture.
- In a 2026 Vicon test, translational RPE stayed under 5 cm and relative ATE under 1 percent in 9 of 10 sequences.
- An AR anchor drifted 25.1 cm after the user walked away and returned.

For a 30 to 60 s object orbit, expect centimetre-level drift. ARKit poses are good as metric scale and as an initialisation, not as final poses for millimetre detail; Polycam's raw export is the exception, since its poses are globally optimised. All four apps export per-frame poses plus intrinsics, and nerfstudio's importers show the formats are simple. Import path: convert ARKit camera-to-world (OpenGL axes) to OpenCV world-to-camera, refine with section 4's bundle adjustment, then run a posed DA3 pass. With `align_to_input_ext_scale`, DA3's depth then comes out in metres.

### Cited Findings

- **Kim et al., "A Benchmark Comparison of Four Off-the-Shelf Proprietary Visual-Inertial Odometry Systems" (Sensors 2022)**, ARKit on an iPhone 12 Pro Max with OptiTrack ground truth:
  - RPE 0.02 to 0.04 m/s.
  - End-point drift 0.02 to 0.26 m over 50 to 69 m loops.
  - Abstract: "a drift error of about 0.02 m per second".
  - [PMC9785098](https://pmc.ncbi.nlm.nih.gov/articles/PMC9785098/)
- **MobileEgo Anywhere (2026)** [snippet], ARKit on an iPhone Pro against a 30-camera Vicon: relative ATE below 1 percent in nine of ten sequences, and "translational RPE remains below 5 cm throughout". The outlier was a short, fast spinning sequence. Table values not read (PDF too large to fetch). [arXiv 2605.05945](https://arxiv.org/pdf/2605.05945)
- **"Here to Stay"** [snippet]: mean anchor drift 25.1 cm for ARKit and 4.8 cm for ARCore after walking away and returning; drift "frequently greater than 5 cm" on smartphones. [arXiv 2109.14757](https://arxiv.org/pdf/2109.14757)
- **Stray Scanner format** (app MIT-licensed, [strayrobots/scanner](https://github.com/strayrobots/scanner)):
  - `odometry.csv` columns: `timestamp`, `frame`, `x`, `y`, `z` (metres from session start), `qx`, `qy`, `qz`, `qw`, then per-frame `fx`, `fy`, `cx`, `cy` and the distortion centre.
  - `rgb.mp4` in HEVC; `depth/` as 16-bit PNG, 256x192, millimetres; `confidence/` with values 0 to 2; optional `distortion/` lookup tables; `imu.csv` with accelerometer (m/s²) and gyro (rad/s).
  - The format document does not state the pose direction or axis convention.
  - [Stray format.md](https://github.com/strayrobots/scanner/blob/main/docs/format.md)
- **Record3D:**
  - The `.r3d` metadata holds `poses` as (qx, qy, qz, qw, x, y, z) per frame.
  - nerfstudio converts them with scalar-last quaternions straight into its camera-to-world `transform_matrix` and reads `K` transposed (`np.array(metadata["K"]).reshape((3, 3)).T`).
  - [nerfstudio record3d_utils.py](https://github.com/nerfstudio-project/nerfstudio/blob/main/nerfstudio/process_data/record3d_utils.py)
  - The streaming library is LGPL-2.1 [marek-simonik/record3d](https://github.com/marek-simonik/record3d). More on the format is in `PIPE`.
- **nerfstudio importers:**
  - Record3D: "uses the iPhone's LiDAR sensors to calculate camera poses, so COLMAP is not needed".
  - Polycam: raw data export with "Developer settings" enabled and "A LiDAR enabled iPhone or iPad"; "Polycam's poses are globally optimized which make them more robust to drift".
  - Spectacular AI's VISLAM "is more robust than purely image based methods (e.g., COLMAP)".
  - [nerfstudio custom data docs](https://docs.nerf.studio/quickstart/custom_dataset.html)
- **NeRF Capture** (MIT, last pushed December 2023) collects or streams "posed images to InstantNGP", with depth when the device has LiDAR. Offline mode writes a zip "in the format that InstantNGP expects"; online mode streams over CycloneDDS. [jc211/NeRFCapture](https://github.com/jc211/NeRFCapture)
- **Polycam raw export contents** (keyframes with images, corrected images, cameras and depth; developer mode; only captures made after enabling it): `PIPE`

### Inferences

- **Convention conversion.** ARKit and nerfstudio poses are camera-to-world with OpenGL camera axes (x right, y up, camera looking down negative z). DA3 wants OpenCV world-to-camera: flip the camera's y and z axes (right-multiply by diag(1, -1, -1, 1)), then invert. This is the usual convention, but it is from background knowledge, so verify on one capture by reprojecting LiDAR depth into a neighbouring frame. A wrong convention is the documented cause of "worse with poses" results (ISSUE 169, `FULLCAP` section 3).
- **Intrinsics.** Use per-frame intrinsics (Stray `odometry.csv`, Record3D since 1.10), scaled to the exported image size; Stray's depth is 256x192 against a much larger RGB frame.
- **Drift handling.** For a 30 to 60 s orbit at 0.5 m, ARKit drift of about 0.02 m/s locally, with partial cancellation on a closed path, plausibly means 1 to 3 cm of inconsistency between the first and last views. That is larger than DA3's own unposed error at that range, so do one of:
  - run section 4's BA on the phone frames with ARKit poses as priors and the phone K fixed; or
  - use Polycam's globally optimised raw poses.
    Then pass the poses to DA3.
- **LiDAR depth.** For phone captures with LiDAR, sensor depth is a better geometry source than DA3 depth. DA3 or PromptDA are then densifiers (`FFWD` Q2), and ARKit poses feed fusion directly after refinement.
- **ARCore.** The four apps above are iOS-only. For Android, no equivalent raw-pose export with a documented format was found in this pass.

### Gaps

- No ARKit accuracy study at object scale (a 0.5 m orbit around a tabletop object) was found; the numbers above are room and corridor scale.
- No documented pose convention in the Stray format doc; Record3D's convention is known only through nerfstudio's code.
- No source tested ARKit poses as DA3 conditioning.

## 6. Depth camera (Astra Pro): tracker poses, known poses and IMU

### Takeaway

The Astra series has no IMU, so depth-camera poses come from the turntable, a marker mat, or MONOCLE's GPU SDF tracker. Per the owner's decision, the turntable and the mat are the default and SDF tracking is opt-in. With a working depth sensor (±3 mm at 1 m), DA3 is not the geometry source, so feeding tracker poses into DA3 has little purpose. Tracker poses (15.6 mm ATE on teddy) are also no better than what DA3 needed for its 14.6 mm posed result. The sensible directions are:

- known poses into fusion directly;
- known poses converted to the colour camera for texturing;
- DA3 only to fill holes the sensor cannot see, conditioned on the same known poses.

### Cited Findings

- Orbbec's Astra series page: depth "Up to 640X480@30fps", depth FOV H58.4° V45.5°, range 0.6 to 8 m, "Precision: ±3mm @ 1m", interface USB 2.0, and the IMU entry given as "N/A". [Orbbec Astra series](https://www.orbbec.com/products/structured-light-camera/astra-series/)
- Owner decision (2026-12-11): depth-camera pose source is "Both, markerless opt-in": the Ciclop motor angle and the printed marker mat are the default, and markerless SDF tracking ships off by default because of the Microsoft and Samsung SDF-tracking patents. Project memory `monocle-owner-decisions`; patent analysis in `docs/research/notes/SDF tracking core and patents/patents.md`
- **GPU SDF tracker**, measured against ground truth:
  - TUM teddy object preset 15.6 mm ATE (depth only); ICL kt2n room 5.3 mm; TUM long_office 22.7 mm.
  - A relocalised pose can be 140 mm off.
  - Re-fusing teddy at tracked poses gave more detail (3.2 mm) than fusing at TUM's mocap poses, which have a capture-to-camera offset.
  - Project memory `gpu-tracker-findings`
- ScaRF-SLAM is the measured template for SLAM poses fed into DA3: 6-keyframe submaps, per-frame scale, about 2 cm per 10 m indoors. `FULLCAP` section 3
- Constraint-clean pose sources for the depth path, the IR-to-colour extrinsic and the time-offset step for converting colour-frame marker poses to depth frames: `DEPTHQ` sections 4 and 5.

### Inferences

- **Do not route depth-camera geometry through DA3.** Sensor depth at 0.6 to 1 m is a few mm, against DA3-BASE's 12 to 15 mm even with perfect poses.
- **Where DA3 can help the depth path:**
  - fill-in for black, shiny or too-near surfaces the Astra misses, conditioned on the turntable or mat poses converted to the colour camera, with a low fusion weight (`CICLOP` fusion weights);
  - colour-only scans when the sensor is unplugged.
- **Turntable plus Astra:** register the Astra to the platform once (PnP on the board in its IR or registered colour image, `CICLOP`), then T_depth_obj(i) = T_depth_plat · Rz(θ_i). Fusion then needs no tracking at all.
- **Tracker poses as a cross-check, not a source.** Where SDF tracking is enabled, compare its poses with the motor or mat poses per frame. A disagreement over a few mm or tenths of a degree flags slip, missed steps or a moved mat, without the tracker driving fusion by default.
- **No IMU** means no gravity prior from the device. The platform plane (turntable) or the mat plane gives "up" for levelling instead, as `finishing/level.py` already does from the axis.

### Gaps

- No measurement of DA3 conditioned on SDF-tracker poses.
- Whether the Astra Pro's IR stream can see a printed ChArUco well enough for PnP with the projector on was not checked (`CICLOP` gaps).

## 7. Other feed-forward models that take or produce poses, and their licences

### Takeaway

Among models that accept poses, only two have weights usable as a default:

- **DA3-BASE / DA3-SMALL (Apache-2.0):** all-or-nothing poses.
- **MapAnything's Apache checkpoint:** per-view optional intrinsics, poses and depth, so partial poses and intrinsics alone are supported.

The rest are non-commercial or images-only:

- VGGT-1B is CC BY-NC 4.0, and VGGT-1B-Commercial is gated under a custom licence; neither takes poses.
- π³ takes images only; its card says BSD 2-Clause "for academic use" and "for commercial use, please contact the authors", and the README calls the weights strictly non-commercial.
- π³-X takes priors but is CC BY-NC 4.0.
- MASt3R and MASt3R-SfM are CC BY-NC-SA 4.0.

On object benchmarks, VGGT leads pose estimation (CO3D AUC@30 88.2 feed-forward, DTU AUC3 79.2 against DA3-BASE's 60.1). With poses given, though, DA3-BASE (2.36 mm DTU) is competitive with VGGT (1.44) and π³ (1.72), and much better than MapAnything (3.97). That supports the plan: DA3-BASE plus the best external poses available.

### Cited Findings

- **Hugging Face licence tags** (API, 2026-12-12):
  - `depth-anything/DA3-BASE` apache-2.0 [HF](https://huggingface.co/depth-anything/DA3-BASE).
  - `facebook/map-anything-apache` apache-2.0 and `facebook/map-anything` cc-by-nc-4.0 [HF](https://huggingface.co/facebook/map-anything-apache).
  - `facebook/VGGT-1B` cc-by-nc-4.0; `facebook/VGGT-1B-Commercial` "other", gated manually, licence name `vggt-aup-license` [HF](https://huggingface.co/facebook/VGGT-1B-Commercial).
  - `yyfz233/Pi3` bsd-2-clause; `yyfz233/Pi3X` cc-by-nc-4.0 [HF](https://huggingface.co/yyfz233/Pi3).
- **π³ model card:** "For academic use, this project is licensed under the 2-clause BSD License. For commercial use, please contact the authors". Input is images only (B × N × 3 × H × W); outputs include camera-to-world `camera_poses`. [HF yyfz233/Pi3](https://huggingface.co/yyfz233/Pi3). The upstream README marks Pi3 and Pi3X weights "Strictly Non-Commercial" and says Pi3X adds optional poses, intrinsics and depth (earlier survey `docs/research/notes/Real time fusion and depth models/multiview_models_and_learned_slam.md`). The two statements conflict; treat the stricter one as binding.
- **VGGT** code is under the "VGGT License" with an acceptable use policy [facebookresearch/vggt LICENSE](https://github.com/facebookresearch/vggt/blob/main/LICENSE.txt). The paper does not take known cameras as input ("we do not assume known camera parameters for the input frames", novel-view section). [VGGT](https://arxiv.org/html/2503.11651)
- **MapAnything API:** per-view optional `intrinsics` or `ray_directions`, `depth_z`, `camera_poses` (OpenCV cam2world) and `is_metric_scale`; mixed inputs per view allowed; if any view has a pose, view 0 must too. Gains with inputs are in section 1. `FFWD` Q2
- **Object-scale numbers:**
  - CO3Dv2 AUC@30 (10 frames): VGGT 88.2, VGGT+BA 91.8, MASt3R 81.8, VGGSfM v2 83.4 (section 4 table).
  - DTU pose AUC3: DA3-Giant 94.1, VGGT 79.2, π³ 62.5, DA3-Base 60.1, MapAnything 6.50.
  - DTU Chamfer mm (unposed / posed): DA3-Base 2.87 / 2.36, VGGT 2.05 / 1.44, π³ 3.28 / 1.72, MapAnything 7.91 / 3.97.
  - DA3PAPER tables via `FULLCAP` section 7. No model reports CO3D and DTU on one protocol together with DA3.
- **Running on this machine:** VGGT and MapAnything are unmeasured on MPS under torch 2.4.1; MLX ports need macOS 14. `FFWD` Q6

### Inferences

- **Default:** DA3-BASE, posed whenever any external pose source exists, and unposed plus BA otherwise.
- **MapAnything-apache** is the one licence-clean model that accepts partial poses and intrinsics alone, which fits the "marker visible in some frames" case. It is heavier (ViT-G encoder) and weaker on DTU, so it is a trial, not a default. Test it only after the DA3 posed path is measured, and as a single heavy job.
- **VGGT-1B-Commercial** is the strongest licence-usable pose estimator for unposed captures. It could be a pose source for DA3 (VGGT cameras into DA3 posed), but it is gated, unmeasured on MPS, and DA3 plus BA is likely close (VGGT's own BA gain is about 3.6 AUC points on CO3D).
- **Non-commercial weights** (VGGT-1B, π³, π³-X, MASt3R-SfM, DA3-Large/Giant) stay opt-in downloads with the licence shown, matching the existing DA3-Large pattern (`monocle-owner-decisions`).

### Gaps

- No benchmark compares DA3-BASE, VGGT, π³ and MapAnything on CO3D or another turntable-like object set under one protocol, posed and unposed.
- The π³ licence conflict (card versus README) is unresolved.

## 8. Recommended pose source per MONOCLE mode, with expected accuracy

### Takeaway

Use the most physical pose source the mode has, feed it to both fusion and DA3, and use images only to refine it:

- motor angle for the Ciclop;
- printed ChArUco or AprilTag mat for fixed-camera and hand-held object scans;
- phone AR poses for imports;
- DA3 unposed plus bundle adjustment only when nothing else exists.

Expected pose accuracy runs from about 0.1 degrees (calibrated turntable) through sub-degree (marker mat or BA-refined orbit) to about 2 to 3 degrees (DA3 alone on a good orbit) and 20 degrees (DA3 alone on narrow-lens or plain-background captures).

### Cited Findings

- **Pose accuracy anchors:**
  - DA3-BASE unposed 2.4 degrees median on teddy, 20 degrees on Middlebury (`LOCAL`).
  - Given true poses, DA3-BASE depth improves 30 percent on teddy (`LOCAL`) and 18 percent on DTU (DA3PAPER).
  - Turntable calibration error budget: `CICLOP`.
  - Single-tag marker accuracy: section 3.
  - ARKit drift: section 5.
  - SDF tracker 15.6 mm ATE on teddy: section 6.
  - COLMAP against DA3 on ETH3D: section 4.
- **Owner constraints:** the capture mode is the user's per-scan choice, with no auto-detect; known pose is the default for depth scans; non-commercial weights stay opt-in. Project memory `monocle-owner-decisions`
- **Existing code:**
  - `pose/base.py` defines a `PoseEstimator` interface returning (N, 4, 4) world-from-camera poses with an `extrinsics()` inverse for fusion [`sidecar/monocle_sidecar/pose/__init__.py`](../../../../sidecar/monocle_sidecar/pose/__init__.py).
  - The Ciclop webcam path already uses known angles (`ciclop/turntable.py`).
  - DA3 is never called with poses (section 1).

### Inferences

The figures below are estimates built from the cited anchors. Each must be measured on MONOCLE's own captures before it is shown to users.

- **Ciclop turntable, webcam (laser or photo):**
  - Pose source: motor angle with the calibrated platform pose. Check per stop with a board on the platter, and optionally run a pose-prior BA on masked features.
  - Expected: about 0.1 degrees and under 1 mm after a good calibration; missed steps show as stop-check residuals.
  - DA3: posed pass with the static background masked to black, 10 or more views per pass (RANSAC), translations in mm, depth returned in mm. Laser points stay the metric reference (`CICLOP`).
  - Avoid: unposed DA3 and image-only SfM.
- **Fixed webcam with a hand-turned lazy susan or plate (no motor):**
  - Pose source: ChArUco or AprilTag mat on the plate, PnP per frame, then joint BA over all corners.
  - Expected: sub-degree and a few mm per frame (unmeasured; validate on the Ciclop).
  - DA3: posed pass with the static background masked; scale from the printed square.
  - Fallback without a mat: masked in-object features plus DA3 unposed plus BA. Weak, and flagged as such.
- **Hand-held webcam orbit of an object (camera moves):**
  - Pose source: the mat if present (same as above, plus the partial-visibility handling of section 1).
  - Without a mat: DA3 unposed, then LightGlue with ALIKED or DISK, then pycolmap BA with K fixed, then a DA3 posed second pass.
  - Expected: about 2 to 3 degrees before BA on textured scenes, likely sub-degree after (unmeasured at object scale). Plain backgrounds and narrow lenses can fail before BA; the focal check in `REFINE` section 6 catches that.
  - Scale: the mat, or one user-entered length.
- **Room scan with a webcam:**
  - Pose source: DA3 unposed in overlapping chunks (`REFINE` section 2), then BA. For long textured captures, COLMAP `incremental_mapping` with sequential matching is a CPU fallback.
  - Expected: rooms are where DA3's own poses are weakest (HiRoom F1 25.9 unposed), so BA plus a posed pass matters most here.
  - Scale: one known length.
- **Phone import (Record3D, Stray, Polycam raw, NeRF Capture):**
  - Pose source: ARKit poses, converted from OpenGL camera-to-world to OpenCV world-to-camera, then BA with the ARKit poses as priors (Polycam raw poses are already globally optimised).
  - Expected: cm-level drift before BA; metric scale throughout.
  - Geometry: LiDAR depth plus fusion where present, DA3 posed for colour-only phones.
- **Depth camera (Astra Pro) object on the Ciclop or a mat:**
  - Pose source: motor angle or mat (default, per the owner), with the colour-to-depth extrinsic.
  - Expected: as for the turntable and mat above.
  - DA3: hole filling only.
  - SDF tracker: opt-in, and a cross-check when enabled.
- **Depth camera hand-held or room:**
  - Pose source: a mat where it fits. Otherwise the SDF tracker, opt-in (5 to 23 mm ATE on the benchmark set), or colour-only SfM on keyframes with depth-free triangulation (`DEPTHQ` section 4).
  - DA3: not needed for geometry.

**Measurements that should come before shipping these defaults:**

1. A DA3 pose-noise sweep on teddy (section 1).
2. Mat PnP accuracy against Ciclop commanded angles (section 3).
3. The DA3 posed pass on a masked Ciclop capture against laser points (section 2).
4. BA-refined unposed poses on teddy against ground truth (section 4).

### Gaps

- Every accuracy figure in the list above is inferred; none of the recommended pipelines has been run end to end on MONOCLE captures.
- No source gives ARKit or marker accuracy at the 0.3 to 1 m object scale MONOCLE works at.
