# Ground-up design against MONOCLE (2026-12-12)

Two documents were written for this comparison without reading the repo:

- [Ground-up scanner design.md](Ground-up%20scanner%20design.md): how a
  reconstruction engineer would build this app from nothing, given the same
  product, hardware and owner decisions.
- [Reconstruction methods 2023 to 2026.md](Reconstruction%20methods%202023%20to%202026.md):
  a survey of newer methods and their maths, with what runs on an M1.

This note compares them with what is built, checked against the code, and
lists what would make MONOCLE better than either. Numbers marked as estimates
in those documents are still estimates here.

## 1. Where the ground-up design and MONOCLE already agree

| Ground-up decision                                                                    | MONOCLE today                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every mode is a recording; the offline pass reads only recordings                     | The sensor relay records 16-bit PNG plus `frames.jsonl`; `scripts/public-data/convert.py` brings TUM, ETH3D, YCB and Stray into the same layout; `track.py` and `fuse-recording.mjs` replay them |
| Known poses by default, markerless last and gated by numbers                          | FUSION-PLAN section 2, the `no-poses` error, the opt-in switch, ATE measured on TUM teddy                                                                                                        |
| Dense 256^3 TSDF on WebGPU for live, packed voxels, one invocation per voxel          | `packages/fusion/src/gpu`, about 5 ms a frame on the M1 (measured, not estimated)                                                                                                                |
| Noise-weighted integration, incidence term, bilinear depth lookup, depth-edge removal | `volume/weights.ts` (Nguyen noise), `tsdfVolume.ts`, `camera/preprocess.ts`                                                                                                                      |
| Fragments, then a pose graph with line processes (Choi 2015)                          | `rgbd/fragment.py`, `fragment_graph.py` on legacy Open3D                                                                                                                                         |
| Turntable as 4 axis parameters, axis from a board turned through known angles         | `calibrate/axisFromPlanes.ts`, `boardSweep.ts`, `pose/turntable.ts`                                                                                                                              |
| Webcam on a turntable: visual hull first                                              | `ciclop/hull.py`, with the axis corrected from silhouettes (`silhouette_fit.py`)                                                                                                                 |
| DA3 confidence used; Large and Giant are user downloads with the licence shown        | the export rule's confidence cut; the Large panel in Settings                                                                                                                                    |
| Measure against ground truth and a reference before calling an engine broken          | `monocle_eval`, the public-data runs, the handoff's measured numbers                                                                                                                             |

The design's process split differs in one place on purpose. It puts the
markerless tracker in Rust/WASM on the CPU because it assumes a GPU solve needs
one readback per iteration. FUSION-PLAN measured the alternative: the whole
Gauss-Newton loop on the GPU at 1.5 to 4.9 ms a frame, against 62 ms for a
CPU solve with readbacks. MONOCLE's choice stands.

It also differs on a constraint the design did not know about. It refines
known poses with ICP inside their priors (section 3.2, 10.3). FUSION-PLAN's
rule 1 keeps default pose sources free of pose estimation from depth
alignment (patent hygiene), so that refinement can only exist behind the
markerless switch here. Correcting the turntable axis from silhouettes, as
`silhouette_fit.py` does, is outside that rule.

## 2. Where MONOCLE falls short, and the fix

Ranked by expected gain for the work, each with the evidence behind it.

### 2.1 DA3 runs without the poses and intrinsics we already know

`backends/multiview.py` and `models/depth/da3_multiview.py` call
`model.inference(images)`. The installed `depth_anything_3.api` takes
`extrinsics`, `intrinsics`, `align_to_input_ext_scale` and `use_ray_pose`
(checked in `sidecar/.venv`). Every mode with known poses (Stray imports, the
Ciclop with a webcam, a marker mat later) throws them away and asks the
network to guess. The design rates DA3-Base's own poses as initialisation
only (AUC@3 of 15 to 25 on room data, 60 on DTU).

Fix: pass known poses and intrinsics when a recording has them; try
`use_ray_pose=True` when it does not; for turntable frames, test masking the
static background, which otherwise tells the pose head the camera did not
move (the design's hypothesis, unmeasured). Measure on TUM teddy with the
existing scratch `da3_known.py` plan: per-pixel depth error and fused
surface against the Kinect, with and without conditioning.

### 2.2 Two fusion cores, and the offline one is the weaker

The final fuse in the sidecar uses Open3D's `ScalableTSDFVolume`, which has
constant weights. The GPU core has the noise and incidence weights the design
asks for. So the offline result, which should be the best, is fused with the
cruder rule, on the CPU, in 1.5 to 4 minutes for teddy.

Fix: the sidecar solves poses; the app fuses them on the GPU core. That is
the owner's "use the GPU" request, it gives one fusion specification instead
of two, and `fuse-recording.mjs` already proves the path on recordings. The
dense 256^3 grid covers 77 cm at 3 mm, so the box comes from the object
(turntable cylinder, support plane and crop), not the room. Add the design's
two cheap refinements to the integrate kernel: Voxblox's weight drop-off
behind the surface, and the `cos(theta)` correction of projective distance.

### 2.3 Markerless tracking: a vote between two starts, not one solve

The step now runs Open3D's hybrid odometry from the motion guess and from an
ORB start, and keeps the result more ORB matches agree with (188 to 16 mm on
the floor stretch). The design and the survey describe the principled form
of the same idea:

- One Gauss-Newton problem with geometric, photometric and feature residuals,
  each whitened by its own noise (`sigma_z` from the sensor model, `sigma_I`
  from the residual MAD, about 1 px for features), so the feature term fills
  exactly the directions the floor cannot see (design 6.4).
- The dominant plane fitted every frame and used for 3 of the 6 degrees of
  freedom, with its share of geometric correspondences capped (design 12.2,
  survey 1.3).
- Degeneracy measured on the combined Hessian and used twice: the
  fragment-graph edge carries `H` as its information, so a weak step is
  weak in the graph too; and solution remapping (Zhang, Kaess and Singh 2016)
  or TSVD stops the update along directions nothing constrains.
- Rusinkiewicz's symmetric ICP objective, `(p - q) . (n_p + n_q)`, for a
  wider basin at no cost.

A measurement from this session qualifies the degeneracy part: Gelfand's
condition number on the depth alone was about 14 on both a good stretch and
the failing one. The geometric Hessian alone does not flag the failure; the
whitened combined Hessian is the one to test.

This fits the GPU tracker of phase 5, not legacy Open3D, which offers no
place to add a feature term or read its Hessian. Until then the vote stays.

### 2.4 Loop closures by appearance, not by prediction

`fragment_graph.py` tries loop pairs near where the chain predicts and keeps
an edge only within 20 degrees and 20 cm of that prediction. On teddy the
true closures needed 40 to 105 degrees. The design finds loop candidates by
appearance (a global descriptor or bag of features over keyframes), verifies
them by feature matching with RANSAC on depth-lifted points and by colour,
and guards against symmetric objects by requiring feature or photometric
agreement on every edge.

Fix: the keyframes already carry ORB features. Match keyframes across
fragments, verify with the 3D RANSAC `pair_registration.py` already has, and
refine with coloured ICP (`registration_colored_icp`, legacy Open3D, MIT).
Give the line process the pruning job and drop the prediction gate. GNC
(GTSAM, BSD) is the upgrade if line processes do not hold.

### 2.5 No re-registration pass after the pose graph

Design 9.4: fuse with optimised poses, render the model into every frame,
re-estimate each pose against it, fuse again. It removes the last blur. This
is frame-to-model tracking, so it belongs behind the markerless switch; for
markerless scans it is the cheap last step, and the GPU raycast already
exists.

### 2.6 The printable surface is not closed on the main path

The GPU core's surface nets close the mesh; the sidecar path ends with an
open rim after `plate_cut.py` and a best-effort `fill_holes`. Screened Poisson
appears only in the Ciclop paths. The design closes every mesh with screened
Poisson from TSDF-gradient normals weighted by voxel weight, cuts a flat base
with `manifold3d` (Apache 2.0), and runs a printability gate (closed,
oriented, manifold, one solid, wall thickness, size) that says which check
failed. Where a visual hull exists, hull-interior unseen voxels count as
inside, which closes the surface with the hull rather than a smooth guess.

### 2.7 Monocular depth fusion still assumes the error is noise

`pose/metric_scale.py` fits one disparity affine from the first triangulated
pair and freezes it. Monocular error is bias that is correlated across the
frame, so averaging in a TSDF thickens and layers surfaces. The design and the
survey agree on the fix: align each frame to the model rendered at its pose
(robustly, in inverse depth, with a coarse 4x4 correction grid), keep only
pixels that two other views confirm within 1 to 2 percent, weight by
confidence and `cos(theta) / sigma(z)^2` with `sigma` proportional to `z`.

### 2.8 Turntable with the Astra (phase 3, not built)

Add to the phase 3 plan: per-pixel depth bias calibration against a flat wall
(CLAMS, Teichman 2013), a warm-up note, 10 to 30 frames per stop instead of 5
(noise falls with the square root), and the platter plane as a cap for the
base. Joint per-scan refinement of the 4 axis parameters from the depth would
estimate geometry from the scan, so it goes behind the switch; the silhouette
route is the default.

### 2.9 Colour

No colour map optimisation exists. Legacy Open3D has it
(`pipelines.color_map`, Zhou and Koltun 2014): it adjusts each keyframe's
camera against the mesh and repairs the Astra's unsynchronised colour. Lock
exposure and white balance through UVC first, and solve per-image gains from
overlaps when they cannot be locked.

### 2.10 Later: depth completion for phone imports

Prompt Depth Anything takes the phone's low-resolution LiDAR depth as a
prompt and raised ScanNet++ TSDF F-score from 0.679 (raw ARKit depth) to
0.762. Fuse completed pixels at low weight and never over measured ones.

## 3. What is deliberately not worth doing here

Both documents rule out, with reasons: DROID-SLAM, MASt3R-SLAM, BundleFusion,
BAD SLAM and BundleSDF (CUDA kernels or non-commercial licences), Gaussian
splats or neural SDFs as the surface stage (CUDA, slower, no more accurate
than a TSDF from measured depth), learned 3D registration (CUDA, room-scale
training) and a WGSL voxel-hashing rewrite (large, speed only). ORB-SLAM3
could enter as an external GPL binary producing a trajectory, but it lost
track on fr1/teddy in a 2026 re-run.

## 4. Order

1. GPU fusion of solved poses, with the integrate refinements (2.2). One
   core, the owner's GPU request, faster final fuse.
2. DA3 with known poses and intrinsics (2.1). Small change, measurable on
   TUM teddy.
3. Appearance loop closures (2.4), then the full teddy loop under 50 mm.
4. Poisson close, manifold base cut, printability gate (2.6).
5. Phase 3 on the Astra with the additions in 2.8.
6. Monocular per-frame alignment and the consistency filter (2.7).
7. The whitened hybrid tracker with plane handling, on the GPU (2.3, phase 5),
   then the re-registration pass (2.5).
8. Colour (2.9), then depth completion (2.10).

Progress (2026-12-12): the GPU core now runs in the app's fusion worker,
and its first use is item 5's turntable scan with the motor angle as the
pose (FUSION-PLAN phase 3, measured on the simulated turntable). Item 1's
other half, fusing solved poses from imports and recordings in the same
worker, is next.
