# Webcam photogrammetry, multi-view stereo and Gaussian-splat surfaces on an M1 16 GB (macOS 12.7)

Scope: what gives real, detailed webcam scans on the owner's M1 (16 GB, macOS 12.7.4) for the three webcam modes (hand-held walk-around, object turned by hand in front of a still camera, Ciclop turntable with a C270 and known motor angle). Researched 2026-12-12. This builds on [capture_apps_turntable_laser.md](../Real%20time%20fusion%20and%20depth%20models/capture_apps_turntable_laser.md) and [native_libraries.md](../Real%20time%20fusion%20and%20depth%20models/native_libraries.md). Those notes already cover Apple Object Capture, the COLMAP/pycolmap wheel floors (pycolmap 3.11.1 is the newest that loads on macOS 12), OpenMVS availability, COLMAP masks and `point_triangulator` with known poses, the Kosaka turntable-constrained SfM paper, visual hull theory, and the 2DGS/GOF headline numbers. This note covers what they left open: learned features and their licences, dense MVS without CUDA, newer splat surface methods and their licences, Mac and WebGPU splat trainers, feed-forward splats, background-removal licences, and viewer and UX tools.

Local checks on the owner's M1 on 2026-12-12 are labelled "Local check". Licence data for GitHub repos comes from the GitHub REST API (`repos/{owner}/{repo}` and `repos/{owner}/{repo}/license`), read on the same day.

## 1. SfM with modern features (COLMAP 4 / GLOMAP, ALIKED, SuperPoint+LightGlue, DISK, LoMa, hloc), speed on M1, and turntable SfM with known poses

### Takeaway

COLMAP 4.x is the engine to target. It has had GLOMAP's global mapper built in since 4.0, ALIKED and LightGlue through ONNX since 4.0, the new LoMa matcher since 4.2, and a CoreML ONNX execution provider on macOS since 4.2. Use ALIKED+LightGlue (BSD-3 plus Apache-2.0) or LoMa (MIT code; check which weights), and avoid SuperPoint, whose licence is restrictive. On macOS 12.7 the obstacle is packaging, not algorithms: pycolmap 4.x wheels need macOS 14 and Homebrew's COLMAP bottles start at Sequoia. On the Ciclop, skip mapping entirely: write the motor poses into a COLMAP model and only triangulate.

### Cited Findings

**COLMAP 4.x features (changelog)**

- 4.0.0 added ALIKED extraction (N16Rot and N32 variants) via ONNX, brute-force and LightGlue matching, pretrained vocabulary trees for ALIKED, LightGlue ONNX matching for both SIFT and ALIKED, and Python bindings for the extractor and matcher. 4.0.1 put the LightGlue matcher in the GUI. [COLMAP changelog](https://colmap.github.io/changelog.html)
- 4.2.0 added LoMa extraction and matching via ONNX (`LOMA_B`, `LOMA_B128`) in the CLI, GUI and pycolmap, with optional BF16. It also added CoreML as an ONNX execution provider on macOS, with automatic CPU fallback for unsupported models. 4.2.1 fixed a LoMa GPU memory leak by moving to ONNX Runtime 1.30.0. [COLMAP changelog](https://colmap.github.io/changelog.html)
- 4.0.0 integrated GLOMAP as a first-class mapper (`global_mapper`, `automatic_reconstructor --mapper GLOBAL`). 4.2.0 made multi-component reconstruction the default, which is a breaking change. [COLMAP changelog](https://colmap.github.io/changelog.html). The archived GLOMAP README claims it is "typically 1-2 orders of magnitude faster" than incremental SfM with on-par quality. [native_libraries.md, citing GitHub colmap/glomap](../Real%20time%20fusion%20and%20depth%20models/native_libraries.md)
- Pose priors and rigs: 4.0.0 attached pose priors to generic sensor data, added gravity priors, an optional position prior in absolute pose refinement, and "guided verification using a known reconstruction". 3.13.0 added rig-constrained geometric verification and options to keep rigs fixed. [COLMAP changelog](https://colmap.github.io/changelog.html)
- Speed changes, none measured on Apple Silicon: 4.0.0 image I/O about 2.5x faster (OpenImageIO); 4.1.1 fixed a 4 to 6x feature-matching slowdown; 4.2.0 analytical reprojection Jacobians gave 1.2 to 1.55x faster incremental mapping. [COLMAP changelog](https://colmap.github.io/changelog.html)
- Local check: the Homebrew `colmap` formula is at 4.2.1, with bottles only for `arm64_golden_gate`, `arm64_tahoe`, `arm64_sequoia`, `arm64_linux` and `x86_64_linux`. There is no Monterey (macOS 12) bottle. [formulae.brew.sh colmap.json](https://formulae.brew.sh/api/formula/colmap.json)

**Learned features and their licences**

- LightGlue: "The pre-trained weights of LightGlue and the code provided in this repository are released under the Apache-2.0 license." DISK follows Apache-2.0; ALIKED was published under BSD-3-Clause. "SuperPoint follows a different, restrictive license", which covers its weights and the inference file `lightglue/superpoint.py`. [cvg/LightGlue README](https://github.com/cvg/LightGlue)
- LightGlue speed (authors' numbers): 150 FPS at 1024 keypoints and 50 FPS at 4096 keypoints per image pair on an RTX 3080 with compilation and adaptivity; about 20 FPS at 512 keypoints on an Intel i7-10700K CPU. The README does not mention MPS or Apple Silicon. [cvg/LightGlue README](https://github.com/cvg/LightGlue)
- Glue Factory keeps an open SuperPoint reimplementation under Apache-2.0 and keeps the original SuperPoint and SuperGlue apart because each "might follow its own, restrictive license" (search snippet, page not fetched). [cvg/glue-factory](https://github.com/cvg/glue-factory). An Image Matching Challenge 2023 team dropped SuperPoint from its final submission for that reason. [veichta/IMC-2023](https://github.com/veichta/IMC-2023)
- LoMa ("LoMa: Local Feature Matching Revisited", ECCV 2026 Oral): MIT repository. The authors say it works "similar to LightGlue" but "significantly improves matching robustness and accuracy across benchmarks", and that it outperforms RoMa and RoMa v2 on WxBS. On 2026-09-26 they released "Weights trained on only commercially licensed datasets" as a separate download, which implies the default weights may not all come from commercially licensed data. LoMaB64, a smaller and faster descriptor, came in November 2026. An hloc integration exists in a fork. [davnords/LoMa README](https://github.com/davnords/LoMa); licence and activity from [GitHub API](https://api.github.com/repos/davnords/LoMa)
- hloc (Hierarchical-Localization): Apache-2.0, last pushed 2026-11-22. RoMa (dense matcher): MIT. [GitHub API: cvg/Hierarchical-Localization](https://github.com/cvg/Hierarchical-Localization); [GitHub API: Parskatt/RoMa](https://github.com/Parskatt/RoMa)

**What known poses are worth**

- DA3's paper reports DTU Chamfer for VGGT of 2.05 mm when it estimates its own poses and 1.44 mm when given ground-truth poses, and 1.23 mm for DA3-Large with poses. These figures come from feed-forward reconstruction, not classical SfM, but they show how much pose error alone costs. [Depth Anything 3, arXiv 2511.10647](https://arxiv.org/html/2511.10647v1)
- COLMAP's `point_triangulator` route for known poses (write `cameras.txt`, `images.txt` and an empty `points3D.txt`, extract and match features, triangulate), and the Kosaka et al. single-axis turntable estimator, are in the earlier note. [capture_apps_turntable_laser.md](../Real%20time%20fusion%20and%20depth%20models/capture_apps_turntable_laser.md)

### Inferences

- Hand-held and hand-turned modes: run COLMAP 4's global mapper on 50 to 150 masked keyframes with ALIKED+LightGlue or LoMa features. Use sequential pairs plus a few loop pairs instead of exhaustive matching. 100 frames with a 10-frame window is about 1,000 pairs, against 4,950 for exhaustive. At LightGlue's published CPU rate, 1,000 pairs at 1,024 to 2,048 keypoints is minutes, not seconds, on an M1 CPU. CoreML may help. This is an estimate, not a measurement.
- Three ways to get COLMAP 4 onto macOS 12.7, in rising effort: (a) test whether the Sequoia Homebrew bottle or an upstream binary simply runs (the OpenMVS binaries built for macOS 15 started fine; see section 2); (b) build the COLMAP 4.2 CLI with `MACOSX_DEPLOYMENT_TARGET=12.0`, which pulls in OpenImageIO, Ceres and onnxruntime builds; (c) stay on pycolmap 3.11.1 (SIFT and the incremental mapper only), run ALIKED+LightGlue in the sidecar with torch on MPS or onnxruntime, and write the matches into the COLMAP database (the hloc pattern).
- Ciclop: the camera is fixed and the object turns, so camera pose k is the calibrated base pose rotated about the fitted axis by the motor angle. Write those poses into `images.txt`, extract masked features, and run `point_triangulator`. A small custom refinement, for example pyceres 2.5 (which loads on macOS 12) with the axis direction, axis point, intrinsics and an angle offset as the only free parameters, keeps the single-axis structure that loose 6-DoF priors throw away.
- Learned features do not create texture. On plain, shiny or symmetric objects, known poses and masks matter more than the choice of feature.

### Gaps

- No published M1 timings for COLMAP 4 with ALIKED, LightGlue or LoMa through ONNX, and no list of which of these models the CoreML execution provider actually accelerates.
- Which LoMa weights COLMAP 4.2 ships (the default set or the commercially trained one) was not checked.
- Whether COLMAP 4.2 builds for a macOS 12 deployment target was not tested.

## 2. Dense MVS on Apple Silicon without CUDA (OpenMVS, COLMAP patch-match, learned MVS on MPS, plane sweep with known poses)

### Takeaway

On a Mac today, OpenMVS's CPU patch-match (`DensifyPointCloud`) is the only maintained classical dense stereo. COLMAP's `patch_match_stereo` still needs CUDA, or HIP since 4.2. The prebuilt OpenMVS 2.4.0 macOS arm64 binaries are statically linked and declare macOS 15.0 as their minimum, yet they started on the owner's macOS 12.7 M1. Learned MVS (MVSFormer++ Apache-2.0, PatchmatchNet MIT) has about half the DTU error of classical methods, but no published MPS runs, and MVSFormer++ needs about 6 GB at 1152x1536 on CUDA. All of these take known poses directly, so the turntable can skip SfM.

### Cited Findings

**COLMAP dense**

- pycolmap's `patch_match_stereo` "requires a version of PyCOLMAP compiled with CUDA support", and the PyPI wheels, macOS included, are not built with CUDA. [pycolmap docs via search](https://docsearch.algolia.com/mcp/docs/repo/colmap/pycolmap); [COLMAP FAQ](https://colmap.github.io/faq.html)
- COLMAP 4.2.0 added ROCm/HIP acceleration for `patch_match_stereo` (mutually exclusive with CUDA). 4.1.0 added `MVS_ENABLED` to build without the MVS module. No Metal or CPU stereo path is listed. [COLMAP changelog](https://colmap.github.io/changelog.html)
- A 2021 pull request that added PatchMatchNet as a Torch-based MVS module, so dense stereo would run without CUDA, was closed without being merged (`merged_at` empty). [colmap PR #1129](https://www.github.com/colmap/colmap/pull/1129)

**OpenMVS**

- AGPL-3.0, very active (pushed 2026-12-12). It covers dense point clouds, mesh reconstruction, mesh refinement "for recovering all fine details", and texturing. `MvsScalablePipeline.py` splits scenes that do not fit in memory. [cdcseacave/openMVS README](https://github.com/cdcseacave/openMVS)
- Local check: `OpenMVS_macOS_arm64.zip` from v2.4.0 (68 MB) contains DensifyPointCloud, ReconstructMesh, RefineMesh, TextureMesh, TransformScene, InterfaceCOLMAP, InterfaceMetashape, InterfacePolycam, InterfaceMVSNet, Tests and Viewer.app. `otool -L` shows each binary linking only system frameworks, libc++, libiconv and libSystem; everything else is static. `LC_BUILD_VERSION` is minos 15.0, sdk 15.5. Even so, `DensifyPointCloud --help` ran on the owner's machine and printed "CPU: Apple M1 (8 cores)", "RAM: 16.00GB", "OS: Darwin 21.6.0 (arm64)". No reconstruction was run. [OpenMVS v2.4.0 release](https://github.com/cdcseacave/openMVS/releases)
- Local check, `DensifyPointCloud --help` options relevant to webcam work: `--mask-path` (folder of `.mask.png` files), `--ignore-mask-label`, `--resolution-level` (default 1), `--max-resolution` (2560), `--min-resolution` (640), `--number-views` (5 neighbours per depth map), `--number-views-fuse` (2), `--iters` (3 patch-match iterations), `--geometric-iters` (2), `--sub-resolution-levels` (2).
- The 2026 roundup and the Instructables guide show OpenMVS built and run on macOS, but give no Apple Silicon timings. [Instructables: Free Photogrammetry on Mac OS](https://www.instructables.com/Free-Photogrammetry-on-Mac-OS-From-Photos-to-3D-Mo)

**Benchmark numbers (DTU, point-cloud protocol, mm, lower is better)**

- Accuracy / completeness / overall: Gipuma 0.283 / 0.873 / 0.578; COLMAP 0.400 / 0.664 / 0.532; CasMVSNet 0.325 / 0.385 / 0.355; TransMVSNet 0.321 / 0.289 / 0.305; GeoMVSNet 0.331 / 0.259 / 0.295; MVSFormer 0.327 / 0.251 / 0.289; MVSFormer++ 0.309 / 0.252 / 0.2805. [MVSFormer++, ICLR 2024, arXiv 2401.11673](https://arxiv.org/html/2401.11673v1)
- Tanks and Temples intermediate mean F-score: COLMAP 42.14, CasMVSNet 56.84, MVSFormer++ 67.03. [MVSFormer++](https://arxiv.org/html/2401.11673v1)
- Inference at 1152x1536 on an RTX A6000: MVSFormer++ 5,964 MB and 0.354 s per image; CasMVSNet 6,672 MB and 0.47 s; TransMVSNet 6,320 MB and 1.49 s; GeoMVSNet 9,189 MB and 0.369 s. [MVSFormer++](https://arxiv.org/html/2401.11673v1)
- Sparse views (DTU, 3 views, mesh Chamfer): COLMAP 1.52, TransMVSNet 1.35, 2DGS 1.69, 3DGS 3.54, Gaussian Surfels 4.06, FatesGS 0.92. [FatesGS, arXiv 2501.04628](https://arxiv.org/html/2501.04628v1)

**Licences**

- MVSFormer++: Apache-2.0. PatchmatchNet: MIT. [GitHub API: maybeLx/MVSFormerPlusPlus](https://github.com/maybeLx/MVSFormerPlusPlus); [GitHub API: FangjinhuaWang/PatchmatchNet](https://github.com/FangjinhuaWang/PatchmatchNet)
- MVSAnywhere (Niantic, 2025): "licensed under the terms of the following MVSAnywhere license which allows for non-commercial use only". [nianticlabs/mvsanywhere LICENSE](https://github.com/nianticlabs/mvsanywhere)

### Inferences

- The DTU "overall" numbers for MVS (0.28 to 0.53 mm) and the mesh Chamfer numbers for splat and SDF methods in section 3 (0.5 to 0.8 mm) use different protocols: point clouds against meshes, and different scan subsets. Do not rank across the two tables. Both are two orders of magnitude better than MONOCLE's measured 36 to 68 mm monocular depth error at 1 m. DTU uses 1600x1200 images of objects about 0.5 to 0.8 m away, so a 1280x720 C270 will do worse. Sub-millimetre to about 1 mm on well-textured objects is plausible but unmeasured.
- The turntable route: motor poses, then a COLMAP sparse model from `point_triangulator`, then `InterfaceCOLMAP`, `DensifyPointCloud --mask-path`, `ReconstructMesh`, `RefineMesh` and `TextureMesh`. The sidecar spawns these as helper binaries; AGPL is within the owner's licence policy. Start at `--resolution-level 0` (C270 frames are already small) and use `--number-views 5` on a 5 to 10 degree turntable step.
- The minos-15 OpenMVS binaries starting on macOS 12.7 shows that minos does not stop a statically linked command-line executable from launching here. A deeper code path can still hit a symbol missing on macOS 12, so a full run on a real capture is the test. If that fails, building OpenMVS from source with a macOS 12 deployment target is the fallback.
- Learned MVS on MPS: MVSFormer++'s 6 GB at 1152x1536 suggests 720p frames fit in 16 GB of unified memory. MPS op coverage (3D convolutions, `grid_sample`) and the history of a heavy MPS job crashing this machine make it a test item, not a plan. PatchmatchNet is smaller and a better first MPS experiment.
- Plane sweep with known poses: a WebGPU compute plane sweep (NCC over D depth planes against 4 or 5 neighbour views) is a few hundred lines. It would give per-keyframe depth to the existing TSDF with no CUDA and no new binary. Expect quality between the visual hull and OpenMVS patch-match. This is an engineering estimate.

### Gaps

- No OpenMVS runtime on an M1 was found or measured, and no OpenMVS DTU score was found.
- No MPS (or CoreML) runs of MVSFormer++ or PatchmatchNet were found.
- Whether the OpenMVS 2.4.0 macOS binaries complete a full densify, mesh, refine and texture run on macOS 12.7 is untested.

## 3. Gaussian splatting and surface extraction (2DGS, GOF, PGSR, RaDe-GS, SuGaR, surfels), trainers on Apple Silicon or WebGPU, and depth priors

### Takeaway

On DTU, the best splat surface methods now beat older neural SDFs in a fraction of the time: PGSR 0.52 mm (0.5 h on an RTX 4090), RaDe-GS 0.69, GOF 0.74, 2DGS 0.80, SuGaR 1.33. Every one of those reference implementations is non-commercial and CUDA-only: 2DGS, GOF, RaDe-GS, SuGaR and MILo use the Inria Gaussian-Splatting licence, and PGSR has its own non-commercial licence. The permissive pieces are gsplat (Apache-2.0, with a 2DGS rasteriser, CUDA) and DN-Splatter (Apache-2.0). The Mac trainers are msplat (Apache-2.0, fastest, macOS 14+), Brush (Apache-2.0, wgpu/Metal, also trains in a browser) and OpenSplat (AGPL, libtorch MPS). None of them exports meshes. Monocular depth priors used alone made sparse-view geometry worse in the one ablation found.

### Cited Findings

**DTU and Tanks and Temples numbers**

- PGSR paper, DTU mean Chamfer (mm) and training time, all on one RTX 4090: VolSDF 0.86 (>12 h), NeuS 0.84 (>12 h), Neuralangelo 0.61 (>128 h), SuGaR 1.33 (1 h), 2DGS 0.80 (0.32 h), GOF 0.74 (2 h), PGSR 0.52 (0.5 h). Tanks and Temples F1: Neuralangelo 0.50, SuGaR 0.19, 2DGS 0.32, GOF 0.46, PGSR 0.52 (0.75 h). [PGSR, arXiv 2406.06521](https://arxiv.org/html/2406.06521v2)
- Conflict on GOF's cost: GOF's own paper reports 0.74 in 18.4 min on an A100, while PGSR's table lists GOF at 2 h. [GOF arXiv, via capture_apps_turntable_laser.md](https://arxiv.org/html/2404.10772); [PGSR](https://arxiv.org/html/2406.06521v2)
- 2DGS: 0.80 in 10.9 min (30k iterations) and 0.83 in 5.5 min (15k) on an RTX 3090. The mesh comes from Open3D TSDF fusion of rendered depth. [2DGS arXiv](https://arxiv.org/html/2403.17888); [2DGS README](https://github.com/hbb1/2d-gaussian-splatting)
- RaDe-GS reports 0.69 on DTU, ahead of GOF (0.74) and 2DGS (0.80). A search snippet attributes this to "5-minute training"; that was not checked against the full text. [RaDe-GS, arXiv 2406.01467](https://export.arxiv.org/pdf/2406.01467)
- Newer claims, not verified: TriaGS 0.50 mm mean Chamfer (search snippet) [alphaxiv TriaGS](https://www.alphaxiv.org/abs/2512.06269.md); a community PGSR reimplementation on PyPI claims 0.47 after tuning [pypi pgsr](https://pypi.org/project/pgsr/); 2D-SuGaR 0.67 [arXiv 2605.00569](https://arxiv.org/pdf/2605.00569.pdf).

**Licences of the surface methods**

- The LICENSE files of 2DGS, Gaussian Opacity Fields, RaDe-GS, SuGaR and MILo are the Inria/MPII "Gaussian-Splatting License". It says the software "may be used 'non-commercially', i.e., for research" and "THE USER CANNOT USE, EXPLOIT OR DISTRIBUTE THE _SOFTWARE_ FOR COMMERCIAL PURPOSES". [hbb1/2d-gaussian-splatting LICENSE](https://github.com/hbb1/2d-gaussian-splatting); [autonomousvision/gaussian-opacity-fields](https://github.com/autonomousvision/gaussian-opacity-fields); [BaowenZ/RaDe-GS](https://github.com/BaowenZ/RaDe-GS); [Anttwo/SuGaR](https://github.com/Anttwo/SuGaR); [Anttwo/MILo](https://github.com/Anttwo/MILo)
- PGSR's licence: "Permission to use, copy, modify and distribute this software and its documentation for educational, research and non-profit purposes only. Any modification based on this work must be open-source and prohibited for commercial use." [zju3dv/PGSR LICENSE](https://github.com/zju3dv/PGSR). Its install uses CUDA builds of PyTorch and custom CUDA submodules. [PGSR README](https://github.com/zju3dv/PGSR)
- Gaussian Surfels (turandai/gaussian_surfels): GitHub detects no licence file, so it is all rights reserved by default. Its layout (`gaussian_renderer`, `submodules`, `train.py`) follows the Inria 3DGS codebase. [GitHub API: turandai/gaussian_surfels](https://github.com/turandai/gaussian_surfels)
- gsplat: Apache-2.0. `gsplat/rendering.py` defines `rasterization_2dgs` and `rasterization_2dgs_inria_wrapper`. The README describes CUDA acceleration with Linux and Windows wheels, and says gsplat matches the official PSNR/SSIM/LPIPS with "up to 4x less GPU memory" and "up to 15% less time". It does not mention MPS. [nerfstudio-project/gsplat](https://github.com/nerfstudio-project/gsplat); [rendering.py](https://github.com/nerfstudio-project/gsplat/blob/main/gsplat/rendering.py)
- DN-Splatter: Apache-2.0. It adds an edge-aware depth loss, monocular normal priors and smoothness so meshes can be extracted directly, and was evaluated mainly on indoor scenes. Its supplementary material ablates ZoeDepth and Depth Anything priors with sparse views (numbers not retrieved). [DN-Splatter, arXiv 2403.17822](https://arxiv.org/html/2403.17822v3); [GitHub API: maturk/dn-splatter](https://github.com/maturk/dn-splatter)

**Trainers that run without CUDA**

- **msplat:** Apache-2.0, "macOS 14+", Apple Silicon. The whole training step runs as fused Metal compute shaders. It reads COLMAP, nerfstudio and Polycam data. `pip install msplat` provides a `GaussianTrainer` with `train`, `export_ply` and `render_from_pose`. It does not mention 2DGS, masks or mesh export. M4 Max, Mip-NeRF 360, 7K iterations at full resolution: bicycle 59 s, counter 80 s, garden 77 s, room 74 s. Garden at 30K: 700 s, 3.51M Gaussians, PSNR 27.14. Version 1.1.4. [rayanht/msplat](https://github.com/rayanht/msplat)
- **Brush:** Apache-2.0. Runs on Windows, macOS, Linux, Android and in the browser (Chrome or Edge; web builds need Chrome 134+). "Training is fully supported natively, on mobile, and in a browser." It reads COLMAP and nerfstudio data. Masking works two ways: images with alpha, or a `masks` folder where black is ignored. It loads `.ply` and `.compressed.ply`. No depth priors or mesh export are mentioned. The latest tagged release is v0.3.0 (2025-09-14); main was pushed 2026-12-11. [ArthurBrussee/brush README](https://github.com/ArthurBrussee/brush); [GitHub API releases](https://github.com/ArthurBrussee/brush/releases)
- Brush Mac timings from its own pull requests, on an unnamed Mac:
  - PR #519: 5,000 steps of Mip-NeRF 360 garden, WGSL 422.5 s against native MSL 395.7 s.
  - PR #565 (November 2026): 7,000 garden steps, CubeCL native Metal 434.5 s against WGPU 466.2 s.
  - PR #554: garden at 1280 px for 3,000 steps in 80 s.
  - Issue #533: a Mac convergence regression (on macOS Tahoe), now closed.
  - [Brush #519](https://github.com/ArthurBrussee/brush/pull/519); [Brush #565](https://github.com/ArthurBrussee/brush/pull/565); [Brush #554](https://github.com/ArthurBrussee/brush/pull/554); [Brush #533](https://github.com/ArthurBrussee/brush/issues/533)
- **OpenSplat:** AGPLv3 (splatfacto-derived parts Apache-2.0). It runs on "Apple (Metal) GPUs" through MPS in libtorch and needs the Metal compiler (`xcrun -sdk macosx metal`). It reads COLMAP, OpenSfM, ODX, OpenMVG and nerfstudio data, requires sparse points (no random init), and takes a `masks` folder. It writes `.ply`, `.splat`, `.spz` and `.rad`. Memory is about 2,000 bytes per Gaussian, roughly 2 GB per million. CPU builds are "~100x slower". No mesh export, depth or 2DGS. [pierotofy/OpenSplat](https://github.com/pierotofy/OpenSplat). One user reported 2,000 steps in about 3 min on an M2. [capture_apps_turntable_laser.md, citing Radiance Fields](https://radiancefields.com/opensplat-adds-mac-gpu-acceleration)
- **gsplat-mps:** an AGPL-3.0 fork of gsplat 0.1.3 using OpenSplat's Metal code. The README says it "is not thoroughly tested". [iffyloop/gsplat-mps](https://github.com/iffyloop/gsplat-mps)
- **MLX-based trainers:** Splat Apple reports about 38.5 iterations/s on an M4 for its MLX backend (search snippet). [ghif/splat-apple](https://github.com/ghif/splat-apple). MLX's official install docs require macOS 14.0 or later. [MLX install docs](https://ml-explore.github.io/mlx/build/html/install.html)
- **LuluSplat:** a paid macOS app, macOS 15+ on M1 or later. Its Vanilla trainer is built on msplat and its MCMC trainer on metal-gauss; it exports `.ply` and `.splat`. [Radiance Fields on LuluSplat](https://radiancefields.com/lulusplat-trains-gaussian-splats-entirely-on-apple-silicon-macs)
- MetalSplat (MIT) trains 2DGS on Apple Silicon but "does not yet extract meshes". [capture_apps_turntable_laser.md, citing Radiance Fields](https://radiancefields.com/metalsplat-v0.3.0-trains-3dgs-and-2dgs-on-apple-silicon)

**Depth priors and few views**

- FatesGS (AAAI 2025), DTU 3-view mean Chamfer: FatesGS 0.92 (14 min per scene, about 4 GB, RTX 3090), NeuSurf 0.99 (14 h), MonoSDF 2.93, 2DGS 1.69, 3DGS 3.54, Gaussian Surfels 4.06. FatesGS uses Marigold monocular depth as a per-patch ranking loss plus smoothing, and adds multi-view feature consistency. In the little-overlap ablation the baseline scored 2.47, ranking and smoothing alone 2.56 (worse), and the full model 1.37. The authors say the ranking and smoothing losses "cannot ensure local details due to the lack of absolute scale information." [FatesGS, arXiv 2501.04628](https://arxiv.org/html/2501.04628v1)
- Other 3-view DTU surface papers exist (SparseSurf, AAAI 2026, with metric-depth supervision; two different "Sparse2DGS" papers; SparSplat), but their numbers were not retrieved. [SparseSurf](https://arxiv.org/pdf/2511.14633); [Sparse2DGS 2504.20378](https://arxiv.org/pdf/2504.20378); [Sparse2DGS 2505.19854](https://arxiv.org/html/2505.19854v2); [SparSplat](https://arxiv.org/pdf/2505.02175)

### Inferences

- Licence fork in the road: everything near the top of the DTU table is non-commercial code. That is fine for the owner experimenting privately, but it cannot ship in MONOCLE if MONOCLE is ever distributed commercially. The clean path is to reimplement the published ideas on a base MONOCLE can ship: 2DGS surfels with depth-distortion and normal-consistency losses (gsplat's Apache-2.0 2DGS as the reference), plus PGSR-style planar and multi-view consistency. Brush (Apache-2.0) or OpenSplat (AGPL) can be the Mac runtime. Ideas are not copyrighted, code is. This is not legal advice.
- macOS 12.7 narrows the field: msplat, MLX trainers and LuluSplat are out (macOS 14 or 15 minimum). The candidates are Brush (wgpu on Metal) and OpenSplat (libtorch MPS, which would share the sidecar's fragile torch 2.4.1 MPS budget). Neither is confirmed on macOS 12. Running Brush's wasm build in MONOCLE's renderer would need Chromium 134+. MONOCLE pins Electron ^33.2.0 ([apps/desktop/package.json](../../../../apps/desktop/package.json)), which ships Chromium 130 (general knowledge), so an Electron upgrade comes first.
- Rough M1 budget: the M1 GPU has 8 cores against 40 on an M4 Max, so expect about 5 to 8x slower per step (estimated from core counts, not measured). msplat's 60 to 80 s for 7K full-resolution Mip-NeRF 360 steps would then be about 5 to 10 min on an M1. A masked object at 720p with 100k to 300k Gaussians is far lighter than garden's 3.5M. Plan on 5 to 20 min for a 7K-step object run on an M1 until measured.
- Mesh from splats: the 2DGS recipe (render depth from every training view, then TSDF fuse) reuses MONOCLE's existing Open3D TSDF code. The trainer only has to render per-view depth; msplat's `render_from_pose` and Brush's renderer would need checking for a depth output.
- Depth priors: given DA3's 36 to 68 mm error at 1 m and the FatesGS ablation, use monocular depth only as a scale-free, weak regulariser (depth ranking or normals) in textureless regions. Pair it with multi-view photometric or feature consistency. Never use it as an absolute depth target.

### Gaps

- No verified M1 training time for any splat trainer, and no confirmation that Brush or OpenSplat runs on macOS 12.
- Exact training times conflict between papers (GOF 18.4 min against 2 h). RaDe-GS's timing was not read from the full text.
- DN-Splatter's mesh and sparse-view numbers were not retrieved.
- No independent evaluation of splat-derived meshes on webcam-quality object captures was found.

## 4. Feed-forward splats (DA3 Gaussian head and others) as fast initialisation for a short optimisation

### Takeaway

DA3's Gaussian head ships only on the Giant checkpoints, which are CC BY-NC 4.0 with 1.15 to 1.4B parameters. That makes it both licence-blocked and a poor fit for a 16 GB M1. The usable pieces are DA3-BASE and DA3-SMALL (Apache-2.0) for poses and depth, AnySplat (MIT code, weights licence unverified), and VGGT-1B-Commercial (commercial use allowed after an application). Treat feed-forward output as initialisation: DA3's own feed-forward novel-view PSNR is 21.3 dB on DL3DV, far from an optimised splat.

### Cited Findings

- DA3 checkpoints and licences:

  | Checkpoint                  | Parameters | Licence      |
  | --------------------------- | ---------- | ------------ |
  | DA3NESTED-GIANT-LARGE(-1.1) | 1.40B      | CC BY-NC 4.0 |
  | DA3-GIANT(-1.1)             | 1.15B      | CC BY-NC 4.0 |
  | DA3-LARGE(-1.1)             | 0.35B      | CC BY-NC 4.0 |
  | DA3-BASE                    | 0.12B      | Apache-2.0   |
  | DA3-SMALL                   | 0.08B      | Apache-2.0   |
  | DA3METRIC-LARGE             | 0.35B      | Apache-2.0   |
  | DA3MONO-LARGE               | 0.35B      | Apache-2.0   |
  - The GS head is listed only for Nested Giant-Large and Giant, and installing it requires a specific gsplat commit.
  - Pose estimation is available on Nested, Giant, Large, Base and Small, with an optional ray-head pose (`use_ray_pose`).
  - Exports are glb, npz, ply and 3DGS videos. The README does not mention MPS.
  - [ByteDance-Seed/Depth-Anything-3 README](https://github.com/ByteDance-Seed/Depth-Anything-3)

- MONOCLE's sidecar defaults to `depth-anything/DA3-BASE` and maps "large" to `DA3-LARGE-1.1` and "giant" to `DA3-GIANT-1.1`. [sidecar/tests/test_multiview_color.py](../../../../sidecar/tests/test_multiview_color.py); [sidecar/tests/test_scan_engine.py](../../../../sidecar/tests/test_scan_engine.py)
- DA3 feed-forward novel-view synthesis (12 context views, 270x480), PSNR:

  | Method     | DL3DV | Tanks and Temples |
  | ---------- | ----- | ----------------- |
  | pixelSplat | 16.55 | 13.81             |
  | MVSplat    | 18.13 | 14.81             |
  | DepthSplat | 19.24 | 15.80             |
  | DA3        | 21.33 | 18.10             |

  The paper predicts Gaussians in one pass and does not report a follow-up optimisation. [DA3, arXiv 2511.10647](https://arxiv.org/html/2511.10647v1)

- DA3 throughput on an A100 (32 images at 504x336): Giant 37.6 FPS, Large 78.4, Base 126.5, Small 160.5, against VGGT 34.1. DTU pose AUC@3: VGGT 79.2, DA3-Giant 94.1, DA3-Large 70.2. [DA3](https://arxiv.org/html/2511.10647v1)
- AnySplat (SIGGRAPH Asia 2025): the repo is MIT. It is feed-forward from uncalibrated images and predicts Gaussians, depth and poses, with geometry "supervised by pseudo-geometry priors obtained by the pretrained VGGT". Weights download from Hugging Face `lhjiang/anysplat`. [InternRobotics/AnySplat README](https://github.com/InternRobotics/AnySplat)
- InstantSplat ("Sparse-view Gaussian Splatting in Seconds"): the code LICENSE is Apache-2.0, but the install downloads a MASt3R checkpoint, and MASt3R is CC BY-NC-SA 4.0. [NVlabs/InstantSplat README](https://github.com/NVlabs/InstantSplat); [naver/mast3r LICENSE](https://github.com/naver/mast3r)
- VGGT: in July 2025 the code licence was updated to permit commercial use (excluding military). Only the new VGGT-1B-Commercial checkpoint is commercial; the original stays non-commercial. Access goes through an automated application form. Co3D AUC@30 is 90.37 against 89.98 for the original. [facebookresearch/vggt README](https://github.com/facebookresearch/vggt)

### Inferences

- A licence-clean fast initialisation for the hand-held and hand-turned modes:
  1. Run DA3-BASE any-view on the keyframes for poses and depth.
  2. Optionally refine the poses with COLMAP (`point_triangulator` plus bundle adjustment).
  3. Back-project the masked depth into a point cloud and use it as the splat seed. OpenSplat needs seed points; Brush and msplat read COLMAP `points3D`.
  4. Run 2K to 5K steps of photometric optimisation.
  5. Render depth and TSDF-fuse it.

  The optimisation corrects the monocular prior's scale and shape errors wherever there is texture.

- On the Ciclop, use the motor poses rather than DA3 poses. DA3 depth is only a seed for textureless regions.
- Licence flag for the owner: the DA3-LARGE-1.1 and DA3-GIANT-1.1 options already in the sidecar are CC BY-NC 4.0. The earlier "AGPL OK" decision does not cover non-commercial weights. That is fine for personal use, but either option is a blocker for any commercial distribution.
- A 1.15B-parameter Giant model on an M1 with capped MPS memory is unlikely to be practical even for personal use, given the earlier MPS crash. This is an inference; it was not tested.

### Gaps

- AnySplat's weights licence and size, and its MPS feasibility, were not verified.
- No study was found that measures feed-forward init plus short optimisation against SfM init for object meshes.
- DA3 GS-head quality on small objects is not reported.

## 5. Turntable photogrammetry specifics (background removal licences, masks in SfM and MVS, hull plus photo-consistency, known-pose advantage, lighting, commercial practice)

### Takeaway

On the Ciclop, known poses are the decisive advantage. Masks plus motor poses remove both turntable failure modes: the static background that pins SfM to a static camera, and symmetric or low-texture objects that break matching. For masks use BiRefNet (MIT) or U-2-Net/IS-Net, not rembg's default model, which is RMBG-2.0 under a non-commercial licence. Feed the same masks to feature extraction, OpenMVS densification and the splat trainer, then use photo-consistency (OpenMVS `RefineMesh` or a splat optimisation) to recover the concavities the visual hull cannot.

### Cited Findings

**Background removal licences**

- rembg is MIT. Its default model is `bria-rmbg` (RMBG-2.0, about 1.02 GB, runs at 1024x1024), and the README says RMBG-2.0 "is released under a BRIA license that requires a paid agreement for commercial use". The README also warns that "Model weights carry their own licenses, independent of rembg's MIT license". [danielgatis/rembg README](https://github.com/danielgatis/rembg)
- Other models rembg offers:
  - u2net, u2netp and silueta (U-2-Net).
  - isnet-general-use.
  - The BiRefNet family: general, general-lite, dis, hrsod, massive, dynamic.
  - ben3: MIT, but it carries Meta's DINOv3 licence restrictions.
  - sam.
  - `birefnet-general-fp16` is "usually slower" on CPU.
  - [rembg README](https://github.com/danielgatis/rembg)
- BiRefNet: MIT. U-2-Net: Apache-2.0. [GitHub API: ZhengPeng7/BiRefNet](https://github.com/ZhengPeng7/BiRefNet); [GitHub API: xuebinqin/U-2-Net](https://github.com/xuebinqin/U-2-Net)
- RMBG-2.0 is built on the BiRefNet architecture with BRIA's own data and is CC BY-NC 4.0; commercial use needs an agreement. BRIA's GitHub page carries a "Commercial Ready" badge, which conflicts with the model card. [briaai/RMBG-2.0 model card](https://huggingface.co/briaai/rmbg-2.0); [Bria-AI/RMBG-2.0 GitHub](https://github.com/Bria-AI/RMBG-2.0)

**Masks through the pipeline**

- COLMAP `mask_path` (no features where the mask is 0). [COLMAP FAQ](https://colmap.github.io/faq.html)
- OpenMVS `--mask-path` with `.mask.png` files and `--ignore-mask-label` (local check, section 2).
- Brush (alpha or a `masks` folder). [Brush](https://github.com/ArthurBrussee/brush)
- OpenSplat (a `masks` folder). [OpenSplat](https://github.com/pierotofy/OpenSplat)
- Apple Object Capture (per-sample masks). [capture_apps_turntable_laser.md](../Real%20time%20fusion%20and%20depth%20models/capture_apps_turntable_laser.md)

**Hull plus refinement, and accuracy**

- Turntable literature commonly builds a visual hull first and then refines it with feature points or stereo, and notes that silhouette methods need accurate calibration. [search result set, e.g. HKU hub paper](https://hub.hku.hk/bitstream/10722/138033/1/Content.pdf); [Koç University IVC 2004](https://mysite.ku.edu.tr/yyemez/wp-content/uploads/sites/337/2023/05/IVC2004.pdf). Carved visual hulls and space carving theory are in the earlier note.
- Low-cost turntable rigs for small artefacts appear in the photogrammetry literature (DSLR on a turntable, ISPRS 2019), but no webcam-specific accuracy figures were found. [ISPRS Archives XLII-2-W15, 2019](https://isprs-archives.copernicus.org/articles/XLII-2-W15/751/2019/isprs-archives-XLII-2-W15-751-2019.pdf)
- Lighting and capture practice (Apple: turntable, light tent, uncluttered background, flip the object) and commercial turntable handling (Agisoft "exclude stationary tie points", RealityScan AI masking, EinScan coded targets) are in the earlier note. [capture_apps_turntable_laser.md](../Real%20time%20fusion%20and%20depth%20models/capture_apps_turntable_laser.md)

### Inferences

- A concrete Ciclop photogrammetry mode, built only from parts above:
  1. Run the chessboard platform calibration for the axis (from the earlier note).
  2. Capture 36 to 72 frames per revolution (5 to 10 degree steps) at 1280x720 with the lasers off and diffuse light. Do a second pass with the object flipped, or with the camera tilted, for the top and bottom.
  3. Make masks with BiRefNet-general-lite in onnxruntime in the sidecar. Optionally intersect them with a "platform empty" difference image.
  4. Get poses from the motor angle, extract masked features, and run `point_triangulator`.
  5. Run OpenMVS `DensifyPointCloud --mask-path`, then `ReconstructMesh`, then `RefineMesh` (photo-consistency), then `TextureMesh`.
  6. Fuse with the laser points where both exist; the laser covers the plain regions photogrammetry cannot.
- With masks and known poses, the static background stops mattering, and the "turn slower" and stationary-feature problems of the hand-turned mode disappear on the Ciclop.
- Plain, uniformly coloured objects give photo-consistency nothing to match. On those the laser (or a projected speckle pattern) is the only real detail source. This is general photogrammetry knowledge, not sourced here.
- The C270 is a 720p fixed-focus webcam. Its depth of field at Ciclop distances limits fine detail more than any algorithm choice. This is not measured; check sharpness (Laplacian variance) per frame.

### Gaps

- No timing of BiRefNet or U-2-Net ONNX on an M1 (CPU or CoreML) was found.
- No published accuracy comparison of known-pose against free SfM for turntables (same gap as the earlier note).
- How much `RefineMesh` gains on webcam-resolution turntable data has not been measured.

## 6. Views and tools a scanning app could offer around these (coverage map, per-view quality, missing-coverage hints, WebGPU splat viewer, mesh against splat export)

### Takeaway

Most of the useful views come straight out of diagnostics these pipelines already compute: registration and reprojection error per view, the match graph, triangulation-angle coverage per surface patch, and per-view training PSNR from the splat optimisation. For display, the PlayCanvas engine (MIT) has a compute-shader WebGPU splat renderer with a WebGL2 fallback, and Spark (MIT) is a THREE.js renderer. Export both: a mesh for printing and measurement, and a splat (PLY, SPZ, SOG) for appearance.

### Cited Findings

- PlayCanvas engine 2.19.0 (2026-06-03) added a compute-based WebGPU Gaussian splat renderer, with culling, projection and GPU radix sort in compute shaders. On an M4 Max, WebGL2 against WebGPU: 137.2 against 138.7 fps at 1M splats, 13.3 against 75.8 fps at 35M. On an iPhone 13 Pro Max: 38.1 against 77.6 fps at 1M. Browsers without WebGPU fall back to WebGL2. SuperSplat, SplatTransform and the engine are MIT. Streamed SOG gives level-of-detail loading. [PlayCanvas blog](https://blog.playcanvas.com/new-in-supersplat-webgpu-and-streaming-bring-huge-performance-wins)
- Spark (World Labs): a THREE.js Gaussian splat renderer that mixes splats with meshes and reads PLY, SOG, SPZ, SPLAT and KSPLAT; MIT, version 2.0. [sparkjs.dev](https://sparkjs.dev/); [GitHub API: sparkjsdev/spark](https://github.com/sparkjsdev/spark)
- GaussianSplats3D: MIT, last pushed 2025-10. Its 2DGS support was announced 2024-07-20, per the 2DGS README. [GitHub API: mkkellogg/GaussianSplats3D](https://github.com/mkkellogg/GaussianSplats3D); [2DGS README](https://github.com/hbb1/2d-gaussian-splatting)
- Export formats from trainers: OpenSplat writes `.ply`, `.splat`, `.spz` and `.rad` plus a cameras JSON. Brush loads `.ply` and `.compressed.ply`, and logs to Rerun (made an optional default-on feature in PR #561). [OpenSplat](https://github.com/pierotofy/OpenSplat); [Brush #561](https://github.com/ArthurBrussee/brush/pull/561)
- Coverage heatmaps (RealityScan 2.0: green means enough coverage, red or orange means more photos needed) and capture dials and domes are documented in the earlier note. [capture_apps_turntable_laser.md](../Real%20time%20fusion%20and%20depth%20models/capture_apps_turntable_laser.md)

### Inferences

- Views worth building, each fed by data the pipeline already has:
  - **Camera coverage dome.** Registered camera centres on a sphere around the object, binned by azimuth and elevation and coloured by the count of good views (sharp, masked, registered). On the Ciclop it is a ring per pass.
  - **Per-view quality table.** Registration status, inlier matches, mean reprojection error, sharpness and mask area. Flag outliers and let the user drop a frame and re-run.
  - **Surface coverage map.** For each mesh vertex, count views that see it within about 60 degrees of its normal, and take the largest baseline angle among them. Colour vertices with fewer than 3 views or under about 5 degrees of triangulation angle. That drives "capture more here" hints and the next-pass suggestion (tilt up, flip).
  - **Splat training monitor.** Per-view PSNR; a view that stays low points to a pose error or motion blur.
  - **Error-in-mm overlay on the Ciclop.** Laser points against the photogrammetry mesh, as a heatmap, with the platform chessboard providing scale.
- Mesh against splat: export STL, 3MF or textured OBJ/GLB for printing, and PLY, SPZ or SOG for viewing. Keep the splat as an optional appearance layer; the printable product is the mesh.
- Integration split:
  - **Sidecar Python:** onnxruntime masks, DA3-BASE, pycolmap 3.11.1, pyceres 2.5 axis refinement, Open3D TSDF.
  - **Helper binaries:** OpenMVS 2.4 (already starts on 12.7), and a COLMAP 4 CLI if it can be built for macOS 12.
  - **Renderer (WebGPU):** the splat viewer (PlayCanvas engine or Spark), a plane-sweep depth kernel, and possibly Brush's wasm trainer after an Electron upgrade.

### Gaps

- No user studies quantifying the effect of coverage maps on scan success were found (same gap as the earlier note).
- The PlayCanvas WebGPU compute renderer under Electron 33 on macOS 12.7 has not been tested.
- No source was found for which Electron release, if any, will drop macOS 12. That limits how far Electron can be upgraded for Brush's Chromium 134 requirement.
