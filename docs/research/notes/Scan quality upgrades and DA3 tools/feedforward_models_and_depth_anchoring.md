# Feed-forward multi-view models, prior-conditioned depth, metric and video depth, and depth anchoring for MONOCLE webcam scans

Current to 12 December 2026. This file adds to two earlier surveys and does not repeat them: `docs/research/notes/Real time fusion and depth models/multiview_models_and_learned_slam.md` and `monocular_depth_models.md`. Those cover DA3 licences and benchmark tables, VGGT/π³/MapAnything licences, the streaming and SLAM families (CUT3R, TTT3R, StreamVGGT, LingBot-Map, VGGT-SLAM, MASt3R-SLAM), the Jetson metric-depth benchmark, VDA basics, PromptDA and Prior Depth Anything basics, and HI-SLAM2. DA3 is covered by another researcher and appears here only as a baseline. "Inference" marks my own reasoning. "Snippet" marks a number seen only in a search summary.

How MONOCLE's own measurements read against the literature: a per-frame affine fit against true depth still leaves 36 to 68 mm median error at about 1 m, which is 3.6 to 6.8 % relative. That matches the oracle-scaled error floor of single-image models in the earlier survey (Middlebury AbsRel after a per-image oracle scale: DA2-S 8.93 %, DA3-Metric-L 5.97 %, UniDepthV2-B 3.90 %, MoGe-2-L 3.78 %; [Jetson benchmark](https://arxiv.org/html/2610.27199)). Even a perfect per-frame scale leaves several centimetres of shape error. The findings below point to the methods that get under that floor.

## Q1. Multi-view feed-forward models newer or better than DA3 for object-scale reconstruction

### Takeaway

On DTU, the only object-scale benchmark these papers share, the ranking by point-map accuracy (mean Acc, mm) is WorldMirror 1.017, then π³ 1.198, then VGGT 1.338. With all priors given, WorldMirror reaches 0.735. On a fresh 2026 cross-benchmark, π³ and VGGT trail DA3-Giant on pose. DA-Next, a DA3-Giant derivative, roughly halves DA3-Giant's depth error. None of the stronger models is both permissively licensed and known to run on macOS 12. VGGT-1B-Commercial is still the only stronger-than-DA3-BASE object-pose model with commercial-use weights. MapAnything-apache is permissive but weaker than its own non-commercial checkpoint. The rest are non-commercial, Tencent community licence, or licence-unknown.

### Cited Findings

**Object-scale (DTU) and scene point-map accuracy, π³ protocol**

- π³ paper, Table 3, DTU Acc / Comp / NC (means): π³ 1.198 / 1.849 / 0.678; VGGT 1.338 / 1.896 / 0.676; FLARE 2.541 / 3.174 / 0.684; Fast3R 3.340 / 2.929 / 0.671; CUT3R 4.742 / 3.400 / 0.679. ETH3D: π³ 0.194 / 0.210; VGGT 0.280 / 0.305. ([π³ paper](https://arxiv.org/html/2507.13347))
- π³ paper, Table 2, dense-view 7-Scenes Acc / Comp: π³ 0.016 / 0.022, VGGT 0.022 / 0.026, CUT3R 0.023 / 0.027. NRGBD: π³ 0.015 / 0.013, VGGT 0.017 / 0.015. ([π³ paper](https://arxiv.org/html/2507.13347))
- π³ paper, Table 1, Co3Dv2 pose AUC@30 / RRA / RTA: VGGT 88.59 / 98.96 / 97.13; π³ 88.41 / 99.05 / 97.33; CUT3R 75.82; Fast3R 73.43. ([π³ paper](https://arxiv.org/html/2507.13347))
- π³ paper, Table 4, video depth with one scale per sequence, AbsRel / δ<1.25. Bonn: π³ 0.049 / 0.975, VGGT 0.057 / 0.966, CUT3R 0.078 / 0.937, MASt3R 0.188. KITTI: π³ 0.038, VGGT 0.062. ([π³ paper](https://arxiv.org/html/2507.13347))
- WorldMirror (Tencent Hunyuan; arXiv 2510.10726, Oct 2025; ICML 2026 poster), Table 1, Acc mean / median. DTU: VGGT 1.338 / 0.779; π³ 1.198 / 0.646; WorldMirror without priors 1.017 / 0.564; with intrinsics 0.977; with depth 0.831; with camera pose 0.990; with all three 0.735 / 0.461. 7-Scenes: no priors 0.043, all priors 0.018. Pose (Table 2) RealEstate10K AUC@30: WorldMirror 86.28, π³ 85.90, VGGT 77.62. ([WorldMirror paper](https://arxiv.org/html/2510.10726v1))
- HunyuanWorld-Mirror model card: 1B parameters, F32 safetensors. It accepts any subset of camera pose, calibrated intrinsics and depth. It outputs point clouds, multi-view depth, cameras, normals and 3D Gaussians in one pass. Licence tag: `tencent-hunyuanworld-mirror-community`. The card states no territorial terms. ([HF card](https://huggingface.co/tencent/HunyuanWorld-Mirror))
- Sibling Tencent Hunyuan community licences (3D 2.0/2.1, Video, World 1.0) define the licensed "Territory" as worldwide excluding the EU, UK and South Korea. HunyuanWorld 1.0 commercial use is capped at 1 million MAU. I did not read the WorldMirror licence text itself. ([CGWORLD on HunyuanWorld 1.0](https://cgworld.jp/flashnews/01-202508-HunyuanWorld.html); [ScanCode Hunyuan 3D 2.0 licence](https://scancode-licensedb.aboutcode.org/tencent-hunyuan-3d-2.0-cla.html))

**2026 cross-benchmark (SpatialBench, arXiv 2605.27367; NeurIPS 2026 slides)**

- SpatialBench evaluates 41 variants from 31 methods. These include VGGT, Fast3R, FastVGGT, MUSt3R, MapAnything, OmniVGGT, π³, π³-X, AMB3R, DA3 Small to Nested, WorldMirror, VGGT-Ω, LingBot-Map, InfiniteVGGT, LongStream, the chunked VGGT-Long, π³-Long and DA3-Streaming, MASt3R-SLAM, VGGT-SLAM, and the test-time-training TTT3R, Scal3R and LoGeR. ([SpatialBench](https://arxiv.org/html/2605.27367))
- SpatialBench Table 1, sparse regime: sparse AbsRel / sparse AUC@30 / time. VGGT 0.105 / 0.700 / 0.40 s. π³ 0.092 / 0.742 / 0.20 s. DA3-Giant 0.095 / 0.785 / 0.47 s. DA-Next 0.050 / 0.809 / 0.50 s. Medium regime F-score: VGGT 0.661, π³ 0.649, DA3-Giant 0.742, DA-Next 0.727. In the dense regime most full-context feed-forward models ran out of memory (OOM defined as over 140 GB). ([SpatialBench](https://arxiv.org/html/2605.27367))
- Test-time training on long inputs: LoGeR lifts π³'s dense AUC@30 from 0.524 to 0.598 and cuts ATE from 16.4 to 4.60. TTT3R lifts CUT3R from 0.165 to 0.321. ([SpatialBench](https://arxiv.org/html/2605.27367))
- DA-Next is the SpatialBench authors' baseline (Ropedia). It extends DA3-Giant with scale tokens for end-to-end metric scale and is trained on 18 datasets, including their egocentric and wrist-view DA-Next-5M. Weights are at `ropedia-ai/DA-Next`. ([search summary of SpatialBench and NeurIPS slides](https://arxiv.org/pdf/2605.27367)) The Hugging Face page has no model card and no licence. ([HF DA-Next](https://huggingface.co/ropedia-ai/DA-Next))

**Other 2026 items (snippet level, not read in full)**

- PURE (arXiv 2610.14698) is unlabeled post-training that improves VGGT, π³ and DA3. ReVar3R (arXiv 2610.07883) finds that the confidence channels of frozen VGGT, π³ and MASt3R are weak under distribution shift, with DTU among its test sets. Spark3R (arXiv 2605.06270) reduces tokens for speed. A corruption-robustness benchmark (arXiv 2612.02105) compares VGGT, π³, VGGT-Ω and DA3-Giant on ScanNet++. ([search results](https://arxiv.org/pdf/2610.14698); [ReVar3R](https://arxiv.org/html/2610.07883v1); [Spark3R](https://arxiv.org/pdf/2605.06270); [robustness benchmark](https://arxiv.org/html/2612.02105))
- E3D-Bench (arXiv 2506.01933, NVIDIA/UT Austin) benchmarks 16 geometric foundation models, with DTU in sparse-view depth, reconstruction and NVS. A summary says VGGT leads across tasks. I did not reach its DTU tables. ([E3D-Bench](https://arxiv.org/abs/2506.01933))
- ViGeo (arXiv 2605.30060) is a 1.26B ViT-G video geometry model with offline, streaming and chunked modes in one network. Table 14 reports 10.00 FPS against VGGT's 10.96 at 16 images and 518x518 on an H20, with 700 to 800 images under full attention against VGGT's 200 to 250. No licence is stated. ([ViGeo](https://arxiv.org/html/2605.30060))

**Learned SLAM updates since the earlier survey**

- VGGT-SLAM 2.0 code is released (January 2026) under BSD-2-Clause and was accepted to RSS 2026. "Real-time code" was added in June 2026. It downloads "our fork of VGGT" and links VGGT's licence separately. The README mentions no MPS or CPU support. ([VGGT-SLAM repo](https://github.com/MIT-SPARK/VGGT-SLAM))
- ViPE (NVIDIA video pose engine) estimates intrinsics, poses and "near-metric" dense depth by dense bundle adjustment with a metric depth prior. Priors include MoGe-2 (default), Depth Pro 2 L/H+, DA3, UniDepth and VDA. Reported speeds are about 16 FPS with Depth Pro 2 L, 14 with H+ and 12 with MoGe-2 (GPU unspecified). Its NVIDIA-authored code is Apache-2.0, but bundled third-party code keeps its terms, including Unik3D under BY-NC-SA 4.0. It builds CUDA extensions with nvcc 12.8. ([ViPE repo](https://github.com/nv-tlabs/vipe))

### Inferences

- For a 0.3 to 1 m object, the published DTU ranking (WorldMirror < π³ < VGGT < DA3-BASE in Acc error) favours newer models by tens of percent, not by an order of magnitude. The DA3 paper puts DA3-BASE DTU Chamfer at 2.87 mm unposed and 2.36 mm posed ([DA3 paper](https://arxiv.org/abs/2511.10647), via the earlier survey). Every option sits in the 1 to 3 mm class on DTU. The big step for MONOCLE is moving from per-frame monocular depth (3.6 to 6.8 % measured, about 40 to 70 mm) to any multi-view model (millimetre class on DTU). Which multi-view model matters much less.
- Caveat on those DTU numbers: π³-style point-map evaluation (inherited from Spann3R and CUT3R) aligns the prediction to ground truth before measuring. I did not verify the exact alignment in this session. These are shape errors after a best-case similarity alignment, not raw metric errors.
- Licence-clean upgrade paths beyond DA3-BASE: VGGT-1B-Commercial (DTU Acc 1.338 against DA3-BASE's worse Chamfer, gated, custom VGGT licence), MapAnything-apache, and DA-Next if its licence turns out permissive (unknown). WorldMirror is the strongest on DTU and accepts priors, but under a Tencent community licence that, if it follows the family pattern, excludes EU, UK and South Korea users. That is a distribution problem for an open-source app even though AGPL is acceptable to the owner. π³/π³-X, VGGT-Ω, Pow3R and the CUT3R family stay non-commercial, as in the earlier survey.
- Superseded relative to the earlier survey: CUT3R is superseded by TTT3R and test-time training (LoGeR/Scal3R) for long inputs; VGGT-SLAM 1.0 by 2.0; DA3-Giant on sparse and medium inputs by DA-Next (depth only, not ATE).

### Gaps

- No licence found for DA-Next, ViGeo, OmniVGGT (see Q2) or the WorldMirror weights text.
- No CO3D or OmniObject3D point-map accuracy for any of these models. DTU is the only object-scale point-map benchmark in the papers read.
- SpatialBench's per-dataset tables (Appendix F) were not read, so DTU numbers for DA3-BASE, MapAnything and DA-Next on one protocol are still missing.

## Q2. Models that take depth-sensor depth or known poses as input, with numbers

### Takeaway

Feeding known poses and intrinsics, and especially metric depth, into a multi-view model sharply improves its output. MapAnything's multi-view inlier ratio rises from 58.6 % (images only) to 92.0 % (images plus intrinsics, poses and depth). OmniVGGT's DTU multi-view depth error falls from 1.1 % to 0.3 % with depth input. WorldMirror's DTU point accuracy improves from 1.017 to 0.735 mm with all priors. Pose conditioning is honoured well by DA3 and MapAnything. A 2026 benchmark found OmniVGGT, π³-X and WorldMirror do not fully conform to injected poses. For single-view densification from sparse BA landmarks, Prior Depth Anything is the right tool (AbsRel about 1.5 to 3.9 % with SfM points, against 4.8 to 5.9 % for post-aligned DA2-L). PromptDA fails on sparse points but is strong on low-resolution dense depth. The sensor-specific Camera Depth Models are non-commercial and not trained on Orbbec hardware.

### Cited Findings

**MapAnything (Meta; Apache checkpoint available)**

- Multi-view, 50 views, averaged over ETH3D, ScanNet++ v2 and TartanAirV2 (Table S.1; column headers garbled in extraction; τ is the inlier ratio). Images only τ 58.6. With intrinsics, 61.5. With poses, 76.8. With intrinsics and poses, 80.5. With depth, 77.2. With intrinsics, poses and depth, 92.0, or 94.9 in the sparse-depth variant. The text states that performance rises as more modalities are given. ([MapAnything paper](https://arxiv.org/html/2509.13414))
- Two-view (Table 2): pose AUC with images only is MapAnything 56.0 against VGGT 34.2, Pow3R 36.9 and MASt3R 37.3. With intrinsics and poses, MapAnything 93.6 against Pow3R 67.5. With intrinsics, poses and depth, point τ is 82.0 for MapAnything against 90.1 for Pow3R, and depth τ is 81.5 against 89.0. ([MapAnything paper](https://arxiv.org/html/2509.13414))
- Multi-view metric depth on Robust-MVD (Table 4, rel / τ). ScanNet: MapAnything unposed 22.23 / 10.6; with K and poses 5.58 / 48.1; MVSA 3.70 / 62.9. With per-scene alignment and no K or poses: π³ 1.98 / 83.6, VGGT 2.34 / 80.6, MapAnything 3.47 / 67.0. ([MapAnything paper](https://arxiv.org/html/2509.13414))
- Single-image calibration, average angular error (Table 3): MapAnything 1.06°, MoGe-2 1.95°, AnyCalib 2.01°, VGGT 4.00°. ([MapAnything paper](https://arxiv.org/html/2509.13414))
- The Apache model is trained on 6 datasets and the CC BY-NC model on 13. The paper says the Apache model shows "a decrease in performance" but is "still competitive with the VGGT baseline"; the comparison is only in figures. The encoder is DINOv2 ViT-G and the multi-view transformer has 16 layers at width 1536. ([MapAnything paper](https://arxiv.org/html/2509.13414))
- API: per-view optional `intrinsics` or `ray_directions`, `depth_z` (dense H x W), `camera_poses` (OpenCV cam2world) and `is_metric_scale`. Mixed inputs per view are allowed. `depth_z` requires intrinsics. If any view has a pose, view 0 must too. Inputs are 518 px on the long side. Torch is not pinned, and examples use CUDA or CPU with no MPS mention. Checkpoints are `facebook/map-anything` (CC BY-NC 4.0) and `facebook/map-anything-apache` (Apache 2.0), with `-v1` variants from September 2025. Code is Apache 2.0. ([MapAnything README](https://github.com/facebookresearch/map-anything))

**OmniVGGT (CVPR 2026)**

- A GeoAdapter (26.8M extra parameters) injects depth and camera intrinsics and extrinsics into a VGGT-style model. Partial priors on 30 to 100 % of views are supported via placeholder tokens. Speed is about 0.2 s, the same as VGGT. ([OmniVGGT](https://arxiv.org/html/2511.10560v2))
- Multi-view depth (Table 3, rel / τ): DTU RGB-only 1.1 / 93.9, with depth 0.3 / 99.5. ETH3D 1.8 / 87.5 rising to 0.5 / 98.7. Co3Dv2 pose AUC@30: RGB 88.4, with depth 91.3, with K and RT 93.4. 7-Scenes Acc: RGB 0.104, with depth 0.085, with K and RT 0.037, all 0.036. RGB-only OmniVGGT is worse than VGGT on 7-Scenes (0.104 against 0.087 Acc). ([OmniVGGT](https://arxiv.org/html/2511.10560v2))
- No code or weights licence found. ([OmniVGGT](https://arxiv.org/html/2511.10560v2))

**Prior conformance (SpatialBench Table 3)**

- DA3-Giant with GT camera: AbsRel 0.095 to 0.078 and AUC@30 0.785 to 0.984 (sparse). MapAnything with GT depth and camera: AbsRel 0.153 to 0.020, AUC@30 0.579 to 0.982. The authors write that "injecting GT depth priors consistently drives depth estimation to near-perfect accuracy" and that camera-prior effects are "inconsistent": OmniVGGT, π³-X and WorldMirror "fail to fully conform to the injected camera poses." ([SpatialBench](https://arxiv.org/html/2605.27367))

**Single-view prior-conditioned depth**

- Prior Depth Anything, Table 3, AbsRel % with SfM points / 8-line LiDAR / 100 random points. NYUv2: PriorDA 2.38 / 1.95 / 1.97 against post-aligned DA2-L 5.31 / 4.85 / 4.77. ScanNet: 3.85 / 2.15 / 2.04 against 5.88 / 4.60 / 4.68. ETH3D: 3.10 / 1.82 / 1.50 against 5.84 / 7.41 / 6.61. PromptDA on the same sparse inputs is 15 to 25 % AbsRel, so it does not handle sparse prompts. ([Prior Depth Anything](https://arxiv.org/html/2505.10565v1))
- Low-resolution depth prompts (Table 4, AbsRel % at 8x / 16x downsampling). NYUv2: PromptDA 1.61 / 1.75, PriorDA 1.72 / 2.73, Omni-DC 1.57 / 3.11. ScanNet: PromptDA 1.87 / 1.93, PriorDA 1.61 / 2.45. ([Prior Depth Anything](https://arxiv.org/html/2505.10565v1))
- The coarse step works in depth space. Each missing pixel gets its own scale and shift, fitted on its K = 5 nearest prior points with inverse-distance weights. On NYUv2 sparse input this pre-fill alone gives 2.42 AbsRel against 7.93 for plain interpolation, and the refined output gives 1.96. ([Prior Depth Anything](https://arxiv.org/html/2505.10565v1))
- Latency on an A100 at 480x640 for DA2-B plus ViT-S: 157 ms, made of 19 ms frozen model, 123 ms kNN alignment and 15 ms conditioned model. PromptDA-L takes 32 ms. ([Prior Depth Anything](https://arxiv.org/html/2505.10565v1))
- PriorDA repo: Apache-2.0 badge, with no separate statement on weights. A v1.1 ViT-B checkpoint (2025-08-30) uses a sparse mask instead of an error map. There is a `PriorDARefiner` plugin API that takes an image, a depth map and confidence. The conditioned ViT-L is "coming soon". No 2026 releases. ([Prior Depth Anything repo](https://github.com/SpatialVision/Prior-Depth-Anything)) Requirements pin `torch==2.2.2`, `torchvision==0.17.2` and `torch_cluster==1.6.3`. ([requirements.txt](https://raw.githubusercontent.com/SpatialVision/Prior-Depth-Anything/main/requirements.txt))
- PromptDA: Small model card licence is apache-2.0 ([HF PromptDA-S](https://huggingface.co/depth-anything/prompt-depth-anything-vits)). The code is Apache-2.0, and the documented prompt is 192x256 iPhone ARKit LiDAR depth. PromptDA++ is announced, with code and models "will be released". ([PromptDA repo](https://github.com/DepthAnything/PromptDA))
- Camera Depth Models (ByteDance Seed, "Manipulation as in Simulation", arXiv 2509.02530) take RGB plus raw sensor depth and output denoised metric depth. They are trained on ByteCameraDepth, 170k+ RGB-D pairs from seven cameras. Checkpoints cover RealSense D405/D435/L515, Azure Kinect and ZED 2i. ([CDM paper](https://arxiv.org/html/2509.02530v1); [project page](https://manipulation-as-in-simulation.github.io)) The weights card licence is `cc-by-nc-4.0` ([HF CDM D435](https://huggingface.co/depth-anything/camera-depth-model-d435/blob/main/README.md)). The suite code is Apache 2.0 ([repo](https://github.com/ByteDance-Seed/manip-as-in-sim-suite)).
- VI-Depth / ScaleMapLearner (Intel, ICRA 2023, MIT, archived) first fits a global least-squares alignment of monocular depth to sparse VIO points, then learns a dense scale map. On VOID with 150 points (DPT-BEiT-L): AbsRel 0.069 global-only, 0.046 with the learned scale map; MAE 115.84 to 76.95 mm. ([VI-Depth repo](https://github.com/isl-org/VI-Depth))

### Inferences

- For the webcam path, MONOCLE already has the prior these models want: bundle-adjusted landmarks (sparse metric-consistent points) and BA poses. Two concrete integrations follow:
  1. Single view: pass each keyframe's projected BA landmarks to Prior Depth Anything. Its reported 1.5 to 3.9 % AbsRel with SfM-type points is roughly half of post-aligned DA2-L. At 1 m that is about 15 to 39 mm, against the 36 to 68 mm MONOCLE measured. It is an improvement but still above a depth sensor.
  2. Multi-view: pass BA poses and fixed intrinsics to DA3-BASE pose-conditioned (Apache, already in the app) or MapAnything-apache. Use multi-view depth for fusion, not per-frame monocular depth.
- For the Astra Pro path, raw sensor depth is already better than any monocular model at 0.6 to 1 m. Learned conditioning helps around the sensor's weak spots: holes, edges and RGB-depth misregistration. PromptDA-S (Apache) is the natural densifier for low-resolution dense depth. It was trained on iPhone LiDAR simulation, so zero-shot quality on structured-light noise is unknown. CDM matches the problem exactly but is non-commercial and has no Orbbec checkpoint. MapAnything with `depth_z` plus intrinsics is the multi-view option. Its with-depth numbers are the largest gains in any table read.
- Known-pose turntable mode (Ciclop angle or marker mat): DA3 and MapAnything are the models measured to obey injected poses. Do not pick WorldMirror or π³-X for a known-pose pipeline on the strength of their prior inputs.

### Gaps

- No published result for PromptDA, PriorDA, CDM or MapAnything prompted with an Orbbec Astra or another structured-light sensor.
- PriorDA and PromptDA-L weights licences beyond the repo badge and the Small card were not confirmed.
- No numbers for the Apache MapAnything checkpoint (only figures).
- PriorDA was not evaluated with 500 or 1000 points, so the gain as MONOCLE's landmark count grows is unmeasured.

## Q3. Metric monocular geometry models: object-scale accuracy, intrinsics, licences, CoreML/ONNX

### Takeaway

No new metric monocular model gets under the 3.6 to 6.8 % per-frame shape error MONOCLE measured by enough to make single-frame fusion work. The best oracle-scaled numbers are still about 3.8 % (MoGe-2-L, UniDepthV2-B). Depth Pro 2 (November 2026) is the new state of the art on metric video depth and jitter, but its weights are research-only and it needs torch 2.7 or later. For intrinsics, MapAnything (1.06°) beats MoGe-2 (1.95°) in single-image calibration. The permissive metric options remain DA3-Metric-Large (Apache), Metric3D v2 (BSD-2) and the original Depth Pro (Apple licence). MoGe-2/3 and UniDepthV2 are non-commercial.

### Cited Findings

- Depth Pro 2 (Apple, arXiv 2611.26603) variants by parameter count: S 24.3M, B 96.5M, L 334.0M, H+ 872.1M, plus a 23.5M focal estimator. S runs at 53 fps at 1080p streaming on a B200 and H+ at 8 fps. ([Depth Pro 2 paper](https://arxiv.org/html/2611.26603))
- Depth Pro 2 metric video δ1 % with GT / predicted intrinsics: KITTI 98.1 / 97.2 against Depth Pro 84.8 / 82.7. DyDToF 86.2 / 94.8 against 67.2 / 27.4. It does not win every AbsRel cell: predicted-intrinsics Sintel AbsRel is 0.620 against DA3-NGL's 0.463. ([Depth Pro 2 paper](https://arxiv.org/html/2611.26603))
- Depth Pro 2 licence: weights "exclusively for Research Purposes", meaning "non-commercial scientific research and academic development activities" (LICENSE_MODEL). The code licence type is not stated on the README. Video mode runs either buffered (16-frame clips overlapping by 4) or unbuffered (causal, from the frame and the 15 before it). The focal length for video is "the median of the estimates over its first window", and a known `f_px` skips the estimator. It runs on CUDA, MPS or CPU. Core ML exports exist, but the Mac demo needs macOS 15+ and Xcode 16+. ([Depth Pro 2 repo](https://github.com/apple-aiml-research/ml-depth-pro-2)) It requires Python >= 3.11 and `torch>=2.7`. ([pyproject.toml](https://raw.githubusercontent.com/apple-aiml-research/ml-depth-pro-2/main/pyproject.toml))
- ViPE's depth-prior comparison: Depth Pro 2 H+ gives the lowest pose error, for example KITTI uncalibrated 10.25 against MoGe-2's 14.05. ([ViPE repo](https://github.com/nv-tlabs/vipe))
- Intrinsics from one image, average angular error: MapAnything 1.06°, MoGe-2 1.95°, AnyCalib 2.01°, VGGT 4.00°. ([MapAnything paper](https://arxiv.org/html/2509.13414))
- MoGe-2 on Apple Silicon: ViT-S Normal on an M1 Max via PyTorch MPS runs at a median of about 176 to 212 ms, against about 1.26 to 1.30 s on CPU (one author, two runs). ([dev.to MoGe-2 on Apple Silicon](https://dev.to/kiarina/estimating-surface-orientation-and-3d-from-one-image-with-moge-2-on-apple-silicon-2n0h)) A community Core ML export of MoGe-2 ViT-S Normal is fixed at 512x768, fp16, targets macOS 15, runs on CPU/GPU rather than the Neural Engine, and gives no timings. ([HF MoGe-2 Core ML](https://huggingface.co/ebowwa/moge-2-vits-normal-coreml))
- From the earlier survey, still current: MoGe-2/3 weights are CC BY-NC-SA 4.0 and UniDepthV2 is CC BY-NC 4.0. Metric3D v2 is BSD-2 with official ONNX exports. DA3-Metric-Large is Apache 2.0, with depth = focal x output / 300. On Middlebury, oracle-scaled AbsRel is DA3-Metric-L 5.97 %, Depth Pro 4.70 %, MoGe-2-L 3.78 %, UniDepthV2-B 3.90 % and Metric3D v2-L 4.00 %, while raw metric AbsRel is 12 to 57 %. ([DA3 README](https://github.com/ByteDance-Seed/Depth-Anything-3); [Metric3D](https://github.com/YvanYin/Metric3D); [Jetson benchmark](https://arxiv.org/html/2610.27199))
- DA-Next adds end-to-end metric scale to a DA3-Giant base (licence unknown, see Q1). ([SpatialBench](https://arxiv.org/html/2605.27367))

### Inferences

- At MONOCLE's distances, a metric model's value is the scale, not the shape. "What the Averages Hide" (earlier survey) found that 98.3 % of metric failures disappear after scale correction. MONOCLE gets scale from BA or the Astra. A metric model mainly helps as an initial scale, as in MegaSaM's UniDepth initialisation (Q5), or as an intrinsics source when the webcam is uncalibrated.
- MoGe-2 has the best structure among single-view models and runs on MPS on an M1 Max at about 0.2 s for ViT-S, but it is non-commercial. It could be offered as an opt-in download with the licence shown, as the owner chose for DA3-Large. It does not change the conclusion that single-frame fusion stays in the centimetre class.
- Depth Pro 2 cannot run on the target stack as shipped. It needs torch 2.7 or later, the target is capped at torch 2.4.1, and the Core ML demo needs macOS 15. Running it would mean back-porting to torch 2.4.1 or converting to a Core ML or ONNX graph that loads on macOS 12, and the weights are research-only in any case.

### Gaps

- No object-scale (0.3 to 1 m) benchmark for Depth Pro 2, MoGe-3 or DA-Next. HAMMER-style close-range numbers for 2026 models were not found.
- Depth Pro 2's TAE table and causal-mode accuracy cost were in the unread part of the paper.
- No ONNX export of MoGe-2 found. Whether UniDepthV2's listed ONNX support works on onnxruntime 1.19 (the version MONOCLE pins for macOS 12) is untested.

## Q4. Temporally consistent video depth: consistency numbers, and whether it fixes the measured per-frame scale drift

### Takeaway

Video depth models do reduce frame-to-frame scale flicker. VDA halves DA2's temporal alignment error, and oVDA reports the lowest scale drift up to about 300 frames. A window shares one implicit affine, which directly targets MONOCLE's 4 to 70 % fit drift over half a second. They do not fix per-frame shape error: VDA-L is still 8.9 % AbsRel on ScanNet under one affine per video, worse than multi-view models under one scale per sequence (π³ Bonn 4.9 %, KITTI 3.8 %). Video depth stabilises the scale but is not a substitute for multi-view depth. Even the 2026 generative video-depth work admits global scale drift between frames with no overlap.

### Cited Findings

- Video Depth Anything checkpoints: Small 28.4M is Apache-2.0, Base and Large are CC BY-NC 4.0, and the metric S/B/L licences are not stated. Streaming is experimental and training-free, and ScanNet δ1 drops from 0.926 offline to 0.836 streaming. The last news entry is 2025-09-12 (streaming for metric models). The README mentions no cuda/mps/cpu device options and no ONNX or Core ML export. ([VDA README](https://github.com/DepthAnything/Video-Depth-Anything))
- VDA on ScanNet under one affine per video: VDA-L AbsRel 0.089 and TAE 0.570, against DA2-L 0.150 and TAE 1.140. Long videos are processed in 32-frame windows with 8 overlap and keyframe-based scale-shift stitching. ([VDA paper](https://arxiv.org/html/2501.12375), via the earlier survey)
- Online Video Depth Anything (oVDA, arXiv 2510.09182), built on VDA-S, defines scale drift as mean |s0 − sj| / s0, where s is the optimal per-frame scale. It reports oVDA "consistently exhibits lower scale drift than all competitors, particularly for up to 300 frames". Only a plot is given (KITTI). ([oVDA](https://arxiv.org/html/2510.09182v1))
- oVDA speed on an A100 at 280x924: 42 FPS at 0.45 GB, against FlashDepth 30 FPS at 2.72 GB and CUT3R 10 FPS at 6.70 GB. Against VDA (Table 5): VDA-s AbsRel 0.137 at 232 ms latency, oVDA 0.136 at 26 ms. On a Jetson Orin NX in FP16: 20 FPS, 0.49 GB, unchanged accuracy. The licence is not stated; weights and code are promised. ([oVDA](https://arxiv.org/html/2510.09182v1))
- First-frame-aligned accuracy, AbsRel / δ1: KITTI oVDA 0.140 / 0.809, FlashDepth 0.165 / 0.760, CUT3R 0.238 / 0.690. Global alignment over all frames improves oVDA to 0.112 on KITTI, which the authors say "partially compensates for scale drift". ([oVDA](https://arxiv.org/html/2510.09182v1))
- FlashDepth: code Apache-2.0, weights licence unstated. It needs torch 2.4 because "Mamba2 doesn't work with torch 2.5 or later", and the Mamba package is built from source. It runs at about 24 FPS at 2044x1148 on an A100. MPS is not mentioned. ([FlashDepth repo](https://github.com/Eyeline-Research/FlashDepth))
- Depth Pro 2 jitter (x100, lower is better). Sintel: Depth Pro 2-H+ 1.39, DepthCrafter 2.09, π³ 2.13, VGGT-Ω-1B 2.36, VDA-L 2.55, FlashDepth-L 5.33, Depth Pro 11.26. Spring: 0.86, 1.07, 1.04, 0.99, 0.88, 2.19 and 8.99 respectively. ([Depth Pro 2 paper](https://arxiv.org/html/2611.26603))
- ViGeo (1.26B, 2026) video depth with one scale per sequence, Rel / δ1. Bonn: ViGeo offline 0.046, π³ 0.049, DA3 0.050, DepthCrafter 0.074, VDA 0.301. KITTI: ViGeo 0.036, π³ 0.038, DA3 0.058, VDA 0.272. ([ViGeo](https://arxiv.org/html/2605.30060)) The VDA figures here conflict with VDA's own paper, likely because scale-only alignment handicaps an affine-invariant model (inference).
- DVD (arXiv 2603.12250) concedes that "when comparing distant frames with zero visual overlap, DVD inevitably exhibits global scale drift", and calls it an open problem. ([DVD, snippet](https://arxiv.org/pdf/2603.12250))
- MegaSaM's video-depth table (affine-aligned per video). Sintel AbsRel: DA-v2 0.37, DepthCrafter 0.27, CasualSAM 0.31, MonST3R 0.31, MegaSaM 0.21. DyCheck: DA-v2 0.20, DepthCrafter 0.22, MegaSaM 0.11. ([MegaSaM](https://arxiv.org/html/2412.04463))

### Inferences

- MONOCLE's measured drift (4 to 70 % in fitted parameters between frames 0.5 s apart) has two causes: the model's per-frame inconsistency and the ill-conditioned disparity affine (Q5). A video model fixes the first within a window. Combining VDA-S offline windows (Apache, 28.4M, the same encoder size as DA2-S) with a single affine per window, fitted against BA landmarks across all window frames at once, should remove most of the frame-to-frame swing. That is an inference to test on TUM teddy, not a published object-scale result.
- It will not turn per-frame depth into scan-grade geometry. VDA-L's 8.9 % ScanNet AbsRel under the most favourable alignment means the fused volume still sees centimetre-class surface disagreement at 0.5 to 1 m. Multi-view depth (DA3-BASE posed, or MegaSaM-style optimised depth) is the step that gets into the millimetre class.
- Streaming video depth models matter only for the live preview. oVDA (VDA-S based, 26 ms on an A100, 20 FPS on an Orin NX) is the best-shaped candidate for a stable live preview once its licence and weights are published. FlashDepth is CUDA- and Mamba-bound.

### Gaps

- No temporal-consistency or scale-drift measurements on close-range object video for any model.
- VDA has no documented MPS path and no M1 timing. oVDA weights are not yet released, and its licence is unknown.
- Depth Pro 2's TAE results were not read.

## Q5. The math of anchoring relative depth to metric geometry, and measured gains

### Takeaway

Four levels, each measured. (1) Choose the right per-frame model: a disparity affine for DA2 or VDA, scale-only for metric or depth-space models. Over an object's narrow depth band the disparity affine is badly conditioned, which explains much of MONOCLE's parameter drift. (2) Share or smooth those parameters across frames. (3) Add a low-order spatially varying scale: a 2x2 grid halved error in HI-SLAM2, a learned scale map cut AbsRel from 0.069 to 0.046 in VI-Depth, and kNN local fits beat interpolation 2.42 to 7.93 in PriorDA. (4) Optimise depth jointly with poses in BA, then run a short consistent-depth refinement with poses fixed, as MegaSaM does. MegaSaM cut Sintel depth AbsRel from 0.37 (DA2) to 0.21 at about 1 s per frame without fine-tuning the network. CasualSAM-style test-time fine-tuning was slower (1.1 to 2.8 min per frame) and worse.

### Cited Findings

- MiDaS closed form for scale and shift in disparity space, and the trimmed or median-MAD robust variants, are in the earlier survey ([MiDaS](https://ar5iv.labs.arxiv.org/html/1907.01341)). MoGe's evaluation keeps separate disparity-affine, depth-affine and scale-only metrics and evaluates DA2 as disparity-affine ([MoGe eval docs](https://github.com/microsoft/MoGe/blob/main/docs/eval.md)).
- HI-SLAM2 uses a per-keyframe 2x2 bilinear scale grid. Mean absolute relative error falls from 6.70 % to 3.41 %, and finer grids were unstable in low-texture regions. Putting the prior directly in BA "can make the system prone to scale drift", so a separate Gauss-Newton joint depth and scale alignment is interleaved with BA. ([HI-SLAM2](https://arxiv.org/html/2411.17982v3))
- VI-Depth first fits monocular depth to sparse VIO depth by least squares, then a ScaleMapLearner regresses a dense scale map. VOID, 150 points: AbsRel 0.069 to 0.046, RMSE 191.36 to 142.85 mm. MIT licence. ([VI-Depth](https://github.com/isl-org/VI-Depth))
- Prior Depth Anything uses a local scale-shift fit in depth space on the K = 5 nearest prior points with inverse-distance weights. NYUv2 sparse: interpolation 7.93, local fit without re-weighting 2.92, with re-weighting 2.42, full model 1.96 (AbsRel %). ([Prior Depth Anything](https://arxiv.org/html/2505.10565v1))
- RCVD optimises a spline deformation of the prior depth jointly with poses, which a related patent describes as a 17x17 grid. ([RCVD](https://arxiv.org/abs/2012.05901v2); [USPTO 12,243,251](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/12243251))
- FrozenRecon (ICCV 2023) keeps an affine-invariant depth model (LeReS) frozen. It optimises a sparse set of per-frame scale, shift and weight factors, "only dozens of parameters of each frame", jointly with poses and intrinsics. ([FrozenRecon](https://openaccess.thecvf.com/content/ICCV2023/html/Xu_FrozenRecon_Pose-free_3D_Scene_Reconstruction_with_Frozen_Depth_Models_ICCV_2023_paper.html))
- MegaSaM recipe ([MegaSaM](https://arxiv.org/html/2412.04463)):
  - Initialisation: DepthAnything disparity is aligned to UniDepth metric depth by a median per-video scale and shift. Focal length is the median of UniDepth's per-frame estimates.
  - BA: disparity is a variable, regularised by w_d ||d − D_align||² with w_d = 0.05. In the backend the weight is adaptive, w_d = γ exp(−β med(diag(H_d))), so the prior counts only where the BA Hessian is weak. Focal optimisation is switched off when its Hessian is below 50.
  - Consistent video depth stage: cameras are fixed, and disparity plus per-frame uncertainty are optimised with flow, temporal and scale-invariant prior losses (weights 1.0, 0.2, 1.0) plus gradient and normal terms. It runs 100 warm-up and 400 joint steps, with "no test-time network fine-tuning". It runs at 1.3 FPS at 336x144.
- MegaSaM measured gains. Sintel ablation: ATE 0.019 full against 0.038 without the mono-depth initialisation. Video depth AbsRel against DA-v2: Sintel 0.37 to 0.21, DyCheck 0.20 to 0.11. Against CasualSAM (test-time fine-tuning): Sintel calibrated ATE 0.018 against 0.036, at about 1.0 s against 1.6 min per frame. DyCheck 0.020 against 0.185, at 0.8 s against 2.8 min. In-the-wild 0.004 against 0.031. The code licence was not stated on the page read. ([MegaSaM](https://arxiv.org/html/2412.04463))
- The earlier survey covers CVD, which fine-tunes the depth network per video against SfM constraints. ([CVD](https://arxiv.org/abs/2004.15021))

### Inferences

The following is my own derivation and recipe, to be tested on MONOCLE's fixtures.

- **Why the disparity affine drifts on objects.** Write the target depths as z = z0(1 + δ), with |δ| ≤ ε over the object. Then disparity is d ≈ (1/z0)(1 − δ), so the regressors [d, 1] span a range of only about 2ε/z0. Least-squares variance of the slope a grows like σ²/(n var(d)), with var(d) ≈ ε²/(3 z0²) for uniformly spread points. The slope's standard error therefore scales as 1/ε, while a and b trade off along a ridge that keeps the mean depth fixed. With ε ≈ 0.1 (a 20 cm deep object at 1 m), 1 % target noise becomes roughly 10 % slope uncertainty. That uncertainty shows up as the relief being stretched or flattened, not as a shift. This matches parameters swinging 4 to 70 % between nearby frames while median depth stays put.
- **Fix 1: fewer, better-conditioned parameters.** For a depth-space model (DA3 Mono or Metric, MoGe, Depth Pro, UniDepth, Metric3D), fit only log s = median(log z_target − log z_pred). That is one parameter, with variance about σ_rel²/n and no ridge. For DA2 or VDA disparity, either fit the affine over many keyframes at once (all landmarks, one (a, b) per window) or fix b to a sequence-level value and fit only a per frame.
- **Fix 2: temporal coupling.** Minimise Σ_t Σ_i ρ(r_ti) + λ Σ_t (log s_t − log s_{t−1})², where ρ is Huber or Cauchy. That is a tridiagonal linear system, cheap to solve per keyframe batch.
- **Fix 3: low-order spatial correction.** Use s(u, v) = Σ_k w_k(u, v) s_k on a 2x2 or 3x3 bilinear grid with a smoothness penalty, as in HI-SLAM2. Use PriorDA's kNN local fit only where landmark density supports it. The measured gains (6.70 to 3.41 %, 0.069 to 0.046) are the largest available for so few parameters.
- **Fix 4: joint BA.** Add per-keyframe log-scale (and grid) variables to the existing BA, with residuals (s_i D_i(u_ij) − z_ij)/σ_ij beside reprojection terms. Fix the gauge with one keyframe or a metric anchor (Astra depth, marker mat). Follow HI-SLAM2's warning and MegaSaM's adaptive weight: down-weight the depth prior where the BA Hessian is strong, so prior errors cannot drag poses. This is the step that also fixes "depth error becomes pose error".
- **Fix 5: refine depth after poses are final.** Either run a short MegaSaM-style consistent-depth optimisation (flow plus prior terms, poses fixed) or swap in pose-conditioned multi-view depth (DA3-BASE). Both target the cross-view inconsistency that makes fusing at true poses produce a blob. The second is already in the app and needs no flow model.
- Test-time network fine-tuning (CVD, CasualSAM) is dominated: per MegaSaM's tables it is about 100x slower and less accurate than optimising depth values with a frozen prior. It is not worth building for an M1.

### Gaps

- No paper measures these anchoring variants at object scale (0.3 to 1 m) with TSDF output. The numbers are from scenes (Sintel, DyCheck, VOID, NYUv2, Replica).
- The MegaSaM code licence was not confirmed. Its tracker is DROID-based and CUDA-only per the earlier survey, so it is a recipe to copy, not code to ship.
- FrozenRecon's numeric ablations were not read.

## Q6. Feasibility on an M1 16 GB with torch 2.4.1 MPS, Core ML, ONNX or MLX

### Takeaway

On macOS 12.7 with torch 2.4.1, the runnable set is small. DA3 (verified, with four patches), PyTorch single-view models such as MoGe-2 (MPS works on an M1 Max) and DA2/VDA-S class models are in. Prior Depth Anything is likely in (it pins torch 2.2.2) with its kNN on CPU. VGGT-1B and MapAnything are plausible only after the same SDPA chunking patch and fp16, and both are unmeasured. Depth Pro 2 (torch 2.7+, Core ML demo on macOS 15+), MLX ports (macOS 14+), vggt-mps (macOS 13+), FlashDepth (Mamba, CUDA), ViPE, MegaSaM and VGGT-SLAM (CUDA) are out without porting.

### Cited Findings

- Team measurement on the owner's M1 16 GB, macOS 12.7.4, 2026-12-08 (project memory, prototype not yet in the repo): DA3 runs on MPS with torch 2.4.1 and torchvision 0.19.1, the last line for macOS 12.3. It needs four patches: `torch.cuda.is_bf16_supported` returns False, autocast is a no-op on MPS, int-base `__rpow__` is cast to float (no int64 pow before macOS 13.2), and `scaled_dot_product_attention` is query-chunked. Orbit-mug, 12 views at 504 px: DA3-SMALL 5 s (one view flipped 150°), DA3-BASE 18 s (all rotations within 3.2°). CPU is 10x or more slower. Uncapped MPS memory (default high watermark 1.7) crashed the machine. Set `PYTORCH_MPS_HIGH_WATERMARK_RATIO=0.5` and run one heavy job at a time.
- 16 views at 504 px fit under the MPS cap on 16 GB, and 24 do not (repo: `sidecar/monocle_sidecar/models/depth/da3_budget.py`, via the earlier survey).
- MoGe-2 ViT-S on MPS: about 176 to 212 ms per image on an M1 Max, against 1.26 to 1.30 s on CPU. ([dev.to](https://dev.to/kiarina/estimating-surface-orientation-and-3d-from-one-image-with-moge-2-on-apple-silicon-2n0h))
- DA2-S Core ML fp16 on the M1 Max Neural Engine: 32.80 ms. ([Apple Core ML DA2-S](https://huggingface.co/apple/coreml-depth-anything-v2-small), via the earlier survey)
- Depth Pro 2 needs `torch>=2.7` and Python 3.11+. Its Mac demo needs macOS 15+. MPS is supported in the Python path. ([pyproject](https://raw.githubusercontent.com/apple-aiml-research/ml-depth-pro-2/main/pyproject.toml); [repo](https://github.com/apple-aiml-research/ml-depth-pro-2))
- Prior Depth Anything pins `torch==2.2.2`, `torchvision==0.17.2` and `torch_cluster==1.6.3`. ([requirements.txt](https://raw.githubusercontent.com/SpatialVision/Prior-Depth-Anything/main/requirements.txt))
- FlashDepth needs torch 2.4 and a locally built Mamba package. ([FlashDepth repo](https://github.com/Eyeline-Research/FlashDepth)) ViPE builds CUDA extensions with nvcc 12.8. ([ViPE](https://github.com/nv-tlabs/vipe))
- vggt-mps targets macOS 13+ and uses a 5 GB checkpoint. mlx-spatial runs MapAnything (non-commercial weights) on MLX, which needs macOS 14+. MLX is ruled out on 12.7. ([earlier survey](https://github.com/jmanhype/vggt-mps); [MLX install](https://ml-explore.github.io/mlx/build/html/install.html))
- MapAnything does not pin torch, and its examples use CUDA or CPU. The encoder is DINOv2 ViT-G. ([MapAnything README](https://github.com/facebookresearch/map-anything); [paper](https://arxiv.org/html/2509.13414)) WorldMirror is 1B parameters in F32. ([HF card](https://huggingface.co/tencent/HunyuanWorld-Mirror))
- The MONOCLE release floor is set by native wheels. onnxruntime 1.27 on arm64 is built with minos 14 and fails to load on macOS 12, so MONOCLE pins onnxruntime below 1.20 (1.19.2 has minos 11). (project memory, release notes for v1.0.1 to v1.0.3)
- MPS generally: an LLM study reports PyTorch MPS "frequently failing on 3B+ models due to the 4GB tensor cap" (snippet, LLM context, not geometry models). ([arXiv 2511.05502](https://arxiv.org/pdf/2511.05502))

### Inferences

- **VGGT-1B-Commercial on the target.** About 1.2B parameters, so about 2.4 GB of weights in fp16. At 518 px each frame is about 1.37k tokens, so 16 frames are about 22k tokens. With DA3's query-chunked SDPA patch, attention memory stays bounded, and activations per layer are tens of MB. 16 to 24 frames should fit under a 0.5 watermark on 16 GB. Expect several times DA3-BASE's 18 s per 12 views, given about 10x the parameters. This is unmeasured. vggt-mps's macOS 13 floor probably comes from ops like the int64 pow that the DA3 patches already work around (unverified).
- **MapAnything-apache.** A ViT-G encoder plus a 1536-wide 16-layer transformer is heavier than VGGT. Weights are probably 2 to 3 GB in fp16 (my estimate; no parameter count was found). It is the only permissive model that takes dense depth, so it is worth one MPS trial with the same four patches. It should run with `memory_efficient_inference=True` and `minibatch_size=1`, one job at a time.
- **Prior Depth Anything.** torch 2.2.2 is older than the target's 2.4.1, so loading under 2.4.1 is likely fine. `torch_cluster` kNN has no MPS kernels (inference). Replacing the kNN with scipy `cKDTree` on CPU is straightforward, since there are at most a few thousand landmarks per frame. The two networks (DA2-B frozen plus ViT-S or B) are DA2-class and should run on MPS in hundreds of ms.
- **VDA-S.** It has DA2-S's encoder size (28.4M) plus a temporal head. The README lists no device flag, so it would need the device selection patched to MPS. A 32-frame window at 518 px is a modest activation load. Expect it to fit easily (unmeasured).
- **Core ML / ONNX.** Most 2026 Core ML exports target macOS 14 or 15 (DA3 packages target iOS 17, MoGe-2 targets macOS 15). For macOS 12.7, conversion has to target the macOS 12 ML Program spec, or the model has to go through onnxruntime 1.19.x. Neither is documented for any multi-view model.
- Practical ordering for the M1: (1) DA3-BASE pose-conditioned on BA poses (works today). (2) PriorDA densification of BA landmarks per keyframe, plus the Q5 anchoring fixes. (3) VDA-S windows for stable scale in the preview. (4) Optional VGGT-1B-Commercial or MapAnything-apache trials. (5) Non-commercial opt-ins (MoGe-2, π³-X, DA3-Large) with licences shown.

### Gaps

- No measured M1 timings or memory for VGGT, MapAnything, WorldMirror, PriorDA, VDA or oVDA under torch 2.4.1 MPS.
- Whether `torch_cluster` 1.6.3 builds for torch 2.4.1 on macOS arm64 is unchecked.
- Whether any Core ML ML Program export of these models loads on macOS 12.7 is unchecked.
