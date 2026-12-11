# Classical depth-camera scanning: methods, parameters, and what runs where

Research date: 2026-12-10. Scope: measured-depth scanning with no learned depth model. The first sensor is an Orbbec Astra Pro (structured light) read through OpenNI2 at 640x480. Kinect v1 and v2 may follow. Three scan types: a hand-held camera, an object turned by hand in front of a fixed camera, and the bq Ciclop turntable.

Companion note: `sensor-drivers.md` in this folder covers getting frames off the Astra Pro and Kinects on the M1. This note starts where that one ends: a session folder of registered color and depth.

Nothing was installed for this note. The only local runs were API probes against the existing `sidecar/.venv` (Open3D 0.19.0, opencv-contrib-python 4.10.0) on synthetic images no larger than 160x120. During the probes the machine's load average was above 40, so this note quotes no timings.

## Evidence labels

- **[Paper]**: a peer-reviewed paper or the authors' PDF.
- **[Docs]**: official documentation, a vendor spec page, or library source code.
- **[Code]**: MONOCLE's own code, read for this note.
- **[Measured here]**: an API probe run for this note (see section 3).
- **[Anecdote]**: forum posts, user reports, third-party summaries.
- **[Inference]**: my reasoning from the above. A plan to test, not a fact.

## 1. Recommendations in brief

**Turntable (Ciclop plus Astra Pro).**

- No tracking. Calibrate the turn axis once per camera placement, then place each view by its commanded angle.
- Calibrate with a chessboard plane fit and circle fit, the method the Ciclop module already uses for the laser. Re-estimate the axis from each scan's own data.
- At each step, take the median of about 9 frames. Gate depth to a cylinder above the platform and fuse into a 2 mm TSDF.
- Refine each view with colored ICP against the fused model. Accept a correction only if it is small.
- Close the 360 degree loop with a pose graph that has a last-to-first edge.

**Hand-turned object, fixed camera.**

- Mask by depth difference against an empty-scene depth capture, plus a working-volume gate.
- Track only the object, frame-to-model, against a raycast of an object-only TSDF. Use the color term, because turned objects are often symmetric.
- Steer users toward a hand-turned plate with a printed pattern, so hands stay off the object.

**Hand-held camera.**

- Keep the current whole-scene hybrid odometry as the first guess.
- Refine frame-to-model against a raycast of a coarse scene TSDF, and fuse the object region into a separate fine TSDF.
- Close loops offline with fragments and a pose graph, as in Open3D's reconstruction system, then re-integrate.

**Common to all three.**

- Clean depth edges. Use the bilateral filter for tracking only, never for fusion.
- Use Open3D 0.19's tensor `VoxelBlockGrid` wherever a raycast is needed. Its integrate and raycast both run on this CPU build.
- Use legacy Open3D for odometry, colored ICP, pose graphs and `color_map`. Finish with a flat base, watertight, in millimetres.

## 2. Starting point in the code [Code]

- **Session.** `rgbd/session.py` defines a folder with:
  - `frame_*.png` color;
  - `depth_*.png` (16-bit mm, registered to color);
  - `intrinsics.json` (color camera);
  - `rgbd.json` (`source`, `depth_unit_m`);
  - optional `sensor_poses.json` (camera-from-world per frame).
- **Engine.** `rgbd/scan.py` `RgbdScanFusion`:
  - Tracks with legacy `compute_rgbd_odometry` and the hybrid Jacobian against the last keyframe, starting from a constant-velocity guess.
  - Makes a new keyframe after 10 degrees or 5 cm. Tracks on depth from 0.1 to 4.0 m and fuses to 1.5 m.
  - Fuses into `ScalableTSDFVolume` with a 3 mm voxel, 12 mm truncation and RGB8 color.
  - Removes edges with `drop_depth_edges`: a pixel goes if any 4-neighbour jumps by more than 6 percent of its depth.
  - Optional `refine` runs point-to-plane ICP against keyframe points (2 cm threshold, 4 mm voxel, fitness floor 0.1). It is off by default because it hurt clean data.
- **Engine choice.** `pipelines/scan_engine.py` `build_rgbd_engine` always tracks the whole frame. Its own comment says a turned object needs an object mask first, or the still room wins.
- **Reusable pieces.**
  - `ciclop/fit.py`: `fit_plane`, `ransac_plane`, `ransac_line`, `fit_circle`.
  - `ciclop/calibrate.py`: chessboard and empty-platform calibration, `fit_platform`, `turning_direction`.
  - `ciclop/triangulate.py`: `camera_to_platform`, `unturn`.
  - `finishing/`: `support_plane.py`, `plate_cut.py` (cuts 4 mm above the support), `crop.py`, `isolate.py`, `verdict.py`.
  - `trimesh` and `lib3mf` are already dependencies (`sidecar/pyproject.toml`).

## 3. What this machine can run [Measured here]

Probes ran in `sidecar/.venv` on synthetic data.

| Capability                                                                                                                                | Result                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cv2.rgbd` `RgbdOdometry`, `ICPOdometry`, `RgbdICPOdometry`, `FastICPOdometry`, `RgbdNormals`, `DepthCleaner`, `registerDepth`            | Construct and are usable.                                                                                                                                                                                                                                           |
| `cv2.kinfu.KinFu_create`, `cv2.large_kinfu`, `cv2.colored_kinfu`, `cv2.dynafu`                                                            | `create()` raises "This algorithm is patented and is excluded in this configuration; Set OPENCV_ENABLE_NONFREE CMake option and rebuild the library". `cv2.getBuildInformation()` shows "Non-free algorithms: NO".                                                  |
| `cv2.kinfu.makeVolume`                                                                                                                    | Returns a `Volume` with no Python-bound methods, so integrate and raycast are unreachable.                                                                                                                                                                          |
| `cv2.bilateralFilter` on float32 depth; `cv2.ximgproc.jointBilateralFilter`, `guidedFilter`                                               | Work.                                                                                                                                                                                                                                                               |
| Legacy `ScalableTSDFVolume`                                                                                                               | `integrate`, `extract_*`, `reset` only. No raycast.                                                                                                                                                                                                                 |
| Legacy `UniformTSDFVolume`                                                                                                                | Has `extract_volume_tsdf` and `inject_volume_tsdf`: raw grid access, so own carving or raycasting is possible.                                                                                                                                                      |
| Tensor `VoxelBlockGrid` `integrate`, `ray_cast` (depth, vertex, normal, color), `extract_triangle_mesh`                                   | Work on `CPU:0`. The raycast `vertex` map is in camera coordinates: its z matched the rendered depth to 3e-8.                                                                                                                                                       |
| `t.geometry.Image.filter_bilateral` and `filter_gaussian` (float32, CPU)                                                                  | "FilterBilateral with data type Float32 on device CPU:0 is not implemented!"                                                                                                                                                                                        |
| `t.pipelines.odometry.rgbd_odometry_multi_scale` (every method) and `t.pipelines.slam.Model`                                              | Fail with the same FilterBilateral error. This is why tensor SLAM does not run here.                                                                                                                                                                                |
| `t.pipelines.odometry.compute_odometry_result_point_to_plane` (one Gauss-Newton step) with `create_vertex_map` and `create_normal_map`    | Works. Python can drive the pyramid and the iterations.                                                                                                                                                                                                             |
| `t.geometry.RaycastingScene`                                                                                                              | Works. It renders any mesh to depth at any pose.                                                                                                                                                                                                                    |
| Plumbing check: point-to-plane against a `VoxelBlockGrid` raycast, true motion 2 degrees and 11 mm, 15 single-scale iterations at 160x120 | Ends 1.0 degree and 3.3 mm off. Frame-to-frame against the exact rendered depth ends 0.24 degree and 0.5 mm off. This proves only that the parts connect: the image is tiny, the voxels are 4 mm, and one view was fused three times. It is not an accuracy result. |

Defaults worth knowing [Docs, read from the bindings]:

- `VoxelBlockGrid.ray_cast` and `extract_triangle_mesh` default to `weight_threshold=3.0`. A surface seen fewer than three times does not appear.
- Legacy `OdometryOption` defaults to `iteration_number_per_pyramid_level=[20, 10, 5]`, `depth_diff_max=0.03`, `depth_max=4`.

Consequence [Inference]: KinectFusion-style frame-to-model tracking is possible today on this CPU build with no new dependency. Render the model with `VoxelBlockGrid.ray_cast`, then align the live frame to the rendering with one of these:

- the tensor point-to-plane kernel in a Python loop;
- `cv2.rgbd.FastICPOdometry` against the rendered depth;
- the existing legacy hybrid odometry against a rendered RGB-D image.

## 4. Q1: the established pipelines

### 4.1 KinectFusion (Newcombe et al., ISMAR 2011) [Paper]

Source: [KinectFusion paper](https://www.doc.ic.ac.uk/~ajd/Publications/newcombe_etal_ismar2011.pdf), [Microsoft Research page](https://www.microsoft.com/en-us/research/publication/kinectfusion-real-time-dense-surface-mapping-tracking/).

- **Measurement.** The raw depth is bilateral filtered to compute vertex and normal maps for tracking. The paper says the filter "greatly increases the quality of the normal maps". It also notes that "the raw depth measurements are used for TSDF fusion rather than the bilateral filtered" ones.
- **Tracking.**
  - Frame-to-model point-to-plane ICP with projective data association, against a raycast of the TSDF at the previous pose.
  - Three pyramid levels, at most [4, 5, 10] iterations from coarse to fine.
  - Correspondences are rejected by vertex distance and normal-angle thresholds.
  - A null-space and step-size check sends the system to relocalisation when the solve is degenerate.
- **Fusion.** A weighted running average of truncated SDF. The paper says "simply letting W = 1, resulting in a simple average, provides good results". Capping the weight gives a moving average.
- **Failure mode.** A large plane filling the view "leaves three of the sensor's 6DOF motion unconstrained".
- **The turntable experiment.** The sensor was fixed and a tabletop scene turned on a turntable: 560 frames over about 19 s. With the volume set "to span solely the region of the rotating scene", the sequence "is obviously equivalent to the Kinect having been moved on a precise circular track". Frame-to-frame tracking drifted into a non-circular path. Frame-to-model tracking closed the loop "drift free". Frame-to-frame on every 8th frame drifted much less than on every frame.
- **PCL KinFu defaults** (open-source reimplementation) [Docs]:
  - Bilateral filter: `sigma_color = 30` mm, `sigma_space = 4.5` px, radius 6 ([bilateral_pyrdown.cu](https://github.com/PointCloudLibrary/pcl/blob/master/gpu/kinfu/src/cuda/bilateral_pyrdown.cu)).
  - ICP iterations {10, 5, 4} from fine to coarse, distance threshold 0.10 m, angle threshold 20 degrees, truncation 0.03 m ([kinfu.cpp](https://github.com/PointCloudLibrary/pcl/blob/master/gpu/kinfu/src/kinfu.cpp)).
  - These are room-scale values.

**On the M1:** yes, built from the probes in section 3. Real time at 30 fps is unlikely. The current engine already takes about 0.26 s a frame on the ETH3D plant [Code docstring], so plan on capture-then-process with a slower live preview [Inference].

**Licensing note** [Inference]: OpenCV ships KinFu as non-free because it treats the algorithm as patented. This note does not assess whether patents bear on a frame-to-model implementation in MONOCLE. The owner may want to check before shipping. Open3D's tensor dense SLAM implements frame-to-model under the MIT license ([Open3D dense SLAM](https://www.open3d.org/docs/release/tutorial/t_reconstruction_system/dense_slam.html)).

### 4.2 Kintinuous (Whelan et al., RSS 2012 workshop) [Paper]

Kintinuous lets the KinectFusion volume move with the camera and turns the region that leaves the volume into mesh. In the workshop paper, full SLAM pose-graph optimisation is listed as ongoing work ([Kintinuous](https://www.cs.cmu.edu/~kaess/pub/Whelan12rssw.html)).

**Relevance:** low. An object scan fits in one volume.

### 4.3 ElasticFusion (Whelan et al., RSS 2015) [Paper, Docs]

ElasticFusion keeps a surfel map. It tracks frame-to-model with ICP plus an RGB term. It closes local loops model-to-model and global loops through randomized-fern place recognition. Every loop deforms the map through a deformation graph, with no pose graph ([project page](https://www.imperial.ac.uk/dyson-robotics-lab/projects/elasticfusion/), [paper](https://www.doc.ic.ac.uk/~bglocker/pdfs/whelan2015rss.pdf)).

**On the M1:** no. The README asks for "a very fast nVidia GPU (3.5TFLOPS+)" with CUDA and OpenGL. The license allows non-commercial use only ([repo](https://github.com/mp3guy/ElasticFusion), LICENSE.txt). Treat it as ideas only.

### 4.4 BundleFusion (Dai et al., ACM TOG 2017) [Paper]

BundleFusion optimises every frame's pose against the whole history, hierarchically, from sparse features to dense geometric and photometric terms. Loop closure is implicit. When poses change it de-integrates and re-integrates frames ([arXiv 1604.01093](https://arxiv.org/abs/1604.01093v3), [project](https://graphics.stanford.edu/projects/bundlefusion/)).

**On the M1:** no. The code needs CUDA and is licensed for non-commercial use ([repo README](https://github.com/niessner/BundleFusion)).

**The idea to borrow:** re-integrate after the poses are refined. MONOCLE can simply fuse again offline.

### 4.5 InfiniTAM v3 (Prisacariu, Kähler et al., 2017) [Paper, Docs]

InfiniTAM v3 stores voxels in a hash of 8x8x8 blocks, with separate CPU and GPU code paths. It has a random-fern relocaliser and a globally consistent mode built from rigid submaps ([arXiv 1708.00783](https://arxiv.org/abs/1708.00783)).

**On the M1:** the C++ CPU path should build [Inference]. But there is no Python binding, the repo was last pushed in 2021, and the license is non-commercial ([LICENSE](https://github.com/victorprad/InfiniTAM)). Open3D's `VoxelBlockGrid` already provides hashed blocks, so it is not worth integrating.

### 4.6 Open3D's reconstruction system [Docs]

Based on Choi, Zhou and Koltun, CVPR 2015 ([paper](https://openaccess.thecvf.com/content_cvpr_2015/html/Choi_Robust_Reconstruction_of_2015_CVPR_paper.html)), which suppresses wrong loop closures with a line process. It adds ideas from Park et al. 2017. Stages ([index](https://www.open3d.org/docs/release/tutorial/reconstruction_system/index.html)):

1. **Make fragments** ([page](https://www.open3d.org/docs/release/tutorial/reconstruction_system/make_fragments.html)):
   - Splits the sequence into fragments of `n_frames_per_fragment` frames.
   - Consecutive frames get legacy RGB-D odometry with the hybrid term.
   - Keyframes every `n_keyframes_per_n_frame` frames are tried as loop pairs. The initial guess comes from ORB matching and 5-point RANSAC.
   - A pose graph is optimised per fragment.
   - The fragment is fused into a `ScalableTSDFVolume` (voxel `tsdf_cubic_size/512`, `sdf_trunc=0.04`), and its point cloud is extracted.
2. **Register fragments** ([page](https://www.open3d.org/docs/release/tutorial/reconstruction_system/register_fragments.html)):
   - Point clouds are downsampled and get FPFH features (normal radius 2x voxel, feature radius 5x voxel).
   - Adjacent fragments start from odometry and are refined by multiscale ICP.
   - Non-adjacent fragments are tried with RANSAC or FGR global registration. The distance threshold is 1.4x voxel.
   - Pairs are rejected if the result is the identity or the information score is too low.
   - Multiway registration optimises the pose graph with a line process.
3. **Refine registration** ([page](https://www.open3d.org/docs/release/tutorial/reconstruction_system/refine_registration.html)):
   - Multiscale ICP per edge. `color` (colored ICP) is recommended "since it uses color information to prevent drift".
   - Then the pose graph is optimised again.
4. **Integrate scene** ([page](https://www.open3d.org/docs/release/tutorial/reconstruction_system/integrate_scene.html)): fuses every frame once at its composed pose (fragment pose times frame pose).

Defaults from [initialize_config.py](https://github.com/isl-org/Open3D/blob/v0.19.0/examples/python/reconstruction_system/initialize_config.py):

- `n_frames_per_fragment` 100, `n_keyframes_per_n_frame` 5;
- `depth_min` 0.3, `depth_max` 3.0, `depth_diff_max` 0.07;
- `voxel_size` 0.05, `tsdf_cubic_size` 3.0, `sdf_trunc` 0.04;
- `preference_loop_closure_odometry` 0.1, `preference_loop_closure_registration` 5.0;
- `icp_method` "color", `global_registration` "ransac".

These are room-scale values. For objects, scale them down (section 11). The system overview warns that with `python_multi_threading` on, "Mac users may encounter an unexpected program termination" ([overview](https://www.open3d.org/docs/release/tutorial/reconstruction_system/system_overview.html)).

**On the M1:** every stage uses legacy APIs that run here, so all four are realistic offline. The tensor dense SLAM example (frame-to-model, no loop closure, "not fully optimized for accuracy") does not run on this build ([dense SLAM](https://www.open3d.org/docs/release/tutorial/t_reconstruction_system/dense_slam.html); section 3).

### 4.7 Consumer tools

- **Skanect** (Occipital) [Docs] ([settings article](https://support.structure.io/article/388-what-do-all-of-these-settings-do)):
  - The scene setting is a bounding box.
  - "If you are using a turntable, turn Track Loss Detection off".
  - Ground removal is "Crop to ground" under Move & Crop.
  - Watertight offers four smoothing levels. More smoothing raises the odds of a closed mesh "but removes more detail".
  - Colorize overlays camera color on the mesh.
  - Uplink color gain can be "Locked on Record" for even lighting.
  - The fusion method is not published.
  - [Anecdote] One user ran an Astra Pro in Skanect 1.7 by copying Orbbec's OpenNI2 driver files. They got depth only, because the Astra Pro color camera is UVC ([Orbbec forum thread](https://3dclub.orbbec3d.com/t/astra-pro-with-skanect/216), via search summary; the forum blocks direct fetches).
- **ReconstructMe** [Docs]: a marker places the reconstruction volume, and "letting the world volume start a bit above the marker" cuts away the floor and turntable ([2014 post](https://www.reconstructme.net/a-simple-turntable-scanner-with-reconstructme/)). [Anecdote] A 2012 user found a turntable helpful but said most objects were small relative to Kinect resolution ([group thread](https://groups.google.com/g/reconstructme/c/C4ClNv3tYlQ)).
- **Orbbec's own apps:** I found no Orbbec object-scanning app for the Astra. Orbbec now markets the Gemini 215 and Astra 2 for close-range and body scanning through its SDK. Fit3D's body scanner is reported to use an Astra [Anecdote, search summary].

Common pattern across the consumer tools [Inference]:

- a user-placed bounding volume that also crops the floor or turntable;
- live volumetric fusion with tracking;
- track-loss detection turned off on turntables;
- a separate watertight step that trades detail for closure;
- locked color gain.

### 4.8 What is realistic on an M1 CPU from Python

| Component                                          | Library path on this build                                                                                     | Live?                         | Offline? |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------- |
| Depth cleaning, bilateral, temporal median, gating | numpy, `cv2.bilateralFilter`                                                                                   | yes                           | yes      |
| Frame-to-keyframe hybrid odometry (current)        | legacy `compute_rgbd_odometry`                                                                                 | a few fps at best [Inference] | yes      |
| TSDF integrate                                     | legacy `ScalableTSDFVolume` or tensor `VoxelBlockGrid`                                                         | per step or keyframe          | yes      |
| Model raycast (frame-to-model)                     | `VoxelBlockGrid.ray_cast`, or extract a mesh and `RaycastingScene`                                             | per keyframe [Inference]      | yes      |
| Frame-to-model alignment                           | tensor point-to-plane step in a loop, `cv2.rgbd.FastICPOdometry`, or legacy hybrid odometry against the render | measure                       | yes      |
| Colored ICP                                        | legacy `registration_colored_icp`                                                                              | per step on a turntable       | yes      |
| Global registration (FPFH plus RANSAC or FGR)      | legacy                                                                                                         | no                            | yes      |
| Pose graph with line process                       | legacy `global_optimization`                                                                                   | no                            | yes      |
| Color map optimisation                             | legacy `color_map`                                                                                             | no                            | yes      |
| Poisson                                            | legacy `create_from_point_cloud_poisson`                                                                       | no                            | yes      |
| Tensor SLAM `Model`, tensor odometry, KinFu        | broken here (section 3)                                                                                        | no                            | no       |
| ElasticFusion, BundleFusion                        | CUDA and non-commercial licenses                                                                               | no                            | no       |

### 4.9 Frame-to-model raycasting with Open3D 0.19: the options, ranked [Inference built on section 3]

1. **Switch the fused volume to `VoxelBlockGrid`** and call `ray_cast(..., ['depth', 'color', 'vertex', 'normal'])` at the predicted pose. Then use one of these:
   - (a) The existing legacy hybrid odometry, with the rendered depth and color as the target image in place of the keyframe. This is the smallest change.
   - (b) Point-to-plane in Python: build a 3-level pyramid with `cv2.resize(..., INTER_NEAREST)`, then loop `compute_odometry_result_point_to_plane`. Left-multiply each step's transform; the probe confirmed this convention. KinectFusion iteration counts [4, 5, 10] from coarse to fine.
   - (c) `cv2.rgbd.FastICPOdometry` with the live depth as source and the rendered depth as target. This is KinFu's own ICP, and it is not marked non-free.

   Lower `weight_threshold` from 3 to about 1 for the raycast early in a scan, or new surface will not render. Keep the memory note's pin: Open3D below 0.20.

2. **Keep `ScalableTSDFVolume` and render a mesh.** Extract the mesh at each keyframe (the engine docstring puts extraction near 0.5 s), load it into `RaycastingScene`, and cast depth at the predicted pose. This is simpler but goes stale between keyframes.
3. **`UniformTSDFVolume.extract_volume_tsdf` plus a numpy raymarcher.** Possible, but slow and needless given option 1.

## 5. Q2: turntable plus depth camera

### 5.1 Geometry with the Astra Pro and the Ciclop

- **Spec.** The Astra series is specified at 0.6 to 8 m (Astra S 0.4 to 2 m). Depth is up to 640x480 at 30 fps, depth FOV 58.4 x 45.5 degrees, "±3mm @ 1m" [Docs] ([Orbbec Astra series](https://www.orbbec.com/products/structured-light-camera/astra-series/)).
- **The Pro shares the Astra's depth.** The community Astra wiki gives "0.6 - 8.0 m (Optimal 0.6 - 5.0 m)" and says Astra Pro depth matches the Astra [Anecdote] ([astra-wiki](https://astra-wiki.readthedocs.io/en/latest/about.html)).
- **So the 0.6 m minimum is confirmed** by two sources for the Astra depth module. No source gives a separate Astra Pro number. PrimeSense-class sensors sometimes return depth below their spec minimum: a Kinect I imaged at 0.5 m in [Pöhlmann et al. 2016](https://pmc.ncbi.nlm.nih.gov/articles/PMC5216096/). Measure the real floor (section 12).
- **Working numbers from the FOV** [Inference]:
  - fx ≈ 320 / tan(29.2°) ≈ 572 px.
  - At 0.7 m a pixel covers about 1.2 mm, and the view is about 0.78 x 0.59 m.
  - A 10 cm object spans about 80 px at 0.7 m. A 40 cm object spans about 330 px.
- **Placement.**
  - The Ciclop's own camera sits about 320 mm from the platform centre [Code, `ciclop/calibration.py` nominal], inside the Astra's minimum range.
  - The Astra needs its own tripod with the nearest object surface at least 0.6 m away. With a 25 cm platform, put the axis about 0.75 to 0.8 m from the camera [Inference].
  - Tilt the camera 20 to 35 degrees down so it sees the platform plane and the object's top [Inference]. Axial noise rises sharply on surfaces viewed past about 60 degrees from the normal ([Maken et al. 2025](https://pmc.ncbi.nlm.nih.gov/articles/PMC11819956/), [Nguyen et al. 2012](https://computer.org/csdl/proceedings-article/3dimpvt/2012/4873a524/12OmNAlvHUP)).

### 5.2 Calibrating the turn axis relative to the camera

Three established ways. The first two are what turntable systems use. The third is a refinement.

1. **Chessboard on the platform, plane fit plus circle fit** [Paper].
   - BigBIRD put a chessboard on the turntable, posed it with `solvePnP` at each angle, then "plane equalized" ([Singh et al. 2014](https://www.cs.cornell.edu/~hema/rgbd-workshop-2014/papers/Singh.pdf)).
   - One common board normal is fit across all poses (the least eigenvector of the normals' covariance).
   - Each board centre is projected onto a least-squares circle. The circle's centre and normal give the axis.
   - They report this removed "multiple shifted copies of the object" caused by raw PnP poses.
   - MONOCLE's Ciclop module already does chessboard platform calibration for the laser path (`calibrate_chessboard`, `fit_platform`, `turning_direction`) [Code]. Reuse it with the Astra's color camera. Depth is registered to color, so the axis lands in the depth frame.
   - Bonus [Inference]: fit a plane to the depth pixels inside the board and compare it with the PnP plane. That gives a free check of depth scale and of depth-to-color registration.
2. **Empty platform, depth only** [Inference built on established pieces].
   - RANSAC a plane to the platform top. Its normal is the axis direction.
   - Fit a circle to the platform rim to get the centre (`ciclop/fit.py` has both).
   - The rim sits on a depth edge with flying pixels (section 7.3), so expect a worse centre than method 1.
3. **Self-calibration from the scan** [Paper].
   - Pang et al. register successive scans, recover the axis from the registration, then alternately refine the scan poses and the rotation, with no calibration tool ([Pang et al.](https://www.cs.cityu.edu.hk/~rynson/papers/cga14.pdf)). They used 30 degree steps (12 scans).
   - Other turntable methods fit circles to a sphere's centre at two heights, or use labelled targets (reviewed in the same paper).
   - Why it matters: low-cost turntables are hard to mount so the axis is exactly where the hardware implies ([Man et al. 2019](https://www.jstage.jst.go.jp/article/transinf/E102.D/9/E102.D_2019EDP7043/_article/-char/en)).
   - The maths [Inference, standard rigid-body kinematics]:
     - For a relative transform (R, t) between two steps, the axis direction is R's eigenvector for eigenvalue 1, and the angle comes from trace(R).
     - A point p on the axis solves (I − R) p = t − (a·t) a in least squares.
     - The leftover a·t should be near 0. It measures axial slip.
     - Stack all step pairs in one solve. Comparing each angle with the commanded step also checks the stepper's degrees per step.

**Recommendation** [Inference]: use method 1 when the camera is placed or moved. Then run method 3 on every scan, and keep its result only if it moves the axis by less than about 2 degrees and 3 mm from method 1.

### 5.3 Known angles as the initial guess, then refinement

- **Poses from calibration are the established baseline.**
  - BigBIRD merged its clouds "using calibration extrinsics" alone after plane equalization, at 3 degree steps ([Singh et al.](https://www.cs.cornell.edu/~hema/rgbd-workshop-2014/papers/Singh.pdf)).
  - Pang et al. build the model "through successively rotating the original scan sequence around the computed rotation axis" ([Pang et al.](https://www.cs.cityu.edu.hk/~rynson/papers/cga14.pdf)).
- **Writing the poses** [Code, Inference]: in the platform frame of `ciclop/calibration.py` (z up the axis, origin at the axis on the platform), view k has world-from-camera `Rz(-s·θ_k) · T_platform_from_camera`. Here s is the measured turning direction. `ciclop/triangulate.py` `unturn` already does this for laser points.
  - These can go straight into `sensor_poses.json`. Add a `"pose_source": "turntable"` field to `rgbd.json` so the engine trusts them, instead of using them only as relative-motion guesses as it does for ARKit today.
- **Refinement** [Docs, Inference]:
  - Run colored ICP from the nominal pose against the model fused so far, or against the previous view. The color term "locks the alignment along the tangent plane" and stops planar sliding ([Open3D colored ICP](https://www.open3d.org/docs/release/tutorial/pipelines/colored_pointcloud_registration.html); [Park et al. ICCV 2017](https://openaccess.thecvf.com/content_iccv_2017/html/Park_Colored_Point_Cloud_ICCV_2017_paper.html)).
  - Use Open3D's three-scale schedule (radii 0.04, 0.02, 0.01 m with 50, 30, 14 iterations) scaled to the object: 6, 3 and 1.5 mm.
  - Accept a correction only if it is under about 1.5 degrees and 3 mm from nominal and fitness is above about 0.5. Otherwise keep the nominal pose. The turntable is the better sensor when ICP is ambiguous, as on a symmetric vase.

### 5.4 Background and platform removal

- **Depth gate to a cylinder** [Paper, Docs, Code].
  - BigBIRD segmented by discarding points outside the photo bench and "below the turntable plane" ([Singh et al.](https://www.cs.cornell.edu/~hema/rgbd-workshop-2014/papers/Singh.pdf)).
  - KinectFusion's turntable run worked because the volume spanned only the rotating region ([KinectFusion](https://www.doc.ic.ac.uk/~ajd/Publications/newcombe_etal_ismar2011.pdf)).
  - ReconstructMe and Skanect crop with a bounding volume (section 4.7).
  - MONOCLE's webcam path already crops to a cylinder about the turn axis (`finishing/crop.py`) [Code].
- **The gate in the platform frame** [Inference]:
  - keep points with radius below r_platform + 5 mm (about 0.13 m for the Ciclop);
  - and height between plane + 3 mm and the tallest allowed object (about 0.3 m);
  - zero every other depth pixel before integration.
  - The room never enters the volume, so it cannot pull the pose.
- **Platform plane.**
  - It comes from calibration. Re-fit it per scan with `ransac_plane` on the platform ring outside the object footprint, with a threshold of about 3 mm (2σ at 0.75 m, section 7.2) [Code, Inference].
  - Fuse the platform region or not: either way, cut the mesh at plane + 4 mm afterwards (`finishing/plate_cut.py` `CUT_MARGIN_M`) and cap it (section 10).
  - Fusing a few millimetres of platform keeps the object's base closed in the TSDF [Inference].

### 5.5 Closing the 360 degree loop

- With calibrated angles, the loop closes by construction. Drift only enters through axis error or missed steps [Paper: BigBIRD, Pang et al.].
- With refinement on, build an Open3D pose graph [Docs] ([multiway registration](https://www.open3d.org/docs/release/tutorial/pipelines/multiway_registration.html)):
  - one node per view;
  - "odometry" edges i to i+1 from colored ICP, with information from `get_information_matrix_from_point_clouds`;
  - loop edges i to i+2 and i to i+3;
  - the closing edge N−1 to 0, with `uncertain=True`.
- Optimise with `global_optimization` and the line process. Use `max_correspondence_distance` of 1.4x the voxel size, the Open3D convention.
- Re-fuse once with the optimised poses, the BundleFusion lesson.
- Check: the summed ICP rotation over a full turn should be 360 degrees within about 0.5 degree. If not, flag a slipped step or a wrong steps-per-degree [Inference].

### 5.6 How many views, and at what distance

- **Practice across systems** [Paper]:
  - BigBIRD: 3 degree steps (120 positions) with five cameras ([Singh et al.](https://www.cs.cornell.edu/~hema/rgbd-workshop-2014/papers/Singh.pdf)).
  - Pang et al.: 30 degree steps with a precise structured-light scanner ([Pang et al.](https://www.cs.cityu.edu.hk/~rynson/papers/cga14.pdf)).
  - KinectFusion: continuous rotation, 560 frames per turn.
- **For the Astra Pro** [Inference]:
  - Default to 36 steps of 10 degrees. Offer 24 (15 degrees) as fast and 72 (5 degrees) as fine.
  - At 10 degrees, a point on a convex object stays visible for about 12 to 18 views. TSDF averaging then cuts random noise by roughly 3 to 4x, and consecutive views overlap well for ICP.
  - At each step, wait for the platform to settle, then take a per-pixel median of 9 frames (0.3 s at 30 fps). With motion and settling, budget about 1 to 1.5 s a step, so about a minute per 36-step pass.
  - Distance: as close as the 0.6 m floor allows, with the nearest surface at 0.6 to 0.65 m. Noise grows with z² and point spacing with z (section 7.2), so every extra 10 cm costs detail.
- **Top and bottom** [Docs, Inference]: one pass misses the underside and much of the top.
  - For printing, a flat base cap is usually enough (section 10).
  - For a full model, do a second pass with the object on its side. Register the two passes with FPFH plus RANSAC global registration, then colored ICP, as in Open3D's register-fragments stage, and optimise both passes in one pose graph.
  - Aldoma et al. describe merging several sessions of the same object, by moving camera or turntable, into one model ([arXiv 1505.05643](https://arxiv.org/abs/1505.05643)).

### 5.7 Turntable pipeline, step by step, with what runs where [Inference]

1. **App (Electron), Ciclop serial (exists).**
   - Step the motor, wait for settle, tell capture to take a burst.
   - Record the commanded angle per step.
2. **Capture process (Python, separate from the sidecar worker; see `sensor-drivers.md`).**
   - Read OpenNI2 depth (hardware or software registered to color) and the UVC color.
   - Pair frames by timestamp.
   - Per step, write one median depth and one color frame through `SessionWriter`, the nominal pose into `sensor_poses.json`, and the calibration and angles into the session.
   - The object is still during the burst, so color-depth time offset does not matter here.
3. **Sidecar, per step (live preview).**
   - Clean depth (section 7.8) and gate it to the platform cylinder.
   - Integrate at the nominal pose into a `VoxelBlockGrid` (2 mm voxel).
   - Extract a preview mesh every few steps.
4. **Sidecar, after the last step.**
   - Self-calibrate the axis from the views (section 5.2, method 3).
   - Optionally refine with colored ICP and a pose graph (5.3, 5.5).
   - Re-integrate.
   - Run `color_map` (section 8), cut and cap the base, orient, and export in mm (section 10).

## 6. Q3: hand-held and hand-turned scans with depth

### 6.1 Segmenting the object

- **Depth gating and the support plane** [Paper, Code].
  - Remove the table with a RANSAC plane. Keep what stands on it within a user-sized cylinder, the same as section 5.4 but with the axis found from the plane and the object centroid.
  - MONOCLE already finds support planes and cylinders (`finishing/support_plane.py`, `crop.py`).
  - Keeping only the largest connected component is what Weise et al. used for registration and integration ([Weise et al. 2009](https://vision.rwth-aachen.de/media/papers/weise-onlineloopclosure-3dim09.pdf)).
- **Depth difference against the empty scene** [Inference].
  - Capture about 30 empty-scene depth frames and keep the per-pixel median and its spread.
  - Foreground is valid depth that is either nearer than background by more than max(8 mm, 4σ(z)), or where background had no reading.
  - Intersect with the working-volume gate, keep the largest component, and erode 2 px.
  - This is the depth version of what the webcam path does with color, and it does not care about lighting. The structured-light shadow beside the object (no depth there) must count as "unknown", not "foreground". Kinect v1's occluded area was about 20 percent of pixels in one test ([Sarbolandi et al. 2015](https://ar5iv.arxiv.org/html/1505.05459)).

### 6.2 Tracking only the object while the room stays still

- **The established basis.** KinectFusion showed a turning object with a still sensor is equivalent to a camera orbit, provided the volume spans only the rotating region ([KinectFusion](https://www.doc.ic.ac.uk/~ajd/Publications/newcombe_etal_ismar2011.pdf)).
- **In-hand scanning systems.**
  - Rusinkiewicz et al. let "the user rotate an object by hand and see a continuously-updated model" from a 60 Hz structured-light scanner with real-time ICP ([SIGGRAPH 2002](https://graphics.stanford.edu/papers/rt_model/)).
  - Weise et al. did the same at 30 fps VGA with surfels and online loop closure ([3DIM 2009](https://vision.rwth-aachen.de/media/papers/weise-onlineloopclosure-3dim09.pdf)).
- **Weise et al.'s details worth copying** [Paper]:
  - Pixels at depth discontinuities get confidence 0, and the confidence is diffused outward.
  - Registration projects the model into the depth map, point-to-plane.
  - A frame is accepted only if, against a rendered depth map, under 5 percent of pixels miss by more than 2 mm.
  - Their system ran about 20 fps on a GPU. Each loop closure took 2 to 3 s.
- **For MONOCLE** [Inference]:
  - Mask every frame (6.1) and keep only object depth.
  - Track frame-to-model against a raycast of an object-only `VoxelBlockGrid` (section 4.9), with the hybrid term. Geometry alone cannot see a cylinder or sphere turn. Colored ICP and photometric terms fix that only if the object has texture.
  - Never let room pixels into either the tracking or the fusion input. They hold still and drag the pose to identity, which is what the code comment in `build_rgbd_engine` predicts.
- **The hand is the hard part** [Inference].
  - It moves with the object but deforms, and it occludes.
  - The practical fix is product design: tell users to turn the object on a plate (a lazy Susan, or a printed board as the webcam path already supports). Then the hand touches the plate, not the object.
  - A printed pattern on the plate gives the color term something to lock on. Cut the plate away afterwards (`finishing/plate_cut.py` does this today for the webcam path).
  - If users do hold the object, accept a frame only when the Weise-style rendered-depth check passes, and drop frames whose foreground grew a large new component.
- **Turned on a plate**, the motion is close to a rotation about one axis. Estimating that axis from the first quarter turn and then using it as a prior is a natural extension of section 5.2 method 3 [Inference].

### 6.3 Drift and loop closure

- **Online** [Paper]:
  - ElasticFusion and Weise et al. deform the model when a loop closes.
  - BundleFusion re-optimises every pose.
  - None of these ports to the M1 (section 4).
- **Offline, the option that runs here** [Docs]: Open3D's fragments plus pose graph (section 4.6). For an object scan of about 600 frames [Inference]:
  - 40 to 60 frames a fragment;
  - fragments fused at 2 to 3 mm;
  - FPFH at a 5 mm voxel for non-adjacent pairs;
  - colored ICP at 6, 3 and 1.5 mm;
  - `preference_loop_closure_registration` near the default 5.0;
  - then one re-integration of all frames.
  - Run with `python_multi_threading` false on the Mac.
- **A lighter variant** [Inference]:
  - When the current keyframe comes within about 15 cm and 30 degrees of view direction of an old keyframe, register the pair with hybrid odometry or colored ICP and add a loop edge.
  - Optimise the keyframe pose graph and re-fuse.
  - On a hand-turned plate, loops are easy to find: the accumulated angle passes 360 degrees.

### 6.4 When frame-to-model beats frame-to-keyframe

- **Established** [Paper]:
  - On a full turntable loop, KinectFusion's frame-to-model tracking was drift-free, while frame-to-frame drifted badly.
  - Skipping to every 8th frame "drastically reduced" frame-to-frame drift, which is the case for keyframes ([KinectFusion](https://www.doc.ic.ac.uk/~ajd/Publications/newcombe_etal_ismar2011.pdf)).
  - The fused model is denoised. Its raycast gives clean normals and covers everything seen so far, not one view.
- **Where MONOCLE's own measurements fit** [Code, Inference].
  - The `refine` option was not KinectFusion's method. It ran nearest-neighbour point-to-plane ICP against raw keyframe points: 4 mm voxels, single-view normals, a 2 cm threshold, and a fitness floor of 0.1.
  - KinectFusion instead uses projective association against the fused surface, with tight distance and normal-angle gates and a degeneracy check.
  - That difference plausibly explains why `refine` cost accuracy on clean data. It is not evidence against frame-to-model as such.
- **Rule of thumb** [Inference]:
  - Frame-to-model wins when one rigid body fills the volume (turntable, turned object, the object-plus-table region of a hand-held scan), when motion between frames is small, and when the model already covers the view.
  - Frame-to-keyframe with a photometric term wins early in a scan, when the model is thin, and on near-planar or symmetric geometry where point-to-plane has a null space. The ETH3D mannequin is this case: dark, blurred, a flat close-up.
  - Best of both: hybrid (photometric plus geometric) odometry against the rendered RGB-D of the model. Fall back to the keyframe when the render covers too little of the frame.

### 6.5 Pipelines [Inference]

**Hand-held.**

- **Capture:** record at 30 fps, and keep the object 0.6 to 0.9 m away.
- **Live:**
  - Track every n-th frame for preview, with the current hybrid keyframe odometry on whole-scene depth to 4 m. The room helps here.
  - Refine against a raycast of a coarse scene `VoxelBlockGrid` (8 to 10 mm voxels, to 2.5 m).
  - Fuse the object region (table plane plus cylinder gate) into a fine `VoxelBlockGrid` (2 mm).
- **Offline:** fragments and pose graph (6.3), re-fuse, color map, finish.

**Hand-turned.**

- **Capture:** empty-scene depth burst first, then frames as the plate turns.
- **Masks:** depth difference and working volume (6.1).
- **Tracking:** object-only frame-to-model with the hybrid term, and a rotation-axis prior once it is estimated.
- **Loop closure:** at 360 degrees.
- **Finish:** cut the plate, color map, finish.

## 7. Q4: structured-light sensor behaviour

### 7.1 Sensor figures

| Sensor                                              | Principle                  | Range (spec)                                               | Depth        | Noise or precision                                 | Source                                                                                                                                                                  |
| --------------------------------------------------- | -------------------------- | ---------------------------------------------------------- | ------------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orbbec Astra / Astra Pro                            | structured light           | 0.6 to 8 m                                                 | 640x480 @ 30 | "±3mm @ 1m"                                        | [Orbbec](https://www.orbbec.com/products/structured-light-camera/astra-series/) [Docs]; [astra-wiki](https://astra-wiki.readthedocs.io/en/latest/about.html) [Anecdote] |
| Kinect v1                                           | structured light (speckle) | 0.8 to 4.0 m                                               | 640x480      | 5 mm at 1.5 m                                      | [Kersten et al. 2016](https://isprs-archives.copernicus.org/articles/XLI-B5/507/2016/), Table 1 [Paper]                                                                 |
| Kinect v2                                           | time of flight             | 0.4 to 4.5 m (spec); failed below 0.6 to 0.7 m in one test | 512x424      | precision 0.52 mm, accuracy 4.0 mm at 0.5 to 1.2 m | [Kersten et al.](https://isprs-archives.copernicus.org/articles/XLI-B5/507/2016/); [Pöhlmann et al. 2016](https://pmc.ncbi.nlm.nih.gov/articles/PMC5216096/) [Paper]    |
| Kinect I, same study                                | structured light           | imaged at 0.5 m                                            | 640x480      | precision 1.0 mm, accuracy 2.5 mm at 0.5 to 1.2 m  | [Pöhlmann et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC5216096/) [Paper]                                                                                            |
| Structure Sensor (PrimeSense class, for comparison) | structured light           | 0.4 to 3.5 m                                               |              | 0.5 mm at 40 cm (maker)                            | [Kersten et al.](https://isprs-archives.copernicus.org/articles/XLI-B5/507/2016/) [Paper]                                                                               |

The Astra series lists an indoor operating environment [Docs] ([Orbbec store](https://store.orbbec.com/products/astra-s)).

### 7.2 Noise against distance

- **Theory** [Paper]: for disparity-based structured light, the depth random error is proportional to z² ("σZ = (m/fb) Z² σd′").
  - Depth resolution is "about 2 mm" at 1 m, 2.5 cm at 3 m and close to 7 cm at 5 m on Kinect v1.
  - Random error runs from "a few millimeters at 0.5 m" to about 4 cm at 5 m ([Khoshelham and Oude Elberink 2012](https://pmc.ncbi.nlm.nih.gov/articles/PMC3304120/)).
  - Lateral point density falls with z².
- **Empirical model** [Paper]: Nguyen, Izadi and Lovell measured axial noise growing quadratically with z, lateral noise growing linearly, and both rising sharply past about 60 to 70 degrees of incidence ([Nguyen et al. 2012](https://computer.org/csdl/proceedings-article/3dimpvt/2012/4873a524/12OmNAlvHUP); trends confirmed by [Maken et al. 2025](https://pmc.ncbi.nlm.nih.gov/articles/PMC11819956/)).
  - The commonly quoted Kinect v1 fit is σz(z) ≈ 0.0012 + 0.0019 (z − 0.4)² m for 10 to 60 degrees. I could not retrieve the paper's text in this pass to confirm the coefficients, so measure the Astra's own curve rather than hard-coding it.
  - Taken at face value, the fit gives 1.3 mm at 0.6 m, 1.4 mm at 0.7 m, 1.5 mm at 0.8 m and 1.9 mm at 1.0 m [Inference]. That is consistent with Orbbec's ±3 mm at 1 m.
- **Noise that does not average out** [Paper]. The Kinect noise review averaged a plane over 400 frames and still found depth varying "over a range of 10mm, 25mm and 33mm" at 1.2, 1.6 and 1.8 m, in "wavy to circular ripple patterns" ([Mallick et al. 2014](https://tanwimallick.github.io/papers/kinect_noise_sensor.pdf)).
  - So temporal averaging removes random noise, not this systematic pattern.
  - Teichman et al. learned per-pixel depth multipliers by SLAM (CLAMS) to correct PrimeSense distortion, mostly beyond 2 to 3 m ([RSS 2013](https://www.roboticsproceedings.org/rss09/p27.html)).
  - At 0.6 to 0.8 m the ripple should be smaller [Inference], but measure it (section 12).
- **Scale** [Paper]. On sphere-spacing tests, the PrimeSense-class Structure Sensor showed systematic errors of "approx. 1% of the distance", attributed to scale error ([Kersten et al. 2016](https://isprs-archives.copernicus.org/articles/XLI-B5/507/2016/)). Plan a scale check (section 9).

### 7.3 Edge flying pixels

- **Established** [Paper]:
  - Depth discontinuities "tend to yield imprecise depth and color measurements".
  - BigBIRD drops a pixel when the max and min of its 3x3 patch differ from the centre by more than a threshold (after Whelan et al.) ([Singh et al.](https://www.cs.cornell.edu/~hema/rgbd-workshop-2014/papers/Singh.pdf)).
  - Weise et al. set confidence 0 at discontinuities and diffuse it ([Weise et al.](https://vision.rwth-aachen.de/media/papers/weise-onlineloopclosure-3dim09.pdf)).
  - Time of flight (Kinect v2) adds mixed pixels at edges and overshoot at moving edges ([Sarbolandi et al. 2015](https://ar5iv.arxiv.org/html/1505.05459)).
- **MONOCLE today** [Code, Inference].
  - `EDGE_JUMP = 0.06` is relative: 42 mm at 0.7 m. That is loose for a 15 cm object.
  - At 0.7 m a pixel is 1.2 mm wide, so a surface at 75 degrees incidence steps about 4.5 mm between neighbours.
  - Start at a 3x3 range threshold of 1.5 percent of z (about 10 mm at 0.7 m), then erode the valid mask by 1 px. Measure how wide the flying-pixel band really is (section 12).

### 7.4 Holes: dark, shiny, transparent

- **Established** [Paper]:
  - Holes appear "on the boundary of objects, in smooth and shiny surfaces". Specular objects report unknown depth, and black chair handles dropped out ([Mallick et al.](https://tanwimallick.github.io/papers/kinect_noise_sensor.pdf)).
  - Kinect-style sensors perform poorly on "transparent and highly-reflective objects" ([BigBIRD](https://www.cs.cornell.edu/~hema/rgbd-workshop-2014/papers/Singh.pdf)).
  - On a reflective board, Kinect v1 lost up to 100 percent of pixels at incidence under 10 degrees, but nearly none above 15 ([Sarbolandi et al.](https://ar5iv.arxiv.org/html/1505.05459)).
  - Accuracy studies treat surfaces with matte spray: Kersten et al. used lime spray on their spheres ([Kersten et al.](https://isprs-archives.copernicus.org/articles/XLI-B5/507/2016/)).
- **For users** [Inference]: suggest a light matte coat (scanning spray, dry shampoo or chalk spray) for black, shiny or clear parts. Show the live hole map so they see it.

### 7.5 IR interference and light

- **Sunlight.** Kinect v1 delivered no valid data beyond about 1 µW/cm² of ambient IR. Sunlight is about 10 µW/cm² ([Sarbolandi et al.](https://ar5iv.arxiv.org/html/1505.05459)) [Paper]. Scan indoors, away from windows.
- **A second active sensor** adds interference noise ([Mallick et al.](https://tanwimallick.github.io/papers/kinect_noise_sensor.pdf); [Shake'n'Sense](https://www.microsoft.com/en-us/research/publication/shakensense-reducing-interference-for-overlapping-structured-light-depth-cameras/)) [Paper]. One Astra alone is fine.
- **The Ciclop lasers** emit in the visible red, not the projector's IR. Keep them off during depth scans anyway [Inference].

### 7.6 Warm-up

- Kinect v1 showed strong error and variation for about the first 10 minutes. Sarbolandi et al. advise discarding early frames ([Sarbolandi et al.](https://ar5iv.arxiv.org/html/1505.05459)) [Paper].
- The DPI-7, a PrimeSense-based scanner, "need[s] approx. 20 minutes preheating time" ([Kersten et al.](https://isprs-archives.copernicus.org/articles/XLI-B5/507/2016/)) [Paper].
- Expect the Astra to need a warm-up [Inference] and measure it (section 12).

### 7.7 Depth-to-color misregistration and time offset

- **Two devices** [Docs]. The OpenCV tutorial for the Astra Pro says the color stream "is not available through OpenNI API and is only provided via the regular camera interface". It needs two capture objects ([OpenCV tutorial source](https://github.com/opencv/opencv/blob/4.x/doc/tutorials/app/orbbec_astra_openni.markdown)).
- **Sync** [Docs].
  - The tutorial warns that the two streams "may become out of sync even when both streams are set up for the same frame rate".
  - Its sample stamps each frame on arrival (`cv::getTickCount()`) and pairs depth and color only if they differ by less than half a frame period, dropping the older frame otherwise ([sample code](https://github.com/opencv/opencv/tree/4.x/samples/cpp/tutorial_code/videoio/openni_orbbec_astra)).
  - So the worst-case offset after pairing is about 16 ms at 30 fps, plus any USB latency difference between the devices.
- **Registration** [Docs, Anecdote].
  - OpenNI's registration mode remaps depth to the image viewpoint so the two are "pixel-aligned" ([OpenCV tutorial](https://github.com/opencv/opencv/blob/4.x/doc/tutorials/app/orbbec_astra_openni.markdown)). It recommends VGA on both streams "for easier color-to-depth data registration".
  - [Anecdote] Astra Pro users report registration working with 640x480 color but shifted at 1280x720 ([Orbbec forum, via search summary](https://3dclub.orbbec3d.com/t/astra-pro-depth-to-color-registration-problem/329)).
  - Whether OpenNI2 can register Astra Pro depth to the UVC color at all on this Mac is the open question in `sensor-drivers.md`. The fallback is software registration with `cv2.rgbd.registerDepth` and a one-time calibration [Measured here: available].
- **What the offset costs** [Inference].
  - Turntable: nothing, because the object is still during each burst.
  - Hand-turned at 30 degrees per second, a point at 15 cm radius moves about 1.3 mm in 16 ms: small.
  - Hand-held, turning the camera 30 degrees per second gives about 0.5 degree, roughly 5 px at 640x480. That is enough to smear TSDF color and to bias the photometric term in hybrid odometry.
  - When pairing is loose, weight geometry over color in tracking, and rely on `color_map` (section 8) to re-align color afterwards.

### 7.8 Filter recipe and parameters [Inference unless cited]

Apply in this order, per frame.

1. **Range gate.**
   - Turntable: 0.55 to 1.0 m.
   - Hand-held tracking: to 2.5 m (the Astra's optimal range runs to 5 m, but z² noise makes far depth weak).
   - Fusion for object volumes: to about 1.2 m.
2. **Edge removal.** Drop pixels whose 3x3 range exceeds 1.5 percent of z ([BigBIRD method](https://www.cs.cornell.edu/~hema/rgbd-workshop-2014/papers/Singh.pdf)), then erode the valid mask by 1 px. This replaces `EDGE_JUMP = 0.06`.
3. **Temporal median when still** (turntable burst, empty-scene capture).
   - Median of 9 frames per pixel. Keep a pixel only if at least 6 of 9 are valid and their median absolute deviation is under 3 mm.
   - This cuts random temporal noise but not the systematic ripple ([Mallick et al.](https://tanwimallick.github.io/papers/kinect_noise_sensor.pdf)).
4. **Bilateral, tracking copy only** ([KinectFusion](https://www.doc.ic.ac.uk/~ajd/Publications/newcombe_etal_ismar2011.pdf): fuse raw).
   - `cv2.bilateralFilter(depth_m, d=5, sigmaColor=0.005, sigmaSpace=3)` on float32 metres.
   - PCL KinFu's 30 mm and 4.5 px are room-scale values. At 0.7 m use about 3σz, which is 4 to 6 mm.
   - A zero (missing) neighbour differs by metres, so it gets near-zero weight. Re-zero pixels that were invalid in the input.
5. **Distance-weighted integration** (hand-held only; turntable views sit at one distance).
   - The 2025 Sensors paper weights each measurement by its modelled noise and distance and gates the SDF at −6σz and +3σz ([Maken et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC11819956/)) [Paper].
   - Open3D's integrators use weight 1 per observation. Its documented customized-integration example writes the TSDF update in Python tensor code (`wp = w + 1`), so a per-pixel weight such as (σz(z_min)/σz(z))² can replace the 1 ([Open3D customized integration](https://www.open3d.org/docs/release/tutorial/t_reconstruction_system/customized_integration.html)).
   - Do this only if hand-held scans mix near and far views of the same surface.

## 8. Q5: color

- **TSDF vertex color.** A per-voxel running average of every frame's color, so misregistration, the time offset and exposure changes all blur it. Open3D says texture mapping "can produce a blurred color map" because color and depth frames are not perfectly aligned ([Open3D color map](https://www.open3d.org/docs/release/tutorial/pipelines/color_map_optimization.html)) [Docs].
- **Color map optimisation** ([Zhou and Koltun, SIGGRAPH 2014](https://vladlen.info/?p=1436)) [Paper, Docs]:
  - Alternates analytic color-map updates with per-image parameter updates.
  - Open3D runs a rigid pass (6-DoF per camera) and a non-rigid pass (adds anchor-point image warping).
  - The example uses 300 iterations and 33 keyframes on a mesh of about 0.5 M vertices.
  - It needs the mesh, the RGB-D frames and a `PinholeCameraTrajectory`. It runs on CPU in legacy Open3D, so it is realistic here offline.
- **Exposure.**
  - Prevent it first. Skanect's "Locked on Record" color gain is the vendor practice [Docs] ([Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do)). Lock exposure and white balance on the UVC color camera if the capture path allows it on each OS. Whether AVFoundation exposes those controls for this camera is a test item [Inference].
  - Then compensate per frame. Panorama stitching solves one gain per image from overlaps ([Brown and Lowe 2007](https://www.cs.ubc.ca/~lowe/papers/07brown.pdf)) [Paper]. Here [Inference]: per keyframe, take the median ratio of its colors to the model's raycast colors over valid overlap, per channel, and divide it out before `color_map`.
  - For texture atlases with many exposures, Waechter et al. add global color adjustment and seam leveling ([ECCV 2014](https://doi.org/10.1007/978-3-319-10602-1_54); code [mvs-texturing](https://github.com/nmoehrle/mvs-texturing), BSD-3-Clause) [Paper]. That is a C++ step; keep it in reserve.
- **Resolution** [Inference]. With 2 mm voxels the mesh has about one vertex per 2 mm, while a color pixel at 0.7 m covers 1.2 mm. Vertex color therefore holds a bit less detail than the camera.
- **Recommendation** [Inference]: TSDF vertex color for the live preview. For the final model:
  - pick 30 to 60 sharp keyframes, spread around the object (reject blur by Laplacian variance);
  - gain-compensate them;
  - run `color_map` rigid, then non-rigid, 100 to 300 iterations each.
  - On a turntable, also reject frames where the platform pattern dominates.

## 9. Q6: expected accuracy and voxel size

### 9.1 Evidence

- **Orbbec spec:** ±3 mm at 1 m for the Astra series [Docs] ([Orbbec](https://www.orbbec.com/products/structured-light-camera/astra-series/)).
- **Kinect I at 0.5 to 1.2 m:** accuracy 2.5 mm (SD 1.9), precision 1.0 mm, on flat cards [Paper] ([Pöhlmann et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC5216096/)).
- **Fused models against a fringe-projection reference** [Paper] ([Kersten et al. 2016](https://isprs-archives.copernicus.org/articles/XLI-B5/507/2016/), Table 2, reference body "Testy"):
  - The Structure Sensor (PrimeSense class, fused in Skanect Pro) deviated −0.24 mm mean, SD 1.01 mm.
  - Kinect v1 deviated 0.61 mm mean, SD 3.91 mm.
  - Probing error for the Structure Sensor was about 4 mm. Sphere spacing showed a systematic scale error of about 1 percent of distance.
  - The authors conclude the low-cost systems do not reach high-end structured-light accuracy, and that "no system could completely capture" the complex test body.
- **Small objects** [Paper]: even small drift can deform a KinectFusion reconstruction of a small object (cited in a search summary of [PMC5677406](https://pmc.ncbi.nlm.nih.gov/articles/PMC5677406)). Treat this as weak support.

### 9.2 What to expect with the Astra Pro at 0.6 to 0.8 m [Inference]

- **Surface noise** after fusion: about 1 mm RMS on matte surfaces with good coverage (turntable). Worse on hand-held scans.
- **Overall size** within about 1 percent before a scale check (3 mm on a 30 cm object). After a scale check against a measured object, within about 0.5 percent.
- **Smallest reliable feature:** about 4 to 5 mm. That is two voxels at 2 mm, with pixels of 1.2 mm and noise of 1.4 mm. Thin parts under about 5 mm (handles, leaves, ears, sheet edges) will thin out or vanish.
- **Below about 15 cm the camera is the wrong tool.** A 10 cm object is about 80 px across at 0.7 m. The Ciclop laser path is the better tool there.

### 9.3 Voxel size [Inference]

- **Default 2 mm, truncation 8 to 10 mm (4 to 5 voxels, about 5σz plus registration error).**
  - In `VoxelBlockGrid`: `voxel_size=0.002`, `trunc_voxel_multiplier` about 4.5.
  - In `ScalableTSDFVolume`: `voxel_length=0.002`, `sdf_trunc=0.009`.
- **Why not smaller.** 1.5 mm buys little: detail is noise-limited and point-spacing-limited, and memory grows by 1.8x in surface blocks.
- **Why not larger.** 3 mm (today's default) is safe for hand-held scans with worse registration.
- **Coarse tracking volume** for hand-held scans: 8 to 10 mm voxels.
- **For scale:** Open3D's tutorial scenes use 3 m / 512 ≈ 5.9 mm with 40 mm truncation, and KinectFusion's turntable run used 256³ ([Open3D](https://www.open3d.org/docs/release/tutorial/reconstruction_system/make_fragments.html); [KinectFusion](https://www.doc.ic.ac.uk/~ajd/Publications/newcombe_etal_ismar2011.pdf)).

### 9.4 What to tell users (draft copy) [Inference, grounded in 9.1]

> Depth-camera scans get the overall shape right and lose fine detail. With this camera, sizes are usually right to within about 1 percent, and closer after you check the scale against something you have measured. Surfaces are accurate to roughly 1 to 2 mm. Details smaller than about 5 mm come out soft or missing, and thin parts such as handles or leaves may disappear. Black, shiny and see-through surfaces leave holes; a light coat of matte spray fixes most of them. This camera cannot see closer than about 60 cm, so objects smaller than about 15 cm come out coarse; use the laser scanner for those.

## 10. Q7: finishing for 3D printing at true millimetre scale

- **Scale.**
  - Sensor depth is metric, so the TSDF is in metres. Multiply by 1000 at export.
  - STL carries no unit, and slicers treat it as millimetres [Inference, common practice].
  - 3MF has a model unit attribute that defaults to millimetre [Docs] ([3MF core spec](https://3mf.io/spec/core)). `lib3mf` is already a dependency.
  - True scale still depends on the sensor's scale error (about 1 percent class, section 7.2). Offer a "scale from a known length" step [Inference].
- **Floor cut.**
  - Turntable: the platform plane comes from calibration. Hand-held: from `finishing/support_plane.py`.
  - Cut at plane + 4 mm (`plate_cut.py` `CUT_MARGIN_M`) [Code].
  - Skanect's "Crop to ground" and ReconstructMe's volume offset do the same job [Docs].
- **Watertight**, in order of preference [Docs, Paper, Inference]:
  1. **Planar cap.** After the cut, the open rim lies in one plane. `trimesh.intersections.slice_mesh_plane(..., cap=True)` caps it "with a triangulated polygon" ([trimesh docs](https://trimesh.org/trimesh.intersections.html)).
     - In this venv the cap needs `shapely` plus a triangulator. `mapbox_earcut` (MIT) or `manifold3d` (Apache-2.0) are the permissive choices. `triangle` restricts commercial use. None of them are installed today [Measured here].
     - Check the result with `trimesh` `is_watertight` and `is_winding_consistent`, and keep the largest component (`finishing/isolate.py`).
  2. **Screened Poisson for the remaining holes** (unseen top, deep concavities). Open3D `create_from_point_cloud_poisson` needs oriented normals and returns per-vertex densities. The tutorial trims the lowest 1 percent of densities ([Open3D surface reconstruction](https://www.open3d.org/docs/release/tutorial/geometry/surface_reconstruction.html); [Kazhdan and Hoppe 2013](https://www.cs.jhu.edu/~misha/MyPapers/ToG13.pdf)).
     - For printing, do not trim: closure is the point. Sample points and normals from the TSDF mesh, add points on the base cap, run Poisson at depth 9 (40 cm / 512 ≈ 0.8 mm cells), then cut and cap again.
     - This is the same trade Skanect describes: more closure, less detail.
  3. **Carve the TSDF.** Curless and Levoy fill holes by tessellating "over the boundaries between regions seen to be empty and regions never observed" ([SIGGRAPH 1996](https://graphics.stanford.edu/papers/volrange/)). With `VoxelBlockGrid` attribute access or `UniformTSDFVolume.extract/inject_volume_tsdf`, unseen voxels inside the object's hull can be set to "inside" before marching cubes [Measured here: APIs present]. This is more work; keep it for later.
- **Orientation.** Platform or support normal to +Z, base at Z = 0, turn axis (or object centroid) at X = Y = 0 [Inference]. The webcam path's `support_plane.py` already finds the axis and plane for hand-held scans [Code].
- **Report problems.** Extend `finishing/verdict.py` with non-watertight, thin-wall and holes-closed-by-Poisson warnings [Inference].

## 11. Parameters that matter

| Parameter                 | Turntable                                                       | Hand-turned                                                                    | Hand-held                                                                    | Basis                                  |
| ------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | -------------------------------------- |
| Camera to nearest surface | 0.6 to 0.65 m                                                   | 0.6 to 0.8 m                                                                   | 0.6 to 0.9 m                                                                 | Orbbec 0.6 m floor; z² noise           |
| Camera tilt               | 20 to 35 degrees down                                           | 15 to 30                                                                       | user                                                                         | incidence under about 60 degrees       |
| Views                     | 36 x 10 degrees (24 fast, 72 fine)                              | continuous, about 1 turn per 20 s                                              | continuous                                                                   | BigBIRD, Pang, KinectFusion; Inference |
| Frames per view           | median of 9                                                     | 1                                                                              | 1                                                                            | Mallick; Inference                     |
| Fusion depth range        | 0.55 to 1.0 m, cylinder gate                                    | working volume                                                                 | object gate, to about 1.2 m                                                  | Inference                              |
| Tracking depth range      | none                                                            | object mask only                                                               | to 2.5 m                                                                     | Khoshelham; Inference                  |
| Edge removal              | 3x3 range over 1.5 percent of z, erode 1 px                     | same                                                                           | same                                                                         | BigBIRD; Inference                     |
| Bilateral (tracking only) | none                                                            | d 5, 5 mm, 3 px                                                                | d 5, 5 mm, 3 px                                                              | KinectFusion; PCL scaled               |
| Voxel, truncation         | 2 mm, 9 mm                                                      | 2 mm, 9 mm                                                                     | fine 2 to 3 mm; coarse 8 to 10 mm                                            | section 9.3                            |
| Raycast weight threshold  | 3                                                               | 1 early, then 3                                                                | 1 early, then 3                                                              | Open3D default 3.0                     |
| ICP radii, iterations     | 6, 3, 1.5 mm; 50, 30, 14                                        | same                                                                           | same                                                                         | Open3D colored ICP, scaled             |
| Accept a refinement       | under 1.5 degrees and 3 mm from nominal, fitness over 0.5       | Weise-style render check (under 5 percent beyond 2 mm, loosened for the Astra) | fitness and render check                                                     | Weise et al.; Inference                |
| Pose graph                | `max_correspondence_distance` 1.4x voxel; closing edge N−1 to 0 | loop at 360 degrees                                                            | fragments of 40 to 60 frames, `preference_loop_closure_registration` about 5 | Open3D                                 |
| Platform cut margin       | 4 mm above the plane                                            | 4 mm above the plate                                                           | 4 mm above the table                                                         | `plate_cut.py`                         |
| Poisson depth             | 9                                                               | 9                                                                              | 9                                                                            | Open3D, Kazhdan                        |
| Warm-up before scanning   | measure; 10 to 20 min likely                                    | same                                                                           | same                                                                         | Sarbolandi, Kersten                    |

## 12. What to measure first on the real sensor

Do these before writing pipeline code. Each takes minutes, not a long job.

1. **Warm-up.** From cold, log the mean depth of a fixed matte board at 0.7 m once a second for 30 minutes. Find when it settles to within 0.5 mm.
2. **Minimum range and noise curve.** Matte board at 0.5, 0.55, 0.6, 0.7, 0.8 and 1.0 m, and at 0, 30, 45 and 60 degrees. For each, record:
   - the valid-pixel fraction;
   - the per-pixel temporal standard deviation over 100 frames;
   - the plane-fit RMS of one frame;
   - the plane-fit residual of the 100-frame mean (the systematic ripple).
     This replaces the Kinect coefficients in section 7.2 with Astra numbers and sets the voxel, truncation and bilateral values.
3. **Scale.** Scan a box measured with calipers (or the Ciclop platform, about 25 cm) at 0.7 m. Compare edge lengths. If the error is consistent, store one depth-scale factor per device.
4. **Registration.** Put a chessboard on a box. At 0.7 m, compare color corner positions with depth-edge positions after OpenNI2 registration, or after `cv2.rgbd.registerDepth` with a calibration. Do it at 640x480, and at 1280x720 if that mode is used. Target under 1 px.
5. **Time offset.** Wave a target across the view and compare the color and depth arrival timestamps. Measure the jitter, the dropped frames, and how often pairs fall outside half a frame period.
6. **Edges and holes.** Scan a 10 cm black object, a glossy mug and a matte object. Measure the width of the flying-pixel band at silhouettes (to set the edge threshold) and the hole fraction per material.
7. **Turntable** (once the Astra sits on a tripod beside the Ciclop):
   - the settle time after each step, from depth variance over time;
   - axis repeatability, from two chessboard calibrations (degrees and mm apart);
   - the sum of ICP-measured step angles over 360 degrees, against the commanded steps.
8. **Throughput, on an idle machine.** At 640x480 and 320x240, time `VoxelBlockGrid.integrate`, `ray_cast`, one `compute_odometry_result_point_to_plane` step, `FastICPOdometry.compute`, and the current legacy hybrid odometry. Those numbers decide live versus capture-then-process for the hand-held and hand-turned modes. The probes for this note ran at a load average above 40, so they cannot answer this.

## 13. Risks and open questions

- **Astra Pro on the M1.** OpenNI2 on arm64 macOS and depth-to-UVC registration are unresolved; see `sensor-drivers.md`. Everything here assumes registered frames arrive.
- **Open3D version.** The plan relies on tensor `VoxelBlockGrid` integrate and raycast working in 0.19 on macOS 12 [Measured here]. The memory notes say 0.20's `ScalableTSDFVolume` fuses nothing on macOS 12. Keep the pin, and add a test that fuses a synthetic orbit with `VoxelBlockGrid` so a version bump cannot break it silently.
- **Patents and licenses.** KinFu is non-free in OpenCV, and ElasticFusion, BundleFusion and InfiniTAM are licensed for non-commercial use. None of their code should enter MONOCLE. Open3D (MIT) and Kazhdan's Poisson as bundled in Open3D are the safe bases [Docs]. The owner may want a patent check on frame-to-model tracking (section 4.1).
- **Nguyen coefficients.** Not confirmed from the paper's text in this pass. Measure instead (section 12, item 2).
- **Hand-turned scans** depend on users following the plate advice. Without it, the hand will corrupt both masks and tracking. Expect a lower success rate than the turntable.

## 14. Sources

Papers:

- Newcombe et al., KinectFusion, ISMAR 2011: https://www.doc.ic.ac.uk/~ajd/Publications/newcombe_etal_ismar2011.pdf
- Whelan et al., Kintinuous, RSS 2012 RGB-D workshop: https://www.cs.cmu.edu/~kaess/pub/Whelan12rssw.html
- Whelan et al., ElasticFusion, RSS 2015: https://www.doc.ic.ac.uk/~bglocker/pdfs/whelan2015rss.pdf
- Dai et al., BundleFusion, ACM TOG 2017: https://arxiv.org/abs/1604.01093v3
- Prisacariu, Kähler et al., InfiniTAM v3, 2017: https://arxiv.org/abs/1708.00783
- Choi, Zhou, Koltun, Robust Reconstruction of Indoor Scenes, CVPR 2015: https://openaccess.thecvf.com/content_cvpr_2015/html/Choi_Robust_Reconstruction_of_2015_CVPR_paper.html
- Park, Zhou, Koltun, Colored Point Cloud Registration Revisited, ICCV 2017: https://openaccess.thecvf.com/content_iccv_2017/html/Park_Colored_Point_Cloud_ICCV_2017_paper.html
- Zhou, Koltun, Color Map Optimization for 3D Reconstruction with Consumer Depth Cameras, SIGGRAPH 2014: https://vladlen.info/?p=1436
- Curless, Levoy, A Volumetric Method for Building Complex Models from Range Images, SIGGRAPH 1996: https://graphics.stanford.edu/papers/volrange/
- Kazhdan, Hoppe, Screened Poisson Surface Reconstruction, ACM TOG 2013: https://www.cs.jhu.edu/~misha/MyPapers/ToG13.pdf
- Rusinkiewicz, Hall-Holt, Levoy, Real-Time 3D Model Acquisition, SIGGRAPH 2002: https://graphics.stanford.edu/papers/rt_model/
- Weise, Wismer, Leibe, Van Gool, In-hand Scanning with Online Loop Closure, 3DIM 2009: https://vision.rwth-aachen.de/media/papers/weise-onlineloopclosure-3dim09.pdf
- Aldoma, Prankl, Svejda, Vincze, Object Modelling with a Handheld RGB-D Camera, OAGM 2015: https://arxiv.org/abs/1505.05643
- Singh et al., BigBIRD, ICRA 2014: https://www.cs.cornell.edu/~hema/rgbd-workshop-2014/papers/Singh.pdf
- Pang, Lau, Song, Li, He, A Tool-free Calibration Method for Turntable-based 3D Scanning Systems: https://www.cs.cityu.edu.hk/~rynson/papers/cga14.pdf
- Man, Jones, Li, Zhang, Song, Calibration of Turntable Based 3D Scanning Systems, IEICE 2019: https://www.jstage.jst.go.jp/article/transinf/E102.D/9/E102.D_2019EDP7043/_article/-char/en
- Khoshelham, Oude Elberink, Accuracy and Resolution of Kinect Depth Data for Indoor Mapping Applications, Sensors 2012: https://pmc.ncbi.nlm.nih.gov/articles/PMC3304120/
- Nguyen, Izadi, Lovell, Modeling Kinect Sensor Noise for Improved 3D Reconstruction and Tracking, 3DIMPVT 2012: https://computer.org/csdl/proceedings-article/3dimpvt/2012/4873a524/12OmNAlvHUP
- Maken et al., Improving 3D Reconstruction Through RGB-D Sensor Noise Modeling, Sensors 2025: https://pmc.ncbi.nlm.nih.gov/articles/PMC11819956/
- Mallick, Das, Majumdar, Characterizations of Noise in Kinect Depth Images: A Review, IEEE Sensors Journal 2014: https://tanwimallick.github.io/papers/kinect_noise_sensor.pdf
- Sarbolandi, Lefloch, Kolb, Kinect Range Sensing: Structured-Light versus Time-of-Flight Kinect, CVIU 2015: https://ar5iv.arxiv.org/html/1505.05459
- Pöhlmann et al., Evaluation of Kinect 3D Sensor for Healthcare Imaging, JMBE 2016: https://pmc.ncbi.nlm.nih.gov/articles/PMC5216096/
- Kersten et al., Comparative Geometrical Investigations of Hand-Held Scanning Systems, ISPRS Archives 2016: https://isprs-archives.copernicus.org/articles/XLI-B5/507/2016/
- Teichman, Miller, Thrun, Unsupervised Intrinsic Calibration of Depth Sensors via SLAM, RSS 2013: https://www.roboticsproceedings.org/rss09/p27.html
- Butler et al., Shake'n'Sense, CHI 2012: https://www.microsoft.com/en-us/research/publication/shakensense-reducing-interference-for-overlapping-structured-light-depth-cameras/
- Brown, Lowe, Automatic Panoramic Image Stitching using Invariant Features, IJCV 2007: https://www.cs.ubc.ca/~lowe/papers/07brown.pdf
- Waechter, Moehrle, Goesele, Let There Be Color!, ECCV 2014: https://doi.org/10.1007/978-3-319-10602-1_54

Docs and code:

- Open3D reconstruction system: https://www.open3d.org/docs/release/tutorial/reconstruction_system/index.html (and its make_fragments, register_fragments, refine_registration, integrate_scene, system_overview pages)
- Open3D defaults: https://github.com/isl-org/Open3D/blob/v0.19.0/examples/python/reconstruction_system/initialize_config.py
- Open3D dense SLAM: https://www.open3d.org/docs/release/tutorial/t_reconstruction_system/dense_slam.html
- Open3D customized integration: https://www.open3d.org/docs/release/tutorial/t_reconstruction_system/customized_integration.html
- Open3D colored ICP: https://www.open3d.org/docs/release/tutorial/pipelines/colored_pointcloud_registration.html
- Open3D multiway registration: https://www.open3d.org/docs/release/tutorial/pipelines/multiway_registration.html
- Open3D color map optimisation: https://www.open3d.org/docs/release/tutorial/pipelines/color_map_optimization.html
- Open3D surface reconstruction: https://www.open3d.org/docs/release/tutorial/geometry/surface_reconstruction.html
- OpenCV Orbbec Astra tutorial: https://github.com/opencv/opencv/blob/4.x/doc/tutorials/app/orbbec_astra_openni.markdown and sample https://github.com/opencv/opencv/tree/4.x/samples/cpp/tutorial_code/videoio/openni_orbbec_astra
- PCL KinFu: https://github.com/PointCloudLibrary/pcl/blob/master/gpu/kinfu/src/kinfu.cpp and https://github.com/PointCloudLibrary/pcl/blob/master/gpu/kinfu/src/cuda/bilateral_pyrdown.cu
- Orbbec Astra series: https://www.orbbec.com/products/structured-light-camera/astra-series/
- Astra wiki (community): https://astra-wiki.readthedocs.io/en/latest/about.html
- Skanect settings: https://support.structure.io/article/388-what-do-all-of-these-settings-do
- ReconstructMe turntable post: https://www.reconstructme.net/a-simple-turntable-scanner-with-reconstructme/
- ElasticFusion: https://github.com/mp3guy/ElasticFusion ; BundleFusion: https://github.com/niessner/BundleFusion ; InfiniTAM: https://github.com/victorprad/InfiniTAM
- trimesh slicing: https://trimesh.org/trimesh.intersections.html
- 3MF core spec: https://3mf.io/spec/core
- mvs-texturing: https://github.com/nmoehrle/mvs-texturing

Anecdotes:

- Astra Pro with Skanect: https://3dclub.orbbec3d.com/t/astra-pro-with-skanect/216
- Astra Pro registration at 640x480 vs 1280x720: https://3dclub.orbbec3d.com/t/astra-pro-depth-to-color-registration-problem/329
- ReconstructMe turntable thread: https://groups.google.com/g/reconstructme/c/C4ClNv3tYlQ
