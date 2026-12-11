# Feed-forward multi-view 3D models and learned dense SLAM as MONOCLE's webcam scanning engine

Research current to 11 December 2026. "Reported" means the number comes from the paper or repo named. "Inference" means my own reasoning from those numbers. Unless a row says otherwise, numbers come from NVIDIA datacenter or desktop GPUs. They do not transfer to an M1 without a large slowdown. Repo context: MONOCLE runs DA3-BASE on MPS with 16 views at 504 px. Its budget comments say 16 views fit on a 16 GB M1 under the MPS cap and 24 do not (`sidecar/monocle_sidecar/models/depth/da3_budget.py`). Anchored windows disagree by about 1 degree, against 0.6 degrees within one pass (`sidecar/monocle_sidecar/models/depth/da3_windows.py`). Turned-object posing blanks the background to black, `BLANK_GRAY = 0` (`sidecar/monocle_sidecar/tracking/multiview_object.py`).

## Q1. The models and systems: architecture, outputs, online or offline, speed, license

### Takeaway

DA3-BASE and DA3-SMALL are the largest Apache-2.0 any-view DA3 models. On the paper's own benchmarks they trail DA3-LARGE and GIANT by a wide margin, and they also trail VGGT and π³ on the object-centric DTU pose metric. Every strong streaming or SLAM model except LingBot-Map v1 (Apache-2.0) and the VGGT-1B-Commercial checkpoint carries a non-commercial license. That includes CUT3R, StreamVGGT, MASt3R-SLAM, SLAM3R, Spann3R, MUSt3R, Fast3R, π³ weights, VGGT-Ω, LingBot-Map 2.0 and DUSt3R/MASt3R.

### Cited Findings

**Depth Anything 3 (ByteDance Seed; paper, code and models released 14 Nov 2025)**

- Variants, parameters and licenses from the official README. DA3-GIANT-1.1: 1.15B, CC BY-NC 4.0. DA3-LARGE-1.1: 0.35B, CC BY-NC 4.0. DA3-BASE: 0.12B, Apache 2.0. DA3-SMALL: 0.08B, Apache 2.0. DA3METRIC-LARGE: 0.35B, metric depth plus sky segmentation, Apache 2.0, monocular only. DA3MONO-LARGE: 0.35B, monocular, Apache 2.0. DA3NESTED-GIANT-LARGE-1.1: 1.40B, any-view giant plus a metric model, output already in meters, CC BY-NC 4.0. The "-1.1" models were retrained after a training bug fix and the README says to prefer them. BASE and SMALL have no 1.1 version. [DA3 README](https://github.com/ByteDance-Seed/Depth-Anything-3)
- The README describes metric depth for DA3METRIC-LARGE as `focal * net_output / 300` with focal in pixels. [DA3 README](https://github.com/ByteDance-Seed/Depth-Anything-3)
- Releases: `use_ray_pose` and `ref_view_strategy` (reference-view selection) were added 30 Nov 2025. The README says `use_ray_pose` is "generally slightly slower, but more accurate" and defaults to off. DA3-Streaming shipped 11 Dec 2025. [DA3 README](https://github.com/ByteDance-Seed/Depth-Anything-3)
- Architecture: a plain DINOv2-style ViT with input-adaptive cross-view attention and a Dual-DPT head. It outputs per-view depth plus ray maps, with an optional pose from a lightweight camera head. Intrinsics come from the ray map. Base resolution is 504x504, with training aspect ratios such as 504x378 and 504x336. Training samples 2 to 18 views per scene at 504x504, and benchmarks use up to 100 images per scene. [DA3 paper](https://arxiv.org/abs/2511.10647)
- Speed and capacity (paper Table 8). Max images were tested on an 80 GB A100, and FPS was measured on an A100 at 504x336 with 32 images, reported per image. DA3-Giant: 900 to 1000 images, 37.6 FPS. DA3-Large: 1500 to 1600 images, 78.37 FPS. DA3-Base: 2100 to 2200 images, 126.5 FPS. DA3-Small: 4000 to 4100 images, 160.5 FPS. VGGT: 400 to 500 images, 34.1 FPS. [DA3 paper](https://arxiv.org/abs/2511.10647)
- Pose accuracy, AUC@3 / AUC@30 (paper Table 2). DTU, object-centric: DA3-Giant 94.1/99.4, DA3-Large 70.2/96.7, DA3-Base 60.1/95.9, DA3-Small 30.6/91.2, VGGT 79.2/99.8, π³ 62.5/94.9, MapAnything 6.5/72.7. 7Scenes: Giant 28.5/86.8, Base 20.1/82.9, VGGT 23.9/85.0. ETH3D: Giant 48.4/91.2, Base 15.1/74.6, VGGT 26.3/80.8. HiRoom: Giant 80.3/95.9, Base 19.0/83.2. [DA3 paper](https://arxiv.org/abs/2511.10647)
- DTU Chamfer distance in mm, without / with given pose (Table 3): DA3-Giant 1.85/1.85, DA3-Large 2.08/1.23, DA3-Base 2.87/2.36, DA3-Small 5.83/2.49, VGGT 2.05/1.44, π³ 3.28/1.72, MapAnything 7.91/3.97. With pose conditioning, DA3-Base HiRoom F1 rises from 25.9 to 71.4. [DA3 paper](https://arxiv.org/abs/2511.10647)
- Object-centric data in DA3 training: Co3Dv2 (30,616 scenes), Objaverse, OmniObject and Trellis. DTU was used only for evaluation, with backgrounds removed by RMBG 2.0. The paper describes no streaming mode. [DA3 paper](https://arxiv.org/abs/2511.10647)
- DA3-Streaming, built on VGGT-Long. Frames are chunked (default chunk 120, overlap 60) and chunks are aligned by dense Sim(3). SE(3) and scale+SE(3) are options, with Triton, torch, numba or numpy solvers. Loop closure uses SALAD retrieval. [DA3-Streaming config](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/configs/base_config.yaml)
- DA3-Streaming peak VRAM by chunk size 120/90/60/30 (A100, overlap half the chunk). KITTI at 504x154: 15.9/14.3/12.7/11.5 GB. TUM RGB-D at 504x378: 28.3/25.1/21.2/18.7 GB. Speed was 8.51 FPS on an A100 over 11,373 KITTI frames, against 2.91 for VGGT-Long and 3.15 for Pi-Long. The README itself says "the current pipeline is not an SLAM system". [DA3-Streaming README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md)
- TUM RGB-D average ATE in m (chunk 120, overlap 60, about 500 px width, loop closure on): DA3-Streaming 0.087, Pi-Long 0.094, VGGT-Long 0.110, MASt3R-SLAM uncalibrated 0.060, DROID-SLAM uncalibrated 0.163. [DA3-Streaming README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md)

**VGGT family (Meta / Oxford VGG)**

- VGGT (CVPR 2025 Best Paper) uses alternating frame-wise and global attention and has about 1.2B parameters. It outputs cameras (intrinsics and extrinsics), depth, point maps and tracks. Reported H100 cost per the secondary survey: 2 frames 0.05 s / 2.07 GB, 50 frames 1.04 s / 11.41 GB, 200 frames 8.75 s / 40.63 GB. These were taken from the VGGT paper by the survey and not re-checked against the primary. [Survey page](https://owen-liuyuxuan.github.io/monica-web-collection/vggt/)
- License: the 29 July 2025 license change allows commercial use, excluding military uses, but only for the VGGT-1B-Commercial checkpoint, which is gated behind an automated application form. The original checkpoint stays non-commercial. The README reports the commercial checkpoint at CO3D AUC@30 90.37 against 89.98 for the original. A 15 May 2026 fix removed redundant intermediate tensors, so VGGT "can now run on roughly 2-3x more input frames" in the same memory. [VGGT README](https://github.com/facebookresearch/vggt)
- VGGT-Ω (arXiv 2605.15195, May 2026, CVPR 2026 oral per repo) is a scaled VGGT with register attention, initialized from DINOv3, at up to 10B parameters. The released checkpoint is 1B at 512 px. Peak memory for VGGT-Omega-1B-512 is 6.02 GB at 1 frame, 7.80 GB at 25, 9.66 GB at 50, 13.37 GB at 100 and 20.82 GB at 200. License is the FAIR Noncommercial Research License, with gated checkpoints. [VGGT-Omega README](https://github.com/facebookresearch/vggt-omega); license read from the repo LICENSE file.
- Sintel AUC@3: VGGT-Ω 40.0 (10B) and 35.3 (1B), against DA3 16.2. These are secondary-source numbers. [Digital Sense CVPR 2026 roundup](https://www.digitalsense.ai/blog/best-of-cvpr-2026)
- VGGT-Long (arXiv 2507.16443, July 2025; ICRA 2026) chunks the sequence, aligns overlapping chunks by Sim(3), and runs loop closure with VPR retrieval plus a Sim(3) pose-graph solver (C++ or Python). Since 12 Dec 2025 it also accepts π³ and MapAnything backends ("Pi-Long", "Map-Long"). Since 8 Oct 2025 it offers SE(3) alignment for metric models. It runs on an RTX 4090 (24 GB) and inherits the VGGT License. [VGGT-Long repo](https://github.com/DengKaiCQ/VGGT-Long); [VGGT-Long paper](https://arxiv.org/abs/2507.16443)
- On KITTI 00, VGGT-Long spends 293.14 s on chunk alignment and 52.68 s on loop detection. SwiftVGGT replaces VPR with DINO-token loop detection and cuts these to 23.18 s and 1.19 s. These figures come from a search snippet of the SwiftVGGT paper. [SwiftVGGT](https://arxiv.org/abs/2511.18290)
- VGGT-Long++ (arXiv 2611.41137, 30 Nov 2026) adds scale-wise graph optimization, layer-wise depth and chunk-wise affine corrections, and online adaptation. Average ATE: KITTI 10.55 m, Oxford Spires 1.41 m, VBR 3.59 m. No runtime is given in the abstract. [VGGT-Long++](https://arxiv.org/abs/2611.41137)
- VGGT-SLAM (MIT SPARK; arXiv 2505.12549, May 2025; NeurIPS 2025) builds VGGT submaps and aligns them with 15-DOF SL(4) homographies in a factor graph, because uncalibrated submaps carry a projective ambiguity that Sim(3) cannot fix. Code is BSD-2-Clause, but VGGT weights carry their own license. [VGGT-SLAM paper](https://arxiv.org/abs/2505.12549); [repo](https://github.com/MIT-SPARK/VGGT-SLAM)
- VGGT-SLAM 2.0 (arXiv 2601.19887, 27 Jan 2026) redesigns the factor graph to remove the 15-DOF drift and planar degeneracy, and verifies loop closures with VGGT layer 22 attention. TUM average ATE is 0.041 m, against 0.053 for VGGT-SLAM SL(4) and 0.074 for its Sim(3) variant. On an RTX 3090 with 16-frame submaps it runs at 8.4 FPS, against 7.2 for MASt3R-SLAM and 6.9 for VGGT-SLAM. On a Jetson Thor with 4-frame submaps it runs at 3.5 FPS. Per submap, VGGT inference takes 1248 ms. The backend optimizes poses only, not points. Code was "released upon publication" as of the paper. [VGGT-SLAM 2.0](https://arxiv.org/html/2601.19887)
- StreamVGGT (arXiv 2507.11539, July 2025; ICLR 2026) is a causal VGGT with temporal attention and a cached KV memory, distilled from VGGT. License is CC BY-NC-SA 4.0. [StreamVGGT paper](https://arxiv.org/abs/2507.11539); [repo](https://github.com/wzzheng/StreamVGGT). Its KV cache grows without bound [Evict3R](https://arxiv.org/abs/2509.17650), and it runs out of memory beyond about 150 frames in TTT3R's evaluation [TTT3R](https://arxiv.org/html/2509.26645v4).
- VGG-T³ (NVIDIA; arXiv 2602.23361, 26 Feb 2026; CVPR 2026) compresses the scene's KV into a fixed-size MLP by test-time training, so cost scales linearly with view count. It reconstructs 1k images in 54 s, an 11.6x speed-up over softmax-attention baselines. Hardware and license are not stated in the abstract. [VGG-T³](https://arxiv.org/abs/2602.23361)

**π³ / Pi3X (Shanghai AI Lab and others; arXiv 2507.13347, 17 July 2025; ICLR 2026)**

- π³ is a permutation-equivariant VGGT-style transformer with no reference view. It outputs affine-invariant camera poses and scale-invariant local point maps. On an A800 (KITTI) it has 959M parameters and runs at 57.4 FPS, against VGGT 43.2, Fast3R 65.8, CUT3R 6.98, DUSt3R 1.25 and MASt3R 1.01. Across input orderings on DTU, its Acc standard deviation is 0.003 against VGGT's 0.033. [π³ paper](https://arxiv.org/html/2507.13347)
- Pi3X (28 Dec 2025) adds optional conditioning on poses, intrinsics and depth, plus approximate metric scale. Code is BSD 3-Clause, but the Pi3 and Pi3X weights are CC BY-NC 4.0 and "Strictly Non-Commercial". [Pi3 README](https://github.com/yyfz/Pi3)

**MapAnything (Meta; arXiv 2509.13414, Sept 2025; 3DV 2026)**

- MapAnything is a transformer that takes images plus optional intrinsics, poses and depth, and outputs metric multi-view geometry. It runs at 518 px. Two checkpoints exist: `facebook/map-anything` (CC BY-NC 4.0) and `facebook/map-anything-apache` (Apache 2.0). The memory-efficient mode handles "up to 2000 views on 140 GB". [MapAnything README](https://github.com/facebookresearch/map-anything); [HF card](https://huggingface.co/facebook/map-anything/blob/main/README.md)

**DUSt3R lineage (NAVER Labs Europe)**

- DUSt3R (Dec 2023) and MASt3R (June 2024) are pairwise point-map models that need global alignment for N views. Both are CC BY-NC-SA 4.0. [DUSt3R repo](https://github.com/naver/dust3r); [MASt3R repo](https://github.com/naver/mast3r)
- MASt3R-SfM (arXiv 2409.19152, 27 Sept 2024) uses the MASt3R encoder as a retriever, which takes pair complexity from quadratic to linear, and aligns local reconstructions globally with a "low-memory approach". The authors say it is strongest in small and medium-scale settings. [MASt3R-SfM](https://arxiv.org/abs/2409.19152)
- MUSt3R (arXiv 2503.01661, 3 Mar 2025; CVPR 2025) is a symmetric multi-view DUSt3R with multi-layer memory and both online and offline modes. It is under the NAVER Non-Commercial License. [MUSt3R](https://arxiv.org/abs/2503.01661); license read from the [repo](https://github.com/naver/must3r)
- Spann3R (3DV 2025) is DUSt3R plus a spatial memory and runs at ">>50 FPS" per SLAM3R's table. It is CC BY-NC-SA 4.0. [SLAM3R paper](https://arxiv.org/html/2412.09401v3); [Spann3R repo](https://github.com/HengyiWang/spann3r)
- CUT3R (arXiv 2501.12387, Jan 2025; CVPR 2025) is a recurrent model with a fixed 768-token state. It outputs per-frame camera and world point maps with confidence and a metric-scale pose. It runs at 16.58 FPS on an A100 at 512x144 on KITTI and 17.00 FPS on 7-Scenes/NRGBD. License is CC BY-NC-SA 4.0. [CUT3R paper](https://arxiv.org/html/2501.12387); [repo](https://github.com/CUT3R/CUT3R)
- Fast3R (Meta; CVPR 2025) reconstructs 1000+ images in one forward pass. It runs at 65.8 FPS on an A800 per π³'s table and is under the FAIR Noncommercial Research License. [π³ paper](https://arxiv.org/html/2507.13347); [Fast3R repo](https://github.com/facebookresearch/fast3r)
- SLAM3R (PKU; arXiv 2412.09401; CVPR 2025 Highlight) pairs an I2P network (DUSt3R-derived, 11-frame windows) with an L2W registration network. It predicts point maps with confidence and no explicit poses. It runs at about 25 FPS on 7-Scenes and about 24 on Replica, on one RTX 4090D. License is CC BY-NC-SA 4.0. [SLAM3R paper](https://arxiv.org/html/2412.09401v3); [repo](https://github.com/PKU-VCL-3DV/SLAM3R)

**Newer streaming models (late 2025 to Dec 2026)**

- TTT3R (arXiv 2509.26645, Sept 2025) is a training-free test-time-training update rule for CUT3R's state. The authors report "20 FPS with just 6 GB of GPU memory" on a 48 GB GPU and 2x better global pose than baselines. Its LICENSE says CC BY-NC-SA, inherited from CUT3R. [TTT3R paper](https://arxiv.org/html/2509.26645v4); [repo](https://github.com/Inception3D/TTT3R)
- Point3R (NeurIPS 2025) uses explicit spatial pointer memory and is CC BY-NC-SA 4.0. WinT3R uses a window plus a camera token pool and is "for non-commercial purposes". STream3R (ICLR 2026) is a causal transformer under the S-Lab non-commercial license. Licenses were read from repo LICENSE files. [Point3R](https://github.com/YkiWu/Point3R); [WinT3R](https://github.com/LiZizun/WinT3R); [STream3R](https://github.com/NIRVANALAN/STream3R)
- LingBot-Map (Robbyant; arXiv 2604.14141, repo created 15 Apr 2026; ECCV 2026 best paper candidate per repo) is a DINOv2-L encoder with alternating frame attention and "Geometric Context Attention": anchor frames, a pose-reference window, and a trajectory memory of about 6 tokens per old frame. It outputs per-frame pose, intrinsics, depth and confidence. It runs at 20 FPS on an H800 and 12 FPS on an RTX 4090 at 518x378 (window 64, 8 anchors). Memory is 13.28 GB with the 64-frame window against 36.06 GB for full attention. It was trained with video RoPE on 320 views, and longer runs use keyframe intervals. The repo is Apache-2.0. [LingBot-Map paper](https://arxiv.org/html/2604.14141); [repo](https://github.com/robbyant/lingbot-map)
- LingBot-Map 2.0 ("Reconsolidatable Streaming 3D Reconstruction", code 21 Nov 2026) is CC BY-NC 4.0. It lowers KITTI ATE from 24.07 m (v1) to 17.56 m in online streaming. Map2SLAM (27 Nov 2026, Apache-2.0) wraps frozen LingBot-Map v1 into real-time SLAM, but requires Linux and NVIDIA GPUs with 24 GB+. [LingBot-Map 2.0](https://github.com/Robbyant/lingbot-map-v2); [Map2SLAM](https://github.com/robbyant-research/Map2SLAM)
- D4RT (arXiv 2512.08924; CVPR 2026 Best Paper per the secondary roundup) is a query-based 4D model. It estimates pose at ">200 FPS" on an A100. Code and license were not found. [Digital Sense roundup](https://www.digitalsense.ai/blog/best-of-cvpr-2026)

**Summary table (reported numbers; see bullets for sources)**

| Model                              | Released               | Mode                                           | Outputs                                  | Speed (hardware)                    | License (weights)                         |
| ---------------------------------- | ---------------------- | ---------------------------------------------- | ---------------------------------------- | ----------------------------------- | ----------------------------------------- |
| DA3-BASE / SMALL                   | Nov 2025               | Offline, any-view; streaming via DA3-Streaming | depth, ray map, pose, intrinsics         | 126.5 / 160.5 img/s (A100, 504x336) | Apache-2.0                                |
| DA3-LARGE-1.1 / GIANT-1.1 / NESTED | Nov 2025 to Dec 2025   | Offline                                        | as above (+ metric, GS for nested/giant) | 78.4 / 37.6 img/s (A100)            | CC BY-NC 4.0                              |
| VGGT-1B-Commercial                 | July 2025              | Offline                                        | cams, depth, point map, tracks           | 34.1 img/s (A100, DA3 table)        | VGGT License (commercial OK, no military) |
| VGGT-Ω 1B                          | May 2026               | Offline                                        | point map, depth, conf, cams             | 100 frames in 13.37 GB peak         | FAIR Noncommercial                        |
| π³ / Pi3X                          | July / Dec 2025        | Offline                                        | pose, local point maps, conf             | 57.4 FPS (A800)                     | CC BY-NC 4.0                              |
| MapAnything (apache ckpt)          | Sept 2025              | Offline, multimodal inputs                     | metric depth, pose, intrinsics           | not captured                        | Apache-2.0                                |
| VGGT-Long / Pi-Long / Map-Long     | July / Sept / Dec 2025 | Chunked offline-ish                            | as backbone                              | 2.91 FPS (A100, KITTI)              | follows backbone                          |
| DA3-Streaming                      | Dec 2025               | Chunked near-online                            | depth, conf, intrinsics, pose            | 8.51 FPS (A100)                     | follows DA3 checkpoint                    |
| VGGT-SLAM / 2.0                    | May 2025 / Jan 2026    | Online submaps, loop closure                   | dense point clouds, poses                | 6.9 / 8.4 FPS (RTX 3090)            | BSD-2 code, VGGT weights                  |
| StreamVGGT                         | July 2025              | Online, growing KV                             | as VGGT                                  | OOM past ~150 frames                | CC BY-NC-SA                               |
| CUT3R / TTT3R                      | Jan / Sept 2025        | Online, constant memory                        | point maps, pose, conf                   | 17 FPS (A100) / 20 FPS, 6 GB        | CC BY-NC-SA                               |
| Spann3R                            | Aug 2024               | Online                                         | point maps                               | >50 FPS                             | CC BY-NC-SA                               |
| SLAM3R                             | Dec 2024               | Online, windowed                               | point maps, conf (no poses)              | ~25 FPS (RTX 4090D)                 | CC BY-NC-SA                               |
| MASt3R-SLAM                        | Dec 2024               | Online SLAM, loop closure                      | poses, point maps                        | 15 FPS (RTX 4090)                   | CC BY-NC-SA                               |
| LingBot-Map v1                     | Apr 2026               | Online, near-constant memory                   | pose, intrinsics, depth, conf            | 12 FPS (RTX 4090, 518x378)          | Apache-2.0                                |
| LingBot-Map 2.0                    | Nov 2026               | Online                                         | pose, intrinsics, depth, conf            | not captured                        | CC BY-NC 4.0                              |
| Fast3R                             | Jan 2025               | Offline                                        | point maps                               | 65.8 FPS (A800)                     | FAIR Noncommercial                        |
| MUSt3R                             | Mar 2025               | Online and offline                             | point maps                               | not captured                        | NAVER non-commercial                      |

### Inferences

- For an AGPL app that cannot assume non-commercial use, the permissive pool for any-view geometry is: DA3-BASE, DA3-SMALL, DA3METRIC-LARGE (monocular), VGGT-1B-Commercial (custom license, gated download), MapAnything-apache and LingBot-Map v1. Everything else should be an optional, user-downloaded "research mode" with a clear non-commercial warning, if offered at all. Whether the VGGT License's acceptable-use and redistribution terms are compatible with AGPL distribution needs a lawyer's reading. I did not resolve it.
- On object-centric DTU, VGGT pose (AUC@3 79.2) beats DA3-BASE (60.1) by a wide margin, and DTU Chamfer is 2.05 mm against 2.87 mm. For object scans, VGGT-1B-Commercial is the strongest permissively usable offline model on paper. It costs about 10x DA3-BASE's parameters, which matters on an 8 GB M1.
- DA3 was trained with 2 to 18 views per scene at 504 px. MONOCLE's 16 views at 504 px sits inside the trained regime. Going much beyond 18 views per pass is untested territory for DA3 even when memory allows, which may partly explain why windows over longer captures were not better.
- DA3-Base fits 2100+ images on an 80 GB A100, yet only 16 fit on a 16 GB M1. That gap is far larger than the 5x memory ratio. A plausible cause is that the MPS attention path in torch 2.4.1 materializes full attention matrices across all views. At 504x504 a view is 36x36 = 1296 tokens, so 16 views give about 20.7k tokens. With 12 heads in fp16, a materialized score matrix is about 10 GB, and 24 views would be about 23 GB, which matches "16 fit, 24 do not". This is my arithmetic and has not been measured. If it holds, chunking the global-attention layers over query blocks or heads would make memory near linear in views on MPS.

### Gaps

- No primary-source fps or memory for MapAnything, MUSt3R, or Fast3R at a stated resolution. The VGGT H100 memory numbers came via a secondary survey.
- The DA3-Streaming README does not name which DA3 checkpoint its download script fetches, so its license (Apache or CC BY-NC) is unconfirmed.
- I could not confirm the license of the LingBot-Map v1 weights on the Hugging Face card, beyond the repo's Apache-2.0 statement.
- No code or license was found for VGG-T³, D4RT or VGGT-SLAM 2.0. VGGT-SLAM 2.0 code was promised "upon publication".

## Q2. Which models run online with bounded memory, how they handle drift and loop closure, and benchmark accuracy

### Takeaway

CUT3R, TTT3R, Spann3R and LingBot-Map are online with constant or near-constant memory, but none has loop closure, and CUT3R drifts on long sequences. StreamVGGT is causal, but its memory grows without bound. MASt3R-SLAM, VGGT-SLAM (1.0 and 2.0) and DA3-Streaming/VGGT-Long add retrieval-based loop closure and a pose-graph backend, and they lead on TUM. No streaming system reports results on CO3D, OmniObject3D or any turntable benchmark. DTU, through the offline DA3 and π³ tables, is the only object-scale evidence.

### Cited Findings

- CUT3R keeps a fixed 768-token state, and its authors say it "may eventually drift over very long sequences due to the absence of global alignment". 7-Scenes Acc/Comp/NC: 0.126/0.154/0.727. NRGBD: 0.099/0.076/0.837. Spann3R scores 0.298/0.205/0.650 and 0.416/0.417/0.684 on the same benchmarks. TUM-dynamics ATE: CUT3R 0.046, Spann3R 0.056. ScanNet ATE: 0.099 against 0.096. [CUT3R paper](https://arxiv.org/html/2501.12387)
- TTT3R: "CUT3R ... efficient but drifts on long sequences"; Point3R "hits OOM beyond 700 frames"; VGGT and StreamVGGT run out of memory after about 150 frames. Among the methods TTT3R plotted, CUT3R is the only one with constant memory. TTT3R itself reports 20 FPS and 6 GB. [TTT3R paper](https://arxiv.org/html/2509.26645v4)
- LingBot-Map's table: 7-Scenes F1 LingBot-Map 82.38, Wint3R 78.81, TTT3R 77.25, StreamVGGT 69.44, CUT3R 58.98. 7-Scenes ATE 0.08 m against 0.11 m for the next best. ETH3D F1: 86.80, 77.28, 68.48, 58.11 and 67.63 for the same five. ETH3D ATE is 0.43 m against Wint3R's 0.86 m. TUM was not evaluated. [LingBot-Map paper](https://arxiv.org/html/2604.14141)
- Slot3R (arXiv 2610.12282, Oct 2026) reports 7-Scenes FPS in its own setup: Slot3R 19.2, Point3R 16.8, CUT3R 13.9, TTT3R 13.7, STream3R 5.8. StreamVGGT was OOM at all settings. These figures come from a search snippet, because the PDF was not readable. They also conflict with TTT3R's statement that Point3R is slow. [Slot3R](https://arxiv.org/abs/2610.12282)
- StreamVGGT memory on long 7-Scenes runs: eviction cuts peak memory from 18.63 GB to 9.39 GB with a 0.003 accuracy drop. This comes from a search snippet. [StreamCacheVGGT](https://arxiv.org/abs/2604.15237)
- MASt3R-SLAM (Imperial; arXiv 2412.12392; CVPR 2025) uses MASt3R two-view priors, projective matching, ASMK retrieval loop closure verified by the MASt3R decoder, and a Gauss-Newton Sim(3) backend. It runs at about 15 FPS on an RTX 4090 with an i9-12900K, with images at 512 px longest side and every 2nd frame used. TUM average ATE: 0.030 m calibrated, 0.060 m uncalibrated, against DROID-SLAM 0.038 calibrated and 0.158 uncalibrated with GeoCalib. 7-Scenes ATE: 0.047 m calibrated, 0.066 uncalibrated. EuRoC: 0.041 and 0.164. 7-Scenes reconstruction Acc/Comp/Chamfer: 0.068/0.045/0.056 m uncalibrated. Loop closure improves calibrated TUM ATE from 0.064 m to 0.030 m. The stated limitation is that point maps are "not refined in the global optimisation". [MASt3R-SLAM paper](https://arxiv.org/html/2412.12392v2)
- SLAM3R has no explicit loop closure or bundle adjustment. It relies on a reservoir of registered frames plus top-K retrieval. Its 7-Scenes Acc/Comp is 2.13/2.34 cm, against Spann3R 3.42/2.41 cm. Pose ATE on 7-Scenes is 8.41 cm (derived by PnP), against 5.66 for DROID-SLAM, and the authors admit poses lag dedicated SLAM. [SLAM3R paper](https://arxiv.org/html/2412.09401v3)
- VGGT-SLAM 2.0 TUM average ATE: 0.041 m uncalibrated, against MASt3R-SLAM uncalibrated 0.060 and calibrated 0.030, DROID-SLAM uncalibrated 0.158 and calibrated 0.038, DPV-SLAM++ 0.054, and GO-SLAM 0.035. [VGGT-SLAM 2.0](https://arxiv.org/html/2601.19887)
- DA3-Streaming / Pi-Long / VGGT-Long on TUM: 0.087 / 0.094 / 0.110 m average ATE. [DA3-Streaming README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md)
- VGGT-Long ablation: removing loop closure raises KITTI 00 ATE to 58.69 m. [VGGT-Long paper](https://arxiv.org/html/2507.16443v2)
- Object-level benchmarks: CUT3R used CO3Dv2 only as training data and reports no CO3D evaluation [CUT3R paper](https://arxiv.org/html/2501.12387). π³ evaluates on DTU (object-centric) and Co3Dv2 pose [π³ paper](https://arxiv.org/html/2507.13347). Spann3R v1.01 lists DTU in its results table [Spann3R repo](https://github.com/HengyiWang/spann3r).

### Inferences

- For an orbit around an object, the camera returns to its start, so loop closure matters more than raw streaming speed. Constant-memory recurrent models such as CUT3R and TTT3R have nothing to pull the end of the orbit back to the start. A pose-graph system (MASt3R-SLAM style, or VGGT-Long/DA3-Streaming style Sim(3) chunks with a loop edge) is the right shape for a 360-degree object scan.
- Benchmark results are scene-scale: rooms at metre-level ATE. A 20 cm object at 40 cm distance needs millimetre-level consistency. A 7-Scenes ATE of 4 to 8 cm says little about whether two sides of a mug will close. DTU Chamfer (1 to 3 mm for the best offline models) is the closest proxy, and only offline models report it.

### Gaps

- I found no CO3D, OmniObject3D or turntable results for any streaming or SLAM system (CUT3R, StreamVGGT, MASt3R-SLAM, SLAM3R, Spann3R, LingBot-Map).
- I did not read MASt3R-SLAM's ETH3D numbers, which appear only in a figure.
- The TTT3R tables for 7-Scenes and NRGBD were beyond the fetched portion.

## Q3. Turntable captures: object turns, background stays still

### Takeaway

All of these models assume a static scene. With a still camera and a turning object, the static background argues for a still camera while the object argues for motion, so the background must be removed or suppressed before posing. That is what MONOCLE's blanking does. One caution: there are user reports that DA3 (NESTED-GIANT-LARGE) degrades on pure black or white backgrounds, which MONOCLE uses (black). No paper evaluates these models on turntable captures directly.

### Cited Findings

- A DA3 user summarized in the issue tracker: "it doesn't handle moving objects natively. It assumes a static scene where all geometric changes are caused by camera motion." This is a community answer, not a maintainer's. [DA3 issue #173](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/173)
- "The depth estimation capability of the NESTED-GIANT-LARGE model degrades significantly on no-background samples (e.x. pure black or white background), which affects camera pose estimation". Two other users report the same on white-background object data such as the NeRF Blender scenes. The issue has been open since 4 Mar 2026. [DA3 issue #232](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/232)
- A VGGT maintainer explained that masking the background to white produces low-confidence pixels, which shifts the percentile confidence filter, so the threshold must be raised. He also said the point-map head looked fine, untextured objects are handled "fine", and reflective areas such as glass do poorly. [VGGT issue #110](https://github.com/facebookresearch/vggt/issues/110)
- OnlineSplatter (arXiv 2510.20605, 23 Oct 2025) is pose-free, feed-forward and online, with object-centric 3D Gaussians for freely moving objects. It runs at 256x256 with constant cost and a memory bank capped at 1024x20 entries. Object masks come from XMem, and a background penalty is applied. On HO3D (real hand-held video) it reaches 27.93 PSNR against 22.95 for the best adapted baseline. The authors argue that DUSt3R, Spann3R and VGGT "treat moving objects as outliers" and "rely implicitly on large background surfaces". It outputs Gaussians, not poses or meshes. [OnlineSplatter](https://arxiv.org/html/2510.20605v1)
- Zhi et al. (arXiv 2407.10331, July 2024) use 3D foundation models with a fixed external RGB camera to estimate the shape and pose of a grasped object, then solve a scale and frame alignment problem. [Zhi et al.](https://arxiv.org/abs/2407.10331)
- MGOE (arXiv 2611.37560, Nov 2026) feeds object masks into VGGT to exclude chosen objects. Its authors compare raw or black-box masking with mean-filled masks. This comes from a search snippet. [MGOE](https://arxiv.org/html/2611.37560v1)
- DA3's "pose-conditioned depth" mode exists for SMALL, BASE, LARGE and GIANT. With given poses, DA3-Base DTU Chamfer improves from 2.87 to 2.36 mm, and DA3-Small from 5.83 to 2.49 mm. [DA3 README](https://github.com/ByteDance-Seed/Depth-Anything-3); [DA3 paper](https://arxiv.org/abs/2511.10647)
- Pi3X and MapAnything also accept known poses and intrinsics as inputs. [Pi3 README](https://github.com/yyfz/Pi3); [MapAnything README](https://github.com/facebookresearch/map-anything)

### Inferences

- MONOCLE's `BLANK_GRAY = 0` (black) matches the degraded case in DA3 issue #232. That report is about NESTED-GIANT-LARGE, not BASE, so it is a lead, not proof. Worth an A/B on the turntable fixtures: black, mid-gray, the dataset-mean color, a blurred or desaturated background, and a tight crop around the mask bounding box with a small margin. A crop removes most of the background area instead of painting it.
- Masking after posing is a separate question from masking before posing. One option is to pose on masked images and then predict depth on unmasked images with pose conditioning. That keeps context for depth, avoids black-background artifacts, and keeps the static background from corrupting poses. MONOCLE's `depth_from` option already points this way.
- On a motorized turntable, the platter angle gives the object pose directly: rotation about a fixed axis. This includes the owner's bq Ciclop, but only if the motor angle is logged. The engine then only needs consistent depth, and DA3 pose-conditioned depth on SMALL/BASE (Apache) is the documented way to get it. This removes pose estimation from the hardest case entirely.
- For hand-turned objects with no angle source, the classical ORB-plus-essential tracker on masked features remains the posing step. A feed-forward pass on masked views refines it.

### Gaps

- No published evaluation of DA3, VGGT, π³, CUT3R or MASt3R-SLAM on turntable or in-hand captures, masked or not.
- No source compares background fill choices (black, gray, mean, blur) for DA3-BASE pose accuracy.
- The OnlineSplatter code license was not found in the fetched text.

## Q4. Learned dense SLAM with monocular input

### Takeaway

DROID-SLAM and DPV-SLAM are fast and accurate when calibrated, but DPVO and DPV-SLAM produce only sparse geometry. DROID-SLAM's dense depth is coarse. GLORIE-SLAM produces good meshes but runs at 0.23 FPS. Gaussian-splatting SLAM adds little for mesh output: MonoGS runs under 5 FPS and carries a non-commercial license, Photo-SLAM geometry is reportedly poor for meshing, and SplaTAM needs RGB-D. All of them need CUDA.

### Cited Findings

- From the DPV-SLAM paper, all on an RTX 3090. DPV-SLAM runs at 50/39/30 FPS on EuRoC/KITTI/TUM with 5.0 and 4.0 GB GPU memory (EuRoC and TUM). DPV-SLAM++ runs at the same speeds with 7.0 and 6.0 GB. DPVO runs at 60 FPS on EuRoC with 4 GB. DROID-SLAM runs at 20/17/30 FPS with 20 GB and 8.5 GB. TUM average ATE: DPV-SLAM 0.076, DPV-SLAM++ 0.054, DROID-SLAM 0.038. DPV-SLAM "only provides a sparse 3D reconstruction". DPV-SLAM uses proximity loop closure, and DPV-SLAM++ adds classical loop closure. [DPV-SLAM paper](https://arxiv.org/html/2408.01654)
- DROID-SLAM needs a GPU with at least 11 GB for demos and requires CUDA. It is BSD-3-Clause. DPVO was tested on Ubuntu with CUDA 11/12 and is MIT-licensed. [DROID-SLAM repo](https://github.com/princeton-vl/DROID-SLAM); [DPVO repo](https://github.com/princeton-vl/DPVO)
- GLORIE-SLAM combines DROID-style tracking, a deformable neural point cloud, and a monocular depth prior fitted with scale and shift, plus loop closure and online global BA. On Replica room0 (RTX 3090) it runs at 0.23 FPS with 15.22 GiB. TUM ATE avg-3 is 1.1 cm. Replica reconstruction: Acc 2.96 cm, Comp 3.95 cm. Meshes come from marching cubes, not TSDF. License is Apache-2.0. [GLORIE-SLAM paper](https://arxiv.org/html/2403.19549); [repo](https://github.com/zhangganlin/GlORIE-SLAM)
- On Replica reconstruction, SLAM3R (3.57/2.62 cm) beats DROID-SLAM (5.50/12.29 cm), GO-SLAM (3.81/4.79) and NICER-SLAM (3.65/4.16). DROID-SLAM's poses are still far better: 0.33 cm ATE against SLAM3R's 6.61 cm. [SLAM3R paper](https://arxiv.org/html/2412.09401v3)
- MASt3R-SLAM reconstruction on 7-Scenes: Chamfer 0.066 m calibrated and 0.056 m uncalibrated, against DROID-SLAM 0.077 m. [MASt3R-SLAM paper](https://arxiv.org/html/2412.12392v2)
- Gaussian-splatting SLAM. Facet-SLAM's table puts Photo-SLAM at 23 FPS on a Jetson and does not run MonoGS on a Jetson. It lists MonoGS at 1.5 to 2.5 GB GPU. It also states Photo-SLAM's "map geometry is not accurate for high quality mesh generation". A survey table puts MonoGS under 5 FPS. These are search-snippet level and secondary. [Facet-SLAM](https://arxiv.org/abs/2611.23935)
- SplaTAM's own description is "Dense RGB-D SLAM". It runs at 0.14 FPS with 18.54 GiB in GLORIE-SLAM's table. [SplaTAM repo](https://github.com/spla-tam/SplaTAM); [GLORIE-SLAM paper](https://arxiv.org/html/2403.19549)
- Licenses: MonoGS uses an Imperial College non-commercial software license, Photo-SLAM is GPL-3.0, and SplaTAM is BSD-3-Clause. These were read from repo LICENSE files. [MonoGS](https://github.com/muskie82/MonoGS); [Photo-SLAM](https://github.com/HuajianUP/Photo-SLAM)

### Inferences

- For TSDF fusion, MONOCLE needs per-frame metric-consistent dense depth plus accurate poses. DROID-SLAM gives good poses, but its dense depth is a by-product of low-resolution flow, and it needs 8.5 to 20 GB of CUDA memory. DPVO and DPV-SLAM give poses only. The practical pattern, which GLORIE-SLAM itself follows, is a learned or classical tracker for poses plus a separate dense depth model re-scaled per keyframe. MONOCLE already has this pattern: classical tracker plus DA-V2 with a frozen scale.
- Upgrading the classical tracker to DPVO would mainly improve robustness on low-texture objects, but it requires CUDA and so does not help the M1 target. It could serve as a Windows/Linux NVIDIA-only tracker backend. DPVO's MIT license allows this.
- GS-SLAM output is splats. Getting a mesh needs a further extraction step, and the GS-SLAM methods above are either slow or geometrically weak. They are not a good match for a mesh-first scanner.

### Gaps

- No same-hardware comparison of mesh quality across DROID-SLAM, GLORIE-SLAM, MASt3R-SLAM and MonoGS on an object-scale scene.
- I did not find the primary MonoGS or Photo-SLAM fps tables.

## Q5. Deployment on Apple Silicon (MPS, Core ML, ONNX, MLX, WebGPU)

### Takeaway

No learned streaming or SLAM system has a documented Apple Silicon path. All of them pin CUDA builds or CUDA kernels. For offline models, VGGT has a community MPS port that requires macOS 13+. MapAnything has an MLX port (mlx-spatial), but MLX needs macOS 14+ and the port uses the non-commercial checkpoint. DA3 has monocular-only Core ML and ONNX exports. I found no multi-view DA3 export and no WebGPU port of any multi-view model. I found no published M1/M2/M3 latency for DA3 or VGGT multi-view inference. MONOCLE's own 16-view, 504 px, 16 GB M1 result is the only M1 data point I found.

### Cited Findings

- CUDA dependence:
  - MASt3R-SLAM installs `pytorch-cuda` builds [MASt3R-SLAM repo](https://github.com/rmurai0610/MASt3R-SLAM), and the Rerun reimplementation says "Linux only with an NVIDIA GPU" [rerun-io/mast3r-slam](https://github.com/rerun-io/mast3r-slam).
  - CUT3R and Spann3R compile CUDA RoPE kernels [CUT3R repo](https://github.com/CUT3R/CUT3R); [Spann3R repo](https://github.com/HengyiWang/spann3r). SLAM3R lists those kernels as optional [SLAM3R repo](https://github.com/PKU-VCL-3DV/SLAM3R).
  - LingBot-Map recommends FlashInfer, with a PyTorch SDPA fallback flag [LingBot-Map repo](https://github.com/robbyant/lingbot-map). Map2SLAM requires Linux and NVIDIA GPUs with 24 GB+ [Map2SLAM](https://github.com/robbyant-research/Map2SLAM).
- vggt-mps is an MIT-licensed port of VGGT to PyTorch MPS. It requires macOS 13+ on M1/M2/M3 with 8 GB+ RAM and a 5 GB checkpoint. It adds a covisibility-masked sparse attention patch, but says its sparse-attention memory numbers "are asymptotic ratios, not measured byte counts". [vggt-mps](https://github.com/jmanhype/vggt-mps)
- mlx-spatial 0.0.3 (MIT code, Python 3.13) runs MapAnything on MLX using the `facebook/map-anything` weights, which are CC BY-NC. It also runs HY-WorldMirror 2.0, SAM3D, TRELLIS.2 and others. [mlx-spatial on PyPI](https://pypi.org/project/mlx-spatial/)
- The current MLX docs require macOS 14.0 or later. An older copy said 13.5. [MLX install docs](https://ml-explore.github.io/mlx/build/html/install.html)
- DA3 Core ML. The `mlboydaisuke` Base package at 504x504 is monocular only. It is 173 MB, peaks at about 700 MB RAM, targets iOS 17.0 at minimum, and is Apache-2.0. It warns that changing compute units can trigger "FP16 attention overflow" or crash on the GPU, and gives no latency figures. [DA3-Base Core ML](https://huggingface.co/mlboydaisuke/Depth-Anything-3-Base-CoreML); [DA3-Small Core ML](https://huggingface.co/mlboydaisuke/Depth-Anything-3-Small-CoreML)
- A DA3 issue commenter reports that converting DA3 to Core ML or ExecuTorch failed because of Python dicts and lists inside the network. The same thread describes a community fork with MPS support and streaming sliding windows ("12 frames MPS, 24 CUDA"). [DA3 issue #49](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/49)
- DA3 ONNX. SpatialHub exports Small, Base, Mono-Large and Metric-Large (Apache-2.0). Other community exports are fixed-shape: `ohaiibuzzle` (504x378 Mono-Large and Small with int8) and `zerochocobo` (Small and Base). [SpatialHub DA3 ONNX](https://huggingface.co/SpatialHub/depth-anything-3-onnx); [ohaiibuzzle DA3-ONNX](https://huggingface.co/ohaiibuzzle/DA3-ONNX); [zerochocobo DA3 ONNX](https://huggingface.co/zerochocobo/DepthAnything3_ONNX)
- An ONNX export of VGGT-1B exists with external weight data. It is unverified. [akretz/VGGT-1B-onnx](https://huggingface.co/akretz/VGGT-1B-onnx)
- WebGPU. onnxruntime-web provides a WebGPU execution provider [ORT WebGPU tutorial](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html). A Depth Anything browser port needed FP16 conversion and `clamp` replaced with max/min for onnxruntime-web [DA-2-WebGPU](https://huggingface.co/phiph/DA-2-WebGPU/blob/main/README.md). A TripoSplat WebGPU bundle is 6.47 GB in FP32 [TripoSplat-WebGPU](https://huggingface.co/Yosun/TripoSplat-WebGPU/). I found no browser port of VGGT, DA3 multi-view, CUT3R or any SLAM model.
- MONOCLE's measured limit: 16 views at 504 px fit on a 16 GB M1 under the MPS cap and 24 do not, and other in-process Core ML work shrinks the margin (`sidecar/monocle_sidecar/models/depth/da3_budget.py`).

### Inferences

- macOS 12.7 rules out MLX (14+), vggt-mps as packaged (13+), and probably the iOS 17-targeted DA3 Core ML packages, which likely need macOS 14 for the same ML Program version. That last point is unverified. The paths that exist on 12.7 are PyTorch MPS (as MONOCLE does now) and onnxruntime CoreML/CPU for single-view models.
- Order of magnitude: LingBot-Map runs at 12 FPS on an RTX 4090 at 518x378. An M1 GPU has a small fraction of a 4090's throughput, so a 1B-class streaming transformer would likely run well under 1 FPS on an M1. That is fine for incremental keyframe refinement and not usable for a live preview. This is inference, not a measurement.
- An 8 GB M1 cannot hold VGGT-1B (5 GB checkpoint) plus activations for a useful view count alongside the app. VGGT-class models are realistic on the 16 GB tier only, and probably only after the May 2026 memory fix or with chunked attention.
- WebGPU in the renderer is a reasonable place for single-view depth (DA-V2/DA3-Small monocular at FP16). It is not a place for multi-view models, given multi-GB weights and the Clip/Conv3D operator issues reported in browser ports.

### Gaps

- No published M1/M2/M3 timing for DA3 (any variant) or VGGT multi-view inference was found. vggt-mps publishes no measured numbers.
- Unknown whether the SpatialHub DA3 Base ONNX graph includes multi-view cross-attention and the camera head, or is monocular only.
- Unknown whether torch 2.4.1's MPS SDPA materializes full attention for DA3's cross-view layers. This should be profiled, because it bounds the view count.

## Q6. The best practical design for MONOCLE

### Takeaway

Use three tiers. For the live preview, keep the classical tracker plus single-view depth, because no learned streaming engine runs fast enough on an M1. As the capture progresses, run DA3-BASE incrementally over keyframe windows in the background, anchored on shared views. For the final scan, run one global solve: a Sim(3) pose graph over window anchors with a loop edge, a robust IRLS Sim(3) fit on confidence-weighted dense correspondences, an optional point-to-plane ICP check, then pose-conditioned DA3 depth and TSDF fusion. On turntables with a known angle, skip pose estimation entirely and use pose-conditioned depth. On NVIDIA hardware, offer VGGT-1B-Commercial or LingBot-Map v1 as an upgrade path.

### Cited Findings

- The VGGT-Long / DA3-Streaming alignment recipe chunks with overlap (default 120/60). Alignment is dense Sim(3) on the overlapping frames, with scale by RANSAC or weighted estimation, and SE(3) when the model is metric. Loop closure uses SALAD retrieval plus a Sim(3) pose-graph solve. [DA3-Streaming config](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/configs/base_config.yaml); [VGGT-Long repo](https://github.com/DengKaiCQ/VGGT-Long)
- VGGT-Long's authors note that 6-DoF SE(3) alignment "will be more stable than 7-DoF SIM(3) alignment" under metric-scale models. [VGGT-Long repo](https://github.com/DengKaiCQ/VGGT-Long)
- VGGT-Long++ adds long-range scale-graph constraints from jointly reconstructed keyframe chunks, plus layer-wise depth and chunk-wise affine corrections. These target exactly the cross-chunk inconsistency MONOCLE sees. [VGGT-Long++](https://arxiv.org/abs/2611.41137)
- With unknown intrinsics, submaps differ by a projective transform, which Sim(3) cannot absorb. VGGT-SLAM uses SL(4), and 2.0 constrains it further. [VGGT-SLAM paper](https://arxiv.org/abs/2505.12549); [VGGT-SLAM 2.0](https://arxiv.org/html/2601.19887)
- MASt3R-SLAM's Gauss-Newton Sim(3) backend with retrieval loop closure halves TUM ATE (0.064 to 0.030 m). It does not refine point maps globally, and its authors list that as the reason geometry is "not fully globally consistent". [MASt3R-SLAM paper](https://arxiv.org/html/2412.12392v2)
- MASt3R-SfM builds a sparse scene graph via encoder retrieval, with linear complexity, and globally aligns local reconstructions with low memory. [MASt3R-SfM](https://arxiv.org/abs/2409.19152)
- DA3 options relevant to the final pass: `use_ray_pose` (slower, more accurate) and `ref_view_strategy` (for example "saddle_balanced", the DA3-Streaming default). [DA3 README](https://github.com/ByteDance-Seed/Depth-Anything-3); [DA3-Streaming config](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/configs/base_config.yaml)
- DA3 pose-conditioned depth narrows the BASE vs GIANT gap: DTU Chamfer is 2.36 mm with pose against 2.87 without. [DA3 paper](https://arxiv.org/abs/2511.10647)
- Current MONOCLE behavior: anchored windows, each brought into the first window's frame by a similarity transform from shared anchors (median depth ratio for scale, chordal mean for rotation). Anchoring to the first window instead of chaining neighbours is deliberate, to avoid accumulation (`sidecar/monocle_sidecar/models/depth/da3_windows.py`).

### Inferences

**Recommended use per engine**

| Engine                                                                              | Role in MONOCLE                                                              | Why                                                                                                                       |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Classical tracker (ORB, essential matrix, BA) + DA-V2 single-view depth             | Live preview, all platforms                                                  | Only option that runs in real time on an M1 under macOS 12.7. Already built.                                              |
| DA3-BASE (Apache)                                                                   | Incremental refinement during capture, and the final pass                    | Fits 16 views at 504 px on a 16 GB M1. Trained on 2 to 18 views. Supports pose-conditioned depth.                         |
| DA3-SMALL (Apache)                                                                  | Incremental pass on 8 GB M1s, or a faster background refresh                 | About a quarter of BASE's backbone. Weak unconditioned pose (DTU AUC@3 30.6) but decent with pose given (DTU CD 2.49 mm). |
| DA3 pose-conditioned depth                                                          | Final depth for TSDF once poses are fixed; turntable mode with a known angle | Removes the weakest link (DA3-BASE's own pose) and keeps its depth.                                                       |
| VGGT-1B-Commercial                                                                  | Optional final pass on 16 GB Macs and NVIDIA machines                        | Best permissive object-scale pose on DTU. Gated download. License terms to vet.                                           |
| LingBot-Map v1 (Apache)                                                             | Optional live engine on NVIDIA GPUs only                                     | 12 FPS on an RTX 4090, near-constant memory, Apache. No loop closure, so pair it with a final global pass.                |
| DPVO (MIT)                                                                          | Optional CUDA tracker backend on Windows/Linux                               | 60 FPS, robust, sparse only. Pair it with depth models.                                                                   |
| CUT3R, TTT3R, StreamVGGT, MASt3R-SLAM, SLAM3R, Spann3R, π³, VGGT-Ω, LingBot-Map 2.0 | Benchmarks or an opt-in research mode only                                   | Non-commercial licenses and CUDA-only.                                                                                    |

**Pipeline sketch**

1. Live: the classical tracker gives poses at frame rate, DA-V2 gives depth with the frozen scale, and a coarse TSDF drives the preview. Keyframes are picked by baseline angle around the object centroid, not by time, because DA3 poses wide baselines better (already noted in `da3_windows.py`).
2. Incremental, in the background: every N new keyframes, run DA3-BASE on a window made of the new keyframes plus K fixed anchors spread over the orbit so far. Align each window to the global frame with a robust Sim(3) fit, then swap refined poses into the preview. This is the current anchored-window design moved from post-capture into capture time. The cost is about one DA3 pass per window, so the preview refreshes every few seconds rather than every frame.
3. Final, global alignment. Do not rely on a single anchor average. Build a pose graph where nodes are windows and edges are the Sim(3) estimates from each shared anchor set, including a loop edge between the first and last windows of the orbit. Solve it with Levenberg-Marquardt on Sim(3), as VGGT-Long's solver does. For each edge, estimate Sim(3) by IRLS (Huber or Cauchy weights) over dense, confidence-weighted 3D correspondences of the shared views, not only the camera centres and median depth ratio. That is DA3-Streaming's `align_type: dense` with RANSAC or weighted scale.
4. Verify and repair with geometry. After the pose graph, run point-to-plane or colored ICP between each window's masked object cloud and the fused model, and reject windows whose ICP residual stays high. Optionally run a final BA on the tracker's ORB tracks with DA3 depth as a prior, so the classical and learned estimates constrain each other.
5. Depth for fusion: re-run DA3 in pose-conditioned mode with the final poses (and fixed intrinsics) to get mutually consistent depth. Refit a per-view scale/shift to the fused surface if needed, then fuse into the TSDF. This addresses the "1 degree between passes" problem at its source, because the final depth no longer depends on each pass's own pose.
6. Intrinsics: a webcam has fixed intrinsics. Estimating K once, from a calibration or the median of DA3's per-view estimates across passes, and holding it fixed turns the uncalibrated projective ambiguity that forced VGGT-SLAM into SL(4) back into a Sim(3) problem. This is my reasoning from the VGGT-SLAM argument, not a tested result.

**Turntable mode**

- With the Ciclop or any logged motor angle, poses are known rotations about a calibrated axis. Skip DA3 posing and use pose-conditioned depth plus masks.
- Without an angle source, pose on masked images (and test background fills other than black, per Q3), then fuse depth predicted on unmasked or lightly masked images.

**What not to expect**

- No learned engine will give real-time dense reconstruction on an M1 under macOS 12.7 in 2026. The fastest permissive streaming model (LingBot-Map v1) is a 1B-class CUDA model.
- Longer DA3 windows are unlikely to help, because training used at most 18 views. Better alignment of 16-view windows (dense IRLS Sim(3), a loop edge, pose-conditioned re-depth) is the more promising lever than more views per pass.

### Gaps

- No measured comparison, on object orbits, of anchor-average Sim(3) against a pose graph with a loop edge against dense IRLS Sim(3). This needs MONOCLE's own fixtures.
- Unknown whether DA3 pose conditioning holds up when the given poses come from the classical tracker (noisy) rather than ground truth. The paper's "with pose" numbers presumably use dataset poses.
- Unknown real M1 timings for DA3-SMALL vs DA3-BASE vs VGGT-1B at 504 px and 8 to 16 views. These should be measured in the sidecar before choosing tiers.
