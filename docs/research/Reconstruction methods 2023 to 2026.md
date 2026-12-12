# Methods survey for a desktop 3D object scanner on an Apple M1 (2023 to late 2026)

Scope: web sources only, no local code read. Target machine: Apple M1, no CUDA, Metal through WebGPU in Electron, PyTorch MPS, Python with legacy Open3D. Modes: Orbbec Astra Pro (hand-held or turntable with known angle), webcam with Depth Anything V2 / Depth Anything 3, imported phone RGB-D with poses. Output: TSDF, then a printable mesh.

## How to read the numbers

Each figure is tagged:

- **[V]** checked against a web page during this survey (URL given).
- **[M]** recalled from the literature, not re-checked this session. Treat as approximate and confirm before quoting.
- **[E]** my own estimate (mostly M1 runtimes). Nobody publishes M1 numbers for these models, so every M1 cost below is an estimate unless stated.

Two cautions that apply throughout:

1. Published TUM RGB-D ATE figures for feed-forward systems are almost always after Sim(3) alignment (scale fitted to ground truth). Metric SE(3) errors are 2 to 4 times larger. Compare only within one table.
2. The SpatialArena benchmark (Nov 2026, 52 models, 23 datasets) reports that alignment choices can matter more than the model: fitting depth in the wrong space nearly triples its error, and standard trajectory alignment understates the error of failing methods by up to 2.6x [V] https://arxiv.org/abs/2611.32816

---

## 1. RGB-D tracking that survives planar and degenerate scenes

### 1.1 Why "camera circles an object over a dominant floor" fails

Point-to-plane ICP minimises `E(xi) = sum_i ( n_i . (R p_i + t - q_i) )^2`. Linearised, each point contributes a row `J_i = [ (p_i x n_i)^T , n_i^T ]`, and the 6x6 normal matrix is `H = sum_i J_i^T J_i`.

If every point lies on one plane with normal `n`, `H` has rank 3. The plane fixes translation along `n` and the two rotations about in-plane axes. It says nothing about the two in-plane translations and the rotation about `n`. When the floor supplies 90% of the pixels and the object 10%, the object is the only thing constraining those three directions, and its contribution is small next to the floor's noise. Structured-light depth has quantisation steps and low-frequency bias, so floor residuals leak into the weak directions through wrong correspondences. The result is the pose sliding along the floor or spinning about its normal. Circling makes it worse because the motion is almost entirely in the unconstrained directions (in-plane translation and yaw).

So the fix has to do one of three things: rebalance the constraint (sampling or weighting), add information that sees in-plane motion (colour, features, silhouettes), or refuse to update the unobservable directions (degeneracy-aware solvers). The last one alone does not fix this case, because here the directions are weakly observable, not unobservable. It only stops the damage.

### 1.2 Degeneracy-aware solvers

**Zhang, Kaess, Singh 2016, solution remapping.** Eigendecompose `H = V diag(lambda) V^T`. Split eigenvectors into well-conditioned `V_p` (lambda above a threshold) and degenerate `V_u`. Solve the update `dx` normally, then keep only its well-conditioned part and take the rest from a prior `dx_prior`: `dx* = V_p V_p^T dx + V_u V_u^T dx_prior`. Cost: one 6x6 eigendecomposition per iteration, negligible. Weakness: one scalar eigenvalue threshold that depends on point count and scene scale. Paper: https://www.ri.cmu.edu/pub_files/2016/5/icra16_degeneracy.pdf [M]

**X-ICP (Tuna et al., T-RO 2023).** Detects localizability per direction from how many correspondences contribute along each eigenvector of the separate translation and rotation blocks `A_tt`, `A_rr`, classes each direction as full, partial or none, then adds equality constraints `v_j . (t - t0) = 0` along degenerate eigenvectors and solves by Lagrangian. Thresholds are in terms of contribution counts, so they transfer between scenes better than raw eigenvalues. https://arxiv.org/abs/2211.16335 [M]

**"Informed, Constrained, Aligned" (Tuna et al., 2024, v3 July 2025).** Field comparison of solution remapping, truncated SVD, equality constraints (X-ICP), inequality constraints, and linear and nonlinear Tikhonov regularisation. Formulations [V]:

- TSVD: `x* = V Sigma_tr U^T b` with `1/sigma_i` set to 0 in degenerate directions.
- Inequality: `-eps <= L x <= eps` along degenerate directions, solved as a QP.
- Linear Tikhonov: `(A^T A + lambda L^T L) x = A^T b`, filter factors `sigma_i^2 / (sigma_i^2 + lambda)`.
- Nonlinear Tikhonov: add `lambda_D ||L x||^2` to the point-to-plane cost inside Levenberg-Marquardt.

Published numbers (LiDAR, not RGB-D) [V]: Ulmberg tunnel ATE 1.10 m for equality constraints, 1.097 m nonlinear Tikhonov, 1.21 m inequality, against 1.54 m for prior only and 1.62 m for a sampling method. ANYmal forest: plain point-to-plane and a Cauchy kernel produced broken maps. Cost 10 to 23 ms per registration for the linear methods, 60 to 80 ms for nonlinear Tikhonov. Their conclusion: equality constraints, TSVD and nonlinear Tikhonov were reliable in every experiment, active mitigation is needed when no good external prior exists, soft methods need hand-tuned weights, and robust kernels do not solve degeneracy. Code and data are public via https://sites.google.com/leggedrobotics.com/perfectlyconstrained (licence not confirmed). https://arxiv.org/abs/2408.11809

**LP-ICP (2025)** extends localizability analysis to point-to-line and point-to-plane residuals together. https://arxiv.org/abs/2501.02580 [V, existence only]

M1 realism: all of these are 6x6 linear algebra. Trivial on CPU. The work is in choosing thresholds for a 640x480 depth camera at 0.6 to 1 m, which none of the LiDAR papers give.

### 1.3 Rebalancing the constraint

**Normal-space sampling (Rusinkiewicz and Levoy 2001)** buckets points by normal direction and samples buckets uniformly, so a huge floor does not outvote a small object. **Geometrically stable sampling (Gelfand et al. 2003)** goes further: pick points that raise the smallest eigenvalues of `H`, greedily, by sorting points by their contribution `(J_i v_k)^2` to each eigenvector `v_k`. Both are CPU-cheap (a sort) and need no new data. The Tuna 2024 study found sampling methods helped slightly in one experiment and failed in others, so use them with a degeneracy check, not instead of one. https://graphics.stanford.edu/papers/stabicp/ [M]

**Explicit floor handling (the direct fix for this scanner).** Fit the dominant plane by RANSAC each frame. Then either:

- remove floor points from ICP and use the plane as one plane-to-plane constraint: `n_ref = R n_cur`, `d_ref = d_cur - n_ref . t` (three DoF, very well determined from thousands of points), and solve the other three DoF only from object points and colour; or
- keep floor points but cap their total weight to the object's weight.

Plane-feature odometry in the literature (CPA-SLAM, Proenca and Gao's point and plane odometry https://arxiv.org/abs/1705.06516 [V, existence]) uses the same parameterisation. It is known to help in low-texture scenes. For an object on a table there is exactly one plane, so the full machinery is not needed.

### 1.4 Adding information that sees in-plane motion

**Hybrid photometric plus geometric odometry.** Steinbruecker 2011 (photometric), Park, Zhou, Koltun 2017 (coloured ICP, hybrid RGB-D odometry). Cost:

`E(T) = (1 - s) sum_p ( I_ref(pi(T x_p)) - I_cur(p) )^2 + s sum_p ( n_q . (T x_p - q) )^2`

The photometric term has gradient wherever the image has texture, including floor texture and the object's outline against the floor, and that is exactly the in-plane information the depth term lacks. Both are in legacy Open3D: `o3d.pipelines.odometry.compute_rgbd_odometry` with `RGBDOdometryJacobianFromHybridTerm`, and `registration_colored_icp` (MIT). Colored ICP paper reports roughly 2 to 3x lower error than point-to-plane on its RGB-D fragments [M] https://openaccess.thecvf.com/content_iccv_2017/html/Park_Colored_Point_Cloud_ICCV_2017_paper.html. Limits: needs brightness constancy (lock webcam/UVC exposure), needs depth and colour to be registered and time-aligned. The Astra Pro colour stream is a separate UVC camera, so sync is loose in hand-held use. Zhou, Kneip, Li's semi-dense RGB-D odometry makes the same argument, that geometric tracking fails on planar scenes and photometric edges repair it: https://arxiv.org/abs/1702.02512 [V]

**Feature plus dense.** Detect and match keypoints, lift to 3D with sensor depth, solve a 3D-3D or PnP RANSAC for an initial pose, then run dense ICP constrained to stay near it (BundleFusion's sparse-then-dense scheme). 2023 to 2025 matchers that run without CUDA:

- XFeat (CVPR 2024): built for CPU real time, Apache-2.0 [M]. https://github.com/verlab/accelerated_features
- ALIKED + LightGlue: LightGlue code Apache-2.0, ALIKED BSD-3. SuperPoint weights are non-commercial [M]. https://github.com/cvg/LightGlue
- ORB/AKAZE in OpenCV as a zero-dependency baseline.

A textured floor then becomes an asset, since floor features pin the in-plane motion.

**Contour cues (Zhou and Koltun, CVPR 2015, "Depth camera tracking with contour cues").** Adds occluding-contour correspondences to ICP so smooth or planar scenes do not slide. Relevant because an object's silhouette against the floor is the strongest in-plane cue the depth image has. No maintained code that I know of [M].

### 1.5 Frame-to-model versus keyframes, IMU-free

- Frame-to-model (KinectFusion): register each frame to a raycast of the TSDF. Drift is much lower than frame-to-frame, but early pose errors get baked into the model and cannot be undone.
- SDF tracking (Bylow et al. 2013): minimise `sum_p phi(T x_p)^2` directly on the TSDF. No correspondence search, slightly more accurate than raycast ICP in their TUM tests [M]. Has the same planar degeneracy; the same `H` analysis applies with `n = grad phi`.
- Keyframe or fragment based (Choi 2015, Open3D reconstruction pipeline, BAD SLAM): short locally-fused fragments, then global optimisation. Errors can be corrected afterwards. Best fit for an offline scanner that already has a pose graph stage.
- Symmetric ICP objective (Rusinkiewicz 2019): residual `(p - q) . (n_p + n_q)`, wider convergence basin at no extra cost. Worth swapping in. https://gfx.cs.princeton.edu/pubs/Rusinkiewicz_2019_ASO/ [M]

### 1.6 Verdict for the floor case

In order of expected effect per hour of work:

1. Plane detection plus floor down-weighting or the 3+3 DoF split. Directly removes the cause.
2. Hybrid photometric term (already in legacy Open3D).
3. Eigenvalue check on `H` with TSVD or solution remapping, falling back to a feature-based or constant-velocity prior. Stops silent sliding and gives a "tracking is weak" signal for the UI.
4. Feature initialisation (XFeat or ORB with depth lifting).
5. Normal-space sampling as a cheap extra.

Turntable mode sidesteps all of it: the pose comes from the motor.

---

## 2. Feed-forward multi-view geometry for pose and depth

### 2.1 Core ideas

- **DUSt3R (CVPR 2024).** Regress a pointmap for each image of a pair in the first camera's frame. Loss `L = sum_i C_i || X_i / z - Xgt_i / zgt || - alpha log C_i`, with learned confidence `C`. Many views: global alignment `min sum_e sum_v sum_i C_i || chi_i^v - sigma_e P_e X_i^{v,e} ||`. https://arxiv.org/abs/2312.14132
- **MASt3R (ECCV 2024).** Adds dense descriptors trained with InfoNCE and metric-scale output. https://arxiv.org/abs/2406.09756
- **MASt3R-SLAM (CVPR 2025).** Matches by minimising ray angle `p* = argmin_p || psi(X_p) - psi(x) ||^2`, tracks with a Huber ray residual weighted by match confidence, and with known intrinsics uses a pixel residual `|| p - Pi(T X) ||` with pointmaps constrained to the camera rays. Backend: Gauss-Newton over Sim(3), at most 10 iterations per keyframe [V] https://arxiv.org/abs/2412.12392
- **Spann3R, CUT3R, StreamVGGT.** Online variants: spatial memory, recurrent state tokens, causal attention with a key-value cache.
- **VGGT (CVPR 2025).** One 1.2B transformer [M] with alternating per-frame and global attention, heads for camera (quaternion, translation, FoV), depth, pointmap, confidence, tracks. https://arxiv.org/abs/2503.11651
- **Pi3 (ICLR 2026).** Drops the reference frame; permutation-equivariant, predicts affine-invariant poses and scale-invariant local pointmaps. https://arxiv.org/abs/2507.13347
- **Depth Anything 3 (ICLR 2026).** A plain DINOv2-style transformer predicting depth and a per-pixel ray map (origin `t`, direction `d`), so a point is `P = t + D d`. Pose is recovered from the ray map (camera centre from the origins, rotation and intrinsics from a homography fit on directions) or from a lighter camera head. Accepts poses as optional conditioning. https://arxiv.org/abs/2511.10647
- **Pow3R (CVPR 2025).** DUSt3R that accepts any subset of intrinsics, relative pose and dense or sparse depth. Intrinsics enter as a ray image `K^-1 [u, v, 1]`, depth as a normalised map stacked with a validity mask, pose through an MLP on the decoder's CLS token [V] https://arxiv.org/abs/2503.17316
- **MapAnything (3DV 2026).** Same idea, many views, metric output. Inputs: images plus optional intrinsics or ray directions, `depth_z`, `camera_poses`, `is_metric_scale`; 64 input combinations supported [V] https://github.com/facebookresearch/map-anything
- **VGGT-SLAM, VGGT-SLAM 2.0, VGGT-Long.** Run VGGT on overlapping chunks and stitch. VGGT-SLAM aligns submaps with a 15-DoF projective transform on SL(4), since uncalibrated reconstructions are only defined up to a projectivity. VGGT-Long chunks, aligns by Sim(3) and closes loops, aimed at kilometre-long outdoor video and reports no TUM table [V] https://arxiv.org/abs/2507.16443

### 2.2 Published numbers

**TUM RGB-D ATE RMSE, metres, Sim(3)-aligned, MASt3R-SLAM paper Table 1** [V] https://arxiv.org/html/2412.12392

| Method                 | 360   | desk  | desk2 | floor | plant | room  | rpy   | teddy | xyz   | avg   |
| ---------------------- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- |
| ORB-SLAM3 (calib.)     | fail  | 0.017 | 0.210 | fail  | 0.034 | fail  | fail  | fail  | 0.009 | n/a   |
| DPV-SLAM++ (calib.)    | 0.132 | 0.018 | 0.029 | 0.050 | 0.022 | 0.096 | 0.032 | 0.098 | 0.010 | 0.054 |
| GO-SLAM (calib.)       | 0.089 | 0.016 | 0.028 | 0.025 | 0.026 | 0.052 | 0.019 | 0.048 | 0.010 | 0.035 |
| DROID-SLAM (calib.)    | 0.111 | 0.018 | 0.042 | 0.021 | 0.016 | 0.049 | 0.026 | 0.048 | 0.012 | 0.038 |
| MASt3R-SLAM (calib.)   | 0.049 | 0.016 | 0.024 | 0.025 | 0.020 | 0.061 | 0.027 | 0.041 | 0.009 | 0.030 |
| DROID-SLAM (uncalib.)  | 0.202 | 0.032 | 0.091 | 0.064 | 0.045 | 0.918 | 0.056 | 0.045 | 0.012 | 0.158 |
| MASt3R-SLAM (uncalib.) | 0.070 | 0.035 | 0.055 | 0.056 | 0.035 | 0.118 | 0.041 | 0.114 | 0.020 | 0.060 |

Two things stand out for this scanner. Supplying intrinsics halves the error (0.060 to 0.030 m). And fr1/teddy, an object-circling sequence, goes from 0.114 to 0.041 m with calibration, still 4 cm.

Other TUM figures [V], each from a different paper so not comparable across rows:

- VGGT-SLAM uncalibrated average 0.058 m as listed by a later paper; VGGT-SLAM 2.0 claims about 23% lower error than VGGT-SLAM. https://arxiv.org/abs/2601.19887
- VGGT-SLAM++ claims about 45% lower ATE than VGGT-SLAM on TUM. https://arxiv.org/abs/2604.06830
- DASH-SLAM (preprint, Nov 2026): uncalibrated, Sim(3) average 0.028 m, metric SE(3) average 0.078 m; it lists the best calibrated system's SE(3) average as 0.116 m. https://arxiv.org/abs/2611.10239
- TUM-dynamics, 90-frame protocol (short clips, a different benchmark): CUT3R 0.045 to 0.046, Spann3R 0.056, Point3R 0.075, StreamVGGT 0.025 to 0.061 depending on the paper reporting it. https://arxiv.org/abs/2610.16330 and https://arxiv.org/abs/2611.41722
- Pi3: Sintel ATE 0.074 against VGGT's 0.167. https://arxiv.org/html/2507.13347v2

For reference, classical RGB-D SLAM using sensor depth reaches about 0.015 to 0.02 m on fr1/desk without scale fitting [M]. The metric SE(3) errors above (8 to 12 cm) say plainly that feed-forward pose is an initialiser and a loop-closure source for a scanner aiming at millimetres, not the final pose.

**Depth Anything 3 pose, AUC@3 degrees, DA3NESTED-GIANT-LARGE** [V] https://github.com/ByteDance-Seed/Depth-Anything-3

| Head        | HiRoom | ETH3D | DTU  | 7Scenes | ScanNet++ |
| ----------- | ------ | ----- | ---- | ------- | --------- |
| ray head    | 84.4   | 52.6  | 93.9 | 29.5    | 89.4      |
| camera head | 80.3   | 48.4  | 94.1 | 28.5    | 85.0      |

DTU is the object-on-a-table case and it is the strongest column. The paper claims 35.7% better pose accuracy and 23.6% better geometry than VGGT on average [V]. The ray head is slower and more accurate (`use_ray_pose`, off by default).

**Gains from priors (Pow3R)** [V]: DTU multi-view stereo overall error 1.894 mm (DUSt3R) to 1.115 mm with intrinsics and pose, a 36% reduction; intrinsics alone give 19%; pose alone slightly hurts. Habitat relative pose with all priors: rotation accuracy 71.9 to 99.0, translation 53.8 to 98.1. About 0.13 s per pair at 512 px on a datacentre GPU. Pose by Procrustes at 30.9 fps against 3.2 fps for DUSt3R's PnP.

**"Pow3R-SLAM".** I found no primary source for a system by this name. MapAnything wraps "Pow3R + BA" as a baseline [V], which may be what was meant. Unverified.

**Runtime and memory.** VGGT on an H100, from its paper [M]: 1 frame 0.04 s and 1.9 GB; 10 frames 0.14 s and 3.6 GB; 20 frames 0.31 s and 5.6 GB; 50 frames 1.04 s and 11.4 GB; 100 frames 3.1 s and 21 GB. A May 2026 update lets it take roughly 2 to 3x more frames in the same memory [V]. MASt3R-SLAM: about 15 FPS on an RTX 4090 at 512 px [V]. DA3-Streaming: under 12 GB GPU memory for long video [V].

### 2.3 Licences [V unless marked]

| Model                                                                     | Code                                                       | Weights                                                       |
| ------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------- |
| DA3-Small (0.08B), DA3-Base (0.12B), both with pose and pose conditioning | Apache-2.0                                                 | Apache-2.0                                                    |
| DA3METRIC-Large, DA3MONO-Large (0.35B, no pose)                           | Apache-2.0                                                 | Apache-2.0                                                    |
| DA3-Large / Giant / Nested (0.35B to 1.40B)                               | Apache-2.0                                                 | CC BY-NC 4.0                                                  |
| VGGT-1B                                                                   | commercial-friendly since July 2025, military use excluded | original is non-commercial; VGGT-1B-Commercial by application |
| MapAnything                                                               | Apache-2.0                                                 | `map-anything` CC BY-NC; `map-anything-apache` Apache-2.0     |
| Pi3 / Pi3X                                                                | BSD-3                                                      | CC BY-NC 4.0                                                  |
| DUSt3R, MASt3R, MASt3R-SLAM, Spann3R, CUT3R                               | non-commercial (CC BY-NC-SA 4.0 family) [M]                | same [M]                                                      |
| Pow3R                                                                     | not confirmed                                              | not confirmed                                                 |

The owner has said AGPL is acceptable, but non-commercial weights are a different restriction. If the scanner is ever sold or bundled, only the Apache rows are safe: DA3-Small/Base, MapAnything-Apache, and VGGT-Commercial with approval.

### 2.4 M1 realism

- These are plain ViTs, so they run on MPS in principle. Usual blockers: xformers, CUDA-only RoPE kernels in the DUSt3R family (a PyTorch fallback exists), bf16 autocast (use fp16 or fp32 on MPS), and unsupported ops needing `PYTORCH_ENABLE_MPS_FALLBACK=1`.
- Memory is the real limit. Global attention is quadratic in total tokens. At 518x392 with patch 14 a frame is about 1,000 tokens, so 20 frames is 20k tokens. DA3-Small/Base at 10 to 30 frames should fit in 16 GB unified memory; DA3-Giant or VGGT-1B at more than about 20 frames will not on an 8 GB machine [E].
- Speed [E]: DA3-Small or Base, a few hundred ms to about 1 s per frame in a 10 to 20 frame batch; ViT-L models 1 to 3 s per frame; giant models tens of seconds per batch.
- A community VGGT MPS port exists (https://github.com/jmanhype/vggt-mps); its performance claims are self-reported and unverified [V].
- MASt3R-SLAM requires CUDA as shipped (install instructions are CUDA-only) [V]. Not runnable on an M1 without porting its solver and matcher.
- ONNX or CoreML export of multi-view models with variable view counts is awkward. Fix the view count per export or stay on MPS.

Best fit: DA3-Base (Apache, pose head, pose conditioning) for webcam mode and as an initialiser elsewhere; MapAnything-Apache when sensor depth and intrinsics should go in as inputs. Process in overlapping windows of 8 to 16 keyframes and stitch with Sim(3) or, when sensor depth is available, SE(3) plus a single scale.

---

## 3. Using monocular depth properly

### 3.1 Alignment

Affine-invariant models (MiDaS, Depth Anything V1/V2 relative) predict disparity up to scale and shift. Fit in inverse-depth space:

`min_{s,t} sum_i w_i ( s d_i + t - 1/z_i )^2`, closed form `[s, t]^T = (A^T W A)^-1 A^T W y` with `A = [d, 1]`.

Robust options: RANSAC over 2-point samples, IRLS with a Huber weight, or the MiDaS normalisation `t = median(d)`, `s = mean |d - t|` applied to both sides. Models that output depth up to scale only (DA3, metric models) need one parameter: `s = median(z_i / d_i)` or `s = sum w z d / sum w d^2`.

Fit in the space the model was trained in. SpatialArena measured that the wrong space nearly triples the error [V]. A good fit in disparity also hides large depth errors far from the camera, so check residuals in depth after fitting.

One global scale and shift is often not enough. Monocular error is smooth and low-frequency (a warped surface, not white noise). Options: fit a low-resolution grid of scales (for example 4x4, bilinearly interpolated) with a smoothness prior; or the kNN local alignment used by Prior Depth Anything (3.5).

### 3.2 Temporally consistent video depth

- **Video Depth Anything (CVPR 2025).** DA V2 encoder, DPT head replaced by a spatio-temporal head with four temporal attention layers, trained with a temporal gradient-matching loss. Windows of 32 frames with 8 overlapping and 2 key frames from the previous window [V]. Best spatial accuracy on four of five datasets and best temporal consistency on all, per its abstract [V]. Small model Apache-2.0, larger ones CC BY-NC [M]. Realistic on MPS in the small size [E]. https://arxiv.org/abs/2501.12375
- **DepthCrafter.** Video diffusion; non-commercial licence [V]; needs a large GPU. Not realistic on an M1.
- **FlashDepth.** Streaming, 2044x1148 at 24 FPS [V] on a datacentre GPU [M]. https://arxiv.org/abs/2504.07093
- **Depth Pro 2 (Apple, Nov 2026).** Sharp and temporally consistent metric depth; weights are research-only [V]. https://huggingface.co/apple/DepthPro2

Temporal consistency removes flicker but not the shared low-frequency bias. SpatialArena's conclusion is that multi-view feed-forward models now beat video depth models on cross-frame consistency [V]. So for a scanner, prefer DA3 multi-view depth over per-frame or video depth when a batch of frames is available.

### 3.3 Metric models

- **Depth Pro.** 2.25 MP metric depth in 0.3 s on a V100, estimates focal length [V]. Licence labelled inconsistently across mirrors (Apple sample-code licence versus Apple ML research licence); read the repo LICENSE before shipping [V]. Community CoreML conversions exist [V]. https://github.com/apple/ml-depth-pro
- **UniDepth V2.** CC BY-NC 4.0 [V]. https://github.com/lpiccinelli-eth/UniDepth
- **Metric3D v2.** Canonical-camera transform; BSD-2 [M, not confirmed]. Needs intrinsics for metric output.
- **DA3METRIC-Large.** Apache-2.0, `metric_depth = focal * net_output / 300` [V]. The nested model outputs metres directly but is CC BY-NC.

Zero-shot metric scale is typically off by 5 to 15% on unseen cameras [M]. For a printable part that is not acceptable on its own. Get scale from the turntable geometry, the depth sensor, a known marker, or one user measurement.

### 3.4 Fusing predicted depth in a TSDF

A TSDF averages. Averaging cancels independent noise and keeps bias. Monocular error is mostly bias that is correlated across the frame, so the standard `w = 1` update produces doubled or thickened surfaces. What works:

1. **Re-align each frame to the model before integrating.** Render depth from the current TSDF at the frame's pose, fit scale (and shift or a coarse scale grid) robustly against it, then integrate.
2. **Multi-view consistency filter** (the MVSNet rule). Project each pixel into neighbouring frames and keep it only if depths agree within about 1% and reprojection within about 1 px in at least N views.
3. **Weights.** `w = c * cos(theta) / sigma(z)^2`, with `c` the model confidence (DA3, DUSt3R-family and VGGT output one), `theta` the angle between ray and normal, and `sigma(z)` proportional to `z` for predicted depth (relative error is roughly constant) against `z^2` for triangulation sensors.
4. **Edge rejection.** Drop pixels where `|grad log z|` is large. Monocular and sensor depth both produce flying pixels at occlusion edges, and these become fins in the mesh.
5. **Truncation distance** tied to `sigma(z)`, a few sigma, not a fixed number of voxels.
6. **Free-space carving** only where confidence is high.

For structured light, the Kinect v1 noise model from Nguyen, Izadi, Lovell 2012 is the usual starting point for an Astra-class sensor: axial `sigma_z = 0.0012 + 0.0019 (z - 0.4)^2` m, lateral noise growing with surface angle [M]. Triangulation theory gives `sigma_z = z^2 sigma_d / (f b)`.

### 3.5 Completing and refining real sensor depth with a monocular prior

- **Prompt Depth Anything (CVPR 2025).** Low-resolution metric depth is resized to each DPT decoder scale, passed through two 3x3 convs, projected by a zero-initialised 1x1 conv and added to the features [V]. Numbers [V] https://arxiv.org/html/2412.14015v2:
  - ARKitScenes L1: 0.0132 m, against 0.0250 for raw ARKit LiDAR depth and 0.0616 for aligned DA V2.
  - ScanNet++ L1: 0.0250 against 0.0351 for ARKit depth.
  - ScanNet++ TSDF reconstruction F-score: 0.762 against 0.679 for ARKit depth, 0.613 DA V2, 0.619 Depth Pro, 0.652 Metric3D v2.
  - Speed on an A100 at 768x1024: ViT-L 20 FPS, ViT-S 80 FPS.
  - HF weights for the ViT-L model are listed Apache-2.0 [V]. In Hugging Face transformers: https://huggingface.co/docs/transformers/en/model_doc/prompt_depth_anything
  - The v3 revision ("PromptDepthAnything++") adds pattern-agnostic prompting, meant for prompts other than the ARKit 192x256 grid [V]. That matters for Astra depth with holes.
    This is the direct upgrade for the imported phone RGB-D mode: +8 points of TSDF F-score from a feed-forward pass.
- **Depth Anything with Any Prior / Prior Depth Anything (ICLR 2026).** Coarse step: pre-fill missing metric depth by pixel-level alignment of a frozen relative prediction to nearby valid measurements with distance-aware weights. Fine step: a conditioned depth model refines it. Zero-shot completion, super-resolution and inpainting across 7 datasets [V]. Code https://github.com/SpatialVision/Prior-Depth-Anything, licence not confirmed. Its coarse step is simple to reimplement around any Apache depth model: for each hole pixel take the k nearest valid pixels, fit a local scale and shift with weights `1 / distance`, apply.
- **Pow3R and MapAnything** accept sparse or dense depth as input and return completed, multi-view consistent depth (section 2).

Rule for a scanner: completed depth is a guess. Integrate it at low weight, never let it overwrite measured voxels, and mark it so the mesh can show which surface was measured.

M1 realism: PromptDA ViT-S and DA V2 Small run comfortably on MPS, and DA V2 Small also runs through ONNX Runtime Web's WebGPU backend in Electron [E]. ViT-L at about 1 to 2 s per frame is fine for offline refinement of keyframes [E].

---

## 4. Robust global optimisation

### 4.1 Robust pose graphs

**Line processes (Choi, Zhou, Koltun, CVPR 2015).** Each loop edge gets a switch `l_ij` in [0, 1]:

`E = sum_odom f(T_i, T_{i+1}) + sum_loop l_ij f(T_i, T_j) + mu sum_loop ( sqrt(l_ij) - 1 )^2`

Minimising over `l` in closed form gives `l_ij = ( mu / (mu + f_ij) )^2`, which is a Geman-McClure kernel by Black-Rangarajan duality. Edges with `l` below a threshold are pruned and the graph is re-optimised. This is what legacy Open3D's `pipelines.registration.global_optimization` implements (`preference_loop_closure`, `edge_prune_threshold`). No new dependency. https://openaccess.thecvf.com/content_cvpr_2015/html/Choi_Robust_Reconstruction_of_2015_CVPR_paper.html

**Switchable constraints (Suenderhauf and Protzel 2012)** add the switch as a variable with a prior. **DCS (Agarwal et al. 2013)** gives it in closed form, `s = min(1, 2 Phi / (Phi + chi^2))`, so no extra variables. Both are in g2o and GTSAM.

**GNC (Yang, Antonante, Tzoumas, Carlone, RA-L 2020).** Replace a non-convex robust cost with a family `rho_mu` that starts convex and anneals. For Geman-McClure: `rho_mu(r) = mu c^2 r^2 / (mu c^2 + r^2)`, weights `w = ( mu c^2 / (r^2 + mu c^2) )^2`, start `mu = 2 r_max^2 / c^2` and divide by 1.4 each outer iteration until `mu = 1`. For truncated least squares the weight is 0, 1, or `c sqrt(mu (mu + 1)) / r - mu` in between. No initial guess needed; reported robust to 70 to 80% outliers in registration and pose graph problems [M]. In GTSAM as `GncOptimizer` (BSD). About 20 lines on top of any weighted least-squares solver. https://arxiv.org/abs/1909.08605

**Consistency pruning before optimisation.** PCM (Mangelson 2018): two loop closures are consistent if composing them with odometry gives a near-identity cycle; keep the maximum clique. Kimera-RPGO combines PCM and GNC (BSD-2) [M].

Among the pose-graph options, Choi's line process is free in Open3D and GNC is the best small upgrade. What matters more than the kernel is generating fewer wrong edges (4.2) and carrying an information matrix per edge that reflects degeneracy. An ICP edge computed over a floor should carry its near-singular `H` as the information matrix, so the graph does not trust its in-plane components.

### 4.2 Global registration between fragments

- **FPFH with RANSAC or FGR.** In legacy Open3D. FGR (Zhou, Park, Koltun 2016) is itself GNC on a Geman-McClure cost. Weak on small, smooth, symmetric objects, where FPFH has little to describe.
- **TEASER++ (Yang, Shi, Carlone, T-RO 2020).** Truncated least squares with scale, rotation and translation decoupled through translation- and rotation-invariant measurements, max-clique inlier selection, GNC rotation solve with an optimality certificate. Robust beyond 99% outlier correspondences, milliseconds on CPU [M]. MIT, C++ with Python bindings, builds on macOS arm64. https://github.com/MIT-SPARK/TEASER-plusplus
- **Max-clique pruning.** Build a graph whose nodes are correspondences and connect two if they preserve length: `| ||a_i - a_j|| - ||b_i - b_j|| | <= 2 beta`. Inliers form a clique. TEASER uses the maximum clique. MAC (CVPR 2023) uses maximal cliques and generates one hypothesis per clique. https://arxiv.org/abs/2305.10854 [M]
- **KISS-Matcher (2024/2025).** Faster-PFH (one radius search for normals and features), top-3000 matches, k-core pruning in place of max clique (linear time), GNC solver. KITTI 10 m benchmark: 100% success against 99.64% for FPFH + TEASER++ and 99.82% for Predator; about 14 Hz on an i9-13900 CPU against about 6 Hz for other robust pipelines and 0.1 Hz for Predator; more than 20x faster than TEASER++ above 200k points [V]. CPU only, MIT per project listings. Its defaults are tuned for LiDAR scale (ground removal, voxel-relative radii), so radii need rescaling for 10 to 30 cm objects. https://arxiv.org/abs/2409.15615, https://github.com/MIT-SPARK/KISS-Matcher
- **Learned.** GeoTransformer (CVPR 2022): about 92% registration recall on 3DMatch and 75% on 3DLoMatch [M], MIT, but its KPConv ops and released setup assume CUDA, and it is trained on room-scale data. Predator took 9.6 s per pair in KISS-Matcher's test [V]. Not worth porting to an M1.
- **Image features lifted to 3D.** For a scanner with colour, this is the better descriptor: match XFeat or ALIKED+LightGlue keypoints between keyframes, lift with depth, hand the 3D-3D matches to TEASER++ or a GNC solver. Texture is usually more distinctive than geometry on small objects. Feed-forward models (DA3, MASt3R) can serve as the matcher and relative pose source when texture is poor.

Usable without CUDA: everything classical here (Open3D FPFH/FGR/RANSAC, TEASER++, KISS-Matcher, GTSAM GNC, XFeat, LightGlue on MPS or CPU). Not practical: GeoTransformer, Predator.

A caveat from Tuna 2024 [V]: global registration does not resolve true degeneracy. On a rotationally symmetric object, no robust solver can recover the rotation about the axis; only colour or the turntable angle can.

---

## 5. Fusion and surfaces on the GPU

### 5.1 Sparse TSDF structures

- **Voxel hashing (Niessner et al. 2013).** Hash table from block coordinate to an 8^3 voxel block; allocate blocks in the truncation band along each depth ray; integrate only visible blocks. Open3D's tensor `VoxelBlockGrid` does this on CPU or CUDA. Legacy Open3D has `ScalableTSDFVolume` (CPU, hashed 16^3 blocks).
- **VDB.** VDBFusion integrates 64-beam LiDAR at 20 FPS on a single CPU core, MIT [V] https://github.com/PRBonn/vdbfusion. OpenVDB (MPL-2.0) runs natively on arm64 macOS. NanoVDB is a read-only GPU layout, and fVDB is CUDA-only [M], so neither helps on Metal.
- **Octrees** (OctoMap, supereight): good compression, pointer chasing is awkward in WGSL.

For objects (bounding box 20 to 40 cm, 0.5 to 1 mm voxels) a dense grid is often enough: 512^3 voxels at 4 bytes (int16 TSDF, uint16 weight) is 512 MiB; 256^3 is 64 MiB. Sparse blocks pay off above that, or to store colour.

### 5.2 WebGPU and Metal specifics

What exists [V]:

- `threecrate-gpu` (Rust, wgpu): TSDF integration as a WGSL compute shader taking depth, colour and pose. No ICP visible. https://docs.rs/threecrate-gpu
- Will Usher's data-parallel marching cubes in WebGPU compute shaders (flag active voxels, compact with a GPU prefix sum, emit vertices), reported on par with native Vulkan. https://github.com/Twinklebear/webgpu-experiments and https://www.sci.utah.edu/~will/papers/teraweb-ldav20.pdf
- WebSplatter (2026): Gaussian splatting in the browser on WebGPU. https://arxiv.org/abs/2602.03207

What I could not find: any public WebGPU or wgpu KinectFusion with ICP, or a WebGPU voxel-hashing TSDF. Two targeted searches returned nothing. A WGSL frame-to-model tracker would be new work with no reference implementation to compare against, so test it against Open3D on recorded data.

Design notes for WGSL:

- **Hash insertion.** WGSL has `atomic<u32>` with `atomicCompareExchangeWeak`, enough for lock-free insertion (claim a slot by CAS on the key). Simpler and deterministic: do allocation on the CPU from the depth frustum and upload the block table, keeping only integration and raycasting on the GPU.
- **ICP normal equations.** There are no float atomics, so no direct scatter-add. Per pixel, write the 27 unique numbers (21 upper-triangle entries of `J^T J`, 6 of `J^T r`) plus residual and inlier count to a buffer, then reduce in a tree: each pass sums fixed tiles (for example 8x8) into one element until a few hundred remain, read those back and finish in float64 on the CPU. Tree summation also keeps float32 error near `O(eps log n)` where a serial sum gives `O(eps n)`. Subtract the centroid from points before forming `p x n` to keep `H` well conditioned in float32.
- **Readback.** `mapAsync` costs about a frame of latency. Reduce on the GPU to a tiny buffer and read once per ICP iteration, or run several fixed iterations on the GPU with the 6x6 solve done in the shader (Cholesky in float32 is fine once the sums are right).
- **Limits.** Default `maxStorageBufferBindingSize` is 128 MiB, request more from the adapter. No float64. `shader-f16` is optional. Storage texture formats are restricted, so store the TSDF in a storage buffer as packed u32.
- **Degeneracy check comes free.** The reduced 6x6 `H` is exactly what section 1.2 needs.

### 5.3 Meshing

- **Marching cubes** on a TSDF gives a closed manifold surface wherever the field is defined, with a consistent case table. Holes come from unobserved voxels, not from the algorithm. Vertices sit on edges, so sharp features are rounded and thin triangles are common.
- **Surface nets (Gibson 1998, "naive surface nets").** One vertex per sign-changing cell at the mean of its edge crossings, quads between adjacent cells. Simpler than marching cubes (no case table), better-shaped triangles, smoother output, easy to parallelise in WGSL. Can produce non-manifold vertices where two surface sheets meet in one cell, which matters for printing.
- **Dual contouring (Ju et al. 2002).** Vertex per cell placed by minimising the quadric `sum_i ( n_i . (x - p_i) )^2` over the Hermite data, which reproduces sharp edges. Needs reliable normals, and TSDF gradients from noisy depth are not reliable, so the sharp-feature advantage mostly disappears on scan data. Same manifold caveat; Manifold Dual Contouring (Schaefer et al. 2007) fixes it.
- **Screened Poisson (Kazhdan and Hoppe 2013).** Solve `min integral |grad chi - V|^2 + alpha sum_i ( chi(p_i) - 0.5 )^2` on an octree. Always watertight, fills holes smoothly, CPU. In legacy Open3D (`create_from_point_cloud_poisson`) and PoissonRecon (MIT). It invents surface where there was no data (bulges over the unseen bottom), so trim by density or cap with a known plane (section 6).

Recommendation: keep marching cubes (or surface nets for nicer triangles) for the fast preview and exact data fidelity. For the printable export, run screened Poisson on oriented points sampled from the TSDF zero set, with the support plane as an explicit cap, then a manifold check and repair.

### 5.4 Gaussian splatting or neural SDF as a final surface stage

DTU mean Chamfer distance (mm) and training cost on a high-end NVIDIA GPU [M, check each paper's table]:

| Method                  | DTU CD    | Training                                   |
| ----------------------- | --------- | ------------------------------------------ |
| NeuS                    | 0.84      | over 12 h                                  |
| Neuralangelo            | 0.61      | over 12 GPU-hours, multi-GPU setups        |
| 2DGS                    | 0.80      | 10 to 20 min                               |
| Gaussian Opacity Fields | 0.74      | about 1 h plus slow tetrahedral extraction |
| PGSR                    | about 0.5 | about 30 min                               |

Later papers quote 2DGS at 0.80 to 0.82 and GOF at 0.80 under their own settings [V] https://arxiv.org/abs/2408.16982; an object-centric 2DGS variant reports 0.77 in 6.5 minutes with masks [V] https://arxiv.org/abs/2501.08174.

Core math of 2DGS: each primitive is an oriented planar disk; the ray-splat intersection gives a depth per splat; training adds a depth-distortion loss `sum_{i,j} w_i w_j |z_i - z_j|` and a normal-consistency loss `sum_i w_i (1 - n_i . N)` tying splat normals to the gradient of rendered depth. The mesh comes from TSDF fusion of rendered depth maps. So the last step is the same TSDF this scanner already has.

M1 realism: poor. 2DGS, GOF and PGSR depend on CUDA rasterisers. Neuralangelo is CUDA and many hours on datacentre GPUs. Mac options are Brush (wgpu, trains plain 3DGS through Metal, Apache-2.0) and OpenSplat (MPS, AGPL) [M], neither with the surface regularisers that make these methods accurate. Even with a port, expect an hour or more per object on an M1 [E].

It is also the wrong tool for the depth-sensor modes: with measured depth and good poses, TSDF fusion is already more accurate than photometric surface methods at this scale. The only place it could pay off is webcam mode on textured objects, and there DA3 depth plus the filters in 3.4 into a TSDF gets most of the benefit in seconds. Skip it.

---

## 6. Turntable scanning

### 6.1 Geometry

With a fixed camera and a platter rotating by known `theta_k` about an axis with unit direction `a` through point `c`, the object-to-camera transform is

`x_cam = R_a(theta_k) (x_obj - c) + c`

so every pose follows from four numbers: two for the direction `a`, two for the position of `c` in the plane perpendicular to `a`.

Sensitivity: an error `e` in the axis position misplaces a view at angle `theta` by `2 e sin(theta / 2)`, so opposite views disagree by `2e`. For 0.5 mm surface agreement the axis must be known to 0.25 mm, well below single-frame Astra noise. The axis has to come from an average over many points and frames.

### 6.2 Axis calibration from data

- **From the platter plane.** The empty platter's plane normal is the axis direction. Thousands of points, so `a` is good to a fraction of a degree. That leaves two unknowns for `c`.
- **From a tracked target.** Put a ChArUco board or any asymmetric object on the platter. Each tracked 3D point traces a circle. Fit a plane to each trajectory (normal gives `a`), then a circle in that plane (centre lies on the axis). Byun and Han do this for pan-tilt RGB-D rigs: https://arxiv.org/abs/1812.00240 [V]. Sphere-centre variants are standard for line-laser scanners [V] https://www.jstage.jst.go.jp/article/transinf/E102.D/9/E102.D_2019EDP7043/_article/-char/en. A dual-turntable calibration reports 0.022 mm mean absolute error on a reference ball with an industrial sensor at 60 to 70 cm [V] https://ro.uow.edu.au/articles/journal_contribution/Rotation_axis_calibration_of_a_3D_scanning_system_based_on_dual-turntable_angle_cancellation/27806676/1 (shows what the method can reach, not what an Astra will).
- **From pairwise registration.** Register two views with known `delta theta` by ICP to get `(R, t)`. The axis direction is the eigenvector of `R` with eigenvalue 1; a point on the axis solves `(I - R) c = t_perp` with `t_perp = t - (a . t) a`. The pitch `a . t` should be zero and the rotation angle should equal `delta theta`; both are free diagnostics for slip or a wrong step count. Average over many pairs.
- **Tool-free, from the scan itself (Pang et al. 2014).** Estimate the axis from the object's own scan sequence. https://www.cs.cityu.edu.hk/~rynson/papers/cga14.pdf [V]
- **Joint refinement.** Start from any of the above and minimise the total point-to-plane misalignment between all overlapping view pairs over the four axis parameters: `min_{a, c} sum_{(j,k)} sum_i ( n_i . ( T_j(a, c) p_i - T_k(a, c) q_i ) )^2`. Optionally add per-stop angle corrections `d theta_k` with a tight prior for backlash. Four parameters against millions of residuals is very well conditioned unless the object is a surface of revolution centred on the axis, in which case use the target method.

Recalibrate whenever the camera or turntable moves. Running the joint refinement on every scan, initialised from the stored calibration, is cheap and makes the system tolerant of bumps.

### 6.3 Structured light plus turntable practice

- Work at the sensor's minimum range. Error grows with `z^2`. The Astra series is specified from 0.6 m [M], so a small object fills few pixels; that caps detail at roughly 1 mm per pixel laterally [E]. This is the sensor's hard limit and no algorithm removes it.
- Stop and shoot. At each stop average 10 to 30 depth frames per pixel (median, then mean of inliers) and discard pixels valid in fewer than half. Random noise falls as `sqrt(N)`. It also removes the depth-colour sync problem of the Astra Pro's separate UVC colour camera.
- Averaging does not remove bias. Structured-light sensors have depth-dependent and radially varying bias. Calibrate once against a flat wall at several distances and store a per-pixel multiplier (CLAMS, Teichman et al. 2013; Basso et al. 2018 https://arxiv.org/abs/1701.05748 [M]).
- Let the sensor warm up for 20 to 30 minutes; depth drifts with temperature [M].
- 24 to 36 stops per revolution is enough for a triangulation sensor; more stops mostly add redundancy. Add a second revolution at another camera elevation for tops and undercuts, registered through the same axis model.
- Matte, light surfaces. Dark, shiny and translucent materials return holes or wrong depth.

### 6.4 Silhouettes and depth together

A visual hull marks a voxel outside if it projects outside the object mask in any view. Alone it cannot recover concavities, which is why the literature pairs it with range data [V] https://mysite.ku.edu.tr/yyemez/wp-content/uploads/sites/337/2023/05/Fusion07.pdf. In a TSDF pipeline:

- For pixels labelled background, carve: mark voxels along the ray as empty out to the background depth, or through the whole volume if the mask is trusted.
- This removes floating junk and fins from flying pixels, and recovers thin parts the depth sensor drops, because the colour camera has higher resolution than the depth map.
- Masks on a turntable are easy: a calibrated platter plane and axis give a cylinder of interest, and a plain backdrop makes thresholding work. SAM 2 (Apache-2.0, runs on MPS [M]) or a matting model handles harder cases, prompted automatically from the projected cylinder.
- Carving is unforgiving: one bad mask removes real surface. Erode masks by a couple of pixels and require agreement from two or more views before carving.

Feed-forward models help here too: DTU-style object-on-a-table is DA3's best case (AUC@3 about 94 [V]), and the known turntable poses can go in as pose conditioning (DA3) or as pose and intrinsics inputs (MapAnything, Pow3R), which was worth 36% on DTU for Pow3R [V].

### 6.5 The support and the platter

- After calibration the platter plane is known. Keep only points with height above the plane greater than 1 to 2 mm and radius from the axis below the platter radius. That removes the platter and the static background in one test, with no learning.
- Anything that does not rotate with the platter is background by definition. A consistency check across stops catches it.
- The underside is never seen. Either cap the mesh with the platter plane (the contact face really is flat there, so this is correct for most objects and gives a watertight print base, better than a Poisson bulge), or flip the object, scan again and register the two half-models (image features or FPFH with TEASER++, then ICP, then joint fusion).
- For objects held on a stand or putty, store the empty-stand scan and subtract it.

---

## 7. Colour and texture

**Colour map optimisation (Zhou and Koltun, SIGGRAPH 2014).** Given a mesh and keyframes with approximate poses, minimise over vertex colours `C(p)` and camera poses `T_i`:

`E(C, T) = sum_i sum_{p in P_i} ( C(p) - Gamma_i( pi( T_i p ) ) )^2`

by alternating: with poses fixed, `C(p)` is the mean of its observations; with colours fixed, each `T_i` is a 6-DoF Gauss-Newton problem. The non-rigid version adds a per-image 2D warp on a coarse grid with a regulariser, absorbing lens distortion and residual geometry error. Sharpens blurry textures caused by a few pixels of misregistration. In legacy Open3D as `o3d.pipelines.color_map` (`run_rigid_optimizer`, `run_non_rigid_optimizer`), MIT, CPU, minutes for tens of keyframes [M]. https://vladlen.info/papers/color-mapping.pdf

Preconditions that matter more than the optimiser: pick sharp keyframes (variance of Laplacian), reject grazing views (`cos theta` threshold), check visibility with a depth test against the mesh, and mask the background.

**Texture atlases.** Vertex colour needs a mesh as dense as the texture detail. For a lighter mesh: parameterise with xatlas (MIT) and bake, or use Waechter et al. 2014 "Let there be color" (mvs-texturing, BSD-3, CPU): choose one view per face with an MRF trading quality (projected area times gradient magnitude) against seam smoothness, then global and local seam levelling with a Poisson-style adjustment. https://github.com/nmoehrle/mvs-texturing [M]. For colour 3D printing (3MF with vertex or face colours) vertex colour on the dense mesh is often enough.

**Exposure and colour consistency.**

- Fix it at capture: lock exposure, gain and white balance through UVC controls. Auto-exposure reacting as the object turns is the main cause of patchy colour.
- If it cannot be locked, solve per-image gains from overlapping surface samples, as in panorama stitching (Brown and Lowe 2007): `min_g sum_{i,j} sum_p ( g_i I_i(p) - g_j I_j(p) )^2 + lambda sum_i (g_i - 1)^2`, a small linear system. Do it per channel to absorb white-balance shifts, in linear light (undo gamma first).
- Correct vignetting with a radial polynomial fitted once against a flat white target.
- Blend with weights `cos(theta) / z^2` and take a weighted median, not a mean, to drop specular highlights, which move with the view.
- On a turntable the light is fixed relative to the camera and the object turns, so shading is baked in differently per view. Diffuse, even lighting (a light tent) does more than any algorithm.

M1 realism: all of this is CPU work on small problems. No GPU needed.

---

## Ranked list: ten ideas by expected gain per unit of work

1. **Floor-aware tracking: detect the dominant plane, cap its weight or use it for 3 DoF only, and solve in-plane motion from object points plus colour.** Removes the cause of the circling failure; RANSAC plane fit plus reweighting, no new dependency.
2. **Turntable axis as a 4-parameter model, refined jointly on every scan (platter normal, then centre), with stop-and-shoot temporal medians and a cylinder crop.** Converts the most controlled mode from tracked to exact poses and removes platter and background with one geometric test.
3. **Degeneracy check on the ICP 6x6 Hessian with TSVD or solution remapping and a visible "weak tracking" state.** A few lines of linear algebra that stop silent sliding; Tuna 2024 found plain point-to-plane and robust kernels broke maps where these held.
4. **Sensor-appropriate TSDF weighting: `cos(theta) / sigma(z)^2`, edge-pixel rejection, truncation tied to noise, plus a one-off depth bias calibration.** Cheap, helps every mode, and removes the fins and thickened surfaces that hurt printability.
5. **Hybrid photometric plus geometric odometry and coloured ICP for refinement, with exposure locked.** Already in legacy Open3D; adds exactly the in-plane constraint depth lacks.
6. **Keyframe pose graph with image-feature loop closures (XFeat or LightGlue lifted to 3D), verified by TEASER++ or GNC, optimised with the line-process solver Open3D already has, and with ICP Hessians as edge information.** Lets errors be corrected after the fact instead of baked into the model.
7. **Depth Anything 3 Small/Base (Apache) with known intrinsics and poses as conditioning, as pose initialiser and multi-view depth source.** Strongest on object-on-table data (DTU AUC@3 about 94), runs on MPS, licence-clean; calibration alone halved MASt3R-SLAM's TUM error.
8. **Treat monocular depth as biased, not noisy: fit scale in the model's own space, re-align each frame to the rendered model, apply a multi-view consistency filter and confidence weights before fusing.** Fixes the layered-surface artefacts of webcam mode with no new model.
9. **Prompt Depth Anything on imported phone RGB-D, and prior-guided completion of Astra holes at low weight.** Published +8 points TSDF F-score over raw ARKit depth on ScanNet++ from one feed-forward pass.
10. **Silhouette carving from masks plus a platter-plane cap, then screened Poisson for the export, and colour map optimisation for texture.** Removes floaters, recovers thin parts, gives a flat watertight base, and sharpens colour, all on CPU.

Deliberately left out of the top ten: a WGSL ICP and voxel-hashing rewrite (large effort, no public reference, speed gain only), Gaussian-splat or neural-SDF surface stages (CUDA-bound, slower and no more accurate than TSDF with measured depth), and learned 3D registration (CUDA-bound, trained on room-scale data).

## Gaps in this survey

- No M1 timing for any model is published; all M1 costs are estimates.
- "Pow3R-SLAM" could not be found as a published system.
- Licences marked [M] or "not confirmed" (Pow3R, Prior Depth Anything, Metric3D v2, CUT3R, Spann3R, Video Depth Anything per-size terms, KISS-Matcher) need a look at each repo's LICENSE file before shipping.
- DTU Chamfer and training-time figures for 2DGS, GOF, PGSR and Neuralangelo are from memory.
- The degeneracy literature is LiDAR-based. I found no 2023 to 2026 paper that evaluates degeneracy-aware ICP on a close-range structured-light object scan, so thresholds will need tuning on recorded data.
