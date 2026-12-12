# A 3D scanning app from the ground up: design

Written without reading the existing implementation. Research was done on the web in December 2026. Every number carries a source, or is marked as an estimate or a target. Section 15 lists what I could not verify.

Contents

1. Design position in one page
2. Architecture: processes, data flow, the scan bundle
3. The pose-source abstraction
4. Depth preprocessing and noise models
5. Colour and depth: registration and time sync
6. Camera tracking
7. Turntable calibration and the Ciclop
8. Monocular and multi-view depth models
9. Fusion
10. Loop closure and global optimisation
11. Meshing, watertightness, printability, colour
12. Markerless tracking: state of the art and what fits an M1
13. Evaluation
14. Build order
15. Things I am unsure of
16. Sources

---

## 1. Design position in one page

Six decisions shape everything else.

1. **Every mode is a recording.** Live capture, turntable capture and imports all produce the same on-disk _scan bundle_ (frames, timestamps, intrinsics, pose evidence). The offline pipeline only ever reads bundles. Live preview is a second consumer of the same stream, never the source of the final mesh. This makes every mode testable from files, and it makes public datasets first-class inputs.

2. **Poses are evidence, combined in one factor graph.** A device pose, a motor angle, a marker board detection, a network's pose head and an ICP registration are all factors with covariances. Known-pose modes are graphs where the prior factors are tight; markerless is the same graph with only relative factors. One back end, one fusion core.

3. **The object lives in a bounded box.** A hobby scanner reconstructs something that fits in a 0.1 m to 1 m cube. That removes the need for voxel hashing in the live path (a dense 256^3 grid at 1 to 2 mm covers it) and gives a natural gauge: the world frame is the object frame, fixed to the platter or the table.

4. **Two fusion implementations, one specification.** Live: dense TSDF in WebGPU compute shaders, tuned for latency. Offline: sparse TSDF on the CPU in the sidecar at 0.5 to 1 mm, tuned for accuracy. Both implement the same integration equation and are held together by a shared golden test set. Pretending one code path can serve both costs more than it saves.

5. **The watertight step is explicit and separate.** TSDF meshes are open wherever nothing was seen (always the base). Closing is done by screened Poisson plus a planar base cut with a manifold-guaranteeing kernel, then verified by construction.

6. **Markerless tracking is built last and gated by numbers.** Depth-only ICP on an object sitting on a plane is degenerate in three of six degrees of freedom. The fix is a whitened hybrid of geometry, photometry and features with explicit degeneracy detection. It ships only when it meets ATE targets on TUM sequences chosen to expose that failure.

---

## 2. Architecture

### 2.1 Processes

```
+---------------------------- Electron ----------------------------+
|  Renderer (Vue)                                                  |
|   UI, scan wizard, 3D viewport                                   |
|   Worker A: live fusion  (WGSL compute + Rust/WASM tracker)      |
|   Worker B: small models (Depth Anything V2 Small, ONNX/CoreML)  |
|                                                                  |
|  Main process                                                    |
|   window and app lifecycle, sidecar supervisor, job queue,       |
|   file dialogs, settings                                         |
+--------------------^-----------------------^---------------------+
                     | binary WebSocket      | JSON-RPC (control)
                     | (frames, poses)       |
+--------------------v-----------------------v---------------------+
|  Python sidecar                                                  |
|   devices:   OpenNI2 depth, UVC colour, Ciclop serial            |
|   recorder:  writes the scan bundle                              |
|   offline:   preprocessing, pose graph, sparse TSDF, meshing     |
|   models:    DA3 on PyTorch MPS (one heavy job at a time)        |
+------------------------------------------------------------------+
```

Why this split:

- **Devices in the sidecar.** OpenNI2 and the stepper serial port need native code, and the colour and depth streams must be stamped by one monotonic clock in one process to make sync solvable (section 5). The renderer's `getUserMedia` is kept as a fallback for plain webcam modes only.
- **Live fusion in the renderer.** The TSDF volume lives on the GPU that draws the preview, so the raycast image goes to the canvas with no copy. WebGPU on Metal is the only GPU compute available on a Mac without writing Metal directly.
- **Tracker in Rust compiled to WASM (and natively for tests).** Frame-to-model ICP at 320x240 needs about 77k residuals per iteration and about 19 iterations per frame (pyramid 4, 5, 10 as in KinectFusion [1]). That is roughly 1.5 M residual evaluations per frame, a few milliseconds on one core with SIMD (my estimate, not measured). Doing the 6x6 reduction on the GPU would need one buffer readback per iteration, and WebGPU readbacks are asynchronous with about a frame of latency. So: association and reduction on the CPU, against a model vertex and normal map that the GPU raycasts once per frame and reads back once.
- **Offline in Python.** Legacy Open3D (MIT) already has the pieces that work on Apple CPUs: RGB-D odometry, coloured ICP, FPFH and RANSAC or FGR, pose graph optimisation with line processes, `ScalableTSDFVolume`, Poisson. NumPy, SciPy and OpenCV cover the rest. Hot loops that Open3D does not cover (weighted integration with a custom noise model, visual hull carving) go into a small Rust extension via PyO3, sharing source with the WASM tracker.

A caution on WASM threads: `SharedArrayBuffer` needs cross-origin isolation headers (COOP and COEP) in the renderer. Design the tracker to run single-threaded first so that it does not depend on isolation, and treat threads as an optimisation that is tested on the oldest supported macOS.

### 2.2 The scan bundle

A directory, written incrementally and readable while being written.

```
scan/
  manifest.json        mode, device ids, units, software version
  calib.json           K_depth, K_color, distortion, T_color_depth,
                       time offset, depth correction, turntable axis
  frames.jsonl         one line per frame: id, t_depth, t_color,
                       exposure, motor_angle?, device_pose?, marker_pose?
  depth/000123.png     16-bit, millimetres (or 1/10 mm), lossless
  color/000123.jpg     JPEG q95 (or an HEVC stream plus index)
  conf/000123.png      optional (ARKit confidence, model confidence)
  derived/             poses.json per stage, keyframes, TSDF blocks,
                       meshes, reports (all reproducible from above)
```

Importers convert Stray Scanner (HEVC `rgb.mp4`, 256x192 depth in millimetres, confidence 0 to 2, `camera_matrix.csv`, `odometry.csv` [2]), TUM RGB-D, ETH3D and YCB into this layout. After import there is no mode-specific code downstream except the pose factors.

### 2.3 Live data flow

```
sidecar capture --> recorder (lossless, never drops)
        |
        +--> preview channel (drops oldest under backpressure)
                 |
   renderer Worker A:
     depth preprocess (WGSL) --> vertex/normal pyramid
     pose: from frame header (turntable, board, device)
           or tracker (WASM) against last raycast
     integrate into dense TSDF (WGSL)
     raycast (WGSL) --> canvas, and --> 320x240 readback for tracker
```

640x480 16-bit depth at 30 fps is 18 MB/s, which a localhost binary WebSocket handles easily. The preview is allowed to lose frames. The recorder is not.

### 2.4 Offline data flow

```
bundle -> preprocess -> pose factors -> keyframes/fragments
       -> loop edges -> robust pose graph -> re-registration to model
       -> sparse TSDF fusion -> mesh -> Poisson close -> base cut
       -> checks -> colour/texture -> export (STL, 3MF, OBJ, GLB)
```

Each stage writes to `derived/` and can resume. The job queue in the main process holds a single "heavy" token: DA3 inference, fusion and Poisson never overlap. Thread counts default to performance cores minus two and are a user setting, since the machine is shared. MPS memory is capped (`PYTORCH_MPS_HIGH_WATERMARK_RATIO`) and DA3 chunk size is chosen from free memory at job start.

### 2.5 What runs where

| Work                                                                   | Where                                                     | Why                                                  |
| ---------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------- |
| Dense TSDF integrate, raycast, preview mesh                            | WebGPU (WGSL)                                             | Only portable GPU compute; zero-copy to the viewport |
| Depth filters, vertex and normal maps (live)                           | WebGPU                                                    | Per-pixel, trivially parallel                        |
| Frame-to-model tracker, degeneracy analysis                            | Rust (WASM in renderer, native in tests and sidecar)      | Small 6x6 problems, branchy, needs no readback loop  |
| Depth Anything V2 Small                                                | ONNX Runtime / CoreML in a renderer worker                | Small (24.8 M params [3]), interactive preview       |
| DA3, optional heavier models                                           | PyTorch MPS in sidecar                                    | Needs PyTorch; memory must be supervised             |
| Pose graph, global registration, sparse TSDF, Poisson, repair, texture | Python sidecar (Open3D legacy, SciPy, manifold3d, xatlas) | Mature CPU code that works on Apple silicon          |
| Device I/O, recording                                                  | Python sidecar                                            | One clock, native drivers                            |

---

## 3. The pose-source abstraction

### 3.1 Conventions

- World frame W is the **object frame**. In turntable modes it is bolted to the platter (z along the axis, origin where the axis meets the platter). In handheld modes it is the first camera frame, later re-anchored to the support plane (z up, origin under the object centroid).
- A pose is `T_WC` in SE(3), camera to world. Models with no metric scale produce Sim(3) and carry `scale_known = false`.
- "Camera moves" and "object turns" are the same thing in this frame. In object-turns mode the background is static in the camera and therefore moves in W, so it must be masked (cylinder crop, section 7.4).

### 3.2 Interface

```
PoseSource.factors(bundle) -> list of Factor

Factor kinds
  Prior(i, T_WC_i, Sigma_i)                absolute, 6x6 covariance
  Between(i, j, T_ij, Sigma_ij, robust)    relative
  Turntable(i, theta_i, sigma_theta)       ties frame i to axis params
  Gauge(...)                               fixes the free transform
  ScaleHint(s, sigma_s)                    metric anchor for Sim(3)
```

| Source                  | Factors                                                     | Typical covariance                                                              |
| ----------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Dataset ground truth    | Prior, hard                                                 | fixed                                                                           |
| ARKit / Stray Scanner   | Prior per frame, plus Between from consecutive device poses | cm level absolute drift, mm level frame to frame; Between is tighter than Prior |
| Turntable motor         | Turntable(theta), shared axis variables (4 DoF)             | one microstep, about 0.1 degrees (section 7)                                    |
| Marker board (ChArUco)  | Prior per detection                                         | from the PnP Jacobian: `Sigma = (J^T J)^-1 * sigma_px^2`, sigma_px about 0.3    |
| DA3 or other pose heads | Between within a chunk, Sim(3) chunk variables              | loose; AUC@3 of DA3-Base is 15 to 60 [4], so several degrees is common          |
| Markerless tracker      | Between (odometry and loops), robust                        | from the ICP information matrix                                                 |

The graph is solved by the same optimiser in every mode (section 10). Refinement in known-pose modes is bounded by the priors: an ICP edge cannot pull a turntable frame away from its motor angle by more than the angle's sigma allows. That is how "known poses by default" and "refine with the data" coexist.

### 3.3 Turntable parameterisation

Do not optimise 6N numbers when the mechanism has N + 4. With axis transform `A` (platter frame to camera frame, 4 meaningful DoF because rotation about and translation along the axis are gauge) and angle `theta_i`:

```
T_WC_i = Rz(theta_i)^-1 * A^-1        (camera pose in the platter frame)
```

Optional extra variables: a per-frame angle correction with a tight prior, and a first-harmonic wobble term if the platter is not flat.

---

## 4. Depth preprocessing and noise models

### 4.1 Structured light (Astra Pro)

The Astra is a Kinect v1 class projector and IR camera pair. Depth comes from disparity, `z = f b / d`, so disparity noise `sigma_d` maps to

```
sigma_z = (z^2 / (f b)) * sigma_d                               (1)
```

Published models for this sensor class:

- Khoshelham and Elberink [5] for Kinect v1: random error grows quadratically, from a few millimetres at 0.5 m to about 4 cm at 5 m; depth quantisation step about 7 cm at 5 m. The fitted forms are approximately `sigma_z = 1.425e-3 * z^2` and step `= 2.85e-3 * z^2` (metres).
- Nguyen, Izadi and Lovell [6]: axial noise `sigma_z(z) = 0.0012 + 0.0019 (z - 0.4)^2` metres for surface angles below about 60 degrees, rising sharply beyond; lateral noise roughly constant in pixels (`sigma_L ~ 0.8 + 0.035 * theta / (pi/2 - theta)` px). I quote these coefficients from memory of the paper. My searches confirmed the quadratic and linear forms but not the constants, so treat them as starting values.
- Orbbec lists 0.6 to 8 m range, 58.4 x 45.5 degree depth FOV, and about +-3 mm at 1 m for the Astra family [7].

At a 0.6 to 0.8 m working distance (1) gives about 1.3 to 1.5 mm per-pixel sigma. **Fit your own curve**: record a flat wall at 0.5, 0.6, ... 1.5 m and at several tilts, fit a plane per frame, and regress the residual sigma against z and incidence angle. That 15 minute procedure replaces every borrowed constant, and it also exposes the systematic part.

Systematic errors matter more than random ones after fusion, because averaging removes only the random part:

- **Scale bias with distance.** Structured light sensors show a depth-dependent multiplicative error of order 1% that differs per unit. Calibrate `z_true = z * (1 + a + b z)` or a per-pixel multiplier map against a board whose pose comes from the colour or IR image (the approach of CLAMS and of BAD SLAM's depth deformation calibration [8]).
- **Minimum range.** 0.6 m for the Astra Pro. A 15 cm object therefore fills only about 130 px. This caps resolution at roughly `z / f = 0.6 / 570`, about 1 mm per pixel laterally. No algorithm recovers detail below that; say so in the UI.

Preprocessing steps, in order:

1. Invalid and range mask: keep `z_min < z < z_max` (object mode default 0.45 to 1.2 m).
2. Depth undistortion: apply the calibrated multiplier.
3. Discontinuity removal: drop a pixel when any 4-neighbour differs by more than `max(3 sigma_z(z), 0.01 z)`. Structured light smears depth across occlusion edges and these "flying pixels" produce fins in the TSDF.
4. Vertex map `V(u) = z(u) K^-1 [u, v, 1]^T`; normal map from the cross product of central differences on a lightly bilateral-filtered copy (sigma_s 2 to 4 px, sigma_r about 2 sigma_z).
5. Incidence mask: drop pixels where the angle between normal and view ray exceeds 70 to 75 degrees (noise explodes there [6]).
6. Border erosion: shrink the valid mask by 2 px.

Track on the filtered maps. **Fuse the unfiltered depth** (with masks), as KinectFusion does [1]: the TSDF average is a better filter than a bilateral blur, and blurring first rounds off edges permanently.

On a tripod or turntable, replace single frames with a temporal median of 5 to 10 frames per stop. That removes dropouts and reduces random noise by about sqrt(N).

### 4.2 Monocular depth noise is a different animal

Structured light noise is roughly independent per pixel and zero mean. Monocular network error is neither:

- A global affine ambiguity in inverse depth (section 8.1).
- A low-frequency warp left after the best affine fit (whole regions too near or too far by several percent).
- Smooth ramps across depth discontinuities instead of steps.
- Hallucinated relief on printed patterns and labels, and failure on mirrors and glass.

Consequences for the design: the error is correlated across pixels, so averaging many pixels of one frame does not help; it is correlated across similar views, so averaging neighbouring frames helps less than sqrt(N). Only genuinely different viewpoints plus cross-view consistency checks reduce it. Model it as relative noise, `sigma_z ~ c z` with c about 0.02 to 0.05 after alignment (my working number; measure it per model against the Astra), use a wide truncation band, low weights, and strict consistency filtering.

### 4.3 ARKit LiDAR depth

256x192, already filtered by Apple, with a 3-level confidence map [2]. Use confidence 2 only for fusion, confidence 1 for hole filling at low weight. The depth is edge-smoothed like a network output, so apply the same discontinuity removal.

---

## 5. Colour and depth: registration and time sync

### 5.1 Spatial registration

Calibrate once per device with a ChArUco board (OpenCV `aruco`, Apache 2.0 [9]) seen by both the IR stream (projector covered or off, with external IR light) and the colour stream:

- Intrinsics and distortion for each camera (`calibrateCamera`, 20 to 30 views, RMS under 0.3 px).
- Extrinsics `T_CD` (depth to colour) by `stereoCalibrate` with intrinsics fixed.

Map depth into the colour image by forward warping with a z-buffer:

```
X_c = T_CD * ( z * K_d^-1 * [u, v, 1]^T )
u_c = pi( K_c, X_c )
```

Splat to the colour grid, keep the nearest depth per pixel, and reject colour pixels whose warped depth is more than 2 cm in front of their neighbours (occlusion shadows). Geometry stays in the depth camera frame. Colour is sampled per surface point at texturing time, never baked into the depth image, so a colour mistake cannot damage the shape.

### 5.2 Time sync without hardware sync

The Astra Pro's colour is a separate UVC camera. The two streams have independent exposures and clocks. What can be done in software:

1. **Stamp on arrival with one monotonic clock**, in the sidecar. Prefer driver timestamps when available and model them as `t_host = alpha * t_dev + beta` with a slow filter to remove USB jitter.
2. **Calibrate the constant offset delta.** Wave the board in front of the camera for ten seconds. Compute board poses from the depth stream (plane fit plus IR corners, or ICP) and from the colour stream (PnP). Choose delta to minimise

   ```
   sum_k || log( T_color(t_k)^-1 * T_CD * T_depth(t_k + delta) ) ||^2
   ```

   with depth poses interpolated on SE(3): `T(t) = T_i * exp( a * log(T_i^-1 T_{i+1}) )`, `a = (t - t_i) / (t_{i+1} - t_i)`. A coarse grid search in 1 ms steps followed by a parabola fit is enough. Without a board, cross-correlate the angular speed signals of the two streams.

3. **At run time, geometry uses depth timestamps only.** Each colour frame gets its own pose, interpolated at `t_color + delta`.
4. **Gate colour by motion.** The residual misalignment in pixels is about `f * omega * dt`. With f = 570 px, omega = 0.5 rad/s and dt = 16 ms that is 4.6 px, which is visible. Use a colour frame for texture only if `f * omega * |dt| < 1 px`, or if the camera is on a tripod or a stopped turntable. Lock exposure and white balance where the UVC driver allows it.
5. **Let colour map optimisation absorb the rest** (section 11.5): it re-estimates each keyframe's colour camera pose to maximise photo-consistency on the final mesh.

Rolling shutter adds a per-row time offset on the colour camera. I would not model it in the first version; the motion gate removes the frames where it matters.

---

## 6. Camera tracking

This section gives the estimator. Section 12 argues why this one and not a published system.

### 6.1 Geometric term: frame-to-model point-to-plane ICP

Live frame vertices `v_u` (camera frame), model vertices and normals `v^_u, n^_u` raycast from the TSDF at the previous pose (world frame). With `T = T_WC`:

```
r_u(T) = n^_u^T ( T v_u - v^_u )                                 (2)
E_geo(T) = sum_u rho( r_u / sigma_u )
```

Association is projective: transform `v_u` with the current estimate, project into the model view, read `v^, n^` there. Gate on distance (start 5 cm at the coarsest level, 1 cm at the finest for object scale) and on normal angle (30 degrees). KinectFusion's schedule of 3 pyramid levels with 4, 5 and 10 iterations is a good default [1].

Linearise with a left perturbation `T <- exp(xi^) T`, `xi = (omega, nu)`. With `p = T v_u`:

```
J_u = [ (p x n^_u)^T ,  n^_u^T ]          (1 x 6)
H = sum w_u J_u^T J_u ,   g = sum w_u J_u^T r_u ,   xi = -H^-1 g
```

`w_u = rho'(r/sigma) / (r/sigma) / sigma^2` (IRLS). `sigma_u` comes from the sensor model (1), so far points count less. Use Huber at 1.345 sigma during convergence and Tukey (c = 4.685) in the last iterations, or the t-distribution weights of Kerl et al. [10] (nu = 5) with the scale estimated from the residuals.

Frame-to-model beats frame-to-frame because the model is the average of every earlier frame: it has less noise than any single depth image and it does not accumulate drift while the camera stays near already-mapped surface.

### 6.2 Photometric term

With intensity images `I_ref` (a keyframe, with its depth) and `I_cur`:

```
r_u(T) = I_cur( pi( K, T_cur^-1 T_ref X_u ) ) - I_ref(u)          (3)
J_u = grad(I_cur) * d(pi)/dX * d(TX)/d(xi)
```

Keyframe-to-frame, coarse to fine, with an affine brightness model `a I + b` per frame pair because webcams change exposure. This is the direct RGB-D odometry of Steinbruecker and Kerl [10], and the hybrid form is what Open3D's legacy `compute_rgbd_odometry` with `RGBDOdometryJacobianFromHybridTerm` implements (Park et al. [11]). For point clouds the same idea is coloured ICP, `E = (1 - delta) E_C + delta E_G` [11]; Open3D's default geometric weight is 0.968 (from memory of the API default; the tutorial only says it was set empirically).

### 6.3 Feature term

Detect keypoints in keyframes, lift them to 3D with depth, match into the current frame, and add reprojection residuals:

```
r_k(T) = pi( K, T_cur^-1 X_k^W ) - u_k                 (2 residuals each)
```

Features do two jobs: they give a wide convergence basin (PnP with RANSAC initialises tracking after fast motion or loss), and they supply loop closure candidates. Options: ORB (OpenCV, permissive since the patent-free BRIEF variant), or a learned detector. XFeat is Apache 2.0 and is designed for real time on a laptop CPU [12]. SuperPoint's original weights carry a non-commercial licence, so avoid them.

### 6.4 Combining terms: whiten, do not hand-tune

```
E(T) = sum_geo rho(r/sigma_z)^2 + sum_photo rho(r/sigma_I)^2 + sum_feat rho(r/sigma_px)^2
H = H_geo + H_photo + H_feat ,  g likewise
```

Each residual is divided by its own noise scale: `sigma_z` from the depth model, `sigma_I` from the median absolute deviation of photometric residuals in the previous frame (typically 5 to 10 grey levels of 255), `sigma_px` about 1 px. The classic fixed weight (ElasticFusion and Kintinuous use an RGB weight of 0.1 [13]) is what whitening produces for one particular sensor and scene. Whitened residuals adapt: on a blank wall the photometric Hessian is small by itself, and on a textured flat floor it dominates exactly the directions geometry cannot see.

### 6.5 Degeneracy: detect it, never ignore it

Eigen-decompose the whitened geometric Hessian, `H_geo = V diag(lambda) V^T`, after scaling rotation columns by a characteristic length L (the scene radius, about 0.3 m) so that rotation and translation are comparable.

For a single plane with normal n, three eigenvalues vanish: translation along the two in-plane directions and rotation about n. For a plane plus a solid of revolution (a vase on a table) the same three stay weak, because the vase adds nothing about rotation around its own axis and little about in-plane translation when it is small in the image.

Handling, in order of preference:

1. **Fill the weak directions from another term.** With the hybrid Hessian the photometric and feature terms supply them when there is texture on the floor or the object. This is the normal case and needs no special code, only correct whitening.
2. **Stability sampling.** A plane covering 80% of the pixels contributes 80% of the residuals but constrains only 3 DoF. Sample correspondences so that the eigenvalues of `H_geo` are balanced: normal-space sampling (Rusinkiewicz and Levoy) or geometrically stable sampling (Gelfand et al. [14]). In practice: fit the dominant plane by RANSAC each frame, cap its share of correspondences (for example at 30%), and keep every off-plane point.
3. **Solution remapping.** If after all terms some eigenvalue of the total H is below a threshold (Zhang, Kaess and Singh [15]; the threshold is set from the eigenvalue distribution during well-conditioned motion), do not update along that eigenvector. Project the step onto the well-conditioned subspace, `xi <- V_ok V_ok^T xi`, and take the remaining components from a constant-velocity prediction or a turntable or board prior. X-ICP [16] is the fine-grained version of the same idea (per-direction localizability with constrained optimisation).
4. **Say so.** Publish a per-frame "tracking health" value: the smallest eigenvalue ratio and the inlier fraction. The UI shows it live, and the offline pass inflates the covariance of the corresponding Between factor in those directions (`Sigma = H^-1` with a floor on eigenvalues), so that the pose graph does not trust a degenerate edge.

Loss handling: if the inlier ratio falls below about 0.5 or the step norm exceeds limits, freeze integration (never fuse on a bad pose), relocalise by feature PnP against keyframes, and resume.

### 6.6 Initial guess

Constant-velocity prediction on SE(3): `T_pred = T_{k-1} * (T_{k-2}^-1 T_{k-1})`. On turntables use the motor angle. With a marker board in view use its PnP pose. A good prediction matters more than a clever kernel because projective association only works within a few pixels and degrees.

---

## 7. Turntable calibration and the Ciclop

### 7.1 Mechanism

The Ciclop drives its platter from a NEMA 17 stepper. With a 1.8 degree motor at 1/16 microstepping that is 3200 steps per turn, 0.1125 degrees per step, which is 0.2 mm of arc at a 100 mm radius (I believe these are the stock Horus firmware settings; confirm against the board's configuration). Open-loop steppers do not accumulate error as long as they do not skip steps, so the angle is known to about a microstep.

Capture strategy: **stop and shoot** by default. Move, wait 200 to 300 ms for the platter and object to settle, capture N frames, take the temporal median, advance. 72 stops of 5 degrees is a good default; 120 stops of 3 degrees for detailed objects. Continuous rotation is a later option and needs the time offset between step pulses and camera frames.

### 7.2 Axis from a board

Place a ChArUco board flat on the platter, visible to the camera. For each stop i get `T_CB_i` (board in camera) by PnP, refined against depth if a depth camera is present.

Closed form initialisation. For any two stops, `M_ij = T_CB_i * T_CB_j^-1` is the platter's rigid motion seen in the camera frame, a pure rotation about the axis:

```
R_ij = rot(M_ij),  t_ij = trans(M_ij)
a      = unit eigenvector of R_ij with eigenvalue 1        (axis direction)
theta  = acos( (trace(R_ij) - 1) / 2 )
pitch  = a^T t_ij                 (should be 0; nonzero means board slip or bad PnP)
(I - R_ij) c = t_ij - (a^T t_ij) a                         (a point c on the axis)
```

`(I - R)` has rank 2, so take the minimum-norm solution and stack many pairs. Weight pairs by `sin^2(theta/2)`: small angles determine the axis poorly. The equivalent geometric picture is that every board corner traces a circle, the circles' plane normal is `a`, and their centres lie on the axis (the method of Chen et al. and others [17]).

Nonlinear refinement. Minimise reprojection error of all corners over the axis transform A (4 DoF), the board-on-platter pose B (6 DoF) and optionally a constant angle scale:

```
min  sum_i sum_k || pi( K, A * Rz(theta_i) * B * X_k ) - u_ik ||^2
```

Expected result: sub-pixel RMS. Report the axis uncertainty from the Hessian. A 0.1 degree axis tilt error displaces a point 150 mm above the platter by about 0.26 mm, so this calibration is worth doing carefully and repeating whenever the camera is moved.

### 7.3 Axis from the data (no board)

Pairwise ICP between consecutive stops gives screw motions. Apply the same decomposition, average, then refine by minimising multiway point-to-plane error over the 4 axis parameters. This works when the object is not a solid of revolution about the platter axis. When it is, the geometry carries no information about the angle, which is fine, because the motor supplies the angle. That is the central advantage of the turntable: the one degree of freedom that symmetric objects hide is the one the hardware measures.

Use the data-driven refinement as a check on the board calibration: if the refined axis moves by more than its uncertainty, tell the user the camera was bumped.

### 7.4 Segmentation in object-turns mode

Everything that does not rotate with the platter must be removed, or it is smeared into rings.

- Keep only points inside a cylinder around the axis, above the platter plane by 1 to 2 mm, below a height limit.
- With a static camera, background subtraction is exact: record a few frames of the empty platter turning. For RGB this gives silhouettes for a visual hull (section 8.5).

### 7.5 Laser-line triangulation on the Ciclop

The Ciclop also has two line lasers. With a webcam this is a classical scanner that needs no depth model, and it belongs in the product as its own depth source, feeding the same bundle format (each stop yields a sparse depth image).

- Laser plane in the camera frame: `n^T X = d`. Calibrate by sweeping the line over the board at several platter angles and fitting a plane to the lit 3D points.
- Per image row, find the line's sub-pixel peak on the difference image (laser on minus laser off), by centre of mass over the red channel in a window around the maximum.
- Depth along the pixel ray `X = lambda K^-1 [u, v, 1]^T`: `lambda = d / ( n^T K^-1 [u, v, 1]^T )`.
- Depth sensitivity is `dz/du ~ z^2 / (f b)` with b the camera-to-laser baseline, the same form as (1). At z = 0.3 m, f = 1400 px (a 1080p webcam) and b = 0.1 m, a 0.2 px peak error gives about 0.13 mm. That is roughly ten times better than the Astra at its minimum range, which is why a laser mode is worth having.

---

## 8. Monocular and multi-view depth models

### 8.1 What the models output

| Model                   | Output                                                                                  | Licence               | Notes                                                  |
| ----------------------- | --------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------ |
| Depth Anything V2 Small | affine-invariant inverse depth, single image                                            | Apache 2.0 [3]        | 24.8 M params; Base, Large, Giant are CC BY-NC 4.0 [3] |
| DA3-Small / DA3-Base    | depth + confidence + extrinsics (w2c) + intrinsics for N views, common scale-free frame | Apache 2.0 [18]       | 0.08 B / 0.12 B params                                 |
| DA3-Large(-1.1) / Giant | same, better                                                                            | **CC BY-NC 4.0** [18] | cannot be bundled in an AGPL app; user download only   |
| DA3METRIC-LARGE         | metric depth, single image, `z = focal * out / 300`                                     | Apache 2.0 [18]       | no pose                                                |
| DA3MONO-LARGE           | relative depth, single image                                                            | Apache 2.0 [18]       |                                                        |

"Affine-invariant inverse depth" means the network output `q` relates to true depth by `1/z = a q + b` with unknown `a > 0` and `b` per image (the MiDaS formulation [19]). Two consequences:

- A single image's depth is a one-parameter family of shapes, not one shape up to scale. With the wrong shift `b`, planes bend and right angles open or close. You cannot fuse two unaligned frames.
- Align **in inverse depth, with a robust loss**. Least squares in depth space is dominated by far pixels and by the nonlinearity. A 2026 benchmark reports that fitting in depth with plain least squares raises AbsRel by 55 to 59% for strong models compared with a robust fit [20] (I have only the search summary of that paper).

### 8.2 Aligning one frame: against what

Solve, for frame i,

```
min_{a,b}  sum_u  w_u * rho( a * q_u + b - 1/z*_u )              (4)
```

by RANSAC over pixel pairs (2 points fix a and b) followed by IRLS with a Huber kernel. Reject solutions with `a <= 0`. Then `z = 1 / (a q + b)`, discarding pixels where `a q + b` is below `1/z_max`.

Reference depth `z*`, best first:

1. **A depth sensor in the same view** (Astra, ARKit). The network then acts as depth completion: it fills holes on dark, shiny or thin regions. Fuse completed pixels at low weight.
2. **The current fused model rendered at the frame's known pose.** This is the workhorse for known-pose webcam modes: integrate the first frames, render depth from the TSDF into each new view, align the new frame to it, integrate, repeat. Run two passes so that early frames are re-aligned against the complete model.
3. **Sparse metric points**: marker board corners, platter plane, SfM points. A plane alone fixes a and b only if it spans a range of depths (a tilted platter does; a fronto-parallel wall does not).
4. **Other frames, jointly** (8.3).

After the affine fit a smooth residual remains. Add a low-order correction, `1/z = a(u) q + b(u)` with `a, b` bilinear on a 4x4 to 8x8 grid and a smoothness penalty, fitted against the same reference. Keep the grid coarse: a fine grid lets the alignment copy the reference and the network contributes nothing.

Do not smooth `a, b` over time as a substitute for alignment. An exponential moving average hides flicker but leaves bias.

### 8.3 Multi-view consistency with known poses

For frames i and j with known poses, a pixel u in i at depth `z_i(u; a_i, b_i)` lands at pixel u' in j with predicted depth `z_ij`. The residual is `1/z_ij - (a_j q_j(u') + b_j)`. Stack over a sample of pixels and over frame pairs within about 30 degrees of each other and solve for all `(a_i, b_i)` by alternating: fix depths to compute correspondences, solve the sparse linear system in the 2N unknowns, repeat 3 to 5 times. Fix the gauge with one metric anchor (board, platter diameter, or one user-entered dimension).

The same reprojection gives a **consistency filter**, which matters more than the alignment: keep a pixel only if at least 2 other views agree within a relative depth tolerance of 1 to 2% and the views differ by at least 5 degrees. Pixels that only look right from their own viewpoint are the source of the shells and ghost layers that monocular fusion is known for.

### 8.4 Multi-view feed-forward models (DA3, VGGT class)

DA3 predicts depth and a ray map for every view in one pass, in a shared frame normalised by a common scale; pose comes either from a small camera head or, more accurately and a little slower, from the ray map (`use_ray_pose`) [4][18]. It also accepts known poses as input (the pose-conditioned capability [18]). Reported pose AUC@3 / AUC@30 [4]:

| Model     | HiRoom      | ETH3D       | DTU         | 7Scenes     | ScanNet++   |
| --------- | ----------- | ----------- | ----------- | ----------- | ----------- |
| VGGT      | 49.1 / 88.0 | 26.3 / 80.8 | 79.2 / 99.8 | 23.9 / 85.0 | 62.6 / 95.1 |
| DA3-Giant | 80.3 / 95.9 | 48.4 / 91.2 | 94.1 / 99.4 | 28.5 / 86.8 | 85.0 / 98.1 |
| DA3-Large | 58.7 / 94.2 | 32.2 / 86.9 | 70.2 / 96.7 | 29.2 / 86.6 | 60.2 / 94.7 |
| DA3-Base  | 19.0 / 83.2 | 15.1 / 74.6 | 60.1 / 95.9 | 20.1 / 82.9 | 25.1 / 83.4 |
| DA3-Small | 9.49 / 75.2 | 8.59 / 62.1 | 30.6 / 91.2 | 14.0 / 78.7 | 10.9 / 71.9 |

Read the first number of each pair: on room-scale data, DA3-Base gets fewer than a quarter of pose pairs within 3 degrees. DTU (object on a table, the closest to this product) is much better at 60. **So the permissively licensed model gives poses that are good enough to initialise, and not good enough to fuse on.** Plan for refinement.

How to use it:

1. **Select keyframes** by sharpness and by baseline (every 5 to 10 degrees of orbit). 40 to 120 keyframes per scan.
2. **Chunk.** N = 16 to 32 views per forward pass on an 8 to 16 GB M1 (attention cost grows faster than linearly in N; choose N from free memory). Include 3 to 4 _anchor_ keyframes, spread around the orbit, in every chunk, plus an overlap of 4 frames with the previous chunk.
3. **Stitch chunks with Sim(3).** For the frames shared by two chunks, estimate `(s, R, t)` by Umeyama on camera centres plus a subsample of confident 3D points, inside RANSAC, then IRLS. Anchors make this a star, so error does not accumulate around the loop. DA3-Streaming is the upstream sliding-window version and states under 12 GB of GPU memory [18].
4. **If poses are known** (turntable, board, ARKit): pass them in (pose-conditioned mode), or ignore the model's poses and align each chunk's depth to the known frame with one Sim(3) estimated from camera centres. Camera centres on a circle are fine for Umeyama; a static camera is not, which is one more reason to work in the object frame.
5. **Refine.** Convert stitched depths to point clouds per keyframe and run the standard back end of section 10: coloured ICP edges between neighbours, robust pose graph, then per-frame affine re-alignment (4) against the fused model.
6. **Use confidence, but do not trust its scale.** DA3 returns a per-pixel confidence [18] that is trained as a loss weight [4], so it ranks pixels within a run but is not a calibrated probability. Normalise per scan (percentile rank), drop the bottom 20 to 40%, and map the rest to a TSDF weight in [0.2, 1].

### 8.5 Turntable plus webcam: visual hull first

With a static camera and a known axis, silhouettes are nearly free (background subtraction against the empty platter, cleaned by a small segmentation model if needed). Carve the volume: a voxel is outside if it projects outside the silhouette in any view (in practice, in at least 2 views, to tolerate mask errors). The visual hull:

- is watertight by construction,
- has the correct outline from every captured direction at the accuracy of the axis calibration and the masks,
- cannot represent concavities.

Monocular depth supplies the concavities. Align each frame's depth against the hull render (reference type 2 in 8.2), then integrate it into a TSDF that the hull constrains: voxels outside the hull are clamped to free space, and depth can only carve inward. This combination is, in my judgement, the most reliable RGB-only path to a printable part on hobby hardware, and it does not depend on any pose head.

**A trap specific to object-turns mode.** A multi-view model sees a static background and a rotating object. The background says the camera did not move, the object says it orbited. Pose heads then return a blend or the wrong one. Mask the background (replace it with a flat colour) before giving turntable frames to DA3, or do not use its poses at all. Test masked and unmasked inputs, since masked images are a shift from the training distribution; I expect masked to win because object-centric datasets with plain backgrounds are in these models' training sets, and I have not measured it.

### 8.6 Metric scale

RGB-only reconstruction has no scale. Options, best first: marker board or known platter diameter in view; one dimension typed by the user; a metric model (DA3METRIC-LARGE, `z = focal * out / 300` [18]). I would expect a metric network to be off by 5 to 15% at tabletop distances (an estimate; measure against the Astra), which is fine for a preview and not for a part that must fit something. The export dialog should always show the bounding box in millimetres and let the user rescale.

### 8.7 Failure modes to design for

| Failure                             | Sign                                       | Mitigation                                                     |
| ----------------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| Per-frame scale and shift flicker   | layered shells                             | alignment (4), never raw fusion                                |
| Residual low-frequency warp         | surfaces disagree by a few % between views | coarse correction grid, consistency filter, hull constraint    |
| Edge bleeding                       | fins and skirts at silhouettes             | drop pixels with high depth gradient, erode masks by 2 to 3 px |
| Texture copied into relief          | printed labels become embossed             | consistency filter across views more than 10 degrees apart     |
| Mirrors, glass, glossy plastic      | holes or surfaces behind the object        | hull constraint; tell the user to use matte spray              |
| Thin parts                          | missing or fattened                        | higher input resolution, hull                                  |
| Symmetric or repetitive objects     | pose head picks the wrong rotation         | known poses; reject pose edges that disagree with priors       |
| Static background in turntable mode | pose head reports no motion                | mask background                                                |
| Memory pressure on MPS              | swap, system stalls                        | chunk size from free memory, one heavy job, fp16 where stable  |

---

## 9. Fusion

### 9.1 TSDF integration

The volume stores a truncated signed distance D and a weight W per voxel (Curless and Levoy [21]). For voxel centre x and frame k with pose T:

```
x_c  = T^-1 x ,  u = pi(K, x_c)
sdf  = z_k(u) - x_c.z                      (projective distance along the optical axis)
skip if sdf < -mu  (hidden) or z_k(u) invalid
d    = min(1, sdf / mu)
D   <- (W D + w d) / (W + w)
W   <- min(W + w, W_max)                                           (5)
```

Refinements that matter:

- **Truncation follows the noise.** `mu = max(4 * voxel, 4 * sigma_z(z))`. For the Astra at 0.7 m with 1.5 mm voxels that is 6 mm. For monocular depth use `mu = max(4 voxel, 0.03 z)`. Too small a band produces holes when poses are slightly wrong; too large merges thin walls (the minimum resolvable wall thickness is about `2 mu`).
- **Weight is inverse variance times quality terms.**

  ```
  w = (sigma_ref / sigma_z(z))^2 * max(0, cos(theta)) * w_edge * w_conf * w_behind
  ```

  `cos(theta)` is the incidence term from KinectFusion [1]. `w_edge` falls to 0 within 2 px of a depth discontinuity. `w_conf` is the model or sensor confidence. `w_behind` is Voxblox's linear drop-off from 1 at the surface to 0 at `-mu` behind it, which stops one view from thickening thin objects [22]. Voxblox reports that `1/z^2` weighting with drop-off gives lower error than constant weights, which matches inverse-variance reasoning for (1) [22].

- **Projective distance is biased at grazing angles.** Multiply sdf by `cos(theta)` of the ray to normal angle when a normal is available (a point-to-plane distance approximation). Cheap, and it sharpens edges.
- **Space carving.** For voxels with `sdf > mu` (in front of the surface), reduce W of any conflicting negative values. This removes transient junk (a hand, a moved cable) and enforces the visual hull in RGB modes.
- **W_max** of about 64 for live (lets the model follow slow drift) and unlimited offline.

Colour is fused with the same weights but only from frames that pass the motion gate (5.2).

### 9.2 Dense grid or voxel hashing

Memory for a cube of side S at voxel size v with 4 bytes per voxel (int16 distance, uint16 weight) plus 4 for colour:

| S     | v      | voxels          | 8 B/voxel dense |
| ----- | ------ | --------------- | --------------- |
| 0.3 m | 1.2 mm | 256^3 = 16.8 M  | 134 MB          |
| 0.5 m | 1.0 mm | 512^3 = 134 M   | 1.07 GB         |
| 0.5 m | 0.5 mm | 1024^3 = 1.07 G | 8.6 GB          |

- **Live: dense 256^3**, voxel = box side / 256. It fits WebGPU's default limits if distance and weight are packed into a `u32` storage buffer (67 MB, under the 128 MiB default `maxStorageBufferBindingSize`) with colour in a second buffer. A storage buffer is the right container: WGSL allows read-write storage textures only for a few 32-bit single-channel formats. Integration touches every voxel in the view frustum once per frame; 16.8 M voxel updates per frame is well within an M1 GPU (my estimate: under 10 ms; measure it). No hash table, no allocation, no atomics.
- **Offline: sparse blocks.** Only the band within `mu` of the surface matters, which is a few percent of the cube. Open3D's legacy `ScalableTSDFVolume` (hashed 16^3 blocks, CPU, MIT) works on Apple silicon and is the starting point. It uses constant weights, so the weighted rule (5) needs either a pre-weighting trick (integrate each frame's high and low confidence pixels separately is not enough) or a custom integrator. Plan for the custom one: a Rust block-hashed integrator with PyO3 bindings, or VDBFusion (MIT, OpenVDB-backed [23]) which supports per-point weighting functions. Voxel hashing itself is Niessner et al. [24].

### 9.3 Why not surfels or Gaussian splats as the main map

- **Surfels** (ElasticFusion [13], BAD SLAM [8]) deform easily for online loop closure and make joint pose and structure optimisation cheap. They are not a surface: you still need Poisson to get a mesh. Since the offline pass can simply re-fuse a TSDF after poses are final, the surfel map's main advantage is not needed. An oriented point cloud is still the intermediate handed to Poisson.
- **Gaussian splats** give excellent novel views. Geometry from them (2DGS, PGSR and similar) is extracted by rendering depth and fusing a TSDF anyway, the best trainers assume CUDA, and photometric optimisation takes many minutes where it runs at all. Brush (Apache 2.0) trains splats on wgpu including Metal and WebGPU [25], which makes a later "appearance capture" mode plausible. For a printable solid it is the wrong tool.
- **Neural SDFs** (NeuS family) give the best RGB-only geometry in the literature and are hours per object without a CUDA card. Not realistic here.

### 9.4 Changing poses after fusion

BundleFusion de-integrates and re-integrates frames when poses change, to keep an online map globally consistent [26]. Offline, the simpler rule is: optimise poses first, fuse once. Then run one **re-registration pass**: render the fused model into every frame, re-estimate each pose against it with the hybrid tracker (frame-to-final-model), and fuse again. This removes most of the remaining blur for a cost of one extra fusion.

---

## 10. Loop closure and global optimisation

### 10.1 Graph construction

Follow the structure of Choi, Zhou and Koltun's robust reconstruction pipeline [27], as packaged in Open3D's legacy reconstruction system, scaled down from rooms to objects.

- **Nodes**: keyframes every 5 to 10 degrees of orbit or 3 to 5 cm of travel; or fragments (short sub-scans fused into small TSDFs, 20 to 40 frames at object scale; Open3D's room-scale default is 100 frames).
- **Odometry edges**: hybrid RGB-D odometry between consecutive nodes.
- **Loop candidates**:
  - by pose: any pair whose predicted poses overlap (in an orbit, the first and last frames, and every pair within 30 degrees);
  - by appearance: nearest neighbours of a global descriptor, verified by feature matching and PnP with RANSAC on depth-lifted points;
  - by geometry, for pairs with no texture: FPFH features with RANSAC or Fast Global Registration [28] at a voxel size of about 1/100 of the object extent (Open3D's tutorial values are 5 cm voxels, 7 cm depth-difference gate and a 3 m cube for rooms [29]; scale them to 2 to 5 mm for objects).
  - TEASER++ (MIT) is the upgrade when the FPFH correspondences are more than about 95% outliers: it tolerates over 99% outliers and runs in milliseconds for a few thousand correspondences [30].
- **Refinement of each candidate**: multi-scale coloured ICP (Open3D's tutorial uses 4, 2, 1 cm with 50, 30, 14 iterations [11]; for objects use 8, 4, 2 mm).
- **Information matrix** for an edge with correspondences `{p_k}`: `Lambda = sum_k G_k^T G_k`, `G_k = [ -[p_k]x , I ]` (what Open3D's `get_information_matrix_from_point_clouds` computes). Replace it with the whitened tracker Hessian when available, so that degenerate directions carry low information.

### 10.2 The objective

```
min_{T, l}   sum_{odom}  e_ij^T Lambda_ij e_ij
           + sum_{loop}  l_ij * e_ij^T Lambda_ij e_ij  +  mu * sum_{loop} ( sqrt(l_ij) - 1 )^2
           + sum_{prior} e_i^T Sigma_i^-1 e_i                                        (6)

e_ij = log( T_ij^-1 * T_i^-1 * T_j )
```

`l_ij` in [0, 1] are line processes [27]: each loop edge can switch itself off at a price mu. Eliminating `l` analytically gives a Geman-McClure kernel on the edge residual. Open3D exposes this as `preference_loop_closure` (0.1 inside fragments and 5.0 between fragments in the tutorial config [29]) with pruning of edges whose `l` ends below 0.25.

Alternatives for the same job:

- **Graduated non-convexity** (Yang et al. [31]): start with a convexified kernel and sharpen it. Reported to handle 70 to 80% outlier loop closures without an initial guess. Available as `GncOptimizer` in GTSAM (BSD).
- **Switchable constraints** (Suenderhauf and Protzel) and **dynamic covariance scaling**: the same idea with explicit or closed-form switch variables.

All of these are M-estimators over loop edges. Start with Open3D's implementation because it is already installed; move to GTSAM with GNC if the factor types of section 3 (turntable, Sim(3), priors) become awkward to express, which they will. The turntable factor in particular wants a real factor graph library.

### 10.3 Guards that robust kernels do not give you

- **Symmetry.** On a rotationally symmetric object, a wrong loop closure is perfectly self-consistent geometrically, and several wrong ones agree with each other, so no robust kernel rejects them. Pow3R-SLAM's authors describe the same failure with self-similar structure [32]. Require photometric or feature verification for every loop edge, and reject any edge that disagrees with a pose prior by more than 3 sigma.
- **Gauge.** Fix one pose (or the platter frame). For Sim(3) graphs fix one scale.
- **Prior-bounded refinement.** In known-pose modes the Prior or Turntable factors stay in the problem. The solution is the maximum a posteriori compromise, not "ICP overrides the motor".

### 10.4 Final refinement

1. Fuse with optimised poses.
2. Re-register every frame to the model (9.4).
3. Optional joint refinement on a turntable: optimise the 4 axis parameters and per-stop angle corrections against multiway point-to-plane error. Four parameters explain most of the residual when the calibration was slightly off.

Bundle adjustment over a surfel map with geometric and photometric terms (BAD SLAM [8]) is the principled version of steps 1 to 3. BAD SLAM's public code is CUDA-only and its authors advise against using it as a library, so treat it as a design reference.

---

## 11. Meshing, watertightness, printability, colour

### 11.1 Isosurface extraction

- **Preview**: marching cubes or surface nets on the dense grid. Surface nets (one vertex per sign-changing cell, placed at the mean of the edge crossings) gives about half the vertices, better-shaped triangles and no 256-entry table; the `fast-surface-nets` Rust crate (MIT or Apache 2.0) compiles to WASM. Run it on a readback of the volume every second or so; the raycast is the real-time view.
- **Offline**: marching cubes on the sparse TSDF (`extract_triangle_mesh` in Open3D), skipping voxels with W below a threshold (about 3 observations).

The result is accurate where data exists and **open** everywhere else: the base, deep concavities, the top of anything taller than the camera.

### 11.2 Closing the surface

1. Extract oriented points from the TSDF: mesh vertices with normals from the TSDF gradient, each with a confidence equal to its voxel weight.
2. **Screened Poisson reconstruction** (Kazhdan and Hoppe [33]; PoissonRecon is MIT and is bundled in Open3D as `create_from_point_cloud_poisson`). Octree depth 9 for a 0.3 m object gives 0.6 mm cells; depth 10 for larger objects. Use confidence-weighted points and the default point weight (4). Poisson returns a closed surface that interpolates across holes with a smooth cap.
3. Do **not** trim by density when the goal is a print. Trimming reopens the holes. Instead colour low-density regions in the viewer so the user sees which parts are invented.
4. **Base cut.** Fit the support plane (the platter from calibration, or RANSAC on the lowest large plane in handheld scans). Intersect the closed mesh with the half-space 0.5 to 1 mm above it. Do this with `manifold3d` (Apache 2.0 [34]), whose boolean and plane-trim operations return a manifold result by construction. The object gets a flat bottom, which is what a printer wants.

When a visual hull exists (8.5), an alternative to Poisson is to treat hull-interior unobserved voxels as inside before marching cubes. That closes the surface with the hull instead of a smooth guess, which is usually closer to the truth.

### 11.3 Printability checks (a gate, not advice)

| Check                | Test                                                                        | Fix                                              |
| -------------------- | --------------------------------------------------------------------------- | ------------------------------------------------ |
| Closed               | every edge has exactly 2 incident faces                                     | re-run Poisson at lower depth; fill small holes  |
| Oriented             | consistent winding, positive signed volume                                  | flip                                             |
| Manifold             | `manifold3d.Manifold(mesh)` constructs without error                        | merge vertices, remove degenerate faces, retry   |
| Single solid         | connected components                                                        | keep largest; drop components under 1% of volume |
| No self-intersection | union with itself in `manifold3d`                                           | the union resolves them                          |
| Wall thickness       | inward ray cast per vertex, flag under 0.8 mm (two 0.4 mm extrusion widths) | warn; optional offset thickening                 |
| Size                 | bounding box in mm against a build volume                                   | show, allow rescale                              |
| Triangle count       | decimate to 200k to 500k by quadric error                                   | `simplify_quadric_decimation`                    |

Smoothing: at most a few iterations of Taubin (lambda 0.5, mu -0.53), which does not shrink the model the way Laplacian smoothing does. Libraries: Open3D (MIT), trimesh (MIT), manifold3d (Apache 2.0). PyMeshLab (GPL 3) has the widest repair toolbox and is compatible with an AGPL app if you accept the copyleft dependency.

Export STL (geometry only), 3MF (units, vertex colour, the format slicers prefer), OBJ or GLB with a texture.

### 11.4 Vertex colour

TSDF colour is a weighted mean over frames with different exposure and slight misregistration: soft, and good enough for a 3MF colour print or a preview.

### 11.5 Texture

1. Choose 20 to 40 colour keyframes: sharpest in each viewing direction (variance of the Laplacian), passing the motion gate.
2. Per-keyframe gain and bias per channel, solved by least squares over vertices seen in several keyframes, to equalise exposure.
3. **Colour map optimisation** (Zhou and Koltun [35]; Open3D legacy `pipelines.color_map`): adjust each keyframe's camera pose (and optionally a small non-rigid image warp) to maximise agreement of projected colours on the mesh. This is where the Astra's unsynchronised colour camera gets repaired.
4. Unwrap with xatlas (MIT). Bake each texel from the best views with weights `cos^2(theta) / z^2` and feathering near image borders and occlusion edges; or select one view per face with a seam-smoothing graph cut as in Waechter et al.'s "Let There Be Color" [36].

---

## 12. Markerless tracking

### 12.1 The problem, stated precisely

A hand-held orbit around an object on a floor. In a typical frame the floor is 60 to 90% of valid depth pixels. From 6.5:

- The plane constrains 3 DoF (height above it, and the two tilts). It says nothing about sliding along the plane or spinning about its normal, which is exactly the motion of an orbit.
- The object must supply those 3 DoF. A box does. A vase, bottle, ball or bowl does not constrain rotation about its own axis, and that axis is usually parallel to the plane normal.
- Depth-only frame-to-model ICP therefore either slides (the model stops turning while the camera orbits, and the scan collapses into a partial view) or locks onto noise.

No kernel or sampling scheme creates information that is not in the data. The information has to come from appearance.

### 12.2 The design

1. **Plane-aware decomposition.** Fit the dominant plane every frame (RANSAC, 3 mm threshold, then least squares). Its parameters `(n, d)` in the camera frame give tilt and height directly and very precisely (tens of thousands of points). Keep them as a strong factor.
2. **In-plane motion from texture.** Features or direct alignment on the floor, lifted to 3D by the depth, constrain the remaining 3 DoF. A textured floor is a better tracking target than the object: it is large, static, Lambertian and always visible. Floor pixels are _not_ thrown away; only their geometric residuals are capped (6.5 step 2).
3. **Object geometry and texture** add constraints through the ordinary hybrid tracker of section 6.
4. **Whitened fusion and degeneracy check** as in 6.4 and 6.5. If the total Hessian is still deficient (bare uniform floor, textureless symmetric object), the tracker reports it and the app tells the user what to do, instead of producing a wrong mesh.
5. **Loop closure and pose graph** as in section 10. An orbit closes on itself, so one good loop edge between the start and the end removes most drift.
6. **Final surface**: remove the plane (the base cut of 11.2).

What to tell the user: put a sheet of newspaper, a patterned cloth or the printed marker board under the object. That single instruction converts the degenerate case into the easy one. The marker board is this idea made exact, which is why known poses are the right default.

### 12.3 State of the art, RGB-D

TUM RGB-D, ATE RMSE in cm, RGB-D input, SE(3) alignment unless noted:

| System        | fr1/desk | fr2/xyz | fr3/office | Source           |
| ------------- | -------- | ------- | ---------- | ---------------- |
| ORB-SLAM2     | 1.6      | 0.4     | 1.0        | [37]             |
| ElasticFusion | 2.0      | 1.1     | 1.7        | [37][38]         |
| BundleFusion  | 1.6      | 1.1     | 2.2        | [38][39]         |
| BAD SLAM      | 1.7      | 1.1     | 1.7        | [38] (secondary) |

Different papers report slightly different values for the same system (ORB-SLAM2 on fr2/xyz appears as 0.4, 0.5 and 0.6 cm), so read these as "1 to 2 cm on easy sequences".

Notes on each:

- **ORB-SLAM2/3** (GPL 3, CPU only, real time). The most accurate on textured scenes. Sparse features, so it gives poses and no dense model. It needs texture and it fails on some sequences: in a 2026 re-run of ORB-SLAM3 in RGB-D mode it lost track on fr1/desk2, fr1/floor and **fr1/teddy** (an object orbit), and averaged 6.8 cm (SE(3)) over the six it completed [32]. The same paper measured about 51 fps on a desktop CPU [32]. Building it on macOS and Windows (Pangolin, DBoW2, old OpenCV assumptions) is a maintenance cost.
- **BundleFusion** [26]: sparse features, then dense geometric and photometric bundle adjustment over all frames, with re-integration. Needs two high-end CUDA cards in the paper. Non-commercial licence. A design reference.
- **BAD SLAM** [8]: direct bundle adjustment of keyframe poses and surfels. BSD, but CUDA-only and not maintained as a library. Its paper makes a point that applies directly to the Astra: direct methods are very sensitive to rolling shutter, unsynchronised colour and depth distortion, and results on TUM (which has all three) understate what they do on clean data.
- **ElasticFusion** [13]: surfel map, frame-to-model with a 0.1 RGB weight, deformation-graph loop closure. Needs OpenGL 4 compute, non-commercial licence.
- **Pow3R-SLAM** (2026) [32]: MASt3R-SLAM with sensor depth as a prior. TUM mean ATE 4.0 cm with SE(3) alignment, 2.7 cm with Sim(3); completes all nine fr1 sequences including teddy (6.6 cm SE(3)). 18.6 fps on an RTX 4090. Code not yet released at the time of writing.
- **BundleSDF** [40]: object-centric tracking and neural reconstruction of an unknown object from RGB-D with a first-frame mask, about 10 Hz on a strong CUDA card. The right idea for hand-held objects (track the object, ignore the world) and out of reach on this hardware.

### 12.4 State of the art, RGB-only

TUM RGB-D fr1, monocular, ATE RMSE in metres after Sim(3) alignment, from the MASt3R-SLAM paper [41]:

| Method                    | 360   | desk  | desk2 | floor | plant | room  | rpy   | teddy | xyz   | avg   |
| ------------------------- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- |
| ORB-SLAM3                 | X     | 0.017 | 0.210 | X     | 0.034 | X     | X     | X     | 0.009 | n/a   |
| DPV-SLAM++                | 0.132 | 0.018 | 0.029 | 0.050 | 0.022 | 0.096 | 0.032 | 0.098 | 0.010 | 0.054 |
| GO-SLAM                   | 0.089 | 0.016 | 0.028 | 0.025 | 0.026 | 0.052 | 0.019 | 0.048 | 0.010 | 0.035 |
| DROID-SLAM                | 0.111 | 0.018 | 0.042 | 0.021 | 0.016 | 0.049 | 0.026 | 0.048 | 0.012 | 0.038 |
| MASt3R-SLAM               | 0.049 | 0.016 | 0.024 | 0.025 | 0.020 | 0.061 | 0.027 | 0.041 | 0.009 | 0.030 |
| DROID-SLAM, uncalibrated  | 0.202 | 0.032 | 0.091 | 0.064 | 0.045 | 0.918 | 0.056 | 0.045 | 0.012 | 0.158 |
| MASt3R-SLAM, uncalibrated | 0.070 | 0.035 | 0.055 | 0.056 | 0.035 | 0.118 | 0.041 | 0.114 | 0.020 | 0.060 |

Later systems on the same benchmark, as reported by their own or by follow-up papers (protocols differ; compare within a row's source only): VGGT-SLAM about 0.058 uncalibrated, VGGT-SLAM++ 0.036, and several 2026 systems near 0.030 uncalibrated [42].

What these need:

| System                                   | Hardware in the paper                              | Licence                                                                       | On an M1                                                                                        |
| ---------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| DROID-SLAM                               | 11 GB CUDA GPU for demos; custom CUDA kernels [43] | BSD 3                                                                         | no MPS path without porting the kernels                                                         |
| MASt3R-SLAM                              | RTX 4090, about 15 fps [41]                        | CC BY-NC-SA 4.0 (inherits MASt3R, as far as I know)                           | CUDA-only build; ViT-Large per keyframe pair; cannot be shipped under AGPL                      |
| VGGT                                     | 1.19 B params [4]                                  | original checkpoint non-commercial; a gated commercial checkpoint exists [44] | a community MPS port lists 8 GB minimum, no published timings [45]; too tight beside other work |
| DA3                                      | Base 0.12 B, Large 0.35 B [18]                     | Base Apache 2.0, Large CC BY-NC 4.0 [18]                                      | already running on MPS in this project                                                          |
| CUT3R, Pi3 and other feed-forward models | CUDA in papers                                     | mostly non-commercial weights                                                 | not evaluated here                                                                              |

### 12.5 What is realistic on an M1 with no CUDA

**RGB-D, real time, CPU plus WebGPU** (section 6 and 12.2): the classical hybrid tracker. It is KinectFusion plus direct RGB-D odometry plus features, all of which predate GPUs being mandatory, and all of which fit a few CPU cores. Realistic targets are in section 13. It will not match ORB-SLAM2's 1 cm on textured desks and does not need to: over a 1 to 2 m orbit, 2 to 3 cm of ATE before the re-registration pass is enough to converge to a clean model.

**RGB-D, offline**: the Open3D-style fragment pipeline (section 10) on legacy Open3D. Minutes per scan on 4 cores.

**RGB-only, offline, textured scenes**: classical structure from motion. pycolmap (BSD 3, wheels for macOS arm64) on 60 to 150 keyframes of an orbit is a few minutes on CPU and gives sub-pixel reprojection error when there is texture. Then use DA3 or Depth Anything depth as the dense geometry, aligned per frame to the SfM points (reference type 3 in 8.2) and filtered for consistency. Poses from geometry that can be verified, density from the network.

**RGB-only, offline, weak texture**: DA3 poses (Base by default for licence reasons; Large if the user downloads it), chunked and stitched as in 8.4, refined by coloured ICP on the predicted depth. Expect several centimetres of ATE and visible artefacts. Label it experimental.

**Not realistic**: DROID-SLAM, MASt3R-SLAM, BundleFusion, BAD SLAM, BundleSDF, neural SDF methods. Each needs CUDA kernels or a 12 to 24 GB CUDA card, and several have licences that an AGPL app cannot redistribute.

**Optional adapter**: ORB-SLAM3 as an external binary producing a TUM-format trajectory that enters the graph as Between factors. GPL 3 is compatible with AGPL 3. Worth it only if the built-in tracker misses its targets on textured scenes.

---

## 13. Evaluation

### 13.1 Metrics

**Trajectory** (Sturm et al. [46]):

```
ATE_rmse = sqrt( 1/N * sum_i || trans( Q_i^-1 * S * P_i ) ||^2 )
```

with S the least-squares SE(3) alignment (Horn or Umeyama) for metric modes and Sim(3) for scale-free modes. Always state which. RPE over a fixed interval (1 s, or 10 degrees of orbit): translational RMSE in m and rotational in degrees. Use `evo` (GPL 3) as a development tool.

**Surface**, with reconstruction R and ground truth G as dense point samples:

```
accuracy(R -> G):      mean and median of  min_g || r - g ||
completeness(G -> R):  mean and median of  min_r || g - r ||
precision(tau) = |{ r : dist(r, G) < tau }| / |R|
recall(tau)    = |{ g : dist(g, R) < tau }| / |G|
F(tau) = 2 P R / (P + R)
```

For objects use tau = 1, 2 and 5 mm. Crop both to the object box. Align with the known transform where one exists; otherwise global registration plus ICP, and report the alignment residual separately so that it is not mistaken for reconstruction error.

**Printability**: pass rate of the 11.3 gate, and volume error against ground truth volume.

**Cost**: wall time per stage, peak RSS, peak MPS memory, on the 8 GB M1 with thread caps on.

### 13.2 Datasets per mode

| Mode                           | Data                                                                                                                                                                                                                                                                                                                                    | Ground truth                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Fusion core, known poses       | ICL-NUIM living room [47]; own synthetic renders of meshes with the section 4 noise model                                                                                                                                                                                                                                               | exact poses and surface                                                |
| Known poses, real sensors      | TUM RGB-D with mocap poses [46]; Stray Scanner captures                                                                                                                                                                                                                                                                                 | poses; no surface                                                      |
| Turntable RGB-D                | YCB object set: per object, 600 RGB-D views from 5 Carmine sensors at 3 degree turntable steps, calibrated poses, laser-scan meshes [48]                                                                                                                                                                                                | poses and meshes (the meshes are themselves reconstructions, mm level) |
| Turntable, own hardware        | gauge objects (13.3)                                                                                                                                                                                                                                                                                                                    | manufactured dimensions                                                |
| Markerless RGB-D               | TUM "Handheld SLAM": fr1/desk, fr1/xyz, fr1/room, fr3/long_office_household. TUM "3D Object Reconstruction": fr1/teddy, fr1/plant, fr3/teddy, fr3/cabinet, fr3/large_cabinet, fr2/flowerbouquet. TUM "Structure vs Texture": fr3/structure_notexture_far and near, fr3/nostructure_texture_far and near, fr3/nostructure_notexture [46] | mocap poses                                                            |
| Markerless RGB-D, clean sensor | ETH3D SLAM (global shutter, synchronised; includes planar_* and table_* sequences) [8]                                                                                                                                                                                                                                                  | mocap poses                                                            |
| RGB-only objects               | DTU (structured-light surface GT, 49 or 64 views); CO3D (object orbits; poses are COLMAP pseudo-GT)                                                                                                                                                                                                                                     | surface (DTU)                                                          |

The "Structure vs Texture" group is the degeneracy test bench. `nostructure_texture` is a textured plane: depth-only ICP must report degeneracy and the hybrid must track. `structure_notexture` is the reverse. `nostructure_notexture` must be reported as untrackable. `fr3/cabinet` is a featureless box on a floor, the hard case of section 12.

### 13.3 Physical ground truth for your own hardware

No public dataset uses an Astra Pro on a Ciclop. Build a small artefact kit:

- A matte sphere of known diameter (a snooker ball is 52.5 mm; spray it matte). Fit a sphere to the scan: diameter error and RMS residual. This is the probing-error test of VDI/VDE 2634.
- Two spheres on a bar at a calipered centre distance: length error, which isolates scale.
- A 3D-printed stepped pyramid with 1, 2, 5 and 10 mm steps and a few slots: the smallest step and slot that survive give resolution.
- A box with calipered sides: flatness and squareness after fusion reveal axis calibration error.

### 13.4 Targets

These are goals I would set, derived from the sensor noise in section 4 and the published numbers in section 12. They are not measurements.

| Mode                                           | Target                                                                                                                                                                              |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fusion core on synthetic data with exact poses | median accuracy under 0.5 voxel; F(2 voxels) over 0.98                                                                                                                              |
| Turntable + Astra at 0.6 to 0.7 m              | sphere diameter error under 1%; RMS to fitted sphere under 0.7 mm; median accuracy on YCB under 1.5 mm; F(2 mm) over 0.9 on visible surface                                         |
| Ciclop laser + webcam                          | median accuracy under 0.3 mm on the gauge kit                                                                                                                                       |
| ARKit LiDAR import                             | median accuracy under 5 mm (limited by 256x192 depth)                                                                                                                               |
| Markerless RGB-D, TUM                          | ATE under 3 cm on fr1/desk and fr3/office, under 1.5 cm on fr1/xyz, under 5 cm on fr1/teddy and fr3/teddy; no silent failure on the Structure vs Texture set (either track or flag) |
| Webcam + AI depth, turntable                   | after scale alignment, median error under 2% of object size; printability gate passes 100%                                                                                          |
| RGB-only markerless                            | experimental; report ATE (Sim(3)) and F-score, no ship gate                                                                                                                         |
| Any mode                                       | printability gate passes or the app says exactly which check failed                                                                                                                 |

Compare each engine against both the ground truth and a reference implementation's output on the same data before calling it broken or done.

---

## 14. Build order

Each step ends with a number on a dashboard.

**0. Harness (first, small).** Bundle format, importers for TUM and ICL-NUIM, the metrics of 13.1, a synthetic renderer (a mesh plus poses gives depth and colour with the 4.1 noise model). Continuous integration runs the golden scenes.

**1. Fusion core with ground-truth poses.** Preprocessing (4.1), weighted sparse TSDF (9.1), marching cubes, Poisson close, base cut, printability gate. Start on `ScalableTSDFVolume` to get an end-to-end result in days; replace the integrator with the weighted one when the harness shows the difference. Deliverable: watertight meshes from ICL-NUIM and TUM with mocap poses, with accuracy and F-scores. This is the code every mode ends in.

**2. Imported recordings with device poses.** Stray Scanner importer, Prior and Between factors, the re-registration pass (9.4). First real user-visible result that needs no calibration.

**3. Turntable + Astra.** Device service, recorder, stop-and-shoot, board calibration (7.2), cylinder crop, 4-parameter axis refinement. Validate on YCB turntable data and the gauge kit. This is the flagship mode for the owner's hardware and the first printable scan from the app itself.

**4. Live preview.** WebGPU dense TSDF and raycast driven by known poses (turntable, board). Then the WASM frame-to-model tracker for handheld depth with a marker board as the pose prior and relocaliser. Preview quality is judged by latency (under 50 ms camera to screen) and by agreement with the offline result.

**5. Pose graph back end.** Factor graph with all factor kinds of section 3, loop edges, robust optimisation (10.2), symmetry guards. Move to GTSAM here if Open3D's pose graph cannot hold the turntable and Sim(3) factors.

**6. Colour.** Sync calibration (5.2), vertex colour, then texture with colour map optimisation.

**7. Webcam + AI depth.** Turntable first: silhouettes, visual hull, aligned monocular depth (8.5). Then DA3 multi-view with known poses, then DA3 poses with refinement. Ciclop laser mode (7.5) fits here too, since it shares the turntable calibration and is mostly image processing.

**8. Markerless.** Hybrid tracker with whitening and degeneracy handling (6, 12.2), evaluated on the TUM sets of 13.2. Ship behind the opt-in flag when the targets are met. RGB-only SfM plus network depth after that.

**9. Platform work.** Windows and Linux device drivers, installer size, model download manager with licence notices (the non-commercial models are user downloads, never bundled).

Reasoning for this order: steps 1 to 3 give a measurable, printable result with the fewest unknowns, and every later step reuses them. The live preview comes after a correct offline result so that it has something to be compared against. Markerless tracking is last because it has the most research risk and the owner has already decided it is not the default.

---

## 15. Things I am unsure of

- **Nguyen et al. coefficients** (4.1) are from memory; the forms are confirmed, the constants are not. The Astra's baseline (I assume about 75 mm, as on similar devices) was not confirmed either. Fit the noise curve on the actual unit.
- **Ciclop steps per revolution** (7.1) and whether the platter is direct drive on every kit variant. Check the firmware configuration.
- **OpenNI2 on macOS arm64 for the Astra Pro**: I did not verify which driver build works on Apple silicon, or whether Orbbec's newer SDK supports this older model there.
- **WebGPU throughput on an M1** (9.2) and **WASM tracker timings** (2.1) are estimates. Benchmark both before committing to the split; the fallback is a smaller grid (192^3) or half-rate integration.
- **Open3D colour ICP default weight 0.968** and the pose graph pruning threshold 0.25 are from memory of the API.
- **DA3 pose-conditioned input**: listed as a capability, but the README does not document the call. Its accuracy gain over post-hoc alignment needs measuring.
- **Masked versus unmasked turntable frames for DA3** (8.5): a hypothesis.
- **Metric network accuracy of 5 to 15% at tabletop range** (8.6): an expectation, not a citation.
- **The depth-space versus inverse-depth alignment penalty** (8.1) comes from a search summary of [20]; I did not read the paper.
- **BAD SLAM TUM numbers** and several rows in 12.3 come from secondary tables. Sources disagree in the third decimal.
- **Licences of MASt3R (CC BY-NC-SA 4.0), TEASER++ (MIT), GTSAM (BSD), VDBFusion (MIT), pycolmap (BSD), mvs-texturing** are as I remember them; check each LICENSE file before bundling. The DA3 and Depth Anything V2 licence split is confirmed from the official READMEs.
- **Pow3R-SLAM and VGGT-SLAM++ numbers** are from 2026 preprints.
- **Targets in 13.4** are engineering goals. The Astra's systematic depth bias may make 1.5 mm median accuracy hard without the per-unit depth correction.

---

## 16. Sources

1. Newcombe et al., "KinectFusion: Real-Time Dense Surface Mapping and Tracking", ISMAR 2011. https://www.microsoft.com/en-us/research/publication/kinectfusion-real-time-3d-reconstruction-and-interaction-using-a-moving-depth-camera/
2. Stray Scanner format. https://github.com/strayrobots/scanner and https://github.com/kekeblom/StrayVisualizer
3. Depth Anything V2, repository README (model sizes and licences). https://github.com/DepthAnything/Depth-Anything-V2 ; paper https://arxiv.org/abs/2406.09414
4. Lin et al., "Depth Anything 3: Recovering the Visual Space from Any Views". https://arxiv.org/html/2511.10647v1
5. Khoshelham and Elberink, "Accuracy and Resolution of Kinect Depth Data for Indoor Mapping Applications", Sensors 2012. https://www.mdpi.com/1424-8220/12/2/1437
6. Nguyen, Izadi, Lovell, "Modeling Kinect Sensor Noise for Improved 3D Reconstruction and Tracking", 3DIMPVT 2012. https://computer.org/csdl/proceedings-article/3dimpvt/2012/4873a524/12OmNAlvHUP
7. Orbbec Astra series specifications. https://www.orbbec.com/products/structured-light-camera/astra-series/ and https://store.orbbec.com/products/astra-pro-plus
8. Schops, Sattler, Pollefeys, "BAD SLAM: Bundle Adjusted Direct RGB-D SLAM", CVPR 2019. https://openaccess.thecvf.com/content_CVPR_2019/papers/Schops_BAD_SLAM_Bundle_Adjusted_Direct_RGB-D_SLAM_CVPR_2019_paper.pdf ; code https://github.com/ETH3D/badslam ; benchmark https://www.eth3d.net/slam_overview
9. OpenCV ChArUco detection. https://docs.opencv.org/4.x/df/d4a/tutorial_charuco_detection.html
10. Kerl, Sturm, Cremers, "Robust Odometry Estimation for RGB-D Cameras", ICRA 2013. https://vision.in.tum.de/_media/spezial/bib/kerl13icra.pdf
11. Park, Zhou, Koltun, "Colored Point Cloud Registration Revisited", ICCV 2017; Open3D tutorial. https://www.open3d.org/docs/release/tutorial/pipelines/colored_pointcloud_registration.html
12. Potje et al., "XFeat: Accelerated Features for Lightweight Image Matching", CVPR 2024. https://arxiv.org/abs/2404.19174 ; https://github.com/verlab/accelerated_features
13. Whelan et al., "ElasticFusion: Dense SLAM Without A Pose Graph", RSS 2015. https://www.roboticsproceedings.org/rss11/p01.pdf
14. Gelfand, Ikemoto, Rusinkiewicz, Levoy, "Geometrically Stable Sampling for the ICP Algorithm", 3DIM 2003. https://graphics.stanford.edu/papers/stabicp/
15. Zhang, Kaess, Singh, "On Degeneracy of Optimization-based State Estimation Problems", ICRA 2016. https://www.ri.cmu.edu/pub_files/2016/5/icra16_degeneracy.pdf
16. Tuna et al., "X-ICP: Localizability-Aware LiDAR Registration for Robust Localization in Extreme Environments". https://arxiv.org/abs/2211.16335
17. Turntable axis calibration: survey in "Automatic Calibration of a Two-Axis Rotary Table", Sensors 2020, https://pmc.ncbi.nlm.nih.gov/articles/PMC7764672 ; circle fitting in https://arxiv.org/pdf/1702.08112
18. Depth Anything 3 repository (model table, licences, API). https://github.com/ByteDance-Seed/Depth-Anything-3 ; https://huggingface.co/depth-anything/DA3-BASE
19. Ranftl et al., "Towards Robust Monocular Depth Estimation" (MiDaS). https://arxiv.org/abs/1907.01341
20. "SpatialArena: Where Do Geometric Foundation Models Stand?" https://arxiv.org/pdf/2611.32816
21. Curless and Levoy, "A Volumetric Method for Building Complex Models from Range Images", SIGGRAPH 1996. https://graphics.stanford.edu/papers/volrange/
22. Oleynikova et al., "Voxblox: Incremental 3D Euclidean Signed Distance Fields for On-Board MAV Planning". https://arxiv.org/abs/1611.03631
23. VDBFusion. https://github.com/PRBonn/vdbfusion
24. Niessner et al., "Real-time 3D Reconstruction at Scale using Voxel Hashing", SIGGRAPH Asia 2013. https://niessnerlab.org/papers/2013/4hashing/niessner2013hashing.pdf
25. Brush, Gaussian splatting on wgpu. https://github.com/ArthurBrussee/brush
26. Dai et al., "BundleFusion: Real-time Globally Consistent 3D Reconstruction using On-the-fly Surface Re-integration". https://arxiv.org/abs/1604.01093
27. Choi, Zhou, Koltun, "Robust Reconstruction of Indoor Scenes", CVPR 2015. https://openaccess.thecvf.com/content_cvpr_2015/html/Choi_Robust_Reconstruction_of_2015_CVPR_paper.html
28. Zhou, Park, Koltun, "Fast Global Registration", ECCV 2016. https://www.open3d.org/docs/release/tutorial/pipelines/global_registration.html
29. Open3D reconstruction system: overview and tutorial config. https://www.open3d.org/docs/latest/tutorial/reconstruction_system/system_overview.html ; https://github.com/isl-org/Open3D/blob/main/examples/python/reconstruction_system/config/tutorial.json
30. Yang, Shi, Carlone, "TEASER: Fast and Certifiable Point Cloud Registration". https://arxiv.org/abs/2001.07715 ; https://github.com/MIT-SPARK/TEASER-plusplus
31. Yang, Antonante, Tzoumas, Carlone, "Graduated Non-Convexity for Robust Spatial Perception: From Non-Minimal Solvers to Global Outlier Rejection". https://arxiv.org/abs/1909.08605
32. Kolios et al., "Pow3R-SLAM: Real-Time RGB-D SLAM with 3D Reconstruction Priors", 2026. https://arxiv.org/abs/2609.38054
33. Kazhdan and Hoppe, "Screened Poisson Surface Reconstruction", ToG 2013. https://www.cs.jhu.edu/~misha/MyPapers/ToG13.pdf ; https://github.com/mkazhdan/PoissonRecon
34. Manifold geometry kernel. https://github.com/elalish/manifold
35. Zhou and Koltun, "Color Map Optimization for 3D Reconstruction with Consumer Depth Cameras", SIGGRAPH 2014; Open3D tutorial. https://www.open3d.org/docs/release/tutorial/pipelines/color_map_optimization.html
36. Waechter, Moehrle, Goesele, "Let There Be Color! Large-Scale Texturing of 3D Reconstructions", ECCV 2014. https://github.com/nmoehrle/mvs-texturing
37. Mur-Artal and Tardos, "ORB-SLAM2". https://arxiv.org/abs/1610.06475 ; ORB-SLAM3 code https://github.com/UZ-SLAMLab/ORB_SLAM3
38. Comparison tables quoting BundleFusion, BAD SLAM and ElasticFusion on TUM: https://arxiv.org/pdf/2008.09870 and https://arxiv.org/pdf/1711.05166
39. RTAB-Map evaluation with TUM ATE table. https://arxiv.org/pdf/2403.06341
40. Wen et al., "BundleSDF: Neural 6-DoF Tracking and 3D Reconstruction of Unknown Objects", CVPR 2023. https://arxiv.org/abs/2303.14158
41. Murai, Dexheimer, Davison, "MASt3R-SLAM: Real-Time Dense SLAM with 3D Reconstruction Priors", CVPR 2025. https://arxiv.org/html/2412.12392v2
42. VGGT-SLAM follow-ups with TUM tables: https://arxiv.org/pdf/2604.06830 , https://arxiv.org/pdf/2609.19628 , https://arxiv.org/pdf/2601.19887
43. DROID-SLAM. https://arxiv.org/abs/2108.10869 ; https://github.com/princeton-vl/DROID-SLAM
44. VGGT commercial checkpoint and licence. https://huggingface.co/facebook/VGGT-1B-Commercial ; paper https://arxiv.org/abs/2503.11651
45. Community VGGT port for Apple MPS. https://github.com/jmanhype/vggt-mps
46. Sturm et al., "A Benchmark for the Evaluation of RGB-D SLAM Systems", IROS 2012; dataset. https://cvg.cit.tum.de/data/datasets/rgbd-dataset
47. Handa et al., ICL-NUIM. https://www.doc.ic.ac.uk/~ahanda/VaFRIC/iclnuim.html
48. YCB object and model set. https://www.ycbbenchmarks.com/
49. Video Depth Anything (temporal consistency background). https://arxiv.org/abs/2501.12375
