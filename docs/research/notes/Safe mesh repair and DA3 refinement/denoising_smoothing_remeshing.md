# Detail-preserving denoising, smoothing, sharpening, remeshing and decimation for scanned meshes

Research notes, current as of 2026-12-12. Scope: surface-quality corrections for (a) TSDF meshes from depth-camera frames, extracted with marching cubes (MC) or surface nets (SN) at 3 to 20 mm voxels, and (b) TSDF meshes from Depth Anything 3 (DA3) multi-view depth from a webcam. Target: M1, 16 GB, macOS 12.7, Python 3.12 sidecar with Open3D 0.19 and trimesh. Earlier notes already cover the Open3D API list, the PoissonRecon binary, Fleishman/Zheng/Zhang in outline, the LGPL guided-filter code, EXScan and Revo practice, NDC sharp-edge numbers and depth-edge erosion ([depth_camera_quality.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/depth_camera_quality.md), section 2 and 3). This file adds measured comparisons, failure modes, parameters in voxel units, colour handling and what runs on 12.7.

Conventions. "Local measurement" means a CPU-only synthetic benchmark run for these notes on the owner's M1 (macOS 12.7) in a scratch venv built from the sidecar's base interpreter (Python 3.12.8) with numpy 2.5.1 (the sidecar's version), Open3D 0.19.0, trimesh 4.12.2, scikit-image 0.26.0, PyMeshLab 2025.7.post1, fast-simplification 0.2.0 and pyfqmr 0.5.0, OMP_NUM_THREADS=2, under a minute per script (45 s for the main one). Setup, so it can be rerun: an analytic SDF in millimetres of a 120 x 80 x 60 mm box with five engraved grooves on top (8 mm wide, 3 mm deep, 20 mm pitch, sharp walls) plus a 30 mm radius sphere half embedded in one end; sampled on a voxel grid; three cases: clean, i.i.d. Gaussian noise on the SDF samples with sigma 1.0 mm ("sensor-like"), and that noise plus a product-of-sines displacement of 2.5 mm amplitude and 40 mm wavelength ("DA3-like"); extracted with `skimage.measure.marching_cubes` or a 60-line naive surface nets. Metrics against the clean analytic surface: mean |SDF| at vertices (mm), the same near convex box edges, mean face-normal angle error (degrees), count of faces whose normal points against the true normal ("folds"), volume against a 0.8 mm clean extraction, and groove depth kept (fraction of 3 mm). Limits: i.i.d. noise is not real sensor noise (Kinect noise is structured "stepping" noise, see section 2), one object, one seed, mostly planar geometry. Scripts were in the session scratchpad (`mesh_bench/bench.py`, `sn.py`, `tune.py`). "Via search summary" means the claim came from a search engine summary and the page was not read in full.

## 1. Smoothing that does not shrink or erase features

### Takeaway

On fused depth-camera meshes the published benchmarks and the local measurement agree: denoisers barely differ in vertex position error (under 1% spread across six methods on Kinect Fusion models), and they differ a lot in normal error, fold count and how much small relief they erase. HC Laplacian (Vollmer 1999) or 5 to 10 Taubin passes are the safe defaults; a bilateral normal filter with few iterations (sigma_r 0.35, 5 normal and 10 vertex iterations) gives the lowest error while keeping one-voxel-deep grooves, but triples folded faces and needs a fold check; L0, PyMeshLab's TwoStep at defaults and the 20/20-iteration settings used in papers erase relief smaller than about 8 to 12 voxels. Learned denoisers are not a usable default: no 2024 to 2026 method reports on Kinect scans, and training data and code licences are unclear.

### Cited Findings

**Published comparisons on real depth-camera scans**

- NormalNet (Zhao et al. 2019) Table 3, metrics Ev (vertex error) and Ea (mean face-normal angle error, degrees), methods L0M, bilateral normal (BI), guided normal filtering (GNF), cascaded normal regression (CNR), graph-based GGNF, NormalNet. Kinect Fusion model Boy01F: Ev 8.119, 8.120, 8.170, 8.179, 8.106, 8.098 (x1e-4), Ea 19.18, 20.18, 16.59, 16.90, 16.27, 15.99. Boy02F: Ev 8.45, 8.51, 8.40, 8.39, 8.30, 8.35 (x1e-3), Ea 16.60, 17.06, 14.49, 14.93, 14.45, 13.97. Kinect v1 single frame Cone04V1: Ea 37.62 (L0M), 22.14 (BI), 15.66 (GNF), 15.67 (CNR), 15.84 (GGNF), 13.16 (NormalNet). Average Ea over 12 test models: 19.45, 16.58, 12.96, 11.57, 12.05, 10.65. The table does not list the noisy input's error. [NormalNet, arXiv 1903.04015](https://arxiv.org/pdf/1903.04015)
- Survey (Chen, Wei, Wang, arXiv 2209.00841, 2022), Table 4, two raw Kinect scans from the CNR dataset, theta in degrees and RMS distance d. "Boy": theta 8.92 (PCF) to 12.13 (Fleishman BMF), d 1.173 to 1.242 (6% spread across 15 methods). "Cone": theta 8.19 (PCF) to 14.43 (local BNF); d 0.791 (CNR), 0.792 (PCF), 0.794 (DGRMD), 0.854 (L0), 0.934 (GNF), 0.961 (BMF), 1.037 (BNF), 1.417 (HLO). Units of d are not stated. [Survey, arXiv 2209.00841](https://arxiv.org/pdf/2209.00841)
- The same survey on Kinect data: "the inputs acquired by Kinect are corrupted by heavy stepping noise, whose structure is similar to certain-scale sharp features. Therefore, these methods inspired by the bilateral filter may retain these fake features"; NormalNet beats GNF "but with residual noise"; "L0 cannot handle this kind of noise, because it also regards certain noise as geometric features"; strong filters (HLO, SDF) give very smooth surfaces at "the expense of ... surface deviation". [Survey, arXiv 2209.00841](https://arxiv.org/pdf/2209.00841)
- Failure modes listed by the survey: feature blurring and feature over-sharpening, volume shrinkage, and "mesh quality degradation (triangle flipping, intersection and overlapping)"; TV and L0 methods "preserve sharp features well, but generate the side-effect of staircase artifacts"; L0 is non-convex and slow; vertex updating from filtered facet normals alone "inevitably leads to feature blurring and vertex drifts"; optimisation methods remove noise "with the cost of smoothing fine details and high time expense". It describes Vollmer's improved (HC) Laplacian as one that "does not preserve features and shrinks the surface" (the local measurement below found no measurable shrinkage for HC; see Inferences). [Survey, arXiv 2209.00841](https://arxiv.org/pdf/2209.00841)
- GCN-Denoiser (Shen et al., ACM TOG 2021): Kinect datasets from Wang et al. 2016 use Artec Spider scans as ground truth; Kv1Data and Kv2Data train on 48 frames from 4 models each, K-FData (Kinect Fusion) on 3 models; tests are 73, 72 and 4 meshes. Best tuned baselines for real scans: BNF sigma_s = mean edge length, sigma_r 0.45, 20 normal iterations, 20 vertex updates; L0 lambda = 0.06 l_e^2 gamma (gamma the mean dihedral angle); GNF sigma_s = mean edge length, sigma_r 0.45, 20/20. Real-scan results are given only as bar charts. The authors note that on Kinect scans fine features are "highly corrupted or even destroyed by noise", "difficult for most of the denoising methods to faithfully recover ... so is ours", that the Kinect models "often do not exhibit complex geometric features", and that GNF "tends to smooth out small features and preserve only the dominant features". Training took 2 to 3 hours for the real-scan network. [GCN-Denoiser, arXiv 2108.05128](https://arxiv.org/pdf/2108.05128)
- Newer learned denoisers: a Transformer denoiser (SurfaceFormer, 2024) and DMD-Net (June 2025) report gains on their own benchmarks; no 2024 to 2025 learned mesh denoiser with Kinect-scan results was found. [Mesh Denoising Transformer, arXiv 2405.06536](https://arxiv.org/html/2405.06536v1), [DMD-Net, arXiv 2506.22850](https://arxiv.org/abs/2506.22850v1) (via search summary)
- Reference code: bldeng/GuidedDenoising is LGPL-3.0, last push 2020-06-13 (GitHub API, 2026-12-12). [bldeng/GuidedDenoising](https://github.com/bldeng/GuidedDenoising)

**What the installed and installable libraries expose**

- Open3D 0.19.0 (local inspection): `filter_smooth_taubin(number_of_iterations=1, lambda_filter=0.5, mu=-0.53, filter_scope=FilterScope.All)`, `filter_smooth_laplacian(number_of_iterations=1, lambda_filter=0.5, filter_scope=All)` whose neighbour weight is "based on the inverse distance", and `filter_smooth_simple`. No HC, bilateral or normal filtering. [local inspection]
- trimesh 4.12.2 (local inspection): `filter_laplacian(lamb=0.5, iterations=10, implicit_time_integration=False, volume_constraint=True)`, `filter_humphrey(alpha=0.1, beta=0.5, iterations=10)` (HC Laplacian), `filter_taubin(lamb=0.5, nu=0.5, iterations=10)`, `filter_mut_dif_laplacian`. [local inspection]
- PyMeshLab filter defaults: `apply_coord_taubin_smoothing` lambda 0.5, mu -0.53, 10 steps; `apply_coord_laplacian_smoothing` 3 steps, cotangent weights on, boundary smoothed; `apply_coord_laplacian_smoothing_surface_preserving` angledeg 0.5, 1 iteration; `apply_coord_two_steps_smoothing` (normal smoothing then vertex fitting) stepsmoothnum 3, normalthr 60 degrees, stepnormalnum 20, stepfitnum 20; `apply_coord_unsharp_mask` weight 0.3, weightorig 1, 5 iterations; `apply_normal_unsharp_mask_per_vertex` weight 0.3, 5 iterations; `apply_color_laplacian_smoothing_per_vertex`; `apply_coord_hc_laplacian_smoothing` (no parameters listed). [PyMeshLab filter list](https://pymeshlab.readthedocs.io/en/latest/filter_list.html)
- PyMeshLab 2025.7.post1 publishes a `cp312 macosx_11_0_arm64` wheel (uploaded 2026-01-30, GPL-3.0). Locally it imports on macOS 12.7 and these filters ran: Taubin, TwoStep, HC, isotropic explicit remeshing, quadric edge collapse, `transfer_attributes_per_vertex`. 90 bundled binaries are built for macOS 11.0, but 26 bundled third-party dylibs declare minos 15.0 (libgmp, libmpfr, boost, libtbb, libomp, glib, libpng, libjpeg, libtiff, libwebp, xerces-c, freetype and others). Filters that load those (CGAL/GMP-based ones, image I/O) were not tested and may fail on 12.7. [PyPI pymeshlab](https://pypi.org/project/pymeshlab/), [local measurement]
- Artec Studio 17 exposes automatic Smoothing with one parameter, Steps, plus a Smoothing Brush (size in mm, strength); its fusion modes document the trade: Smooth fusion "Smoother results. Can compensate for slight movements, but not recommended for accurate measurements"; Sharp fusion "Higher level of detail ... may intensify existing noise". [Artec Studio 17 data processing](https://docs.artec3d.com/as/17/en/process.html)

**Local measurement: smoothing on 3.2 mm MC meshes**

Sensor-like case (SDF noise sigma 1.0 mm), 6,975 vertices. Input: mean error 0.827 mm, edge 0.899, normal error 30.2 degrees, 129 folds, grooves 0.82 of true depth (noise already blurs them).

| Method (parameters)                        | Mean err mm | Edge err mm | Normal deg | Folds | Volume | Groove kept | Time s |
| ------------------------------------------ | ----------- | ----------- | ---------- | ----- | ------ | ----------- | ------ |
| none                                       | 0.827       | 0.899       | 30.2       | 129   | 0.998  | 0.82        | 0      |
| Open3D Taubin x5 (0.5/-0.53)               | 0.689       | 0.757       | 24.6       | 216   | 0.997  | 0.92        | 0.01   |
| Open3D Taubin x10                          | 0.674       | 0.752       | 24.0       | 276   | 0.997  | 0.88        | 0.01   |
| Open3D Taubin x50                          | 0.696       | 0.755       | 25.2       | 465   | 0.998  | 0.61        | 0.12   |
| Open3D Laplacian x5 (0.5)                  | 0.709       | 1.002       | 20.6       | 106   | 0.984  | 0.61        | 0.01   |
| Open3D Laplacian x20                       | 0.986       | 1.631       | 23.0       | 207   | 0.957  | 0.55        | 0.01   |
| trimesh Laplacian x10, volume constraint   | 0.530       | 0.834       | 15.5       | 88    | 0.998  | 0.45        | 0.21   |
| trimesh HC x5 (0.1/0.5)                    | 0.579       | 0.642       | 21.9       | 113   | 0.997  | 0.91        | 0.01   |
| trimesh HC x10                             | 0.551       | 0.625       | 20.5       | 100   | 0.996  | 0.86        | 0.02   |
| trimesh HC x20                             | 0.534       | 0.616       | 19.7       | 99    | 0.996  | 0.84        | 0.01   |
| PyMeshLab HC x3                            | 0.544       | 0.837       | 16.9       | 82    | 0.982  | 0.62        | 0.09   |
| PyMeshLab TwoStep, defaults                | 0.904       | 1.002       | 26.5       | 924   | 0.980  | 0.03        | 0.31   |
| PyMeshLab TwoStep 1 / 20 deg / 5 / 5       | 0.784       | 0.855       | 30.6       | 292   | 0.997  | 0.82        | 0.02   |
| BNF sigma_r 0.35, 3 normal / 5 vertex its  | 0.581       | 0.694       | 25.1       | 418   | 0.996  | 0.87        | 0.07   |
| BNF sigma_r 0.35, 5 / 10                   | 0.458       | 0.590       | 20.0       | 435   | 0.994  | 0.82        | 0.11   |
| BNF sigma_r 0.35, 20 / 20 (paper settings) | 0.413       | 0.481       | 14.6       | 299   | 0.992  | 0.30        | 0.69   |

BNF is a numpy implementation of Zheng et al. 2011's local scheme (vertex-ring face neighbours, sigma_s = mean centroid spacing, area weights) with the Sun et al. 2007 vertex update, about 40 lines. [local measurement]

- Clean SDF at 3.2 mm (extraction error only): MC alone is 0.042 mm mean, 0.047 at edges, no folds, groove 1.00. Every smoother makes it worse: Taubin x5 0.102 (54 folds), x50 0.260 (290 folds, edge 0.346, groove 0.63); HC x10 0.167 (no folds, groove 0.86); Laplacian x20 0.916 (volume 0.955, groove 0.10); TwoStep defaults 1.216 (488 folds, groove 0.03); BNF 20/20 0.299 (groove 0.07); BNF sigma_r 0.2 with 5/10 its 0.080 (groove 0.95). [local measurement]
- Taubin adds folds as iterations grow on both clean and noisy input (clean: 0, 54, 172, 221, 290 for 0, 5, 10, 20, 50 passes); HC did not add folds in any case on MC meshes. [local measurement]

**Local measurement: what each filter passes, by wavelength in edge lengths h**

A 160 x 160 regular triangulated grid (stand-in for an SN or MC mesh whose edge length is about one voxel) with a sinusoidal bump of amplitude 0.2 h; amplitude kept in the interior after filtering. Linear filters (Taubin, Laplacian, HC) do not depend on amplitude; BNF and TwoStep do.

| Filter                     | 3h   | 4h   | 6h   | 8h   | 12h  | 16h  | 24h  | 32h  | 48h  |
| -------------------------- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| Open3D Taubin x5           | 0.32 | 0.64 | 0.92 | 0.98 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 |
| Open3D Taubin x10          | 0.10 | 0.41 | 0.85 | 0.97 | 1.01 | 1.01 | 1.01 | 1.00 | 1.00 |
| Open3D Taubin x20          | 0.01 | 0.17 | 0.72 | 0.93 | 1.01 | 1.02 | 1.01 | 1.01 | 1.00 |
| Open3D Taubin x50          | 0.00 | 0.01 | 0.44 | 0.84 | 1.03 | 1.04 | 1.03 | 1.02 | 1.01 |
| Open3D Laplacian x5        | 0.04 | 0.15 | 0.43 | 0.62 | 0.81 | 0.89 | 0.95 | 0.97 | 0.99 |
| trimesh HC x10             | 0.09 | 0.26 | 0.69 | 0.88 | 0.97 | 0.99 | 1.00 | 1.00 | 1.00 |
| PyMeshLab TwoStep defaults | 0.00 | 0.00 | 0.00 | 0.01 | 0.16 | 0.04 | 0.18 | 0.51 | 0.85 |
| BNF sigma_r 0.35, 20/20    | 0.00 | 0.00 | 0.01 | 0.12 | 0.49 | 0.75 | 0.93 | 0.97 | 0.99 |

[local measurement]

### Inferences

- Parameters in voxel units (from the wavelength table; h is about one voxel for MC and SN meshes). Taubin x5 at Open3D's defaults removes two thirds of anything with a period of 3 voxels and keeps everything from 6 voxels up; x10 moves the cut to about 4 to 6 voxels. At 3.2 mm voxels that means terraces at 6 to 10 mm period go and relief at 20 mm and up stays; at 8 mm live voxels the same filter keeps only relief at 50 mm and up, so live previews look smoother for the same pass count. Laplacian at any count attenuates long wavelengths (0.81 at 12h after 5 passes), which is the shrinkage. Taubin x50 slightly amplifies 12 to 16h (1.03 to 1.04), the known passband gain.
- Recommended default for MC meshes from a depth-camera TSDF: trimesh `filter_humphrey` (HC), 10 iterations, alpha 0.1, beta 0.5. It cut mean error 33% and normal error by a third, kept 86% of one-voxel-deep grooves, did not shrink and reduced folds. Taubin x5 is the gentler alternative (17% error cut, grooves kept). Keep Taubin at or under 10 passes; beyond that it adds folds without lowering error.
- Opt-in "clean flat and sharp parts" mode for mechanical objects: bilateral normal filtering with sigma_r 0.35, 5 normal iterations and 10 vertex updates (45% error cut, grooves kept, 0.1 s for 14k faces in numpy), followed by a fold check that reverts vertices around faces whose normal turned more than 90 degrees. Use sigma_r 0.2 on clean, low-noise meshes, where it kept 95% of groove depth. The 20/20 settings used to tune papers erase relief under about 12 voxels and should not be copied.
- Do not use PyMeshLab TwoStep at its defaults or L0 on scans; both remove relief up to about 24 voxels or treat stepping noise as features. GNF was not implemented here; published numbers put it close to BNF on Kinect data with the same tendency to keep only dominant features.
- The survey's claim that HC shrinks reproduced only for PyMeshLab's version: trimesh's `filter_humphrey` kept volume within 0.4% in every run, while three passes of PyMeshLab's HC lost 1.6 to 1.8%. HC's back-projection step (beta) is what limits shrinkage, so the gap is probably in implementation details (weights, boundary handling); trimesh's is the one to use.
- Learned denoisers: none is a candidate for a default. The Kinect training sets are single frames and Kinect Fusion meshes from 2016 hardware, results are reported as normal-angle errors that do not separate shape gain from feature hallucination, and every method found is a CUDA/PyTorch research code with unchecked licences.
- Sharpening: PyMeshLab's geometry and normal unsharp masks exist and run on 12.7, but unsharp masking a noisy scan amplifies the noise it did not remove. The feature-preserving normal filters above are the better route to crisp edges; NDC-style extraction (earlier notes) is the route to truly sharp corners.

### Gaps

- No published, numeric comparison of Taubin or HC against BNF/GNF on depth-camera TSDF meshes was found; the Kinect results above are for 2016-era single frames and Kinect Fusion meshes with Artec ground truth, and the real-scan table numbers exist only for NormalNet's six Kinect models and the survey's two.
- The local benchmark uses i.i.d. SDF noise. Real fused noise is spatially correlated and has structured stepping, which is the case where the survey says bilateral-type filters keep false features. A rerun on a real Astra scan against a reference (for example the Ciclop laser mesh) is the missing check.
- Unsharp-mask sharpening, guided normal filtering and L0 were not measured locally.
- Licences and weights of GCN-Denoiser, NormalNet, DMD-Net and the Transformer denoiser were not checked.

## 2. Artefacts specific to voxel fusion: stair-stepping, extraction choice, sharp edges, fins and skirts

### Takeaway

Marching cubes on a smooth SDF is close to exact (0.04 mm mean at 3.2 mm voxels); terraces in real scans come from the data (quantised sensor depth, few views per voxel, weight seams), not from extraction. Naive surface nets rounds sharp edges (3x the MC error on a clean SDF) but averages noise (18% lower error than MC on the noisy SDF), so an SN mesh has already had one smoothing pass and extra Laplacian-family smoothing on top bought nothing locally and added folds. Fins and skirts at depth discontinuities are not a smoothing problem: they come from mixed or flying depth at silhouettes and must be removed before integration.

### Cited Findings

- Local measurement, MC against naive SN on the same SDF grid (mean error mm / edge error mm / normal error deg / folds / groove kept):

| Case              | MC                                | MC + Taubin x5                    | MC + HC x10                      | SN                                | SN + Taubin x5                    | SN + HC x10                       |
| ----------------- | --------------------------------- | --------------------------------- | -------------------------------- | --------------------------------- | --------------------------------- | --------------------------------- |
| 3.2 mm, clean     | 0.042 / 0.047 / 7.5 / 0 / 1.00    | 0.102 / 0.187 / 9.9 / 54 / 1.00   | 0.167 / 0.233 / 9.4 / 0 / 0.86   | 0.115 / 0.217 / 7.6 / 0 / 0.99    | 0.157 / 0.298 / 9.1 / 0 / 0.95    | 0.199 / 0.346 / 9.5 / 0 / 0.81    |
| 3.2 mm, noise 1.0 | 0.826 / 0.910 / 30.0 / 114 / 0.82 | 0.691 / 0.775 / 24.5 / 186 / 0.90 | 0.549 / 0.616 / 20.5 / 88 / 0.83 | 0.676 / 0.779 / 24.3 / 155 / 0.82 | 0.647 / 0.782 / 25.7 / 327 / 0.76 | 0.749 / 0.748 / 28.0 / 689 / 0.71 |
| 6.4 mm, clean     | 0.120 / 0.130 / 12.2 / 0 / n.a.   | 0.244 / 0.212 / 14.0 / 12 / 0.62  | 0.370 / 0.210 / 13.8 / 0 / 0.44  | 0.262 / 0.267 / 8.9 / 1 / 0.67    | 0.390 / 0.490 / 12.2 / 3 / 0.54   | 0.475 / 0.537 / 12.8 / 7 / 0.35   |
| 6.4 mm, noise 1.0 | 0.810 / 0.708 / 21.9 / 14 / 0.58  | 0.672 / 0.483 / 19.1 / 48 / 0.48  | 0.570 / 0.360 / 15.7 / 7 / 0.32  | 0.649 / 0.557 / 16.9 / 35 / 0.47  | 0.699 / 0.718 / 18.4 / 68 / 0.28  | 0.729 / 0.723 / 19.9 / 117 / 0.19 |

SN triangulates each quad along a fixed diagonal; "n.a." means no MC vertex fell in the groove sampling band. [local measurement]

- Kinect-class real scans carry "heavy stepping noise, whose structure is similar to certain-scale sharp features", which bilateral-style and L0 filters keep as fake features. [Survey, arXiv 2209.00841](https://arxiv.org/pdf/2209.00841)
- Earlier project notes: on clean SDF grids dual contouring roughly halves MC's edge Chamfer and Neural Dual Contouring cuts it by more than 10x (ABC, 64^3: edge Chamfer 5.759 MC33, 3.810 DC with estimated normals, 0.338 NDC), but DC needs reliable gradients that a noisy sensor TSDF does not have; depth quantisation for a Kinect-v1-geometry sensor is about 1.4 mm at 0.7 m and 2.9 mm at 1 m (unverified for the Astra); depth-edge erosion (drop a 1 to 2 px band where a neighbour is more than about 3 sigma_z away) targets silhouette skirts and fins. [depth_camera_quality.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/depth_camera_quality.md)
- Artec separates the trade at fusion time, not as a post-filter: Smooth fusion for noisy or moving captures, Sharp fusion for detail with more noise, and a 3D resolution floor per scanner (EVA 0.5 mm, Spider 0.15 mm, Leo 0.6 mm). [Artec Studio 17 data processing](https://docs.artec3d.com/as/17/en/process.html)
- Artec's Defeature Brush erases a region, fills the hole and smooths it, and the docs warn the texture will no longer fit and must be redone. [Artec Studio 17 data processing](https://docs.artec3d.com/as/17/en/process.html)

### Inferences

- MONOCLE's export path applies Taubin x5 to every fused mesh (`SMOOTH_ITERATIONS = 5` in `sidecar/monocle_sidecar/outputs/mesh_export.py`, applied in `fusion/cleanup.py`). On an MC mesh from Open3D that is a modest, safe gain. On a surface-nets mesh the local numbers show almost no error gain (0.676 to 0.647 mm), lost groove depth (0.82 to 0.76) and twice the folds, so the pass count should depend on the extractor: 0 to 2 Taubin passes after SN, HC x10 after MC.
- At 6.4 mm and coarser, an 8 mm feature is already gone at extraction (groove kept 0.47 to 0.67 before any smoothing). The voxel size, not the smoother, sets the finest relief; every smoother at 6.4 mm costs relief at a scale people notice (HC x10 on SN kept 0.19 to 0.35). For 8 mm live previews and 20 mm room voxels, skip smoothing or use Taubin x2 at most.
- Terracing: the remedy that removes it without touching relief is a filter whose cut sits at 3 to 4 voxels (Taubin x5 to x10). The remedy that removes its cause is more views per voxel and the depth noise model weighting from the earlier notes. Bilateral normal filters are a bad choice here because terraces look like small creases to them.
- Sharp edges: SN and MC both round them; HC and Taubin round them further (edge error 0.047 to 0.19 to 0.23 mm on clean MC). For mechanical objects the order is: fine voxels, then a low-sigma_r normal filter, then (research grade) DC/NDC extraction.
- Fins and skirts: a thin sheet hanging off a silhouette survives every smoother tested because it is a separate surface, not noise on one. Remove it before fusion (depth-edge erosion, confidence masks), and after fusion by dropping small components and faces seen only at grazing angles. Smoothing a skirt makes it look intentional.

### Gaps

- I did not measure dual contouring or the WebGPU surface-nets variant MONOCLE actually ships (vertex placement may differ from the naive mean used here).
- No measurement of how much terracing remains after fusing many Astra frames was found; the stepping-noise statements come from single-frame Kinect data.

## 3. Artefacts specific to monocular and feed-forward depth fusion (DA3)

### Takeaway

DA3's waviness sits at 10 voxels and up at 3.2 mm (centimetre wavelengths), which is the passband of every filter that keeps detail. Locally, Taubin at any count left a 40 mm wave untouched (mean error 1.05 to 0.96 mm), and the filter that cut the error most (BNF 20/20, by 43%) kept only a fifth of the groove depth. The fix belongs before fusion: per-pixel depth correction against sparse multi-view points, multi-view reprojection filtering, edge masks for flying pixels, pose-conditioned DA3, or skipping TSDF for a Poisson surface on filtered points. Doubled layers from views that disagree by more than the truncation band cannot be repaired at mesh level at all.

### Cited Findings

- "small pixel-wise scale or bias errors still persist in MVS depth maps ... after TSDF fusion these residuals manifest as wavy surfaces, holes, and over-smoothed details"; for VGGT the authors "observe persistent local mis-alignments and small metric biases that translate into poor, fragmented meshes when fused directly". Their fix: an MLP (6 layers of 64, positional encoding) predicting a per-pixel affine correction d' = e^alpha d + beta, supervised by sparse COLMAP points with an L1 reprojection loss, then a filter that keeps a back-projected point only if its average reprojection error over a few overlapping views is under 1 pixel. DTU Chamfer: per-view corrected monocular depth 3.15 mm, per-view corrected multi-view depth 2.50 mm, full SwiftNDC depth-only 0.75 mm in about a minute on an NVIDIA L40S (tiny-cuda-nn). No raw VGGT plus TSDF baseline is reported. (Han et al., arXiv 2602.22565, February 2026.) [SwiftNDC](https://arxiv.org/html/2602.22565)
- VGGS (AAAI-26) aligns VGGT depth to the surface with a sparse set of multi-view consistent anchors and fills unreliable regions with relative depth, arguing that TSDF fusion of VGGT depth is suboptimal. [VGGS, AAAI-26](https://ojs.aaai.org/index.php/AAAI/article/download/38074/42036) (via search summary; the PDF refused automated access)
- FoundSurface (2026) compares VGGT point maps meshed with TSDF, Poisson and NKSR: VGGT plus TSDF has the highest error on most metrics and VGGT plus Poisson does best overall. [FoundSurface, arXiv 2611.34128](https://arxiv.org/pdf/2611.34128) (via search summary)
- Flying pixels: discriminative depth models (Depth Anything V2, Depth Pro, Metric3D) output "an intermediate (average) depth value between the foreground and background at depth-discontinuous regions"; latent-diffusion depth adds them through VAE compression. [Pixel-Perfect Depth, arXiv 2510.07316](https://arxiv.org/html/2510.07316v2) (via search summary)
- A post-hoc mask on the relative depth jump to any 4-neighbour substantially reduces flying pixels in point clouds. [DepthMaster, arXiv 2606.12368](https://arxiv.org/pdf/2606.12368) (via search summary)
- Edge error hides in global metrics: MoGe-2-L's AbsRel is 7.5% at edge pixels against 3.7% elsewhere, but edges are 1.7% of pixels, so they add under 0.1 percentage points to the total. [Jetson AGX Orin depth benchmark, arXiv 2610.27199](https://arxiv.org/pdf/2610.27199) (via search summary)
- Earlier project research: the official DA3 demo keeps 90% of pixels by confidence; pose-conditioned DA3 with external poses reached 2.0 to 2.2 cm per chunk against 3.6 to 5.8 cm for DA3-Long (ScaRF-SLAM). [Scan quality upgrades and DA3 tools](../../Scan%20quality%20upgrades%20and%20DA3%20tools.md)
- Local measurement, DA3-like case (noise 1.0 mm plus 2.5 mm wave at 40 mm, 3.2 mm voxels, 7,783 vertices). Input 1.053 mm mean error, grooves 0.58. Taubin x5/x10/x20/x50: 0.973 / 0.964 / 0.962 / 0.969, grooves 0.60 / 0.57 / 0.58 / 0.50, folds up from 253 to 355 / 432 / 546 / 765. HC x10: 0.864, grooves 0.69. HC x20: 0.850. trimesh Laplacian x10 with volume constraint: 0.716, grooves 0.43. BNF 5/10: 0.790, grooves 0.65. BNF 20/20: 0.602, grooves 0.21. TwoStep defaults: 0.858, grooves 0.05. The 40 mm wave is 12.5 h at 3.2 mm, where Taubin keeps 100% and HC 97% (wavelength table, section 1). [local measurement]

### Inferences

- Mesh smoothing is the wrong tool for DA3 waves. Any filter that attenuates 10 to 15 voxel wavelengths also erases real relief of 10 to 15 voxels (a 3 to 5 cm bump on a 3.2 mm grid), and the measurement shows the error reduction tracks the relief loss. The project's own monocular measurements (DA2/DA3 Small 36 to 68 mm off even when anchored) put the wave amplitude well above anything a surface filter should move.
- Ordered by expected effect for MONOCLE's DA3 path (inference, none measured on DA3 here): (1) pose-conditioned DA3 at final poses (earlier report); (2) a per-frame, low-order depth correction fitted to sparse multi-view points, such as triangulated SIFT matches at the known poses, which is SwiftNDC's idea without the CUDA MLP (a per-image smooth affine field on a coarse grid, solved by least squares, runs in seconds on CPU); (3) a cross-view reprojection check that drops depth pixels disagreeing with neighbouring views by more than a pixel or a few voxels; (4) a 4-neighbour depth-jump mask plus DA3's confidence for edges; (5) only then a light HC pass on the mesh.
- Doubled layers: two views offset by less than the truncation distance average into one surface between them (a lump or a step); offset by more, they fuse as two shells or a thickened sheet. Both need the views reconciled before integration (items 1 to 3); a mesh filter will only blur the step.
- Points plus screened Poisson (earlier notes give the PoissonRecon settings) is a reasonable alternative mesher for DA3 because it fits one smooth implicit to the cleaned points instead of averaging inconsistent truncated distances; FoundSurface's ranking points the same way.

### Gaps

- No paper was found that measures mesh-level smoothing against pre-fusion consistency filtering on the same feed-forward depth; no DA3-specific study of fused-mesh artefacts was found.
- The wave model here is synthetic; the real DA3 error spectrum on MONOCLE captures (how much is per-frame scale and shift, how much is smooth warping, how much is edge bleeding) has not been measured.
- SwiftNDC's code availability and licence were not stated in the paper.

## 4. Remeshing and decimation that keep detail and vertex colours

### Takeaway

On a 68k-face, 1.6 mm TSDF mesh, no quadric decimator raised geometric error down to 5% of the faces (input 0.179 mm mean, 0.71 mm 99th percentile; outputs 0.15 to 0.18 mm and 0.70 to 0.75 mm), and all of them removed most of the folded faces; they differed in folds, normals, speed and colour. PyMeshLab's quadric gives the fewest folds and kept groove depth best; Open3D's (already in the sidecar) is close; fast-simplification and pyfqmr are 5 to 10x faster with about 3x the folds at 20%. Colours carried through decimation are averaged and get worse with the reduction; re-sampling colour from the full mesh onto the decimated vertices halved to quartered the colour error. None of the Python decimators tested on 12.7 puts vertex colour into the quadric; meshoptimizer's attribute-aware simplifier is the MIT option but is marked experimental. MONOCLE's current tiers mostly sit above the native triangle count of a 3.2 mm fusion, so decimation rarely runs.

### Cited Findings

- Local measurement, decimation of a 1.6 mm MC mesh (SDF noise 0.5 mm, then Taubin x10; 34,059 vertices, 67,962 faces) carrying a 9.6 mm black/white checker as vertex colour. Geometric error from 200,000 area-weighted surface samples against the clean SDF; colour error = mean |vertex colour - true checker at that surface point| on a 0 to 1 scale; for libraries that drop colour, colour was transferred back from the full mesh by nearest vertex.

| Method                                                     | Faces  | Mean mm | p99 mm | Max mm | Normal deg | Folds | Groove kept | Colour err          | Time s |
| ---------------------------------------------------------- | ------ | ------- | ------ | ------ | ---------- | ----- | ----------- | ------------------- | ------ |
| Open3D quadric                                             | 13,592 | 0.175   | 0.703  | 1.82   | 17.7       | 72    | 0.97        | 0.135               | 0.55   |
| PyMeshLab quadric, defaults                                | 13,592 | 0.176   | 0.707  | 1.83   | 17.0       | 64    | 1.00        | 0.139               | 0.64   |
| PyMeshLab, preservenormal + planarquadric + qualitythr 0.3 | 13,592 | 0.176   | 0.708  | 1.62   | 17.4       | 91    | 0.97        | 0.136               | 1.02   |
| fast-simplification 0.2.0                                  | 13,592 | 0.178   | 0.705  | 1.80   | 19.9       | 222   | 0.94        | 0.068 (transferred) | 0.08   |
| pyfqmr 0.5.0, aggressiveness 7                             | 13,592 | 0.178   | 0.704  | 1.77   | 19.5       | 225   | 0.94        | 0.069 (transferred) | 0.12   |
| Open3D quadric                                             | 3,398  | 0.158   | 0.705  | 1.78   | 13.6       | 23    | 0.96        | 0.266               | 0.64   |
| PyMeshLab quadric, defaults                                | 3,398  | 0.154   | 0.715  | 1.66   | 12.3       | 10    | 0.99        | 0.295               | 1.25   |
| fast-simplification                                        | 3,398  | 0.169   | 0.748  | 1.71   | 17.6       | 81    | 0.99        | 0.067 (transferred) | 0.12   |
| pyfqmr                                                     | 3,398  | 0.172   | 0.753  | 1.78   | 15.8       | 79    | 1.02        | 0.078 (transferred) | 0.14   |

Input before decimation: 0.179 mm mean, 0.706 mm p99, 1.64 mm max, normal error 19.4 degrees, 1,668 folds, groove 0.93. All volumes stayed within 0.1%. [local measurement]

- Open3D 0.19 `simplify_quadric_decimation(target_number_of_triangles, maximum_error=inf, boundary_weight=1.0)` has no attribute weights; it returns vertex colours, which the colour errors above suggest are averaged over collapsed vertices. `simplify_vertex_clustering(voxel_size, contraction=Average)` is the other built-in. [local inspection]
- Licences and builds (PyPI and GitHub API, 2026-12-12): fast-simplification 0.2.0 MIT, cp312 macOS 11 arm64 wheel, binaries minos 11.0; pyfqmr 0.5.0 MIT, same; pyacvd 0.5.0 MIT (clustering-based uniform remeshing), arm64 wheel, not tested; pymeshfix 0.18.1 AGPL-3.0; PyMeshLab GPL-3.0; meshoptimizer MIT (C++ library active 2026-12-12; the `meshoptimizer` Python package is 0.2.30a0 with no macOS cp312 wheel on PyPI); pmp-library MIT; libigl GPL-3.0 on GitHub; trimesh MIT; Instant Meshes BSD-style licence text (GitHub reports NOASSERTION), last push 2022-01-03. [PyPI](https://pypi.org/project/fast-simplification/), [pyfqmr](https://pypi.org/project/pyfqmr/), [meshoptimizer](https://github.com/zeux/meshoptimizer), [Instant Meshes licence](https://github.com/wjakob/instant-meshes/blob/master/LICENSE.txt), [local measurement]
- Hoppe's 1999 quadric measures geometric and attribute (normal, colour) error using the closest point in 3D rather than a higher-dimensional space, with storage linear in the number of attributes and wedges for attribute seams; a follow-up reduces the solve to a sparse (3+m) x (3+m) system in O(m), about 2.5x faster for normals plus colours. The method is covered by US patent 6,362,820. [Hoppe 1999 project page](https://hhoppe.com/proj/newqem/), [Hoppe and Marschner, MSR-TR-2000-64](https://www.hhoppe.com/minqem.pdf), [US6362820B1](https://patents.google.com/patent/US6362820) (via search summary)
- meshoptimizer's `meshopt_simplifyWithAttributes` weighs extra vertex attributes against position error with per-attribute weights; the maintainer suggests normalising 0 to 255 colours in the weights, the permissive option allows collapses across attribute seams, and the attribute-aware path is described as still experimental with known issues in weighting and discontinuities. [meshoptimizer releases](https://github.com/zeux/meshoptimizer/releases), [glTF-Transform issue 1335](https://www.github.com/donmccurdy/glTF-Transform/issues/1335) (via search summary)
- Artec Studio 17 simplification modes: Shape deviation (stop at a "Maximum shape deviation, mm"), Remove small polygons, Polygon count, and Keep texture for Atlas-textured meshes, which "tend to slightly reduce texture resolution" so the docs recommend simplifying with a regular method and re-texturing when raw scans exist; Keep edges preserves boundaries; Fast mesh simplification takes only a polygon count, and with Nonstrict polygon count it may miss the target because surface quality comes first; Isotropic remesh makes triangles uniform at a "3D resolution, mm" and "does not necessarily decrease the polygon count"; texturing docs recommend simplifying before texturing. [Artec Studio 17 data processing](https://docs.artec3d.com/as/17/en/process.html)
- Earlier notes: Maier et al. 2015 decimated to 40,000 triangles before texturing; EXScan remaps texture after hole filling or simplification. [depth_camera_quality.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/depth_camera_quality.md)
- MONOCLE's tiers are 40,000 / 150,000 / 400,000 triangles (fast / balanced / high) for every fused recipe. [mesh_export.py](../../../../sidecar/monocle_sidecar/outputs/mesh_export.py)
- Local count: MC on the 120 x 80 x 60 mm test object (about 51,000 mm^2) gives 10,064 faces at 3.2 mm and 67,962 at 1.6 mm, about 2 faces per voxel face of area. [local measurement]

### Inferences

- Native triangle count is about 2 x area / voxel^2. A 20 cm object (roughly 0.1 to 0.15 m^2) fused at 3.2 mm gives 20k to 30k triangles, so the 150k and 400k tiers never decimate it, and only 1 to 2 mm fusion or room scans reach them. The tiers should be expressed relative to the native count, or the voxel should follow the tier.
- Safe budgets (inference from the decimation table, where error stayed under the noise down to 5%): for depth-camera scans, decimating to about a quarter of the native MC count changes geometry by less than the sensor noise; 5% still held on this mostly planar object but organic shapes will need more. Preview: 40k to 150k triangles is plenty for a 3.2 mm fusion; export: native or a deviation-bounded decimation (Artec's Shape deviation idea; Open3D's `maximum_error` is the nearest built-in knob).
- Default decimator: keep Open3D's quadric (in the sidecar, MIT, close to PyMeshLab), then re-sample vertex colour from the pre-decimation mesh instead of keeping the averaged colours it returns. Add PyMeshLab (GPL-3.0, compatible with an AGPL project) only if folds near features matter; at 5% it left 10 folded faces against Open3D's 23. Use fast-simplification or pyfqmr for live previews where 0.1 s matters.
- Colour-aware decimation is less important than it looks: once colour is re-sampled after decimation, the residual error comes from per-vertex colour itself (one colour per 3 to 13 mm vertex), which only a texture atlas removes (earlier notes, recommendation 1). Hoppe-style attribute quadrics would keep more vertices along colour edges, which helps only if per-vertex colour remains the delivered format.
- Isotropic remeshing: PyMeshLab `meshing_isotropic_explicit_remeshing` runs on 12.7 (default target edge is a percentage of the bounding box diagonal, which turned a 1,280-face sphere into 21,374 faces locally, so set the target length explicitly, about one voxel). It helps texture atlases (even charts) and later normal filtering (BNF and GNF assume reasonably regular triangles; the survey notes BMF, BNF and others do worse on irregular sampling). It does not add detail, and it carries no colour by itself; follow it with `transfer_attributes_per_vertex` from the original mesh. Instant Meshes (BSD-style) makes quad-dominant, field-aligned meshes useful for editing, but it is unmaintained since 2022 and was not tested here.
- The Hoppe patent was filed in 1999; a US utility patent from that time would normally have expired around 2019 to 2020 (inference, expiry not checked).

### Gaps

- Garland and Heckbert's 1998 colour quadrics and Hoppe's metric were not measured; no Python package on 12.7 exposing them was found. The meshoptimizer Python binding would have to be built locally and was not tried.
- Timing at realistic sizes (1M to 5M faces from fine fusion) was not measured, to stay within the one-minute limit on the shared machine.
- No source gives preview budgets for a three.js viewer on M1 integrated graphics.

## 5. Normal and colour handling through these steps

### Takeaway

Open3D's smoothing filters default to `FilterScope.All`, which smooths vertex colours along with positions. Locally, 10 Taubin passes on a mesh with a 3-voxel checker tripled colour error and turned 70% of vertices grey. MONOCLE's `fusion/cleanup.py` calls `filter_smooth_taubin` with the default scope, so every fused mesh that goes through `finish_fused_mesh` with vertex colours has them blurred by the smoothing step, on top of the per-voxel averaging. Passing `filter_scope=FilterScope.Vertex` fixes that at no cost. After decimation or remeshing, re-sample colour from the full mesh (or better, from the images); normals should be recomputed after every geometry edit.

### Cited Findings

- Local measurement on the sensor-like 3.2 mm mesh with a 9.6 mm checker (mean colour error, 0 to 1 scale, measured at the true surface point under each vertex): no smoothing 0.107 (vertex noise only); Taubin x10 with `FilterScope.All` 0.330, with 70% of vertices between 0.1 and 0.9 (grey); Taubin x10 with `FilterScope.Vertex` 0.180; Taubin x10 positions only, colour re-taken from the nearest original vertex 0.178. [local measurement]
- MONOCLE code: `mesh = mesh.filter_smooth_taubin(number_of_iterations=int(smooth_iterations))` with no scope argument, followed by `simplify_quadric_decimation` and `compute_vertex_normals`; the exporter writes vertex colours when present. [cleanup.py](../../../../sidecar/monocle_sidecar/fusion/cleanup.py), [mesh_export.py](../../../../sidecar/monocle_sidecar/outputs/mesh_export.py)
- Decimation: Open3D's and PyMeshLab's quadric collapse return averaged colours whose error rose to 0.27 to 0.30 at 5% of faces, against 0.07 to 0.08 when colour was re-sampled from the full mesh (table in section 4). [local measurement]
- PyMeshLab colour tools: `apply_color_laplacian_smoothing_per_vertex`, `compute_color_transfer_vertex_to_face`, `compute_color_transfer_face_to_vertex`, `compute_color_from_texture_per_vertex`, `compute_color_transfer_mesh_to_face`; `transfer_attributes_per_vertex` (source to target mesh) ran on 12.7. [PyMeshLab filter list](https://pymeshlab.readthedocs.io/en/latest/filter_list.html), [local measurement]
- Artec: UV-preserving simplification slightly reduces texture resolution, so re-texture after simplifying when raw scans exist; Defeature leaves the texture misfit. [Artec Studio 17 data processing](https://docs.artec3d.com/as/17/en/process.html)
- Per-vertex colour at 2.9 mm spacing scored 31.5 RMSE against 22.2 for the best single view in an earlier local test; an atlas from keyframes is the largest colour gain. [depth_camera_quality.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/depth_camera_quality.md)

### Inferences

- Order of operations for a fused mesh: repair and keep main body; smooth positions only (`FilterScope.Vertex`, or trimesh HC, which writes only vertex positions); decimate or remesh; re-sample colour at the final vertices from the full-resolution mesh by closest point (Open3D `RaycastingScene.compute_closest_points` with barycentric interpolation, or nearest vertex as measured here), or project from sharp keyframes at the final poses; recompute vertex normals last. Texture atlas baking, when added, replaces the colour step and should run after all geometry edits.
- Normals: smoothing the normals used for shading (PyMeshLab normal unsharp mask, or face-normal smoothing) improves the look of noisy scans without moving vertices, which suits a preview. For export, normals should be recomputed from the final geometry so they agree with it; TSDF-gradient normals (earlier notes) are better for Poisson input than for the final mesh.
- With trimesh's smoothing functions, vertex colours stay attached by index and are not averaged (inference from the API, which modifies only `mesh.vertices`; not measured).

### Gaps

- Colour damage from per-voxel averaging across up to 32 views was not re-measured here; the earlier synthetic test covers it.
- How Skanect, Polycam and Revo Studio handle colour through smoothing and decimation was not researched in this pass (Revo and EXScan basics are in the earlier notes).
