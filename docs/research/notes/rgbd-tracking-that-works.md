# RGB-D tracking and fusion that actually works

Research notes, December 2026. Goal: find what a homegrown pipeline must do to match the RGB-D scanners that produce good results, for (1) a handheld depth camera moving around an object and (2) an object on a turntable in front of a fixed depth camera.

Our two failures, for context:

- (a) Frame-to-keyframe odometry on TUM `freiburg3_teddy` (2,339 frames, every 2nd used) drifted into ghosted duplicates over the loop.
- (b) On a YCB Berkeley rig turntable recording (object turning, room static), whole-frame tracking locked onto the static room and the object never fused.

Every claim below has a source URL. Where a value came from source code instead of a paper, the file is cited. Where a number could not be confirmed from a primary source, that is stated.

Caveat on sources: the PDFs of KinectFusion, BundleFusion, Choi 2015 and several benchmark papers are compressed and could not be read as text with the tools allowed for this task. Their parameters are taken from faithful open implementations (OpenCV `rgbd` KinFu, Open3D, InfiniTAM, ElasticFusion source) and from secondary summaries, which are marked as such.

---

## 1. KinectFusion and its descendants

### 1.1 The core loop

KinectFusion tracks each new depth frame against a surface raycast from the fused TSDF model (frame-to-model), not against the previous frame, using coarse-to-fine ICP; the model is only updated when tracking succeeds.

- Microsoft's SDK docs describe the pipeline as depth conversion, pose tracking "relative to the initial starting frame" by iterative alignment, integration into a voxel volume, and raycasting the volume from the sensor pose. `AlignDepthFloatToReconstruction` (depth to model) "provides more accurate camera tracking results" than `AlignPointClouds`, and in `ProcessFrame` "the reconstruction is only updated if the camera tracking is successful." https://learn.microsoft.com/en-us/previous-versions/windows/kinect-1.8/dn188670(v=ieb.10)
- The paper's own abstract describes tracking "the live depth frame relative to the global model using a coarse-to-fine iterative closest point (ICP) algorithm." https://www.microsoft.com/en-us/research/publication/kinectfusion-real-time-dense-surface-mapping-tracking/
- DVO-SLAM's paper reports PCL KinFu averaging 0.297 m ATE on the freiburg1 sequences (versus 0.034 m for DVO-SLAM), so plain fixed-volume KinectFusion is not a drift-free answer on long handheld sequences (secondary summary of Kerl et al. IROS 2013). https://raw.githubusercontent.com/changh95/visual-slam-roadmap/main/level-04-rgbd-slam/dvo.md

### 1.2 Reference parameters (OpenCV `rgbd` KinFu, a direct reimplementation)

From `Params::defaultParams()` in https://raw.githubusercontent.com/opencv/opencv_contrib/4.x/modules/rgbd/src/kinfu.cpp:

| Parameter                             | Value                                                                                        |
| ------------------------------------- | -------------------------------------------------------------------------------------------- |
| Pyramid levels / ICP iterations       | 3 levels, `{10, 5, 4}` (finest first)                                                        |
| ICP correspondence distance threshold | 0.1 m                                                                                        |
| ICP normal angle threshold            | 30 degrees                                                                                   |
| Volume                                | 3 m cube, 512 voxels per side, voxel = 3/512 m (about 5.9 mm)                                |
| TSDF truncation                       | 7 voxels (about 4 cm)                                                                        |
| Bilateral filter                      | kernel 7 px, sigma spatial 4.5 px, sigma depth 0.04 m                                        |
| Depth truncation                      | off by default (0), comment says it "can help in some scenes"                                |
| Max TSDF weight                       | 64 frames                                                                                    |
| Raycast step                          | 0.25 voxel                                                                                   |
| On ICP failure                        | `if(!success) return false;` no pose update, no integration, no raycast; volume is not reset |

`coarseParams()` uses `{5, 3, 2}` iterations, 128 voxels, truncation 2 voxels.

Data association is projective (each input pixel is matched to the model pixel it projects onto), with distance and normal gates, and a point-to-plane error. InfiniTAM's depth tracker shows the same structure: back-project, transform, project into the model view, bilinear lookup, reject holes, gate by distance, point-to-plane residual `b = n . (p_model - T p)`, accumulate a 6x6 normal system. https://raw.githubusercontent.com/victorprad/InfiniTAM/master/InfiniTAM/ITMLib/Trackers/Shared/ITMDepthTracker_Shared.h

### 1.3 InfiniTAM

Defaults in https://raw.githubusercontent.com/victorprad/InfiniTAM/master/InfiniTAM/ITMLib/Utils/ITMLibSettings.cpp:

- Scene: `sceneParams(0.02f, 100, 0.005f, 0.2f, 3.0f, false)` which by InfiniTAM's argument order is mu (truncation) 0.02 m, max weight 100, voxel 5 mm, frustum 0.2 to 3.0 m.
- Tracker: `type=extended,levels=rrbb,useDepth=1,minstep=1e-4,outlierSpaceC=0.1,outlierSpaceF=0.004,numiterC=20,numiterF=50,tukeyCutOff=8,framesToSkip=20,framesToWeight=50,failureDec=20.0`.
- `useBilateralFilter = false`; `behaviourOnFailure = FAILUREMODE_IGNORE` (options: ignore, relocalise, stop integration).

Level semantics from https://raw.githubusercontent.com/victorprad/InfiniTAM/master/InfiniTAM/ITMLib/Trackers/ITMTrackerFactory.h and https://raw.githubusercontent.com/victorprad/InfiniTAM/master/InfiniTAM/ITMLib/Trackers/Interface/ITMDepthTracker.cpp: the levels string is read right to left into `levels[0..N-1]`, level 0 is full resolution and the highest level is coarsest, `r` = rotation only, `b` = both. So `rrbb` means the two coarsest levels solve rotation only and the two finest solve full 6 DoF. The plain ICP tracker defaults are `rrrbb`, outlier distance 0.01 (coarse) to 0.002 (fine), iterations interpolated per level.

Tracking failure detection (same `ITMDepthTracker.cpp`): a linear SVM over four features (log normalised Hessian determinant twice, final residual, inlier percentage) gives `TRACKING_GOOD`, `POOR` or `FAILED`. This is the published approach of Kähler et al. 2016.

InfiniTAM v3 adds a keyframe random-ferns relocaliser (Glocker et al.) and globally consistent reconstruction by rigid submaps whose relative poses are optimised. https://arxiv.org/abs/1708.00783

### 1.4 ElasticFusion

README defaults (https://raw.githubusercontent.com/mp3guy/ElasticFusion/master/README.md): depth cutoff `-d` 3 m, surfel confidence 10, relative ICP/RGB weight `-i` 10, local loop closure residual 5e-05, inlier count 35000, covariance 1e-05, global loop closure photometric threshold 115, fern threshold 0.3095, `-ftf` switches to frame-to-frame RGB tracking (default is frame-to-model).

Tracking internals (https://raw.githubusercontent.com/mp3guy/ElasticFusion/master/Core/Utils/RGBDOdometry.cpp):

- Pyramid iterations: 10 at the finest level, 5 and 4 at the coarser two (3 at finest in fast mode).
- Joint ICP + photometric: `A = A_rgbd + w^2 A_icp`, `b = b_rgbd + w b_icp` with `w = icpWeight` (10).
- RGB term: `maxDepthDeltaRGB = 0.07`, `maxDepthRGB = 6.0`, per-level gradient thresholds 5, 3, 1.
- Optional SO(3) pre-alignment at the coarsest level from a rotation-only image alignment, used to initialise rotation before ICP.
- If the RGB-tracked translation jumps more than 0.3 m, the pose reverts to the previous one.

Frame-level logic (https://raw.githubusercontent.com/mp3guy/ElasticFusion/master/Core/ElasticFusion.cpp):

- Tracks against the predicted active model.
- Failure: covariance diagonal above 1e-4 marks `trackingOk = false`; more than 10 consecutive failures sets `lost`.
- Fusion only runs `if (!rgbOnly && trackingOk && !lost)`.
- Fusion weight is reduced with inter-frame motion (capped by `largest = 0.01`, min weight 0.5), so fast frames count less.
- Global loop closure and relocalisation through randomised ferns; local loop closure by registering the inactive model to the active model (10 ICP iterations) with covariance, inlier count and residual gates, then a deformation graph.

README failure modes: "you cannot move the sensor extremely fast because this violates the assumption behind projective data association"; motion blur and rolling shutter make it worse; it needs 30 Hz live; loop closure relies on appearance-based fern recognition.

### 1.5 Kintinuous

https://raw.githubusercontent.com/mp3guy/Kintinuous/master/README.md: tracking is RGB-only (`-r`) or combined ICP+RGB (`-ri`); volume `-s` default 6 m with shifting; loop closure needs `-od` (online deformation) and uses DBoW place recognition with RANSAC inlier threshold 0.35 and a 30 s throttle between closures. Same warnings: 30 Hz required, no fast motion because of projective association, rolling shutter and unsynchronised cameras on PrimeSense hurt.

### 1.6 BundleFusion (global, not frame-to-model)

Secondary summary (https://raw.githubusercontent.com/changh95/visual-slam-roadmap/main/level-04-rgbd-slam/bundlefusion.md, project page https://graphics.stanford.edu/projects/bundlefusion):

- Every frame is matched (SIFT) against all previous frames, not just recent ones.
- Correspondence filters: Kabsch residual below 0.02 m, spanned area above 0.032 m^2, dense reprojection check on 80x60 images below 0.075 m; after each solve, pairs with residual above 0.05 m are dropped.
- Hierarchical optimisation: chunks of 11 frames (overlap 1) bundle-adjusted locally, one keyframe per chunk into a global optimisation; sparse feature term plus dense photometric (luminance gradient) and point-to-plane terms, the dense weight ramped up linearly.
- TSDF with 4 mm voxels; when poses change, the 10 frames with the largest pose change are de-integrated and re-integrated each new frame. This is how it avoids ghosting after a pose correction.
- TUM ATE: fr1/desk 1.6 cm, fr2/xyz 1.1 cm, fr3/office 2.2 cm, fr3/nst 1.2 cm.

### 1.7 Colour terms

- Steinbrucker et al. 2011 (photometric RGB-D odometry) and Park et al. 2017 (hybrid photometric + geometric) are the two methods in Open3D's RGB-D odometry; the docs say the Park 2017 hybrid "is more accurate in our test on benchmark datasets and is thus the recommended method." https://www.open3d.org/docs/release/tutorial/pipelines/rgbd_odometry.html
- Colored ICP (Park 2017) objective is `(1 - delta) E_C + delta E_G`; the tutorial shows point-to-plane alone gets fitness about 0.97 yet planar surfaces visibly "slip" while colour locks them; multiscale schedule voxel radius 0.04/0.02/0.01 with 50/30/14 iterations. https://www.open3d.org/docs/release/tutorial/pipelines/colored_pointcloud_registration.html
- DVO (Kerl et al.) stacks photometric and depth residuals and weights them with a Student t-distribution (nu = 5) using IRLS, which handles outliers without hand-tuned thresholds (secondary summary). https://raw.githubusercontent.com/changh95/visual-slam-roadmap/main/level-04-rgbd-slam/dvo.md

---

## 2. Open3D

### 2.1 Tensor dense SLAM (`t.pipelines.slam`, `examples/python/t_reconstruction_system/dense_slam.py`)

- Loop per frame: `track_frame_to_model(input, raycast, depth_scale, depth_max, odometry_distance_thr)`, compose pose, `integrate`, then `synthesize_model_frame` (raycast depth and colour) as the next reference. https://raw.githubusercontent.com/isl-org/Open3D/main/examples/python/t_reconstruction_system/dense_slam.py
- The example has no failure check: every frame is integrated. (Same file.)
- `TrackFrameToModel` defaults: `depth_max = 3.0`, `depth_diff = 0.07`, `method = PointToPlane`, criteria `{6, 3, 1}` iterations coarse to fine, identity initial guess (it does not even use a constant-velocity prediction; there is a TODO). https://raw.githubusercontent.com/isl-org/Open3D/main/cpp/open3d/t/pipelines/slam/Model.h and https://raw.githubusercontent.com/isl-org/Open3D/main/cpp/open3d/t/pipelines/slam/Model.cpp
- Raycast weight threshold defaults to `min(frame_id, 3)`. (Model.cpp)
- Default config: voxel 0.0058 m (3/512), block count 40000, depth 0.1 to 3.0 m, depth scale 1000, hybrid odometry, fragment size 100, loop interval 10, colored ICP registration, RANSAC global registration. https://raw.githubusercontent.com/isl-org/Open3D/main/examples/python/t_reconstruction_system/default_config.yml

### 2.2 Tensor RGB-D odometry (`t.pipelines.odometry`)

https://raw.githubusercontent.com/isl-org/Open3D/main/cpp/open3d/t/pipelines/odometry/RGBDOdometry.h:

- Methods: `PointToPlane` (KinectFusion), `Intensity` (Steinbrucker 2011), `Hybrid` (Park 2017).
- `OdometryLossParams`: `depth_outlier_trunc = 0.07`, `depth_huber_delta = 0.05`, `intensity_huber_delta = 0.1` (Huber robust loss on both terms).
- `RGBDOdometryMultiScale` defaults: iterations `{10, 5, 3}` coarse to fine, depth scale 1000, `depth_max = 3.0`; convergence relative rmse/fitness 1e-6.

### 2.3 Legacy odometry

`OdometryOption` defaults: iterations `{20, 10, 5}` (coarse to fine), `depth_diff_max = 0.03`, `depth_min = 0`, `depth_max = 4.0`. https://raw.githubusercontent.com/isl-org/Open3D/main/cpp/open3d/pipelines/odometry/OdometryOption.h and https://www.open3d.org/docs/release/tutorial/pipelines/rgbd_odometry.html (also mentions a `minimum_correspondence_ratio` failure check).

### 2.4 Offline reconstruction system (`examples/python/reconstruction_system`)

Four steps: make fragments, register fragments, refine registration, integrate scene. https://www.open3d.org/docs/release/tutorial/reconstruction_system/system_overview.html

Default config (https://raw.githubusercontent.com/isl-org/Open3D/main/examples/python/reconstruction_system/initialize_config.py and https://raw.githubusercontent.com/isl-org/Open3D/main/examples/python/reconstruction_system/config/tutorial.json):

| Key                                    | Default                          |
| -------------------------------------- | -------------------------------- |
| `n_frames_per_fragment`                | 100                              |
| `n_keyframes_per_n_frame`              | 5                                |
| `depth_min` / `depth_max`              | 0.3 / 3.0 m                      |
| `voxel_size` (registration)            | 0.05 m                           |
| `depth_diff_max`                       | 0.07 m                           |
| `preference_loop_closure_odometry`     | 0.1                              |
| `preference_loop_closure_registration` | 5.0                              |
| `tsdf_cubic_size`                      | 3.0 m (fragment voxel = 3/512 m) |
| `icp_method`                           | `color`                          |
| `global_registration`                  | `ransac`                         |

**make_fragments** (https://raw.githubusercontent.com/isl-org/Open3D/main/examples/python/reconstruction_system/make_fragments.py):

1. Within each 100-frame fragment, every consecutive pair `(s, s+1)` is registered with `compute_rgbd_odometry` and `RGBDOdometryJacobianFromHybridTerm` (Park 2017), identity init. These are certain edges.
2. Every pair of keyframes (every 5th frame) inside the fragment is also registered; non-adjacent pairs are initialised by a 5-point essential-matrix estimate from OpenCV feature matches. Successful ones are added as uncertain (loop closure) edges.
3. Pose graph optimised per fragment.
4. Fragment integrated into a `ScalableTSDFVolume` with voxel `3.0/512` m (about 5.9 mm) and `sdf_trunc = 0.04` m, exported as a point cloud.

**optimize_posegraph** (https://raw.githubusercontent.com/isl-org/Open3D/main/examples/python/reconstruction_system/optimize_posegraph.py): Levenberg-Marquardt, `edge_prune_threshold = 0.25`, `max_correspondence_distance` = `depth_diff_max` (fragments) or `voxel_size * 1.4` (scene), `preference_loop_closure` 0.1 (fragment) or 5.0 (scene), reference node 0. Edge pruning plus line-process weighting is the Choi et al. CVPR 2015 robust optimisation (https://openaccess.thecvf.com/content_cvpr_2015/html/Choi_Robust_Reconstruction_of_2015_CVPR_paper.html).

**register_fragments** (https://raw.githubusercontent.com/isl-org/Open3D/main/examples/python/reconstruction_system/register_fragments.py):

- Downsample at `voxel_size` (0.05), normals radius 2x voxel, FPFH radius 5x voxel (max 100 neighbours).
- Adjacent fragments `(s, s+1)`: initialise from the odometry chain, refine with ICP.
- All other fragment pairs: global registration (RANSAC over FPFH, `distance_threshold = 1.4 * voxel`, `ransac_n = 4`, edge length checker 0.9, distance checker, 1,000,000 iterations / 0.999 confidence; or FGR).
- Reject if identity or if `information[5,5] / min(|source|, |target|) < 0.3` (overlap too small).

**refine_registration** (https://raw.githubusercontent.com/isl-org/Open3D/main/examples/python/reconstruction_system/refine_registration.py): multiscale ICP at `[voxel, voxel/2, voxel/4]` with `[50, 30, 14]` iterations; colored ICP uses the per-scale voxel as the correspondence distance; others use `1.4 * voxel`.

**integrate_scene**: re-integrates all RGB-D frames with the final poses into one TSDF. (System overview page above.)

Reported results: the system overview page reports no quantitative numbers.

---

## 3. What "working" looks like on TUM

Sequence facts (https://cvg.cit.tum.de/data/datasets/rgbd-dataset/download):

| Sequence                  | Duration | Length   | Avg trans. vel. | Avg ang. vel. | Extent               |
| ------------------------- | -------- | -------- | --------------- | ------------- | -------------------- |
| fr3/teddy                 | 80.79 s  | 19.807 m | 0.248 m/s       | 20.410 deg/s  | 2.06 x 2.00 x 1.05 m |
| fr3/long_office_household | 87.09 s  | 21.455 m | 0.249 m/s       | 10.188 deg/s  | 5.12 x 4.89 x 0.54 m |

fr3/teddy description: "The Asus Xtion sensor was moved around a teddy bear in two rounds at different heights." So the sequence is two full loops. At 2,339 frames in 80.8 s (about 29 Hz), using every 2nd frame gives about 1.7 cm and 1.4 degrees of mean motion per processed frame, with peaks several times that.

ATE RMSE on fr3/long_office_household (cm), from the table in Liu et al. RKD-SLAM (https://arxiv.org/html/1711.05166v1): ElasticFusion 1.7, BundleFusion 2.2, Kintinuous 3.0, DVO-SLAM 3.5, RGB-D SLAM 3.2, MRSMap 4.2. ORB-SLAM2 1.0 per RGBDTAM (https://arxiv.org/pdf/1703.00754, via search extract).

ATE RMSE on fr3/teddy: a value of 4.9 cm appears in both the RKD-SLAM and RGBDTAM tables, but the column it belongs to could not be confirmed from readable text (https://arxiv.org/html/1711.05166v1, https://arxiv.org/pdf/1703.00754). Several systems have a "-" (failure or not reported) on that row. Treat "about 2 to 5 cm ATE, no visible doubling" as the working bar for teddy; a ghosted duplicate is typically many centimetres or degrees of loop error, an order of magnitude off.

Other reference points: BundleFusion fr3/office 2.2 cm (summary above). PROFusion's table gives ElasticFusion 1.7 and BundleFusion 2.2 cm on fr3_office. https://arxiv.org/html/2509.24236

TUM data handling that silently breaks a pipeline (https://cvg.cit.tum.de/data/datasets/rgbd-dataset/file_formats, https://cvg.cit.tum.de/data/datasets/rgbd-dataset/tools):

- Depth PNG scale is 5000 per metre, 0 = invalid.
- Depth is already reprojected into the colour camera, 1:1 pixel correspondence.
- fr3 colour and IR are already undistorted; calibrated fr3 intrinsics are fx 535.4, fy 539.2, cx 320.1, cy 247.6. The ROS default 525/525/319.5/239.5 is about 2 to 3 percent off in focal length for fr3.
- Colour and depth streams are not synchronised; `associate.py` pairs them by timestamp with max difference 0.02 s. Pairing by file index is wrong.
- `evaluate_ate.py` aligns trajectories by SVD before computing ATE.

---

## 4. Turntable scanning with a fixed depth camera

### 4.1 The physics of the problem

Microsoft's KinectFusion docs: a moving sensor in a static scene and a static sensor with a moving object "are equivalent", but for a static sensor you must "isolate the object from the environment using the depth thresholds", or "mask the environment around the object ... by setting pixels around the object in the input depth image to 0 depth"; the tips repeat "Mask out background pixels to only focus on the object when scanning small objects with a static sensor." The static-sensor case is "much less robust" because there is less varied data. The Explorer sample's depth sliders (0.35 to 8 m) exist "for things such as background or foreground removal." https://learn.microsoft.com/en-us/previous-versions/windows/kinect-1.8/dn188670(v=ieb.10)

If any static structure stays in the tracked set, rigid alignment explains the frame with zero motion (the room is bigger and more textured than the object), which is exactly our failure (b).

### 4.2 Commercial tools

- **Skanect / Structure**: Object scene default box 0.6 x 0.6 x 0.6 m; Body about 1 m cube. https://support.structure.io/article/317-can-i-use-structure-core-with-ios . For turntables, "turn Track Loss Detection off"; use Limit to stop at a fixed rotation time (for example 1 rpm); larger box means lower resolution. https://support.structure.io/article/388-what-do-all-of-these-settings-do
- Skanect's author (Nicolas Burrus) on the Skanect forum: a failed turntable scan was because "The bounding box includes fixed parts (e.g the support of the table, which does not rotate with the object)"; "if your turntable is quite slow, it should still track ok"; a too-small object cannot be tracked; "Skanect cannot track a purely planar object." Users recommend keeping the box tight to the turntable and model. https://groups.google.com/g/skanect/c/yvO_X36xoq0 . The mechanism: Skanect is KinectFusion-style, so only geometry inside the box exists in the model and only that geometry gets correspondences; a tight box is the background mask.
- **Structure tracking loss advice**: stay within the preset's range (Body preset loses tracking beyond about 1 m), move slowly, avoid reflective/black objects and IR sunlight; small objects may "not anchor tracking well", add tracking objects to the scene. https://support.structure.io/article/395-why-do-i-keep-losing-tracking . The SDK has CloseRange and RoomScanning presets. https://support.structure.io/article/417-structure-sdk-ios-release-notes
- **RecFusion**: features page lists multi-sensor capture, a fixed scanning booth setup, and re-localisation, with no public detail on turntable tracking. https://www.recfusion.net/index.php/en/features
- **ReconstructMe, Artec, itSeez3D**: no public technical description of turntable tracking was found. itSeez3D's public material only says it fuses Structure Sensor depth with colour and processes in the cloud (https://3dprint.com/7738/itseez3d-3d-scanning-app/).
- **Shining3D turntable scanners** require a turntable calibration step with markers on the platter, and treat markers off the turntable as interference to be removed. https://docs.shining3d.com/optimscan-q12/1.0.8/en-us/turntable-calibration/ and https://docs.shining3d.com/optimscan-q12/1.0.8/en-us/turntable-scanning/

### 4.3 Patents

- **Toyota / TUM, US10755433B2** (object scanning with RGB-D): fit the support plane, extrude it along its normal into a prism around the object, project the prism to an image mask (foreground = object only); track with dense photometric RGB-D odometry, coarse-to-fine Gauss-Newton, because KinectFusion-style ICP "handles symmetric or featureless objects poorly"; keyframes every about 10 to 15 degrees or 10 cm; loop closure after about 330 degrees of rotation, then g2o pose graph. Works with a turntable without markers. https://patents.google.com/patent/US10755433B2/en
- **VanGogh Imaging / Samsung, US11170224B2** (keyframe object scanning): per-pixel labels (background, noise, object, unknown) with large flat regions labelled as table; pose from ICP against a TSDF-rendered anchor depth map plus ORB corner/edge features against reference keyframes; a logistic-regression classifier on dense error ratios and ORB match count validates each pose and detects drift; on loss, start a new model and merge later. https://patents.google.com/patent/US11170224
- **HP, US20180136320A1** (turntable peripheral): take a background scan before the object is placed (also at tilted turntable positions) to separate object from surface and turntable; motor-driven positioning commands. https://patents.google.com/patent/US20180136320A1/en

### 4.4 Academic and dataset practice

- **BigBIRD / YCB rig (our turntable data)**: 5 RGB-D sensors (NP1 to NP5) and 5 DSLRs on an arc; the turntable rotates in 3 degree steps, 120 positions, 600 RGB-D images per object. The rig ships `calibration.h5` (intrinsics, transforms from every camera to reference NP5) and per-position `poses/NP5_<angle>_pose.h5` (reference camera to turntable frame), plus segmentation masks (`masks/NP*_*.pbm`, generated from the object models). Depth maps are in units of 100 micrometres, not millimetres. "By combining the calibration relative transformations with the reference-to-table transformations" every image has a known pose. https://rll.berkeley.edu/bigbird/access.html , YCB rig reuse: https://arxiv.org/pdf/1502.03143 . A chessboard on the turntable is used to merge clouds as it turns (secondary, BigBIRD paper https://www.cs.cornell.edu/~hema/rgbd-workshop-2014/papers/Singh.pdf).
- **ContactDB** (turntable with fixed RGB-D): least-squares turntable plane fit plus colour thresholding to segment, then ICP per view; a circle fit over turntable positions interpolates poses where ICP fails. https://arxiv.org/abs/1904.06830 (via search extract)
- **Lu et al. 2020**: calibrate camera-to-turntable once with a chessboard, crop each cloud to a box above the board, use known capture positions; Colored ICP only to merge the upright and upside-down passes. https://ar5iv.labs.arxiv.org/html/2011.08771
- **Turntable axis calibration** with the scanner and a checkerboard: Man et al., IEICE 2019. https://www.jstage.jst.go.jp/article/transinf/E102.D/9/E102.D_2019EDP7043/_article/-char/en
- Photogrammetry has the same failure: Meshroom's turntable tutorial notes features are detected on the static background, which confuses the solver. https://meshroom-manual.readthedocs.io/en/latest/tutorials/turntable/turntable.html

### 4.5 Summary of how they stop the background dominating

1. Crop to a volume that contains only the object (Skanect box, KinectFusion volume, prism over the support plane, cylinder over the platter). With frame-to-model projective ICP, pixels with no model surface get no correspondence, so the crop is also the tracking mask.
2. Zero out depth outside the mask before tracking (Microsoft docs), including the turntable top and its static support.
3. Use the known turntable pose when you have it (BigBIRD/YCB, calibrated turntables), then refine with ICP restricted to the object, or skip ICP.
4. Prefer photometric or colored terms for rotationally symmetric objects (Toyota patent, Park 2017).
5. Disable "tracking lost" heuristics tuned for handheld motion (Structure advice).

---

## 5. Practical parameters for robust handheld object scans

- **Frame rate**: process every frame at 30 Hz. ElasticFusion and Kintinuous READMEs both say tracking degrades below 30 Hz; Microsoft: "Dropped frames can adversely affect tracking, as a dropped frame can effectively lead to twice the translational and rotational movement between processed frames," and "aim to process at the same frame rate as the Kinect sensor (30fps)."
- **Motion**: projective association assumes small inter-frame motion (ElasticFusion README). Microsoft: "Small, slow movement in both translation and rotation." Motion-weighted fusion (ElasticFusion, `largest = 0.01`) and pose jump rejection (0.3 m) guard against bad frames.
- **Initialisation**: coarse levels rotation-only (InfiniTAM `rrbb`) or SO(3) pre-alignment (ElasticFusion) give a better basin before full 6 DoF.
- **Drift control, local**: track against the fused model, not a single keyframe (KinectFusion, ElasticFusion, Open3D t.slam). Frame-to-model averages noise, so each step sees a cleaner reference; frame-to-keyframe re-anchors to one noisy frame each time the keyframe changes.
- **Drift control, global**: a loop around an object always needs loop closure. Options in proven systems: Open3D fragments (100 frames, keyframe loop edges every 5 frames, FPFH + RANSAC between all fragment pairs, robust pose graph with edge pruning 0.25, then re-integrate all frames); BundleFusion (11-frame chunks, global sparse+dense BA, de-integrate and re-integrate); ElasticFusion (fern place recognition and deformation); DVO-SLAM (entropy-ratio keyframes, metric loop candidates, g2o); Toyota patent (loop after about 330 degrees). Re-integrating after optimisation is what removes ghosting; fusing on the fly with drifted poses bakes in the duplicate.
- **Keyframe spacing**: Toyota patent about 10 to 15 degrees or 10 cm; RKD-SLAM new keyframe at 45 degrees view change or 0.5 x mean depth (https://arxiv.org/html/1711.05166v1).
- **Failure detection**: every serious system gates integration on tracking quality: OpenCV KinFu (ICP success), Microsoft (only integrate on success), ElasticFusion (covariance, 10-frame lost counter), InfiniTAM (SVM on Hessian determinant, residual, inlier ratio), VanGogh patent (logistic regression on dense error ratios and feature matches), Open3D legacy (`minimum_correspondence_ratio`), Open3D fragment registration (information-matrix overlap ratio below 0.3 rejected).
- **Depth range and noise**: structured-light axial noise grows with the square of depth (Nguyen et al. 2012, https://computer.org/csdl/proceedings-article/3dimpvt/2012/4873a524/12OmNAlvHUP ; derivation in https://ar5iv.arxiv.org/html/1505.01936 , which gives 8.2 mm per pixel of disparity error at 0.6 m and 51.1 mm at 1.5 m). PrimeSense sensors "typically exhibit significant depth distortion at ranges greater than three meters" (Teichman et al. RSS 2013, https://cs.stanford.edu/people/teichman/rss2013.html). Proven defaults cap depth at 3 m (Open3D t, ElasticFusion, InfiniTAM) or 4 m (Open3D legacy odometry). For object scans, keep the object at 0.5 to 1.2 m and clip integration depth tight around it (Skanect Object box 0.6 m; Open3D t default min 0.1 m, offline min 0.3 m). Zhou, Miller and Koltun show that handheld consumer depth also has low-frequency distortion that rigid alignment cannot fully remove. https://openaccess.thecvf.com/content_iccv_2013/html/Zhou_Elastic_Fragments_for_2013_ICCV_paper.html
- **Depth preprocessing**: bilateral filter for normals and tracking (OpenCV KinFu kernel 7, sigma 4.5 px, 0.04 m), raw depth for integration in the original KinectFusion design; InfiniTAM leaves bilateral off by default. Invalid depth (0) must be excluded everywhere, not treated as near.
- **Voxel and truncation**: about 4 to 6 mm voxels with 3 to 4 cm truncation for a 3 m volume (OpenCV KinFu 5.9 mm / 4.1 cm; Open3D fragments 5.9 mm / 4 cm; InfiniTAM 5 mm / 2 cm; BundleFusion 4 mm). A 0.6 m object box at 512 voxels gives about 1.2 mm.
- **Planar or featureless scenes**: depth-only ICP slips on planes (Open3D colored ICP tutorial; Microsoft: a single planar wall will not track; Burrus: cannot track a planar object). Add colour (Park 2017 hybrid) or clutter.

---

## 6. What the vendors and repos say about failure modes

- Microsoft KinectFusion: needs depth variation; planar scenes fail; slow movement; dropped frames double motion; IR-absorbing or reflective surfaces drop out; if tracking breaks, realign to the last tracked pose. https://learn.microsoft.com/en-us/previous-versions/windows/kinect-1.8/dn188670(v=ieb.10)
- ElasticFusion and Kintinuous: fast motion breaks projective association; 30 Hz needed; appearance-based loop closure can miss or be wrong; regressions possible after refactor. (READMEs above.)
- Open3D: colour and depth must be synchronised and registered; check intrinsics (falls back to PrimeSense defaults); visualise depth before running; multithreading can crash on macOS. https://www.open3d.org/docs/release/tutorial/reconstruction_system/system_overview.html . The t.slam example integrates every frame with no failure check (dense_slam.py), so it inherits drift silently.
- InfiniTAM: default `FAILUREMODE_IGNORE`, so out of the box it also fuses bad frames unless you switch to relocalise or stop integration. (ITMLibSettings.cpp)
- Structure/Skanect: tracking loss from distance outside preset, speed, reflective/black objects, IR sunlight, tiny objects, planar objects, static parts inside the bounding box. (Support articles and forum above.)
- VanGogh patent: drift detection is an explicit classifier, and on loss the system starts a new submodel and merges later rather than corrupting the existing one. https://patents.google.com/patent/US11170224

---

## 7. Diagnosis of our two failures

**(a) fr3/teddy ghosting.** Likely contributors, in order:

1. No global loop closure plus on-the-fly fusion. Two full loops around the bear guarantee accumulated error at loop closure; every working system either closes loops (fragments + pose graph, BundleFusion, ElasticFusion ferns, DVO-SLAM) and then re-integrates, or it ghosts.
2. Frame-to-keyframe instead of frame-to-model: keyframe switches restart from a single noisy frame.
3. Halved frame rate (about 15 Hz) doubles motion per step on a sequence with 20 deg/s average rotation, twice long_office.
4. Data handling: fr3 intrinsics (535.4/539.2, not 525), depth scale 5000, timestamp association (0.02 s), invalid-depth handling.
5. No integration gate on tracking quality.

**(b) YCB turntable.** The room was in the tracked set. Fix in order of reliability: use the shipped turntable poses (calibration.h5 plus poses/*.h5, depth in 100 micrometre units, provided masks); otherwise crop to a cylinder or prism above the fitted turntable plane, zero all other depth, and track frame-to-model inside a tight object volume, with a colour term for symmetric objects and the known 3 degree step as the initial guess.
