# Why the public data scans failed

2026-12-11. Each failure in [scripts/public-data](../../scripts/public-data/README.md)
traced to its cause, checked against ground truth, and set against what working
tools do. Sources: [DA3 usage notes](notes/da3-correct-usage.md) and
[RGB-D tracking notes](notes/rgbd-tracking-that-works.md).

## Verdict per engine

| Engine                             | Result                                    | Cause                                                                                                                                          | Whose fault                        |
| ---------------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| GPU core, known poses              | YCB bottle 1.0 mm median; TUM teddy clean | none                                                                                                                                           | works                              |
| RGB-D, handheld (TUM teddy)        | offset copies across 3.5 m                | frame-to-keyframe odometry with no loop closure, no pose graph, no re-fusion, no rejection of bad frames; the test also fed every second frame | engine, test made it worse         |
| RGB-D, turntable (YCB)             | no mesh                                   | the engine tracks the whole frame and is documented as moving-camera only; the still room wins                                                 | expected; known angles are the fix |
| Webcam turntable (Middlebury)      | squashed hulls                            | the geometry search starts from the stock Ciclop's level camera; these cameras look down at 30 degrees                                         | test mismatch                      |
| Webcam turntable, true geometry    | recognisable temple                       | hulls cannot carve between the columns                                                                                                         | works, within what hulls can do    |
| DA3 walk-around (Middlebury)       | fragments                                 | DA3-BASE's own poses are off: median 22 degrees, up to 169; focal 44% short                                                                    | model on hard data                 |
| DA3 walk-around (TUM teddy colour) | recognisable bear                         | DA3-BASE poses within a median 2.4 degrees over the whole loop, scale within 8%, focal right                                                   | works                              |

## Depth Anything 3

Measured against the datasets' true cameras, as relative rotation from the
first view (16 views, DA3-BASE, 504 px):

| Data                              | Rotation error, median / max | Focal               |
| --------------------------------- | ---------------------------- | ------------------- |
| Middlebury temple, default        | 21.9 / 168.9 degrees         | 676 px against 1197 |
| same, `use_ray_pose=True`         | 20.6 / 150.8                 | 654                 |
| same, `ref_view_strategy="first"` | 21.9 / 168.9                 | 676                 |
| TUM teddy, whole loop             | 2.4 / 8.8                    | 419 against 422     |
| TUM teddy, first 600 frames       | 1.8 / 3.8                    | 430 against 422     |

Our wrapper reads DA3 correctly: world-to-camera extrinsics, z-depth, and
intrinsics at the processed size matched to depth at the processed size.
Turned objects never reach DA3 (`final_engine_kind` sends them to the object
engine). What it leaves on the table:

1. **Confidence is ignored.** DA3 returns a per-pixel confidence; the official
   export drops the lowest 40 percent. We fuse every pixel.
2. **Known poses are never passed.** DA3 conditions on given extrinsics and
   intrinsics (both together; intrinsics alone do nothing). The maintainers'
   advice for object rigs is to pass the known poses. A Ciclop webcam scan has
   them from the motor.
3. **BASE is the weakest at poses.** Unposed DTU pose AUC@3: Base 60.1, Large
   70.2, Giant 94.1. Large and Giant are CC BY-NC, which needs the owner's call.
4. **Sixteen views at 504 px with 4 mm voxels** caps the detail.
5. Black backgrounds and narrow lenses degrade DA3 (issue #232). A webcam
   object scan with a real background is the good case.

## Depth camera

What working systems do and ours does not:

1. **Close loops and re-fuse.** Open3D's reconstruction system builds
   100-frame fragments with loop edges inside each, registers fragments
   globally (FPFH, RANSAC, ICP), optimises one pose graph with pruning, then
   integrates every frame again. BundleFusion and ElasticFusion do the same in
   other forms. Fusing as you go with drifting poses bakes the duplicate in.
2. **Track against the model**, not a single keyframe (KinectFusion,
   ElasticFusion, Open3D dense SLAM).
3. **Reject bad frames.** KinFu skips fusing when ICP fails; ElasticFusion
   gates on covariance; Open3D drops weak fragment matches.
4. **Full frame rate.** Projective matching assumes small steps; teddy at
   15 Hz moves about 1.4 degrees a step on average with peaks several times that.
5. **On a turntable, never track the room.** Crop to the object (cylinder over
   the platter) and take the pose from the turntable angle.

## Fix plan, in order

Corrected the same day against [FUSION-PLAN.md](../FUSION-PLAN.md), section 2.
The first version put the fragment pipeline on the default path for every
handheld import. Default pose sources may not estimate poses from depth, so:

1. **Depth camera on the Ciclop (phase 3).** Known motor angles into the GPU
   core: already 1.0 mm on YCB.
2. **Imports that carry device poses (Stray Scanner, ARKit).** Fuse at the
   poses the phone recorded, with no odometry: `rgbd/device_poses.py`. The
   old import path refined ARKit poses with odometry, which broke design
   rule 1 and could only add error to ARKit's visual-inertial tracking.
3. **Depth recordings without poses (TUM, a handheld Astra).** The fragment
   pipeline (`rgbd/fragments.py`), opt-in behind "Markerless tracking
   (experimental)" in Settings. With the switch off the scan stops with a
   `no-poses` error that names the switch. Exit check: TUM fr3 teddy against
   its ground truth, ATE under 5 cm and no visible doubling.
4. **DA3.** Drop low-confidence pixels (done: the official export's cut);
   offer Large 1.1 as a verified, opt-in download with its licence shown
   (done); on a Ciclop webcam scan pass the motor poses; measure each change
   on the TUM teddy colour session against ground truth before keeping it.
5. **Warnings from pose sources.** A mesh's shape does not reveal bad poses
   (measured: the drifted teddy scores like a good scan). Odometry fitness,
   loop residuals and DA3 confidence must feed the result's warnings.
6. **Sensor relay lifecycle fixes** from the same audit (stop during start,
   helper spawn failure, repeated recordings in one session, drain on stop,
   relay outliving the window). Done in `4382cd2`.
