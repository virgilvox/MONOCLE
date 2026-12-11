# SDF tracking and TSDF fusion: implementable math, parameters and evidence

Scope: the depth-camera core MONOCLE plans on WebGPU (bilateral filter and pyramid, direct point-to-SDF tracking, optional photometric term, quality gating, noise-weighted fusion, preview raycast, 1-DOF turntable mode, kept frames for offline re-integration). This builds on `docs/research/notes/Real time fusion and depth models/realtime_rgbd_fusion_core.md` (KinectFusion details, InfiniTAM and OpenCV defaults, Astra Pro sync issues) and `docs/research/notes/Real time fusion and depth models/local_webgpu_measurements.md` (M1: 256^3 integrate about 4 ms, raycast about 6.7 ms). Those facts are not repeated here except where a formula needs them.

Conventions used in the Inferences below (my choices, not from any one paper): TSDF value `D` in metres, positive in front of the surface (free space), negative behind, as in KinectFusion and Canelhas. Bylow et al. use the opposite sign (negative in front). Camera pose `T_wc = (R, t)` maps camera points into the volume (world) frame. Twist `delta = (rho, phi)`, translation first.

Primary sources were read in full for: Bylow et al. RSS 2013, Bylow's 2018 PhD thesis (which carries the ICPR 2014 colour results), Canelhas et al. IROS 2013 and the Canelhas `sdf_tracker-LS` source, Slavcheva et al. ECCV 2016 and the IJCV 2018 extension (which contains SDF-TAR), Kerl et al. ICRA 2013 and IROS 2013, Newcombe et al. ISMAR 2011, Nguyen et al. 2012, CHISEL (RSS 2015), and the source of PCL KinFu, InfiniTAM v3, ElasticFusion, OpenCV rgbd odometry and VoxelHashing.

## 1. The exact direct SDF tracking formulation

### Takeaway

Point-to-SDF tracking minimises `E(T) = sum_u w_u * rho(D(T * x_u))` over all valid back-projected pixels, with the Jacobian `J_u = grad D(x_w)^T [I | -[x_w]x]` for a left (world-frame) perturbation, solved by Gauss-Newton or LM on a 6x6 system. Bylow 2013 used plain unweighted Gauss-Newton at full resolution, a very wide truncation (0.3 m) and found that the fusion distance and weight function matter more than the solver. Canelhas 2013 adds Huber weights, a coarse-to-fine pixel subsampling, a Tikhonov damping term and gradient-validity checks, and those details are what make it implementable.

### Cited Findings

#### Bylow et al. RSS 2013 (the residual and solver)

- Residual: for pixel `(i,j)` with depth `z`, back-project `x_ij = ((i - cx) z / fx, (j - cy) z / fy, z)`, transform `x_G = R x_ij + t`, read `psi(x_G)` from the SDF; cost `E(R, t) = sum_ij psi(R x_ij + t)^2` over all 640x480 pixels, derived from a Gaussian likelihood `p(I_d | R, t) ∝ prod exp(-psi(R x_ij + t)^2)`. Missing depth and missing voxel values are skipped and the error is normalised by the number of evaluated pixels n. [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- Solver: Gauss-Newton on twist coordinates `xi = (w1, w2, w3, v1, v2, v3)`; per pixel `A_ij = grad psi grad psi^T` (6x6) and `b_ij = psi grad psi`; `xi(k+1) = xi(k) - A^-1 b`; stop when `||xi(k+1) - xi(k)||_inf` is small or after a maximum iteration count; initialised at the previous frame's pose; all `A_ij`, `b_ij` computed in parallel on the GPU. No robust weighting and no image pyramid are described. [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- The SDF value at a non-integer position is trilinearly interpolated from its eight voxel neighbours. Because of truncation, "the gradient of our SDF will be zero in regions that are far away from the estimated surface." [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- The thesis version writes the pose as `(omega, t)` with `R = exp(omega^)` and the update as an additive step on `(omega, t)` followed by re-linearisation (Algorithm 1), and states that the 6x6 matrix is invertible "as long as there is enough different structure in the scene" and fails for planar scenes. [Bylow thesis 2018](https://lucris.lub.lu.se/ws/portalfiles/portal/40457796/Erik_Bylow_inkl_omslag.pdf)
- Reductions: the per-pixel `A_ij` and `b_ij` are summed with GPU tree reduction in shared memory. [Bylow thesis 2018](https://lucris.lub.lu.se/ws/portalfiles/portal/40457796/Erik_Bylow_inkl_omslag.pdf)

#### Bylow 2013: distance metrics, truncation and weighting functions, and TUM numbers

- "Point-to-point" and "point-to-plane" in Bylow 2013 are the projective distances used to build the TSDF during fusion, not tracking residuals. Point-to-point: `d = z_voxel - I_d(i,j)` (difference of depths along the optical axis). Point-to-plane: `d = (y - x)^T n(i,j)` using normals of the bilateral-filtered depth. [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- Truncation: `d_trunc = -delta if d < -delta; d if |d| <= delta; delta if d > delta`. Weights (with `d` positive behind the surface in Bylow's sign convention): constant `w = 1`; linear (Curless and Levoy, KinectFusion) `w = 1 if d < eps; (delta - d)/(delta - eps) if eps <= d <= delta; 0 if d > delta`; exponential `w = 1 if d < eps; exp(-sigma (d - eps)^2) if eps <= d <= delta; 0 if d > delta`. The value of `sigma` is not given. [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- Parameters for the benchmark: `delta = 0.3 m`, `eps = 0.025 m`. Parameter study: too small a delta gives poor tracking "since then the band where the gradient is non-zero is very narrow"; "For typical office scenes, delta = 0.3 m is a reasonable choice." [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- TUM ATE RMSE (Table I), 256^3 and 512^3: KinFu 256 Teddy 0.156, Desk 0.057, Desk2 0.420, Household 0.064, Floor failed, 360 0.913, Room failed, Plant 0.598, RPY 0.133, XYZ 0.026 m. Point-to-plane 256: 0.072, 0.087, 0.078, 0.053, 0.811, 0.533, 0.163, 0.047, 0.047, 0.029. Point-to-point 256: 0.086, 0.038, 0.061, 0.039, 0.641, 0.420, 0.121, 0.047, 0.047, 0.021. Point-to-point 512: 0.080, 0.035, 0.062, 0.040, 0.567, 0.119, 0.078, 0.043, 0.042, 0.023. RGB-D SLAM: 0.111, 0.026, 0.043, 0.059, 0.035, 0.071, 0.101, 0.061, 0.029, 0.013. "The point-to-point metric provides better results on most sequences." KinFu was tuned over "a large range of different parameter settings." [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- Weighting functions (Table II, ATE RMSE / max, fr1/teddy then fr1/desk): exponential 0.088 / 0.213 and 0.038 / 0.088; linear 0.083 / 0.285 and 0.038 / 0.089; constant 0.093 / 0.242 and 0.040 / 0.089; narrow exponential 0.170 / 0.414 and 0.038 / 0.083; narrow linear 0.382 / 0.688 and 0.044 / 0.085; narrow constant 0.379 / 0.694 and 0.044 / 0.209. Conclusion: exponential "leads to more robust tracking, although the linear weight is slightly more accurate"; narrow variants are worse. The numeric widths of the "narrow" variants are not stated. [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- Speed: 19.4 ms pose optimisation plus 3.7 ms fusion at 256^3 (31.1 ms plus 21.6 ms at 512^3) on a 2013 laptop Quadro GPU; 128 MB for a 256^3 SDF and 256 MB for its colour grid. [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)

#### Canelhas et al. IROS 2013 and the sdf_tracker code (robust weights, damping, invalid points)

- Objective `min_xi sum_i ||D_n(T(xi) s_{n+1}(m_i))||^2`, linearised around `xi = 0` with `J(m_i) = grad_xi D_n(s_{n+1}(m_i))`; `H = sum J^T J`, `g = sum J^T D`, `xi* = -H^-1 g`; xi is reset to zero each frame and the points pre-transformed by the accumulated pose `T_{n+1} = T(xi*) T_n`. [Canelhas 2013](https://mro.oru.se/wp-content/material/pdf/644377.pdf)
- IRLS with Huber: `w(x) = 1 if |x| <= k, k/|x| otherwise`, "k is a small constant (e.g. a tenth of the size of one voxel)". Damping: `H_wr = sum (W + w J^T J)` with `W = alpha I`, alpha increasing linearly with the iteration number, to stop oscillation near the minimum and when geometry under-constrains the pose. [Canelhas 2013](https://mro.oru.se/wp-content/material/pdf/644377.pdf)
- Published parameters (Table II): 320^3 voxels, voxel size printed as 0.03 m, positive truncation 0.1 m, negative truncation -0.06 m, Huber k 0.003 m, 3 levels with pixel downsampling x4, x2, x1, iterations 12, 6, 2, regularisation `alpha = 0.001 x iteration count`, stop a level when `delta ||xi|| < 0.0001`. [Canelhas 2013](https://mro.oru.se/wp-content/material/pdf/644377.pdf)
- The truncated band must be thicker than for pure reconstruction: "The thickness of this non-truncated region needs to be related to the amount of physical camera movement that is expected between frames"; it need not be symmetric and "should preferably be kept small on the negative side, since it sets a limit for the minimum dimensions of reconstructed objects." Wider truncation means "the method is unable to reconstruct details as fine as what would be possible using separate representations for tracking and mapping." [Canelhas 2013](https://mro.oru.se/wp-content/material/pdf/644377.pdf)
- Code (the later `sdf_tracker-LS` repository, so defaults may differ from the paper): defaults Dmax 0.1 m, Dmin -0.04 m, Wmax 64, voxel 0.01 m, 256^3; Huber `c = 0.04 * Dmax` (0.004 m); iterations {12, 8, 2} with pixel stride {4, 2, 1}; `A` and `g` scaled by `1/max(A)` and then `A + 0.01 I`; solved by LDLT; stop when `||delta xi|| < 1e-4`; NaN result replaced by zero motion. [sdf_tracker-LS](https://github.com/dcanelhas/sdf_tracker-LS/blob/master/src/sdf_tracker.cpp)
- Code, point validity: a pixel is skipped if its depth is invalid, if `ValidGradient` fails (any voxel used by the trilinear lookup or its central-difference neighbours is truncated at Dmax, or the point is within 2 to 4 voxels of the volume border), or if the interpolated `D` is outside `(Dmin, Dmax)`. Unobserved voxels are initialised to Dmax, so they fail the same test. [sdf_tracker-LS](https://github.com/dcanelhas/sdf_tracker-LS/blob/master/src/sdf_tracker.cpp)
- Code, gradient and Jacobian: central difference of the trilinear SDF with a step of one voxel, `(SDF(x + h e_k) - SDF(x - h e_k)) / 2h`; `dx/dxi` is `[ -[x]x | I ]` for the world point x (rotation columns first), and the pose update is `T <- exp_small(xi) * T` (left perturbation, small-angle exponential). [sdf_tracker-LS](https://github.com/dcanelhas/sdf_tracker-LS/blob/master/src/sdf_tracker.cpp)

#### Other SDF trackers and solver details used in practice

- SDF-2-SDF writes the same chain rule as `grad_xi phi(X) = grad_X phi(X) (I_3x3 | -[X(xi^-1)]x)` in R^(1x6), and takes a damped step `xi(k+1) = xi(k) + beta (xi* - xi(k))` "to avoid numerical instability"; it terminates when the translational update falls below a threshold. The value of beta is not stated. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- SDF-2-SDF excludes "beam" voxels at silhouettes: their central-difference gradient has at least one component of magnitude 1 (in units where the TSDF is normalised to [-1, 1]), so they are easy to detect and drop. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- Ren, Prisacariu, Kähler, Reid and Murray (SDF object tracking): Levenberg-Marquardt `p* = -(J^T J + lambda diag(J^T J))^-1 dE/dp`, local-frame increment with modified Rodrigues parameters and `T_{n+1} <- T(p*) T_n`; SDF gradient by central finite differences; a smoothed delta `sech^2(Phi / 2 sigma)` with sigma 2; "a larger sigma gives a wider basin of convergence ... while a smaller sigma leads to faster convergence." [Ren et al. 2017](https://pmc.ncbi.nlm.nih.gov/articles/PMC6979537/)
- InfiniTAM's LM loop (for its projective ICP, a good template for any 6x6 robust solve): lambda starts at 1.0; the diagonal is scaled `A_ii *= (1 + lambda)`; if the new cost is not lower (or there are no valid points) the pose is reverted and lambda multiplied by 10, otherwise accepted and lambda divided by 10; Hessian, gradient and cost are divided by the number of valid points; convergence when every `|step_i|` is below the termination threshold (`minstep=1e-4` in the default settings string); update `T <- Tinc(step) * T` with a first-order `Tinc` then re-orthonormalised ("Coerce"). [InfiniTAM ITMExtendedTracker.cpp](https://github.com/victorprad/InfiniTAM/blob/master/InfiniTAM/ITMLib/Trackers/Interface/ITMExtendedTracker.cpp)
- InfiniTAM depth robust loss is Huber-like with per-level scale `spaceThresh` (coarse 0.1 m to fine 0.004 m from `outlierSpaceC`, `outlierSpaceF`); its Hessian uses `rho'' = 2` inside the band and 0 outside; points are rejected when the squared point distance exceeds `tukeyCutOff * spaceThresh` (tukeyCutOff 8); residual weight `(max(0, 1 - (z - z_min)/(z_max - z_min)))^2`, times `(w_model - framesToSkip)/framesToWeight` with model points seen fewer than framesToSkip (20) times ignored. [InfiniTAM ITMExtendedTracker_Shared.h](https://github.com/victorprad/InfiniTAM/blob/master/InfiniTAM/ITMLib/Trackers/Shared/ITMExtendedTracker_Shared.h)
- DVO uses a Student-t weight `w_i = (nu + 1)/(nu + (r_i/sigma)^2)` with `nu = 5`, re-estimating `sigma^2 = (1/n) sum r_i^2 (nu + 1)/(nu + (r_i/sigma)^2)` each IRLS iteration ("recursive, but it converges in few iterations"); Tukey weights "generally degrade the performance, because [Tukey] overestimates the number of outlier pixels". Update `xi(k+1) = log(exp(xi(k)) exp(delta xi))`; image pyramid halving resolution per level. [Kerl ICRA 2013](https://cvg.cit.tum.de/_media/spezial/bib/kerl13icra.pdf)
- DVO numbers on a simulated sequence with a moving object (RMSE drift m/s, precision settings): no weights 0.0502, Tukey 0.0270, t-distribution 0.0133; on the static scene Tukey made things worse (0.0279 versus 0.0145 unweighted). [Kerl ICRA 2013](https://cvg.cit.tum.de/_media/spezial/bib/kerl13icra.pdf)
- OpenCV ICP odometry IRLS weight: `w = 1/(sigma + |r|)` with sigma the RMS residual of the current correspondences. [OpenCV odometry.cpp](https://github.com/opencv/opencv_contrib/blob/4.x/modules/rgbd/src/odometry.cpp)

### Inferences

These are my derivations and recommendations for MONOCLE, consistent with the sources above but not taken from any single one.

**Residual and validity.** For level l, pixel u with filtered depth z: `x_c = z K_l^-1 [u, 1]`, `x_w = R x_c + t`, `r_u = D(x_w)` (trilinear, metres). Include the pixel only if all of these hold, otherwise drop it from the cost and count it separately:

1. depth valid and inside the tracking depth range;
2. `x_w` at least 2 voxels inside the volume (room for the gradient stencil);
3. all 8 trilinear corners have weight `W > 0` (observed). Optionally `W >= W_min` (2 to 3 fused observations), which is the SDF analogue of InfiniTAM's framesToSkip;
4. the sample is inside the unsaturated band: `-mu_minus < D < mu_plus` with a small margin (Canelhas rejects at `Dmax - eps` and `Dmin + eps`);
5. every tap of the gradient stencil is observed and unsaturated, and `0.5 < |grad D| < 1.5` in metric units (rejects silhouette "beams" and saturated cells; a true SDF has unit gradient).

Points in front of the surface in saturated free space (`D >= mu_plus`) have zero gradient and carry no Gauss-Newton information, but they are evidence of misalignment or new geometry, so they should be counted as outliers in the gating statistics (section 8), not silently ignored. Unobserved and zero-weight voxels are equivalent: initialise `W = 0` and treat W = 0 as "no data".

**Jacobian.** Left perturbation in the volume frame, `T_wc <- (exp(phi), rho) o T_wc`, i.e. `x_w <- R_delta x_w + rho`:

- `dx_w/d(rho, phi) = [ I | -[x_w]x ]`, so `J_u = [ g^T , (x_w x g)^T ]` with `g = grad D(x_w)`. (Rotation part: `-g^T [x_w]x phi = phi . (x_w x g)`.) This matches the Canelhas code and SDF-2-SDF eq. 8.
- Right perturbation in the camera frame, `T_wc <- T_wc exp(delta)`, gives `dx_w/d(rho, phi) = R [ I | -[x_c]x ]` and `J_u = [ (R^T g)^T , (x_c x R^T g)^T ]`. It converges to the same pose; the left form avoids rotating g and, if the volume origin is placed at the object centre, rotation is about the object and the translation and rotation blocks of H are nearly decoupled, which is better conditioned for object scans.
- Update consistent with that Jacobian: `R <- Exp(phi) R`, `t <- Exp(phi) t + rho`, with `Exp(phi) = I + (sin th / th)[phi]x + ((1 - cos th)/th^2)[phi]x^2`, `th = |phi|`, and the second-order Taylor form `I + [phi]x + 0.5 [phi]x^2` for `th < 1e-4`. Re-orthonormalise R every frame (InfiniTAM does this). Use this multiplicative update rather than Bylow's additive step on `(omega, t)`; the additive step is only first-order correct when omega is not near zero.

**Gradient.** Three options, in increasing cost and smoothness:

- (a) analytic derivative of the trilinear interpolant: free (reuses the 8 taps) but piecewise constant across voxel faces along each axis, so it jumps from cell to cell;
- (b) central difference of the trilinear interpolant with `h = 1 voxel` (Canelhas, Slavcheva, Ren): 6 extra trilinear samples (48 taps), continuous;
- (c) central differences at the 8 corners, then trilinear interpolation of the gradient: 32 unique taps, a C0 gradient field.
  Recommend (b) or (c) for tracking and (a) only for the preview raycast normals. On the M1 adapter, `float32-filterable` is available (local measurement notes), so an `r32float` 3D texture with a linear sampler could do the trilinear lookup in hardware, but GPU texture filtering uses reduced-precision interpolation weights (I did not verify Apple's precision), so do the CPU reference and an explicit 8-tap version first and compare.

**Robust weight and scale.** Normalise each residual by its predicted noise before the robust function: `s_u = r_u / sigma_u` with `sigma_u = sigma_z(z, theta)` from the noise model (section 5), and apply Huber with `k = 1.345` on `s_u` (or Student-t with nu = 5 and sigma re-estimated as in DVO, which needs only one extra reduction per iteration). Weight `w_u = w_huber(s_u) / sigma_u^2`. Huber 1.345, Cauchy 2.385 and Tukey 4.685 are the usual 95 percent-efficiency constants for unit-variance residuals (standard robust-statistics values, not re-checked in this session); DVO's result argues against Tukey as the default. At coarse levels, where the tracking volume or band is coarser, floor sigma_u at half a coarse voxel.

**Coarse-to-fine, iterations, convergence, damping.** SDF tracking pyramids subsample pixels; they do not widen the basin, which is set by the truncation band of the volume being sampled. Proposed schedule: level 2 (160x120) 10 iterations, level 1 (320x240) 5, level 0 (640x480) 3, close to Canelhas' 12/6/2 with the same x4, x2, x1 subsampling. Stop a level when `max|step_i| < 1e-4` (m and rad; InfiniTAM) or `||step|| < 1e-4` (Canelhas). Use InfiniTAM's LM schedule (lambda0 = 1, x10 on reject, /10 on accept, `A_ii *= 1 + lambda`) on `H/n_valid` and `g/n_valid`; it gives a cost-decrease guarantee that plain Gauss-Newton (Bylow) lacks. Reduction layout for WGSL: 21 unique H entries + 6 g + cost + count = 29 floats per workgroup partial, then a second pass.

**Point-to-point fusion distance.** Bylow's table favours the projective point-to-point (depth difference) TSDF for tracking accuracy, so use it, not point-to-plane, for the fused volume.

### Gaps

- Bylow 2013 gives no value for sigma in the exponential weight, no widths for the "narrow" weight variants, and no iteration counts or convergence threshold values.
- Canelhas prints the evaluation voxel size as 0.03 m with 320^3 voxels (a 9.6 m cube); it may be a typo, and the paper does not say.
- The original ROS `sdf_tracker` (BSD) was not read; the code facts above come from the later `sdf_tracker-LS` fork.
- No published comparison of analytic trilinear gradients against central differences for SDF tracking was found.

## 2. Convergence basin, accuracy versus KinectFusion ICP, failure modes and fixes

### Takeaway

On TUM handheld sequences, point-to-SDF tracking beat PCL KinFu in Bylow 2013 (often by a wide margin, and it did not fail on fr1/floor or fr1/room at 256^3), while Canelhas 2013 was better than KinFu on xyz and desk but worse on desk2 and floor. On objects, SDF-2-SDF (implicit-to-implicit) was more accurate than both KinFu and point-to-SDF, which performed similarly to each other. All depth-only variants fail when geometry does not constrain six degrees of freedom; the published fixes are colour, sparse features, local volumes at high-curvature points, damping, and frame skipping limits that set the needed band width.

### Cited Findings

- Bylow vs KinFu: see the TUM table in section 1. Bylow attributes KinFu's failures to "the down-projection of the SDF to a synthetic depth image prior to camera tracking", especially for large motions where "the synthetic image is taken from a substantially different viewpoint". [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- Frame skipping (basin proxy): "The performance quickly decreases if more than three images are left out in the fast Desk sequence (0.4 m/s), while our approach yields decent results for up to six skipped frames for the slower Household sequence (0.25 m/s). The RMSE for every sixth image is 4.3 cm which still outperforms KinFu with 6.1 cm when using every image." [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- The thesis explains the advantage as using all pixels with no explicit data association, while KinectFusion's projective association rejects matches and can produce false ones. With 0.3 m truncation "a rather wide threshold ... empirically found ... gave the best result." [Bylow thesis 2018](https://lucris.lub.lu.se/ws/portalfiles/portal/40457796/Erik_Bylow_inkl_omslag.pdf)
- Canelhas vs PCL KinFu (TUM, ATE RMS m / relative rotation RMS deg): fr1/xyz 0.014 / 0.472 vs 0.023 / 0.474; fr1/desk 0.033 / 0.759 vs 0.073 / 2.003; fr1/desk2 0.230 / 1.080 vs 0.102 / 1.795; fr1/floor 0.984 / 2.085 vs 0.918 / 1.718. On floor, spikes after about 25 s were "H close to singular due to lack of features", and KinFu "produces similar behaviour". CPU only, up to 16 Hz. [Canelhas 2013](https://mro.oru.se/wp-content/material/pdf/644377.pdf)
- Later comparison (SDF-TAR, ATE m on TUM): KinFu fr1/xyz 0.023, rpy 0.081, desk 0.057, desk2 0.102, 360 0.591, floor 0.918; Bylow-style FM-pt-SDF 0.021, 0.042, 0.035, 0.061, 0.119, 0.567; Canelhas FM-pt-SDF 0.014, n/a, 0.033, 0.230, n/a, 0.984; SDF-TAR 0.015, 0.021, 0.030, 0.091, 0.113, 0.279. These cite the papers' own values. [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- CoRBS (Kinect v2, RPE translation m/s and rotation deg/s): Desk D1 KinFu 0.026 / 1.739, FM-pt-SDF 0.032 / 1.753, SDF-TAR 0.030 / 0.964; Cabinet E1 0.045 / 1.047, 0.033 / 1.731, 0.032 / 0.990; Human H1 0.034 / 1.626, 0.041 / 1.891, 0.037 / 1.456. Model error vs CAD (cm): KinFu 1.569, 1.250, 0.711; FM-pt-SDF 1.327, 1.160, 0.658; SDF-TAR 0.986, 1.055, 0.726. All with 8 mm voxels. [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- On Kinect object sequences "KinFu and the two point-to-implicit strategies perform similar to each other. In most cases KinFu is more accurate than pt-SDF, while frame-to-frame is slightly better than the frame-to-model pt-SDF variant." FM-pt-SDF drifted on turntable teddy (symmetric back) and did poorly on turntable Kenny (fine structures). [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- Convergence by frame skipping on Kinect turntable sequences: SDF-2-SDF error "grows at the slowest rate ... it can determine an accurate pose from a much larger initial deviation (up to ca. 15°)"; with every third frame or fewer it beat DVO on the full textured scene. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- SDF-2-SDF argues the energy is symmetric and denser (on average 8 x 10^3 cloud points versus 386 x 10^3 voxels per registration), and that SDF smoothing makes it less sensitive to noise than point-to-implicit, which "can yield different results depending on which one is represented as a cloud". [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- Flat areas "do not contribute to and could even inhibit registration"; SDF-TAR anchors small volumes at curvature maxima and found its batch refinement cut ATE by 19 percent on fr1/xyz, over 50 percent on fr1/rpy and 41 percent on fr1/desk, attributing the gain to avoiding flat regions that only constrain sliding. [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- Planar failure and the colour fix: "it fails in cases where only co-planar surfaces are visible, such as a wall. KinFu suffers the same limitation." [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf) With colour on fr3/nostructure_texture_far, ATE dropped from 1.36 m to about 0.03 m. [Bylow thesis 2018](https://lucris.lub.lu.se/ws/portalfiles/portal/40457796/Erik_Bylow_inkl_omslag.pdf)
- Under-constrained geometry fix in Canelhas: the damping term `xi^T W xi` "has benefits in situations where the solution would otherwise tend to oscillate around the minimum or lead to very inaccurate results." [Canelhas 2013](https://mro.oru.se/wp-content/material/pdf/644377.pdf)
- KinectFusion itself checks the null space of the normal system and the size of the incremental transform and enters relocalisation if either fails. [Newcombe 2011](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ismar2011.pdf)
- Ren et al. (Kähler a co-author) report SDF object tracking "obtains comparable accuracy" to KinectFusion on a stationary object, without numbers; failure modes include rotational ambiguity of near-symmetric shapes. [Ren et al. 2017](https://pmc.ncbi.nlm.nih.gov/articles/PMC6979537/)

### Inferences

- The evidence for "SDF tracking beats KinectFusion ICP" is two 2013 papers against PCL KinFu on TUM room-scale handheld sequences, with mixed results in the second paper. For small objects, the only controlled comparison (Slavcheva) found point-to-SDF and KinFu about equal, and implicit-to-implicit better. Expect parity with good ICP on objects, with the advantage of simpler data association and no per-frame raycast for tracking.
- Failure modes to design for, with fixes: (1) planar or rotationally symmetric objects: detect via the Hessian test (section 8), then add the colour term, the turntable 1-DOF prior, or a motion prior; (2) the first frames: after one frame the TSDF holds a single view with only a thin observed band behind the surface, which behaves like frame-to-frame tracking; keep the first frame's weight low enough that early pose errors are overwritten (W_max cap) and do not start the scan until the quality gate passes; (3) fast motion: the band must exceed the inter-frame displacement. At 30 fps, 0.25 m/s handheld is 8 mm per frame and 30 deg/s at 0.2 m lever arm is 3.5 mm per frame, so a single 6 to 8 mm fusion band is marginal at the coarse level. Track coarse levels against a second, coarser volume with a wider band (section 9).
- A constant-velocity prediction as the initial pose (DVO uses a motion prior; Canelhas leaves it commented out) reduces the effective displacement and is cheap.
- Improvements over KinectFusion that the literature supports, with the strength of the evidence:
  1. Direct point-to-SDF tracking instead of raycast plus projective ICP: better ATE than PCL KinFu on most TUM sequences in one paper, mixed in another, parity on objects (moderate, room-scale only).
  2. Robust weights: DVO's t-distribution cut drift by roughly 4x over unweighted least squares with a moving object; Canelhas uses Huber (moderate for photometric, untested ablation for SDF).
  3. LM with step rejection and normalised Hessians (InfiniTAM): engineering practice, no published ablation.
  4. Noise-model weights and truncation (Nguyen): 2.5 percent lower angular error after a full turntable rotation and qualitatively better thin structures (weak but on-topic).
  5. Fusing only frames that pass a quality gate, and relocalising (InfiniTAM, ElasticFusion): engineering practice, no published ablation.
  6. A colour term for planar or symmetric geometry (Bylow 2014): 1.36 m to 0.03 m on a textured planar sequence; can hurt on fast motion (strong for the specific failure mode).
  7. Space carving (CHISEL): qualitative improvement at noisy object edges.
  8. Offline keyframe refinement against the fused SDF and re-integration (SDF-2-SDF): up to 2.5x lower model error on Kinect object scans (strong, object-specific).
  9. Restricting registration to informative local geometry (SDF-TAR): lower rotational drift on TUM and CoRBS (moderate).

### Gaps

- No ICL-NUIM results for point-to-SDF tracking were found in the papers read.
- No quantitative convergence-basin study (success rate versus initial pose offset) for point-to-SDF versus projective ICP on the same data was found; frame skipping is the only proxy.
- No benchmark after the 2018 SDF-TAR paper comparing point-to-SDF and projective ICP under identical conditions was found, and no Kähler et al. paper with such numbers was found (the Kähler co-authored Ren et al. paper is qualitative).
- The SDF-TAR 3DV 2016 paper itself was not fetched (the TUM CAMP site moved); its content was read through the IJCV 2018 extension.

## 3. Object scanning variants: SDF-2-SDF, turntable and object-centric tracking, accuracy on ground-truth objects

### Takeaway

SDF-2-SDF tracks object scans frame to frame by minimising the voxel-wise difference of two single-frame SDFs, then refines keyframe poses against their weighted average. With a Kinect v1 and 2 mm voxels it reached about 1.1 to 2.7 mm mean model error before refinement and about 0.7 to 2.4 mm after, against CAD models of 3D-printed objects, beating KinFu on every object and scanning mode. Frame-to-frame was better than frame-to-model for objects in their tests, which conflicts with KinectFusion's own turntable experiment.

### Cited Findings

- Single-frame SDF: `phi_true(V) = D(pi(V)) - V_Z`; `phi = sgn(phi_true)` if `|phi_true| >= delta`, else `phi_true/delta` (delta "related to the sensor error; we used 2 mm"); binary weight `omega = 1 if phi_true > -eta else 0` (eta reflects expected object thickness); colour grid `zeta(V) = I(pi(V))`. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- Energy: `E_geom(xi) = 1/2 sum_voxels (phi_ref omega_ref - phi_cur(xi) omega_cur(xi))^2`, optional `E_norm = sum_surface (1 - n_ref . n_cur(xi))`; Gauss-Newton style 6x6 system (eqs. 13 to 16) with step size beta; `phi_cur` is regenerated from the current pose every iteration. Voxels with zero weight in either volume or equal values are skipped. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- The IJCV version adds `E_RGB = sum_surface sum_c (zeta_ref^c - zeta_cur^c(xi))^2` with total `1/2 w_geom E_geom + w_norm E_norm + 1/2 w_RGB E_RGB`; "similar results with weight values from the set {0.05, 0.1, 0.2} for both w_norm and w_RGB". [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- Normals term: with alpha_norm = 0.1, registration was 3 to 6 percent more precise and needed 1.5 to 2.2 times fewer iterations, at 30 to 45 percent more time per iteration. Iterations to convergence (geom vs geom+norm), turntable: bunny 42.09 vs 23.37, teddy 17.28 vs 15.60, Kenny 46.01 vs 28.36; handheld needed more. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf); [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- Global refinement: regularly spaced keyframes; gradient descent `dE/dxi = sum (phi_cur(xi) - phi_avg) grad_xi phi_cur(xi)`, `xi_p(k+1) = xi_p(k) - alpha dE/dxi`; first pose fixed; weighted average recomputed every 10 iterations; voxel pyramid 4 mm, 2 mm, optionally 1 mm; at most 40 iterations per level; under 30 s on CPU versus 196.4 s average for a g2o pose graph pipeline. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- Dataset: five CAD models 3D-printed on a ZPrinter 650 (0.1 mm detail); synthetic, industrial phase-shift (0.13 mm) and Kinect v1 data; Kinect poses from a marker board under the object; turntable and handheld; synthetic trajectories radius 50 cm with 120 poses. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- Model error vs CAD (mean mm), Kinect turntable / Kinect handheld: bunny KinFu 3.800 / 4.101, SDF-2-SDF no refinement 2.586 / 1.770, with refinement 0.953 / 0.996; teddy 1.271 / 2.355, 1.078 / 1.589, 0.722 / 0.990; Kenny 1.511 / 2.874, 1.295 / 2.415, 1.276 / 2.358; leopard 4.445 / 1.886, 2.692 / 1.321, 1.308 / 1.263; tank 1.561 / 2.579, 1.336 / 2.042, 0.911 / 1.508. Synthetic data: below 0.3 mm; industrial: sub-millimetre. "The error is always below 2 mm, corresponding to the device uncertainty." [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- Tracking accuracy: synthetic average relative drift below 0.4 mm and below 0.06 deg; Kinect average relative angular error always below 1 deg, 0.19 deg on turntable teddy. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf); [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- Frame-to-model versus frame-to-frame: "Frame-to-model tracking can be detrimental in object reconstruction, since errors in pose estimation can introduce incorrect geometry when fused into the global model"; they chose frame-to-frame. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf) This conflicts with KinectFusion's turntable experiment, where frame-to-frame ICP gave a non-circular trajectory and frame-to-model closed the loop (summarised in the earlier notes). [Newcombe 2011](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ismar2011.pdf)
- Runtime: SDF-2-SDF tracking 49.6 ms per frame average on an 8-core i7 CPU (17 to 22 FPS) at 2 mm voxels; a 50 cm cube SDF "requires only 61 MB". [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- SDF-TAR (real-time variant): p limited-extent volumes of 8^3 voxels, 8 mm voxels for tracking and 4 mm for refinement, delta = voxel size, eta = 2 voxels; 8 volumes for refinement; batches of 20 frames (b = 10) with the first b/2 fixed; weighted average regenerated every f = 5 iterations; depth beyond 2 m and pixels near edges masked; anchors at non-maximum-suppressed curvature peaks. [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- Nguyen et al. scanned thin plant-like objects on a manual turntable (Kinect moved around it, 1 m^3 at 512^3 centred 0.8 m away, Vicon ground truth over about 600 frames): the noise-model extension gave "a 2.5% reduction in angular tracking error after a full rotation". [Nguyen 2012](https://users.cecs.anu.edu.au/~nguyen/papers/conferences/Nguyen2012-ModelingKinectSensorNoise.pdf)

### Inferences

- MONOCLE's planned frame-to-model point-to-SDF tracker plus "keep frames for offline re-integration" maps well onto SDF-2-SDF's second stage: after capture, re-run SDF-2-SDF style keyframe refinement against the weighted average (gradient descent, voxel pyramid 4, 2, 1 mm, average refreshed every 10 iterations, first pose fixed) and re-integrate all kept frames. That stage is where most of the published model-error reduction came from (up to 2.5 times on Kinect data).
- The frame-to-frame versus frame-to-model conflict probably reflects error feedback in a fused model versus noise in a single frame. A practical hybrid: track frame-to-model, but only fuse frames that pass the quality gate (section 8) and cap W so a bad fusion can be overwritten.
- The dense 2 mm SDF-2-SDF numbers came with the object masked and a 2 mm band, so they set the accuracy target for 5 to 40 cm objects with Kinect-class noise: about 1 to 2.5 mm mean error after refinement.

### Gaps

- The value of alpha (gradient-descent step) in the refinement is not given in the papers read.
- No accuracy numbers were found for 3D-printed objects scanned with an Orbbec Astra or Astra Pro.

## 4. Photometric or colour terms with SDF tracking

### Takeaway

Adding colour to SDF tracking (Bylow 2014) rescues planar but textured scenes dramatically and helps several TUM sequences slightly, but it makes fast-motion sequences worse as the weight grows, and the best weight differs per sequence. DVO's bivariate t-distribution balances depth and intensity automatically and found the combined term best when a scene has only structure or only texture, but slightly worse than RGB-only when it has both. A separate, unsynchronised colour camera like the Astra Pro's adds a timing and extrinsic error that hurt colour terms on small objects in Slavcheva's tests.

### Cited Findings

- Bylow ICPR 2014 (thesis chapter 4): model colour `C(x)` stored in the voxel grid; residual vector `r_ij = (phi(g(omega, t, x_ij)), sqrt(alpha) psi(g(omega, t, x_ij)))^T` with `psi = ||C(R x_ij + t) - I_c(i, j)||`; total `E = sum phi^2 + alpha psi^2`, minimised with Gauss-Newton. The colour image is assumed registered to depth. [Bylow thesis 2018](https://lucris.lub.lu.se/ws/portalfiles/portal/40457796/Erik_Bylow_inkl_omslag.pdf); [Bylow ICPR 2014 record](https://lup.lub.lu.se/record/7972405)
- ATE RMSE (m) versus alpha (0, 0.1, 0.2, 0.3, 0.4, 0.5): fr1/teddy 0.072, 0.067, 0.064, 0.061, 0.059, 0.058; fr3/str_notex_far 0.034, 0.034, 0.035, 0.036, 0.036, 0.037; fr3/nostr_tex_far 1.36, 0.042, 0.041, 0.031, 0.031, 0.030; fr1/desk 0.035, 0.036, 0.036, 0.037, 0.037, 0.038; fr1/desk2 0.055, 0.064, 0.079, 0.105, 0.117, 0.130; fr1/360 0.131, 0.131, 0.129, 0.147, 0.138, 0.200; fr3/office_household 0.035, 0.032, 0.027, 0.025, 0.024, 0.024; fr1/plant 0.044, 0.042, 0.044, 0.047, 0.048, 0.050; fr1/rpy 0.045, 0.041, 0.039, 0.038, 0.037, 0.037. At alpha 0.9 to 1.0, fr1/teddy jumps to 0.248 and fr1/360 to 0.737. "At the moment the weight has to be set manually." 11 to 12 Hz at 512^3 on a GTX 770. [Bylow thesis 2018](https://lucris.lub.lu.se/ws/portalfiles/portal/40457796/Erik_Bylow_inkl_omslag.pdf)
- Adding SURF feature correspondences `mu sum ||R x_l + t - y_l||^2` (alpha 0.4, mu 0.75 or 3.0) improved robustness on near-planar, low-texture recordings but did not improve TUM accuracy for most sequences; it dropped the rate to 4 to 5 Hz. [Bylow thesis 2018](https://lucris.lub.lu.se/ws/portalfiles/portal/40457796/Erik_Bylow_inkl_omslag.pdf)
- DVO joint term: `r = (r_I, r_Z)`, bivariate t-distribution `p_t(0, Sigma, nu)`, weights `w_i = (nu + 1)/(nu + r_i^T Sigma^-1 r_i)`, normal equations `sum w_i J_i^T Sigma^-1 J_i delta xi = -sum w_i J_i^T Sigma^-1 r_i`; Sigma and w re-estimated each iteration by EM, so the depth/intensity balance is automatic; the inverse of the 6x6 matrix is the pose covariance. [Kerl IROS 2013](https://cvg.cit.tum.de/_media/spezial/bib/kerl13iros.pdf)
- DVO ablation (RPE m/s, RGB / depth / both): texture only, near 0.0591 / 0.2438 / 0.0275; texture only, far 0.1620 / 0.2870 / 0.0730; structure only, near 0.1962 / 0.0481 / 0.0207; structure only, far 0.1021 / 0.0840 / 0.0388; structure and texture, near 0.0176 / 0.0677 / 0.0407; far 0.0170 / 0.0855 / 0.0390. "The depth term also helps to stabilize the estimate in case of sudden intensity changes due to auto-exposure." [Kerl IROS 2013](https://cvg.cit.tum.de/_media/spezial/bib/kerl13iros.pdf)
- InfiniTAM's combined tracker normalises the depth and RGB Hessians, gradients and costs by their own valid-point counts, then adds the RGB gradient times colourWeight and the RGB Hessian times colourWeight squared; RGB residuals use Tukey with a per-level colour threshold and the same depth weight. [InfiniTAM ITMExtendedTracker.cpp](https://github.com/victorprad/InfiniTAM/blob/master/InfiniTAM/ITMLib/Trackers/Interface/ITMExtendedTracker.cpp); [InfiniTAM ITMExtendedTracker_Shared.h](https://github.com/victorprad/InfiniTAM/blob/master/InfiniTAM/ITMLib/Trackers/Shared/ITMExtendedTracker_Shared.h)
- SDF-2-SDF colour: "Color helps on richly textured objects, like leopard and tank", but on handheld Kenny the angular error "increases with the texture one. We suppose this is due to depth-to-color camera calibration, which can lead to a significant offset on a small object like this." [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- Timing: "The Kinect provides the color and depth images in an un-synchronized way", so TUM pairs them with `associate.py` (default maximum difference 0.02, units not stated on the page). [TUM tools](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/tools) The Astra Pro case (separate UVC colour, arrival-time pairing, reported lag) is in the earlier notes.

### Inferences

- Bylow's colour residual has the same Jacobian structure as the geometry term when the colour pixel is fixed by the current depth pixel: per channel (or for luminance only) `r_c = C(x_w) - I(pi_c(T_cd x_c))`, `J_c = grad C(x_w)^T [I | -[x_w]x]`. Because the fused colour is smeared along rays inside the band, `grad C` is mostly tangential to the surface, which is exactly the direction depth cannot constrain on planes and surfaces of revolution. Use luminance only to cut cost by three.
- With the Astra Pro, the colour sample must go through the depth-to-colour extrinsic `T_cd` and the colour intrinsics, and the depth pose should be interpolated to the colour timestamp (`T(t_c)` by SE(3) interpolation between neighbouring depth poses). A constant offset can be estimated offline by sweeping the offset and minimising the photometric residual on a recorded scan.
- Scale normalisation: whiten both terms (`r_d / sigma_z`, `r_I / sigma_I` with `sigma_I` from a robust per-frame estimate such as the DVO t-distribution recursion), then multiply the colour block by a fixed `lambda_c`. Start with lambda_c in 0.05 to 0.2, the range where Bylow's alpha table and SDF-2-SDF's weights rarely hurt, and keep it off until `T_cd` and the time offset are measured. Enable it automatically only when the geometric Hessian test (section 8) shows a weak direction.
- Colour hurts when: motion is fast (fr1/desk2 got monotonically worse with alpha), calibration or sync is off (Kenny), auto-exposure changes (DVO), or the texture model in the volume is blurred. Lock exposure and white balance on the UVC camera during a scan.

### Gaps

- The scale of colour values in Bylow's alpha table (0 to 1 or 0 to 255) is not stated, so alpha cannot be transferred directly.
- No measurement of the Astra Pro colour-to-depth latency exists in public sources (also noted earlier); it must be measured on the owner's unit.

## 5. Fusion details: TSDF update, distance choice, truncation, maximum weight, noise-model weights, space carving and colour

### Takeaway

Fuse raw (not bilateral-filtered) depth with the Curless and Levoy weighted running average, a projective distance along the optical axis (KinectFusion found no real difference from ray distance), a truncation tied to sensor noise (Nguyen: 3 sigma_z, up to 6 sigma_z to absorb tracking error), a weight cap for a moving average (32 to 255 in shipped systems), and weights that fall with depth and grazing angle. Nguyen et al. give the exact Kinect v1 noise model; no comparable Astra or Astra Pro model was found.

### Cited Findings

#### Update and distance

- KinectFusion projective TSDF: `F_Rk(p) = Psi(lambda^-1 ||t - p|| - R_k(x))`, `lambda = ||K^-1 x||`, `x = floor(pi(K T^-1 p))` (nearest-neighbour depth lookup "to prevent smearing of measurements at depth discontinuities"), `Psi(eta) = min(1, eta/mu) sgn(eta)` if `eta >= -mu`, else null (no update). "We found no considerable difference in using SDF values computed using distances along the ray or along the optical axis." Running average `F_k = (W_{k-1} F_{k-1} + W_Rk F_Rk)/(W_{k-1} + W_Rk)`, `W_k = min(W_{k-1} + W_Rk, W_eta)`; `W_Rk ∝ cos(theta)/R_k(x)`, but "simply letting W_Rk(p) = 1 ... provides good results". Raw depth is fused because filtering "removes desired high frequency structure". 16 bits per component; "as few as 6 bits are required for the SDF value". [Newcombe 2011](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ismar2011.pdf)
- Bylow fuses with weight functions of section 1 and finds point-to-point (depth difference) better than point-to-plane for tracking. [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf)
- Canelhas fusion code: requires the projected pixel and its left and upper neighbours to be valid; updates every voxel with `eta = z_pixel - z_voxel >= Dmin`; `D = min(eta, Dmax)`; weight about 1; `W <- min(W + w, Wmax)` with Wmax 64. Free space up to the sensor is therefore overwritten with Dmax on every frame (implicit space carving). [sdf_tracker-LS](https://github.com/dcanelhas/sdf_tracker-LS/blob/master/src/sdf_tracker.cpp)

#### Truncation and maximum weight values in shipped systems

- VoxelHashing: truncation `0.02 + 0.01 z` m; weight per sample 10; maximum weight 255; voxel 4 mm; depth 0.5 to 5.0 m. [VoxelHashing params](https://github.com/niessner/VoxelHashing/blob/master/DepthSensingCUDA/zParametersDefault.txt)
- PCL KinFu default truncation 0.03 m. [PCL kinfu.cpp](https://github.com/PointCloudLibrary/pcl/blob/master/gpu/kinfu/src/kinfu.cpp) InfiniTAM (mu 0.02 m, maxW 100), OpenCV kinfu (7 voxels, about 0.04 m, max weight 64) and ReconstructMe (20 mm, max weight 32) are in the earlier notes.
- CHISEL: dynamic truncation `T(z) = beta sigma_z` from a Nguyen-style model, constant weight `alpha_tau(u) = 1/(2 tau)` ("poorer surface reconstruction quality in areas of high noise than methods which more closely approximate the hit probability"). [CHISEL](https://www.roboticsproceedings.org/rss11/p40.pdf)
- SDF-2-SDF objects: delta 2 mm normalisation with 2 mm voxels; SDF-TAR: delta = voxel, eta = 2 voxels; binary weights. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf); [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)

#### Nguyen, Izadi and Lovell 2012 (Kinect v1), exact formulas

- Lateral: `sigma_L(theta)[px] = 0.8 + 0.035 theta/(pi/2 - theta)` (theta in radians, 0.035 "found manually"); `sigma_L[m] = sigma_L[px] z p_x / f_x`; the fitted line in the figure is `sigma_L ≈ 0.815 z / f_x` with f_x = 585 px. [Nguyen 2012](https://users.cecs.anu.edu.au/~nguyen/papers/conferences/Nguyen2012-ModelingKinectSensorNoise.pdf)
- Axial: `sigma_z(z, theta) = 0.0012 + 0.0019 (z - 0.4)^2` (m) for 10 deg <= theta <= 60 deg; with the angle term `sigma_z(z, theta) = 0.0012 + 0.0019 (z - 0.4)^2 + (0.0001 / sqrt(z)) theta^2/(pi/2 - theta)^2`; "The coefficient of z^(-1/2) is found manually." Measured for z between 0.75 m and 2.5 m. [Nguyen 2012](https://users.cecs.anu.edu.au/~nguyen/papers/conferences/Nguyen2012-ModelingKinectSensorNoise.pdf)
- Filtering: 3x3 kernel with weights `exp(-du^2/(2 sigma_L^2) - dz^2/(2 sigma_z^2))` evaluated at theta_mean = 30 deg, zero weight if dz exceeds a threshold. ICP: only points with normal angle below 70 deg, weight `w_i = sigma_z(z_min, 0)/sigma_z`. [Nguyen 2012](https://users.cecs.anu.edu.au/~nguyen/papers/conferences/Nguyen2012-ModelingKinectSensorNoise.pdf)
- Fusion: truncation mu = 3 sigma_z, and "a truncation length of 6 sigma_z enables us to accommodate additional noise due to camera tracking error", adjustable from 6 down to 3 sigma_z as ICP residual falls. TSDF value `sgn(sdf) sqrt(1 - exp(-(2/pi) sdf^2/sigma_z^2))` (a Gaussian-CDF-shaped approximation in [-1, 1]); update only if `sdf > -6 sigma_z` and `dz < 3 sigma_z`; each of the 3x3 neighbouring pixels contributes with weight `w_k = (sigma_z(z_min, 0)/sigma_z) (z_min^2/D(p_k)^2) exp(-du^2/(2 sigma_L^2) - dz^2/(2 sigma_z^2))`, pixels above an angle threshold skipped; `W <- min(max_weight, W + w_k)`. [Nguyen 2012](https://users.cecs.anu.edu.au/~nguyen/papers/conferences/Nguyen2012-ModelingKinectSensorNoise.pdf)

#### Space carving and colour

- CHISEL space carving: for each ray, voxels in the region `[tau + eps, z]` in front of the hit (outside the truncation band) that store a non-positive SDF are reset to undefined with weight 0; it "dramatically improves the surface reconstruction in areas of very high noise (especially around the edges of objects)" and removes moving objects and some localisation inconsistencies. [CHISEL](https://www.roboticsproceedings.org/rss11/p40.pdf)
- Colour fusion: Bylow updates RGB as a running average only for voxels with `|d| < eps`, with weight `w_c = w cos(theta)`, theta between the ray and the principal axis; colour is read at mesh vertices by trilinear interpolation. [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf) SDF-2-SDF uses colour weight `omega x cos(viewing angle)`. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)

#### Astra and Astra Pro

- Orbbec Astra S has a published metrological qualification chapter and was included in Halmetschlager-Funek et al.'s ten-camera evaluation (bias, precision, lateral noise), but the numbers could not be retrieved. [Astra S chapter](https://sindex.sdl.edu.sa/esploro/outputs/bookChapter/Metrological-Qualification-of-the-Orbbec-Astra/9944108708331); [Halmetschlager-Funek 2019 supplement page](https://www.acin.tuwien.ac.at/?p=8369)
- iPhone LiDAR via Stray Scanner provides depth confidence levels 0, 1 and 2, "Higher is more confident." [StrayVisualizer](https://github.com/kekeblom/StrayVisualizer)

### Inferences

- Nguyen's model evaluated at MONOCLE's range (Kinect v1 numbers, to be re-fitted for the Astra Pro): sigma_z at 0.6, 0.8, 1.0, 1.2 m is about 1.28, 1.50, 1.88, 2.42 mm for theta up to 60 deg. The angle term at z = 0.8 m adds 0.45 mm at 60 deg, 1.37 mm at 70 deg and 7.2 mm at 80 deg, which justifies Nguyen's 70 deg cut. Astra depth FOV 58.4 x 45.5 deg gives f_x about 572 px at 640x480, so the lateral noise at 0.8 m is about 0.8 x 0.8 / 572 = 1.1 mm and one pixel spans 1.05 mm at 0.6 m and 1.75 mm at 1.0 m.
- Per-sample fusion weight (Nguyen-style, for a pixel with depth z and normal angle theta): `w = (sigma_z(z_min, 0)/sigma_z(z, theta))^2 * [theta < 70 deg]`, optionally times the 3x3 lateral kernel. Nguyen used the unsquared ratio plus a `z_min^2/z^2` footprint term; the squared ratio is the maximum-likelihood inverse variance. This is a choice to validate on data. For LiDAR replay, map Stray confidence {0, 1, 2} to weights {0, 0.25, 1} (a guess to tune).
- Truncation for the fine (meshing) volume: `mu = max(4 voxels, 3 sigma_z(z_far))`, about 6 to 8 mm for 1.5 to 2 mm voxels at up to 1 m; asymmetric negative side `mu_minus = min(mu, object half-thickness)`, as Canelhas recommends. Use the projective depth difference (point-to-point) and nearest-neighbour depth lookup.
- Weight cap: W_max 64 to 128 during live capture so early, poorly tracked frames can be overwritten (moving average); no cap for offline re-integration with refined poses.
- Space carving: adopt CHISEL's rule (reset to W = 0 any voxel with D <= 0 that a ray passes through more than `mu_plus + eps` in front of its hit). For turntable scans this also clears hands and background that leaked into the band. Do not carve with rays from frames that failed the quality gate.
- Colour: fuse only within `|d| < mu_minus`, weight `w * cos(theta_ray)`, from the colour pixel `pi_c(T_cd x)`, not the depth pixel; with an unsynced Astra Pro, fuse colour at the time-interpolated pose.

### Gaps

- No noise model (axial or lateral, against depth and angle) for the Orbbec Astra or Astra Pro was found in accessible sources; the owner's unit needs a Nguyen-style plane measurement at 0.6, 0.8 and 1.0 m.
- Werner, Al-Hamadi and Werner (ICIAR 2014) studied voxel size against reconstruction accuracy, but the full text was not accessible. [Werner ICIAR 2014](https://link.springer.com/doi/10.1007/978-3-319-11755-3_40)
- Nguyen's model was fitted from 0.75 m upward; the 0.6 m end is an extrapolation.

## 6. Preprocessing: bilateral filter, pyramid rules, flying pixels

### Takeaway

KinectFusion bilateral-filters depth for tracking only, then builds a 3-level pyramid by block averaging at half resolution, using only neighbours within 3 sigma_r of the centre pixel. Shipped parameters are room-scale (PCL: sigma_space 4.5 px, sigma_color 30 mm, 13x13 window), far coarser in range than the 1.3 to 1.9 mm noise at MONOCLE's 0.6 to 1.0 m; a depth-dependent range sigma is the evident improvement. Flying pixels are handled by discontinuity masks and nearest-neighbour lookup rather than by any one standard filter.

### Cited Findings

- KinectFusion: bilateral `D_k(u) = 1/W_p sum_q N_sigma_s(||u - q||) N_sigma_r(||R_k(u) - R_k(q)||) R_k(q)`; pyramid L = 3, each level "by block averaging followed by sub-sampling to half the resolution. Depth values are used in the average only if they are within 3 sigma_r of the central pixel to ensure smoothing does not occur over depth boundaries." The paper does not state sigma values. [Newcombe 2011](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ismar2011.pdf)
- PCL KinFu: `sigma_color = 30` mm, `sigma_space = 4.5` px, radius R = 6 (13x13 window; the comment says `sigma_space * 1.5`); invalid (zero) pixels are not skipped explicitly but get negligible range weight. Pyramid down: 5x5 window at twice the coordinates, either plain average or Gaussian weights {0.375, 0.25, 0.0625} per axis, using only pixels with `|val - center| < 3 sigma_color` (90 mm); a zero centre stays near zero. Depth beyond a maximum is set to zero for ICP. [PCL bilateral_pyrdown.cu](https://github.com/PointCloudLibrary/pcl/blob/master/gpu/kinfu/src/cuda/bilateral_pyrdown.cu); [PCL kinfu.cpp](https://github.com/PointCloudLibrary/pcl/blob/master/gpu/kinfu/src/kinfu.cpp)
- VoxelHashing: bilateral sigma_D 2.0 px, sigma_R 0.1 m; depth discontinuity thresholds `0.012 + 0.001 z` m (rendering) and `0.012 + 0.01 z` m (remapping). [VoxelHashing params](https://github.com/niessner/VoxelHashing/blob/master/DepthSensingCUDA/zParametersDefault.txt)
- OpenCV kinfu (0.04 m, 4.5 px, kernel 7) and ReconstructMe (half kernel 3, sigma pixel 9, sigma depth 30 mm) are in the earlier notes.
- Nguyen: noise-model 3x3 bilateral (section 5) and a 70 deg normal-angle cut for tracking points. [Nguyen 2012](https://users.cecs.anu.edu.au/~nguyen/papers/conferences/Nguyen2012-ModelingKinectSensorNoise.pdf)
- SDF-TAR masks depth beyond 2 m ("the sensor error increases quadratically with distance") and pixels near depth edges ("RGB-D cameras are inaccurate near depth discontinuities") before anything else. [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- SDF-2-SDF optionally denoises by anisotropic diffusion or bilateral filtering and masks the object first. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)

### Inferences

Proposed preprocessing (per frame, all on GPU, CPU reference identical):

1. Range clip to `[0.5, z_max]` m (Astra minimum about 0.6 m; z_max set by the object box), and in turntable mode a cylinder mask (section 7).
2. Flying-pixel and edge mask on raw depth: invalidate u if any 4-neighbour n has `|z_u - z_n| > tau_e(z_u)` with `tau_e(z) = max(6 sigma_z(z), 0.01 z)` (about 9 to 10 mm at 0.8 m; VoxelHashing's remapping rule gives 20 mm there), then erode the valid mask by 1 px. Use this mask for both tracking and fusion; it removes mixed pixels that a 30 mm bilateral would smear.
3. Bilateral for tracking only: 7x7 window (radius 3), sigma_s = 1.5 px, `sigma_r(z) = 3 sigma_z(z_center)` (about 4.5 mm at 0.8 m), skip invalid neighbours explicitly, leave invalid centres invalid. Fuse raw depth (KinectFusion).
4. Pyramid: 2x2 block average of valid pixels whose depth is within `3 sigma_r(z)` of the top-left (or median) pixel; the output is invalid if fewer than 2 of 4 contribute. Recompute the intrinsics per level as `f/2^l`, `(c + 0.5)/2^l - 0.5`.
5. Normals (for gating and the 70 deg angle cut) from central differences on the filtered level-0 depth; skip if any tap is invalid.

### Gaps

- No published study comparing bilateral parameter choices for structured-light depth at under 1 m was found; the numbers above are scaled from the noise model and should be tuned on recorded Astra Pro data.

## 7. Turntable 1-DOF tracking

### Takeaway

With the camera fixed and the object on a turntable, the pose reduces to one angle about a calibrated axis (direction a, point q). The Jacobian of the SDF residual with respect to that angle is a scalar triple product, `J_theta = -grad D . (a x (x_o - q))`, so the solve is a 1x1 Gauss-Newton step. Published turntable calibration uses a checkerboard on the platter and the model `p' = R(p - q) + q`, with sub-millimetre to 1.7 mm errors on structured-light scanners; KinectFusion and ReconstructMe handled the static background by placing the volume to cover only the rotating region.

### Cited Findings

- Rotation about an axis through a point: `p' = R_omega(theta)(p - q) + q` (unit axis omega through q), written as a rigid transform with translation `(I - R_omega(theta)) q`. [Two-axis turntable calibration, Sensors 2020](https://pmc.ncbi.nlm.nih.gov/articles/PMC7764672)
- Calibration methods summarised there: checkerboard corners at several angles with circle and plane fitting (the "circles method", mean errors 1.6956, 0.8038 and 0.5283 mm over three sets), known spheres, cuboids, cylinders, planar specimens; their own nonlinear least squares over N poses and 54 corners, with motor-step angles, gave under 1 mm absolute error (mean 0.34 to 0.36 mm reprojection-based), on a stereo structured-light scanner, not a consumer depth camera. [Two-axis turntable calibration, Sensors 2020](https://pmc.ncbi.nlm.nih.gov/articles/PMC7764672)
- Another turntable method takes the axis direction as the platter normal and estimates only the 2D axis point in the chessboard plane by alternating homography and linear axis steps (20 to 30 iterations), with no numeric accuracy given. [Turntable ground truth, VISAPP 2016](https://scitepress.org/PublishedPapers/2016/57194/pdf/index.html)
- KinectFusion's turntable run set the volume "to span solely the region of the rotating scene", equivalent to a camera on a circular path; frame-to-model closed the loop. [Newcombe 2011](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ismar2011.pdf)
- SDF-2-SDF turntable sequences: Kinect v1 poses from a marker board below the object; their object-only SDF-2-SDF tracking had average relative angular error as low as 0.19 deg (teddy). [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf); [Slavcheva IJCV 2018](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2017ijcv/slavcheva2017ijcv.pdf)
- A motion prior enters the normal equations as `(J^T W J + Sigma^-1) delta xi = -J^T W r + Sigma^-1 (xi_{t-1} - xi(k))` in DVO. [Kerl ICRA 2013](https://cvg.cit.tum.de/_media/spezial/bib/kerl13icra.pdf)
- Ren et al. note rotational ambiguity of near-symmetric objects about their long axis as a failure mode of SDF tracking. [Ren et al. 2017](https://pmc.ncbi.nlm.nih.gov/articles/PMC6979537/)

### Inferences

**Model.** Fix the volume to the object (turntable frame). Let `T_tc` be the constant camera-to-turntable transform at angle 0 (from calibration). A camera point maps to the object frame as `x_o(theta) = R_a(-theta)(T_tc x_c - q) + q`, with `R_a` the rotation by theta about unit axis a (Rodrigues). In twist form the motion is the screw `(omega, v) = (a, -a x q)` (pure rotation, zero pitch), i.e. `xi = theta (-a x q, a)` in (translation, rotation) order, consistent with `t = (I - R) q` above.

**Jacobian.** `d x_o / d theta = -a x (x_o - q)`, so `J_theta = -grad D(x_o) . (a x (x_o - q))`, which by the scalar triple product equals `(x_o - q) . (a x grad D)` and `a . (grad D x (x_o - q))`. Gauss-Newton or LM step with a Gaussian prior on the angle: `delta theta = -(sum w J_theta r + (theta - theta_pred)/sigma_pred^2) / (sum w J_theta^2 + lambda + 1/sigma_pred^2)`, where `theta_pred = theta_{k-1} + omega_est dt` (or the stepper's commanded angle for the Ciclop). This is the 1-DOF case of DVO's prior term. Iterate 5 to 10 times, coarse to fine as in section 1.

**Observability.** Points on the platter top (grad D parallel to a) and on any surface of revolution about the axis have `J_theta = 0`. They are harmless (no bias) but give no information, so a vase or bottle is unobservable from geometry. Use `H_theta = sum w J_theta^2 / n_valid` as the quality signal: if it is below a threshold, fall back to the commanded or predicted angle and enable the colour term.

**Axis calibration options, in order of preference for MONOCLE.**

1. From the scan itself: run 6-DOF SDF tracking on the first 20 to 40 deg, or on a stop-and-go set; for each relative pose `(R_k, t_k)` of the object: `a_k = log(R_k)/|log(R_k)|`, average to a (sign-consistent); solve the stacked least-squares system `(I - R_k) q = t_k` for q (rank 2 per pose, null along a; add `a . q = a . q_0` with q_0 the platter centre, or take the minimum-norm solution).
2. Platter plane: RANSAC plane on the empty platter gives a (normal) and, from a circle fit to the platter rim or a marker tracked over a revolution, q.
3. Checkerboard or ChArUco on the platter imaged at several commanded angles (the published approach), which also gives the angle scale of the stepper.

**Background handling.** Mask depth to the cylinder `||(x_t - q) - ((x_t - q) . a) a|| < r_cyl` and `h_platter + 2 mm < (x_t - q) . a < h_max` in the turntable frame before tracking and fusion; static background contradicts the object's motion and must not enter either. Cut 2 to 3 mm above the platter to avoid fusing the platter into the object (it carries no angle information anyway).

**Wobble.** After the 1-DOF solve, an optional 6-DOF refinement with a strong prior to the 1-DOF pose absorbs platter wobble and axis error; gate it on the 6x6 Hessian test.

### Gaps

- No published RGB-D (Kinect-class) turntable system with a 1-DOF SDF or ICP tracker and accuracy numbers was found; Structure SDK's turntable mode and Skanect's remain undocumented (as in the earlier notes).
- No published accuracy for axis calibration from a consumer depth camera was found; the sub-millimetre figures are for a stereo structured-light scanner.

## 8. Tracking-quality gating and relocalisation

### Takeaway

Shipped systems gate on four kinds of signal: the conditioning of the 6x6 normal matrix (determinant, null space, covariance diagonal, entropy), the residual, the inlier fraction, and the size of the pose change. InfiniTAM combines four of these in an SVM and only fuses frames classed GOOD; ElasticFusion declares lost after more than 10 bad frames; PCL KinFu resets on a near-zero determinant. None of the SDF tracking papers (Bylow, Canelhas, Slavcheva) publish a gate.

### Cited Findings

- KinectFusion: null-space check of the normal system plus a threshold on the incremental transform magnitude; failure puts the system in relocalisation, which was interactive (the user re-aligns with the last known pose). Thresholds not given. [Newcombe 2011](https://www.microsoft.com/en-us/research/wp-content/uploads/2016/02/ismar2011.pdf)
- PCL KinFu: `if (|det(A)| < 1e-15 or isnan(det)) reset()`; integrate only if `(rnorm + tnorm)/2 >= integration_metric_threshold` (rnorm is the rotation angle of `R_curr^-1 R_prev`, alpha = 1, default threshold 0, so integrate always); ICP iterations {10, 5, 4}, correspondence gates 0.10 m and sin(20 deg). [PCL kinfu.cpp](https://github.com/PointCloudLibrary/pcl/blob/master/gpu/kinfu/src/kinfu.cpp)
- InfiniTAM v3: features `log det(H n/N_total)`, `log det(H n/N_valid)`, `sqrt((n f + (N_valid - n) spaceThresh_0)/N_valid)` (residual with outliers charged the coarse outlier distance), and inlier fraction `n/N_valid`; normalised by fixed means (-34.947, -33.138, 0.19595, 0.61103) and standard deviations (68.165, 60.661, 0.0034307, 0.040260), mapped and fed to a linear SVM; GOOD if score > 0, POOR if > -10, else FAILED; fewer than 100 valid points means no update. [InfiniTAM ITMExtendedTracker.cpp](https://github.com/victorprad/InfiniTAM/blob/master/InfiniTAM/ITMLib/Trackers/Interface/ITMExtendedTracker.cpp)
- InfiniTAM fusion policy: fuse only if GOOD (or during the first 50 frames before tracking is initialised) and the relocalisation counter is zero; on FAILED with relocalisation enabled, take the nearest fern keyframe pose, re-track, and set the counter to 10, decremented per GOOD frame; POOR frames update visibility but are not fused. Fern relocaliser constructed with (0.2, 500, 4). [InfiniTAM ITMBasicEngine.tpp](https://github.com/victorprad/InfiniTAM/blob/master/InfiniTAM/ITMLib/Core/ITMBasicEngine.tpp)
- ElasticFusion: `trackingOk = lastICPError < 1e-4` and every diagonal entry of the pose covariance at most 1e-4; with relocalisation on, more than 10 consecutive bad frames sets lost; loop closures accepted only with more than 35000 inliers, error below 5e-5 and covariance diagonal below 1e-5; fern threshold 0.3095. [ElasticFusion.cpp](https://github.com/mp3guy/ElasticFusion/blob/master/Core/ElasticFusion.cpp); [ElasticFusion.h](https://github.com/mp3guy/ElasticFusion/blob/master/Core/ElasticFusion.h)
- DVO SLAM: pose covariance `Sigma_xi = A^-1`; entropy `H(xi) ∝ ln |Sigma_xi|`; ratio `alpha = H(xi_{k:k+j}) / H(xi_{k:k+1})` to the first frame after the keyframe; a new keyframe when alpha drops below a threshold (the figure marks 0.9); the same test validates loop closures. [Kerl IROS 2013](https://cvg.cit.tum.de/_media/spezial/bib/kerl13iros.pdf)
- OpenCV rgbd odometry rejects a result if translation exceeds 0.15 m or rotation 15 deg (defaults), with depth-difference gate 0.07 m. [OpenCV odometry.cpp](https://github.com/opencv/opencv_contrib/blob/4.x/modules/rgbd/src/odometry.cpp); [OpenCV depth.hpp](https://github.com/opencv/opencv_contrib/blob/4.x/modules/rgbd/include/opencv2/rgbd/depth.hpp)
- Canelhas names the failure condition (H close to singular) but no test. [Canelhas 2013](https://mro.oru.se/wp-content/material/pdf/644377.pdf)

### Inferences

Proposed per-frame gate (all quantities from the finest level after convergence; thresholds are starting values to tune on TUM, ETH3D and recorded Astra Pro scans):

- Inlier fraction `f_in = n_valid / n_depth_in_box`. GOOD if >= 0.5; FAILED if < 0.25. (ReconstructMe's relocalisation minimum is 0.4, from the earlier notes.)
- Normalised robust residual `rho_bar = sqrt(sum w r^2 / sum w) / sigma_z(z_median)`. GOOD if <= 2; FAILED if > 4.
- Conditioning: scale the rotation columns of J by the object radius r_obj (so all six columns are in metres), form `H_s / n_valid`, and test its smallest eigenvalue (a 6x6 symmetric eigen-solve on the CPU per frame is cheap). With unit-norm gradients a well-constrained object gives eigenvalues of order 0.1 to 1 (inference); flag POOR below about 0.01, and report the weakest eigenvector so the UI can say "slides along" or "spins about".
- Pose jump against a constant-velocity prediction: POOR above 1 cm or 2 deg per frame at 30 fps for object scans; FAILED above OpenCV's 0.15 m or 15 deg.
- LM health: FAILED if the cost did not decrease on the last accepted step at level 0, or the level hit its iteration cap with steps still above 10 x minstep.
- Policy (InfiniTAM-like): fuse only GOOD frames; keep tracking through POOR; after more than 10 consecutive FAILED frames (ElasticFusion) declare lost; after relocalising require 10 GOOD frames before fusing again (InfiniTAM). Every frame is kept on disk regardless, for offline re-integration.
- Relocalisation for objects: store a keyframe (80x60 depth thumbnail plus pose) every 10 deg of object-relative rotation or 5 cm of translation; when lost, evaluate the coarse-level SDF cost of the current frame at each keyframe pose and at the last good pose rotated by plus and minus 15 and 30 deg about the object centre, run full tracking from the best few, and accept if GOOD. This is a cheaper, volume-native stand-in for InfiniTAM's and ElasticFusion's ferns.

### Gaps

- No SDF-tracking-specific gating thresholds are published; the InfiniTAM SVM was trained for its own ICP residuals and is not directly reusable.
- The units of ElasticFusion's lastICPError were not traced through its RGBDOdometry code.

## 9. Volume management for 5 to 40 cm objects at 0.6 to 1 m

### Takeaway

For objects up to 40 cm, a dense grid suffices: 256^3 over a 0.4 to 0.5 m box gives 1.6 to 2 mm voxels, matching the sensor's pixel footprint (1 to 1.75 mm at 0.6 to 1 m) and the 2 mm SDF-2-SDF setting ("tracking at a voxel size finer than the sensor resolution is futile"), at 67 MB with f16 storage. Voxel hashing pays off only for room-scale or 512^3-class grids. The volume should be placed from a detected support plane or from the back-projected object mask, and a second coarser volume with a wider band is the cleanest way to give tracking a larger basin without eroding fine detail.

### Cited Findings

- SDF-2-SDF: "As tracking at a voxel size finer than the sensor resolution is futile, we used 2 mm for all tests"; per-frame bounding volume "automatically estimated by back-projection of all depth map pixels" of the masked object, then padded; a 50 cm cube at 2 mm needs 61 MB. [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- Leaves with no thickness defeated SDF inside/outside discrimination; "This effect can be mitigated by a finer voxel size, at the cost of slower processing." [Slavcheva ECCV 2016](https://web.archive.org/web/2020/http://campar.in.tum.de/pub/slavcheva2016eccv/slavcheva2016eccv.pdf)
- Bylow: 256^3 SDF 128 MB and colour 256 MB; data fusion cost scales with the cube of resolution, pose optimisation with image size; a coarse grid with dense blocks allocated only near surfaces was later used for larger scenes. [Bylow 2013](https://www.roboticsproceedings.org/rss09/p35.pdf); [Bylow thesis 2018](https://lucris.lub.lu.se/ws/portalfiles/portal/40457796/Erik_Bylow_inkl_omslag.pdf)
- Canelhas: wider truncation for tracking prevents fine detail; separate representations for tracking and mapping would avoid that. [Canelhas 2013](https://mro.oru.se/wp-content/material/pdf/644377.pdf)
- KinectFusion turntable object volume: 1 m^3 at 512^3 centred 0.8 m from the sensor in Nguyen's object scans. [Nguyen 2012](https://users.cecs.anu.edu.au/~nguyen/papers/conferences/Nguyen2012-ModelingKinectSensorNoise.pdf) Support-plane cube placement (Structure SDK, Skanect) is in the earlier notes.
- Local M1 measurement (repo notes): 128^3 integrate 0.74 ms, raycast 3.29 ms; 256^3 integrate about 4 ms, raycast about 6.7 ms, 134 MB at f32 distance plus f32 weight; `shader-f16` available. (`docs/research/notes/Real time fusion and depth models/local_webgpu_measurements.md`)

### Inferences

- Box sizing: side `L = 1.2 x object extent + 2 mu_plus`, origin at the object centre (good for the Jacobian conditioning and for turntable mode). Voxel `L/256`: 30 cm box gives 1.17 mm, 40 cm 1.56 mm, 50 cm 1.95 mm. For objects under 10 cm use a 128^3 grid over a 12 to 15 cm box (about 1 mm voxels); going below about 1 mm adds cost without information at 0.6 m.
- Placement: RANSAC support plane on the first frames (inliers within 3 sigma_z), box base 2 to 3 mm above the plane for meshing (crop), but include the plane in the tracking volume for handheld scans because it constrains three DOF that a small object may not (as noted in the earlier notes). Lateral position from the centroid of above-plane points inside the view cone.
- Two volumes: fine 256^3 (meshing and level-0 tracking, mu about 6 to 8 mm), coarse 128^3 over the same box (levels 1 and 2 of tracking, mu_plus about 2 cm, mu_minus about 6 mm). The coarse integrate costs about 0.74 ms on the M1 by the local measurement, so both fit easily in a 33 ms frame. This is my inference from Canelhas' remark and Bylow's truncation study, not a published object-scanning design.
- Storage: f16 distance (normalised to [-1, 1]) plus f16 or u16 weight, 4 bytes per voxel: 67 MB at 256^3, plus RGBA8 colour with u8 weight packed in 4 bytes: 67 MB. KinectFusion's 6-bit observation supports f16 being ample.
- Dense versus hashing: dense is simpler, has fixed memory and suits WGSL (no hash table or allocation pass). Hashing only becomes worthwhile above 512^3-equivalent boxes (whole rooms, or furniture-size objects at 1 to 2 mm), which is outside the 5 to 40 cm scope.

### Gaps

- No published object-scanning system using a two-volume (coarse tracking, fine meshing) TSDF was found; it needs to be validated against a single wide-band volume on recorded data.
- The actual SDF tracking cost per iteration on the M1 under WebGPU has not been measured; only integrate and raycast have.
