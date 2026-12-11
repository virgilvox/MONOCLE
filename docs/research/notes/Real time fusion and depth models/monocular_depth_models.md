# Single-view and video monocular depth models for 3D scanning, and how to use them correctly

Scope: which monocular (single image and video) depth models MONOCLE should use for webcam object scanning at 20 to 60 cm, what each one outputs, the alignment math, temporal consistency, speed on M1-class hardware, TSDF fusion practice, and how recent systems combine depth priors with tracking. Current as of 2026-12-11. Repo references are repo-relative. Where a figure comes only from a search snippet and not from a page I fetched, it is marked "(snippet only, unverified)".

Reference point for MONOCLE today (from the repo): `sidecar/monocle_sidecar/pose/metric_scale.py` fits one disparity affine `depth = 1 / (a * disparity + b)` from the first well-conditioned pair, normalizes the scene to a 0.4 m median depth, and freezes it for the whole capture; `sidecar/monocle_sidecar/pose/scale_align.py` has a robust Theil-Sen plus least-squares scale and shift fit in depth space; `sidecar/monocle_sidecar/fusion/tsdf.py` uses a 4 mm voxel and 2 cm truncation for metric input, and `voxel = median_depth / 256`, `sdf_trunc = 5 * voxel` for relative-scale input.

## What each model outputs, how it was trained, whether it predicts intrinsics, and its licenses

### Takeaway

The models split into three output classes: affine-invariant disparity (Depth Anything V2 relative, Video Depth Anything relative, MiDaS lineage), affine-invariant or scale-shift-invariant depth or point maps (MoGe-1, DA3 any-view and DA3-Mono, Marigold), and metric depth (DA2 metric fine-tunes, DA3-Metric and DA3-Nested, MoGe-2/3, UniDepthV2, Metric3D v2, Depth Pro, Depth Pro 2, PromptDA, VDA-Metric). For an AGPL app the commercially clean options are DA2-Small, VDA-Small, DA3-Small/Base, DA3-Metric-Large, DA3-Mono-Large (all Apache 2.0), Metric3D v2 (BSD-2), Depth Pro (Apple permissive license) and PromptDA code (Apache 2.0); DA2-Base/Large, VDA-Base/Large, the DA3 Giant/Large/Nested any-view models, UniDepth and MoGe weights are non-commercial.

### Cited Findings

Model table (output type, intrinsics, license). Sources are in the bullets below.

| Model                                        | Output                                           | Predicts intrinsics               | Weights license                                         |
| :------------------------------------------- | :----------------------------------------------- | :-------------------------------- | :------------------------------------------------------ |
| DA2 Small / Base / Large                     | relative, affine-invariant disparity             | no                                | Small Apache 2.0; Base/Large CC BY-NC 4.0               |
| DA2 metric (Hypersim indoor, VKITTI outdoor) | metric depth in meters                           | no                                | not stated on the metric page                           |
| DA3-Small / Base (any-view)                  | depth (not disparity), poses, intrinsics, conf   | yes                               | Apache 2.0                                              |
| DA3-Large / Giant (any-view, incl. 1.1)      | as above, Giant adds Gaussians                   | yes                               | CC BY-NC 4.0                                            |
| DA3-Mono-Large                               | relative depth (direct depth, not disparity)     | no                                | Apache 2.0                                              |
| DA3-Metric-Large                             | metric depth via focal / 300 rule                | no (needs focal)                  | Apache 2.0                                              |
| DA3-Nested-Giant-Large (1.1)                 | metric depth, poses, intrinsics                  | yes                               | CC BY-NC 4.0                                            |
| Video Depth Anything S / B / L               | relative (affine-invariant) video depth          | no                                | S Apache 2.0; B/L CC BY-NC 4.0                          |
| VDA-Metric S / B / L                         | metric video depth                               | no                                | not stated                                              |
| MoGe-1                                       | affine-invariant point map                       | yes (FoV)                         | CC BY-NC-SA 4.0 (README)                                |
| MoGe-2 (S/B/L, normal variants)              | metric point map, depth, normals, mask           | yes                               | CC BY-NC-SA 4.0 (README)                                |
| MoGe-3 (L, G), released 2026-08-18           | metric point map, normals                        | yes                               | CC BY-NC-SA 4.0 (README)                                |
| UniDepthV2 S/B/L                             | metric depth, points, intrinsics, confidence     | yes                               | CC BY-NC 4.0 (whole repo)                               |
| Metric3D v2 S/L/g2                           | metric depth, normals, confidences               | no (tries 9 focals if none given) | BSD-2-Clause                                            |
| Depth Pro                                    | metric depth, focal length in px                 | yes (focal)                       | Apple custom permissive (code); weights terms not shown |
| Depth Pro 2 (Nov 2026)                       | metric depth for images and video                | not stated                        | not stated                                              |
| PromptDA S / L                               | metric depth from RGB plus low-res depth prompt  | n/a                               | code Apache 2.0; weights not stated                     |
| Marigold depth v1-1                          | affine-invariant depth in [0, 1]                 | no                                | CreativeML Open RAIL++-M                                |
| DepthCrafter                                 | video depth sequences (eval code uses disparity) | no                                | not shown on README                                     |

Depth Anything V2

- Sizes: Small 24.8M, Base 97.5M, Large 335.3M params; Giant 1.3B "coming soon" (never released per the README). Quote: "Depth-Anything-V2-Small model is under the Apache-2.0 license." and "Depth-Anything-V2-Base/Large/Giant models are under the CC-BY-NC-4.0 license." Default input size 518. ([DA2 GitHub](https://github.com/DepthAnything/Depth-Anything-V2))
- The relative DA2 output is evaluated as affine disparity in Microsoft's MoGe evaluation pipeline ("NOTE: affine disparity"). ([MoGe eval docs](https://github.com/microsoft/MoGe/blob/main/docs/eval.md))
- Metric fine-tunes: six checkpoints, indoor (Hypersim) and outdoor (Virtual KITTI 2) at Small, Base and Large; `max_depth` is 20 m indoor and 80 m outdoor; output is meters; the encoder was fine-tuned on the synthetic Hypersim / VKITTI sets; license not stated on that page. ([DA2 metric_depth](https://github.com/DepthAnything/Depth-Anything-V2/tree/main/metric_depth))

Depth Anything 3 (released 2025-11-14; new models and DA3-Streaming 2025-12-11)

- Model zoo and licenses: DA3NESTED-GIANT-LARGE(-1.1) 1.40B CC BY-NC 4.0; DA3-GIANT(-1.1) 1.15B CC BY-NC 4.0; DA3-LARGE(-1.1) 0.35B CC BY-NC 4.0; DA3-BASE 0.12B Apache 2.0; DA3-SMALL 0.08B Apache 2.0; DA3METRIC-LARGE 0.35B Apache 2.0; DA3MONO-LARGE 0.35B Apache 2.0. Code is Apache 2.0. The `-1.1` models were retrained after a training bug and the originals are deprecated. ([DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3))
- Any-view models (Small/Base/Large/Giant) do relative depth, pose estimation and pose-conditioned depth; API returns `depth`, `conf`, `extrinsics` and `intrinsics` per view. ([DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3))
- Metric rule for DA3METRIC-LARGE, quoted: "metric_depth = focal * net_output / 300", where focal is in pixels (average of fx and fy). The Nested model output is already in meters; it pairs the any-view Giant with the monocular metric model. ([DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3))
- DA3MONO-LARGE predicts depth directly rather than disparity, which the authors say gives better geometry than disparity-based DA2. ([DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3))
- Depth-ray representation: each pixel gets a ray origin t and an unnormalized direction d = R K^-1 p, and the 3D point is P = t + D(u,v) * d; pose is recovered from the ray map by DLT homography and RQ decomposition, with a lighter camera head for speed. The teacher predicts scale-shift-invariant depth with an exponential parameterization. ([DA3 paper](https://arxiv.org/html/2511.10647))
- Metric model training: canonical focal 300, ground-truth depth rescaled by 300 / f; 14 training datasets including ScanNet++, ARKitScenes, DDAD, Cityscapes; stereo labels from FoundationStereo. ([DA3 paper](https://arxiv.org/html/2511.10647))
- Parameter count conflict: README says Large is 0.35B; the paper's Table 2 says 0.36B and Table 8 and text say 0.30B. ([DA3 paper](https://arxiv.org/html/2511.10647))

Video Depth Anything (released 2025-01-21)

- Small 28.4M, Base 113.1M, Large 381.8M; metric versions of all three trained on Virtual KITTI and IRS. "Video-Depth-Anything-Small model is under the Apache-2.0 license"; Base and Large CC BY-NC 4.0; metric weights license not stated. Base relative and S/B metric added 2025-08-28; streaming for metric models 2025-09-12. ([VDA GitHub](https://github.com/DepthAnything/Video-Depth-Anything))
- Architecture: DA2 encoder with an "efficient spatial-temporal head", trained with a temporal gradient matching loss plus MiDaS's scale-and-shift-invariant loss; output described as affine-invariant depth. ([VDA paper](https://arxiv.org/html/2501.12375))

MoGe family (Microsoft)

- MoGe-1 `moge-vitl` 314M, not metric; MoGe-2 `moge-2-vitl` 326M, `-vitl-normal` 331M, `-vitb-normal` 104M, `-vits-normal` 35M, all metric; MoGe-3 `moge-3-vitg` 1.25B and `moge-3-vitl` 370M, released 2026-08-18 with "significantly improved fine-grained point map geometry". `infer()` returns a metric point map in OpenCV camera coordinates, metric depth, normalized intrinsics, a valid mask and optional normals; a known horizontal FoV can be supplied. ([MoGe GitHub](https://github.com/microsoft/MoGe))
- Licenses quoted: code "Released under the MIT license" (DINOv2 parts Apache 2.0); weights "Released under the CC BY-NC-SA 4.0 license for non-commercial use only." ([MoGe GitHub](https://github.com/microsoft/MoGe)). Conflict: the 2026 Jetson benchmark lists MoGe-2 as "MIT" ([Jetson benchmark](https://arxiv.org/html/2610.27199)), which appears to be the code license only.
- MoGe-2 builds on MoGe's affine-invariant point maps and adds metric scale "without compromising the relative geometry accuracy"; it refines real training data with sharp synthetic labels to keep fine detail. ([MoGe-2 abstract](https://arxiv.org/abs/2507.02546))

UniDepth

- UniDepthV2 (released 2025-02-28) in ViT-S/B/L; outputs metric depth, a camera-frame point cloud, intrinsics and (new in V2) confidence; supports pinhole and Fisheye624; V2 lists "ONNX support". Quote: "This software is released under Creatives Common BY-NC 4.0 license." ([UniDepth GitHub](https://github.com/lpiccinelli-eth/UniDepth))

Metric3D v2

- ViT-S, ViT-L, ViT-giant2 with DINOv2-reg encoders and RAFT-style iterative decoders; outputs metric depth with confidence and, for v2, surface normals with normal confidence. Intrinsics are optional: without them the code tries "9 settings of focal length"; canonical camera focal 1000. Quote: "The Metric 3D code is under a 2-clause BSD License." ONNX export script and pre-exported dynamic-shape ONNX checkpoints for v2-S/L/g. ([Metric3D GitHub](https://github.com/YvanYin/Metric3D))

Depth Pro and Depth Pro 2 (Apple)

- Depth Pro returns depth in meters and `focallength_px`; "a 2.25-megapixel depth map in 0.3 seconds on a standard GPU"; released checkpoint is a retrained reference close to but not matching the paper. ([Depth Pro GitHub](https://github.com/apple/ml-depth-pro))
- The LICENSE grants a license "to use, reproduce, modify and redistribute the Apple Software", with no research-only or non-commercial clause, but grants no patent rights beyond that; it says nothing explicit about weights. ([Depth Pro LICENSE](https://raw.githubusercontent.com/apple/ml-depth-pro/main/LICENSE))
- Depth Pro 2 (arXiv 2611.26603, 19 Nov 2026, Hu, Koltun et al.): one network for images and video at native resolution, claimed to beat prior work on metric accuracy, sharpness and temporal consistency; code at github.com/apple-aiml-research/ml-depth-pro-2 and weights at huggingface.co/apple/DepthPro2. Runtime, sizes and license are not stated on the abstract or project page; frames are processed jointly with alternating intra-frame and inter-frame attention (causality not stated); temporal metric is "Jitter" on Sintel and Spring. ([Depth Pro 2 arXiv](https://arxiv.org/abs/2611.26603); [Depth Pro 2 project page](https://apple-aiml-research.github.io/ml-depth-pro-2/))

Prompt Depth Anything and Prior Depth Anything

- PromptDA (CVPR 2025): RGB plus a low-res depth prompt (example: 192x256 ARKit LiDAR) gives metric depth up to 4K; Large 340M, Small 25.1M, and a Small-Transparent model fine-tuned on HAMMER. Code Apache 2.0; weights license not stated; documented prompts come only from iPhone/iPad LiDAR; PromptDA++ announced, not released. ([PromptDA GitHub](https://github.com/DepthAnything/PromptDA))
- Prior Depth Anything ("Depth Anything with Any Prior", ICLR 2026): accepts sparse points (SfM, 8-line LiDAR, or as few as 100 random points), low-res depth (captured, x8, x16), missing regions, or mixed priors; pre-fills missing pixels with a coarse metric alignment that fits scale and shift between the frozen model's relative depth and valid metric points using K=5 nearest neighbors with distance re-weighting; frozen model DA2 ViT-B, conditioned model from DA2 ViT-S or B. Code license not stated. ([Prior Depth Anything paper](https://arxiv.org/html/2505.10565v1); [ICLR 2026 listing](https://iclr.cc/virtual/2026/poster/10010302))

Diffusion and video diffusion depth

- Marigold depth v1-1: "affine-invariant monocular depth", predictions in [0, 1] between near and far planes of the model's choice; DDIM with 1 to 50 steps; license CreativeML Open RAIL++-M. ([Marigold v1-1 card](https://huggingface.co/prs-eth/marigold-depth-v1-1)). Authors claim single-step inference with a light VAE and low precision runs under 100 ms "on most commodity hardware". ([Marigold 2025 paper](https://arxiv.org/html/2505.09358))
- DepthCrafter: outputs "depth sequences"; 1024x576 high-res or 512x256 low-res; license text not shown on the README beyond a business-licensing contact. ([DepthCrafter GitHub](https://github.com/Tencent/DepthCrafter))
- FlashDepth (ICCV 2025): built on DA2, streaming, 2044x1148 at 24 FPS on an A100 by running a light full-resolution branch and fusing features from a heavier low-resolution branch; code and weights at Eyeline-Research/FlashDepth. ([FlashDepth ICCV](https://openaccess.thecvf.com/content/ICCV2025/html/Chou_FlashDepth_Real-time_Streaming_Video_Depth_Estimation_at_2K_Resolution_ICCV_2025_paper.html); [FlashDepth arXiv](https://arxiv.org/html/2504.07093v1))

Newer 2026 items found

- MoGe-3 (2026-08-18) and Depth Pro 2 (2026-11-19) are confirmed above. Prior Depth Anything was accepted at ICLR 2026. ([MoGe GitHub](https://github.com/microsoft/MoGe); [Depth Pro 2 arXiv](https://arxiv.org/abs/2611.26603))
- AsyncMDE (arXiv 2603.10438, 2026) claims a 237 FPS fast path on an RTX 4090 via asynchronous spatial memory. ([AsyncMDE arXiv](https://arxiv.org/abs/2603.10438)) (snippet only, unverified)

### Inferences

- For MONOCLE's license posture, the usable high-quality set is DA2-S, VDA-S (relative and probably metric-S, license unconfirmed), DA3-Small/Base, DA3-Metric-Large, DA3-Mono-Large, Metric3D v2 and Depth Pro. MoGe-2/3 and UniDepthV2 are the strongest structure models but must be flagged as non-commercial; bundling them in an AGPL app that anyone may use commercially would conflict with their weights license.
- DA3-Mono-Large and DA3-Metric-Large are the most direct upgrades from DA2-S: same family, Apache 2.0, direct depth instead of disparity (so only scale is unknown for Metric, and scale plus possibly shift for Mono), and DA3-Metric-Large is the fastest metric model in the Jetson study (see the speed section).
- DA3-BASE (Apache) supports pose-conditioned depth, so MONOCLE could feed its own bundle-adjusted poses into DA3 and get depths that are consistent across views by construction, which is a better fit to TSDF fusion than per-frame monocular predictions.

### Gaps

- Licenses not stated on primary pages: DA2 metric checkpoints, VDA metric checkpoints, PromptDA weights, Prior Depth Anything code, DepthCrafter, FlashDepth, Depth Pro weights, Depth Pro 2. Check each repo's LICENSE before shipping.
- Lotus (diffusion depth): no source found for license, output type or speed in this session.
- Whether VDA's relative output is disparity or depth is not stated in the README or paper text I read.
- No source confirmed whether Depth Pro 2 runs causally (streaming) or needs a clip.

## The right alignment math, and how to get one consistent scale across a sequence

### Takeaway

Align in the space the model was trained in: scale and shift in disparity for DA2/VDA relative output, scale and shift in depth for affine-invariant depth models (Marigold, DA3-Mono), and scale only for metric models and DA3-Metric. Fitting a new affine per frame against noisy per-frame targets produces flicker and a self-inconsistent volume; freezing one affine from one frame assumes the model is consistent across frames, which DA2 is not. The fix is to anchor every frame to the same global geometry (bundle-adjusted landmarks or poses), use a video model whose clip shares one affine, or add a low-frequency spatial correction (a 2x2 scale grid or spline), and evaluation evidence says scale is the dominant error even for metric models.

### Cited Findings

- MiDaS defines prediction "in disparity space (inverse depth up to scale and shift)" and fits (s, t) = argmin sum (s d_i + t - d_i*)^2 with the closed form h = (sum d_i d_i^T)^-1 (sum d_i d_i*), d_i = (d_i, 1)^T. A robust alternative normalizes each map by its median and mean absolute deviation, and the trimmed loss discards the largest 20% of residuals per image. The paper says the disparity-space loss "is numerically stable and compatible with common representations of relative depth." ([MiDaS paper](https://ar5iv.labs.arxiv.org/html/1907.01341))
- MoGe's evaluation suite keeps separate metric groups for `disparity_affine_invariant`, `depth_affine_invariant`, `depth_scale_invariant` and the point-map equivalents, and evaluates DA2 as affine disparity; it also drops depths beyond a multiple (default 1000) of the 1% depth quantile. ([MoGe eval docs](https://github.com/microsoft/MoGe/blob/main/docs/eval.md))
- DA3-Metric needs only the focal length: depth = focal * output / 300. ([DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3))
- Video Depth Anything is evaluated with one scale and shift for the whole video, following DepthCrafter, not per frame. Under that protocol, on ScanNet (170 frames) TAE is VDA-L 0.570, DepthCrafter 0.639 and DA2-L 1.140. ([VDA paper](https://arxiv.org/html/2501.12375))
- VDA's long-video inference: 32-frame windows with 8 overlap frames (linearly blended) and 2 key frames sampled every 12 frames back; new predictions are scale-shift aligned to previous frames using the key frames, to limit drift. ([VDA paper](https://arxiv.org/html/2501.12375))
- HI-SLAM2 found one global scale (and offset) per depth prior "is not sufficient to fully correct the scale distortions inherent in monocular depth priors"; a per-keyframe 2x2 grid of scale coefficients, bilinearly interpolated, cut mean absolute relative error from 6.70% to 3.41%. Finer grids were unstable in low-texture areas. Adding the depth prior directly to BA "can make the system prone to scale drift and hinder convergence", so a separate joint depth and scale alignment (JDSA, Gauss-Newton with Schur complement) is interleaved with local BA. ([HI-SLAM2](https://arxiv.org/html/2411.17982v3))
- Robust Consistent Video Depth (Kopf, Rong, Huang, CVPR 2021) combines a single-image depth prior with geometric optimization: spline-based deformation corrects low-frequency misalignment and a geometry-aware depth filter handles high frequency, with poses estimated jointly. ([RCVD arXiv](https://arxiv.org/abs/2012.05901v2)). A related patent describes the deformation as a 17x17 grid. ([USPTO 12,243,251](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/12243251))
- Consistent Video Depth (Luo et al. 2020) fine-tunes a single-image depth network at test time so it satisfies geometric constraints from a conventional SfM reconstruction of that video, keeping learned detail where constraints are weak. ([CVD arXiv](https://arxiv.org/abs/2004.15021))
- Prior Depth Anything's coarse alignment fits scale and shift between relative depth and sparse metric points locally (K=5 nearest neighbors, residuals re-weighted by pixel-to-point distance) and then a conditioned network refines; with 100 random points it reports AbsRel 1.50 on ETH3D and 1.97 on NYUv2 versus 1.98 / 2.63 (Omni-DC) and 2.03 / 2.13 (Marigold-DC). ([Prior Depth Anything](https://arxiv.org/html/2505.10565v1))
- Metric heads alone are not a consistent scale: on Middlebury (1.3 to 7.6 m), DA3-Metric-L with the true focal gets 12.34% AbsRel but 5.97% with an oracle per-image median scale; Depth Pro 11.98% vs 4.70%; MoGe-2-L 19.24% vs 3.78%; UniDepthV2-L 20.47% vs 4.09%; Metric3D v2-L 56.93% vs 4.00%. The oracle is the per-image median ratio of ground truth to prediction. ([Jetson benchmark](https://arxiv.org/html/2610.27199))
- Across 11 metric architectures on 7 everyday-scene benchmarks (4,406 images), 78.8% of failures (per-image delta1 < 0.5) "have intact structure" and 98.3% stop failing after scale correction; "the remaining difficulty is mainly scale." Adding objects to a scene reduces scale error for most models. ([What the Averages Hide](https://arxiv.org/abs/2611.20518))
- Murre-style SfM-guided reconstruction aligns predicted depth to sparse SfM points with a robust linear regressor; MONOCLE's `scale_align.py` cites it (arXiv 2503.14483). (repo docstring, `sidecar/monocle_sidecar/pose/scale_align.py`; not independently fetched)

### Inferences

- Disparity vs depth: an affine fit in disparity is not an affine fit in depth. For DA2, fitting depth = s * pred + t in depth space (as `scale_align.py` does) is the wrong model; `metric_scale.py` correctly fits in disparity. MONOCLE has both code paths, so it should make sure each model's output is routed to the matching fit (disparity-affine for DA2/VDA, depth scale-only for DA3-Metric, MoGe-2, Depth Pro, UniDepth, Metric3D).
- Over a narrow depth band (a 20 to 60 cm object scene), disparity scale and shift are close to collinear, so a two-parameter fit from one frame pair is poorly conditioned and small target noise moves the shift a lot; after inversion that moves near and far surfaces by different factors. This argues for either a scale-only model (metric or depth-space output) or fitting on many frames of landmarks at once.
- Per-frame fitting against per-frame two-view triangulations causes flicker because each frame's targets carry independent noise and scale. Per-frame fitting against one shared set of bundle-adjusted 3D landmarks, projected into each keyframe, does not flicker in the same way: every frame is pulled toward the same world geometry, and residual per-frame variation reflects genuine model error rather than target noise.
- A practical consistent-scale recipe for MONOCLE: (1) global scale comes from BA (or from DA3-Metric's mean over many frames, then held fixed); (2) per keyframe, fit the model-appropriate low-order correction (scale only, or scale plus shift, optionally a 2x2 scale grid as in HI-SLAM2) against BA landmarks with a robust estimator; (3) regularize the per-frame parameters over time (for example a median filter or a small smoothness prior on log-scale), because the true correction should vary slowly.
- The evidence that most metric failures are scale, not structure, means a single sequence-level scale anchor (from tracking, a known object, or a depth sensor) recovers most of the accuracy of metric models.

### Gaps

- I found no paper that directly measures TSDF reconstruction error for "freeze one affine from frame 1" versus "per-frame alignment" versus "landmark-anchored per-frame alignment" on object-scale data; the conclusions above are inferred from the cited evaluations.
- CVD and RCVD runtimes were not available in the abstracts fetched; both are offline test-time optimizations.

## Temporal consistency, streaming inference, and measured temporal metrics

### Takeaway

Video Depth Anything gets temporal consistency from a spatial-temporal head and a temporal gradient matching loss, and halves DA2's temporal alignment error on ScanNet at about 10% more compute. It has an experimental training-free streaming mode (one frame in, cached temporal-attention states) that costs a lot of accuracy (ScanNet delta1 0.926 to 0.836). FlashDepth is the strongest published causal design (streaming, 24 FPS at 2K on A100); DepthCrafter is consistent but far too slow for live use. Among metric models, VDA-Metric has the lowest temporal error reported on ScanNet.

### Cited Findings

- VDA's temporal gradient matching loss: L_TGM = 1/(N-1) sum || |d_{i+1} - d_i| - |g_{i+1} - g_i| ||_1, computed only where |g_{i+1} - g_i| < 0.05 to avoid edges and moving objects; total loss alpha L_TGM + beta L_ssi. The authors chose it over optical-flow warping because warping assumes corresponding points keep the same depth, which fails under camera or object motion. ([VDA paper](https://arxiv.org/html/2501.12375))
- TAE is taken from DepthAnyVideo and measures reprojection error of depth between consecutive frames; ScanNet results: VDA-L 0.570, DepthCrafter 0.639, DA2-L 1.140. Accuracy (AbsRel / delta1) VDA-L vs DepthCrafter vs DA2-L: ScanNet 0.089/0.926, 0.169/0.730, 0.150/0.768; NYUv2 0.062/0.971, 0.141/0.822, 0.094/0.928. ([VDA paper](https://arxiv.org/html/2501.12375))
- Metric temporal error (ScanNet TAE): MoGe-2-L 2.56, UniDepthV2-L 1.41, DepthPro 2.73, VDA-S-Metric 1.48, VDA-B-Metric 1.26, VDA-L-Metric 1.09. Metric delta1 on NYUv2: VDA-S 0.850, B 0.883, L 0.908. ([VDA GitHub](https://github.com/DepthAnything/Video-Depth-Anything))
- Streaming mode: "training-free", caches the hidden states of temporal attention for each frame and feeds a single frame; ScanNet delta1 drops from 0.926 (offline) to 0.836 (streaming); authors say streaming fine-tuning would help and leave it for future work. ([VDA GitHub](https://github.com/DepthAnything/Video-Depth-Anything))
- FlashDepth runs streaming at 2044x1148 and 24 FPS on an A100; the authors cite DepthCrafter at 2.1 FPS at 1024x576 needing 110 frames optimized at once. ([FlashDepth ICCV](https://openaccess.thecvf.com/content/ICCV2025/html/Chou_FlashDepth_Real-time_Streaming_Video_Depth_Estimation_at_2K_Resolution_ICCV_2025_paper.html))
- DepthCrafter on A100: about 2.1 fps and 26 GB at 1024x576 (465.84 ms/frame in the v1.0.1 table), about 8.6 fps and 9 GB at 512x256. ([DepthCrafter GitHub](https://github.com/Tencent/DepthCrafter))
- DA3-Streaming (2025-12-11) does sliding-window inference over ultra-long video "with less than 12GB GPU memory". ([DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3))
- Depth Pro 2 targets the trade-off between multi-frame consistency and single-frame sharpness with one network for images and video and reports Jitter and Boundary F1 on Sintel and Spring; no numbers on the pages fetched. ([Depth Pro 2 project page](https://apple-aiml-research.github.io/ml-depth-pro-2/))

### Inferences

- For live preview on an M1, VDA-Small streaming (Apache 2.0, 28.4M params, same encoder size as DA2-S) is the closest drop-in for temporal stability, but its streaming accuracy drop means its scale still needs the per-keyframe anchoring above; treat it as a flicker reducer, not a scale solution.
- For the offline fuse, running VDA-S offline on the keyframe sequence (windows of 32) gives a clip-level shared affine, which is closer to the "one affine per sequence" assumption that MONOCLE's frozen-affine design needs than DA2 is.
- TAE on ScanNet is the only shared temporal metric across these papers; it is indoor room scale, not object scale.

### Gaps

- No streaming latency for VDA on any hardware was published; no measurements of VDA or FlashDepth on Apple Silicon or WebGPU were found.
- FlashDepth license and weights terms were not checked.
- No temporal-consistency benchmark on close-range object video was found.

## Accuracy on object-scale scenes (20 to 60 cm), thin structures and textureless surfaces

### Takeaway

There is very little object-scale evidence for monocular depth. The closest data points: DA3's multi-view chamfer on DTU (about 1.2 to 2.1 mm), the Middlebury study (1.3 to 7.6 m) where monocular models sit at 4 to 9% AbsRel even after oracle scaling and scatter 17 to 46% of edge points, and a late-2026 study that finds most metric failures are scale errors and concentrate on HAMMER (a close-range object dataset). Monocular depth does not get better with higher input resolution, and metric scale breaks outside the training resolution.

### Cited Findings

- DTU reconstruction (chamfer in mm, without / with pose): DA3-Giant 1.85 / 1.85, DA3-Large 2.08 / 1.23, VGGT 2.05 / 1.44. DTU fusion used GeoMVSNet's default depth fusion, not TSDF. These are multi-view (any-view) results, not single-image. ([DA3 paper](https://arxiv.org/html/2511.10647))
- DA3 monocular delta1 (KITTI / NYU / SINTEL / ETH3D / DIODE): DA2 94.6 / 97.9 / 77.2 / 86.5 / 95.2; DA3 95.3 / 97.4 / 75.5 / 98.6 / 95.4; DA3 monocular student 97.1 / 98.0 / 82.3 / 98.8 / 96.5. DA3-Metric (delta1 / AbsRel): NYUv2 0.963 / 0.070, KITTI 0.953 / 0.086, ETH3D 0.917 / 0.104, SUN-RGBD 0.973 / 0.105, DIODE 0.838 / 0.128. ([DA3 paper](https://arxiv.org/html/2511.10647))
- Middlebury 2014, 10 scenes, 1.3 to 7.6 m, oracle-scaled AbsRel at native input: DA2-S 8.93%, DA2-B 8.93%, DA2-L 8.31%, DA3-Metric-L 5.97%, Depth Pro 4.70%, MoGe-2-S 4.86%, MoGe-2-B 3.88%, MoGe-2-L 3.78%, Metric3D v2-S 6.51%, Metric3D v2-L 4.00%, UniDepthV2-S 5.71%, B 3.90%, L 4.09%. Stereo (Fast-FoundationStereo) reached 0.33%. ([Jetson benchmark](https://arxiv.org/html/2610.27199))
- Edge flying points (share of depth-discontinuity points scattered between surfaces): DA2-S 25.8%, DA2-L 20.3%, DA3-Metric-L 16.6%, MoGe-2-L 46.1%, Metric3D v2-L 22.8%, UniDepthV2-L 17.1%; learned stereo 2 to 9%, libSGM about 1%. ([Jetson benchmark](https://arxiv.org/html/2610.27199))
- Resolution: monocular models do not improve with input resolution and their metric scale drifts outside the training resolution. DA2-S AbsRel (metric) went 29.88% at 518x770 to 56.04% at 1988x2884, while oracle-scaled stayed 8.93% to 9.73%; DA3-Metric-L went 12.34% at 350x504 to 54.88% at full resolution (oracle 5.97% to 6.24%). ([Jetson benchmark](https://arxiv.org/html/2610.27199))
- Metric failures concentrate on HAMMER and DIODE; best of 18 evaluations fails on 7.7% of images; failures are mostly scale. ([What the Averages Hide](https://arxiv.org/abs/2611.20518)). A search summary of the same paper reported HAMMER failure rates of 53% and 43% for models trained with close-range object data versus 24% for MoGe-2, worsening as scenes get nearer. ([What the Averages Hide PDF](https://arxiv.org/pdf/2611.20518)) (snippet only, unverified; the abstract does not state these numbers)
- HAMMER targets photometrically challenging everyday objects at close range with ToF, stereo, active stereo and RGB+P depth. ([HAMMER](https://arxiv.org/pdf/2205.04565)). Booster is a specular and transparent benchmark with a 187-image monocular split; state-of-the-art monocular and stereo networks struggle on it. ([Booster](https://arxiv.org/pdf/2206.04671))
- PromptDA ships a Small-Transparent model fine-tuned on HAMMER for transparent objects. ([PromptDA GitHub](https://github.com/DepthAnything/PromptDA))
- iBims-1 metric delta1: UniDepthV2 94.5 (V1 listed as 15.7, probably a typo). ([UniDepth GitHub](https://github.com/lpiccinelli-eth/UniDepth)). Metric3D v2 iBims normal mean error 19.4 deg (ViT-L). NYU metric AbsRel 0.047 (ViT-L). ([Metric3D GitHub](https://github.com/YvanYin/Metric3D))
- Depth Pro claims "unparalleled sharpness and high-frequency details" and ships boundary F1 and recall metrics. ([Depth Pro GitHub](https://github.com/apple/ml-depth-pro)). MoGe-3's stated improvement is fine-grained point map geometry. ([MoGe GitHub](https://github.com/microsoft/MoGe))
- HI-SLAM2 uses monocular normal priors to improve surfaces in low-texture regions (normals supervise the map; they are not used for depth alignment). ([HI-SLAM2](https://arxiv.org/html/2411.17982v3))

### Inferences

- An oracle-scaled monocular error of 4 to 9% at 40 cm is 1.6 to 3.6 cm of depth error, which is several times MONOCLE's 4 mm voxel and 2 cm truncation. Single-frame monocular depth cannot reach depth-camera accuracy at object scale; fusion across many views with consistent poses is what averages it down, and only if the per-frame errors are not systematic (they often are, which is why spatially varying corrections help).
- MoGe-2/3 have the best structure but the worst edge scatter (46.1%), so they need the strongest discontinuity masking; DA3-Metric-L has the lowest edge scatter of the monocular set.
- Do not raise DA2 input resolution above native 518 for scanning geometry; use higher resolution only for edge sharpness and only with an alignment that re-fits scale.
- For an object on a turntable or table, the support plane and the object itself are the most useful scale anchors; "adding objects reduces scale error" also suggests that cluttered surroundings are not harmful to scale estimation.

### Gaps

- No published monocular depth benchmark at 20 to 60 cm with metric ground truth was found apart from HAMMER mentions; no DTU single-image results for DA2, MoGe, Depth Pro or Metric3D were found; no OmniObject3D or ScanNet object-crop evaluations of these models were found.
- No source quantified thin-structure accuracy (wires, plant stems) for these models.

## Speed and deployment on M1-class hardware, ONNX, CoreML, WebGPU, fp16

### Takeaway

Published numbers say DA2-Small should run around 11.5 ms on a Jetson Orin (TensorRT FP16, 518x770) and about 33 ms on an M1 Max Neural Engine via Apple's CoreML package (518x396 class input), so MONOCLE's 1.2 s per frame at 364 px is a deployment problem (CPU fallback, data copies, or session misuse), not a model limit. Ten or more fps of live depth on an M1 is realistic for DA2-S or VDA-S class models via CoreML on the Neural Engine; through WebGPU it is plausible but no one has published an M1 depth number, so it must be measured. Heavier metric models (MoGe-2-L, UniDepthV2-L, Depth Pro) are not live-capable on an M1.

### Cited Findings

- Apple CoreML DA2-Small F16 (24.8M params, 49.8 MB): 32.80 ms on MacBook Pro M1 Max, 24.58 ms on M3 Max, 31.10 ms on iPhone 12 Pro Max, 33.90 ms on iPhone 15 Pro Max, all on the Neural Engine; evaluation images 518x396; F16 abs-rel error vs PyTorch fp32 0.0089 (F32 0.0072); Apache 2.0. ([Apple CoreML DA2-Small](https://huggingface.co/apple/coreml-depth-anything-v2-small))
- Jetson AGX Orin, TensorRT FP16, GPU ms at native input: DA2-S 11.5 (518x770), DA2-B 26.8, DA2-L 84.5; DA3-Metric-L 33.2 (350x504), 181.3 (700x1008); Depth Pro 802.5 (1536x1536 fixed); MoGe-2-S/B/L 72.6 / 102.6 / 211.6 (700x1008); Metric3D v2-S/L 54.5 / 265.3 (616x1064); UniDepthV2-S/B/L 42.5 / 85.0 / 182.1 (644x938). FP16 Metric3D v2 engines differ 1.3 to 3.3% from FP32. Recommendation at 30 fps: DA3-Metric-L at 350x504. ([Jetson benchmark](https://arxiv.org/html/2610.27199))
- DA3 throughput on A100, 32-image scenes at 504x336, per image: Small 160.5 FPS, Base 126.5, Large 78.37, Giant 37.6 (VGGT 34.1). ([DA3 paper](https://arxiv.org/html/2511.10647))
- VDA on A100 at 1x32x518x518: Small 9.1 ms FP32 / 7.5 ms FP16, Large 67 ms / 14 ms; DA2-L 60 ms FP32 for comparison; abstract claims 30 FPS for the smallest model. ([VDA GitHub](https://github.com/DepthAnything/Video-Depth-Anything); [VDA paper](https://arxiv.org/html/2501.12375))
- MoGe ViT-L: "60ms latency per image (A100 or RTX3090, FP16, ViT-L)"; `resolution_level` 0 to 9 and `num_tokens` (1200 to 2500 suggested) trade detail for speed; ONNX documented in docs/onnx.md. ([MoGe GitHub](https://github.com/microsoft/MoGe))
- Prior Depth Anything on A100 at 480x640: 157 ms total with DA2-B frozen plus ViT-S conditioned (alignment alone 123 ms); PromptDA 32 ms; Marigold-DC 30,634 ms. ([Prior Depth Anything](https://arxiv.org/html/2505.10565v1))
- ONNX and web ports: DA2 lists ONNX (fabio-sim), TensorRT, CoreML and a Transformers.js WebGPU real-time demo among community ports. ([DA2 GitHub](https://github.com/DepthAnything/Depth-Anything-V2)). `onnx-community/depth-anything-v2-small` loads with `pipeline('depth-estimation', ...)` in Transformers.js. ([onnx-community DA2-small](https://huggingface.co/onnx-community/depth-anything-v2-small)). A community 8-bit DA3-Small ONNX (28.9 MB vs 105 MB fp32 upstream) exists, exported from onnx-community/depth-anything-v3-small; WebGPU use is not documented. ([en970 DA3-small ONNX](https://huggingface.co/en970/depth-anything-v3-small-onnx)). Metric3D v2 has official ONNX exports; UniDepthV2 lists ONNX support. ([Metric3D GitHub](https://github.com/YvanYin/Metric3D); [UniDepth GitHub](https://github.com/lpiccinelli-eth/UniDepth))
- Xenova's WebGPU real-time demo uses `onnx-community/depth-anything-v2-small`, defaults to a 504 px image width and a 0.4 stream scale, and labels both "lower = faster"; it shows no FPS. ([Xenova demo source](https://huggingface.co/spaces/Xenova/webgpu-realtime-depth-estimation/blob/main/index.html))
- No published FPS for Depth Anything on an Apple M1 via Transformers.js or onnxruntime-web WebGPU was found; a developer article using DA2-S q4f16 on WebGPU states "There is no honest device-independent number" and recommends keeping one worker and WebGPU session alive. ([dev.to article](https://dev.to/martindelophy/building-cinematic-depth-in-the-browser-with-depth-anything-v2-small-and-webgpu-1k07))
- onnxruntime-web WebGPU guidance: profile with `ort.env.webgpu.profiling = { mode: 'default' }`; keep tensors on the GPU to avoid CPU-GPU copies; use graph capture only with static input shapes and every kernel on the WebGPU EP; test free-dimension overrides per model; fp16 advice on the page is for the WASM path, where uint8 is recommended over fp16. ([ORT web performance diagnosis](https://onnxruntime.ai/docs/tutorials/web/performance-diagnosis.html))
- fp16 pitfalls: a Distill-Any-Depth ONNX card reports that after fp16 conversion an fp16 Sqrt lands on the CPU EP, which lacks the kernel, and WebGPU session creation fails. ([Ko033 distill-any-depth ONNX](https://huggingface.co/Ko033/distill-any-depth-base-onnx)). An onnxruntime issue on an M2 Mac traced fp16 garbage outputs on WebGPU to an fp16 residual stream overflowing (fixed by clip nodes in the export); after the fix fp16 was faster than fp32 for that model (31.30 vs 27.78 tok/s). ([onnxruntime #26732](https://github.com/microsoft/onnxruntime/issues/26732))
- WebGPU fp16 shader support arrived in Chrome and Edge 121. ([Microsoft ORT WebGPU blog](https://opensource.microsoft.com/blog/2024/02/29/onnx-runtime-web-unleashes-generative-ai-in-the-browser-using-webgpu/)) (snippet only, unverified)
- Google's LiteRT.js shows Depth Anything V2 on WebGPU turning a webcam feed into a point cloud "in real time", benchmarked on an M4 MacBook Pro, with no depth-model timings in text. ([LiteRT.js blog](https://developers.googleblog.com/en/litertjs-googles-high-performance-web-ai-inference/))

### Inferences

- MONOCLE's live 1.2 s per frame at 364 px is roughly 35 to 100 times slower than published DA2-S numbers (33 ms on the M1 Max Neural Engine, 11.5 ms on a Jetson Orin), even though 364 px is a smaller input than either; the most likely causes are ops falling back to CPU or WASM, a fresh session or graph per frame, dynamic shapes defeating graph capture, or CPU readback and preprocessing in JS. Profiling with the ORT WebGPU profiler should show which.
- The highest-confidence route to 10+ fps on an M1 is the sidecar: Apple's DA2-S CoreML package (Neural Engine, about 33 ms on M1 Max; the base M1 ANE is believed to be the same 16-core unit, unverified) or onnxruntime's CoreML EP, streaming depth to the renderer. A static-shape WebGPU path with fp32 or a carefully exported fp16 graph and graph capture is a second route that needs measurement on the M1's 7 or 8 core GPU (unverified spec).
- For live preview, run at the model's native size (504 or 518 on the long side, multiple of 14) rather than 364; the Jetson data shows going below native does not help accuracy, and the network cost at these sizes is small if the pipeline is on the accelerator.
- On M1, DA3-Metric-L (0.35B) would be roughly ViT-L class cost; by the Orin ratio (33 ms vs 11.5 ms for DA2-S at their native sizes) it might be near 3x DA2-S, which suggests 3 to 10 fps on the ANE at 350x504 if it converts cleanly. This is an extrapolation, not a measurement.

### Gaps

- No measured latency for any depth model on a base M1 GPU, through WebGPU or MPS, was found. No CoreML conversion of DA3, VDA, MoGe-2 or Depth Pro with Apple Silicon timings was found.
- Whether CoreML ML Program models and the CoreML EP features MONOCLE needs work on macOS 12.7 was not verified in this session.
- Depth Pro 2 runtime and Apple Silicon deployment are not documented on the pages fetched.

## Best practice for fusing monocular depth into a TSDF

### Takeaway

Fuse only pixels you trust: mask depth discontinuities (monocular models scatter 17 to 46% of edge points), use the model's confidence or a mask where it exists (DA3 conf, UniDepthV2 confidence, Metric3D confidence, MoGe mask), align every frame to one global scale before integration, and prefer fusing depth that has been made multi-view consistent (pose-conditioned DA3, BA-refined depth, or depth rendered from an optimized map as HI-SLAM2 does). Voxel and truncation should follow the expected per-frame depth error, not the sensor-grade 4 mm voxel.

### Cited Findings

- Monocular edge scatter at depth discontinuities is 17 to 46% of edge points (DA2-S 25.8%, MoGe-2-L 46.1%, DA3-Metric-L 16.6%) vs 1 to 9% for stereo. ([Jetson benchmark](https://arxiv.org/html/2610.27199))
- DA3 returns a per-pixel `conf` map alongside depth; training weights the depth L1 by a per-pixel confidence with a -lambda log(conf) regularizer. ([DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3); [DA3 paper](https://arxiv.org/html/2511.10647))
- DA3's benchmark reconstructions fuse aligned predicted depth with TSDF at voxel sizes 0.007 m (HiRoom, 7Scenes), 0.02 m (ScanNet++) and 0.039 m (ETH3D), with F1 thresholds of 0.05 m on the indoor sets. ([DA3 paper](https://arxiv.org/html/2511.10647))
- UniDepthV2 outputs confidence; Metric3D v2 outputs depth confidence and normals with normal confidence; MoGe outputs a valid-pixel mask and optional normals. ([UniDepth GitHub](https://github.com/lpiccinelli-eth/UniDepth); [Metric3D GitHub](https://github.com/YvanYin/Metric3D); [MoGe GitHub](https://github.com/microsoft/MoGe))
- HI-SLAM2 does not fuse raw priors: priors are aligned with a 2x2 scale grid in joint optimization with BA, the map is optimized with depth and normal losses, and the final mesh comes from TSDF fusion of depth rendered from the optimized map; unbiased ray-Gaussian intersection depth improved Replica accuracy from 1.73 cm to 1.57 cm. ([HI-SLAM2](https://arxiv.org/html/2411.17982v3))
- VDA's temporal loss excludes pixels where ground-truth depth changes by 0.05 or more between frames, treating them as edges or motion. ([VDA paper](https://arxiv.org/html/2501.12375))
- MoGe's evaluation discards depths beyond 1000 times the 1% depth quantile as a far-outlier filter. ([MoGe eval docs](https://github.com/microsoft/MoGe/blob/main/docs/eval.md))

### Inferences

- Edge masking: drop pixels where the local relative depth gradient |grad z| / z (or the disparity Sobel magnitude) exceeds a threshold, and dilate the mask by 1 to 2 px at 518 px input. The cited 17 to 46% scatter means fusing edges as-is smears object silhouettes into the background, which matches "does not stitch well".
- Confidence weighting: Open3D's legacy `ScalableTSDFVolume.integrate` takes no per-pixel weight, so the practical approach is to zero depth below a confidence threshold, or move to a custom or tensor-based integrator that accepts weights. (Open3D API behavior from general knowledge, not verified in this session.)
- Grazing angles: down-weight or drop pixels whose predicted or depth-derived normal is near-perpendicular to the view ray; monocular normals (Metric3D v2, MoGe-2 normal variants) can supply this without differentiating noisy depth.
- Truncation: with oracle-scaled monocular error of 4 to 9% at 0.4 m (1.6 to 3.6 cm), a 2 cm truncation band is too tight for raw monocular depth unless alignment brings per-frame error well under 1 cm; otherwise views carve each other's surfaces. A band of 2 to 3 times the expected per-frame depth error and a voxel near a quarter of the band is a reasonable starting point to test. The DA3 authors used 7 mm voxels on room-scale sets for TSDF fusion of aligned predictions.
- Fuse fewer, better frames: keyframes with good parallax, after landmark-anchored alignment, beat many frames with independent scale errors; integrating the same surface at slightly different scales produces double or thickened surfaces that no truncation setting fixes.

### Gaps

- No paper found that measures the effect of confidence-weighted vs unweighted TSDF integration specifically for monocular depth at object scale.
- No published recommended truncation band for relative-scale monocular depth was found.

## How recent systems combine monocular depth priors with tracking, and which give consistent, stitchable geometry

### Takeaway

The systems that produce consistent geometry do not fuse raw per-frame monocular depth. They either optimize depth (or a low-order correction to it) jointly with poses (HI-SLAM2, CVD/RCVD, DROID-style dense BA), or use multi-view feed-forward models whose outputs share one frame (MASt3R-SLAM at 15 FPS, VGGT-SLAM, DA3 any-view and DA3-Streaming), or prompt a depth model with real metric measurements (PromptDA, Prior Depth Anything). For MONOCLE that means: feed tracked landmarks or poses into the depth stage, not just scale out of it.

### Cited Findings

- HI-SLAM2 (T-RO 2025): OmniData depth and normal priors (chosen over Metric3D, ZoeDepth and DA2 for cost; about 6 ms per frame), per-keyframe 2x2 scale grid solved jointly with depths in JDSA interleaved with BA, 3DGS map, TSDF of rendered depth for the mesh; 22 FPS online on Replica and above 10 FPS on ScanNet on an RTX 4090 with an i9-12900K. ([HI-SLAM2](https://arxiv.org/html/2411.17982v3))
- MASt3R-SLAM runs at 15 FPS from monocular video with globally consistent poses and dense geometry, built on the two-view MASt3R prior, needing no fixed camera model beyond a unique camera center. ([MASt3R-SLAM](https://arxiv.org/abs/2412.12392))
- VGGT-SLAM incrementally and globally aligns VGGT submaps from uncalibrated monocular cameras on the SL(4) (projective) manifold rather than Sim(3). ([VGGT-SLAM](https://arxiv.org/abs/2505.12549)). VGGT-SLAM 2.0 is described as real-time, including on a Jetson Thor. ([VGGT-SLAM 2.0](https://arxiv.org/pdf/2601.19887)) (snippet only, unverified)
- DropD-SLAM replaces an active depth sensor with a pretrained monocular metric depth estimator, a learned keypoint detector and instance segmentation, in a real-time monocular SLAM system. ([DropD-SLAM](https://www.arxiv.org/pdf/2510.06216)) (snippet only, unverified)
- DA3 any-view models support pose-conditioned depth and pose estimation; with known poses DA3-Large DTU chamfer improves from 2.08 mm to 1.23 mm. DA3-Streaming handles long video in sliding windows under 12 GB. ([DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3); [DA3 paper](https://arxiv.org/html/2511.10647))
- CVD fine-tunes the depth network per video against SfM constraints; RCVD optimizes a spline deformation of the prior depth jointly with poses. ([CVD](https://arxiv.org/abs/2004.15021); [RCVD](https://arxiv.org/abs/2012.05901v2))
- PromptDA uses a 192x256 ARKit LiDAR depth map as a prompt to get high-res metric depth; Prior Depth Anything accepts sparse SfM points, low-res captured depth, or 100 random points as the prior. ([PromptDA GitHub](https://github.com/DepthAnything/PromptDA); [Prior Depth Anything](https://arxiv.org/html/2505.10565v1))

### Inferences

- Stitchable geometry ranking for MONOCLE's use case, from most to least consistent: (1) a real depth sensor, or a sensor used as a prompt (the owner's Astra Pro depth stream into PromptDA or Prior Depth Anything, giving sharp RGB-aligned metric depth); (2) multi-view feed-forward with shared frame (DA3-BASE pose-conditioned on MONOCLE's BA poses, or MASt3R-SLAM style); (3) monocular depth plus joint optimization of per-keyframe low-order corrections against BA landmarks (HI-SLAM2 style); (4) metric monocular depth with a sequence-level scale anchor; (5) per-frame aligned relative depth (current MONOCLE).
- MONOCLE's own tracked and bundle-adjusted points can act as the "sparse SfM points" prior for Prior Depth Anything, which was evaluated down to 100 points; that would convert the tracker's metric-consistent sparse geometry into dense per-frame depth that agrees with it. License must be checked first.
- ARKit-style metric depth plus poses works because both pose and depth come from metric sensors; the webcam pipeline lacks both, so the scale has to come from a single source (BA with a known baseline, a calibration object, or a depth sensor) and every depth map must be tied to it.

### Gaps

- No paper combining Depth Anything V2 or V3 with ORB-SLAM3 or DROID-SLAM specifically at object scale was found.
- MASt3R-SLAM hardware and resolution for the 15 FPS claim, and VGGT-SLAM speed, were not confirmed in this session.
- No public results of PromptDA or Prior Depth Anything prompted with an Orbbec Astra or other structured-light sensor were found.

## What the current MONOCLE approach gets wrong

### Takeaway

MONOCLE freezes one disparity affine from the first frame pair and assumes DA2 is consistent across frames. DA2 is per-image affine-invariant, and its temporal error is about double a video model's even under a single sequence-wide alignment. The result: the same surface lands at different depths in different keyframes. Fusion then gets no help from edge masking or confidence, and the truncation band is tight for monocular error. Separately, the live path is 35 to 100 times slower than published DA2-S numbers.

### Cited Findings

- MONOCLE fits `depth = 1 / (a * disparity + b)` once from the first well-conditioned pair (triangulated at a unit baseline), normalizes to a 0.4 m median, and reuses it for every frame; the docstring states a fixed surface "keeps a fixed metric depth in every view" as the invariant. (repo: `sidecar/monocle_sidecar/pose/metric_scale.py`)
- DA2-L's TAE on ScanNet is 1.140 versus 0.570 for VDA-L, even when both are evaluated with a single scale and shift per video, so DA2 frames do not share one affine. ([VDA paper](https://arxiv.org/html/2501.12375))
- One global scale per prior is "not sufficient" for monocular priors; a 2x2 scale grid halves error (6.70% to 3.41%). ([HI-SLAM2](https://arxiv.org/html/2411.17982v3))
- Monocular edge scatter is 17 to 46%; DA2-S 25.8%. ([Jetson benchmark](https://arxiv.org/html/2610.27199))
- Oracle-scaled per-frame monocular error is 4 to 9% AbsRel even at 1.3 to 7.6 m; MONOCLE's metric TSDF defaults are a 4 mm voxel and 2 cm truncation (repo: `sidecar/monocle_sidecar/fusion/tsdf.py`). ([Jetson benchmark](https://arxiv.org/html/2610.27199))
- DA2-S runs in 11.5 ms (Orin, TRT FP16, 518x770) and about 33 ms (M1 Max ANE, CoreML F16). ([Jetson benchmark](https://arxiv.org/html/2610.27199); [Apple CoreML DA2-Small](https://huggingface.co/apple/coreml-depth-anything-v2-small))

### Inferences

- Wrong assumption 1: one frozen affine for a per-image affine-invariant model. Each keyframe needs its own correction, fitted against shared global geometry (BA landmarks in one world frame), with temporal smoothing; or switch to VDA-S so the clip shares an affine; or to DA3-Metric/DA3-Mono so only a scale is unknown.
- Wrong assumption 2: the first pair is a good calibration. A unit-baseline two-view triangulation over a narrow object depth range makes the disparity scale and shift nearly collinear, so the frozen (a, b) can carry a large shift error that bends every later frame. Fit over many keyframes after BA.
- Wrong assumption 3: VO scale from the median depth ratio of each pair ties camera translation to the same per-frame depth errors, so depth error becomes pose error. Better: get scale from BA over many frames and pass poses into depth (DA3 pose-conditioned), or use a multi-view prior system.
- Missing fusion hygiene: no discontinuity masking, no confidence gating, and a truncation band (2 cm) smaller than typical monocular per-frame error at 40 cm (1.6 to 3.6 cm at 4 to 9%).
- Live path: 1.2 s per frame at 364 px points to CPU fallback or per-frame overhead in the WebGPU path; move live depth to CoreML in the sidecar, or fix the WebGPU graph (static shapes, all ops on GPU, IO binding, graph capture), and run at native 504 to 518 px.
- If the owner's Astra Pro is available, the most direct route to "as good as a depth camera" is to use it: fuse its depth directly, or use it as a PromptDA or Prior Depth Anything prompt for sharper RGB-aligned metric depth.

### Gaps

- None of these failure modes was measured on MONOCLE captures in this session; they should be confirmed by logging per-keyframe residuals of the frozen affine against BA landmarks.
