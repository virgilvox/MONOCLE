# MONOCLE reconstruction pipeline audit: math and method

Scope: whether each reconstruction step is algorithmically right, checked against the code at HEAD `01c2cd1` and against published practice. Structural findings already in `research_notes/MONOCLE models sensors and M1 GPU/architecture_review.md` are not repeated: dead code, duplication, the `loopClosure` flag bug, missing `intrinsics.json`, and CI gaps.

Code paths are relative to `sidecar/monocle_sidecar/` unless they start with `apps/`.

Severity labels:

- **BUG**: the math is wrong, and the output is wrong because of it.
- **DESIGN**: the method works, but it is weaker than established practice, and this measurably limits quality.
- **NIT**: minor.

The 50-frame capture at `/private/tmp/monocle-scan-E1mOO0/frames` is gone, and no other `frame_*.png` exists on disk, so I could not replay a real scan. I ran cheap numeric experiments instead. Scripts are in ``.

Side finding while trying to run things: `sidecar/.venv` and `apps/desktop/resources/python` both carry a locally built `opencv_contrib_python 5.0.0.93`. Its `cv2.abi3.so` links `@rpath/libopenblas.0.dylib` with rpaths pointing at `~/miniconda3/lib`, `/opt/homebrew/lib`, and a pip temp dir, and none of those exist now (`otool -l` output). So `import cv2` fails in both interpreters on this machine. If that bundle is what ships, every path that needs cv2 dies at import. That includes the walk-around default (`live.py:120`); the snapshot's `_denoise_depth` catches `ImportError` and silently falls back to a Gaussian blur (`backends/depth_anything_v2.py:272-275`). I could not check an installed app, because none is in `/Applications`.

## 1. Depth semantics: is DA2 relative inverse depth handled correctly everywhere?

### Takeaway

The walk-around path treats DA2 output correctly as affine-invariant inverse depth (`inverse_depth = a*disp + b`). The snapshot path does not. It maps normalized disparity linearly into metric depth (**BUG**), which distorts relief by up to 33% inside the default 0.2-0.6 m window.

Freezing one affine from the first pair is a **DESIGN** weakness. DA2 is a per-image model with no shared scale across frames, so each frame needs its own scale and shift. The literature does this per frame against sparse triangulated or SfM points.

### Cited Findings

- The DA2 paper says the relative model predicts "affine-invariant inverse depth" and is trained with "a scale- and shift-invariant loss" (sections 5.2 and 7.2). [DA2 paper](https://arxiv.org/html/2406.09414)
- Metric depth is a separate fine-tuned model family with a `max_depth` cap (20 m indoor, 80 m outdoor), and `infer_image` returns meters only for those checkpoints. MONOCLE ships the relative Small ONNX (`backends/depth_anything_v2.py:50-51`). [DA2 metric_depth README](https://github.com/DepthAnything/Depth-Anything-V2/blob/main/metric_depth/README.md)
- **Snapshot BUG.** `_to_metric_depth` (`backends/depth_anything_v2.py:242-254`) computes `depth = far - normalised*(far-near)`, which is linear in disparity. A valid reconstruction has the form `depth = 1/(s*disp + t)`, and a linear map is not in that family.
  - Same endpoints (0.2 m, 0.6 m), at normalized disparity 0.25 / 0.5 / 0.75: the linear map gives 0.50 / 0.40 / 0.30 m, and the inverse map gives 0.40 / 0.30 / 0.24 m, a ratio of up to 1.33. Mid-range relief is stretched and near/far proportions are wrong. Measured with `scratchpad/orb_res.py`.
  - The fix is to interpolate inverse depth between `1/far` and `1/near`, then invert.
- **Walk-around: correct form.** `DepthAffine.depth` computes `1/(a*disp + b)` and zeroes values outside 0.05-2.0 m (`pose/metric_scale.py:51-80`).
  - The fit regresses `1/sparse_depth` on disparity (`pose/metric_scale.py:176`) with Theil-Sen plus a MAD-trimmed least-squares refit (`pose/scale_align.py:46-93`). Fitting in inverse depth is the right space, because triangulation noise is closer to uniform there.
- **The frozen affine is a design flaw.** It is fit once (`live.py:210-216`) and reused for every frame (`live.py:218, 267`).
  - The Video Depth Anything paper says DA2 was trained on static images and is "mainly designed for static images and suffer[s] from flickering and motion blur in videos". [Video Depth Anything](https://arxiv.org/html/2501.12375v3)
  - FlashDepth attributes per-frame DA2 flicker to the lack of a common scale. [FlashDepth](https://arxiv.org/pdf/2504.07093)
- Magnitude of the error, from `scratchpad/orb_res.py`. True depths are 0.3 / 0.4 / 0.5 m, and the affine is frozen at the first frame's (s=1, t=0). A later frame whose DA2 output drifts:

  | DA2 drift on a later frame | Recovered depth (m)   | Error                                                         |
  | -------------------------- | --------------------- | ------------------------------------------------------------- |
  | scale +10%                 | 0.273 / 0.364 / 0.455 | 3.6 cm at 0.4 m, more than `sdf_trunc` = 3 cm (`live.py:94`)  |
  | shift +0.2                 | 0.283 / 0.370 / 0.455 | depth-dependent, so a scale correction alone cannot remove it |

  In the scale case, two observations of the same surface fall outside each other's truncation band and fuse as two shells.

- DF-VO is the closest published analogue of MONOCLE's design. It uses an essential-matrix tracker whose scale comes from comparing triangulated depth to CNN depth. It explicitly relies on a depth network trained to be "scale-consistent" across frames, which DA2 is not. [DF-VO](https://arxiv.org/html/1909.09803v4)
- `scale_align.py`'s own docstring says the standard fix is a per-frame scale and shift against sparse points in the VO frame, citing Murre (arXiv:2503.14483) (`pose/scale_align.py:5-10`). The live path does not do that. It fits once and freezes.
- **CNN-SLAM** fuses CNN depth with direct SLAM, using the CNN depth as an initial guess that small-baseline stereo then refines. It favors CNN depth only where SLAM fails, such as low texture. It does not take the network's output as globally fixed. [CNN-SLAM](https://arxiv.org/abs/1704.03489)
- **DA3 path: correct.** DA3 returns depth (not disparity) jointly consistent with its own world-to-camera extrinsics up to one global scale. The code passes it straight to TSDF with adaptive voxel sizing (`backends/multiview.py:376-399, 506-517`, `fusion/tsdf.py:87-127`).
  - It ignores DA3's per-pixel `conf` output. DA3's own GLB export filters points by a confidence percentile (40 by default in the API and CLI docs). [DA3 API docs (community mirror)](https://huggingface.co/spaces/Aedelon/awesome-depth-anything-3/blob/main/docs/CLI.md); [DA3 glb.py (fork)](https://huggingface.co/spaces/justinmeans/DA3-GaussianSplat/blob/main/depth_anything_3/utils/export/glb.py)

### Inferences

- The frozen affine is not crazy. The depth-derived translation scale (`live.py:218-225`) does keep monocular scale from drifting without bound, which is the same idea as DF-VO. The flaw is what it assumes about consistency across frames.
- Each frame needs its own (a_k, b_k), fit against the sparse map points that frame sees, which are already metric in world space. That is a few lines on top of the existing `fit_scale_shift`.
- With only one pair of near-equidistant points (a tabletop object at roughly constant depth), (a, b) is poorly conditioned because disparity spans a narrow range. Freezing that one noisy fit forever bakes its error into every frame.
- In the DA3 path, dropping the low-confidence pixels (sky, edges, reflections) before fusion is cheap and matches DA3's own exporter.

### Gaps

- I could not measure DA2-small's actual frame-to-frame scale and shift variance on a MONOCLE capture, because the frames are gone. The 10% figure above is illustrative, not measured.
- The DA3 confidence defaults come from community mirrors of the package, not the official ByteDance-Seed repo.

## 2. Pose: is ORB + essential matrix robust, is the metric scale right, and is PnP better?

### Takeaway

The essential-matrix call and the translation-scale math are correct. The surrounding design is fragile:

- ORB runs on a 214x120 stride-subsampled image, where only about a third of the frame can host keypoints.
- Tracking is frame-to-frame with no map.
- No PnP or homography fallback exists.

Because every frame already has dense depth, PnP RANSAC against back-projected 3D points from previously placed frames is the better primary tracker. That is the approach of ORB-SLAM's tracking and DF-VO's fallback.

### Cited Findings

- **RANSAC threshold: correct.**
  - `findEssentialMat(..., K, RANSAC, prob=0.999, threshold=1.0)` (`live.py:253-255`). OpenCV documents `threshold` as "the maximum distance from a point to an epipolar line in pixels", typically "1-3, depending on the accuracy of the point localization, image resolution, and the image noise". [OpenCV calib3d.hpp](https://raw.githubusercontent.com/opencv/opencv/4.x/modules/calib3d/include/opencv2/calib3d.hpp)
  - Internally it divides by the mean focal: `threshold /= (fx+fy)/2`. [five-point.cpp:483](https://raw.githubusercontent.com/opencv/opencv/4.x/modules/calib3d/src/five-point.cpp)
  - So pixel units are correct. At a 214 px wide image, though, 1 px is about 6 px at 1280. Keypoints from upper pyramid levels (scale 1.2^n) are localized worse than 1 px, so valid matches get rejected. **NIT.**
- **Cheirality and the direction convention: correct.**
  - `recoverPose` "verifies possible pose hypotheses by doing chirality check" and returns (R, t) that "performs a change of basis from the first camera's coordinate system to the second". Here t "has unit length". [OpenCV calib3d.hpp](https://raw.githubusercontent.com/opencv/opencv/4.x/modules/calib3d/include/opencv2/calib3d.hpp)
  - The 5-argument overload uses `distanceThresh = 50`: points farther than 50 baselines are dropped from the mask. [five-point.cpp:744](https://raw.githubusercontent.com/opencv/opencv/4.x/modules/calib3d/src/five-point.cpp)
  - `live.py:258-262` uses the recoverPose output mask as inliers, which is right.
- **Translation scale math: correct.**
  - `triangulate` solves `P0=K[I|0]`, `P1=K[R|t]` with DLT and a two-camera cheirality check (`pose/metric_scale.py:83-134`).
  - `translation_scale = median(metric_depth / unit_depth)` (`pose/metric_scale.py:189-212`). Triangulated depth scales linearly with baseline, so this ratio is the metric baseline.
  - DF-VO does the same thing: "A scaling factor can be estimated by comparing (D_i, D'_i)". [DF-VO](https://arxiv.org/html/1909.09803v4)
- **Pure rotation and small motion.**
  - The only gate is median pixel displacement of at least 2.5 px (`live.py:195-196`, `pose/gates.py:48`). Rotation alone moves pixels, so this gate does not separate rotation from translation.
  - DF-VO: "Pure rotation causes unsolvable essential matrix while small camera motion is an ill-conditioned issue". It runs E only when mean flow exceeds a threshold, and "the 3D-2D correspondences are used to estimate the camera motion by solving PnP instead" otherwise. [DF-VO](https://arxiv.org/html/1909.09803v4)
  - In MONOCLE, near-pure rotation mostly drops points past the 50-baseline cutoff, so `count < min_matches` and the frame is rejected (`live.py:259-260`). That is safe, but the viewpoint is lost rather than placed.
- **Planar and low-parallax scenes.** ORB-SLAM computes a homography and a fundamental matrix in parallel and picks the homography when `R_H > 0.45`, because that "adequately captures the planar and low parallax cases". It also delays initialization "until the method produces a unique solution with significant parallax". [ORB-SLAM](https://ar5iv.labs.arxiv.org/html/1502.00956)
  - MONOCLE has no homography model. A tabletop scene is often dominated by the table plane, where the five-point solution has a known two-fold ambiguity (general knowledge, Nister 2004). **DESIGN.**
- **Tracking against the last placed frame.**
  - ORB-SLAM tracks the current frame against a projected local map with motion-only BA, uses a constant-velocity motion model, and relocalizes with PnP. [ORB-SLAM](https://ar5iv.labs.arxiv.org/html/1502.00956)
  - MONOCLE matches only `prev` to `curr` (`live.py:177-178, 189-191`). Errors compound with no map to re-anchor against, and once matches to `prev` drop below 20, every later frame fails until the view returns. **DESIGN.**
- **ORB at the working resolution: measured.**
  - `DepthRunner` stride-subsamples RGB to `mesh_max_dim=224` (`live.py:55, 73-75`; stride from `backends/depth_anything_v2.py:309`). ORB then runs on that image (`live.py:155-156`).
  - On a synthetic textured 1280x720 frame (`scratchpad/orb_res.py`):

    | Image             | Keypoints | Usable box        | Frame covered | Pyramid levels with keypoints |
    | ----------------- | --------- | ----------------- | ------------- | ----------------------------- |
    | full res          | 1500      | whole frame       | 85%           | 8                             |
    | stride 6, 214x120 | 683       | x 31-182, y 31-88 | 34%           | 4                             |

  - ORB's default 31 px `edgeThreshold` and `patchSize` eat most of a 120 px tall image. Stride subsampling (no low-pass) also aliases. **DESIGN, high impact.**
- **Intrinsics.** The live path uses the 60 degree HFOV fallback for both VO and TSDF (`live.py:71`, `backends/depth_anything_v2.py:194`). The missing intrinsics are already in the architecture review. The math consequence is new here: a focal error biases E-matrix rotation and laterally scales every back-projected depth map, so the fused shape is anisotropically stretched.

### Inferences

- **PnP is the better primary tracker** given that per-frame depth exists:
  1. Back-project the previous keyframes' ORB keypoints through their aligned depth into world points.
  2. Run `solvePnPRansac` on the current frame's matches against them.
  3. Then fit the current frame's own (a_k, b_k) to those points' depths in the new camera.

  This handles pure rotation and planar scenes (PnP has no translation degeneracy), gives metric scale directly, and turns per-frame scale/shift alignment into a by-product. The essential matrix is then only needed to bootstrap the first pair, which is exactly where the current code already succeeds.

- A small local map (the last N keyframes' points) instead of one `prev` frame would let the tracker survive a single bad frame.
- Running ORB on the full-res or 640 px frame and dividing keypoint coordinates by the stride before sampling depth costs little. It roughly triples coverage and should raise the 20-match floor's pass rate on low-texture objects.

### Gaps

- No real capture was available to measure placement rate, inlier counts, or drift. The ORB coverage numbers come from a synthetic texture, not a webcam frame.

## 3. Pose and axis conventions

### Takeaway

Pose chaining and the Open3D extrinsic convention are correct. The two exporters write meshes in different, unaligned frames:

- **BUG:** The snapshot mesh is mirrored (det = -1), and its face normals point away from the camera, contradicting its own comment.
- **DESIGN:** The TSDF mesh is in the first camera's OpenCV frame (y down), so it is upside down for y-up formats and arbitrarily rotated for Z-up slicers.

### Cited Findings

- `_compose_camera_from_world` computes `T_curr<-world = T_curr<-prev @ T_prev<-world` (`pose/visual_odometry.py:86-100`). That matches recoverPose's "change of basis from the first camera's coordinate system to the second". [OpenCV calib3d.hpp](https://raw.githubusercontent.com/opencv/opencv/4.x/modules/calib3d/include/opencv2/calib3d.hpp)
- Open3D integrate wants world-to-camera. The official tutorial passes `np.linalg.inv(camera_poses[i].pose)` for camera-to-world trajectory poses. [Open3D RGBD integration](https://www.open3d.org/docs/release/tutorial/pipelines/rgbd_integration.html)
  - MONOCLE passes camera-from-world directly (`live.py:277-278`, `fusion/frames.py:24-25`), which is correct. The extrinsic is a row-major numpy 4x4, so there is no column-major issue on this path.
- OpenCV and Open3D pinhole cameras share x right, y down, z forward, so there is no axis flip between VO and TSDF. This is general knowledge and consistent with the tutorial passing OpenCV-style K unchanged.
- **Snapshot mirror BUG.** `backproject` returns `(x, -y, z)` with z forward (`backends/_depth_grid.py:33-36`). Negating only y maps the right-handed OpenCV camera frame through `diag(1,-1,1)`, whose determinant is -1. That is a reflection, so the exported STL is the mirror image of the object; text reads backwards and a left hand becomes a right hand.
  - The face normal of a flat-depth test mesh is `(0, 0, +1)`, pointing away from the camera, while the docstring says "outward normals face the viewer" (`backends/_depth_grid.py:76-77, 144-146`). Run with the sidecar venv.
  - The viewer uses `THREE.DoubleSide` (`apps/desktop/src/renderer/src/components/MeshViewer.vue:118, 364`), which hides the wrong winding.
  - Fix: back-project as `(x, -y, -z)`, a 180 degree rotation about x into the OpenGL frame. That keeps y up with det = +1, after which the winding needs re-checking.
- **TSDF frame.** `write_all` applies no axis change, only a meters-to-mm scale for STL and 3MF (`fusion/export.py:58-67`). The walk-around and DA3 meshes therefore keep the first camera's y-down frame. glTF is +Y up (general knowledge of the glTF 2.0 spec), so GLB output is upside down. Slicers are Z-up, so STL output stands on the camera's depth axis.

### Inferences

- One canonical export frame should be applied in `write_all`, ideally gravity-aligned from a fitted ground plane (see section 7). It would fix the orientation of both paths and make the snapshot and walk-around agree.

### Gaps

- I did not check how `da3_outputs.py`'s native exports (COLMAP, Gaussian) orient their frames.

## 4. TSDF: parameters, weighting, and volume type

### Takeaway

The voxel size and truncation are in line with Open3D's own examples once you account for the arbitrary 0.4 m normalization. The real problems are elsewhere:

- **DESIGN:** Fusion uses uniform weights.
- **DESIGN:** The live path does no silhouette or flying-pixel culling before integration.
- `ScalableTSDFVolume` is adequate on CPU. `VoxelBlockGrid` is the path to confidence weights.

### Cited Findings

- **Parameters.**
  - Open3D's tutorial uses `voxel_length = 4.0/512` (about 7.8 mm), `sdf_trunc = 0.04`, `depth_trunc = 4.0`, and warns that lowering the voxel "can be susceptible to depth noise". [Open3D RGBD integration](https://www.open3d.org/docs/release/tutorial/pipelines/rgbd_integration.html)
  - MONOCLE live uses 6 mm, 3 cm, and 3.0 m (`live.py:93-95`) in a scene normalized to 0.4 m median depth (`pose/metric_scale.py:44`).
  - Scale check: at 214 px wide with a 60 degree HFOV and 0.4 m depth, a pixel spans about 2.2 mm, so a 6 mm voxel is about 3 px. The voxel is reasonable for the input resolution.
  - The DA3 and two-pass path sizes the voxel as median depth / 256 with truncation at 5 voxels (`fusion/tsdf.py:121-127`), which is sensible for up-to-scale depth.
  - `depth_trunc = 3.0` is dead weight, because `DepthAffine` already zeroes depth beyond 2.0 m (`pose/metric_scale.py:47, 79`). **NIT.**
- **Weighting.** The original volumetric fusion paper (Curless and Levoy) says "weights are necessary to represent variations in certainty across the range surfaces". It weights by the dot product of the normal and the viewing direction, and tapers weights at mesh edges where "range data at mesh boundaries is less reliable". [Curless and Levoy](https://graphics.stanford.edu/papers/volrange/paper_1_level/gamma-corrected/paper.html)
  - The legacy Open3D `ScalableTSDFVolume.integrate` takes no per-pixel weight. MONOCLE fuses every pixel at weight 1 (`live.py:274-278`).
- **No edge culling in fusion.** The snapshot path explicitly drops quads spanning depth jumps to avoid "flying-pixel rubber sheets" (`backends/_depth_grid.py:39-66`) and trims the border (`backends/depth_anything_v2.py:45, 329-343`).
  - The live path integrates the full affine depth map with neither step (`live.py:264-278`). DA2 depth is smooth across silhouettes, so each frame paints a skirt from the object to the table or background into the TSDF. **DESIGN, high impact** for object scans.
- **Volume type.** Open3D's `VoxelBlockGrid` "is optimized to run fast on GPU. On CPU, it runs slower". It stores `weight` as an explicit attribute and lets you add custom attributes. Its room-scale example uses `voxel_size = 3.0/512`. [Open3D VoxelBlockGrid](https://www.open3d.org/docs/release/tutorial/t_reconstruction_system/voxel_block_grid.html)

### Inferences

- On the target machine (macOS 12 M1, no CUDA), `ScalableTSDFVolume` on CPU is the right choice for now. Switching to `VoxelBlockGrid` only pays off for per-pixel weights.
- Most of the weighting benefit is available without changing volume types, by zeroing pixels before integration:
  1. Run the existing `quad_keep_mask`-style depth-gradient test on each frame.
  2. Trim the border.
  3. Drop pixels where the angle between depth gradient and view ray is steep.
  4. Drop pixels outside the object mask (section 7).
- With noisy monocular depth that is inconsistent across frames, uniform-weight TSDF averages misaligned shells into a thick, blobby surface. Per-frame affine alignment (section 1) matters more than weighting.

### Gaps

- I did not verify whether Open3D 0.18/0.19's tensor `integrate` accepts per-pixel weights directly, or whether that needs a custom kernel.

## 5. Snapshot mesh (`_depth_grid`): back-projection, flying pixels, filtering

### Takeaway

The back-projection formula and the discontinuity culling are standard and fine. The depth it is fed is wrongly mapped (section 1), the result is mirrored (section 3), and the output is a single open sheet, not a printable solid.

### Cited Findings

- Back-projection `x = (u-cx)/fx*z`, `y = (v-cy)/fy*z` is the pinhole inverse (`backends/_depth_grid.py:20-36`), apart from the sign issue in section 3.
- `_downsample` scales fx, fy, cx, cy by the stride (`backends/depth_anything_v2.py:299-326`). With stride s and pixel centers at integer indices, the exact scaled principal point is `(cx + 0.5)/s - 0.5`, not `cx/s`. The error is under 0.5 px at the coarse grid. **NIT.**
- **Discontinuity threshold.** It is absolute: `0.05 * (far - near)` = 2 cm (`backends/depth_anything_v2.py:37-38, 74-76`).
  - Depth uncertainty grows with depth (quadratically for disparity-derived depth), so a relative threshold such as `|dz|/z` scales better.
  - Inside a fixed 0.2-0.6 m window the difference is small. **NIT.**
- **Joint bilateral filtering.** `jointBilateralFilter(guide=RGB/255, depth, sigmaColor=0.05, sigmaSpace=5)` (`backends/depth_anything_v2.py:278-284`) snaps depth edges to color edges, which is a reasonable choice.
  - It runs after the incorrect linear metric map. Its fallback `bilateralFilter(sigmaColor=0.05)` (`backends/depth_anything_v2.py:284`) treats 5 cm as the range sigma, which is very wide for a 0.2-0.6 m window and blurs most real relief. **NIT.**
- **Output.** `write_all` gets the grid sheet directly, with no cleanup, thickness, or base (`backends/depth_anything_v2.py:110-123`). A zero-thickness open sheet is not a printable solid. (General knowledge: slicers need a closed 2-manifold.)

### Inferences

- For a print-oriented snapshot, the standard relief recipe is to extrude the sheet to a flat back plate (a "2.5D relief"). Without that, the STL from this preset is a viewing artifact only.

### Gaps

- None material.

## 6. Keyframe gating: does it select frames with enough baseline?

### Takeaway

**DESIGN.** The renderer gate measures photometric change, not geometric baseline:

- It accepts a frame when the mean absolute gray difference from the last kept frame is at least 3.5 levels on a 160 px sample (`apps/desktop/src/renderer/src/composables/useKeyframeGate.ts:37-42, 137-145`).
- Exposure drift, sensor noise, a moving hand, or pure rotation all pass.
- Meanwhile, a slow pure translation over a low-texture object may never reach 3.5 levels.

The sidecar's own parallax gate catches some of this later, but rejected frames are simply lost.

### Cited Findings

- Sharpness is variance of the Laplacian against a decaying peak (`useKeyframeGate.ts:79-96, 120-121`). This is a standard focus measure, and making it relative to the session peak is sensible.
- The motion cap `maxMotion = 42` is measured between consecutive 200 ms polls (`useKeyframeGate.ts:41, 122-131`), a rough blur proxy. This is fine.
- ORB-SLAM's keyframe rule is geometric. It inserts a keyframe when the current frame tracks fewer than 90% of the reference keyframe's points, with at least 50 tracked. [ORB-SLAM](https://ar5iv.labs.arxiv.org/html/1502.00956)
- DF-VO gates on mean optical-flow magnitude (`δf = 5` px) to decide whether the frame pair has enough motion for an essential matrix. [DF-VO](https://arxiv.org/html/1909.09803v4)
- The sidecar compares each frame to the last placed one (`live.py:173-178`), so baseline accumulates across rejected frames. That is good, and it partly compensates for the gate.

### Inferences

- A cheap improvement in the renderer is the median Lucas-Kanade flow of a few dozen corners on the existing 160 px sample, which can reject a near-pure-rotation pair with a simple homography-fit residual.
- The better long-term option is to let the sidecar decide keyframes from tracked-point overlap, as ORB-SLAM does, and have the renderer stage all sharp frames.

### Gaps

- I have no data on how many staged frames the sidecar rejects on a typical capture. `_reconstruct_live` reports no placement count, unlike the two-pass path (`backends/walkaround.py:117-153` vs `:178`).

## 7. Object scanning: no segmentation, no ground-plane handling

### Takeaway

**DESIGN, highest impact.** The pipeline fuses the whole scene within 0.05-2.0 m (`pose/metric_scale.py:46-47`) and then keeps components by area (`fusion/cleanup.py:26, 77-87`). The table and background are connected to the object, so "largest component" is the scene, not the object.

The project's own success report backs this up. The handoff calls the verified walk-around a "0.867 m single connected body" (`docs/HANDOFF.md:98-103`), measured in a scene normalized to a 0.4 m median depth. That is about twice the camera distance, which is a tabletop-plus-background extent, not a handheld object.

Object-capture tools mask the subject. A webcam fixed on a laptop also pushes users to rotate the object rather than the camera, and the pipeline assumes a static scene.

### Cited Findings

- The code has no mask, crop, segmentation, or bounding volume. A grep for crop, mask, segment, rembg, and bbox across the sidecar finds only RANSAC and quad masks.
- **The UX instruction cannot be followed with a fixed webcam.** The preset text says "Walk the camera around an object" (`apps/desktop/src/renderer/src/lib/presets.ts:33`). With a laptop or monitor webcam, users will turn the object instead.
  - Then the static background dominates ORB matches. The E-matrix sees near-zero motion, and the median-displacement gate rejects the frame, or the object and hands form a competing motion.
- Adobe's capture guidance: when "the background did not change much, but the object did", "this can cause the alignment process to completely fail". It recommends a plain backdrop so automatic masking succeeds. [Adobe Substance 3D Sampler](https://experienceleague.adobe.com/en/docs/substance-3d-sampler/using/3d-capture/processing-advanced-3d-captures)
- Artec recommends its AI-masks mode for turntable captures, for moved or flipped objects, or when the background is inconsistent. [Artec Studio photogrammetry docs](https://docs.artec3d.com/aslite/en/intro.html)
- Agisoft-style background masking applied to tie points lets every turntable camera align. [Sketchfab / PhotoScan masking](https://sketchfab.com/blogs/community/background-suppression-from-single-mask-in-agisoft-photoscan)
- **Feasible maskers.** rembg wraps U-2-Net, ISNet, and BiRefNet (including `birefnet-general-lite`) as ONNX models run through onnxruntime. MONOCLE already ships onnxruntime. [rembg](https://github.com/danielgatis/rembg)
  - A single-blogger benchmark favors BiRefNet over ISNet on hard edges, but it is anecdotal. [DEV post](https://dev.to/om_prakash_3311f8a4576605/birefnet-vs-rembg-vs-u2net-which-background-removal-model-actually-works-in-production-d2f)
- Curless and Levoy note that backdrops outside the voxel grid can provide extra space carving without adding their geometry to the model. [Curless and Levoy](https://graphics.stanford.edu/papers/volrange/paper_1_level/gamma-corrected/paper.html)

### Inferences

- How much it matters: this is likely the single largest gap between "a coherent fused body" and "a usable object scan". The roughly 0.87 m body is consistent with fused table plus background.
- Concrete approach, in two modes:
  - **Camera moves, object static.** Track on all features (the background helps tracking), and fuse only masked depth.
  - **Object rotates in front of a fixed webcam.** Track only on features inside the mask, and fuse only masked depth. The pose is then object-relative, which is exactly a turntable.
  - In both modes, RANSAC-fit the dominant plane in the first placed depth map. Use it to delete table voxels or points, to gravity-align the export, and to add a flat base cut for printing.
- A 3D crop box around the masked object's centroid after the first placed pair is a cheap backstop when the mask is imperfect.

### Gaps

- I found no published benchmark quantifying the reconstruction gain from masking specifically for monocular-depth TSDF pipelines. The cited guidance is from photogrammetry tools.
- The on-CPU cost of BiRefNet-lite or ISNet per frame on an M1 under onnxruntime 1.19 was not measured.

## 8. Mesh cleanup and export

### Takeaway

The cleanup steps are individually reasonable. Together they do not produce a printable solid:

- Hole filling is off.
- There is no closure for unseen regions (the bottom).
- Non-manifold edges are removed before component analysis.
- Scale in mm is applied to an arbitrary unit.

### Cited Findings

- **Order of operations.** The sequence is degenerate, duplicate, unreferenced, non-manifold edge removal; keep components at 20% or more of the largest area; Taubin; quadric decimation (`fusion/cleanup.py:71-104`).
  - `fill_holes` defaults to False and neither backend passes it (`backends/walkaround.py:146-148`, `backends/multiview.py:522-533`).
  - The docstring correctly notes that Taubin does not shrink the surface (`fusion/cleanup.py:57-58`).
- **Area-fraction component selection.** This is defensible for a split object. With background fused (section 7), it keeps the background.
- **Watertightness.** Volumetric fusion only becomes watertight with space carving plus hole filling across the boundaries between unseen and empty space. The paper calls those fillers "false", but bounded by observed data. [Curless and Levoy](https://graphics.stanford.edu/papers/volrange/paper_1_level/gamma-corrected/paper.html)
  - Open3D's legacy TSDF does no carving of unseen space. A walk-around that never sees the bottom yields an open shell. **DESIGN** for a print-oriented product.
- **Units.** STL and 3MF are written in mm (`fusion/export.py:58-67`). The scale comes from `_TARGET_MEDIAN_DEPTH_M = 0.4` (`pose/metric_scale.py:38-44`), so printed size equals "scene median depth set to 40 cm", not a measurement.
  - The code says so honestly (`fusion/export.py:102-103`). The UI should expose a scale-to-known-dimension control rather than imply mm accuracy. **NIT/UX.**
- **Doc drift not in the architecture review.** `README.md:24, 118` still describes the Object scan as "a two-pass monocular walk-around". **NIT.**

### Inferences

- For printable output:
  1. Fit and cut at the ground plane so the base is flat and closed.
  2. Run a watertight remesh of the cleaned surface, such as screened Poisson with density trimming, or TSDF-volume hole filling.
  3. Validate with `is_watertight()` before writing STL or 3MF, and report the result.
- Decimating after Taubin is the right order.

### Gaps

- I did not run `clean_mesh` on a real fused mesh to count residual boundary edges.

## 9. Overall verdict and ranked changes

### Takeaway

The pipeline's core idea is sound and has a direct published analogue (DF-VO): monocular depth supplies metric scale to essential-matrix VO, and the result is fused with TSDF. The parts are mostly implemented correctly at the level of individual formulas.

The pipeline is fighting its problem in three places:

1. It treats DA2 depth as consistent across frames when it is not.
2. It tracks frame to frame on a 214x120 image, with no PnP or map.
3. It scans the whole scene, with no notion of "the object", under a capture instruction ("walk the camera around") that a fixed webcam can't follow.

Two outright bugs sit in the snapshot path: linear disparity-to-depth mapping and a mirrored mesh.

### Cited Findings

Ranked changes, each tied to code and a source:

1. **Add object masking and a ground plane** (`live.py:264-278`, `fusion/cleanup.py:77-87`, `pose/metric_scale.py:46-47`). Support an "object rotates" mode that tracks on masked features. Sources: [Adobe](https://experienceleague.adobe.com/en/docs/substance-3d-sampler/using/3d-capture/processing-advanced-3d-captures), [Artec](https://docs.artec3d.com/aslite/en/intro.html), [rembg ONNX models](https://github.com/danielgatis/rembg). Evidence: the 0.867 m "object" at `docs/HANDOFF.md:98-103`.
2. **Replace frame-to-frame E-matrix tracking with PnP RANSAC** against back-projected points from recent placed keyframes, keeping the E-matrix only for bootstrap (`live.py:181-233`). Sources: [DF-VO PnP fallback](https://arxiv.org/html/1909.09803v4), [ORB-SLAM local-map tracking and PnP relocalization](https://ar5iv.labs.arxiv.org/html/1502.00956).
3. **Fit a per-frame (a_k, b_k)** in inverse depth against the map points each frame sees, instead of one frozen affine (`live.py:210-218, 267`; reuse `pose/scale_align.py:46`). Sources: [Video Depth Anything on DA2 flicker](https://arxiv.org/html/2501.12375v3), [DA2 affine-invariant inverse depth](https://arxiv.org/html/2406.09414), and Murre as cited in `pose/scale_align.py:5-10`.
4. **Fix the snapshot depth mapping:** interpolate inverse depth (`backends/depth_anything_v2.py:242-254`). Source: [DA2 paper](https://arxiv.org/html/2406.09414). Confirmed BUG, one-line fix.
5. **Fix the snapshot mirror and winding:** back-project to `(x, -y, -z)` and re-check the face order (`backends/_depth_grid.py:33-36, 144-146`). Confirmed BUG, det = -1, normal +z.
6. **Cull silhouettes and borders before TSDF integration** in the live path, reusing the `quad_keep_mask` logic and the border trim (`live.py:264-272`, `backends/_depth_grid.py:39-66`). Source: [Curless and Levoy edge down-weighting](https://graphics.stanford.edu/papers/volrange/paper_1_level/gamma-corrected/paper.html).
7. **Run ORB on a higher-resolution, low-passed image,** decoupled from the 224 px depth grid (`live.py:55, 73-75, 155-156`). Evidence: 34% vs 85% keypoint coverage in `scratchpad/orb_res.py`.
8. **Use one canonical, gravity-aligned export frame and a watertight closure for print** (`fusion/export.py:58-67`, `fusion/cleanup.py:44, 89-96`). Sources: [Curless and Levoy hole filling](https://graphics.stanford.edu/papers/volrange/paper_1_level/gamma-corrected/paper.html); glTF +Y up (general knowledge).
9. **Make the keyframe gate geometric** with flow or tracked overlap instead of mean intensity difference (`useKeyframeGate.ts:137-145`). Sources: [ORB-SLAM keyframe criteria](https://ar5iv.labs.arxiv.org/html/1502.00956), [DF-VO flow gate](https://arxiv.org/html/1909.09803v4).
10. **Use DA3 `conf`** to drop low-confidence pixels before fusion (`backends/multiview.py:376-399`). Source: [DA3 export confidence percentile](https://huggingface.co/spaces/Aedelon/awesome-depth-anything-3/blob/main/docs/CLI.md).
11. **Add a homography-vs-essential model check** for planar, low-parallax bootstrap pairs (`live.py:248-262`). Source: [ORB-SLAM R_H > 0.45](https://ar5iv.labs.arxiv.org/html/1502.00956). Mostly moot if item 2 lands.
12. **Nits:**
    - principal-point stride offset (`backends/depth_anything_v2.py:319-326`)
    - redundant `depth_trunc` (`live.py:95`)
    - wide bilateral range sigma fallback (`backends/depth_anything_v2.py:284`)
    - README two-pass drift (`README.md:24, 118`)

### Inferences

- Items 1 to 3 are where the quality is. Items 4 and 5 are cheap, certain fixes.
- Item 2 makes item 3 almost free, because the PnP inliers are the sparse metric points the per-frame affine fit needs.
- A webcam object scanner is a reasonable product only if it accepts the turntable reality: fixed camera, object turned by hand or on a lazy Susan, segmented. Today's static-scene, walk-the-camera assumption fits a phone better than a webcam.

### Gaps

- No real capture was available, so none of the ranked changes is validated end to end. The next step is to record a fresh 50-frame capture, log the placement rate, per-pair inliers, and per-frame refit (a, b) spread under the current code, and then compare against items 1 to 3.
