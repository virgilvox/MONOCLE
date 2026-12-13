# Getting the best reconstruction from unposed multi-view DA3-BASE on a 16 GB M1 (December 2026)

Research date 2026-12-12. This builds on `docs/research/notes/da3-correct-usage.md` (inference() API, output conventions, benchmark fusion settings) and `docs/research/notes/Scan quality upgrades and DA3 tools/da3_full_capability.md` (model family, Space settings, pose conditioning, metric scale, DA3-Streaming defaults, Apple ports, failure modes). Facts already sourced there are referenced, not re-derived. Nothing was run on the GPU, MPS or CPU for this note; installed package source in `sidecar/.venv` (depth_anything_3 0.1.1, pycolmap 3.11.1, open3d 0.19.0, torch 2.4.1) was read, and one sub-second `import pycolmap` listed its API.

Shorthand:

- `ISSUE n` = https://github.com/ByteDance-Seed/Depth-Anything-3/issues/n
- `PKG` = installed `sidecar/.venv/lib/python3.12/site-packages/depth_anything_3/` (same code as upstream `src/depth_anything_3/` at https://github.com/ByteDance-Seed/Depth-Anything-3/tree/main/src/depth_anything_3)
- `FULLCAP` = `docs/research/notes/Scan quality upgrades and DA3 tools/da3_full_capability.md`; `USAGE` = `docs/research/notes/da3-correct-usage.md`
- `LOCAL` = MONOCLE measurements of 2026-12-12 given in the task brief and the project memory (DA3-BASE, MPS, 16 views one pass, about 20 s; TUM fr3 teddy cameras median 2.4 degrees; depth 20.9 mm median after one global scale, 76 percent within 5 percent; true poses passed in 14.6 mm with no fit, 12.3 mm with one scale; Middlebury temple/dino unposed: 20 degrees and focal 45 percent short).
- "[inferred]" marks my reasoning, not a source statement. "[snippet]" marks a figure seen only in a search summary.

Baseline for judging every refinement below: on TUM teddy, perfect poses moved DA3-BASE depth from 20.9 mm to 12.3 to 14.6 mm (`LOCAL`). That gap of roughly 6 to 9 mm is the ceiling for anything that only fixes cameras; beyond it, gains must come from depth itself (filtering, per-view correction, fusion). [inferred]

---

## 1. Inference settings and their measured effect

### Takeaway

For DA3-BASE there are almost no published per-setting measurements: the ray-versus-camera-head table is for Giant, `ref_view_strategy` has none, and nothing measures `process_res` above 504 for multi-view. The strongest measured levers are view count and view spread: DA3-Base loses pose and geometry accuracy going from medium to dense inputs on SpatialBench (AUC@30 0.562 to 0.436, ATE 3.9 to 26.4), and choosing frames for angular spread beat choosing sharp frames about threefold in a 2026 room study. On the M1 the practical frame is 504 px on the long side, 4:3, about 16 spread views per pass in fp32. fp16 (not bf16, which needs macOS 14) is the only route to more views per pass, and it is unmeasured for DA3 on MPS.

### Cited Findings

**process_res and process_res_method**

- Patch size is 14, so every processed side is a multiple of 14; `process_res=1600` on a 1600x900 image returns 1596x896 depth, and DA3 also rescales the user's K to that size. [ISSUE 43](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/43); [ISSUE 22](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/22)
- Training resolutions top out at 896x504 (504x504 base, plus 504x378, 504x336, 504x280, 336x504, 896x504, 756x504, 672x504), and views per training sample were drawn uniformly from 2 to 18 at 504x504. `USAGE` section 1 and `FULLCAP` section 2, citing [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- The only "go higher" advice found is anecdotal and monocular: a user recommends `use_ray_pose=True` and "bump `process_res=1024` a little ... for more quality (beware memory usage!)", with no numbers. [ISSUE 71](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/71)
- Negative reports at high resolution: "spiky artifacts along object boundaries" with DA3MONO-LARGE at `process_res` 1536 (ISSUE 279), and layered, misaligned depth when tiling 4000x3000 inputs (ISSUE 205). `FULLCAP` section 10
- `upper_bound_resize` (default) scales the long side to `process_res`; `lower_bound_resize` scales the short side (the Space's "high_res"); `*_crop` variants center-crop to multiples of 14. A 640x480 webcam frame maps to exactly 504x378 under the default. `USAGE` section 1, reading [input_processor.py](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/utils/io/input_processor.py)
- A 120 degree FOV 640x360 video "clearly" improved when centre-cropped to 4:3 (ISSUE 254); a 2026 challenge entry found DA3 "self-estimates its focal length and, on a 111° rectified image, gets it 1.6 to 2.5x wrong, shearing rotation into translation", and widening the virtual focal 1.8x (about 72 degrees FOV) "cut real-clip ATE by 18 %". [ISSUE 254](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/254); [CLiMB26-jmees README](https://github.com/JmeesInc/CLiMB26-jmees)
- MONOCLE's own budget: "On a 16 GB M1 under the MPS cap ... 16 views at 504 px fit and 24 do not"; a failed pass retries on half the views down to 4. [`sidecar/monocle_sidecar/models/depth/da3_budget.py`](../../../../sidecar/monocle_sidecar/models/depth/da3_budget.py)

**use_ray_pose versus the camera head**

- Giant only (README FAQ, AUC@3): ray head beats camera head on HiRoom 84.4 vs 80.3, ETH3D 52.6 vs 48.4, ScanNet++ 89.4 vs 85.0, 7Scenes 29.5 vs 28.5, and loses slightly on DTU 93.9 vs 94.1. No BASE row exists. `USAGE` section 4, citing the [README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/README.md)
- The DualDPT head is "an always-on auxiliary head": every forward pass computes the `ray` and `ray_conf` maps. The camera-head path then deletes them ("Remove ray information as it's not needed for pose estimation"), and the ray path solves poses from them with a confidence-weighted RANSAC homography and also estimates the principal point, which the camera head fixes at the image centre. [PKG `model/dualdpt.py`, `model/da3.py` `_process_camera_estimation` / `_process_ray_pose_estimation`, `utils/ray_utils.py`](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/model/da3.py)
- All any-view checkpoints, BASE included, lack the LayerNorm weights for ray levels 1 to 3, so those load at default values; the published ray AUCs were nonetheless produced with these files. `FULLCAP` section 1
- Paper ablation (ViT-L, no camera token): depth plus ray roughly doubles AUC3 over depth plus camera head; the camera head exists for speed. `USAGE` section 4

**ref_view_strategy**

- Official doc: `saddle_balanced` (default) for unknown input, `middle` for video ("maximum overlap with all other frames"), `saddle_sim_range` for wide-baseline multi-view, `first` for pre-sorted input. It gives no measurements and states "Different reference view will leads to different reconstruction results." You cannot name a reference view except by sorting it first and using `first`. [ref_view_strategy.md](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/docs/funcs/ref_view_strategy.md)
- Code: `saddle_balanced` normalises the per-view class tokens and picks the view closest to the median on three metrics (mean cosine similarity to other views, token norm, token variance); `saddle_sim_range` picks the view with the widest similarity range. Selection runs only for 3 or more views and only when no camera token is given. [PKG `model/reference_view_selector.py`](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/model/reference_view_selector.py)
- The paper's numbers used `first`, and the benchmark still does (`EVAL_REF_VIEW_STRATEGY = "first"`). [PKG `utils/constants.py`](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/utils/constants.py)
- View order is itself a source of variance that 2026 work exploits: ReVar3R measures uncertainty by re-running frozen models under "random view re-ordering and photometric jitter" (9 passes) (VGGT, π³, MASt3R; DA3 not evaluated), and Free Geometry's teacher is "a consensus of 16 frozen passes over all 32 frames, including reference-shifted orders". [ReVar3R arXiv 2610.07883](https://arxiv.org/html/2610.07883v1); [Free Geometry arXiv 2604.14048](https://arxiv.org/html/2604.14048)

**fp16 or bf16 on MPS**

- `api.py` picks `torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16` for autocast; the camera encoder and every head run with autocast disabled (fp32). [PKG `api.py` line 126, `model/da3.py` lines 127 and 139](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/api.py)
- MONOCLE's four MPS patches make `is_bf16_supported` return False and turn autocast into a no-op on MPS, so the backbone currently runs fp32. Project memory `da3-mps-macos12` (verified 2026-12-08)
- bf16 on MPS requires macOS 14 or later. [Hugging Face Transformers, Apple silicon](https://huggingface.co/docs/transformers/main/perf_train_special)
- Precision cost data points: a DA3-BASE 4-view ONNX export in fp16 matches PyTorch within 1.1e-03 (fp32 within 6.0e-06) [HF Heliosoph/da3-base-4view-onnx](https://huggingface.co/Heliosoph/da3-base-4view-onnx); maintainer: fp16 forward "will save a significant amount of GPU memory, though it may introduce a small amount of quantization loss" [ISSUE 159](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/159); for VGGT, bf16 (heads' MLP excepted) "cuts peak GPU memory by up to 74%" with no noticeable accuracy loss (2025) [VGGT-X arXiv 2509.25191](https://arxiv.org/html/2509.25191v2)

**Views per pass and the quality curve**

- SpatialBench (2026), DA3-Base across regimes: sparse AbsRel 0.159 / AUC@30 0.566; medium 0.142 / 0.562 / ATE 3.865 / F 0.515; dense 0.166 / 0.436 / ATE 26.35 / F 0.399. DA3-Small falls the same way (medium F 0.432, dense 0.325). Large and Giant run out of memory on dense input. Regime frame counts are not stated clearly in the text. [SpatialBench arXiv 2605.27367v2](https://arxiv.org/html/2605.27367v2)
- "Simply increasing the number of views without sufficient viewpoint diversity can even degrade performance" (VGGT, abstract only). [Diversity-aware View Partitioning arXiv 2607.01885](https://arxiv.org/abs/2607.01885)
- Large batches (10 to 128) add noise and shift the depth distribution with NESTED (ISSUE 133); 350 frames in one pass gave a consistent cloud where 7 batches of 50 did not (ISSUE 54). `FULLCAP` sections 2 and 8
- VGGT's memory curve for scale (H100, FlashAttention-3, 336x518, 2025): 10 frames 3.63 GB, 20 frames 5.58 GB, 50 frames 11.41 GB, 100 frames 21.15 GB. [VGGT arXiv 2503.11651](https://arxiv.org/html/2503.11651)
- Local: orbit-mug 12 views BASE 18 s, all rotations within 3.2 degrees; TUM teddy 16 views about 20 s, median 2.4 degrees. `LOCAL`; project memory `da3-mps-macos12`

**View selection: sharpness, coverage, baseline**

- "Sharper Frames, Worse Rooms" (MapAnything, nine phone room videos, 16 frames): relative dimension error uniform temporal 0.063, random 0.114, top-K Laplacian sharpness 0.278 (worst of seven; sharp frames covered 0.194 of the angular range and left a 192 degree wedge unseen). Spread's effect (+0.247) was about three times sharpness's (+0.077); spread-low-quality beat clustered-high-quality in 8 of 9 captures. Degenerate reconstructions: spread-high 0 percent, clustered-low 39.5 percent. The spread advantage shrinks as coverage saturates (gap 0.262 at K=8, 0.105 at K=48). Recommended rule: "select for coverage and let sharpness follow". Errors are against the same model's dense reconstruction, not ground truth. [arXiv 2610.15854](https://arxiv.org/html/2610.15854)
- Community DA3 pipelines select the sharpest frame per time window or by `sharpness x (exposure_score + 0.1)` (`FULLCAP` section 2). VGGT-X limits matched pairs to view angles under 30 degrees for its alignment step [VGGT-X](https://arxiv.org/html/2509.25191v2).
- For VGGT, a learned keyframe policy gave TUM-RGBD ATE 0.186 m against 0.233 m for an every-frame sliding window [snippet]. [Keyframe-Based Feed-Forward VO arXiv 2601.16020](https://arxiv.org/html/2601.16020v1)

### Inferences

- **Default config for the webcam path:** 640x480 input, `process_res=504`, `upper_bound_resize` (exact 504x378, no crop), landscape, 4:3. Going to 672 raises tokens per view from 972 (36x27) to 1728 (48x36), so 16 views at 672 cost about as much as 28 at 504, which already fails on 16 GB; the realistic trade is about 9 views at 672 versus 16 at 504. With no published gain for higher resolution and a measured loss from fewer views, stay at 504.
- **Ray versus camera head is a free A/B:** the ray map is computed on every pass, so both pose sets can be decoded from one forward by calling `_process_ray_pose_estimation` on a copy of the head output before the camera path deletes it. Use the camera head as the default (the measured 2.4 degrees) and keep the ray poses as a cross-check and a fallback candidate. Whether the ray head beats the camera head on BASE has to be measured on TUM teddy before switching.
- **Reference view:** for an ordered orbit, `middle` matches the doc's video advice. Prefer passing the views sorted so the chosen reference is a sharp, central frame, then `first`. Running two or three passes with different reference views and comparing cameras gives an instability score (section 6). Each pass costs about 20 s.
- **fp16:** casting only the backbone to fp16 on MPS (heads and camera encoder stay fp32, as upstream autocast intends) should cut activation memory roughly in half and lift the cap from 16 views toward 24 to 32. It is unmeasured on MPS under torch 2.4.1, and the int-pow and SDPA patches would need checking in half precision. Verify on teddy (median degrees and mm) against fp32 before shipping.
- **Selection:** pick views by angular coverage first (evenly spaced in estimated yaw around the object), then take the sharpest frame inside each angular bin. That keeps the community blur advice without the clustering failure.

### Gaps

- No measurement of DA3-BASE (or any DA3) multi-view accuracy versus `process_res` above 504.
- No measurement of BASE ray head versus camera head, and no published numbers for any `ref_view_strategy`.
- No fp16 accuracy or memory measurement for DA3 on MPS; no bf16 path on macOS 12.
- No DA3-specific views-per-pass curve at object scale; SpatialBench regime frame counts were not readable in the fetched text.

---

## 2. More views than one pass holds: chunking, alignment and loop closure within 16 GB

### Takeaway

The measured recipe is overlapping chunks (overlap about half the chunk), Sim(3) alignment of the overlap frames' point maps with confidence weights and Huber IRLS, then a small Sim(3) loop-closure solve. In VGGT-Long's ablation, removing loop closure raised ATE from 8.67 to 58.69 m and dropping confidence weighting or IRLS raised it to 11.28 and 12.29 m. DA3-Streaming implements the same thing but defaults to the 6.8 GB NESTED model with 120/60 chunks, which does not fit. Its alignment and loop code is model-agnostic, so BASE at 16 views per pass with 8 overlap fits the same 16 GB as one pass. On SpatialBench, chunked DA3-Streaming beats full-context DA3 on trajectory but a single scale per chunk leaves ghosting at close range, and MASt3R-SLAM and VGGT-SLAM are CUDA-bound with non-commercial weights.

### Cited Findings

**DA3-Streaming (official)**

- Defaults: chunk 120, overlap 60, loop chunk 20, dense IRLS Sim(3) alignment (delta 0.1, 5 iterations), `ref_view_strategy: saddle_balanced`, save threshold `mean(conf) x 0.75`, SALAD loop retrieval at 336x336 with similarity 0.85 and top-5, Sim(3) pose graph 30 iterations, weights DA3NESTED-GIANT-LARGE-1.1. Peak VRAM on TUM 504x378 with that model: chunk 120 28.3 GB, 60 21.2 GB, 30 18.7 GB. It takes no input poses. `FULLCAP` section 6, citing [base_config.yaml](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/configs/base_config.yaml) and the [DA3-Streaming README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md)
- Maintainer: chunks larger than 60 with overlap half the chunk (ISSUE 185). TUM fr1 teddy ATE 0.126 m for DA3-Streaming vs 0.045 m DROID and 0.114 m MASt3R-SLAM. `FULLCAP` section 6
- SpatialBench (2026): medium regime ATE DA3-Streaming 0.563 vs full-context DA3-Giant 1.161 and DA3-Base 3.865; dense regime DA3-Streaming AUC@30 0.546 / ATE 8.575 / F 0.516 vs DA3-Base full context 0.436 / 26.35 / 0.399. VGGT-Long dense ATE 8.467, Pi3-Long 4.021, VGGT-SLAM 9.069, MASt3R-SLAM 25.7. The backbone used inside DA3-Streaming for this table is not stated in the fetched text. [SpatialBench arXiv 2605.27367v2](https://arxiv.org/html/2605.27367v2)
- Known limit: on close-range wide-FOV indoor video, "a single Sim(3) per chunk pair cannot fix spatially varying error", and appending full chunks including overlap frames doubles surfaces (open). [ISSUE 254](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/254)

**VGGT-Long (2025), the method DA3-Streaming follows**

- Chunks of size L with overlap O "set to half of the chunk size"; points with confidence below 0.1 x the chunk median are dropped; the rest are weighted by confidence inside Huber IRLS, each step solved by weighted Umeyama; loops found by a DINOv2-based place-recognition descriptor with a minimum frame gap and NMS; a "loop-centric chunk" re-runs the model on frames around both loop ends; global LM over chunk Sim(3) poses converges "within 3 iterations on average". [VGGT-Long arXiv 2507.16443v2](https://arxiv.org/html/2507.16443v2)
- Ablation (KITTI ATE m, Seq 00 / 05): full 8.67 / 8.31; no confidence weight 11.28 / 10.13; no IRLS 12.29 / 10.98; no loop closure 58.69 / 36.01. Runtime per 75-frame chunk: model 2.6 to 2.8 s, alignment 0.27 s, LM 0.4 to 1.3 ms per iteration in C++. [VGGT-Long](https://arxiv.org/html/2507.16443v2)
- VGGT-Long++ (2026) adds long-range scale constraints from "jointly reconstructed keyframe chunks", "layer-wise depth adjustments and chunk-wise affine transformations" and online adaptation; abstract reports average ATE 10.55 m KITTI, 1.41 m Oxford Spires, 3.59 m VBR, with no baselines on the abstract page. [arXiv 2611.41137](https://arxiv.org/abs/2611.41137)

**Short windows with DA3 in 2026 practice**

- A DA3 endoscopy challenge entry (NESTED, CC BY-NC) runs 14-frame windows with 8 overlap at 448 px in fp16 and chains them "in closed form" ("rotation-first SE(3) chaining with scale ≡ 1"; "no bundle adjustment, no loop closure"). It reports: "The error is inter-window scale inconsistency, not drift", "BA, pose graphs and loop closure do nothing", and sub-map span is "the right lever". It also trains a rank-8 LoRA (2.95M parameters) self-supervised so that two overlapping windows agree on shared-view poses and depths. Rank 2, ATE 3.669 mm. [CLiMB26-jmees](https://github.com/JmeesInc/CLiMB26-jmees)
- Naive chaining with one shared frame ("overlap of 1") gave "multiple instances of same static object like a ghosted artifact"; the commenter recommends VGGT-Long/Pi-Long stitching. [ISSUE 64](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/64)
- ScaRF-SLAM (2026) feeds SLAM keyframe poses to DA3 in 6-keyframe submaps with one overlap frame and solves per-frame and per-submap scale. `FULLCAP` section 3
- Other 2026 DA3 SLAM systems seen only in search summaries: DASH-SLAM puts DA3 metric depth into a shared-keyframe pose graph with a loop-closure thread [snippet] [arXiv 2611.10239](https://arxiv.org/html/2611.10239v1); UniSim-SLAM enforces tie and scale constraints between overlapping submaps on Sim(3) [snippet] [arXiv 2608.01706](https://arxiv.org/pdf/2608.01706).
- Diversity-aware partitioning (2026, VGGT, abstract only) groups views into "diversity-aware balanced chunks" by graph partitioning over visual dissimilarity and spatial dispersion, instead of consecutive chunks. [arXiv 2607.01885](https://arxiv.org/abs/2607.01885)

**What runs on the M1**

- MASt3R-SLAM, VGGT-SLAM, ViPE and similar learned SLAM systems are CUDA-bound and use non-commercial weights; MLX ports need macOS 14. `feedforward_models_and_depth_anchoring.md` Q-hardware section and `FULLCAP` section 6
- The mlx-swift-da3 port keeps SALAD in a separate GPL-3.0 package (macOS 14+). `FULLCAP` section 6

### Inferences

- **Chunk plan for BASE on 16 GB:** chunks of 16 views with 8 overlap; each pass is a normal 16-view pass, so peak memory is unchanged, and alignment runs in numpy on CPU in well under a second. 48 orbit frames means 5 passes, about 100 s on MPS.
- **Anchor frames instead of a chain:** an object orbit is short. Put the same 4 sharp, evenly spaced anchor frames into every pass (4 anchors plus 12 new frames). Every chunk is then aligned to the same anchors directly, with no accumulated chain error. This is the VGGT-Long++ "jointly reconstructed keyframe" idea in its simplest form and also covers the CLiMB finding that inter-window scale, not drift, is the main error. Untested.
- **Loop closure on an orbit:** the last chunk overlaps the first, so one extra "loop chunk" (the last 8 plus the first 8 frames) gives a loop Sim(3). With 4 to 8 chunk nodes, the pose graph is a few-variable least-squares solve in scipy; SALAD retrieval is unnecessary when the orbit order is known.
- **Fuse each surface once:** drop overlap frames from all but one chunk when building the point set, or let a TSDF average them, to avoid the doubled surfaces of ISSUE 254.
- **Residual non-rigid error:** where the overlap residual after Sim(3) stays above a few millimetres, fit a per-view scale and shift as well (section 3), as VGGT-Long++ does with chunk-wise affine corrections.

### Gaps

- No published DA3-Streaming or VGGT-Long numbers for BASE, for object-centric orbits, or for Apple hardware.
- No measurement of anchor-frame chunking against chained chunking.
- SpatialBench's per-regime frame counts and the DA3-Streaming backbone used in its table were not readable in the fetched text.

---

## 3. Refining DA3's own poses and depth after inference, with no depth sensor

### Takeaway

Feature-track bundle adjustment initialised from feed-forward cameras is the best-measured refinement: VGGT plus BA raised IMC AUC@3 from 39.2 to 66.4 and CO3D AUC@30 from 88.2 to 91.8 (2025), and an epipolar-only alignment got most of the BA gain in minutes rather than hours on hundreds of views. A 2026 benchmark finds feed-forward initialisation plus classical refinement the best speed and accuracy trade-off, while DA3 alone reached 47 percent of ETH3D views within 1 degree and 5 cm against 77 percent for full COLMAP. On the M1 under macOS 12, the parts exist: pycolmap 3.11.1 (installed; the last release with a macOS 11 arm64 wheel) has `bundle_adjustment`, `triangulate_points` and `estimate_sim3d_robust`. LightGlue (Apache) with ALIKED (BSD-3) or DISK (Apache) runs in PyTorch. VGGT's own BA script brings SuperPoint, whose licence is restrictive. Test-time adaptation (Free Geometry, Self-Geometry) also improves DA3 poses, but it needs backpropagation through the model, which is far outside the one-minute budget here. After BA, a second DA3 pass with the refined poses passed in, plus per-view scale against triangulated points, targets the depth error that pose fixes alone cannot reach.

### Cited Findings

**Bundle adjustment from feed-forward initialisation**

- VGGT (CVPR 2025): Table 1 RealEstate10K AUC@30 85.3 to 93.5 and CO3Dv2 88.2 to 91.8 with BA, runtime about 0.2 s to 1.8 s; Table 10 IMC AUC@3/5/10 39.23/52.74/71.26 to 66.37/75.16/84.91. The predicted point maps give "a good initialization for BA", which "eliminates the need for triangulation and iterative refinement in BA as done by VGGSfM". [VGGT arXiv 2503.11651](https://arxiv.org/html/2503.11651)
- VGGT's BA recipe (`demo_colmap.py --use_ba`): VGGT at 518x518; images reloaded at 1024 for tracking with K rescaled; VGGSfM tracker via `predict_tracks` with `keypoint_extractor="aliked+sp"`, `max_query_pts` 4096, `query_frame_num` 8 (README: consider setting it to the total number of images), `fine_tracking` on; tracks kept where visibility > `vis_thresh` 0.2; reconstruction built with `max_reproj_error` 8.0, `camera_type` SIMPLE_PINHOLE, optional `shared_camera`; then `pycolmap.bundle_adjustment` with default `BundleAdjustmentOptions` (no iterative BA, no distortion yet). The non-BA path keeps depth points with `conf >= 5.0`, capped at 100k. [demo_colmap.py](https://github.com/facebookresearch/vggt/blob/main/demo_colmap.py); [VGGT README](https://github.com/facebookresearch/vggt)
- VGGT-X (2025), MipNeRF360 (RRE / RTE degrees / AUC@30): VGGT 1.094 / 1.759 / 0.951; plus VGGSfM-style BA 0.640 / 0.392 / 0.994 at 157 min and 24.26 GB; plus epipolar global alignment 0.652 / 0.643 / 0.988 at 1.78 min. The alignment uses XFeat matches (VGGT's tracking head was "less reliable"), optimises K, R and t only (not depth), uses a histogram-weighted epipolar loss, adaptive learning rate from the median epipolar error, 300 iterations, up to 4096 matches per pair, pairs under 30 degrees. CO3Dv2: 3.035 / 4.659 / 0.841 to 2.002 / 2.811 / 0.906. [VGGT-X arXiv 2509.25191v2](https://arxiv.org/html/2509.25191v2)
- 2026 NVS pose benchmark (ETH3D, percent of views within 1 degree and 5 cm / 5 degrees and 10 cm): VGGT 10.80 / 44.32, π3 22.38 / 62.36, DA3 47.22 / 78.40, VGGT-Ω 55.46 / 84.63, MASt3R-SfM 31.40 / 54.45, COLMAP (8192 features) 77.39 / 83.07 at 87.5 s. Refinement matches each image to its nearest 50 views under 60 degrees from the feed-forward poses, then bundle-adjusts poses, intrinsics and points; abstract: this "leads to the best efficiency-effectiveness trade-off". [arXiv 2603.20428](https://arxiv.org/html/2603.20428); code [jhacsonmeza/sfm-benchmark-nvs](https://github.com/jhacsonmeza/sfm-benchmark-nvs)

**Tooling on macOS 12**

- Installed pycolmap 3.11.1 exposes `bundle_adjustment`, `BundleAdjustmentOptions` (`refine_focal_length`, `refine_principal_point`, `refine_extra_params`, `refine_extrinsics`, `loss_function_type`), `PosePriorBundleAdjustmentOptions`, `triangulate_points`, `estimate_sim3d_robust`, `estimate_ba_covariance`, `extract_features` and the `match_*` family. [installed pycolmap API, listed 2026-12-12]
- pycolmap wheels on PyPI: 3.11.1 has macosx_11_0_arm64; 3.12.6, 3.13.0, 4.0.x and 4.2.1 ship only macosx_14_0_arm64. [PyPI pycolmap](https://pypi.org/project/pycolmap/#files)
- COLMAP 4.0.0 (2026-03-14) "Added ALIKED (N16Rot/N32) feature extraction through ONNX" and "LightGlue ONNX feature matching for SIFT and ALIKED", and integrated GLOMAP as a global mapper; 4.1.0 added the Caspar GPU BA backend (CUDA). [COLMAP changelog](https://colmap.github.io/changelog.html)
- LightGlue: code and weights Apache-2.0; DISK Apache-2.0; ALIKED BSD-3-Clause; SuperPoint "follows a different, restrictive license". Speed settings: `max_num_keypoints=1024`, `depth_confidence=0.9`, `width_confidence=0.95` for speed; CPU (i7 10700K) about 20 FPS at 512 keypoints. The README covers CUDA and CPU only. [LightGlue README](https://github.com/cvg/LightGlue)

**Test-time adaptation and post-training (2026)**

- Free Geometry: self-distillation with only normalisation layers updated (about 0.29M parameters for DA3-Giant), 20 fp16 AdamW steps, students of 16 frames against a 32-frame consensus teacher. DA3-Giant AUC@3: DTU 85.9 to 91.1, ETH3D 58.8 to 63.1, ScanNet++ 21.9 to 31.8, 7-Scenes 13.6 to 13.6; mean AUC@3 +14.9 percent, Rel. L2 -13.0 percent. Cost: 125 s and 17.4 GB per 32-frame scene on a 96 GB RTX PRO 6000, versus 0.8 s and 10.0 GB frozen. Gains shrink when the model is already self-consistent. [Free Geometry arXiv 2604.14048](https://arxiv.org/html/2604.14048); [code](https://github.com/yuhangdai427/Free-Geometry)
- Self-Geometry: LoRA test-time adaptation with multi-view and epipolar consistency losses on 2D correspondences, evaluated on VGGT, π³ and DA3 Giant, Large, Base and Small; the abstract claims average gains on 7Scenes, ETH3D, ScanNet++ and HiRoom with no numbers on the abstract page. [arXiv 2608.10708](https://arxiv.org/abs/2608.10708)
- Refin3R propagates SfM points over feed-forward point maps (abstract; no numbers, no code link found). [arXiv 2611.23051](https://arxiv.org/abs/2611.23051)

**Per-view scale and depth correction**

- ScaRF-SLAM optimises a per-frame DA3 depth scale from LightGlue matches with poses fixed, plus per-submap scale over a sliding window; no isolated ablation of that step was found. `FULLCAP` section 3, citing [arXiv 2606.00307](https://arxiv.org/html/2606.00307)
- With true poses passed in, DA3-BASE depth on teddy went from 20.9 mm (unposed, one scale) to 14.6 mm with no fit. `LOCAL`
- Intrinsics alone are ignored by DA3; the camera token is built only when extrinsics are given. `USAGE` sections 1 and 8

### Inferences

- **Two-pass refinement (recommended pipeline):**
  1. Run DA3 unposed and keep its cameras, depth and confidence.
  2. Extract ALIKED or DISK keypoints at the 640x480 source resolution and match with LightGlue. Restrict pairs to orbit neighbours within about 30 to 60 degrees, using DA3's poses as VGGT-X and the 2026 benchmark do.
  3. Seed 3D points from DA3 depth at the keypoints and build a pycolmap reconstruction with the webcam's calibrated K fixed (`refine_focal_length=False`, `refine_principal_point=False`) and a Cauchy or Huber loss. Run `bundle_adjustment` with `max_reproj_error` around 4 to 8 px.
  4. Feed the refined w2c poses plus the calibrated K back into DA3 as extrinsics and intrinsics for a pose-conditioned second pass. This is the only way DA3 will use the known K, and on teddy, conditioning on good poses was worth about 6 mm.
     Total cost is about 2 x 20 s of DA3 plus seconds of matching and BA on CPU.
- **Gain to expect:** cameras at 2.4 degrees median are already in VGGT's post-BA class, so BA's value on good captures is the last few tenths of a degree and fixing focal error. It matters more on hard captures (black background, narrow lens), where DA3's focal error is the main failure, and fixing K in BA directly addresses it. The depth ceiling from perfect poses is 12 to 15 mm on teddy (`LOCAL`).
- **Licence hygiene:** do not copy VGGT's `aliked+sp` default; SuperPoint is restrictive. The VGGSfM tracker's licence was not checked. LightGlue with ALIKED or DISK keeps everything Apache or BSD.
- **Per-view scale after BA:** BA triangulates points in DA3's frame. A per-view median of (triangulated depth / DA3 depth) at those keypoints gives one scale per view. Use scale only; the monocular notes found that affine fits add variance. This is the ScaRF step without GTSAM and is testable offline on saved outputs without the GPU.
- **Test-time adaptation** needs backpropagation through BASE on MPS. Free Geometry's DA3-Giant cost (17.4 GB, 2 min on a 96 GB card) suggests BASE might fit, but that would break the one-heavy-job rule and the one-minute budget. Revisit only if BA plus a pose-conditioned second pass is not enough.

### Gaps

- No published BA-on-DA3 numbers, and no BA gain measured on object orbits for any feed-forward model; VGGT's numbers are on scenes and CO3D.
- ALIKED's deformable convolution on MPS under torch 2.4.1 was not checked; CPU is the safe assumption.
- No isolated measurement of per-view scale correction on multi-view DA3 depth.

---

## 4. Fusing DA3 output

### Takeaway

DA3's own exports only cut by confidence percentile: GLB at the 40th percentile, the Space at the 10th, with no depth-edge filter. Its benchmark TSDF uses no confidence at all, with voxel 7.8 mm and truncation about 5 voxels for rooms. In the installed 0.1.1 benchmark, multi-view geometric consistency fusion (0.2 mm, 4 views counting the reference, averaged) is used only in posed DTU mode; unposed DTU is plain back-projection. For webcam objects at 0.5 to 1 m, the pixel footprint at 504x378 is about 1 to 2 mm, but unposed DA3-BASE depth error is about 20 mm. So the voxel should follow the footprint and the truncation should follow the error, and outliers are best removed before integration with confidence, depth-edge and cross-view consistency tests.

### Cited Findings

- GLB export: threshold `clamp(1.05, p40, p90)` of pooled confidence, so in practice the 40th percentile; optional black/white background filters write conf = 1; no depth-edge or normal filtering; random cap at 1M points; points re-expressed in camera 0 with glTF axes. Space default cut 10 percent. `USAGE` section 3; `FULLCAP` section 2
- Benchmark TSDF: depth upsampled with nearest neighbour to original resolution, K scaled per axis, Open3D `ScalableTSDFVolume`, `depth_scale=1.0`, no confidence filtering. HiRoom and 7Scenes voxel `4.0/512` m with `sdf_trunc` 0.04 m (ratio 5.1); ETH3D voxel 0.039 m with trunc 0.2 m (5.1); ScanNet++ voxel 0.02 m with trunc 0.15 m (7.5) and max depth 5 m. [PKG `utils/constants.py`](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/utils/constants.py); `USAGE` section 3
- Installed DTU benchmark code: `recon_posed` calls `_fuse_consistent_points`. Every view, the reference included, is reprojected into the reference. A pixel is kept when at least `DTU_NUM_CONSIST = 4` views (the reference counts as one, at distance 0) lie within `DTU_DIST_THRESH = 0.2` (mm in DTU units) in 3D, and the kept points are averaged. `recon_unposed` does "Simple unfiltered back-projection per frame" of mask-zeroed depth after a RANSAC Umeyama scale. [PKG `bench/datasets/dtu.py` `fuse3d`, `_fuse_consistent_points`](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/bench/datasets/dtu.py) (this corrects `USAGE` section 3, which implied consistency fusion for both modes)
- Streaming and chunked systems keep points above 0.75 x mean confidence for saving and evaluation (DA3-Streaming `conf_threshold_coef` 0.75; VGGT-Long evaluation). `FULLCAP` section 6; [VGGT-Long](https://arxiv.org/html/2507.16443v2)
- Community filters: depth-edge test where a pixel "whose depth differs from its neighbor by more than 8% sits on an occlusion boundary", voxel dedupe at 1/420 of scene radius, confidence percentile (on-device-3d-scanner); `--conf-percentile` raised to 55 "to drop noisy geometry" and `--voxel 0.005` for fine detail (phone-video-3d-recon). `FULLCAP` section 9
- ScaRF-SLAM fuses DA3 points by projection with confidence-weighted averaging rather than TSDF. `FULLCAP` section 3
- Built-in confidence of feed-forward models is a weak error predictor under distribution shift (section 6). [ReVar3R](https://arxiv.org/html/2610.07883v1)
- Local: an Open3D TSDF at about half a pixel footprint gave a clean bear from 16 unposed views. `LOCAL`

### Inferences

- **Voxel from footprint:** at 504x378, a 640x480 webcam with fx about 600 px becomes about 470 px, so one depth pixel covers z/470: 1.1 mm at 0.5 m, 1.7 mm at 0.8 m, 3.2 mm at 1.5 m. A voxel of 0.5 to 1 footprint (1 to 2 mm for objects, 3 to 5 mm for a small room at 1.5 to 3 m) matches what worked locally. Finer voxels only add noise, because DA3's depth resolution is 504 px.
- **Truncation from error, not voxels:** the benchmark's 5-voxel rule assumes room-scale voxels where 5 voxels (4 cm) exceed depth noise. With 1.5 mm voxels and about 20 mm unposed error, 5 voxels (7.5 mm) would carve surfaces apart. Set truncation to about 2 to 3 times the expected depth error (40 to 60 mm unposed, 25 to 40 mm after pose refinement), or to a multiple of the footprint, whichever is larger.
- **Pre-fusion filter order (cheap, CPU):**
  1. Per-view confidence cut at the 10th to 40th percentile computed per window, not per view, so bad views lose more.
  2. Depth-edge test at about 8 percent neighbour jump.
  3. Cross-view consistency: keep a pixel if at least 2 other views reproject within a relative tolerance, for example 1 to 2 percent of depth. DTU's 0.2 mm absolute threshold is far below DA3-BASE's error at webcam range.
  4. Zero the rest, then integrate.
     Open3D's TSDF accepts depth only, so confidence enters as this mask, not as a weight.
- **Point fusion versus TSDF:** consistency-averaged points (the DTU path) keep thin parts and do not need a truncation band, but give no watertight surface. TSDF gives a mesh and averages residual misalignment. For MONOCLE, filter first, then TSDF for the mesh. Keep the consistency-filtered point cloud as the preview and as the input for later mesh repair.

### Gaps

- No source measures confidence-weighted versus unweighted TSDF for DA3, or TSDF truncation versus feed-forward depth noise at object scale.
- Whether Open3D 0.19's tensor `VoxelBlockGrid` accepts per-pixel weights was not checked.
- No published object-scale comparison of point fusion against TSDF for DA3.

---

## 5. Scale without a depth sensor

### Takeaway

Unposed DA3-BASE has no metric scale. For objects at 0.3 to 1.5 m, the reliable sources are one known length or a printed marker of known size. Metric poses from a phone are usable too: passed in as extrinsics, `align_to_input_ext_scale=True` fits one Sim(3) scale over all views, with RANSAC from 10 views. DA3METRIC-LARGE (Apache) is unreliable below about 0.5 m: users measured over 100 percent error at 0.25 m, under 10 percent at 0.73 m, and objects 1.7x too large.

### Cited Findings

- `align_to_input_ext_scale=True`: output extrinsics are the input poses and `depth /= scale` from Umeyama on camera centres; RANSAC only with 10 or more views; two views fail. `USAGE` sections 1 and 8
- DA3METRIC-LARGE at close range: ">100%" relative error at 0.25 m and "<10%" at 0.73 m; a 9 x 16.2 cm object reconstructed about 1.7 to 1.8x too large with METRIC and NESTED; maintainer figure about 3 percent at under 2 m for hand tracking. Metric depth = focal x output / 300 with the processed-resolution focal; METRIC is not pose-conditioned. `FULLCAP` section 4, citing [ISSUE 244](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/244), [ISSUE 5](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/5), [ISSUE 104](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/104)
- DA3 metric training data is driving and indoor handheld (including ARKitScenes and ScanNet++), with no tabletop data. `USAGE` section 5
- Single known measurement: `--rescale-height` scales a non-metric reconstruction from "one known measurement (a door, a ceiling)"; the official Space has a two-click metric measuring tool. `FULLCAP` sections 4 and 9
- COLMAP 4.1 can extract gravity pose priors from EXIF orientation tags (useful for "up", not scale); pose-prior BA exists in pycolmap 3.11 (`PosePriorBundleAdjustmentOptions`). [COLMAP changelog](https://colmap.github.io/changelog.html); installed pycolmap API
- ScaRF-SLAM shows metric SLAM poses fed into DA3 give about 2 cm error per 10 m indoors. `FULLCAP` section 3

### Inferences

- **Order of preference for MONOCLE without the Astra:**
  1. Phone import with device poses (ARKit or ARCore) passed as extrinsics plus K; scale comes from the poses over all views.
  2. A printed marker of known size seen in at least two views. The marker's 3D corners can be triangulated in DA3's frame (or in the BA frame from section 3), and the ratio of known edge length to measured edge length is one global scale. Several edges and views give a median.
  3. One user-entered length (two clicks on the preview, as in the Space).
  4. DA3METRIC-LARGE only as a rough first guess above about 0.7 m and only with the processed-resolution focal.
- A marker also gives metric camera poses directly (PnP) for every view where it is visible. Those can go into DA3 as extrinsics, so the marker mat covers both pose and scale. This is the turntable "marker mat" path in software form.
- Scale error from a single length is the relative error of the click: a 2 mm click error on a 100 mm edge is 2 percent. Using a longer reference or a marker edge triangulated across many views shrinks it.

### Gaps

- No benchmark of DA3 metric models at 0.3 to 1.5 m exists; the evidence is two community reports.
- No source measuring ARKit or ARCore pose accuracy for DA3 conditioning, or marker-scale accuracy with DA3, was found in this pass.

---

## 6. Failure modes of unposed DA3, automatic detection, and per-view confidence as a capture coach

### Takeaway

Unposed DA3 fails in predictable ways:

- **Static background with a moving object (turntable):** the background says the camera did not move.
- **Plain or black backgrounds:** pose signal disappears (ISSUE 232; Middlebury locally: 20 degrees off, focal 45 percent short).
- **Very narrow or very wide lenses:** focal estimates go wrong (1.6 to 2.5x on a 111 degree image).
- **Content fixed in image position:** a clamp or counterweight in the same pixels in every frame.
- **Large batches:** add noise.
- **Clustered viewpoints.**

None of these is flagged by DA3 itself, and built-in confidence is a weak error predictor under shift. Usable automatic checks need no ground truth:

- predicted focal against the calibrated webcam K;
- camera-head against ray-head pose agreement from the same pass;
- camera spread across re-ordered passes;
- smoothness and closure of the camera ring;
- cross-view depth consistency (it correlated with error at ρ about 0.53 in a 2026 study);
- BA reprojection residuals;
- angular coverage.

### Cited Findings

- **Backgrounds:**
  - NESTED "degrades significantly on no-background samples (e.x. pure black or white background), which affects camera pose estimation" (open); the maintainer recommends black backgrounds for matted object rigs with known poses. `FULLCAP` section 10, citing [ISSUE 232](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/232), [ISSUE 14](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/14)
  - Local: Middlebury temple/dino (black background, narrow lens) unposed failed with 20 degree errors and focal 45 percent short; DA3 on a real capture gave 2.4 degrees. `LOCAL`; project memory `verify-against-ground-truth`
- **Fixed content and moving objects:** a static counterweight at the same position in every image merged with the object (ISSUE 68); DA3 "doesn't handle moving objects natively" (ISSUE 173). `FULLCAP` section 10
- **Lenses and image shape:** wide FOV mis-estimates focal 1.6 to 2.5x and shears rotation into translation [CLiMB26-jmees](https://github.com/JmeesInc/CLiMB26-jmees). The camera head fixes the principal point at the image centre; users report fx/fy ratios tracking the image aspect (ISSUE 51, ISSUE 179). Portrait images perform worse (ISSUE 14). `USAGE` sections 2 and 6
- **Batch and order effects:** larger batches add noise (ISSUE 133); identical input can give inconsistent output (ISSUE 175); the reference view changes results (official doc). `FULLCAP` section 10; [ref_view_strategy.md](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/docs/funcs/ref_view_strategy.md)
- **Built-in confidence (VGGT, π³, MASt3R; DA3 not evaluated):**
  - It is a "weak" error predictor, "weaker on average under shift". On far-shift KITTI, Spearman with error is +0.48 for built-in confidence against +0.69 for perturbation variance, with AUSE 0.359 vs 0.216. Built-in confidence wins on ETH3D (+0.31 vs +0.13) and on data overlapping training (BlendedMVS).
  - ReVar3R's variance needs about 9 model runs, about 10x latency, and "measures instability, not error".
  - [ReVar3R](https://arxiv.org/html/2610.07883v1)
- **Multi-view consistency as a signal:** MapAnything's multi-view consistency score rose with error (mean Spearman +0.529, positive in 9 of 9 captures); degenerate reconstructions scored 0.710 vs 0.505 for valid ones. A VLM's self-reported confidence did not track error (ρ = +0.039). [arXiv 2610.15854](https://arxiv.org/html/2610.15854)
- **DA3 confidence semantics:** `conf = 1 + exp(x)`, so only percentiles are meaningful; the community scanner notes low confidence on glossy screens and far walls. `USAGE` section 2; `FULLCAP` section 9
- **Coverage:** spread beats sharpness about threefold at 16 views, and degeneracy reaches 39.5 percent for clustered low-quality frames. [arXiv 2610.15854](https://arxiv.org/html/2610.15854)
- **ReVar3R-style re-ordering:** Free Geometry skips student updates where the pose gap to the teacher is below 0.5 degrees, which treats agreement across view subsets as a reliability signal. [Free Geometry](https://arxiv.org/html/2604.14048)

### Inferences

**Cheap automatic checks, in cost order, all [inferred]:**

1. **Focal check (free).** The webcam K is calibrated. Compare DA3's predicted fx (rescaled to 640x480) with it. A ratio outside about 0.85 to 1.15 marks the window as suspect; the Middlebury failure was 45 percent short. Fix by the section 3 BA with K fixed and a pose-conditioned second pass.
2. **Ray versus camera head (free).** Decode both from the same pass (section 1). A median rotation disagreement of several degrees, or one view flipped (the DA3-SMALL orbit-mug view off by 150 degrees is the pattern), flags that view.
3. **Camera ring geometry (free).** For an orbit, camera centres should lie near one circle or ellipse and advance monotonically in angle. A view out of order, a near-zero total translation (turntable with static background), or a gap over about 30 to 45 degrees is a capture-coach message ("move around the object", "mask the base", "fill the gap at the back").
4. **Static background test (free, no model).** If large image regions stay unchanged frame to frame while the object region changes, the scene is a turntable. Switch to known motor poses or masking instead of trusting unposed DA3.
5. **Cross-view depth consistency (CPU, seconds).** The fraction of pixels per view consistent with at least 2 neighbours (section 4). A view far below the window median is misplaced or has bad depth. This is the signal measured to track error.
6. **BA residuals and inlier tracks (CPU, seconds, section 3).** Views with few inlier tracks or high reprojection error after BA are the ones to drop or recapture.
7. **Re-ordered second pass (about 20 s).** Run DA3 again with a different reference view or view order; the per-view camera spread is ReVar3R's instability signal at 2 passes instead of 9.

**Capture coach, per view:**

- sharpness (Laplacian variance) relative to neighbours;
- exposure clipping fraction;
- angular gap to the nearest neighbours;
- DA3 confidence median as a percentile within the window (relative only);
- consistency fraction (check 5);
- the focal flag (check 1).

Coach on coverage first and sharpness second, per the room study. Show per-view source colouring so a misplaced window is visible at once.

### Gaps

- No study measures DA3's own confidence against error, or DA3's instability under re-ordering.
- No threshold values for the checks above are published for DA3. The numbers given are starting points to tune against TUM teddy and the project's own orbits, with poses scored against ground truth.
- Repeated texture (tiles, grids, patterned cloth) was not found as a documented DA3 failure in issues or papers. It is a known risk for the LightGlue and BA step instead (wrong matches), which RANSAC and the reprojection gate are meant to catch.
