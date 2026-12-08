# Monocular depth estimation models for MONOCLE (state as of Dec 2026)

Note on format: per project rules, no emdashes are used; each finding ends with its source link.

## Which models lead today, and what each gives a 3D scanner (metric/relative, intrinsics, temporal consistency, size, license)

### Takeaway

No 2026 release clearly dethrones the Depth Anything 3 family for relative/geometry work, but the metric single-image field moved: MoGe-2, MoGe-3 (Aug 2026), MetricAnything, UniK3D and DA3METRIC now sit in a statistical tie at the top on everyday indoor scenes, all well ahead of Depth Pro (v1), Metric3D v2 and UniDepth V2. The big new entrant is Apple Depth Pro 2 (Nov 2026: metric, focal estimator, temporally consistent, Core ML builds) but its weights are research-only and its Core ML builds require macOS 15, so it is unusable for MONOCLE as shipped. For a commercial-safe app, the permissively licensed options are DA2-small, DA3-SMALL/BASE, DA3METRIC-LARGE, DA3MONO-LARGE, Video Depth Anything Small, MoGe (MIT code, weights license unstated), Depth Pro v1, and Distill Any Depth (MIT code).

### Cited Findings

**Depth Anything 3 (ByteDance Seed, Nov 2025, ICLR 2026)**

- Released 14 Nov 2025; DA3-Streaming and new models 11 Dec 2025. `-1.1` models were retrained after a training-bug fix and should be preferred. [DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3)
- Variants and weight licenses: DA3-SMALL 0.08B (Apache 2.0), DA3-BASE 0.12B (Apache 2.0), DA3-LARGE(-1.1) 0.35B (CC BY-NC 4.0), DA3-GIANT(-1.1) 1.15B (CC BY-NC 4.0), DA3NESTED-GIANT-LARGE(-1.1) 1.40B (CC BY-NC 4.0, outputs metric directly), DA3METRIC-LARGE 0.35B (Apache 2.0, metric + sky seg), DA3MONO-LARGE 0.35B (Apache 2.0, relative mono + sky seg). Code is Apache-2.0. [DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3)
- Main series (SMALL/BASE/LARGE/GIANT) estimates pose and intrinsics and supports multi-view/pose-conditioned depth; DA3METRIC-LARGE and DA3MONO-LARGE do not estimate pose. DA3METRIC needs focal length to produce meters: `metric_depth = focal * net_output / 300`. [DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3)
- DA3-Streaming does sliding-window long-video inference in under 12 GB GPU memory; CLI has a `da3 video` command. [DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3)
- Paper claims DA3 beats VGGT by 35.7% in pose accuracy and 23.6% in geometric accuracy on its benchmark. [DA3 arXiv 2511.10647](https://arxiv.org/html/2511.10647v1)
- No successor "Depth Anything 4" or 2026 ByteDance DA release was found in search. [search: ICLR 2026 DA3 proceedings](https://proceedings.iclr.cc/paper_files/paper/2026/hash/e4cd50120b6d7e8daff1749d6bbaa889-Abstract-Conference.html)
- A 2026 Jetson AGX Orin benchmark (DA V2/3, Depth Pro, MoGe-2, Metric3D v2, UniDepth V2 and others) found DA3 had the lowest error among monocular models at native input, and no monocular model improved with resolution. (Seen via search snippet only, not fetched.) [ResearchGate: Which Depth Estimator for Jetson AGX Orin?](https://www.researchgate.net/publication/416430538_Which_Depth_Estimator_for_Jetson_AGX_Orin_A_2026_Benchmark_of_Monocular_and_Stereo_Methods)

**Depth Anything V2 (2024): superseded but still the small/fast baseline**

- Apple's Core ML build of DA2-small: 24.8M params, 49.8 MB FP16 / 99.2 MB FP32, Apache-2.0. [apple/coreml-depth-anything-v2-small](https://huggingface.co/apple/coreml-depth-anything-v2-small/raw/main/README.md)
- DA2 metric fine-tunes exist (Hypersim indoor, VKITTI outdoor). [HF DA2 Metric Hypersim](https://huggingface.co/depth-anything/Depth-Anything-V2-Metric-Hypersim-Base)
- (Unverified this session: DA2 Base/Large weight licenses were not re-checked; see Gaps.)

**Video Depth Anything (ByteDance, CVPR 2025 highlight)**

- Relative: Small 28.4M (Apache-2.0), Base 113.1M (CC-BY-NC-4.0), Large 381.8M (CC-BY-NC-4.0). Metric Small/Base/Large (trained on Virtual KITTI + IRS), weights license not stated on the README. Code Apache-2.0. [Video-Depth-Anything GitHub](https://github.com/DepthAnything/Video-Depth-Anything)
- Temporal attention gives consistency over "arbitrarily long videos". Experimental training-free streaming mode caches temporal-attention hidden states and takes one new frame per step, at a cost: ScanNet delta1 drops 0.926 (offline) to 0.836 (streaming). Streaming added for metric models 2025-09-12. [Video-Depth-Anything GitHub](https://github.com/DepthAnything/Video-Depth-Anything)
- A100 latency, 1x32x518x518 clip: Small 9.1 ms FP32 / 7.5 ms FP16; Large 67 / 14 ms. No ONNX/Core ML/MPS notes. [Video-Depth-Anything GitHub](https://github.com/DepthAnything/Video-Depth-Anything)

**Apple Depth Pro (v1, Oct 2024)**

- Metric depth plus single-image focal length estimation (`focallength_px`), no intrinsics needed; 2.25 MP depth map in 0.3 s "on a standard GPU". [apple/ml-depth-pro](https://github.com/apple/ml-depth-pro)
- README says code and weights are both released under the repo LICENSE. That LICENSE is a custom Apple license granting a "personal, non-exclusive license ... to use, reproduce, modify and redistribute", with no non-commercial clause (BSD-style). [ml-depth-pro LICENSE](https://raw.githubusercontent.com/apple/ml-depth-pro/main/LICENSE); [apple/ml-depth-pro](https://github.com/apple/ml-depth-pro)
- On everyday-scene benchmarks it is now the weakest metric model tested: 44.0% failure rate without intrinsics, 31.4% with. [arXiv 2611.20518](https://arxiv.org/html/2611.20518)

**Apple Depth Pro 2 (Nov 2026): new, strong, but non-commercial and macOS 15+**

- "Sharp and Temporally Consistent Metric Monocular Depth", arXiv 2611.26603. DepthPro2-S is 24.3M params, outputs meters; a separate 23.5M focal estimator (apple/DepthPro2-focal) handles inputs without known focal. Processes clips (benchmarked 32 frames per call); mechanism not described on the card. [apple/DepthPro2-S](https://huggingface.co/apple/DepthPro2-S)
- S throughput on NVIDIA B200 bf16: VGA 347 fps, 720p 143.9 fps, 1080p 44.8 fps. [apple/DepthPro2-S](https://huggingface.co/apple/DepthPro2-S)
- Weights: Apple Machine Learning Research Model license, research use only (non-commercial). Code at github.com/apple-aiml-research/ml-depth-pro-2. [apple/DepthPro2-S](https://huggingface.co/apple/DepthPro2-S)
- Official Core ML packages with a 4-frame temporal window: S 51 MB, B 188 MB, L 891 MB, H+ 1.6 GB, plus FOV model 91 MB (896x512). Input sizes 640x360 to 1280x720 (default 854x480). S needs ~1.5 GB at 854x480. Requires Apple silicon and macOS 15 or later; Swift sample uses `.cpuAndGPU`. [apple/DepthPro2-coreml](https://huggingface.co/apple/DepthPro2-coreml)

**MoGe family (Microsoft)**

- MoGe-1 ViT-L 314M (relative/affine point map). MoGe-2: ViT-L 326M, ViT-L-normal 331M, ViT-B-normal 104M, ViT-S-normal 35M, all metric scale, `-normal` variants also predict normals. Outputs point map, depth, intrinsics, mask; estimates FoV if unknown, accepts `--fov_x`. [microsoft/MoGe](https://github.com/microsoft/MoGe)
- MoGe-3 released 2026-08-18 ("Fine-Detail Monocular Geometry Estimation with Self-Guided Sparse Volumetric Refinement", arXiv 2607.17967): ViT-g 1.25B and ViT-L 370M, metric, normals, intrinsics, 3 refinement steps by default. Single-image only. "macOS is not supported" (depends on FlexGEMM/Triton); CUDA 13 pinned. [microsoft/MoGe](https://github.com/microsoft/MoGe)
- Code MIT (DINOv2 parts Apache-2.0); README states no license for the weights. Has docs/onnx.md for ONNX export (variants covered not stated). [microsoft/MoGe](https://github.com/microsoft/MoGe)

**Independent metric-depth benchmark (Nov 2026)**

- "What the Averages Hide" (Jiang et al., arXiv 2611.20518, 16 Nov 2026) evaluated 11 architectures on 7 everyday-scene benchmarks (4,406 images). Failure rate (metric delta1 < 0.5), without K / with GT K: MoGe-3 23.8% / 7.7%; MoGe-2 20.5% / 8.1%; DA3METRIC n/a / 9.0%; MetricAnything-PointMap 11.2% / 9.0%; FoundationGeo 15.4% / 9.7%; UniK3D 15.0% / 9.8%; MetricAnything-DepthMap n/a / 10.8%; UniDepthV2 21.6% / 14.4%; DepthVLM n/a / 20.4%; Metric3D-v2 n/a / 23.1%; Depth Pro 44.0% / 31.4%. [arXiv 2611.20518 HTML](https://arxiv.org/html/2611.20518)
- With GT intrinsics MoGe-2 has the best mean metric delta1 (0.877), MoGe-3/MetricAnything-PointMap/UniK3D within 0.005; differences among the top are within bootstrap intervals. Without intrinsics MetricAnything-PointMap leads (0.857). [arXiv 2611.20518 HTML](https://arxiv.org/html/2611.20518)
- 78.8% of failures keep intact structure and 98.3% stop failing after scale correction: scale, not shape, is the main error. Ground-truth intrinsics mainly affect scale. Adding objects to a scene reduces scale error for most models. [arXiv 2611.20518](https://arxiv.org/abs/2611.20518)

**MetricAnything (Li Auto, Jan 2026)**

- arXiv 2601.22054, "Scaling Metric Depth Pretraining", open-sourced via project page. No license found. [arXiv 2601.22054](https://arxiv.org/abs/2601.22054)

**UniDepth V2 (Feb 2025)**

- ViT-S/B/L; predicts metric depth, point cloud and intrinsics from RGB alone; accepts known pinhole or Fisheye624 camera. Lists "ONNX support". License: "Creatives Common BY-NC 4.0" (non-commercial). [lpiccinelli-eth/UniDepth](https://github.com/lpiccinelli-eth/UniDepth)

**Metric3D v2 (TPAMI 2024)**

- v2-S/L/giant2 (DINOv2-reg ViT + RAFT decoder), metric depth + normals. Needs focal; in-the-wild mode guesses among 9 default focal settings, and the README says wrong focal causes distorted point clouds. Code BSD-2-Clause; weights license not stated, commercial use requires contacting authors. Pre-exported dynamic-shape ONNX for v2-S/L/g. [YvanYin/Metric3D](https://github.com/YvanYin/Metric3D)
- Superseded on everyday scenes (23.1% failure rate even with GT intrinsics). [arXiv 2611.20518 HTML](https://arxiv.org/html/2611.20518)

**Prompt Depth Anything (CVPR 2025)**

- Takes RGB plus a low-res metric depth prompt (e.g. 192x256 ARKit LiDAR) and outputs high-res metric depth. Large 340M, Small 25.1M, Small-Transparent 25.1M. Code Apache-2.0, weights license not stated. PromptDA++ paper listed, code "to be released". [DepthAnything/PromptDA](https://github.com/DepthAnything/PromptDA)

**Distill Any Depth (Feb 2025)**

- DA2 architecture distilled from multiple teachers: Small 24.8M, Base 97.5M, Large 335.3M. Relative depth only. Code MIT; weight license not stated. Available as a transformers `depth-estimation` pipeline (`xingyang1/Distill-Any-Depth-Large-hf`). [Distill-Any-Depth GitHub](https://github.com/Westlake-AGI-Lab/Distill-Any-Depth)

**DepthCrafter (Tencent) and diffusion depth**

- DepthCrafter: video depth via a diffusion prior; ~26 GB GPU memory and ~2.1 fps on A100 at 1024x576 (v1.0.1: 465.84 ms/frame). Custom Tencent license; business licensing requires contacting the author. Successor GeometryCrafter (video to point cloud) announced 2025-04-05. [Tencent/DepthCrafter](https://github.com/Tencent/DepthCrafter)
- Marigold: Stable Diffusion 2-based; v1-1 uses 1 step x 10-member ensemble for benchmarks (v1-0 used 50 steps). Code Apache-2.0, models RAIL++-M. In diffusers since v0.28.0. [prs-eth/Marigold](https://github.com/prs-eth/Marigold)

**Other 2026 items**

- Ultralytics YOLO26 added native monocular depth (July 2026), claimed up to 20.3x faster than DA2 Base; accuracy vs DA3 not claimed. (Search snippet only.) [Ultralytics blog](https://www.ultralytics.com/blog/ultralytics-yolo26-now-supports-monocular-depth-estimation)
- Several 2026 papers (Focusable MDE 2605.11756, OpenDepth 2610.17610, ARDepth 2607.12433, FlowMoDE 2610.41190) use DA3 as a baseline; not verified whether any beats it. [search results](https://arxiv.org/pdf/2610.17610)

### Inferences

- For MONOCLE's purposes the metric question is a scale problem, not a shape problem. A relative model (DA3/DA2) plus one external scale reference (a known-size target, or camera focal + a physical measure) may give better printed dimensions than trusting any monocular metric model, given best-case 7.7% failure even with GT intrinsics on indoor scenes.
- Since metric models do much better with known intrinsics, calibrating the webcam once (checkerboard) and feeding K to MoGe-2 or DA3METRIC is likely worth more than switching model.
- Diffusion depth (Marigold, DepthCrafter) is too slow and too memory-heavy for an M1 16 GB live tool and is superseded on accuracy by feed-forward ViT models; not worth pursuing.
- Depth Pro 2 is the most attractive model on paper for this exact use (small, metric, focal-aware, temporally consistent, Apple Core ML), but its research-only license and macOS 15 floor both rule it out for MONOCLE on macOS 12.7.4. Worth watching for a license change.

### Gaps

- No weight license stated for MoGe-2/3, PromptDA, Distill Any Depth, VDA metric models, MetricAnything; README-only checks. HF model card license fields for these were not fetched.
- DA2 Base/Large weight licenses were not re-verified from the model cards (commonly reported as CC-BY-NC; DA2-small is Apache-2.0 per Apple's Core ML card).
- Licenses and details for UniK3D, FoundationGeo, DepthVLM not researched.
- No full benchmark found comparing relative-depth edge sharpness or temporal consistency across DA3, VDA, Depth Pro 2 on the same data.
- Whether any 2026 paper (OpenDepth, FlowMoDE, ARDepth) beats DA3 with released, permissively licensed weights is unverified.

## Which have ONNX, Core ML, or MLX ports, and which run in the browser on WebGPU

### Takeaway

DA2 and DA3 (small/base/large) have onnx-community ONNX builds and run in transformers.js on WebGPU; Depth Pro and Metric3D v2 are also supported architectures in transformers.js. Apple ships official Core ML builds of DA2-small and Depth Pro 2. MLX coverage is thin and community-only. MoGe, UniDepth V2 and Metric3D v2 have first-party ONNX export paths for Python onnxruntime.

### Cited Findings

- onnx-community on HF has: depth-anything-v2-small/base/large (and -ONNX duplicates), depth-anything-v3-small/base/large, DepthPro-ONNX, sapiens-depth-0.3b/0.6b. No MoGe or video depth models. [HF search onnx-community depth](https://huggingface.co/models?search=onnx-community%20depth)
- onnx-community/depth-anything-v3-small is Apache-2.0 but has an empty README: no listing of which outputs (depth, confidence, rays/intrinsics) are exported or dtypes. [onnx-community/depth-anything-v3-small](https://huggingface.co/onnx-community/depth-anything-v3-small)
- transformers.js supports `depth-estimation` with Depth Anything, Depth Pro, DPT, GLPN, Metric3D and Metric3Dv2 architectures; `device: 'webgpu'` enables WebGPU; dtypes fp32 (WebGPU default), fp16, q8 (WASM default), q4. [transformers.js docs](https://huggingface.co/docs/transformers.js/index)
- Apple Core ML: apple/coreml-depth-anything-v2-small (Apache-2.0, F16 49.8 MB / F32 99.2 MB). [apple/coreml-depth-anything-v2-small](https://huggingface.co/apple/coreml-depth-anything-v2-small/raw/main/README.md); apple/DepthPro2-coreml (research-only, macOS 15+). [apple/DepthPro2-coreml](https://huggingface.co/apple/DepthPro2-coreml)
- Community Core ML: Depth Pro 512x512 conversion and a 1024 6-bit palettized Depth Pro conversion; Depth-Anything-3 "CoreAI" community builds. [aarondevstack/DepthPro-512x512-coreml](https://huggingface.co/aarondevstack/DepthPro-512x512-coreml/blob/main/README.md); [mickeyvanolst/depthpro-coreml](https://huggingface.co/mickeyvanolst/depthpro-coreml); [coreai-community/Depth-Anything-3-CoreAI](https://huggingface.co/coreai-community/Depth-Anything-3-CoreAI)
- MLX (community): DA3Mono-LARGE-MLX (card lists CC-BY-NC-4.0), DepthPro-mlx, lingbot-depth-mlx. No mlx-community DA2 port confirmed. [Jup33QE/DA3Mono-LARGE-MLX](https://huggingface.co/Jup33QE/DA3Mono-LARGE-MLX); [ntoan199/DepthPro-mlx](https://huggingface.co/ntoan199/DepthPro-mlx); [WT-MM/lingbot-depth-mlx](https://huggingface.co/WT-MM/lingbot-depth-mlx)
- License conflict: the DA3Mono-LARGE-MLX card says CC-BY-NC-4.0, while the official DA3 repo lists DA3MONO-LARGE as Apache 2.0. [Jup33QE/DA3Mono-LARGE-MLX](https://huggingface.co/Jup33QE/DA3Mono-LARGE-MLX); contradicted by [DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3)
- ONNX for Python: MoGe has docs/onnx.md [microsoft/MoGe](https://github.com/microsoft/MoGe); UniDepth V2 lists ONNX support [UniDepth](https://github.com/lpiccinelli-eth/UniDepth); Metric3D v2 has pre-exported dynamic-shape ONNX for S/L/g [Metric3D](https://github.com/YvanYin/Metric3D). Video Depth Anything and DA3 repos mention no ONNX/Core ML/MPS. [VDA](https://github.com/DepthAnything/Video-Depth-Anything); [DA3](https://github.com/ByteDance-Seed/Depth-Anything-3)

### Inferences

- MONOCLE can swap DA2-small for onnx-community/depth-anything-v3-small (or -base) in the renderer with little code change, but someone must inspect the ONNX graph outputs to see whether DA3's ray/camera head is exported or only depth.
- Core ML compiled for macOS 15 (Depth Pro 2) will not load on macOS 12. DA2-small Core ML lists macOS 15 in its latency table; whether the package itself loads on macOS 12 is unverified.
- Version mismatch risk on macOS 12 (see the project's existing onnxruntime minos-14 regression) applies to any onnxruntime upgrade needed for DA3 ONNX opsets.

### Gaps

- Not verified whether onnx-community DA3 graphs use opsets supported by the onnxruntime version pinned for macOS 12.
- MoGe-2 ONNX in the browser not tested/documented; no transformers.js support for MoGe found.
- No Core ML port of Video Depth Anything found.

## Published or community latency on Apple Silicon (M1/M2)

### Takeaway

Hard numbers are scarce. The only first-party M-series figure is Apple's DA2-small Core ML at ~33 ms on M1 Max (Neural Engine). Depth Pro v1 Core ML community figures run from under 1 s (512 px, M2/M3) to ~4.8 s (1024 px). Everything else needs local measurement.

### Cited Findings

- DA2-small Core ML F16: 32.80 ms on MacBook Pro M1 Max (macOS 15, Neural Engine), 24.58 ms on M3 Max, 31.10 ms iPhone 12 Pro Max, 33.90 ms iPhone 15 Pro Max. Eval resolution 518x396. [apple/coreml-depth-anything-v2-small](https://huggingface.co/apple/coreml-depth-anything-v2-small/raw/main/README.md)
- Depth Pro 512x512 Core ML: self-reported under 1.0 s per frame on M2/M3. [aarondevstack/DepthPro-512x512-coreml](https://huggingface.co/aarondevstack/DepthPro-512x512-coreml/blob/main/README.md)
- Depth Pro 1024 Core ML (6-bit palettized): ~4.8 s median per frame fp16 on unspecified fanless M-series, 0.15% median deviation from PyTorch. [mickeyvanolst/depthpro-coreml](https://huggingface.co/mickeyvanolst/depthpro-coreml)
- Depth Pro 2 Core ML: memory only (S ~1.5 GB at 854x480, ~5 GB at 1280x720); no per-device latency. [apple/DepthPro2-coreml](https://huggingface.co/apple/DepthPro2-coreml)
- Core ML inference can be delayed when other frameworks/processes submit ANE work concurrently, e.g. a live camera pipeline. [Apple Developer Forums 817111](https://developer.apple.com/forums/thread/817111)

### Inferences

- Plain M1 (8-core GPU, 16-core ANE) should be in the same ballpark as M1 Max for ANE-bound DA2-small (ANE is the same 16-core design), so ~30-40 ms is plausible on Core ML, but MONOCLE uses onnxruntime, not Core ML; onnxruntime CPU/CoreML-EP and WebGPU numbers will differ.
- 0.35B-param models (DA3METRIC-LARGE, MoGe-2 ViT-L) are likely multiple hundreds of ms per frame on M1 under PyTorch MPS; fine for capture-time fusion, not for live preview.

### Gaps

- No published M1 numbers for DA3 (any size), MoGe-2, Video Depth Anything, UniDepth V2 or Metric3D v2 on MPS, onnxruntime, or WebGPU.
- No published transformers.js WebGPU depth latency on M1 found.

## Which model is best for (a) live preview, (b) multi-frame fusion, (c) metric scale

### Takeaway

(a) Live preview: keep a ~25M-param model (DA2-small or DA3-SMALL ONNX on WebGPU). (b) Multi-frame fusion: Video Depth Anything Small (Apache-2.0, temporal attention) or DA3-BASE multi-view mode; DA3-Streaming for long sequences. (c) Metric scale: MoGe-2 (ViT-S/B normal variants) or DA3METRIC-LARGE with calibrated intrinsics, plus an independent scale check, because even the best monocular metric models fail on scale ~8% of the time with known K.

### Cited Findings

- DA2-small runs ~33 ms on M1 Max ANE via Core ML. [apple/coreml-depth-anything-v2-small](https://huggingface.co/apple/coreml-depth-anything-v2-small/raw/main/README.md)
- DA3-SMALL (0.08B) and DA3-BASE (0.12B) are Apache 2.0 and estimate pose/intrinsics; DA3-SMALL is on onnx-community. [DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3); [onnx-community/depth-anything-v3-small](https://huggingface.co/onnx-community/depth-anything-v3-small)
- Video Depth Anything Small (28.4M, Apache-2.0) gives temporally consistent depth; streaming mode loses accuracy versus offline (0.926 to 0.836 delta1 on ScanNet). [VDA GitHub](https://github.com/DepthAnything/Video-Depth-Anything)
- DA3 main models do multi-view depth with pose, and DA3-Streaming handles long video. [DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3)
- With GT intrinsics: MoGe-2 8.1%, MoGe-3 7.7%, DA3METRIC 9.0% failure; without K MetricAnything-PointMap is best (11.2%). Scale correction removes 98.3% of failures. [arXiv 2611.20518 HTML](https://arxiv.org/html/2611.20518)
- MoGe-2 has small metric variants (ViT-S 35M, ViT-B 104M), MIT code; MoGe-3 does not run on macOS. [microsoft/MoGe](https://github.com/microsoft/MoGe)
- DA3METRIC-LARGE converts to meters only with a focal length: `focal * net_output / 300`. [DA3 GitHub](https://github.com/ByteDance-Seed/Depth-Anything-3)
- Depth Pro 2 would cover (a)-(c) in one model but is research-only and macOS 15+. [apple/DepthPro2-S](https://huggingface.co/apple/DepthPro2-S); [apple/DepthPro2-coreml](https://huggingface.co/apple/DepthPro2-coreml)

### Inferences

- Recommended stack for MONOCLE on macOS 12.7.4: DA3-SMALL ONNX (or keep DA2-small) in the renderer for preview; DA3-BASE (Apache) in Python for capture-time multi-view depth and pose; MoGe-2 ViT-B/S or DA3METRIC-LARGE with a one-time webcam intrinsics calibration to get scale; then verify or override scale with a known-size reference before mesh export, since printed-size accuracy is the user-visible failure.
- Avoid for shipping: anything CC-BY-NC (DA3-LARGE/GIANT/NESTED, VDA Base and Large, likely DA2 Base/Large pending a card check, UniDepth V2), Depth Pro 2 (AMLR), DepthCrafter (Tencent custom), MoGe-3 (no macOS).
- Video Depth Anything Small is the only permissive, temporally consistent model found that is small enough for M1; its relative output still needs per-sequence scale alignment before fusion.

### Gaps

- No direct measurement of temporal flicker for DA3-SMALL vs VDA-Small on webcam video.
- Edge sharpness comparisons (boundary F1) across these specific candidates were not gathered.
- Weight licenses for MoGe-2 and the VDA metric models need confirming from HF model cards before shipping.
