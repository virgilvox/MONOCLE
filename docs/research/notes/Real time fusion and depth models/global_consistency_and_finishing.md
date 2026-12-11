# Global consistency and finishing: loop closure, re-integration, multi-scan stitching, texturing, watertight meshing

Research notes, current as of 2026-12-11. Scope: the stages after per-frame tracking that turn posed frames into one closed, textured model. Repo-relative paths refer to the MONOCLE repository. Range values are written "A to B". Items marked UNVERIFIED come from search snippets, secondary sources or background knowledge that I could not confirm against a primary page.

## 1. Loop closure for dense RGB-D and object scans: detection, correction, and what runs live versus after capture

### Takeaway

Two proven designs exist. The offline one is the Choi, Zhou and Koltun 2015 fragment pipeline, which Open3D ships as its "reconstruction system". It builds short fragments with local pose graphs, registers all fragment pairs globally (FPFH with RANSAC or FGR), prunes false loops with a robust pose graph, and then re-fuses every frame at its optimized pose. The online one is BundleFusion's global sparse-to-dense bundle adjustment with TSDF de-integration and re-integration. For MONOCLE, the Open3D design can be built directly in Python on Open3D. From BundleFusion, take the idea of storing every frame and re-integrating frames whose pose changed, not the code: it is CC BY-NC-SA 4.0 and needs CUDA. ElasticFusion's non-rigid deformation is non-commercial and tied to NVIDIA hardware.

### Cited Findings

**Open3D reconstruction system (Choi 2015 plus Park 2017 colored ICP)**

- The pipeline has four stages. Make fragments uses RGBD odometry, multiway registration and RGBD integration. Register fragments uses global registration, ICP and multiway registration "to detect loop closure". Refine registration uses ICP and multiway registration. Integrate scene re-integrates all RGB-D images into one mesh. [Open3D system overview](https://www.open3d.org/docs/release/tutorial/reconstruction_system/system_overview.html)
- The pipeline "is based on Choi2015" and adopts ideas from Park2017. [Open3D reconstruction system index](https://www.open3d.org/docs/release/tutorial/reconstruction_system/index.html)
- Example config values: `depth_max` 3.0, `voxel_size` 0.05, `depth_diff_max` 0.07, `preference_loop_closure_odometry` 0.1, `preference_loop_closure_registration` 5.0, `tsdf_cubic_size` 3.0, `icp_method` "color", `global_registration` "ransac", `python_multi_threading` true. The page warns that Mac users may hit an unexpected termination with multi-threading and should set it to false. SLAC (non-rigid) optimization is optional, enabled with the `slac` and `slac_integrate` command-line flags. [Open3D system overview](https://www.open3d.org/docs/release/tutorial/reconstruction_system/system_overview.html)
- Making fragments: adjacent frames are aligned with `compute_rgbd_odometry` using the hybrid (photometric plus geometric) Jacobian, starting from identity. Non-adjacent keyframe pairs (indices that are multiples of `n_keyframes_per_n_frame`) get a wide-baseline initialization from OpenCV ORB matching and 5-point RANSAC, and the pair is dropped if that fails. Odometry edges are `uncertain=False` and loop edges are `uncertain=True`. The pose graph is solved with `GlobalOptimizationLM`. In the example a 100-node graph starts with 195 edges and keeps 179 after pruning, with the residual falling from about 3.22e5 to 9.78e3. Each fragment is fused into a `ScalableTSDFVolume` with voxel length `tsdf_cubic_size / 512` and `sdf_trunc` 0.04. The example uses 100 frames per fragment, giving 14 fragments. [Open3D make fragments](https://www.open3d.org/docs/release/tutorial/reconstruction_system/make_fragments.html)
- Registering fragments: voxel downsample, then normals (radius 2x voxel, 30 neighbors) and FPFH (radius 5x voxel, 100 neighbors). Adjacent fragments start from the stored odometry and are refined with multiscale ICP. Loop pairs use global registration (FGR or RANSAC) with a distance threshold of 1.4x voxel, 4-point samples, an edge-length checker of 0.9, and 1,000,000 iterations at 0.999 confidence. A pair is rejected if the transform is identity (trace exactly 4.0) or if the normalized information-matrix overlap falls below 0.3. In the example, 14 fragments give 52 valid pairs and 11 edges are pruned as false positives. The page's own logs show 42 to 35 edges, an inconsistency the page does not explain. [Open3D register fragments](https://www.open3d.org/docs/release/tutorial/reconstruction_system/register_fragments.html)
- Choi, Zhou and Koltun (CVPR 2015) combine geometric registration of scene fragments with robust global optimization based on line processes, and introduce the augmented ICL-NUIM benchmark with realistic noise and harder trajectories. [CVF open access](https://openaccess.thecvf.com/content_cvpr_2015/html/Choi_Robust_Reconstruction_of_2015_CVPR_paper.html)
- The line-process penalty is Ψ(l) = (√l − 1)². [TUM seminar slides](https://cvg.cit.tum.de/_media/teaching/ws2020/seminarshape/material/03_slides_marcinkus_zygimantas.pdf). A secondary review says the method "reduces the average error by a factor of 2 relative to the closest alternative approach" in reconstruction accuracy (UNVERIFIED, secondary). [Liner review](https://liner.com/review/robust-reconstruction-indoor-scenes)

**BundleFusion (Dai et al., ACM TOG 2017): online global optimization plus re-integration**

- For every new frame, SIFT features are detected and matched against all previous frames on the GPU. SIFT takes 4 to 5 ms per frame and matching one pair takes about 0.05 ms, allowing matches "against up to over 20K frames". [BundleFusion paper](https://arxiv.org/pdf/1604.01093)
- Hierarchy: chunks of 11 consecutive frames that overlap by 1 frame. A chunk is discarded if any pair's reprojection error exceeds 0.05 m. The first frame of each chunk is its keyframe, and keyframe features within 0.03 m are merged. A second level then aligns all keyframes globally. The energy combines sparse feature terms with dense photometric and geometric terms, and the dense weight is increased linearly (coarse to fine). Dense verification runs at 80x60. [BundleFusion paper](https://arxiv.org/pdf/1604.01093)
- Re-integration: de-integration is the exact inverse of TSDF integration, D' = (D·W − w·d)/(W − w) and W' = W − w. Each frame stores an "integrated pose" and an "optimized pose". Frames are sorted by the distance between the two, using a 6-DOF vector with rotations weighted by s = (2,2,2,1,1,1). For each new input frame, the top Nfix = 10 frames are de-integrated and re-integrated. [BundleFusion paper](https://arxiv.org/pdf/1604.01093)
- BundleFusion "does not rely on explicit loop closure detection". It contrasts itself with ElasticFusion, which "handles loop closures using non-rigid warping", and says de-integration avoids warping artifacts in rigid structures. [BundleFusion paper](https://arxiv.org/pdf/1604.01093)
- Hardware: Intel Core i7 3.4 GHz with 32 GB RAM, a GTX Titan X for reconstruction and a GTX Titan Black for correspondence search and optimization. It runs "well beyond 30Hz", and the global dense optimization takes under 500 ms at the end of sequences. It is limited to 25,000 frames, about 14 minutes at 30 Hz. Apt 0 (8,560 frames) needs 20 GB of RAM to store frames, plus 5.3 GB of GPU memory at 4 mm voxels or 1.9 GB at 1 cm. [BundleFusion paper](https://arxiv.org/pdf/1604.01093)
- Sensor-dependent thresholds: for Kinect data, the dense reprojection threshold is 0.3 m and residuals above 0.16 m are pruned. For noisy synthetic ICL-NUIM data the values are 0.1 m and 0.08 m. [BundleFusion paper](https://arxiv.org/pdf/1604.01093)
- License: "Creative Commons Attribution-NonCommercial-ShareAlike 4.0". The last push to the repo was in May 2020. [BundleFusion repo](https://github.com/niessner/BundleFusion)

**ElasticFusion**

- ElasticFusion is "freely available for non-commercial use only". It needs "a very fast nVidia GPU (3.5TFLOPS+)" and CUDA, and the tracking code would have to be rewritten for a non-NVIDIA GPU. Global loop closure uses "fern keyframe encoding" with a fern threshold default of 0.3095. Local loop closure has residual, inlier and covariance thresholds. The deformation graph node count is limited by texture size (16384). The paper title is "Dense SLAM Without A Pose Graph". [ElasticFusion repo](https://github.com/mp3guy/ElasticFusion)

**Other licenses relevant to loop-closure code**

- ORB-SLAM3 is GPL-3.0. MASt3R and MASt3R-SLAM are CC BY-NC-SA 4.0. The Fast Global Registration repo is MIT but archived. Checked with the GitHub API on 2026-12-11. [ORB_SLAM3](https://github.com/UZ-SLAMLab/ORB_SLAM3), [MASt3R](https://github.com/naver/mast3r), [MASt3R-SLAM](https://github.com/rmurai0610/MASt3R-SLAM), [FastGlobalRegistration](https://github.com/isl-org/FastGlobalRegistration)

**MONOCLE current state**

- The sidecar already has ORB keyframe loop-edge detection with metric scale, feeding an Open3D `PoseGraph` optimizer (`sidecar/monocle_sidecar/pose/loop_closure.py`, `pose/orb_pgo.py`, `pose/pose_graph.py`). Per the brief, this is not in the default engine paths, and fusion is a single Open3D TSDF (`sidecar/monocle_sidecar/fusion/tsdf_volume.py`). [repo: sidecar/monocle_sidecar/pose/, fusion/]

### Inferences

- What runs live and what runs after:
  - Live, but GPU-heavy: BundleFusion (two desktop GPUs in 2017) and ElasticFusion (fast NVIDIA GPU). Neither runs on an M1 as published.
  - Live and CPU-friendly for detection only: keyframe retrieval with ORB or SIFT descriptors, with a bag of words or exhaustive matching.
  - After capture: the Open3D/Choi pipeline. At room scale it is slow; BundleFusion reports Redwood taking 2.6 to 13.2 hours per sequence. Object scans are much smaller (hundreds of frames, so 3 to 15 fragments), which makes all-pairs fragment registration cheap.
- Recommended design for MONOCLE:
  1. Always store every frame (color, depth, intrinsics, odometry pose) for the session. Every later stage depends on it.
  2. Add a post-capture "Optimize" stage that follows the Open3D reconstruction system. Use smaller fragments for objects (about 20 to 50 frames instead of 100), and an object-scale voxel size (roughly 1/100 to 1/200 of the object diagonal rather than 5 cm). Try all fragment pairs, then optimize the pose graph with loop edges marked uncertain so the line process can prune bad loops. Then run a colored-ICP refinement and re-fuse all frames from scratch into a new TSDF. Re-fusing from scratch is the offline equivalent of BundleFusion's re-integration, and for objects it costs seconds.
  3. Live correction (optional, later): keep a keyframe database. On a verified loop, re-optimize the pose graph and re-integrate the 10 frames with the largest pose change per incoming frame (BundleFusion's Nfix rule). UNVERIFIED: I found no Open3D API that de-integrates a frame from `ScalableTSDFVolume` or the tensor `VoxelBlockGrid`. Live re-integration therefore needs either a custom TSDF with symmetric subtract, or a background rebuild of the whole volume, which is feasible for small objects.
  4. Exhaustive keyframe matching is affordable for object scans (well under a few hundred keyframes). BundleFusion matches every frame against all previous frames with SIFT, so bag-of-words retrieval is optional at this scale. UNVERIFIED background: SIFT has been in the main OpenCV module since 4.4 after the patent expired, so OpenCV contrib 4.10 has it.
  5. With monocular depth (Depth Anything), loop edges also carry scale error. Keep the existing metric-scale calibration and treat large-residual loop edges as uncertain, so the robust optimizer can drop them.
  6. Do not link BundleFusion, ElasticFusion or MASt3R code: their licenses are non-commercial and incompatible with a freely redistributable AGPL app. ORB-SLAM3 (GPL-3.0) is license-compatible with AGPL, but it is a full SLAM system and heavier than needed.

### Gaps

- I could not retrieve the Choi 2015 PDF (CVF returned 403), so its trajectory-error tables with and without line processes are missing.
- I found no Open3D documentation of a TSDF de-integration call.
- I found no documentation that Skanect performs loop closure at all. Its settings page lists none.
- Learned place recognition (NetVLAD and successors) was not researched. For object-scale keyframe sets it is probably unnecessary (inference).

## 2. Merging partial scans (object flipped over): global registration, refinement, and how commercial tools do "auto align"

### Takeaway

The standard chain is: crop each pass to the object, downsample, compute FPFH, run RANSAC (or FGR or TEASER++) for a coarse pose, refine with point-to-plane or colored ICP, then re-fuse the frames of all passes into one volume. Learned matchers are far better at low overlap (GeoTransformer registration recall 92.5% on 3DMatch and 74.2% on 3DLoMatch) than FPFH with RANSAC (about 65% and 15%). They need PyTorch with CUDA extensions, though, so for this app the practical choice is FPFH with RANSAC, multiple hypotheses and a validity check, plus a manual three-point fallback. That is the combination every commercial tool ships. Documented failures are small overlap, and symmetric or repetitive objects aligning 180 degrees off.

### Cited Findings

**Algorithms and libraries**

- Open3D provides FPFH, RANSAC with correspondence checkers, FGR, and multiway pose-graph registration, as used in its fragment registration stage (parameters in section 1). [Open3D register fragments](https://www.open3d.org/docs/release/tutorial/reconstruction_system/register_fragments.html)
- GeoTransformer (MIT) results: on 3DMatch, FMR 98.2, IR 70.9, RR 92.5. On 3DLoMatch, FMR 87.1, IR 43.5, RR 74.2. It claims "no RANSAC is required", giving a "100 times acceleration", and over 7% better registration recall on 3DLoMatch. It was tested on Ubuntu 20.04 with PyTorch 1.7.1 and CUDA 11.1; CPU and macOS are not documented. Pretrained weights are available. The last push was in November 2023. [GeoTransformer repo](https://github.com/qinzheng93/GeoTransformer)
- MAC combined with GeoTransformer reports 95.7% and 78.9% registration recall on 3DMatch and 3DLoMatch. With FPFH descriptors, the same line of work reports RANSAC-1M at 65.29 and 15.34, TEASER at 75.79 and 25.88, and FGR at 40.91 on 3DMatch. Protocols and descriptors differ across papers, so treat these as indicative (UNVERIFIED, taken from a search snippet of the table). [MAC paper](https://arxiv.org/pdf/2305.10854)
- PREDATOR targets low-overlap registration. Its sampling ablation shows about 89.0 on 3DMatch and 59.8 on 3DLoMatch (UNVERIFIED, search snippet). The repo is MIT. [PREDATOR paper](https://arxiv.org/pdf/2011.13005), [OverlapPredator repo](https://github.com/prs-eth/OverlapPredator)
- TEASER++ (MIT) is C++ with Python and MATLAB bindings. The Python binding is installed from source with `pip install .`. Linux and macOS (Homebrew cmake, boost, eigen) are documented, and Windows is not mentioned. In the example, 1,889 correspondences with 1,700 outliers (about 90%) solve in about 0.79 s (C++) or 0.95 s (Python), hardware unstated. [TEASER++ repo](https://github.com/MIT-SPARK/TEASER-plusplus). The PyPI name `teaserpp-python` returned no project on 2026-12-11 (my check of the PyPI JSON API).

**Commercial tools**

- Artec Studio 20: auto-alignment aligns several scans at once without point pairs and "may fail if scans have a small overlapping area". Results may include unregistered scans or extra collections of aligned scans. The fallback is Best Fit Alignment with Points (manual point pairs). Global registration runs after alignment, with modes "Geometry and texture", "Geometry" or "Reference cloud". Key frame ratio is 0 to 0.6; values above 0.7 are possible but slow. "Search features within" is 3 to 5 mm for Spider, 5 mm for Eva and Leo, and 50 mm in Geometry-and-texture mode. Outlier removal runs before fusion with a 3D-noise level of 2 (noisy) or 3. [Artec Studio 20 data processing](https://docs.artec3d.com/as/20/en/process.html)
- Artec Studio 12.1 cut global registration on a 9,200-frame vehicle dataset from 1 h 56 m (AS 11) to 6 m 8 s (vendor figure, hardware not given; superseded by later versions). [Artec news](https://artec3d.com/news/global-registration-20-times-faster-in-artec-studio-121)
- Creality Scan offers four multi-project modes: Feature Alignment Auto, Feature Alignment Manual, Marker Alignment Auto and Marker Alignment Manual. Auto needs "a sufficiently large common feature area". Manual needs at least three pairs of corresponding, non-collinear points. Auto feature alignment is "not suitable for objects with repetitive features (e.g., circular or ring-shaped objects) or very small objects". [Creality wiki alignment](https://wiki.creality.com/en/3d-scanner/crealityscan/alignment), [Creality alignment tips](https://wiki.creality.com/en/3d-scanner/tutorials/general/alignment_tips) (content via search summary; the pages are JavaScript-rendered and did not fetch)
- The Creality Otter tutorial says to scan upright, then lay the object on its side or upside down for a second scan, then align the two fused point clouds automatically or manually. [Creality Otter tutorial](https://wiki.creality.com/en/3d-scanner/cr-scan-otter/tutorial) (via search summary)
- Revo Scan 5 offers Feature and Manual alignment, and scans must be fused before merging. [Revo Scan 5 manual](https://revopedia.revopoint3d.com/en/Revoscan/Revoscan5usermanual/Modelediting) (via search summary). Revopoint's blog says feature alignment needs overlap and that marker alignment needs "at least 4 markers in corresponding places". [Revopoint blog](https://www.revopoint3d.com/blogs/blog/how-to-merge-scans-from-different-scanners-together)
- User reports on the Revopoint forum: about 20 to 30% overlap is recommended. Auto alignment "did not recognize that the object has been turned 180 degrees", and symmetrical features get flipped by 180 degrees. Workarounds are marker or manual mode, or aligning in CloudCompare or MeshLab. These are anecdotes from 5.5.x versions, and the exact thread for each quote is UNVERIFIED. [Revopoint forum: merging best practices](https://forum.revopoint3d.com/t/best-practices-for-merging-multiple-scans/40839), [Revopoint forum: manual alignment errors](https://forum.revopoint3d.com/t/manual-alignment-errors/38440)
- Skanect's settings guide lists no alignment or merge tool. A 2013 user-group reply suggests aligning Skanect meshes in MeshLab instead. [Structure support: Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do), [Skanect group thread](https://groups.google.com/g/skanect/c/OGDZWmeXY30)

### Inferences

- Recommended "Add another side" flow for MONOCLE:
  1. Keep each pass as its own session (frames, poses, TSDF mesh), and run the existing crop and plate cut on each, so only object surface remains. This matters because the support plane is the largest shared feature and would otherwise dominate the match.
  2. Coarse step: sample 20k to 50k points per pass with a voxel of about 1/100 of the object diagonal. Compute FPFH and run Open3D RANSAC with a mutual filter several times. Keep the top hypotheses rather than only the best.
  3. Score each hypothesis by ICP fitness and color agreement, plus a free-space test: points of pass A must not land in space that pass B's TSDF observed as empty. The free-space test is the cheapest defense against the 180-degree flip failure the vendors and users report, because a flipped object fills space the camera saw through.
  4. Fine step: multiscale colored ICP (Open3D, Park 2017) for textured objects, point-to-plane ICP otherwise. UNVERIFIED background: Open3D also has generalized ICP (`registration_generalized_icp`).
  5. Merge by transforming the second pass's camera poses and re-fusing all frames of both passes into one TSDF, then Poisson. This beats concatenating meshes, because overlap regions get averaged in the volume instead of double surfaces.
  6. With three or more passes, build a pose graph over passes (Open3D multiway registration) so the error spreads evenly.
  7. Always offer a manual fallback: click three or more corresponding points, then run ICP. Artec, Creality and Revopoint all ship this, which says auto alignment fails often enough to need it.
  8. Guide capture: ask for about 30% or more overlap between passes. FPFH with RANSAC drops to about 15% recall on 3DLoMatch (10 to 30% overlap pairs).
- Learned registration (GeoTransformer, PREDATOR) is MIT-licensed but needs CUDA-built ops. Running it on M1 via CPU, MPS or ONNX is unverified, so treat it as a later experiment.

### Gaps

- No vendor publishes success rates for auto alignment; only forum anecdotes exist.
- I found no benchmark of FPFH with RANSAC on small tabletop objects. 3DMatch is indoor scene fragments.
- EXScan's multi-group merge workflow page was not retrieved; only its scan-mode settings page was.

## 3. Turntable-specific consistency: closing the 360-degree loop, estimating the axis, and what commercial turntable scanners do

### Takeaway

A turntable gives a strong prior: every view is the same rigid object rotated about one fixed axis by a known angle. Estimate the axis (direction plus a point on it) once per setup, either from a calibration target or from the scan data. Then model each pose as a rotation about that axis, refine only small per-step angle corrections with ICP edges, and add a last-to-first edge to close the loop. Commercial turntable scanners mostly do not trust the motor angle alone. EinScan offers coded targets on the turntable or markers. Revopoint and Creality track features or markers frame to frame, and Creality uses the turntable mainly to remove the plate points.

### Cited Findings

- EinScan SE/SP V2 alignment modes: Features, Markers, "Turntable Coded Targets" ("Using coded markers on turntable to align. Make sure the objects do not move on turntable during scanning."), Hybrid and Global Markers. Turntable steps per circle are 8 to 180 (default 8) and speed is 1 to 10. The page also says "The turntable is disabled under the features align mode" and under hybrid mode. [EinScan scan parameters](https://docs.shining3d.com/einscan/mac/3.2.0/sesp2/en-us/scanparameters/)
- Shining3D OptimScan: marker features are unavailable in turntable alignment mode, and with fewer than 3 public markers it falls back to feature alignment automatically (via search summary). [OptimScan turntable scanning](https://docs.shining3d.com/optimscan-q12/1.0.5/en-us/turntable-scanning)
- RangeVision aligns turntable scans by markers only, so "axis evaluation is not needed". Groups with different reference nets are aligned later in a Processing / Alignment tab (via search summary). [RangeVision notes](https://rangevision.notion.site/Scanning-with-markers-on-a-turntable-20c9f02f335049398795362a8068e112)
- Creality Otter and Ferret: the turntable option removes "the point clouds on the turntable plane" during tracking (via search summary). [Creality Otter tutorial](https://wiki.creality.com/en/3d-scanner/cr-scan-otter/tutorial)
- Axis from data: a 2019 IEICE paper determines the turntable rotation axis "from only the 3D scan sequence of the input object". It registers scans taken at a known step, recovers an initial axis, and iteratively refines it, using 30-degree steps (12 scans). [IEICE Trans. Inf. & Syst. 2019](https://www.jstage.jst.go.jp/article/transinf/E102.D/9/E102.D_2019EDP7043/_article/-char/en)
- Axis calibration alternatives in the literature include a checkerboard rotated on the plate, a sphere of known diameter, a cuboid block, and a dual-turntable "angle cancellation" method. Accurate axis calibration is called the bottleneck for micrometer-level registration in structured-light turntable systems (via search summary; per-claim attribution UNVERIFIED). [Dual-turntable axis calibration](https://ro.uow.edu.au/test2021/6407), [CGA 2014 paper](https://www.cs.cityu.edu.hk/~rynson/papers/cga14.pdf), [Applied Optics](https://opg.optica.org/abstract.cfm?URI=ao-65-26-9211)
- MONOCLE already estimates an axis from the circle of camera centers (`camera_path_axis`) for cropping and plate cutting. [repo: sidecar/monocle_sidecar/finishing/support_plane.py]

### Inferences

- Recommended turntable consistency scheme for the Ciclop:
  1. Calibrate the axis once per hardware setup. Put a ChArUco board (OpenCV contrib aruco) on the plate and step through the angles. Fit a plane and a circle to the board origin positions: the plane normal is the axis direction and the circle center is a point on the axis. Store it with the camera intrinsics. Recalibrate if the camera moves.
  2. Data-driven check per scan: for view pairs k steps apart, run ICP and convert the relative transform to a screw axis (axis of R, and a point p solving (I − R)p = t in the least-squares sense). The median over pairs should match the calibrated axis. A disagreement flags camera bumps or a slipping object.
  3. Pose model: T_i = A · Rot_z(θ_i + δ_i) · A⁻¹, where A is the axis frame, θ_i comes from motor steps and δ_i are small corrections. Solve with an Open3D pose graph: strong-information edges between consecutive views from the known angle, ICP edges between views 1 to 3 steps apart, and a last-to-first edge that closes the loop. Then re-fuse.
  4. Silhouette carving depends entirely on axis accuracy. An axis error widens the carved hull, so carving should use the calibrated axis and not the nominal plate center.
  5. Use a separate ring per pass for a flipped object: each pass is its own axis-constrained loop, and the passes are merged with the section 2 flow.
  6. The sum of the δ-corrected step angles should come to 360 degrees. A large residual means the object slid on the plate; warn the user instead of fusing a smeared model.

### Gaps

- No vendor documentation explains how Revopoint or Creality combine motor angle with tracking. Their turntables appear to be used without angle feedback, but I found no source either way.
- The Ciclop's own Horus software calibration approach was not researched.
- I found no published accuracy figures for data-only axis estimation on low-cost hardware.

## 4. Texturing: per-vertex color versus atlases, color map optimization, mvs-texturing, exposure and seams

### Takeaway

Per-vertex color from the TSDF blurs because it averages misaligned images, and its resolution is capped by mesh density. The two fixes stack. First, correct the image-to-mesh alignment with Zhou and Koltun's color map optimization, which ships in Open3D, optimizes camera poses plus a per-image warp grid, and writes per-vertex colors. Second, bake a texture atlas: either Open3D's `compute_uvatlas` plus `project_images_to_albedo` (built in, CPU, blends views), or mvs-texturing (BSD-3, MRF view selection plus global and local seam leveling, sharpest output, but a C++ tool you must build per platform). Lock exposure and white balance during capture. Every texturing method seams worse without it.

### Cited Findings

**Zhou and Koltun, SIGGRAPH 2014 (color map optimization)**

- Input was an Asus Xtion Pro Live streaming VGA depth at 30 fps and SXGA (1280x1024) color at 10 fps, with KinectFusion geometry. Keyframes are picked greedily by a blurriness metric (Crete 2007), one per (1, 5) second window. [Zhou and Koltun 2014](https://www.cs.princeton.edu/courses/archive/fall16/cos526/papers/zhou14.pdf)
- It optimizes the camera pose per keyframe plus a non-rigid image-plane deformation on a 20x16-cell grid (21x17 control vertices), with λ = 0.1. Alternating optimization takes 0.59 to 1.02 s per iteration, versus 16.07 to 39.34 s for Gauss-Newton, on an Intel i7 3.2 GHz with 24 GB RAM. 200 iterations are used, and normalized residuals fall, for example, from 0.081 to 0.049. [Zhou and Koltun 2014](https://www.cs.princeton.edu/courses/archive/fall16/cos526/papers/zhou14.pdf)
- The final color is a per-vertex weighted average with weight μ·cos(θ)/d². The authors note this is "highly simplistic" and produces artifacts with specular highlights. PCL volumetric blending at a 512³ grid in a 0.8 m³ volume "fails to resolve misalignments". [Zhou and Koltun 2014](https://www.cs.princeton.edu/courses/archive/fall16/cos526/papers/zhou14.pdf)
- Open3D implements it as `run_rigid_optimizer` and `run_non_rigid_optimizer` (the "anchor points" image warp). Inputs are the mesh, RGBD images and a camera trajectory, and the example uses `maximum_iteration=300`. In the example, the rigid residual falls from about 21,628 to 9,387 by iteration 100, and non-rigid reaches about 6,907. The prose mentions a `non_rigid_camera_coordinate` flag that the code does not use. [Open3D color map optimization](https://www.open3d.org/docs/release/tutorial/pipelines/color_map_optimization.html)

**Open3D atlas baking (tensor API)**

- `compute_uvatlas(size=512, gutter=1.0, max_stretch≈0.1667, parallel_partitions=1, nthreads=0)` requires manifold input, runs on CPU only, and parallel partitions "can lead to results with lower quality". `bake_vertex_attr_textures` bakes float vertex attributes into textures. [Open3D t.geometry.TriangleMesh](https://www.open3d.org/docs/release/python_api/open3d.t.geometry.TriangleMesh.html)
- `project_images_to_albedo(images, intrinsic_matrices, extrinsic_matrices, tex_size=1024, update_material=True)` needs `texture_uvs`, blends overlapping images, and runs on CPU only. The docs say: "For best results, use images captured with exposure and white balance lock". [Open3D t.geometry.TriangleMesh](https://www.open3d.org/docs/release/python_api/open3d.t.geometry.TriangleMesh.html)

**Waechter, Moehrle, Goesele, ECCV 2014 ("Let There Be Color")**

- View selection is a pairwise MRF solved with graph cuts and alpha expansion. The data term is the gradient-magnitude integral over the face's projection, so close, sharp views win. A mean-shift photo-consistency check rejects views that see occluders. The smoothness term is a Potts model, chosen because Lempitsky and Ivanov's seam-error term was a bottleneck and favored blurry distant views. [Waechter et al. 2014](https://link.springer.com/content/pdf/10.1007/978-3-319-10602-1_54.pdf)
- Global seam leveling solves per-vertex color offsets with support regions along seam edges, using conjugate gradients to a 1e-5 relative residual, "typically < 200 iterations". Local Poisson editing then runs only on a 20-pixel border strip per patch, with one SparseLU factorization reused across channels. [Waechter et al. 2014](https://link.springer.com/content/pdf/10.1007/978-3-319-10602-1_54.pdf)
- Runtime: Castle Ruin (287 views at 5616x3744, 20.3 M faces) textures in under 80 minutes on two 8-core Xeon E5-2650v2 CPUs with 128 GB. The other test sets are Statue (334 views, 4.9 M faces) and City Wall (561 views, 8.2 M faces). [Waechter et al. 2014](https://link.springer.com/content/pdf/10.1007/978-3-319-10602-1_54.pdf)
- mvs-texturing is BSD 3-Clause (LICENSE.txt and README). It requires cmake 3.1 or later, libpng, libjpg, libtiff and libtbb, and auto-downloads rayint, Eigen, MVE and mapMAP. Linux is the documented platform; for Windows the README says it "should be possible but we haven't checked it". It has 64 open issues, and the last push was 2026-03-11. [mvs-texturing repo](https://github.com/nmoehrle/mvs-texturing). Conflict: one search summary claimed a non-commercial restriction and a US patent note. The current README section is titled "License, Patents and Citing" but states only BSD 3-Clause, and I found no patent text, so treat the patent question as UNVERIFIED.

**Comparisons and later work**

- Bi et al. (SIGGRAPH 2017) report that Waechter's graph cut and Zhou and Koltun's warping both leave visible seams under large geometry and pose errors, and that their patch-synthesis method does better. [Bi et al. 2017](https://people.engr.tamu.edu/nimak/Data/SIGGRAPH17_Texturemapping.pdf) (via search summary)
- Fu et al. (CVPR 2018) use global-to-local optimization, note that Zhou and Koltun must subdivide the mesh, and report fewer seams. [Fu et al. 2018](https://openaccess.thecvf.com/content_cvpr_2018/papers/Fu_Texture_Mapping_for_CVPR_2018_paper.pdf) (via search summary). Huang et al. (CVPR 2020) use a learned adversarial loss for sharper textures. [Huang et al. 2020](https://openaccess.thecvf.com/content_CVPR_2020/papers/Huang_Adversarial_Texture_Optimization_From_RGB-D_Scans_CVPR_2020_paper.pdf)

**Commercial behavior**

- Artec Studio texturing cuts the surface into pieces, unfolds them and nests them into an atlas. Output goes up to 16K (16384x16384), which needs at least 3 GB of GPU memory. Options include Inpaint missing texture, Prioritize sharp images, Reduce glare and Reuse UV map, plus brightness, saturation, hue, contrast and gamma sliders. Artec advises simplifying the mesh before texturing. [Artec Studio 20 data processing](https://docs.artec3d.com/as/20/en/process.html)
- Skanect: Colorize "will overlay the color captured from the color camera", with a resolution option and a Highest Quality toggle. Inpaint Colorless colors faces no frame saw. [Structure support: Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do)

### Inferences

- Recommended texturing chain for MONOCLE:
  1. During capture, lock auto exposure and white balance where the device allows (UVC controls on webcams and the Astra color stream). Store full-resolution color keyframes chosen by sharpness, for example the sharpest frame per 0.3 to 1 s or per 10 to 15 degrees of turntable rotation.
  2. After geometry is final (Poisson, cleanup, decimation to roughly 100k to 300k triangles), run Open3D rigid color map optimization on the keyframes, and non-rigid only if seams remain. For monocular-depth sessions, feed depth rendered from the final mesh rather than the network depth, so the visibility test matches the geometry. UNVERIFIED that Open3D accepts arbitrary depth here, but the API takes RGBDImage per camera.
  3. Bake an atlas with `compute_uvatlas` (after manifold cleanup, since it requires manifold input) and `project_images_to_albedo` using the optimized camera poses. Use 2048 to 4096 textures for objects. Export glTF or OBJ+PNG for viewing, and keep per-vertex color for PLY and 3MF.
  4. As an optional high-quality path, bundle the mvs-texturing `texrecon` binary per platform. Its input is a mesh plus images with `.cam` files, so MONOCLE needs a small exporter. It gives sharper patches and global plus local seam leveling, at the cost of a native build on macOS arm64, Windows and Linux.
  5. If exposure could not be locked, normalize per-keyframe gain and offset against overlapping keyframes before projection. This is a cheap version of global seam leveling.

### Gaps

- I found no quantitative side-by-side metric (PSNR or a perceptual score) comparing Open3D albedo projection, Open3D color map optimization and mvs-texturing.
- macOS arm64 builds of mvs-texturing are unverified, and there are no published binaries.
- No M1 timings exist for any of these steps.

## 5. Watertight meshing and cleanup: screened Poisson, hole filling, fragment removal, simplification, printable manifolds

### Takeaway

For a closed, printable result, run screened Poisson on oriented points from the fused mesh, then keep the main component, decimate, repair to a 2-manifold, and verify. Poisson is available in Open3D or as the PoissonRecon binary (MIT, more options, density-based trimming tool); Neumann boundary is the default. For repair and verification, Manifold (Apache-2.0, arm64 wheels) guarantees manifold output, and pymeshfix (GPL-3.0) handles badly broken meshes. Skanect's "Watertight" is documented only as producing "a single, closed surface" with four smoothing levels; its algorithm is not public.

### Cited Findings

**Screened Poisson**

- PoissonRecon is MIT-licensed; the README shows version 18.76, with the last push on 2026-11-15. Defaults: `depth` 8, `pointWeight` (the screening weight) at twice the B-spline degree (2 at the default degree 1), and `samplesPerNode` 1.5. Use about 1.0 to 5.0 samples per node for clean data and about 15 to 20 for noisy data. `bType`: 1 free, 2 Dirichlet, 3 Neumann (default). Other options: `density` outputs per-vertex sampling density, `colors` interpolates per-sample color (the data pull factor defaults to 32), and `width` sets the finest cell size directly. SurfaceTrimmer removes vertices whose density falls below the `trim` value (example 7), and `removeIslands` with `aRatio` 0.001 drops small pieces. The trimmed result "does not close up the holes". An `envelope` option constrains the reconstruction with a watertight mesh. [PoissonRecon repo](https://github.com/mkazhdan/PoissonRecon)
- Open3D's `create_from_point_cloud_poisson` is "basically a wrapper of the code of Kazhdan". The example uses `depth=9` and returns per-vertex densities. It removes vertices below the 0.01 density quantile (563,112 to 557,480 vertices). It needs normals and suggests `orient_normals_consistent_tangent_plane(100)` when orientation is inconsistent. [Open3D surface reconstruction](https://www.open3d.org/docs/release/tutorial/geometry/surface_reconstruction.html)

**Cleanup operators**

- Open3D tensor mesh offers `fill_holes(hole_size=1e6)`, which triangulates boundary loops, and `simplify_quadric_decimation(target_reduction, preserve_volume=True)` (Garland and Heckbert; 0.9 keeps about 10%, and the target is not guaranteed). It also has `remove_non_manifold_edges`, which repeatedly deletes the smallest-area adjacent triangles, and boolean union, difference and intersection, which need manifold inputs. All run on CPU. [Open3D t.geometry.TriangleMesh](https://www.open3d.org/docs/release/python_api/open3d.t.geometry.TriangleMesh.html)
- Skanect: Watertight "algorithmically attempts to create a watertight mesh", with four smoothing levels, and "the higher the smoother, the better chance... of creating a 100% watertight mesh". Fill Holes offers Watertight, Opened Hull and Closed Hull strategies with a hole-size limit. Remove Parts drops parts smaller than a percentage of the biggest part. Simplify reduces faces. Move & Crop handles the ground plane. [Structure support: Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do)
- Artec Studio 20: fusion Fill holes options are radius-based, relative radius, manual, None, or "All (watertight)". Fusion types are Smart, Sharp, Smooth and Basic. The minimum max-mesh resolution is 0.5 mm for Eva, 0.6 mm for Leo, 0.15 mm for Spider and 0.1 mm for Spider II. Remove Small Objects offers "All except largest" or a polygon-count threshold. [Artec Studio 20 data processing](https://docs.artec3d.com/as/20/en/process.html)

**Manifold, repair and simplification libraries (checked 2026-12-11)**

- Manifold is Apache-2.0 and promises "guaranteed manifold output without caveats or edge cases". It requires manifold input; `Merge` fixes "slightly non-manifold meshes", and worse cases need "automated repair tools". It advises against STL and recommends 3MF or glTF with `EXT_mesh_manifold`. Users include Blender, OpenSCAD and trimesh. [Manifold repo](https://github.com/elalish/manifold)
- `manifold3d` 4.0.0 was uploaded to PyPI on 2026-12-09 with `macosx_11_0_arm64` and `macosx_10_14_universal2` wheels for CPython 3.12. The npm package `manifold-3d` is at 4.0.0, Apache-2.0. [manifold3d on PyPI](https://pypi.org/project/manifold3d/), [manifold-3d on npm](https://www.npmjs.com/package/manifold-3d)
- meshoptimizer is MIT; the npm package is at 1.3.0. The PyPI package named `meshoptimizer` (0.2.30a0) has no macOS wheels. [meshoptimizer repo](https://github.com/zeux/meshoptimizer), [meshoptimizer on npm](https://www.npmjs.com/package/meshoptimizer), [meshoptimizer on PyPI](https://pypi.org/project/meshoptimizer/)
- fast-simplification 0.2.0 (MIT) and pyfqmr 0.5.0 (MIT) ship `macosx_11_0_arm64` CPython 3.12 wheels. [fast-simplification](https://pypi.org/project/fast-simplification/), [pyfqmr](https://pypi.org/project/pyfqmr/)
- PyMeshLab is GPL-3.0; version 2025.7.post1 ships CPython 3.12 `macosx_11_0_arm64` wheels. [PyMeshLab on PyPI](https://pypi.org/project/pymeshlab/), [PyMeshLab repo](https://github.com/cnr-isti-vclab/PyMeshLab)
- pymeshfix is GPL-3.0; version 0.18.1 ships abi3 `macosx_11_0_arm64` wheels. [pymeshfix repo](https://github.com/pyvista/pymeshfix), [pymeshfix on PyPI](https://pypi.org/project/pymeshfix/)
- ManifoldPlus has no license file per the GitHub API, so it is not safely redistributable. [ManifoldPlus repo](https://github.com/hjwdzh/ManifoldPlus)
- Superseded: Open3D 0.20.0 was uploaded to PyPI on 2026-09-16 (MIT) with a `macosx_11_0_arm64` CPython 3.12 wheel. Open3D 0.19.0, which MONOCLE bundles, shipped universal2 macOS wheels tagged 10.15 for CPython 3.10 to 3.12. [open3d on PyPI](https://pypi.org/project/open3d/), [Open3D 0.19.0 release notes](https://newreleases.io/project/github/isl-org/Open3D/release/v0.19.0) (0.19 tags via search snippet)

### Inferences

- Recommended finishing chain for small objects (5 to 30 cm):
  1. Take vertices and normals from the TSDF mesh after the existing crop and plate cut. TSDF gradient normals are already outward-consistent, so normal orientation is rarely needed.
  2. Screened Poisson with resolution matched to the TSDF voxel. The finest cell is roughly the padded bounding box divided by 2^depth: for a 20 cm object, depth 8 gives about 0.9 mm and depth 7 about 1.7 mm. Use depth 8 for depth-camera scans at 1 to 2 mm voxels, and 7 to 8 for monocular-depth scans. UNVERIFIED: whether Open3D's wrapper exposes `samplesPerNode` and the boundary type. If it does not, bundling the MIT PoissonRecon binary gives `samplesPerNode` 5 to 15 for noisy monocular depth, plus density trimming.
  3. Two output modes. "Print" keeps the closed Poisson surface: Neumann closes the plate-cut bottom with a smooth cap, which is what a printable model needs. "View" trims low-density vertices (Open3D quantile 0.01 to 0.05, or SurfaceTrimmer) to drop invented surface.
  4. Clean up in this order: keep the largest connected component (or components above a share of the largest, as Skanect and Artec do), remove degenerate triangles and non-manifold edges, run Manifold `Merge` and check the status, then decimate (Open3D quadric or fast-simplification) to the target count. Use pymeshfix only when Manifold rejects the mesh.
  5. Export 3MF for printing, per Manifold's advice, and glTF or OBJ for textured viewing. In the Electron renderer, meshoptimizer via npm can produce LOD meshes for display.
  6. Licensing: the GPL-3.0 tools (PyMeshLab, pymeshfix) can legally ship in an AGPL-3.0 app (UNVERIFIED legal reading: GPLv3 section 13 allows combining with AGPLv3). Apache-2.0 Manifold and MIT PoissonRecon carry no copyleft concerns.
- macOS 12.7 compatibility: every wheel listed above is tagged `macosx_11_0` or lower, so it should install on macOS 12. Runtime minos checks, like the earlier onnxruntime issue, should still be verified on the M1.

### Gaps

- Skanect's watertight algorithm is not documented anywhere I found.
- The PoissonRecon version vendored inside Open3D, and the parameters its Python wrapper exposes beyond `depth`, were not verified.
- I found no published study of Poisson settings for small tabletop objects.

## 6. Quantitative evidence: drift with and without global optimization, registration success rates, texture quality

### Takeaway

On short, simple TUM sequences, global optimization changes little (fr2/xyz is 1.1 cm for both BundleFusion and ElasticFusion). On loop-heavy trajectories it cuts error by about 10x: on ICL-NUIM living room kt3, BundleFusion has 1.1 cm ATE, against 10.6 cm for ElasticFusion and 12.0 cm for VoxelHashing, which has no loop closure. A 360-degree orbit around an object is the loop-heavy case. For merging passes, FPFH with RANSAC succeeds on about 65% of 3DMatch pairs but only about 15% of low-overlap pairs, while learned GeoTransformer reaches 92.5% and 74.2%. I found no standardized texture-quality numbers.

### Cited Findings

- TUM RGB-D ATE RMSE for fr1/desk, fr2/xyz, fr3/office and fr3/nst (BundleFusion Table 4) [BundleFusion paper](https://arxiv.org/pdf/1604.01093):
  - DVO SLAM: 2.1, 1.8, 3.5, 1.8 cm
  - RGB-D SLAM: 2.3, 0.8, 3.2, 1.7 cm
  - MRSMap: 4.3, 2.0, 4.2, 201.8 cm
  - Kintinuous: 3.7, 2.9, 3.0, 3.1 cm
  - VoxelHashing (frame-to-model, no loop closure): 2.3, 2.2, 2.3, 8.7 cm
  - ElasticFusion: 2.0, 1.1, 1.7, 1.6 cm
  - Redwood rigid (Choi 2015, geometry only, offline): 2.7, 9.1, 3.0, 192.9 cm. The paper notes fr3/nst is a textured flat wall that geometry-only registration cannot handle.
  - BundleFusion sparse only: 1.9, 1.4, 2.9, 1.6 cm
  - BundleFusion full: 1.6, 1.1, 2.2, 1.2 cm
  - (The values were reassembled from PDF text where columns were interleaved. The ordering is self-consistent, but spot-check against the PDF before quoting.)
- ICL-NUIM living room (with noise) ATE RMSE for kt0, kt1, kt2 and kt3 (BundleFusion Table 3) [BundleFusion paper](https://arxiv.org/pdf/1604.01093):
  - Kintinuous: 7.2, 0.5, 1.0, 35.5 cm
  - VoxelHashing: 1.4, 0.4, 1.8, 12.0 cm
  - ElasticFusion: 0.9, 0.9, 1.4, 10.6 cm
  - Redwood rigid: 25.6, 3.0, 3.3, 6.1 cm
  - MRSMap: 20.4, 22.8, 18.9, 109 cm
  - BundleFusion full: 0.6, 0.4, 0.6, 1.1 cm
  - DVO SLAM kt1 and kt3: 2.9 and 15.2 cm
- Loop-closure detection on augmented ICL-NUIM (chunk pairs with 30% or more overlap; correct if reprojection error is under 0.2 m). Raw SIFT matching has 10.9 to 27.0% precision at 46 to 49% recall. After the keypoint filter, precision is 90.2 to 98.0%. After dense verification and optimizer residual pruning, precision is 100% at 39.3 to 47.7% recall. [BundleFusion paper](https://arxiv.org/pdf/1604.01093)
- Offline cost: Redwood took 8.6 h (Apt0), 13.2 h (Apt1), 4 h (Copyroom), 7.7 h (Office1), 2.6 h (Office2) and 3.5 h (Office3) on BundleFusion's sequences of 3,500 to 8,580 frames. BundleFusion runs in real time on two GPUs. [BundleFusion paper](https://arxiv.org/pdf/1604.01093)
- Registration recall on 3DMatch and 3DLoMatch: GeoTransformer 92.5 and 74.2 [GeoTransformer repo](https://github.com/qinzheng93/GeoTransformer). MAC with GeoTransformer 95.7 and 78.9. With FPFH: RANSAC-1M 65.29 and 15.34, TEASER 75.79 and 25.88, FGR 40.91 on 3DMatch (snippet, UNVERIFIED) [MAC paper](https://arxiv.org/pdf/2305.10854). PREDATOR about 89.0 and 59.8 (snippet, UNVERIFIED) [PREDATOR paper](https://arxiv.org/pdf/2011.13005).
- Texture optimization residuals: Zhou and Koltun's normalized residual falls, for example, from 0.081 to 0.049 over 200 iterations, at 0.59 to 1.02 s per iteration on an i7 3.2 GHz [Zhou and Koltun 2014](https://www.cs.princeton.edu/courses/archive/fall16/cos526/papers/zhou14.pdf). Open3D's example falls from 21,628 to 9,387 (rigid) and to 6,907 (non-rigid) [Open3D color map optimization](https://www.open3d.org/docs/release/tutorial/pipelines/color_map_optimization.html).
- Texturing throughput: Waechter et al. texture 20.3 M faces from 287 images of 21 MP in under 80 minutes on 2x Xeon E5-2650v2 with 128 GB [Waechter et al. 2014](https://link.springer.com/content/pdf/10.1007/978-3-319-10602-1_54.pdf).

### Inferences

- The most loop-heavy ICL trajectory (kt3) is where frame-to-model trackers fail by 10 to 35 cm while global optimization stays near 1 cm. Object orbits and turntable rings revisit the start by design, so this is the regime MONOCLE's "does not stitch together" complaint most likely comes from (inference, not measured on MONOCLE data).
- Geometry-only global registration (Redwood) fails on flat, textured surfaces (fr3/nst at 192.9 cm), so loop verification for objects should use color (colored ICP, SIFT) as well as geometry.
- The 3DLoMatch numbers say MONOCLE should either require about 30% or more overlap between flipped passes or plan on the manual fallback.
- The required verification step is supported by the BundleFusion precision numbers: raw feature loops are 73 to 89% wrong, and only filtering plus robust optimization makes them usable.

### Gaps

- I found no ETH3D SLAM benchmark numbers for these methods within the time budget.
- I found no clean ablation of the same system with and without loop closure. The VoxelHashing and BundleFusion comparison (same voxel-hashing fusion backbone) is the closest proxy.
- I found no standardized texture-quality metric comparing per-vertex color, Open3D projection and mvs-texturing.
- No timings exist on Apple M1 for any of these methods. All published numbers are on 2014 to 2017 Intel CPUs and NVIDIA GPUs.
