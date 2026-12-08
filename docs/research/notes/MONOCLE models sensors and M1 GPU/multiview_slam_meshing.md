# Multi-view reconstruction, learned SLAM, and splat/mesh output for MONOCLE (as of Dec 2026)

Scope: learned and classical replacements for MONOCLE's pose + fusion stages (currently ORB VO + frozen disparity affine + Open3D TSDF, optional DA3-BASE multi-view), output representations, licensing, and Apple Silicon / macOS 12.7.4 feasibility. Research budget was about 17 tool calls, so several methods are listed under Gaps rather than verified. Claims marked "unverified this session" come from background knowledge and were not re-checked against a primary source.

## 1. Feed-forward multi-view models: outputs, scale, frames, memory, licenses

### Takeaway

The field moved from VGGT (2025) to VGGT-Omega (CVPR 2026 oral) plus a wave of streaming/bounded-memory variants. For a commercial desktop app, only a few checkpoints have permissive weights: DA3-BASE / DA3-SMALL (Apache-2.0), MapAnything-apache (Apache-2.0, metric scale), and VGGT-1B-Commercial (custom acceptable-use license, gated). Pi3/Pi3X, VGGT-1B, MASt3R/DUSt3R-family weights are non-commercial.

### Cited Findings

**VGGT / VGGT-1B-Commercial (Meta + Oxford VGG)**

- VGGT-1B-Commercial is licensed for commercial use except military applications. License tag is `vggt-aup-license`, and the model is gated behind a login and application form ([HF model card](https://huggingface.co/facebook/VGGT-1B-Commercial)).
- The original VGGT-1B checkpoint is CC-BY-NC-4.0, and the official repo says only the specific HF commercial checkpoint allows commercial use ([HF VGGT-1B](https://huggingface.co/facebook/VGGT-1B); search summary of [github.com/facebookresearch/vggt](https://github.com/facebookresearch/vggt)). The full AUP license text was not retrieved.

**VGGT-Omega (newest VGGT, CVPR 2026 oral)**

- arXiv 2605.15195, submitted 14 May 2026, CVPR 2026 Oral, Oxford VGG + Meta AI ([arXiv](https://arxiv.org/abs/2605.15195); [CVPR oral page](https://cvpr.thecvf.com/virtual/2026/oral/40381)).
- Checkpoints: VGGT-Omega-1B-512 (May 2026, "recommended for in-the-wild applications"), VGGT-Omega-1B-416-Reproduction (Sep 2026), VGGT-Omega-1B-256-Text-Alignment. Access is by HF request reviewed automatically ([GitHub vggt-omega](https://github.com/facebookresearch/vggt-omega)).
- Outputs: extrinsics + intrinsics (from `pose_enc`), depth + depth confidence; demo exports a depth-unprojected point cloud as GLB. Metric scale not stated ([GitHub vggt-omega](https://github.com/facebookresearch/vggt-omega)).
- Peak GPU memory (A100, 624x416): 1 frame 6.02 GB, 10 frames 6.67 GB, 50 frames 9.66 GB, 100 frames 13.37 GB, 200 frames 20.82 GB, 500 frames 43.15 GB. Quick start targets `"cuda"`; no MPS/CPU mention ([GitHub vggt-omega](https://github.com/facebookresearch/vggt-omega)).
- License of VGGT-Omega code and weights: README only says "see the LICENSE file"; I could not confirm the type ([GitHub vggt-omega](https://github.com/facebookresearch/vggt-omega)).
- Secondary sources say VGGT-Omega scales data and model, extends to dynamic scenes, and uses about 30% of VGGT's training memory ([LearnOpenCV guide, search snippet only, page returned 403](https://learnopencv.com/vggt-vs-vggt-%CF%89-vggt-omega-a-complete-guide-to-feed-forward-3d-reconstruction/)).
- PVGT (arXiv 2612.03790) adds a full-resolution pixel stream to VGGT-Omega and reportedly improves pose and depth on six benchmarks ([arXiv](https://arxiv.org/abs/2612.03790)).

**MapAnything (Meta, 3DV 2026)**

- Predicts depth maps, local raymaps, camera poses, and a metric scale factor (scale token through an MLP), giving dense metric reconstruction ([arXiv 2509.13414](https://arxiv.org/html/2509.13414v1)).
- Two checkpoints: `facebook/map-anything` is CC-BY-NC-4.0; `facebook/map-anything-apache` is Apache-2.0. Latest release dated Jan 20, 2026 ([HF map-anything-apache](https://huggingface.co/facebook/map-anything-apache/blob/main/README.md); [HF map-anything](https://huggingface.co/facebook/map-anything/blob/main/README.md)).
- Docs note the Apache license does not cover bundled libraries (UniCeption, WAI), which keep their own licenses ([MapAnything docs](https://docsearch.algolia.com/mcp/docs/repo/facebookresearch/map-anything)).

**Pi3 / Pi3X**

- Predicts affine-invariant camera poses and scale-invariant local point maps with no reference frame; ICLR 2026 ([arXiv 2507.13347](https://arxiv.org/abs/2507.13347v1); [ICLR page](https://iclr.cc/virtual/2026/poster/10010780)).
- Code BSD-3-Clause, weights CC BY-NC 4.0 "strictly non-commercial" because of training data ([GitHub yyfz/Pi3](https://github.com/yyfz/Pi3); [HF Pi3X card](https://huggingface.co/yyfz233/Pi3X/blob/main/README.md)).
- Pi3X adds conditional injection (pose, intrinsics, depth) and approximate metric scale ([GitHub yyfz/Pi3](https://github.com/yyfz/Pi3)).
- A third-party repack (oxide-lab/Pi3) labels weights BSD-2-Clause; this conflicts with upstream and upstream should be treated as controlling ([HF oxide-lab/Pi3](https://huggingface.co/oxide-lab/Pi3/blob/main/README.md)).

**Depth Anything 3 (ByteDance Seed)**

- Any-view models support pose estimation; DA3-BASE (and SMALL) are Apache-2.0; DA3-GIANT and DA3NESTED-GIANT-LARGE are CC BY-NC 4.0 ([GitHub README](https://raw.githubusercontent.com/ByteDance-Seed/Depth-Anything-3/main/README.md); [HF DA3-GIANT](https://huggingface.co/depth-anything/da3-giant)).
- DA3-LARGE license conflicts: GitHub table says CC BY-NC 4.0, but the HF DA3-LARGE-1.1 page lists Apache-2.0 ([HF DA3-LARGE-1.1](https://huggingface.co/depth-anything/DA3-LARGE-1.1)).
- "-1.1" checkpoints were retrained after a training bug fix and should be preferred; original GIANT / LARGE / NESTED are deprecated ([PyPI depth-anything-3](https://pypi.org/project/depth-anything-3/)). MONOCLE should check whether it pins a pre-1.1 DA3-BASE.
- DA3NESTED combines any-view Giant with metric Large for metric-scale geometry (non-commercial) ([HF DA3NESTED-GIANT-LARGE](https://huggingface.co/depth-anything/DA3NESTED-GIANT-LARGE)).
- DA3 authors report beating VGGT on camera pose ([arXiv 2511.10647](https://arxiv.org/html/2511.10647v1)).

**Streaming / long-sequence variants (2026)**

- Eco3R (arXiv 2611.18099): training-free pinned-key inference for streaming feed-forward reconstruction of long videos; reported 13.8x faster than Pi3 at matched success on 1,000-frame ScanNet ([arXiv](https://arxiv.org/abs/2611.18099v2)).
- IncVGGT (ICLR 2026): training-free, memory-bounded incremental VGGT ([paper note](https://en.papernotes.org/ICLR2026/3d_vision/incvggt_incremental_vggt_for_memory-bounded_long-range_3d_reconstruction/)).
- FrameVGGT (arXiv 2603.07690) and Anchor3R (arXiv 2606.05035) target bounded-memory streaming; FFVO (arXiv 2609.13733) is a feed-forward pose decoder for long-horizon VO ([search listing](https://arxiv.org/pdf/2609.13733); IDs from search snippets, abstracts not read).
- S-MUSt3R: sliding-window multi-view reconstruction on MUSt3R (arXiv 2602.04517) ([arXiv](https://arxiv.org/html/2602.04517v1)).

### Inferences

- Superseded for MONOCLE's purposes: DUSt3R/MASt3R pairwise + global alignment (slow, NC weights), Spann3R, Fast3R and original VGGT-1B (NC). VGGT-Omega is the current top of the VGGT line, but its license is unconfirmed and its 6 GB floor at 1 frame (A100, fp precision unstated) is a poor fit for a 16 GB unified-memory M1 alongside Electron.
- The only commercially clean multi-view options with pose output are DA3-BASE/SMALL (scale-ambiguous) and MapAnything-apache (metric). VGGT-1B-Commercial is usable but gated and carries an AUP.
- MapAnything's metric scale factor directly addresses MONOCLE's "arbitrary scale" problem for printable objects, which no other permissive model does.

### Gaps

- Fast3R, CUT3R, StreamVGGT, Spann3R, MASt3R/DUSt3R: not verified this session. Background (unverified this session): DUSt3R/MASt3R checkpoints are CC BY-NC-SA via NAVER; CUT3R is a recurrent streaming model; Fast3R (Meta) handles 1000+ images in one pass. Treat all as NC until checked.
- VGGT-Omega LICENSE type and whether a commercial checkpoint exists.
- MapAnything parameter count and memory at N frames on 16 GB unified memory.
- Full text of the VGGT AUP license.

## 2. Learned / dense SLAM for object or room scans; non-CUDA feasibility

### Takeaway

Every learned SLAM system found (MASt3R-SLAM, VGGT-SLAM 2.0, DROID-SLAM lineage) is built and benchmarked on NVIDIA hardware, with custom CUDA kernels in several. No Apple MPS port of any learned SLAM system was found.

### Cited Findings

- MASt3R-SLAM: real-time monocular dense SLAM built on the MASt3R two-view prior ([arXiv 2412.12392](https://arxiv.org/html/2412.12392v2)). Install starts with checking CUDA via `nvcc` and matching PyTorch; about 29% of the repo is CUDA code ([GitHub mirror](https://github.com/IGNF/MASt3R-SLAM)).
- MASt3R checkpoints carry NAVER's CHECKPOINTS_NOTICE; one training dataset is under a modified CC BY-NC-ND 4.0 license (seen via a third-party copy) ([CHECKPOINTS_NOTICE copy](https://huggingface.co/spaces/zino36/Demo/blob/main/CHECKPOINTS_NOTICE)).
- VGGT-SLAM aligns VGGT submaps incrementally and globally ([arXiv 2505.12549](https://arxiv.org/html/2505.12549v1)).
- VGGT-SLAM 2.0 (arXiv 2601.19887): real-time RGB feed-forward SLAM; removes 15-DoF drift and planar degeneracy with a new factor graph; uses one VGGT attention layer for loop-closure verification without extra training; about 23% lower pose error than VGGT-SLAM on TUM; ran onboard a Jetson Thor; "code will be released upon publication" ([arXiv](https://arxiv.org/abs/2601.19887)).
- No search result showed a MASt3R-SLAM port to MPS or macOS ([search, no hits]).

### Inferences

- VGGT-SLAM 2.0 depends on VGGT weights; with VGGT-1B-Commercial it could be licensable, but it is CUDA-first and the code release was pending at time of the abstract.
- For MONOCLE on M1, learned SLAM is not a realistic drop-in. A chunked feed-forward approach (run DA3-BASE or MapAnything on overlapping keyframe windows, align windows with Sim(3) on shared frames) gets most of the benefit and is the same idea VGGT-Long / VGGT-SLAM use, without CUDA kernels.

### Gaps

- VGGT-Long, DROID-SLAM, DPVO, CUT3R licensing and Mac feasibility not verified this session. Background (unverified this session): DROID-SLAM and DPVO rely on custom CUDA extensions (lietorch, correlation kernels) and do not build on MPS.
- No measured speeds for any learned SLAM on Apple Silicon were found.

## 3. Classical options: COLMAP/GLOMAP, pycolmap, hloc, ORB-SLAM3

### Takeaway

GLOMAP is now inside COLMAP (4.0+) as a global mapper, COLMAP 4.2 ships arm64 macOS binaries, and pycolmap has macOS arm64 wheels, though the one listed wheel targets macOS 14, which matters for MONOCLE's macOS 12 floor.

### Cited Findings

- COLMAP 4.0.0 integrated GLOMAP as a first-class global mapper (`global_mapper`, `automatic_reconstructor --mapper GLOBAL`) ([COLMAP changelog](https://colmap.github.io/changelog.html); [Radiance Fields on 4.0](https://radiancefields.com/colmap-4.0-introduces-major-performance-and-infrastructure-updates)).
- COLMAP 4.2.0 returns every disconnected view-graph component as a model and adds "LoMa" learned matching; prebuilt binaries cover arm64 macOS in CUDA and non-CUDA builds ([Radiance Fields on 4.2](https://radiancefields.com/colmap-4.2.0-adds-multi-component-global-mapping-and-loma-learned-matching)).
- pycolmap ships prebuilt wheels for Linux, macOS, Windows; a listed macOS wheel is `macosx_14_0_arm64` (for 3.12.0) ([PyPI pycolmap](https://pypi.org/project/pycolmap/)).
- GLOMAP paper: "Global Structure-from-Motion Revisited" ([arXiv 2407.20219](https://arxiv.org/html/2407.20219v1)).

### Inferences

- A `macosx_14_0` wheel tag will not install on macOS 12.7.4 (same class of problem as MONOCLE's onnxruntime minos-14 regression). pycolmap would likely need a source build targeting macOS 12, or a bundled COLMAP CLI binary built with `MACOSX_DEPLOYMENT_TARGET=12`.
- COLMAP/GLOMAP on a few hundred webcam keyframes of a textured object is CPU-feasible on M1 and gives loop-consistent poses, which the current ORB VO path lacks. It struggles on low-texture objects, the same failure mode as ORB.

### Gaps

- hloc and ORB-SLAM3 not verified this session. Background (unverified this session): ORB-SLAM3 is GPLv3, which conflicts with a closed distribution; hloc depends on SuperPoint/SuperGlue weights with non-commercial terms (LightGlue/ALIKED/DISK are permissive alternatives).
- Whether current pycolmap releases ship macOS 12-compatible arm64 wheels.

## 4. Meshing: TSDF vs Poisson vs splat-to-mesh; feed-forward splats; Mac splat trainers

### Takeaway

For a watertight printable mesh, splatting adds cost without solving the core problem. Mac splat trainers exist (OpenSplat with Metal, MetalSplat on MPS, Brush on WebGPU), but none found extracts meshes on Mac, and the strongest splat-to-mesh method (MILo) is under the Inria Gaussian-Splatting license.

### Cited Findings

- MILo (Mesh-In-the-Loop Gaussian Splatting, arXiv 2506.24096, ACM TOG / SIGGRAPH Asia 2025) ([arXiv](https://arxiv.org/abs/2506.24096v2); [project](https://anttwo.github.io/milo)). Parts of its code are under the Gaussian-Splatting License owned by Inria and MPII ([GitHub fork](https://github.com/AntixK/MILo)).
- OpenSplat on macOS defaults `GPU_RUNTIME` to MPS (Metal) and falls back to CPU without the Metal compiler; trains standard 3DGS ([OpenSplat README](https://github.com/pierotofy/OpenSplat/blob/main/README.md); [Radiance Fields](https://radiancefields.com/opensplat-adds-mac-gpu-acceleration)).
- gsplat-mps is a fork of gsplat 0.1.3 ported to MPS using OpenSplat's Metal code, and is AGPLv3 as a result ([GitHub gsplat-mps](https://github.com/iffyloop/gsplat-mps)).
- MetalSplat v0.3.0: MIT-licensed, gsplat-style trainer with hand-written Metal kernels on PyTorch MPS, runtime-compiled (no Xcode build). Trains 3DGS and 2DGS; 2DGS render time 14.1 to 6.9 ms/view; 2DGS does not yet extract meshes ([Radiance Fields](https://radiancefields.com/metalsplat-v0.3.0-trains-3dgs-and-2dgs-on-apple-silicon); [repo](https://github.com/tchauffi/metalsplat)).
- msplat: separate Metal-only 3DGS trainer, no 2DGS/mesh mentioned ([GitHub](https://github.com/rayanht/msplat)).
- Brush: Rust + WebGPU + Burn; trains and views on macOS, Windows, Linux, Android, web; web build needs Chrome 134+; described as experimental ([GitHub Brush](https://github.com/ArthurBrussee/brush); [Radiance Fields](https://radiancefields.com/gaussian-splatting-in-browser-brush)).

### Inferences

- MONOCLE already has the right fusion family. TSDF fusion with good poses and consistent depth scale, followed by marching cubes and a hole-fill or screened Poisson pass, is the shortest path to a watertight STL. Screened Poisson (Open3D `create_from_point_cloud_poisson`) closes holes by construction, which is what printing needs; TSDF alone leaves open bottoms where the object sits.
- The real quality lever is upstream: multi-view-consistent depth and poses (DA3 any-view, MapAnything) instead of per-frame mono depth plus one frozen affine, which cannot correct scale drift across frames.
- Splats are worth offering only as a viewing/export format (`.ply`/`.spz`), not as the path to a printable mesh on an M1. MetalSplat (MIT) is the license-clean Mac trainer; OpenSplat-derived code is AGPL.

### Gaps

- 2DGS, GOF, PGSR, SuGaR licenses not verified this session. Background (unverified this session): all derive from the Inria 3DGS code and carry its non-commercial research license; all are CUDA-only.
- AnySplat, MVSplat (feed-forward splats): license and Mac feasibility not found in searches. Background (unverified this session): both are CUDA-oriented research code.
- macOS version requirements for MetalSplat and Brush; whether WebGPU (wgpu/Metal) runs on macOS 12.
- No benchmark of TSDF vs Poisson vs splat-to-mesh on webcam-quality object scans was found.

## 5. MLX, Core ML, ONNX ports and Mac demonstrations

### Takeaway

VGGT has a community MPS port (requires macOS 13+) and an ONNX export; DA3 has MLX (mono) and Apple "Core AI" (SMALL/BASE) conversions plus ONNX exports. Nothing found targets macOS 12.

### Cited Findings

- vggt-mps: community VGGT port on PyTorch MPS; requires M1 or later, macOS 13+, Python 3.10+, about 5 GB weights (VGGT-1B, NC); includes a sparse-attention patch ([vggt-mps](https://gh.r-mj.com/jmanhype/vggt-mps); [ecosyste.ms entry](https://awesome.ecosyste.ms/projects/github.com%2Fjmanhype%2Fvggt-mps)).
- VGGT-1B ONNX export exists on HF; the listed graph file is 4.34 MB, so weights are presumably external ([HF akretz/VGGT-1B-onnx](https://huggingface.co/akretz/VGGT-1B-onnx/blob/ac1c1305aad99e6a7468f66be5ac78cda1ce10c7/vggt.onnx)). A write-up split VGGT into five ONNX parts for TensorRT FP16, 6.9x faster at about 0.13% accuracy loss (NVIDIA only) ([Towards AI](https://towardsai.com/?p=51668)).
- coremltools 9 removed the ONNX importer, per an Apple Developer Forums thread ([Apple forums](https://developer.apple.com/forums/thread/805797)).
- DA3 ONNX weights exist, including DA3-BASE ([HF SpatialHub/depth-anything-3-onnx](https://huggingface.co/SpatialHub/depth-anything-3-onnx); [HF Heliosoph/da3-base-onnx](https://huggingface.co/Heliosoph/da3-base-onnx)). The Heliosoph BASE export is described as monocular depth + intrinsics, not multi-view pose.
- DA3Mono-LARGE MLX port with Pearson correlation about 0.9999998 vs PyTorch ([HF](https://huggingface.co/Jup33QE/DA3Mono-LARGE-MLX)).
- DA3-SMALL/BASE converted for Apple's Core AI runtime as a static `.aimodel` ([HF coreai-community](https://huggingface.co/coreai-community/Depth-Anything-3-CoreAI)).
- VGGT-Omega mirrors exist under fastforks on HF (unofficial) ([HF fastforks/vggt-omega](https://huggingface.co/fastforks/vggt-omega)).

### Inferences

- The macOS 12 floor is the binding constraint, more than the M1 itself. vggt-mps needs 13+, the pycolmap wheel found needs 14, MONOCLE's onnxruntime already hit minos-14, and Core AI is a new Apple runtime that will not exist on 12.
- The most portable route for DA3-BASE multi-view on macOS 12 is PyTorch CPU/MPS with small keyframe windows, or an ONNX export of the any-view graph run through an onnxruntime build compiled for macOS 12.

### Gaps

- No MLX or Core ML port of any multi-view pose model (VGGT, MapAnything, Pi3, DA3 any-view) was found.
- No measured M1 timings for DA3-BASE multi-view or MapAnything.

## 6. Recommendation for a webcam object scanner on an M1 / macOS 12

### Takeaway

Keep TSDF fusion, add Poisson closure, and replace "mono depth + ORB VO + frozen affine" with a windowed multi-view model that outputs depth and poses jointly: DA3-BASE any-view (Apache, already integrated) as the default, MapAnything-apache as the metric-scale option, with COLMAP global mapper as a classical fallback for loop-consistent poses.

### Cited Findings

- DA3-BASE is Apache-2.0 and supports pose ([DA3 README](https://raw.githubusercontent.com/ByteDance-Seed/Depth-Anything-3/main/README.md)); prefer -1.1 checkpoints ([PyPI](https://pypi.org/project/depth-anything-3/)).
- MapAnything-apache outputs poses, depth, raymaps and a metric scale factor under Apache-2.0 ([arXiv](https://arxiv.org/html/2509.13414v1); [HF](https://huggingface.co/facebook/map-anything-apache/blob/main/README.md)).
- VGGT-Omega memory grows from 6.02 GB (1 frame) to 13.37 GB (100 frames) on A100 ([GitHub](https://github.com/facebookresearch/vggt-omega)), indicating 1B-class models need small windows on 16 GB unified memory.
- COLMAP global mapper is available since 4.0 and on arm64 macOS ([changelog](https://colmap.github.io/changelog.html); [4.2 write-up](https://radiancefields.com/colmap-4.2.0-adds-multi-component-global-mapping-and-loma-learned-matching)).

### Inferences

- Pose source: DA3-BASE any-view on 8 to 24 keyframes per window at low resolution (around 504 px), overlapping windows aligned by Sim(3) on shared frames, plus a final pose-graph pass for loop closure when the user completes a lap. This is the VGGT-Long / VGGT-SLAM pattern without CUDA kernels. The fact that DA3 "never ran usefully" on macOS 12 should be diagnosed before swapping models; likely causes are the PyTorch/MPS version available on 12.x and window size, which another researcher covers.
- Scale: MapAnything-apache for a metric scale estimate, or a printed reference marker / user-entered dimension. Metric scale from any model will be approximate; for printing, a user calibration step is more reliable.
- Fusion: keep Open3D TSDF on multi-view-consistent depth, drop the frozen global affine (per-window depth from any-view models is already consistent with its poses), then screened Poisson or hole-filling to get a watertight manifold, then crop the ground plane.
- Avoid as defaults: VGGT-1B / Pi3 / MASt3R (non-commercial weights), MASt3R-SLAM / DROID / DPVO / VGGT-SLAM (CUDA), splat-to-mesh (CUDA, Inria license), OpenSplat-derived code (AGPL) if MONOCLE is not AGPL.
- Optional extra: MetalSplat (MIT) for a splat preview/export using the same poses, kept separate from the mesh path.

### Gaps

- No public benchmark of these models on webcam-quality (720p, motion blur, auto-exposure) object turntable or hand-held captures.
- Whether VGGT-1B-Commercial's AUP is acceptable for MONOCLE's distribution model, and whether it fits in 16 GB at useful window sizes.
- Actual M1 runtime per window for DA3-BASE and MapAnything was not found and should be measured locally.
