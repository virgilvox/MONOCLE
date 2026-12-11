# Evaluation data, Astra Pro specifics and offline refinement for a real-time depth-camera object scanner

Research notes, current as of 2026-12-11. Scope: how to prove MONOCLE's own depth-camera core works (direct SDF tracking plus TSDF fusion, then an offline Python pass that re-fuses kept frames with corrected poses). This builds on `docs/research/notes/Real time fusion and depth models/global_consistency_and_finishing.md`, `docs/research/notes/Real time fusion and depth models/realtime_rgbd_fusion_core.md` and `docs/research/notes/MONOCLE depth cameras/sensor-drivers.md` and does not repeat them; where a point is already settled there, these notes point to it. Link checks were done on 2026-12-11 with HTTP HEAD requests (status and Content-Length). Items marked UNVERIFIED come from search summaries, secondary sources or background knowledge I could not confirm against a primary page. "Local measurement" means I ran it on the owner's M1 (macOS 12.7) in the sidecar's own Python environment (Open3D 0.19.0, OpenCV 4.10.0, CPU only).

## 1. Object-scale RGB-D datasets with ground truth, and the regression suite

### Takeaway

No currently downloadable public dataset combines a PrimeSense-class sensor, a 5 to 40 cm object, a ground-truth trajectory and a ground-truth mesh. The two that came closest are gone: the SDF-2-SDF 3D-printed object set (Kinect v1, turntable and handheld, CAD ground truth) now redirects to a group home page with no archived data, and CoRBS (Kinect v2, mocap plus scanner ground truth) returns 403 with no archived data files. What remains splits the job: TUM and ETH3D give trajectory ground truth on object orbits, synthetic data gives mesh ground truth, BOP/T-LESS gives a calibrated turntable with object models, and Redwood gives thousands of real PrimeSense object scans without ground truth. The regression suite should be ETH3D plant_1 and mannequin_head (already in the repo), TUM fr3/cabinet, and an owner-recorded Astra Pro turntable scan of a sphere and a cube.

### Cited Findings

**Redwood "A Large Dataset of Object Scans" (Choi, Zhou, Miller, Koltun 2016)**

- Licence: "The entire dataset, including both RGB-D scans and reconstructed models, is in the public domain. Any part of the dataset can be used for any purpose with proper attribution." The page says the data "was irrevocably placed in the public domain". [Redwood 3D scan page](http://redwood-data.org/3dscan/index.html)
- Sensor and format: PrimeSense Carmine, 640x480 at 30 Hz, focal length 525 on both axes, principal point (319.5, 239.5), depth registered to colour. Each scan is a zip of JPG colour and 16-bit PNG depth in millimetres; file names carry a frame number and a microsecond timestamp. [Redwood 3D scan page](http://redwood-data.org/3dscan/index.html)
- Size: 10,933 RGB-D scans, 441 reconstructed meshes, 9,131 scans in 320 categories, about 4 TB in total. Download is through the `redwood_3dscan` Python API (`download_rgbd(id)`, `download_mesh(id)`, `download_category(name)`). The repository is archived: "This project will no longer be maintained by Intel." [isl-org/redwood-3dscan](https://github.com/isl-org/redwood-3dscan)
- Ground truth: none. The meshes are reconstructions, and the page makes no ground-truth claim; some scans have no mesh. [isl-org/redwood-3dscan](https://github.com/isl-org/redwood-3dscan)
- Operators were 70 paid non-experts scanning objects "of their choosing, outside the laboratory and without direct supervision". [Redwood 3D scan page](http://redwood-data.org/3dscan/index.html)

**CoRBS (Wasenmüller, Meyer, Stricker, WACV 2016)**

- Content: 20 sequences of four scenes (Human, Desk, Electrical Cabinet, Racing Car) from a Kinect v2, with colour, depth and infrared, a ground-truth trajectory from "an external motion capture system" and scene geometry "via an external 3D scanner, each with sub-millimeter precision", all in one global frame "to enable direct evaluation without any further alignment". Raw data is 512x424 depth and 1920x1080 colour; pre-registered data is 640x480. Licence: "Creative Commons 3.0 Attribution License (CC-BY 3.0)". [CoRBS home, Wayback copy of 2022-01-31](http://web.archive.org/web/20220131183635/http://corbs.dfki.uni-kl.de/)
- Desk sequences D1 to D5 run 23.4 to 81.3 s with average rotational velocity 21.9 to 56.5 deg/s, and the listed bounding box is 1.18 x 2.32 x 0.76 m. These are desk and car scenes, not small objects. [CoRBS Desk page, Wayback](http://web.archive.org/web/20220131183635/http://corbs.dfki.uni-kl.de/desk/)
- Availability on 2026-12-11: the live site and a data file (`suppfiles/Desk/D1/D1_pre_registereddata.zip`) return HTTP 403, and the Wayback Machine has no copy of the data zips (HTTP 404). My check; treat CoRBS as unavailable unless the authors re-host it.

**SDF-2-SDF 3D-printed RGB-D object dataset (Slavcheva, Kehl, Navab, Ilic, ECCV 2016)**

- Licence CC BY 4.0. Five objects printed in multicolour sandstone on a 3D Systems ZPrinter 650 with 0.1 mm layers: bunny 15.6 x 12.1 x 15.4 cm, teddy 17.0 x 16.0 x 20.0 cm, Kenny 11.1 x 9.3 x 12.2 cm, leopard 26.0 x 9.0 x 13.8 cm, tank 20.0 x 12.7 x 6.0 cm. Ground truth is the CAD model of each print. [Dataset page, Wayback copy of 2024-11-09](http://web.archive.org/web/20241109072515/https://campar.in.tum.de/personal/slavcheva/3d-printed-dataset/index.html)
- Kinect v1 sequences: turntable "in front of a fixed camera" and handheld, 16-bit PNG depth in mm, object and table masks, and poses "estimated from a 6x6 markerboard glued to the flat tabletop beneath the object. Each individual marker is of side length 7.4cm." Also synthetic sequences (120 frames per object, a circle of radius 50 cm and a sine-wave handheld path) and an industrial stereo phase-shift sensor (0.13 mm resolution, turntable only, no ground-truth trajectories). [Dataset page, Wayback](http://web.archive.org/web/20241109072515/https://campar.in.tum.de/personal/slavcheva/3d-printed-dataset/index.html)
- Availability on 2026-12-11: the original page and the paper PDF both answer 301 to the TUM CAMP start page, and the Wayback availability API reports no snapshot of the data zips (`kinect/Kinect_Bunny_Turntable.zip`, `models/bunny_model.zip`). My check; the data has to be requested from the authors.

**TUM RGB-D (Sturm et al. 2012)**

- Licence: the dataset page states the data is under "Creative Commons 4.0 Attribution License (CC BY 4.0)" and the tools under BSD-2-Clause. [TUM RGB-D dataset page](https://cvg.cit.tum.de/data/datasets/rgbd-dataset)
- Object-like sequences, all with a motion-capture ground-truth trajectory and no ground-truth mesh. The fr3 descriptions name an Asus Xtion; fr1 was recorded with a Kinect v1 (UNVERIFIED background; the fr1/plant description names no sensor). Both are PrimeSense-family structured light. [TUM download page](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/download):
  - fr3/teddy: "moved around a teddy bear in two rounds at different heights", 80.79 s, 19.807 m, 0.248 m/s, 20.41 deg/s. Archive verified at 1,245,298,463 bytes.
  - fr3/cabinet: "moved in a circle around an office pedestal" with "little texture and structure, but ... rectangular corners and flat surfaces", 38.58 s, 8.111 m, 0.216 m/s, 10.25 deg/s. Archive verified at 507,027,217 bytes.
  - fr3/structure_texture_far: a zig-zag of wooden panels wrapped in textured foil, 31.55 s, 0.193 m/s, 4.32 deg/s. Archive verified at 520,806,553 bytes.
  - fr3/long_office_household: a large round whose end overlaps its start ("a large loop closure"), 87.09 s, 21.455 m. Archive verified at 1,483,556,251 bytes.
  - fr1/plant: "a full 360 degree walk around the plant", "suited for people interested in 3D reconstruction of objects", 41.53 s, 0.365 m/s, 27.89 deg/s, about 0.74 GB.
  - fr3/large_cabinet: a circle around a large planar cabinet, 33.98 s, 0.362 m/s, about 0.48 GB.
- Download URLs follow `https://cvg.cit.tum.de/rgbd/dataset/freiburg3/rgbd_dataset_freiburg3_<name>.tgz` and now redirect to `webshare.cvg.cit.tum.de`; the four fr3 archives above returned HTTP 200 on 2026-12-11 (my check).

**ETH3D SLAM (Schöps, Sattler, Pollefeys, CVPR 2019)**

- Rig: "synchronized global shutter cameras together with an Asus Xtion Live Pro, using the Xtion's infrared emitter together with our cameras". Depth is active stereo on two IR cameras, and "Color and depth images are recorded at exactly the same points in time". Ground truth is mostly motion capture; a few training sequences use Structure-from-Motion. There are 61 training and 35 test datasets, and the test set's ground truth is withheld behind an online leaderboard. [BAD SLAM paper](https://openaccess.thecvf.com/content_CVPR_2019/papers/Schops_BAD_SLAM_Bundle_Adjusted_Direct_RGB-D_SLAM_CVPR_2019_paper.pdf)
- Object-like training sequences: plant_1 to plant_5, plant_dark, mannequin_1 to mannequin_7, mannequin_face_1 to 3, mannequin_head, sofa_1 to 4. Object-like test sequences (no public ground truth): buddha, dino, helmet, lamp, drone, trashbin. Files follow `<name>_<mono|stereo|rgbd|imu|raw>.zip`. The page states no licence for the real sequences. [ETH3D SLAM datasets](https://www.eth3d.net/slam_datasets)
- Verified sizes on 2026-12-11 (my check): plant_1_rgbd.zip 8.1 MB, plant_2_rgbd.zip 12.9 MB, mannequin_face_1_rgbd.zip 49.6 MB, mannequin_head_rgbd.zip 93.8 MB, buddha_rgbd.zip 242.7 MB.
- In the repo: `sidecar/.eval/real/plant_1` (70 frames at 739x458, 32 MB unpacked) and `sidecar/.eval/real/mannequin_head` (664 frames, 314 MB unpacked); depth PNG scale 5000 per metre (`sidecar/monocle_eval/real.py`). The brief says TUM sequences are also under `sidecar/.eval/real`, but on 2026-12-11 only these two ETH3D folders were present.

**ICL-NUIM and Augmented ICL-NUIM (synthetic)**

- ICL-NUIM: two synthetic scenes; the living room has "3D surface ground truth together with the depth-maps as well as camera poses", the office room has trajectories only. Living room kt0 to kt3 have 1510, 967, 882 and 1242 frames (3.3, 2.1, 1.9 and 2.6 GB), in TUM-compatible PNGs with and without noise. Licence link is CC BY 3.0. `living_room_traj2_frei_png.tar.gz` verified at 429,825,445 bytes. [ICL-NUIM page](http://www.doc.ic.ac.uk/~ahanda/VaFRIC/iclnuim.html)
- Augmented ICL-NUIM (Choi et al. 2015): four new handheld trajectories (average 36 m, 88% surface coverage), a noise model with "disparity-based quantization, realistic high-frequency noise, and a model of low-frequency distortion estimated on a real depth camera", and a dense point model of the office. Per sequence: colour JPG 118 to 176 MB, noisy depth PNG 198 to 249 MB, ONI 219 to 288 MB. The noise script `simdepth.py` and its distortion model are downloadable. No licence is stated on the page (UNVERIFIED; the base ICL-NUIM is CC BY 3.0). [Redwood indoor synthetic dataset](http://redwood-data.org/indoor/dataset.html)

**Other candidates**

- Redwood Indoor LiDAR-RGBD (Park, Zhou, Koltun, ICCV 2017): public domain, five rooms (21 to 86 m²), FARO Focus 3D X330 ground truth, Asus Xtion Live sequences of 11 to 18 minutes, 3.7 to 5.5 GB per sequence. Room scale. [Download page](http://redwood-data.org/indoor_lidar_rgbd/download.html), [Licence page](http://redwood-data.org/indoor_lidar_rgbd/license.html)
- BundleFusion data: seven large scenes (60 m average trajectory, 5,833 average frames) from a Structure Sensor with iPad colour; poses are BundleFusion's own output, so there is no independent ground truth; licence CC BY-NC-SA 4.0; zips 520 MB to 1.1 GB, and `office3.zip` verified at 480,464,454 bytes. [BundleFusion project page](https://graphics.stanford.edu/projects/bundlefusion/)
- 3DMatch: scene fragments and registration benchmark built from 7-Scenes ("non-commercial use only"), SUN3D, BundleFusion and Analysis-by-Synthesis (both CC BY-NC-SA 4.0). Useful only to unit-test fragment registration. [3DMatch page](https://3dmatch.cs.princeton.edu/)
- OpenLORIS-Scene: wheeled robot with RealSense D435i and T265, ground truth from motion capture or LiDAR; site content under a BSD 4-Clause licence. Robot-scale scenes, not objects. [OpenLORIS-Scene](https://lifelong-robotic-vision.github.io/dataset/scene), [Licence file](https://raw.githubusercontent.com/lifelong-robotic-vision/lifelong-robotic-vision.github.io/master/LICENSE.md)
- BOP: data is now served from the BOP Hugging Face hub. T-LESS is CC BY 4.0 (30 texture-less industrial objects; Primesense Carmine 1.09 images in the archives, Kinect 2 and Canon on the project site). YCB-V is MIT (21 YCB objects in 92 videos). HomebrewedDB is CC0 1.0 (33 objects, Carmine 1.09 and Kinect 2, test ground truth withheld). TUD-L is CC BY-SA 4.0 and TYO-L CC BY-NC 4.0. [BOP datasets](https://bop.felk.cvut.cz/datasets/)
- Verified BOP sizes on 2026-12-11 (my check of the Hugging Face redirects): `tless_models.zip` 33.5 MB, `tless_train_primesense.zip` 2.49 GB, `tless_test_primesense_all.zip` 8.33 GB, `ycbv_models.zip` 525 MB.
- T-LESS training capture is a calibrated turntable: elevation 85° to minus 85° in 10° steps and azimuth in 5° steps, the object flipped between hemispheres, giving 18 x 72 = 1296 images per object per sensor; poses from a fiducial marker field on the turntable with RMS reprojection error 1.27 px (Carmine). Objects are 58.13 to 217.16 mm. Reconstructed models (fastfusion on the Carmine training images) differ from the CAD models by 1.01 mm on average. Captured Carmine depth differs from the aligned CAD models by about 4.5 mm mean absolute, and a linear correction d_c = 1.0247 d minus 5.19 mm cut the Carmine mean absolute error from 12.4 to 2.8 mm. [T-LESS paper](https://arxiv.org/html/1701.05498)
- BigBIRD: 125 objects, each with 600 12-megapixel images and 600 registered Carmine 1.09 point clouds with poses, merged clouds and meshes. No licence is shown on the page and I did not verify the data link. [BigBIRD](https://rll.berkeley.edu/bigbird/)
- Washington RGB-D Object Dataset: 300 objects on a turntable, "one whole rotation" at three camera heights, Kinect-style 640x480 at 30 Hz, ground-truth pose annotations, no meshes; the page is now an archival collection and states no licence. [RGB-D Object Dataset](https://rgbd-dataset.cs.washington.edu/)
- YCB-Video sensor: UNVERIFIED background that it was an Asus Xtion Pro Live; not checked against the PoseCNN paper.

### Inferences

- Sensor match. Redwood (Carmine), TUM (Xtion), T-LESS (Carmine), BigBIRD (Carmine) and the lost SDF-2-SDF set (Kinect v1) are PrimeSense-family structured light, like the Astra Pro (section 3). ETH3D is not: its depth is synchronised active stereo on global-shutter cameras, so it is easier than Astra Pro data on noise, rolling shutter and colour sync. A tracker that passes ETH3D has not yet shown it survives Astra Pro conditions; TUM is the better proxy for those.
- Dataset roles:
  - Trajectory accuracy on object orbits: TUM fr3/cabinet, fr3/teddy, fr1/plant; ETH3D plant and mannequin training sequences.
  - Loop closure stress: TUM fr3/long_office_household, ICL-NUIM kt3 (the loop-heavy sequence from the earlier notes).
  - Mesh accuracy with exact ground truth: synthetic only (ICL-NUIM living room, Augmented ICL-NUIM office, MONOCLE's own rendered fixtures). Use Choi's `simdepth.py` noise model to make rendered depth PrimeSense-like.
  - Turntable with calibrated poses and object models: T-LESS training images (one object per pose sweep, Carmine depth, marker-field poses). They are stills on a sphere of views rather than a continuous rotation, so they test the offline turntable pass and fusion, not live tracking.
  - Robustness at scale without ground truth: Redwood object scans (success rate, loop residual, mesh health).
- Recommended regression suite, small enough to run on every change (under about 1 GB in total):
  1. ETH3D plant_1 (8 MB, 70 frames, already in the repo): smoke test for tracking, fusion and SE(3) ATE.
  2. ETH3D mannequin_head (94 MB, 664 frames, already in the repo): the known failure case, since the current tracker loses track at frame 146 (`sidecar/monocle_sidecar/rgbd/scan.py`). Tests tracking-loss handling and loop closure on a low-relief object.
  3. TUM fr3/cabinet (507 MB, 38.6 s): a PrimeSense-class orbit around a planar, low-texture object with a closed circle. Tests geometric degeneracy and loop closure on the right sensor class.
  4. An owner-recorded Astra Pro turntable scan on the Ciclop of a matte sphere and a 3D-printed cube (section 6): the only test of the real sensor, the UVC colour path and the turntable mode, with shape ground truth from calipers.
  - Nightly additions: TUM fr3/teddy (two orbits at two heights, 1.25 GB), TUM fr1/plant (fast, 27.9 deg/s), ICL-NUIM living room kt3 with noise (mesh F-score plus loop), and a few T-LESS objects for the turntable pass.
- If the SDF-2-SDF authors still have the data, it is the single best fit (Kinect v1, 11 to 26 cm printed objects, turntable and handheld, CAD ground truth, CC BY 4.0) and worth an email.

### Gaps

- I could not confirm a licence for ETH3D's real sequences, Augmented ICL-NUIM, BigBIRD or the Washington dataset.
- CoRBS and SDF-2-SDF data could not be retrieved anywhere on 2026-12-11.
- I did not find a dataset with a PrimeSense-class handheld object orbit that has both trajectory and mesh ground truth and is downloadable today.

## 2. Metrics and protocols: ATE, RPE, accuracy, completeness, F-score, Chamfer, and thresholds for 5 to 40 cm objects

### Takeaway

Use SE(3)-aligned ATE RMSE (Umeyama on timestamp-matched poses, no scale) as the headline pose metric, as ETH3D does, and RPE for drift. MONOCLE's harness currently always fits a similarity transform, which hides depth-scale error for a metric sensor; it should report SE(3) ATE for depth-camera runs and the fitted scale separately. For surfaces, report precision, recall and F-score at fixed absolute thresholds (2 mm and 5 mm), the same at 1% of the object's bounding-box diagonal, and Chamfer in millimetres. Room-scale benchmarks use 3 to 30 mm thresholds, which are too loose for small objects.

### Cited Findings

- TUM `evaluate_ate.py`: associates estimated and true poses by timestamp (option `max_difference`, default 0.02, plus an `offset` option), aligns the trajectories "using singular value decomposition", and by default prints "only the RMSE absolute translational error in meters after alignment"; `scale` is a fixed factor applied to the second trajectory, not an estimated one. ATE "is well-suited for measuring the performance of visual SLAM systems". [TUM tools](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/tools)
- TUM `evaluate_rpe.py`: compares relative motion between timestamp pairs; by default all pairs (capped by `max_pairs`, default 10000); with `fixed_delta`, only pairs `delta` apart, where `delta` defaults to 1.0 and `delta_unit` to seconds (also metres, radians or frames). It prints the mean translational error and can save translational and rotational errors. RPE "is well-suited for measuring the drift of a visual odometry system". [TUM tools](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/tools)
- ETH3D SLAM ranks RGB-D methods by "SE(3) ATE RMSE": align "with a transformation in SE(3) by matching poses with the same timestamp and applying the Umeyama method", then take the RMSE of translational differences. [BAD SLAM paper](https://openaccess.thecvf.com/content_CVPR_2019/papers/Schops_BAD_SLAM_Bundle_Adjusted_Direct_RGB-D_SLAM_CVPR_2019_paper.pdf)
- MONOCLE's harness aligns with Umeyama including scale whenever three or more non-collinear frames are shared (`align_track` in `sidecar/monocle_eval/align.py`), reports `ate_rmse_mm` after that similarity (`pose_metrics` in `sidecar/monocle_eval/metrics.py`), and scores surfaces with a 5 mm F-score threshold, a 2 cm crop margin and a symmetric Chamfer taken as the mean of the two directed mean distances (`sidecar/monocle_eval/scoring.py`, `surface_metrics` in `sidecar/monocle_eval/metrics.py`).
- Tanks and Temples defines recall as the share of ground-truth points within a threshold of the reconstruction, precision as the share of reconstructed points within the threshold of ground truth, and F-score as their harmonic mean (evaluation code mirrored at [eval_tnt/evaluation.py](https://huggingface.co/spaces/paulpanwang/Diffsplat/blob/c8ad8c0d715b6c45a1191cfdc7f432ba85a2a748/extensions/RaDe-GS/eval_tnt/evaluation.py), a third-party copy). Its per-scene thresholds range from 3 mm (Family) and 5 mm (Francis) to 10 mm (Auditorium), 15 mm (Temple) and 30 mm (Palace). [Tanks and Temples leaderboard entry](https://www.tanksandtemples.org/details/6016) (threshold list via search summary; the fetched page confirmed τ = 10 mm for Auditorium)
- ASH (Open3D's voxel-block system) reports precision, recall and F-score on indoor RGB-D scenes "with a distance threshold τ = 20mm". [Dong et al., ASH](https://arxiv.org/abs/2110.00511)
- Object-reconstruction papers set the threshold relative to the object: Tatarchenko et al. use "a fraction of the side length of the reconstructed volume (e.g., 1%)", and DISN tabulates F-score at 0.5%, 1%, 2%, 5%, 10% and 20% of the volume side length (both via search summary). [Tatarchenko et al. CVPR 2019](https://openaccess.thecvf.com/content_CVPR_2019/papers/Tatarchenko_What_Do_Single-View_3D_Reconstruction_Networks_Learn_CVPR_2019_paper.pdf), [supplementary](https://lmb.informatik.uni-freiburg.de/Publications/2019/TB19/supplementary-s3d.pdf), [DISN](https://arxiv.org/pdf/1905.10711)
- How object-scale RGB-D results have been reported:
  - T-LESS compares captured Carmine depth with aligned CAD models as a mean absolute difference in mm (about 4.5 mm). [T-LESS paper](https://arxiv.org/html/1701.05498)
  - ReconstructMe reports mean and standard deviation of distance to a ground-truth scan (2.5 mm and 1.51 mm for a doll), as recorded in `realtime_rgbd_fusion_core.md` section 1.
  - Kersten et al. (ISPRS 2016) evaluate hand-held scanners, including the PrimeSense-based Structure Sensor and DPI-7, with VDI/VDE 2634 sphere and plane test bodies (section 6). [Kersten et al. 2016](https://doi.org/10.5194/isprsarchives-XLI-B5-501-2016)
- The Halmetschlager-Funek sensor study defines trueness as |d_laser minus d_offset minus mean depth| over a 20 x 20 pixel patch and 100 frames, and precision as the standard deviation after fitting a plane to remove tilt, following ISO 5725-1. [Halmetschlager-Funek dissertation, TU Wien 2019](https://repositum.tuwien.at/bitstream/20.500.12708/13769/2/Halmetschlager-Funek%20Georg%20-%202019%20-%20Autonomous%20calibration%20of%20depth%20sensors%20for...pdf)

### Inferences

- Pose protocol for MONOCLE depth-camera runs:
  - Headline: SE(3) ATE RMSE in mm, Umeyama without scale, timestamp association within 20 ms (TUM default). For TUM and ETH3D this makes the numbers directly comparable with published results (fr3 numbers in `global_consistency_and_finishing.md` section 6).
  - Diagnostic: the Sim(3) scale that the current harness already computes. For a metric sensor it should be within about 1% of 1.0; T-LESS needed a 2.47% gain on the Carmine (section 6), so a scale that far from 1 points at sensor depth bias, not tracking.
  - Drift: RPE per 1 s (TUM convention) and, for orbits, rotational RPE per 10 degrees of orbit (use `delta_unit` radians on the ground-truth path).
  - Loop closure: the residual between the first and last frame of a closed orbit (translation in mm, rotation in degrees), measured before and after the offline pass. This works without ground truth, so it also applies to Redwood and to owner scans.
  - Robustness: placed-frame ratio and longest run, which the harness already reports.
- Surface protocol for 5 to 40 cm objects:
  - Crop both meshes to the object (the harness already does this), sample about 100k to 200k points per mesh uniformly by area (30k samples is coarse for a 40 cm object at 2 mm thresholds), then compute directed distances both ways.
  - Report accuracy as the mean and 90th percentile of reconstruction-to-truth distance, completeness as the same for truth-to-reconstruction, precision, recall and F-score at τ = 2 mm and 5 mm, F-score at τ = 1% of the ground-truth bounding-box diagonal, and Chamfer in mm.
  - Rationale for the thresholds: a single Astra Pro depth quantisation step is about 1.1 mm at 0.6 m and 2.9 mm at 1 m (`sensor-drivers.md` section 3.3), the lateral edge noise is about 3 px (section 3 below), which is about 3 mm at 0.6 m, and PrimeSense-class depth against CAD is about 4.5 mm mean absolute without per-unit correction (T-LESS). So 5 mm says "the shape is right", 2 mm says "fusion averaged the noise away", and 1% of the diagonal (0.9 mm for a 5 cm cube, 6.9 mm for a 40 cm cube) keeps small and large objects on the same footing. Below about 2 mm the absolute thresholds measure sensor calibration more than the scanner.
- Keep the "tracked" and "refined" surface scores the harness already computes: tracked (aligned by the trajectory) charges pose error, refined (rigid ICP on top) isolates shape. For a metric sensor, the tracked alignment must be SE(3), or a depth-scale bias disappears into the similarity.

### Gaps

- I could not retrieve the SDF-2-SDF paper's results tables or its exact error protocol (the PDF now redirects), so I have no published per-object mm numbers for a PrimeSense-class object scanner to quote as a target.
- I did not retrieve the Tanks and Temples paper text itself, only the leaderboard and a mirrored evaluation script.
- I found no published convention for thresholds specific to 5 to 40 cm RGB-D object scans; the threshold choice above is my inference.

## 3. Orbbec Astra Pro specifics, plus Astra S, Mini, Astra+ and the SDK situation

### Takeaway

The Astra Pro is a PrimeSense-style 850 nm structured-light sensor (0.6 to 8 m, 640x480 at 30 Hz depth over USB 2.0) whose noise behaves like the Xtion and Structure Sensor: quadratic growth of error with distance, about 3 px of lateral edge noise between 0.7 and 3 m, and dropouts on several materials under bright light. Its colour is a separate UVC webcam, so there is no hardware sync, no factory registration available through the open driver, and no published latency figure; all three must be measured on the owner's unit. For 5 to 40 cm objects the 0.6 m minimum range is the binding constraint, since it caps how many pixels land on a small object. Orbbec's own store no longer lists any of the original Astra line.

### Cited Findings

**Specifications**

- Orbbec's Astra series page: structured light, 850 nm, range "0.6-8m" for the long-range models and "0.4-2m (S)", precision "±3mm @ 1m", depth "Up to 640X480@30fps", depth FOV "H58.4° V45.5°", RGB "640X480@30fps" with FOV "H63.1° V49.4°" for models other than the Pro Plus (Pro Plus: up to 1920x1080, H66.1° V40.2°), USB 2.0, average power under 2.4 W, SDK "Orbbec OpenNI SDK". The page does not break out the original Astra Pro. [Orbbec Astra series](https://www.orbbec.com/products/structured-light-camera/astra-series/)
- The Halmetschlager-Funek study lists the "Orbbec Pro" (citing Orbbec's Astra Pro specification) as 640x480, IR pattern, 0.6 to 8.0 m, USB 2.0, next to the Xtion Pro Live (0.8 to 3.5 m) and Structure IO (0.4 to 3.5+ m). [Halmetschlager-Funek dissertation, Table 2.1](https://repositum.tuwien.at/bitstream/20.500.12708/13769/2/Halmetschlager-Funek%20Georg%20-%202019%20-%20Autonomous%20calibration%20of%20depth%20sensors%20for...pdf)
- Depth unit and modes, focal length estimate (about 570 px at VGA from ZPD and ZPPS), baseline (7.5 cm), the 1 mm and 100 µm depth units, mirroring, the 1280x1024 at 7 fps mode, temperature drift (about minus 0.29 px of disparity per °C in Vila et al. 2021) and the laser-protection shutoff are already recorded in `docs/research/notes/MONOCLE depth cameras/sensor-drivers.md` sections 3.2 to 3.8.

**Noise compared with Kinect v1-class sensors**

- Halmetschlager-Funek et al. tested ten sensors on a robot with factory calibration, a laser rangefinder as reference, 20 x 20 pixel patches over 100 frames, from the closest working distance out to about 7 m in 0.5 m steps. Findings for the Orbbec Pro [Halmetschlager-Funek dissertation, section 2.2](https://repositum.tuwien.at/bitstream/20.500.12708/13769/2/Halmetschlager-Funek%20Georg%20-%202019%20-%20Autonomous%20calibration%20of%20depth%20sensors%20for...pdf):
  - Trueness degrades quadratically with distance for all sensors; structured-light sensors deteriorate markedly beyond 3 m; "three sensors (ZR300, Orbbec, Structure IO) offer an even better trueness for depth values d< 2.5m".
  - Precision also degrades quadratically; "the Structure IO and Orbbec sensors perform very similar", and below 2 m all structured-light sensors are less noisy than the Kinect v2.
  - Lateral noise: 3 px for 0.7 to 3 m and 2 px for 3 to 5 m for the Xtion, Structure IO and Orbbec alike, against 1 px for the Kinect v2. The table has no Orbbec entry below 0.7 m.
  - Materials and light: "the Orbbec completely fails to gather depth information for four out of six surfaces under bright lighting conditions" (at 1 m; the brightest condition was 535 lux with a construction spotlight), which the authors attribute to the IR camera's dynamic range and auto exposure.
  - Interference: the far-range structured-light sensors handle one or two additional sensors, except at 1.5 m with two others.
  - Error model fitted per sensor: f(d) = p0 + p1 d + p2 d². The coefficients were published on a TU Wien web page that now returns "page not found" (my check), so the Orbbec coefficients are not available.
  - Published as Halmetschlager-Funek, Suchi, Kampel, Vincze, "An Empirical Evaluation of Ten Depth Cameras", IEEE Robotics and Automation Magazine 2019. [ACIN entry](https://www.acin.tuwien.ac.at/?p=8369)
- The same study has no Kinect v1; its Xtion Pro Live and Structure IO are PrimeSense-derived, so the closest published statement is that the Orbbec matches those PrimeSense-family sensors on trueness, precision and lateral noise. [Halmetschlager-Funek dissertation, section 2.3](https://repositum.tuwien.at/bitstream/20.500.12708/13769/2/Halmetschlager-Funek%20Georg%20-%202019%20-%20Autonomous%20calibration%20of%20depth%20sensors%20for...pdf)
- PrimeSense Carmine depth on T-LESS objects at 0.53 to 0.92 m needed a 2.47% gain and a 5.19 mm offset to match CAD; mean absolute error fell from 12.4 to 2.8 mm. [T-LESS paper](https://arxiv.org/html/1701.05498)

**Intrinsics, registration, sync and latency**

- A search summary of an Orbbec forum answer says the intrinsics are not published and users must calibrate; another Orbbec FAQ gives a 75 mm baseline for the Persee and Astra series (UNVERIFIED: the forum now returns HTTP 403 to automated requests, so I could not read the threads). [Orbbec forum, Astra Mini intrinsics](https://3dclub.orbbec3d.com/t/what-are-the-intrinsic-camera-parameters-for-the-orbbec-astra-mini/1616)
- Registration through OpenNI2: Orbbec's ROS launch for the Astra Pro sets `depth_align` false and reads colour through UVC; whether the stock PS1080 driver's `IMAGE_REGISTRATION_DEPTH_TO_COLOR` targets the Pro's UVC camera is unknown. Full evidence is in `sensor-drivers.md` sections 3.4 and 3.5; nothing newer was found.
- Sync: no hardware sync, OpenNI timestamps start at a "time-zero" on the first frame, and Orbbec's ROS driver stamps both streams with host arrival time (`sensor-drivers.md` section 3.7). The forum thread reporting colour lagging depth now returns HTTP 403 (my check), and I found no published latency number. [Orbbec forum thread](https://3dclub.orbbec3d.com/t/astra-pro-depth-and-color-are-not-synced/1861)
- Why it matters: BAD SLAM rendered colour at the midpoint between two depth frames (the worst case) and with Kinect v1 rolling-shutter readout times of "ca. 30.5 ms for the depth camera and ca. 26.1 ms for the color camera"; "both evaluated effects significantly degrade the SLAM results when not modeled". [BAD SLAM paper](https://openaccess.thecvf.com/content_CVPR_2019/papers/Schops_BAD_SLAM_Bundle_Adjusted_Direct_RGB-D_SLAM_CVPR_2019_paper.pdf)

**Other Astra models and the SDK**

- Astra S: 0.4 to 2 m. [Orbbec Astra series](https://www.orbbec.com/products/structured-light-camera/astra-series/)
- Astra Mini Pro (long range) 0.6 to 5 m and Astra Mini S Pro (short range) 0.4 to 2 m; both 640x480 at 30 Hz depth, depth FOV H58.4° V45.5°, RGB 640x480 at 30 Hz (H62° V49°), precision "≤0.3%@1m", USB 2.0, "Orbbec OpenNI SDK", 84.9 x 20 x 19.92 mm, 35 g. [Orbbec Astra Mini series](https://www.orbbec.com/products/structured-light-camera/astra-mini-series/)
- An Astra Mini S datasheet and store listing give 0.35 to 1 m and ±3 mm at 1 m (via search summary; conflicts with the 0.4 to 2 m above; UNVERIFIED which applies to which hardware revision). [Astra Mini S datasheet](https://manualmachine.com/orbbec/astraminis/24874537-datasheet)
- Astra+: 0.6 to 8 m, depth "Up to 1280X1024@30fps, 640X480@30fps", depth FOV H58.4° V45.5°, RGB "Up to 1920X1080@30fps" at H69.2° V52°, precision "≤0.3%@1m", USB 3.0 Type-C (USB 2.0 also supported), under 3.5 W, SDK "Orbbec SDK". The page calls it "the successor to Orbbec's successful Astra Series". [Orbbec Astra+](https://www.orbbec.com/?p=13521)
- SDK status: Orbbec SDK v2 lists Astra 2, Astra Mini Pro and Mini S Pro, marks Astra+ and Astra Pro Plus as not supported, and does not list the original Astra Pro; macOS support covers only newer UVC-protocol devices (`sensor-drivers.md` section 2).
- Store status on 2026-12-11: `store.orbbec.com/products/` pages for astra, astra-s, astra-pro, astra-pro-plus, astra-mini, astra-mini-s and astra-plus all return HTTP 404, and the store's structured-light category lists only Astra 2 and Astra Mini Pro (my check). [Orbbec store](https://store.orbbec.com/)

### Inferences

- Pixel budget at the minimum range. With f ≈ 570 px at VGA, one depth pixel covers about 1.05 mm at 0.6 m and 1.75 mm at 1.0 m. A 5 cm object at 0.6 m spans about 48 pixels; a 40 cm object spans about 380 pixels, while the depth image covers about 0.67 m at 0.6 m (from the 58.4° FOV). So 40 cm objects fit at the near limit, and 5 cm objects are a 48-pixel blob whose edges carry about 3 px (3 mm) of lateral noise. Small-object detail is bounded by the sensor, not the fusion.
- Close range. Below about 0.6 m the Astra Pro returns no depth (and the laser-protection logic may switch the emitter off, per `sensor-drivers.md` section 3.3). The Astra S and Mini S Pro reach 0.4 m, which gives 1.5 times the linear resolution on a small object (about 0.7 mm per pixel). For a 5 to 15 cm object, a short-range unit is the better sensor; for the owner's Astra Pro, the UI should hold the object at 0.6 to 0.8 m and say why.
- Lighting. The bright-light failure (four of six materials at 1 m) means scans near a window or under a strong lamp will lose depth. The capture UI should report the valid-depth ratio inside the object box live, and the regression scan in section 6 should be recorded under ordinary room light.
- Depth scale. A 2 to 3% gain error is plausible for this sensor class (T-LESS needed 2.47% on the Carmine; TUM applied 1.031 to 1.035 per camera, per `realtime_rgbd_fusion_core.md` section 5). Because x and y are computed from z, a gain error scales the whole object, so a sphere of known diameter (section 6) measures it directly. Calibrate a per-unit gain and offset once and store it with the intrinsics.
- Latency calibration plan (inference, nothing published): pair frames on one monotonic host clock, then estimate the constant offset by recording a fast pan across a high-contrast vertical edge and finding the time shift that maximises the agreement between depth edges and colour edges. Until it is measured, keep tracking geometry-only and use colour only for texturing from frames where the camera is nearly still, as `realtime_rgbd_fusion_core.md` section 5 already recommends.
- Turntable advantage. With the Ciclop, the camera is still and only the object moves, so colour-depth latency becomes a slow, known rotation. At 10°/s a 33 ms offset is 0.33° of rotation, about 0.6 mm at a 10 cm radius, well below the depth noise.

### Gaps

- No published Astra Pro noise coefficients are retrievable (the TU Wien page is gone), and I found no peer-reviewed characterisation that compares the Astra Pro directly with a Kinect v1.
- No published colour-to-depth latency, factory intrinsics or factory extrinsics for the Astra Pro; the Orbbec forum, the main informal source, is no longer readable by automated clients.
- Whether the stock OpenNI2 driver's depth-to-colour registration works with the Pro's UVC camera remains untested.
- Orbbec has published no end-of-life notice I could find for the original Astra line; the store delisting is the only signal.

## 4. Offline re-integration: de-integration math, frame management, rebuild cost and frame storage

### Takeaway

BundleFusion's de-integration is the exact algebraic inverse of a weighted running average, but only if four things hold: per-voxel weights are never capped, the same depth image, intrinsics and pose are replayed bit for bit, the same truncation rule is applied, and colour uses a weighted mean rather than an exponential average (BundleFusion's released code breaks this last one). Its frame manager keeps an integrated pose and an optimised pose per frame and, for every new input frame, de-integrates and re-integrates the 10 frames whose poses moved most. For an object scan of hundreds of frames, a full rebuild from stored frames is cheap enough that the offline pass should simply rebuild; incremental de-integration only matters for live correction. Store every frame's raw depth losslessly; colour can be JPEG.

### Cited Findings

**Integration and de-integration (paper)**

- Integration: D'(v) = (D(v)W(v) + w_i(v)d_i(v)) / (W(v) + w_i(v)), W'(v) = W(v) + w_i(v), where d_i is the projective (z-axis) distance between voxel and depth sample and w_i the sample weight. De-integration: D'(v) = (D(v)W(v) minus w_i(v)d_i(v)) / (W(v) minus w_i(v)), W'(v) = W(v) minus w_i(v). The two operations are made "symmetric; i.e., one inverts the other". [BundleFusion paper, section 5.2](https://arxiv.org/abs/1604.01093)
- Each frame "is stored with its associated depth and color data, along with two poses: its integrated pose, and its optimized pose". Frames are sorted by ||s ∗ t_int minus s ∗ t_opt||₂ with Euler angles in radians, translations in metres and s = (2, 2, 2, 1, 1, 1); "For each new input frame, we de-integrate and integrate the Nfix = 10 frames from the top of the list". [BundleFusion paper, section 5.3](https://arxiv.org/abs/1604.01093)

**Integration and de-integration (released code)**

- One templated kernel does both (`integrateDepthMapKernel<deIntegrate>`). Per voxel: project the voxel to an integer pixel (`cameraToKinectScreenInt`), read the depth there, require valid depth and colour and depth below `m_maxIntegrationDistance`, compute sdf = depth minus z, and update only if |sdf| < truncation. The sample weight formula is computed and then overridden: `weightUpdate = 1.0f; //TODO remove that again`. [CUDASceneRepHashSDF.cu](https://github.com/niessner/BundleFusion/blob/master/FriedLiver/Source/DepthSensing/CUDASceneRepHashSDF.cu)
- Integrate branch: sdf_new = (sdf_cur·w_cur + sdf_old·w_old) / (w_cur + w_old), weight_new = min(m_integrationWeightMax, w_cur + w_old); colour is an exponential blend, `0.2f * currColor + 0.8f * oldColor`, rounded to 8 bits. De-integrate branch: sdf_new = (sdf_old·w_old minus sdf_cur·w_cur) / (w_old minus w_cur), weight_new = max(0, w_old minus w_cur), colour = (old·w_old minus cur·w_cur) / (w_old minus w_cur); if the weight falls to 0.001 or below the voxel is reset to sdf 0, weight 0, colour 0. [CUDASceneRepHashSDF.cu](https://github.com/niessner/BundleFusion/blob/master/FriedLiver/Source/DepthSensing/CUDASceneRepHashSDF.cu)
- Truncation grows with depth: t(z) = m_truncation + m_truncScale·z. Defaults: `s_SDFVoxelSize = 0.010f`, `s_SDFTruncation = 0.06f`, `s_SDFTruncationScale = 0.02f`, `s_SDFMaxIntegrationDistance = 3.0f`, `s_SDFIntegrationWeightSample = 1`, `s_SDFIntegrationWeightMax = 99999999`, integration and raycast at 320x240, `s_maxFrameFixes = 10` ("max number of frames reintegrated per frame"), `s_topNActive = 30`, `s_minPoseDistSqrt = 0.0f`. [VoxelUtilHashSDF.h](https://github.com/niessner/BundleFusion/blob/master/FriedLiver/Source/DepthSensing/VoxelUtilHashSDF.h), [zParametersDefault.txt](https://github.com/niessner/BundleFusion/blob/master/FriedLiver/zParametersDefault.txt)
- Frame manager (`TrajectoryManager::generateUpdateLists`): rotation components of the 6-vector pose are multiplied by `m_featureRescaleRotToTrans = 2.0f`, the distance is the squared L2 norm of the difference, integrated frames are sorted by descending distance, and the re-integration queue is topped up to `m_topNActive` with frames whose distance exceeds `m_minPoseDistSqrt`. A frame whose optimised transform becomes invalid (first element minus infinity, for example after a chunk fails verification) goes to a de-integrate list; a frame that gains a valid transform goes to an integrate list. [TrajectoryManager.cpp](https://github.com/niessner/BundleFusion/blob/master/FriedLiver/Source/TrajectoryManager.cpp)
- Licence of this code: CC BY-NC-SA 4.0 (recorded in `global_consistency_and_finishing.md` section 1). The equations can be reimplemented; the code cannot be copied into MONOCLE.

**Storage and memory in published systems**

- BundleFusion: "The most significant required memory resides in RAM (CPU), i.e., 20GB for Apt 0. It stores all RGB-D frames and depends linearly on the length of the sequence"; GPU memory for the same sequence is 5.3 GB at 4 mm voxels and 1.9 GB at 1 cm. A 14,785-frame SUN3D sequence needed 34.7 GB of CPU memory and 7.3 GB of GPU memory. It records to a compressed `.sens` format (`s_recordCompression = true`). [BundleFusion paper](https://arxiv.org/abs/1604.01093), [zParametersDefault.txt](https://github.com/niessner/BundleFusion/blob/master/FriedLiver/zParametersDefault.txt)
- BundleFusion's released data stores JPG colour and 16-bit PNG depth in millimetres per frame plus a pose text file. [BundleFusion project page](https://graphics.stanford.edu/projects/bundlefusion/)
- Redwood stores JPG colour and 16-bit PNG depth in mm. [Redwood 3D scan page](http://redwood-data.org/3dscan/index.html). TUM and ETH3D store PNG colour and 16-bit PNG depth at 5000 units per metre (`sidecar/monocle_eval/real.py`).
- Open3D's reconstruction system reads the colour and depth image files from the dataset folder in each stage and re-reads all of them for the final "integrate scene" step; its intermediate products are fragment point clouds and pose graphs (stage list in `global_consistency_and_finishing.md` section 1). [Open3D system overview](https://www.open3d.org/docs/release/tutorial/reconstruction_system/system_overview.html)
- Open3D 0.19 has no de-integration call: `ScalableTSDFVolume` exposes only `integrate`, `extract_*`, `reset`, `sdf_trunc`, `voxel_length` and `color_type`, and the tensor `VoxelBlockGrid` exposes `integrate`, `ray_cast`, `extract_*`, `attribute`, `voxel_coordinates_and_flattened_indices`, `hashmap`, `save` and `load` (local check with `dir()`). This settles the open question in `global_consistency_and_finishing.md` section 1.

**Rebuild cost**

- WebGPU on the owner's M1: integrating one 640x480 frame into a dense 256³ grid takes about 4 ms and raycasting about 6.7 ms (`docs/research/notes/Real time fusion and depth models/local_webgpu_measurements.md`).
- Open3D CPU, local measurement (M1, Open3D 0.19, ground-truth poses, 739x458 ETH3D frames, depth fused only up to the cap shown, per-frame time includes building the RGBD image):
  - plant_1, 70 frames, depth cap 1.5 m: legacy `ScalableTSDFVolume` 45.2 ms per frame at 4 mm voxels (16 mm truncation; 4.0 s total) and 82.7 ms at 2 mm (8 mm truncation; 7.1 s total); tensor `VoxelBlockGrid` on CPU 5.9 ms per frame at 4 mm (0.43 s total) and 10.4 ms at 2 mm (0.75 s total), truncation 4 voxels, 8³ blocks. Mesh extraction 0.05 to 0.81 s.
  - mannequin_head, first 300 frames, depth cap 1.2 m (median scene depth is 2.9 m, so most background is cut; 58 frames had no depth inside the cap): legacy 4.8 ms per frame at 4 mm (1.4 s total) and 12.5 ms at 2 mm (3.9 s total); tensor 2.6 ms at 4 mm and 5.3 ms at 2 mm (0.63 s and 1.21 s total). Mesh extraction 0.02 to 0.17 s.
  - Cost scales with the number of valid depth pixels inside the cap, not with the image size, which is why the two sequences differ by up to 10 times.
- Storage, local measurement on the same frames (739x458; one mid-sequence frame each; OpenCV 4.10 encoders):
  - 16-bit depth PNG: 123 to 191 KiB at compression level 1 to 3 (19 to 29% of the 661 KiB raw frame), encoding in 11 to 18 ms; level 9 saves only another 5 to 9% and takes 134 to 252 ms.
  - Colour: PNG level 1 is 362 to 389 KiB (of 992 KiB raw) in 22 to 33 ms; JPEG quality 90 is 30 to 40 KiB and quality 95 is 51 to 64 KiB, each in 1 to 4 ms.
  - Decoding one colour PNG plus one depth PNG takes 14 to 19 ms.
  - Caveat: ETH3D depth is active stereo; Astra Pro depth is quantised structured light with different hole and edge statistics, so its PNG ratio needs measuring on real captures.

### Inferences

- Exactness conditions for MONOCLE's own TSDF (TypeScript reference and WebGPU):
  1. No weight cap. KinectFusion's W = min(W + w, W_η) moving average cannot be inverted once the cap is hit. If a cap is wanted for live adaptivity, apply it only at render time (clamp the weight used for display), not in the stored sums.
  2. Store per voxel the running sums, or the mean and the weight, in f32. f16 storage (which the WebGPU adapter supports) makes repeated subtract-and-add drift; with f16 the offline pass should rebuild, not de-integrate.
  3. Replay the identical inputs: the same raw depth (lossless), the same depth preprocessing, the same intrinsics, and the integrated pose stored as the exact f32 matrix that was used. Any bilateral filtering used for tracking must not touch the depth that is integrated (KinectFusion already integrates raw depth).
  4. Use the same per-sample weight function at both times. If weights depend on depth or angle (`realtime_rgbd_fusion_core.md` section 5 suggests w ∝ cos θ / z²), recompute them from the stored depth, never from the current model.
  5. Colour as a weighted mean with the same weights. BundleFusion's 0.2/0.8 blend is not invertible by its own de-integration formula, which slowly corrupts colour under repeated re-integration.
  6. Allocation symmetry: in a sparse (block-hashed) grid, de-integration must visit the same blocks the integration touched. A dense box volume for objects avoids the issue.
  7. Reset voxels whose weight reaches about zero (BundleFusion uses 0.001), and rebuild from scratch periodically to clear accumulated rounding.
- Live frame management for MONOCLE (if live correction is built): keep BundleFusion's lists (integrate, de-integrate, re-integrate), its distance with rotations scaled by 2 (radians against metres), and a budget of Nfix frames per input frame. For objects, rotations dominate (an orbit moves the camera by about 0.6 m at a 0.6 m radius but the loop error shows up as a few degrees), so the factor of 2 may be too small; tune it on the regression orbits.
- Offline pass: rebuild from scratch. An object scan of 600 to 1,800 frames (20 to 60 s at 30 Hz) rebuilds in about 2.4 to 7 s on the GPU at about 4 ms per frame, and on the CPU in about 3 to 20 s with Open3D's tensor `VoxelBlockGrid` at 2 mm (5 to 10 ms per frame measured above), or 8 s to about 2.5 minutes with the legacy `ScalableTSDFVolume` (13 to 83 ms per frame). The sidecar's current fusion uses the legacy class (`sidecar/monocle_sidecar/fusion/tsdf_volume.py`), so switching the offline rebuild to the tensor class is a cheap speed-up of about 2 times (mannequin_head) to 8 times (plant_1) in these runs. De-integration buys nothing offline at these sizes.
- Frame storage arithmetic for the Astra Pro (scaled from the measurements above by pixel count, so approximate): raw 640x480 uint16 depth is 600 KiB per frame and raw RGB colour 900 KiB, so a 60 s scan at 30 Hz (1,800 frames) is about 2.6 GB raw, too much to hold in renderer memory. With depth as level-1 PNG (about 110 to 175 KiB) and colour as JPEG quality 95 (about 45 to 60 KiB) the same scan is roughly 0.3 to 0.4 GB, and both encoders fit a 30 Hz budget on one worker thread (about 12 to 17 ms per depth frame, 1 to 2 ms per colour frame). BundleFusion's 20 GB for 8,560 frames (about 2.3 MB per frame) is consistent with raw frames held in RAM.
- What to keep:
  - Every depth frame, lossless (16-bit PNG, or raw with a fast lossless codec). Depth is what gets re-fused and what loop verification reads.
  - Colour: every frame as JPEG at quality 90 to 95 is enough for colour-weighted ICP and verification; additionally keep the sharpest frame per 10 to 15 degrees at full quality for texturing (`global_consistency_and_finishing.md` section 4).
  - Per frame: timestamp (host monotonic), the tracker's pose, a tracking-quality flag, and later the integrated and optimised poses.
  - Keyframes only is not enough for re-fusion: Skanect's "Key Frames" mode cannot rebuild meshes (`realtime_rgbd_fusion_core.md` section 1), and BundleFusion re-integrates every frame.

### Gaps

- I did not measure de-integration drift in f32 against f16 on WebGPU; the drift claim is an inference.
- BundleFusion's paper does not say why colour uses an exponential blend while de-integration assumes a weighted mean; the asymmetry is what the code shows, and its visual effect was not measured.

## 5. Loop closure for object orbits: detection, verification, fragments, robust pose graphs and tools on macOS 12 arm64

### Takeaway

An orbit returns to its start by design, so candidate loops can come from pose proximity alone (camera centre and viewing direction close to an earlier frame, with a minimum index gap), followed by geometric verification. Verify with two checks: overlap and residual after ICP (Open3D's information-matrix overlap test), and a free-space-violation test in the style of Huber and Hebert, which catches the wrong-side and flipped alignments that overlap alone accepts. Then solve a pose graph with odometry edges as certain and loop edges as uncertain under a line process (Open3D, already bundled) or dynamic covariance scaling or GNC (GTSAM 4.3), and re-fuse. Open3D's line-process weight scales with the square of `max_correspondence_distance`, whose 7.5 cm default is room scale and must be shrunk for objects.

### Cited Findings

**Line process as implemented in Open3D (Choi, Zhou, Koltun 2015)**

- Energy per edge: residual += l_ij · eᵀ Λ e + μ (√l_ij minus 1)², where e is the 6-vector edge error, Λ the information matrix and l_ij the edge confidence. Only edges flagged `uncertain` get a line process; certain edges must have confidence 1.0. [Open3D GlobalOptimization.cpp](https://github.com/isl-org/Open3D/blob/main/cpp/open3d/pipelines/registration/GlobalOptimization.cpp)
- Closed-form update from dE/dl = 0: l_ij = (μ / (μ + eᵀ Λ e))². After optimisation, uncertain edges with l_ij at or below `edge_prune_threshold` are removed (`CreatePoseGraphWithoutInvalidEdges`). [Open3D GlobalOptimization.cpp](https://github.com/isl-org/Open3D/blob/main/cpp/open3d/pipelines/registration/GlobalOptimization.cpp)
- μ = preference_loop_closure × max_correspondence_distance² × (mean over edges of Λ(5,5)), where Λ(5,5) is the number of correspondences behind that edge ("see Section 5 in [Choi et al 2015]"). [Open3D GlobalOptimization.cpp](https://github.com/isl-org/Open3D/blob/main/cpp/open3d/pipelines/registration/GlobalOptimization.cpp)
- `GlobalOptimizationOption` defaults: max_correspondence_distance 0.075, edge_prune_threshold 0.25, preference_loop_closure 1.0, reference_node minus 1. [GlobalOptimizationConvergenceCriteria.h](https://github.com/isl-org/Open3D/blob/main/cpp/open3d/pipelines/registration/GlobalOptimizationConvergenceCriteria.h). The reconstruction system's own preferences (0.1 for loops inside fragments, 5.0 for fragment registration) and its fragment registration checks (overlap at least 0.3, identity rejected) are in `global_consistency_and_finishing.md` section 1.

**Switchable constraints and dynamic covariance scaling**

- Switchable constraints (Sünderhauf and Protzel 2012) minimise Σ‖f(x_i, x_i+1) minus z_i,i+1‖²_Σ + Σ‖Ψ(s_ij)(f(x_i, x_j) minus z_ij)‖²_Λ + Σ‖1 minus s_ij‖²_Ξ, adding one switch variable s_ij ∈ [0, 1] per loop edge, which "increases computation cost of each iteration". [Agarwal et al., ICRA 2013](https://www.ipb.uni-bonn.de/wp-content/papercite-data/pdf/agarwal13icra.pdf)
- Dynamic covariance scaling (DCS) solves the switch in closed form: s = min(1, 2Φ / (Φ + χ²_l)), with Φ := Ξ⁻¹ and χ²_l the loop edge's current error; the edge's information matrix is scaled by s². With Φ = 1 and no cap at 1 it resembles the Geman-McClure weight 1/(1 + x²)². The experiments use Φ = 1 throughout, on Manhattan3500, Intel Research, City10000, Sphere2500, CityTrees10000 and Victoria Park, in g2o with Gauss-Newton. [Agarwal et al., ICRA 2013](https://www.ipb.uni-bonn.de/wp-content/papercite-data/pdf/agarwal13icra.pdf)

**Free-space verification (Huber and Hebert)**

- Visibility consistency: for a correct registration two surfaces "have similar range values wherever they overlap". A free space violation (FSV) "occurs when a region of S_j blocks the visibility of S_i from C_i"; an occupied space violation occurs when a region of S_j that ought to be observed by C_i is not. FSVs are found with two z-buffers rendered from C_i and the per-pixel difference D_ij(k) = Z_j(k) minus Z_i(k). [Huber and Hebert 2001](https://www.cs.hunter.cuny.edu/~ioannis/3DP_F03/PAPERS/CMU/HEBERT/huber_daniel_f_2001_1.pdf)
- The FSV fraction: with threshold t_ss, overlapping pixels are "same surface" if |D| ≤ t_ss, FSV when the other surface lies in front by more than t_ss, and "don't care" when it lies behind; F(S_i, S_j) = |FSV| / (|FSV| + |SS|), symmetrised as the maximum of both directions, and the match is accepted if F < t_f. A model is globally consistent if every connected pair passes. The journal version is Image and Vision Computing 21(7), 2003. [Huber and Hebert 2001](https://www.cs.hunter.cuny.edu/~ioannis/3DP_F03/PAPERS/CMU/HEBERT/huber_daniel_f_2001_1.pdf), [CMU RI listing](https://www.ri.cmu.edu/publications/fully-automatic-registration-of-multiple-3d-data-sets)

**BundleFusion's verification thresholds (for scale)**

- `s_verifySiftErrThresh 0.075`, `s_verifyOptErrThresh 0.05`, dense projective correspondences within `s_projCorrDistThres 0.15` m and normal dot product above 0.97, colour difference below 0.1, dense depth range 0.5 to 4.0 m, verification at 80x60. [zParametersBundlingDefault.txt](https://github.com/niessner/BundleFusion/blob/master/FriedLiver/zParametersBundlingDefault.txt). These are room-scale values.

**Solvers available on macOS 12 arm64**

- GTSAM 4.3.0's Python wrapper exposes `GncParams` (with `GncLMParams` and `GncGaussNewtonParams`), `GncLossType`, `GncScheduler`, `GncOptimizer`, and robust noise models `Huber`, `Cauchy`, `Tukey`, `Welsch`, `GemanMcClure`, `DCS` and `L2WithDeadZone`. [gtsam nonlinear.i at 4.3.0](https://github.com/borglab/gtsam/blob/4.3.0/gtsam/nonlinear/nonlinear.i), [gtsam linear.i at 4.3.0](https://github.com/borglab/gtsam/blob/4.3.0/gtsam/linear/linear.i). Its cp312 universal2 wheel has a real macOS 11 load floor, and there is no Windows wheel (`docs/research/notes/Real time fusion and depth models/native_libraries.md`).
- pyceres 2.5 exposes `TrivialLoss`, `HuberLoss`, `SoftLOneLoss` and `CauchyLoss` [pyceres loss_functions.h at v2.5](https://github.com/cvg/pyceres/blob/v2.5/_pyceres/core/loss_functions.h); its pose-graph example builds edges with `pycolmap.cost_functions.MetricRelativePoseErrorCost` and an `EigenQuaternionManifold` [test_PGO.ipynb at v2.5](https://github.com/cvg/pyceres/blob/v2.5/examples/test_PGO.ipynb). pycolmap 3.11.1, the newest with a macOS 11 floor, names the relative-pose cost `RelativePosePriorCost` [pycolmap 3.11.1 cost_functions.cc](https://github.com/colmap/colmap/blob/3.11.1/src/pycolmap/estimators/cost_functions.cc). Wheel floors are in `native_libraries.md`.
- Open3D 0.19 legacy (already bundled) exposes `PoseGraph`, `PoseGraphEdge` (with `uncertain` and `confidence`), `GlobalOptimizationLevenbergMarquardt`, `GlobalOptimizationGaussNewton`, `GlobalOptimizationOption` and `get_information_matrix_from_point_clouds` (local check with `dir()`).

### Inferences

- Candidate detection for orbits (no place recognition needed):
  1. For each keyframe k, find earlier keyframes j with index gap above about 2 s of capture, camera-centre distance under about 0.25 times the orbit radius, and optical-axis angle under about 20 to 30 degrees. For a closed orbit this fires near the end of each revolution and between rings at different heights.
  2. Cap candidates per keyframe (for example the three nearest) so the verification cost stays bounded.
- Verification, cheapest first:
  1. Point-to-plane or coloured ICP on the object crop from the odometry-implied initial pose, with an object-scale correspondence gate (2 to 3 times the voxel, so 4 to 12 mm for 2 to 4 mm voxels).
  2. Overlap: Open3D's information-matrix overlap Λ(5,5) / min(|P_i|, |P_j|) of at least 0.3, as in its fragment registration.
  3. Residual: inlier RMSE under about the depth noise at that range (2 to 4 mm at 0.6 to 1 m for the Astra Pro).
  4. Free space: render both frames' depth (or the two fragments' TSDF surfaces) into each camera and compute Huber's FSV fraction with t_ss of about 2 to 3 times the depth noise (about 5 to 10 mm). Reject if F is above about 0.05 to 0.1. This is the test that catches a loop that aligns the front of the object to its back, which can have high overlap and low ICP residual on symmetric objects. The two thresholds here are my starting points, not published values.
  5. Optionally, BundleFusion-style dense photometric and geometric agreement at 80x60 for textured objects.
- Fragments for objects: at typical handheld orbit speeds of 10 to 20 deg/s (TUM fr3/cabinet and fr3/teddy), a 30 to 50 frame fragment (1 to 1.7 s) spans 10 to 35 degrees of orbit, so a 360-degree orbit gives about 10 to 36 fragments and loops occur only between fragments at matching orbit angles. Register adjacent fragments from odometry, test only pose-proximity candidate pairs (not all pairs) with the verification chain above, and keep all-pairs FPFH plus RANSAC as the fallback when odometry was lost (the `global_consistency_and_finishing.md` section 1 recipe).
- Pose graph settings for objects in Open3D: set max_correspondence_distance to the ICP gate actually used (for example 0.006 m rather than 0.075 m). Because μ scales with its square, leaving 0.075 m makes μ about 150 times larger than intended at 6 mm, so the line process would almost never down-weight a bad loop. Keep edge_prune_threshold 0.25 and preference_loop_closure near 1 to 5, and tune both on the regression suite.
- Choosing a solver:
  - Open3D legacy line process: already shipped, closed-form per-edge weights, prunes edges. Default choice.
  - GTSAM 4.3 with `DCS` or `GemanMcClure` noise models on `BetweenFactorPose3` loop edges, or `GncOptimizer` with the truncated-least-squares loss when outlier loops are many: the most capable, but no Windows wheel.
  - pyceres 2.5 with `CauchyLoss` or `HuberLoss` on relative-pose costs: cross-platform, but the ready-made relative-pose cost comes from pycolmap, whose naming changed between 3.11.1 and later versions; writing the 6-DOF residual as a Python cost function is possible but slow (fine for under a few hundred nodes). UNVERIFIED that pyceres 2.5 and pycolmap 3.11.1 interoperate in one environment.
  - All three are robust kernels on loop edges with odometry edges kept quadratic, which is the structure Choi, Sünderhauf and Agarwal share. For object orbits with tens of fragments, solver speed is irrelevant; correctness of the verification step matters more.
- Turntable rings use the axis-constrained model from `global_consistency_and_finishing.md` section 3; the verification chain above still applies to the last-to-first loop edge.

### Gaps

- I could not retrieve the Choi 2015 PDF (still 403), so the line-process formulas are quoted from Open3D's implementation, which cites the paper's equations.
- I found no published FSV thresholds for structured-light object scans; Huber and Hebert's paper gives the method, and the numbers above are starting points to tune.
- The pyceres 2.5 plus pycolmap 3.11.1 combination was not installed or tested here.

## 6. Turntable evaluation without a ground-truth mesh: calibration objects and self-consistency

### Takeaway

Use the coordinate-metrology approach: scan objects whose shape is known exactly and score the fitted primitives. VDI/VDE 2634 Part 2 defines the parameters (probing error of size and of form on a sphere, sphere-spacing error, flatness error on a plane), and Kersten et al. applied them to PrimeSense-based hand-held scanners. For MONOCLE on the Ciclop, a matte sphere measured with calipers and a 3D-printed cube give radius error, sphericity, flatness, face angles and size. A marker board on the platter gives ground-truth poses, as T-LESS and the SDF-2-SDF set did, and a closed-revolution residual gives a ground-truth-free consistency check.

### Cited Findings

- VDI/VDE 2634 Part 2 parameters as applied by Kersten et al.: probing error size PS, "the difference between the measured diameter and the diameter of the calibrated sphere"; probing error form PF, "the range of the radial distance between the measured points and a best-fit sphere", with the sphere fitted by least squares with free radius; sphere-spacing error SD, from "the difference between the measured and calibrated values of the distance between the centers of two spheres"; and flatness measurement error RE, "the range of the signed distances of the measurement point from the best-fit plane". [Kersten et al., ISPRS Archives XLI-B5, 2016](https://doi.org/10.5194/isprsarchives-XLI-B5-501-2016)
- Kersten et al.'s test bodies: a cross-shaped body with five spheres of 65 mm diameter (calibrated centre distances of about 240 to 456 mm in their sphere-spacing plot), and a 300 x 300 mm granite slab; spheres were sprayed with lime for a homogeneous grey surface. In the probing-error discussion the PrimeSense-based Structure Sensor "shows similar amazingly good noise behaviour; here with only 4 mm", while the DPI-7 results "oscillate ... from approx. 10mm" (text extracted from the PDF with figure labels interleaved, so the exact attribution of these two numbers to PF is my reading). The authors conclude that the "instrument scale was not precisely determined for some hand-held scanners". [Kersten et al. 2016](https://doi.org/10.5194/isprsarchives-XLI-B5-501-2016)
- T-LESS obtained turntable ground-truth poses from a marker field fixed to the turntable (extended up its sides for low elevations), with RMS reprojection 1.27 px on the Carmine, and fitted a per-sensor linear depth correction that cut the Carmine's mean absolute depth error from 12.4 to 2.8 mm. [T-LESS paper](https://arxiv.org/html/1701.05498)
- SDF-2-SDF obtained ground-truth poses for both its turntable and handheld Kinect v1 sequences from "a 6x6 markerboard glued to the flat tabletop beneath the object", markers 7.4 cm on a side, and used printed objects with CAD files as shape ground truth. [Dataset page, Wayback](http://web.archive.org/web/20241109072515/https://campar.in.tum.de/personal/slavcheva/3d-printed-dataset/index.html)
- Axis calibration options for the turntable (ChArUco on the platter, circle fits, data-driven screw axis) are in `global_consistency_and_finishing.md` section 3.

### Inferences

- Calibration objects for 5 to 40 cm scans:
  - A matte sphere of known diameter, ideally 40 to 80 mm (a table-tennis ball at 40 mm, a billiard ball at 57.2 mm, or a painted steel ball). Measure the diameter with calipers at several orientations. Glossy or chrome spheres will drop out, given the material results in section 3.
  - A 3D-printed cube or step block of 30 to 60 mm with a matte finish, measured with calipers after printing (print dimensional error should be checked, not assumed).
  - Two spheres on a rigid bar (for example 150 mm apart) to measure SD, which checks scale over the object's size.
- Metrics per scan:
  - Sphere: fit a least-squares sphere with free radius to the fused mesh vertices inside the sphere's crop. Report PS = fitted diameter minus caliper diameter, PF = max minus min radial residual (sensitive to outliers; also report the RMS and the 95th percentile of |r minus R|), and the solid angle of the sphere surface actually reconstructed (completeness, since the platter hides the bottom).
  - Cube: fit planes to each visible face. Report flatness RE per face, the angles between adjacent faces (target 90°), and the distances between opposite faces against calipers.
  - Two spheres: SD = fitted centre distance minus measured distance.
- What each metric diagnoses:
  - PS and SD: depth-scale (gain) error and intrinsics error. A 2.47% gain error, as T-LESS found on the Carmine, makes a 57.2 mm sphere read about 1.4 mm too large.
  - PF and RE: fusion noise plus pose error. Pose error from a bad loop closure shows up as a doubled or ridged surface and a PF well above the per-frame noise.
  - Face angles: lens distortion or a wrong focal length.
- Self-consistency checks that need no ground truth:
  - After one full revolution, register the last view to the first; the residual rotation and translation is the accumulated drift before loop closure, and after the offline pass it should collapse to the noise level.
  - With a motorised Ciclop, compare each estimated per-step rotation with the commanded step angle (an RPE against the motor), and the sum over a revolution with 360°.
  - Check that the estimated rotation axis agrees across the scan (screw-axis consistency, `global_consistency_and_finishing.md` section 3).
- Ground-truth trajectories on the Ciclop: put a ChArUco board on the platter around the object and detect it in the UVC colour images to get per-frame platter poses. This needs the colour-to-depth extrinsics, so calibrate those first; it then doubles as a check of that calibration (board plane from colour against the plate plane from depth).
- Suggested acceptance targets for the Astra Pro at 0.6 to 0.8 m (my starting points, to be revised after the first measurements): |PS| under 1 mm after per-unit depth calibration and under 3 mm before; PF RMS under 1.5 mm; face angles within 1°; loop residual after the offline pass under 2 mm and 0.5°.

### Gaps

- I did not obtain the VDI/VDE 2634 standard itself (it is sold by Beuth); its definitions are quoted through Kersten et al.
- I found no published sphere or plane results for the Astra Pro specifically.
- Dimensional accuracy of FDM prints at these sizes was not researched; measure the printed cube rather than trusting its CAD size.
