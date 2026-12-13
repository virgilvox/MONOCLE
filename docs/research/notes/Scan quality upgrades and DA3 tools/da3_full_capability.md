# Depth Anything 3 at full capability for object and room scanning (December 2026)

Research date 2026-12-12. This builds on `docs/research/notes/da3-correct-usage.md` (inference() API, output conventions, GLB/COLMAP export code, benchmark fusion settings, ray vs camera head) and does not repeat it. Primary sources: the upstream repo at `main` (last commit 3d835ec1, 2026-07-27), the Hugging Face model repos and their `model.safetensors` headers (read with HTTP range requests, no weights downloaded), the official Gradio Space source, GitHub issues up to #286 (2026-11-27), arXiv 2511.10647v1, and 2026 papers and community repos that use DA3. Nothing was executed against the model.

Shorthand: `ISSUE n` = https://github.com/ByteDance-Seed/Depth-Anything-3/issues/n. "[inferred]" marks my reading, not a source statement.

---

## 1. Model family, sizes and licences as of December 2026

### Takeaway

No DA3 successor (no 1.2, 2.x, distilled or mobile release) has come from ByteDance: the line-up is still the Nov/Dec 2025 checkpoints, and the only commercial-safe any-view models are DA3-SMALL and DA3-BASE (Apache-2.0); LARGE, GIANT and NESTED are CC BY-NC 4.0 (non-commercial), with an unresolved Apache tag on the DA3-LARGE-1.1 Hugging Face card. The README parameter counts are wrong for SMALL and BASE; the actual checkpoints are 34.3M and 135.4M parameters.

### Cited Findings

- Official model table (README, unchanged since Dec 2025): NESTED-GIANT-LARGE(-1.1) 1.40B, CC BY-NC 4.0, with relative depth, pose estimation, pose conditioning, GS, metric depth and sky seg; GIANT(-1.1) 1.15B CC BY-NC with GS; LARGE(-1.1) 0.35B CC BY-NC; BASE 0.12B Apache 2.0; SMALL 0.08B Apache 2.0; METRIC-LARGE 0.35B Apache 2.0 (metric + sky, no pose); MONO-LARGE 0.35B Apache 2.0 (relative depth + sky). [README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/README.md)
- README: "-1.1 ... retrained after fixing a training bug; prefer these refreshed checkpoints. The original DA3NESTED-GIANT-LARGE, DA3-GIANT, and DA3-LARGE remain available but are deprecated. You could expect much better performance for street scenes with the -1.1 models." There is no BASE-1.1 or SMALL-1.1. [README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/README.md); [HF org listing](https://huggingface.co/depth-anything)
- The `depth-anything` Hugging Face org's newest DA3 uploads are DA3-GIANT-1.1, DA3-LARGE-1.1 and DA3NESTED-GIANT-LARGE-1.1, last modified 2025-12-11. No later DA3 checkpoint exists in the org as of 2026-12-12. [HF API, author=depth-anything](https://huggingface.co/api/models?author=depth-anything&sort=lastModified)
- Repo activity in 2026 is limited to four commits: README (2026-03-21) and CLI/backend/Gradio upload changes (2026-07-13, 07-15, 07-27). No model or algorithm changes. [Commits on main](https://github.com/ByteDance-Seed/Depth-Anything-3/commits/main)
- arXiv 2511.10647 has only v1 (13 Nov 2025). The paper was accepted as an ICLR 2026 oral. [arXiv abs](https://arxiv.org/abs/2511.10647); [ICLR 2026 oral](https://iclr.cc/virtual/2026/oral/10006532)
- A web search for "Depth Anything 4", "DA3 2.0" or "Depth Anything 3.5" found nothing; an ICLR 2026 slide deck by a co-author ends with "Not the end of the DA series" but names no release. [DA3 Oral slides (D. Chen)](https://donydchen.github.io/assets/pdf/DA3_Oral_ICLR2026_CHEN.pdf) (from search snippet, not read in full)
- Actual parameter counts from the safetensors metadata (all F32): SMALL 34,299,463 (131 MB file); BASE 135,366,599 (516 MB); LARGE and LARGE-1.1 410,941,767 (1,568 MB); GIANT and GIANT-1.1 1,355,674,125 (5,172 MB); NESTED and NESTED-1.1 1,689,845,519 (6,446 MB); METRIC-LARGE and MONO-LARGE 334,171,394 (1,275 MB). [HF API DA3-SMALL](https://huggingface.co/api/models/depth-anything/DA3-SMALL?blobs=true), same endpoint for each repo
- Per-module breakdown read from the safetensors headers: DA3-SMALL backbone 22.06M, cam_enc 7.18M, cam_dec 1.19M, head 3.87M. DA3-BASE backbone 86.58M, cam_enc 28.66M, cam_dec 4.74M, head 15.39M. DA3-GIANT-1.1 backbone 1136.49M, cam_enc 114.53M, cam_dec 18.91M, gs_head 35.63M, head 50.11M. NESTED-1.1 = da3 1355.67M + da3_metric 334.17M. [DA3-BASE safetensors](https://huggingface.co/depth-anything/DA3-BASE/resolve/main/model.safetensors) (header only)
- Paper counts differ again: Table 2 gives Giant 1.10B, Large 0.36B, Base 0.11B, Small 0.03B; Table 8 (backbone only) Giant 1.130B, Large 0.300B, Base 0.086B, Small 0.022B. [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- A maintainer explained the SMALL discrepancy as "the camera condition encoder in DA3-Small is approximately 0.05B parameters, but it's typically not counted". The checkpoint's cam_enc is 7.18M, so that explanation does not match the released file. [ISSUE 24](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/24); safetensors header above
- Licence conflict: the DA3-LARGE-1.1 HF repo is tagged `license:apache-2.0` while DA3-LARGE is `cc-by-nc-4.0` and the README lists both as CC BY-NC 4.0. The issue asking which applies is open. [HF API DA3-LARGE-1.1](https://huggingface.co/api/models/depth-anything/DA3-LARGE-1.1); [ISSUE 259](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/259)
- Issue #285 reports that the GIANT and GIANT-1.1 safetensors are byte-identical. The sizes and parameter counts read here are identical too, which is consistent with that but does not prove it. [ISSUE 285](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/285)
- The code (repo) licence is Apache-2.0; the non-commercial restriction applies to the weights. [GitHub repo metadata](https://github.com/ByteDance-Seed/Depth-Anything-3)
- Requests for metric Base/Small checkpoints (issue #261, 2026-06-15) and for nesting BASE with METRIC (issue #274) are open and unanswered. [ISSUE 261](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/261); [ISSUE 274](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/274)
- Every any-view checkpoint has the same 156 head keys. All of them lack the LayerNorm parameters (`output_conv2_aux.{1,2,3}.2`) for aux (ray) levels 1 to 3, while `dualdpt.py` builds a LayerNorm at every level and uses level 3 at inference. Those LayerNorms therefore load with default weight=1 and bias=0. The README's ray-head AUC numbers were produced with these same checkpoints. [dualdpt.py](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/src/depth_anything_3/model/dualdpt.py); safetensors headers
- A community app author describes this as "missing a few convolutions of an auxiliary ray branch ... may stay randomly initialized" and uses the camera decoder for poses instead. [on-device-3d-scanner README](https://github.com/NorbertKlockiewicz/on-device-3d-scanner)
- Non-ByteDance derivative: "Depth-Anything-Next (DA-Next)" in the SpatialBench paper is initialized from DA3-Giant, trained on a new 5.5M-frame egocentric and wrist-view dataset plus 11 general 3D datasets, and adds end-to-end absolute-scale prediction. Reported gains over DA3-Giant: sparse AbsRel 0.095 to 0.050 and medium 0.086 to 0.035. The paper does not state a licence (and since it starts from DA3-Giant, the CC BY-NC weights presumably carry over). [SpatialBench arXiv 2605.27367v2](https://arxiv.org/html/2605.27367v2)
- Adjacent ByteDance depth models that take sensor depth as input:
  - Camera Depth Models (CDM; RGB plus raw depth in, denoised metric depth out; variants for D405, D435, L515, Kinect, ZED 2i, plus a base model). CC BY-NC 4.0. [HF camera-depth-model-base](https://huggingface.co/depth-anything/camera-depth-model-base)
  - Prompt Depth Anything (LiDAR depth as a prompt, up to 4K metric depth). HF tag apache-2.0 for the ViT-L model. [HF prompt-depth-anything-vitl](https://huggingface.co/depth-anything/prompt-depth-anything-vitl)

### Inferences

- RAM for weights alone: BASE about 0.52 GB in fp32 and about 0.26 GB in fp16; GIANT 5.2 / 2.6 GB; NESTED 6.4 / 3.2 GB. On a 16 GB unified-memory M1, Giant or Nested in fp32 leaves little headroom for multi-view activations; fp16 weights would be required.
- For a product that may ever be sold, only SMALL, BASE, METRIC-LARGE and MONO-LARGE are usable. The LARGE-1.1 Apache tag should not be relied on until the maintainers resolve issue #259.
- The DTU-scale quality gap between BASE and GIANT (see section 7) cannot be bought with an Apache checkpoint, so the commercial path is BASE plus pose conditioning (section 3) and better fusion.
- DA-Next shows that DA3-Giant fine-tunes well for absolute scale. Combined with the open training reimplementation (title only seen: [EleGo9/Depth-Anything-3_training](https://github.com/EleGo9/Depth-Anything-3_training)), it suggests a BASE fine-tune on tabletop RGB-D data is feasible.

### Gaps

- The DA-Next weights and dataset licence, and whether they are public, could not be confirmed. The HF searches for "DA-Next" and "Depth-Anything-Next" returned nothing.
- No source reports whether the missing aux LayerNorm weights change ray-head accuracy on BASE or SMALL specifically.
- No official statement exists on why the DA3-LARGE-1.1 card says Apache-2.0.

---

## 2. How the official demos get their good-looking reconstructions, and which settings matter

### Takeaway

The official Space runs the 1.4B DA3NESTED-GIANT-LARGE (not BASE) on a ZeroGPU A10G with all frames in one forward pass at 504 px. It keeps 90 percent of pixels by confidence (the API's GLB default keeps 60 percent) and shows cameras, a per-frame point filter and a two-click metric measuring tool. The showcase videos (drone, parkour, large scenes) come from DA3-Long/streaming or unpublished internal tooling. Several users report the Space looks smoother than their own runs, and the maintainers have not explained the difference.

### Cited Findings

- **Space configuration:**
  - The Space loads `DA3_MODEL_DIR` with default `depth-anything/DA3NESTED-GIANT-LARGE` (the original, not -1.1) and runs on hardware `zero-a10g`. The Space was last modified 2025-11-20. [Space app.py](https://huggingface.co/spaces/depth-anything/depth-anything-3/blob/main/app.py); [Space API](https://huggingface.co/api/spaces/depth-anything/depth-anything-3)
  - Inference call: `model.inference(image_paths, export_dir=None, process_res_method=actual_method, infer_gs=infer_gs)`. That means default `process_res=504`, no poses, `ref_view_strategy` default, no ray pose. "low_res" maps to `upper_bound_resize` and "high_res" to `lower_bound_resize`. [Space model_inference.py](https://huggingface.co/spaces/depth-anything/depth-anything-3/blob/main/depth_anything_3/app/modules/model_inference.py)
- **Space UI defaults** ([Space ui_components.py](https://huggingface.co/spaces/depth-anything/depth-anything-3/blob/main/depth_anything_3/app/modules/ui_components.py)):
  - "Filter Percentage" slider at 10, passed as `conf_thresh_percentile`.
  - "Max Points (K points)" at 1000.
  - "Show Camera" on; "Filter Black/White Background" off.
  - "Sampling FPS" for uploaded video at 10.
  - A "Show Points from Frame" dropdown.
  - A "Select first frame" button that moves the chosen image to index 0.
  - 3DGS video trajectory default "smooth", quality "low".
- **Space measuring tool:** two clicks on a view; each pixel is unprojected with that view's depth and K (`x=(u-cx)*d/fx`); the tool prints per-point depth and the 3D Euclidean distance in metres. [Space visualization.py](https://huggingface.co/spaces/depth-anything/depth-anything-3/blob/main/depth_anything_3/app/modules/visualization.py)
- **Unanswered user reports about the showcase:**
  - "the web demo result is much more smoother and spatially better" on the same pictures; the user's own confidence threshold was 2 versus the demo's 10. No maintainer answer. [ISSUE 225](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/225)
  - Questions on how the project-page hero demo, the drone and parkour videos and the teaser GIF were made (real time or precomputed, streaming or internal) have no maintainer answer. [ISSUE 198](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/198); [ISSUE 30](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/30); [ISSUE 146](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/146)
- **Project page demos:**
  - "Video Reconstruction"; "SLAM for Large-Scale Scenes" ("replacing VGGT in VGGT-Long with DA3 (DA3-Long) significantly reduces drift").
  - "Feed-Forward 3D Gaussians Estimation" ("By freezing the entire backbone and training a DPT head").
  - "Spatial Perception from Multiple Cameras" ("several images of different viewpoints from a vehicle (even without overlap)").
  - Twelve interactive scenes, including a `dtu_118` GLB (an object scene) and Viser-folder scenes for dynamic DAVIS clips.
  - [Project page](https://depth-anything-3.github.io/)
- **Maintainer's reference GS-video recipe:**
  - Model `DA3NESTED-GIANT-LARGE`, 31 DL3DV images (every 10th frame), `process_res=504`, `process_res_method="upper_bound_crop"`, `infer_gs=True`, `export_format="gs_video"`, `trj_mode="interpolate_smooth"`.
  - For a few-view case that misaligned, the maintainer advised switching to `DA3NESTED-GIANT-LARGE-1.1`: "This should yield better results in such a few-view scenario."
  - [ISSUE 136](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/136)
- **Model size is the dominant quality lever for unposed input** (Table 2, AUC3):
  - HiRoom: Giant 80.3, Large 58.7, Base 19.0, Small 9.49.
  - DTU: Giant 94.1, Large 70.2, Base 60.1, Small 30.6.
  - [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- **Chunking hurts:** one user fed 350 frames in one pass and got a consistent cloud, while 7 batches of 50 frames combined afterwards (even with known poses) came out "janked". Another user: "It seems challenging for end-to-end methods to perform well in chunk-split inference." [ISSUE 54](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/54)
- **Chunk size for DA3-Streaming:** a maintainer recommends chunks larger than 60 with overlap set to half the chunk. [ISSUE 185](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/185)
- **Wide field of view:** for a 120° diagonal FOV 640x360 phone video, centre-cropping to 480x360 (4:3) "明显变好" (clearly better), but ghosting within and across chunks remained. [ISSUE 254](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/254)
- **Training distribution:**
  - Base 504x504 with views sampled uniformly from 2 to 18.
  - Ablations use at most 10 views.
  - Pose conditioning is switched on during training with probability 0.2.
  - [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- **Community capture advice:**
  - Blur-aware keyframe selection (variance of Laplacian, keep the sharpest frame per time window), "because reconstruction quality is bottlenecked by motion blur, not frame count". [phone-video-3d-recon README](https://github.com/devanjanmishra/phone-video-3d-recon)
  - Another pipeline scores frames by `sharpness x (exposure_score + 0.1)` and keeps the best one or two per second. [3dgs-pipeline-for-lowqualitydata](https://github.com/NishadWade/3dgs-pipeline-for-lowqualitydata)

### Inferences

- The owner judged DA3 from a 1.4B Giant-based model running all views in one pass, at a 10 percent confidence cut, in a viewer that hides points behind a 1M cap. MONOCLE runs BASE (about 4x worse on HiRoom pose AUC3 and 1.5x worse on unposed DTU Chamfer) in independent 16-view windows with no overlap alignment. The gap the owner sees is expected rather than a sign of misuse.
- The settings that matter, in order:
  1. Model size, or known poses as a substitute (section 3).
  2. One pass over all views, or overlapping chunks with Sim(3) alignment, rather than independent windows.
  3. Confidence percentile plus edge and background masking.
  4. Input aspect ratio and FOV (stay near 4:3, landscape, low distortion).
  5. `process_res`, which matters less: the model was trained at 504 on the long side.
- `ref_view_strategy` and `use_ray_pose` are second-order for objects: the ray head gains on rooms (ScanNet++ AUC3 85.0 to 89.4) but not on DTU (94.1 to 93.9), per the earlier note.

### Gaps

- No primary source says how the project-page hero video and the drone and parkour sequences were produced; the issues asking are unanswered.
- Whether the live Space overrides `DA3_MODEL_DIR` to a -1.1 checkpoint through an environment variable cannot be seen from the source.

---

## 3. Pose-conditioned inference: measured gains and use with a turntable or tracked trajectory

### Takeaway

Feeding known poses is the largest quality lever available to an Apache-licensed checkpoint: on the paper's benchmarks BASE goes from 25.9 to 71.4 F1 on HiRoom and from 2.87 to 2.36 mm Chamfer on DTU, and a 2026 SLAM system that feeds SLAM keyframe poses into DA3 in six-frame submaps reaches about 2 cm error per 10 m. DA3-Streaming cannot take poses, and nothing official covers turntables.

### Cited Findings

- Paper Table 3 (w/o pose / w/ pose):
  - DA3-Base: HiRoom F1 25.9 / 71.4; ETH3D 49.5 / 66.7; DTU CD 2.87 / 2.36 mm; 7Scenes 49.9 / 50.6; ScanNet++ 47.2 / 67.8.
  - DA3-Small DTU 5.83 / 2.49 mm.
  - DA3-Large DTU 2.08 / 1.23 mm.
  - "with pose conditioning, performance gains from scaling model size are smaller than in pose-free models."
  - [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1) (numbers as tabulated in the earlier note and re-confirmed on this read)
- Paper Table 7 rows f/g (ViT-L, GT-pose fusion, with vs without pose conditioning): this read extracted HiRoom "Auc3 65.8 to 73.8, F1 63.2 to 70.9". The earlier note read the same numbers as HiRoom F1 65.8 to 73.8 and ETH3D 63.2 to 70.9. The HTML table is garbled, so the column assignment is unresolved. The text says pose conditioning "consistently outperform[s]". [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- **ScaRF-SLAM (arXiv 2606.00307, Oxford DRS)**, classical feature SLAM for tracking with DA3 used "exclusively for mapping":
  - SLAM keyframe poses are fed to DA3, which "explicitly overwrites the predicted intrinsics and poses with the input".
  - Submaps of 6 keyframes, one of them overlapping the previous submap; keyframes chosen by translation and rotation thresholds.
  - Per-frame scale optimized from LightGlue matches (GTSAM, poses fixed); per-submap scale from the overlap frame over a sliding window, re-optimized globally after loop closure.
  - Projection-based fusion with confidence-weighted averaging.
  - [ScaRF-SLAM arXiv html](https://arxiv.org/html/2606.00307); code at [ori-drs/ScaRF-SLAM](https://github.com/ori-drs/ScaRF-SLAM)
- **ScaRF-SLAM measured pose-conditioning gain** (Table III, 10 m chunks, batch 6, "Ours" vs "w/o Ext."):
  - Precision 81.06 vs 78.64, 80.44 vs 76.41, 81.26 vs 79.47, 81.63 vs 80.50, 82.90 vs 81.94 percent.
  - Reconstruction error 0.0216 vs 0.0230, 0.0209 vs 0.0242, 0.0198 vs 0.0204, 0.0199 vs 0.0218, 0.0198 vs 0.0210 m.
  - Recall is mixed (R05: 56.24 vs 57.92).
  - Against plain DA3 with GT poses (Table IV), the full system improves precision from 67.44 to 84.88 on one sequence and error from 0.0319 to 0.0178 m.
  - [ScaRF-SLAM arXiv html](https://arxiv.org/html/2606.00307)
- **ScaRF-SLAM runtime per 6-frame submap** (laptop RTX PRO 3000 Blackwell 12 GB / Jetson AGX Orin):
  - DA3 inference 0.9275 / 4.6413 s; LightGlue 0.3196 / 1.4319 s; frame optimization 0.0465 s; point fusion 0.1014 s; submap optimization 0.1223 s.
  - About 1.5 s per submap, run at 3 Hz keyframes.
  - The abstract reports "about 2 cm reconstruction error per 10 m chunk" indoors and "10 cm error per 30 m chunk" outdoors against LiDAR ground truth.
  - [ScaRF-SLAM arXiv abs](https://arxiv.org/abs/2606.00307)
- **User and community reports:**
  - "inputting the COLMAP intrinsics and extrinsics into the model greatly improves the geometric consistency" (earlier note). [ISSUE 14](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/14)
  - A user whose result got worse with poses fixed it by aligning extrinsics to the image order and converting to world-to-camera. [ISSUE 169](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/169)
  - DA3METRIC-LARGE is "not pose-conditioned and results without providing intrinsics or extrinsics are completely off"; that user "moved to simple pose-conditioned DA3-Base" and mapped depth to metres separately. [ISSUE 104](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/104)
- **DA3-Streaming takes no poses:** it calls `self.model.inference(images, ref_view_strategy=...)` without extrinsics. The issue asking for pose-conditioned streaming (2026-07-01) is open with no reply. [da3_streaming.py](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/da3_streaming.py); [ISSUE 264](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/264)
- **Rigs and video:**
  - Questions on rigid multi-camera rigs (issue #25) and multi-view video input (issue #150) have no documented API.
  - For a fixed multi-camera object rig, the maintainer's advice was to use the camera pose as a condition and set matted backgrounds to black (earlier note).
  - [ISSUE 25](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/25); [ISSUE 14](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/14)
- A community AV demo runs DA3 "with camera parameters on real world multi-view autonomous vehicle dataset" (repo description only). [wbjang/av-rig-da3-demo](https://github.com/wbjang/av-rig-da3-demo)

### Inferences

- **For a turntable:** express the known motor angles as camera poses orbiting a static object frame (camera-to-object w2c = inverse of the turntable rotation applied to the fixed camera pose). Mask the static background to black first, since the background contradicts that motion. Pass N >= 10 views so the Umeyama scale fit uses RANSAC, and keep `align_to_input_ext_scale=True` so depth comes back in the rig's units (mm if the calibration is in mm). This combines the two maintainer tips in issue #14; no source tests it end to end.
- **For refining a tracked trajectory:** ScaRF-SLAM is the closest measured template, and it maps to MONOCLE's tracker:
  - feed tracker keyframe poses in small overlapping submaps (6 frames, 1 overlap);
  - solve a per-frame scale (or scale plus shift) against the sensor depth or feature matches;
  - fuse with confidence weights.
    The gain from conditioning alone is modest (about 1 to 4 points precision, 1 to 3 mm). The larger gain comes from replacing DA3's own poses with tracked ones and fixing per-frame scale.
- DA3 does not refine poses when they are given. Output extrinsics are the input. So DA3 can densify a tracked trajectory but cannot correct it. To refine a trajectory, run DA3 unposed with `use_ray_pose` and compare, or align DA3 depth to the map and update poses in your own optimizer.
- MONOCLE's 16-view windows with known poses in a shared world frame would remove the inter-window misalignment, which is the likely cause of the blobby TUM teddy, as long as poses are in OpenCV world-to-camera form and K is given at the original resolution.

### Gaps

- No source measures DA3 on a turntable with a static background, with or without masking.
- The paper does not isolate pose conditioning on BASE (Table 7 ablations are ViT-L), and no 2026 paper measures BASE specifically.
- The Table 7 column mapping (HiRoom vs ETH3D) is unresolved because the HTML is garbled.

---

## 4. Metric scale: DA3METRIC and NESTED at object scale, and combining with a sensor or known baseline

### Takeaway

DA3's metric models are trained on driving and room-scale data and are unreliable below about 0.5 m. The maintainer quotes about 3 percent relative error in general, but users measured more than 100 percent error at 0.25 m, under 10 percent at 0.73 m, and objects about 1.7x too large. For object scanning, scale should come from known poses, a depth sensor or one known measurement, not from DA3's metric branch.

### Cited Findings

- **Maintainer figures:**
  - On sub-2 m hand tracking, DA3METRIC-LARGE "relative error to be around 3%, which typically translates to an absolute error within 0.06 meters".
  - About 75 FPS on an A100.
  - [ISSUE 5](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/5)
- **Object-scale user measurements:**
  - A 9 cm x 16.2 cm object reconstructed as about 0.166 x 0.278 (about 1.7 to 1.8x too large) with NESTED, NESTED-1.1 and METRIC.
  - Another user: "objects at 0.25m and one with objects at 0.73m. The relative errors for 0.73 m are under 10%, while the relative error is well over 100% for the closer objects!"
  - [ISSUE 244](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/244)
- **Scaling METRIC with predicted intrinsics:** scaling DA3METRIC-LARGE with the intrinsics predicted by NESTED-1.1 gave estimates "closer to ground truth" at about 0.5 m than using the camera's own K. [ISSUE 244](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/244)
- **iPhone LiDAR comparison** (NESTED-GIANT-LARGE, tripod videos of static scenes):
  - Metric depth "differ[s] from the ground truth ... up to 3 times"; depths of static objects fluctuate between frames.
  - A per-scene linear fit to LiDAR leaves 15 to 20 cm residual at 8 m.
  - [ISSUE 202](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/202)
- **Comparisons and quirks:**
  - D435i vs DA3METRIC: 56.23 percent mean relative error. A commenter attributes it to missing focal/300 scaling and notes that "standalone Da3-metric-large metric depth is more accurate than DA3-Nested-Giant-Large". Even after `apply_metric_scaling_numpy`, another user saw "a 1.8x discrepancy in the maximum depth". [ISSUE 98](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/98)
  - DA3METRIC-LARGE "produces very crisp depth maps, often better along edges" than NESTED-1.1; that user combines METRIC depth (scaled by fx/300 with GT K) with NESTED poses. [ISSUE 199](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/199)
  - Maintainer on aerial images: "there are no metric-depth datasets captured from a top-down sky perspective ... all collected from street-view autonomous-driving platforms or indoor handheld depth cameras". [ISSUE 81](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/81)
  - DA3METRIC returns no intrinsics; the maintainer recommends DA3-Giant to estimate them or passing known K. [ISSUE 142](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/142)
- **Sensor depth as an input:**
  - `inference()` has no depth-prior input; the issue asking for sparse LiDAR priors is unanswered. [ISSUE 231](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/231)
  - ByteDance's sensor-prompted alternatives are Prompt Depth Anything (Apache-2.0 tag, LiDAR prompt) and Camera Depth Models (CC BY-NC, per-sensor models for RealSense, L515, Kinect, ZED). [HF PromptDA](https://huggingface.co/depth-anything/prompt-depth-anything-vitl); [HF CDM](https://huggingface.co/depth-anything/camera-depth-model-base)
- **Metric from a known measurement:**
  - `--rescale-height` scales any non-metric checkpoint "from one known measurement (a door, a ceiling)". [phone-video-3d-recon](https://github.com/devanjanmishra/phone-video-3d-recon)
  - DA3-Streaming's default checkpoint is NESTED-GIANT-LARGE-1.1 so that large scenes come out metric. [ISSUE 159](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/159); [download_weights.sh](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/scripts/download_weights.sh)

### Inferences

- At 0.3 to 1 m, expect DA3METRIC and NESTED scale errors of 10 percent to over 100 percent (two community reports, not a benchmark). That matches MONOCLE's own result of 36 to 68 mm off at about 1 m for DA3-Small fitted per frame.
- **Better scale sources for MONOCLE**, in order:
  1. Pass metric poses (tracker or turntable) with `align_to_input_ext_scale=True`. A single Sim(3) scale is then fitted over all views, which is far more stable than per-frame fits.
  2. Fit one global scale (or scale plus shift per frame, with robust weights) of DA3 depth to Astra depth on high-confidence pixels.
  3. Use a known baseline or object dimension.
- Per-frame independent fitting throws away DA3's main advantage, cross-view consistent relative scale.
- An Astra Pro has no released CDM. CDM variants exist only for D405, D435, L515, Kinect and ZED 2i, and CDM is non-commercial.

### Gaps

- No published benchmark measures DA3 metric accuracy at tabletop range (0.3 to 1 m). DTU in the paper is evaluated after scale alignment.
- No source measures pose-conditioned BASE with metric poses against a depth sensor at object scale.

---

## 5. The Gaussian head (feed-forward 3DGS)

### Takeaway

Only GIANT, GIANT-1.1, NESTED and NESTED-1.1 contain the 35.6M-parameter `gs_head`, which is CC BY-NC. It beats VGGT and other feed-forward splatting methods on NVS but has known bugs with given poses, metric scale and depth convention. Its output is a standard 3DGS PLY (DC colour only by default) that views in SuperSplat-type viewers. DA3 offers no meshing; community pipelines use Poisson on the point cloud.

### Cited Findings

- `model.gs_head` (35.63M parameters) exists in the GIANT-1.1 checkpoint and not in BASE or SMALL (safetensors headers). README marks GS only for GIANT and NESTED. [README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/README.md)
- **Paper Table 5** (12 context views by farthest point sampling, 270x480; PSNR / SSIM / LPIPS):
  - DA3: DL3DV 21.33 / 0.711 / 0.241; Tanks and Temples 18.10 / 0.578 / 0.311; MegaDepth 17.89 / 0.561 / 0.351.
  - VGGT: 20.96 / 0.697 / 0.253; 17.18 / 0.550 / 0.347; 16.45 / 0.500 / 0.417.
  - DepthSplat: 19.24 / 0.620 / 0.322 on DL3DV.
  - The head is GS-DPT trained on DL3DV-10K with the backbone frozen.
  - [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- **Viewing:**
  - A user whose `gs_ply` looked broken was told to "use some viewers designed for viewing 3DGS like https://playcanvas.com/supersplat/editor, instead of directly opening the 3DGS ply in meshlab". [ISSUE 200](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/200)
  - Users ask how to align exported Gaussians with the GLB point cloud (unanswered); the GLB is recentred and axis-flipped (earlier note). [ISSUE 212](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/212)
- **Quality bugs:**
  - Multi-view merged Gaussians are misaligned because the head predicts an extra position offset. Removing it fixes alignment but worsens NVS. The maintainer reproduced the misalignment in a 5-image case and recommended NESTED-1.1. [ISSUE 136](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/136)
  - The GS adapter unprojects depth as if it were ray distance while it is z-depth; even after fixing that, "GS 的位置还是混乱的" (positions still messy). [ISSUE 100](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/100); [ISSUE 247](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/247)
  - Gaussians are not rescaled by the nested metric alignment. [ISSUE 242](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/242)
  - GS fails when extrinsics are given unless the first pose is identity (earlier note). [ISSUE 46](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/46)
  - OOM above about 100 images with `infer_gs=True`. [ISSUE 40](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/40)
- **Community fix for "red/blue flashing" in DA3 GS renders:** cap spherical harmonics at degree 1 (`max_sh_degree=1`) and add a `smooth_light` trajectory (Gaussian k=11 smoothing), applied as patches to `gs_renderer.py` and `utils/export/gs.py`. [3dgs-pipeline-for-lowqualitydata](https://github.com/NishadWade/3dgs-pipeline-for-lowqualitydata)
- **Dependency:** the GS head needs gsplat, which the README installs from a CUDA build. A community fork describes "gsplat-mps integration for 3D Gaussian Splatting on Apple GPUs", in an unmerged PR. [README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/README.md); [ISSUE 49](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/49)
- **Splat-like rendering without the GS head:** an on-device scanner renders DA3 BASE points as Gaussian billboards whose footprint is the pixel's world size (`d/fx`), "so far points grow to close their gaps", at interactive frame rates. [on-device-3d-scanner](https://github.com/NorbertKlockiewicz/on-device-3d-scanner)
- **Meshing:**
  - Meshing is not part of DA3. A user asking how to turn DA3-Streaming PLYs into a real mesh got no answer. [ISSUE 159](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/159)
  - Community pipelines use "density-trimmed Poisson meshing". [phone-video-3d-recon DESIGN.md](https://github.com/devanjanmishra/phone-video-3d-recon/blob/main/docs/DESIGN.md)
  - ComfyUI nodes offer "Single image to mesh". [ComfyUI-DepthAnythingV3](https://github.com/PozzettiAndrea/ComfyUI-DepthAnythingV3)

### Inferences

- **For MONOCLE the GS head is out:** it is non-commercial, needs a 1.36B model, needs gsplat (no macOS 12 path) and is buggy with given poses. MONOCLE's TSDF plus a point-splat viewer (the on-device scanner's footprint billboards) gets most of the visual effect with BASE.
- **If GS output is ever wanted under Apache,** the practical path is the one users already take: run standard 3DGS optimization initialized from DA3 BASE depth and poses, which they report is costly and fragile (earlier note, ISSUE 117 and ISSUE 118).

### Gaps

- No quantitative object-scale evaluation of the GS head (for example on DTU or CO3D) was found.
- No source says whether the -1.1 GS head fixes the ISSUE 136 offset in general.

---

## 6. Long sequences: DA3-Streaming, chunk alignment, loop closure and memory

### Takeaway

DA3-Streaming (official, Dec 2025) runs chunks of 120 frames with 60 overlap, aligns them with dense IRLS Sim(3), closes loops with SALAD retrieval and a Sim(3) pose graph, and by default uses the 6.8 GB NESTED-GIANT-LARGE-1.1. Its published peak VRAM at 504x378 is 18.7 GB even at chunk 30, so it does not fit a 16 GB M1 as shipped. It has an Apache-2.0 Swift/MLX port for macOS 14+.

### Cited Findings

- **Default configuration** ([base_config.yaml](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/configs/base_config.yaml); [download_weights.sh](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/scripts/download_weights.sh)):
  - Chunking and loops: `chunk_size: 120`, `overlap: 60`, `loop_chunk_size: 20`, `loop_enable: True`.
  - Alignment: `align_lib: 'triton'` (or torch, numba, numpy), `align_method: 'sim3'` (or se3, scale+se3), `align_type: 'dense'`, `IRLS delta 0.1, max_iters 5`.
  - View strategy and depth: `ref_view_strategy: 'saddle_balanced'`, `depth_threshold: 15.0`.
  - Point-cloud save: `conf_threshold = np.mean(confs) * conf_threshold_coef` with coef 0.75, `sample_ratio: 0.015`.
  - Loop detection: SALAD at 336x336, similarity threshold 0.85, top_k 5.
  - Sim(3) optimizer: 30 iterations, C++ or Python.
  - Weights: DA3NESTED-GIANT-LARGE-1.1 (about 6.76 GiB) plus SALAD (about 340 MiB).
- **Code details:** the streaming code subtracts 1.0 from conf (`predictions.conf -= 1.0`), so saved confidences start at 0. The README says "the minimum value of confidence is 0". [da3_streaming.py](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/da3_streaming.py); [DA3-Streaming README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md)
- **KITTI Odometry ATE RMSE (m), overlap half the chunk, ~500 px width, loop closure:**
  - Chunk 120: DA3-Streaming 18.63 avg (10.42 without seq 01); Pi-Long 21.17 (11.81); VGGT-Long 25.60 (22.81).
  - Chunk 60: DA3-Streaming 16.83 avg (10.64).
  - Speed on A100: 8.51 FPS vs Pi-Long 3.15 and VGGT-Long 2.91.
  - [DA3-Streaming README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md)
- **TUM RGB-D ATE (m), chunk 120, overlap 60, uncalibrated:**
  - Average: DA3-Streaming 0.087 vs MASt3R-SLAM 0.060, Pi-Long 0.094, VGGT-Long 0.110, DROID-SLAM 0.163.
  - On `teddy`: DA3-Streaming 0.126, DROID 0.045, MASt3R-SLAM 0.114, Pi-Long 0.081, VGGT-Long 0.120.
  - [DA3-Streaming README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md)
- **Chunk-size trade-off (Peak VRAM GB / ATE):**
  - KITTI 504x154: chunk 120 15.9 GB / 10.42 m; 90 14.3 / 9.38; 60 12.7 / 10.64; 30 11.5 / 19.39.
  - TUM 504x378: chunk 120 28.3 GB / 0.087 m; 90 25.1 / 0.091; 60 21.2 / 0.127; 30 18.7 / 0.227.
  - [DA3-Streaming README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md)
- **Memory tips from users and maintainer:**
  - A 24 GB GPU ran out of memory by about 800 MB at chunk 120 / overlap 60 on 4K frames; 60/30 and 80/40 fit.
  - Maintainer: removing the autocast line to run "fp16 forward will save a significant amount of GPU memory, though it may introduce a small amount of quantization loss".
  - [ISSUE 159](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/159)
- **Known streaming problems:**
  - Ghosting within a chunk and local misalignment across chunks on close-range indoor wide-FOV video, because a single Sim(3) per chunk pair cannot fix spatially varying error. Appending full chunks including overlap frames doubles surfaces. Open, no maintainer reply. [ISSUE 254](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/254)
  - The request for frame-wise causal attention and KV caching (StreamVGGT style) is open. [ISSUE 286](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/286)
- **Ports and wrappers:**
  - mlx-swift-da3 (Apache-2.0) ports the DA3 model and the streaming pipeline (chunk Sim(3) IRLS alignment, SALAD loop detection, Sim(3) loop optimizer) to Swift/MLX. It requires macOS 14+, keeps SALAD in a separate GPL-3.0 package, and claims parity tests against the Python reference. [mlx-swift-da3](https://github.com/mnmly/mlx-swift-da3)
  - Before the official release, a community `da3_long.py` swapped DA3 into VGGT-Long. Its loop closure was broken, and its author noted "DA3 does not provide world_points and world_points_conf, so the VGGT-Long's approach of aligning based on high confidence points may not be the best suited here." [ISSUE 132](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/132)
- **Single-pass limits on a 16 GB GPU (V100, fp32):**
  - DA3-SMALL: 16 frames at 504, 32 at 378, 40 at 336.
  - DA3-LARGE: 8 frames at 504, 20 at 336.
  - "Ampere+ GPUs ... use bf16, roughly doubling these limits"; a 24 GB RTX 4090 does about 80 frames at 504 with DA3-LARGE.
  - [phone-video-3d-recon USAGE.md](https://github.com/devanjanmishra/phone-video-3d-recon/blob/main/docs/USAGE.md)

### Inferences

- The TUM `teddy` column in the streaming table is almost certainly fr1/teddy (the column set 360, desk, desk2, floor, plant, room, rpy, teddy, xyz is the freiburg1 suite), not MONOCLE's fr3 teddy. It is still DA3-Streaming's third-worst TUM sequence (0.126 m ATE with the Giant model), so a blobby teddy from BASE unposed is consistent with published behaviour.
- **What MONOCLE should copy from DA3-Streaming:**
  - overlap equal to half the window, not disjoint windows;
  - dense confidence-weighted IRLS Sim(3) on the overlap frames' point maps;
  - drop overlap frames from one side when fusing, or fuse into the TSDF, which already averages.
    This is cheap (alignment is CPU-able in numpy or numba) and model-independent.
- **On a 16 GB M1 with BASE at 504x378:** extrapolating from the V100 figures (SMALL 16 frames at 504 in fp32), BASE windows of about 16 views are near the practical ceiling in fp32. fp16 activations with chunked SDPA should allow more [inferred; no Apple measurement exists]. The published "chunk >= 60" advice is for Giant on long videos and is not attainable here.
- With a tracker supplying poses, overlapping pose-conditioned windows already share one frame. Sim(3) alignment then reduces to a per-window scale check, which is what ScaRF-SLAM does.

### Gaps

- No published DA3-Streaming numbers exist for BASE or SMALL, for Apple Silicon, or for object-centric short sequences.
- The mlx-swift-da3 performance and memory on Apple GPUs are not reported in its README.

---

## 7. Measured accuracy at object scale, and DA3 versus VGGT, Pi3, MapAnything and MASt3R

### Takeaway

On DTU, the only object benchmark in the paper, DA3-Giant leads unposed (1.85 mm Chamfer, AUC3 94.1). With poses DA3-Large (1.23 mm) beats Pi3 (1.72), VGGT (1.44) and MapAnything (3.97). DA3-Base is 2.87 mm unposed and 2.36 posed, behind Pi3 and VGGT unposed. Independent 2026 benchmarks broadly confirm DA3-Giant and Pi3 as the most accurate full-context models, with DA3 weaker on trajectory ATE in some regimes and running out of memory on dense inputs.

### Cited Findings

- **Paper Table 2, DTU pose AUC3 / AUC30:**
  - DA3-Giant 94.1 / 99.4, Large 70.2 / 96.7, Base 60.1 / 95.9, Small 30.6 / 91.2.
  - VGGT 79.2 / 99.8, Pi3 62.5 / 94.9, MapAnything 6.50 / 72.7, Fast3R 9.50 / 79.1, DUSt3R 4.00 / 74.3.
  - [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- **Paper Table 3, DTU Chamfer mm (w/o / w/ pose):**
  - DA3-Giant 1.85 / 1.85, Large 2.08 / 1.23, Base 2.87 / 2.36, Small 5.83 / 2.49.
  - VGGT 2.05 / 1.44, Pi3 3.28 / 1.72, MapAnything 7.91 / 3.97, Fast3R 6.88 / 8.20, DUSt3R 7.60 / 7.97.
  - CUT3R and MASt3R are discussed but not tabulated.
  - [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- **Paper Table 3, room-scale F1 (w/o / w/ pose):**
  - HiRoom: Pi3 75.8 / 85.0, MapAnything 32.4 / 69.2, DA3-Giant 85.1 / 95.6.
  - ScanNet++: Pi3 63.1 / 73.3, DA3-Giant 77.0 / 79.3.
  - [arXiv 2511.10647v1](https://arxiv.org/html/2511.10647v1)
- **SpatialBench** (2026; 19 datasets including DTU, 41 models; full-context feed-forward models compared):
  - Single-view AbsRel: VGGT 0.184, DA3-Giant 0.368, Pi3 0.478, MapAnything 0.451.
  - Sparse AbsRel / AUC@30: VGGT 0.105 / 0.700, DA3-Giant 0.095 / 0.785, Pi3 0.092 / 0.742, MapAnything 0.153 / 0.579.
  - Medium AbsRel / AUC@30 / ATE / F-score: VGGT 0.125 / 0.687 / 0.727 / 0.661; DA3-Giant 0.086 / 0.776 / 1.161 / 0.742; Pi3 0.082 / 0.749 / 0.565 / 0.649; MapAnything 0.146 / 0.579 / 1.737 / 0.420.
  - Dense: DA3-Large, DA3-Giant and DA3-Nested run out of memory; Pi3 completes (F-score 0.332).
  - [SpatialBench arXiv 2605.27367v2](https://arxiv.org/html/2605.27367v2)
- SpatialBench: full-context models including DA3-Giant and Pi3 "occupy the strongest accuracy region of the memory-accuracy trade-off", while "memory grows rapidly with sequence length". [SpatialBench arXiv 2605.27367v2](https://arxiv.org/html/2605.27367v2)
- **ScaRF-SLAM system comparison** (chunk-wise reconstruction error in m on its building-scale dataset): ScaRF (pose-conditioned DA3) 0.0198 to 0.0216; DA3-Long 0.0359 to 0.0582; VGGT(D)-SLAM2 (with DA3 swapped in) 0.0339 to 0.0683; VGGT-SLAM2 0.1513 to 0.1954. [ScaRF-SLAM arXiv html](https://arxiv.org/html/2606.00307)
- **TUM RGB-D uncalibrated ATE average:** MASt3R-SLAM 0.060 m is better than DA3-Streaming 0.087 m. [DA3-Streaming README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/da3_streaming/README.md)
- **Other 2026 results, from search snippets only (papers not read in full):**
  - A vegetation-rich reconstruction study found DA3 fastest, MapAnything best for native metric depth, and "VGGT-Omega" best for the aligned accuracy-efficiency balance. [arXiv 2611.05361](https://arxiv.org/pdf/2611.05361)
  - LoopVGGT reports VGGT, Pi3 and DA3 all improving under its training-free looping, with DA3 gaining least on depth. [arXiv 2611.38227](https://arxiv.org/pdf/2611.38227)
- **Licences of the alternatives:**
  - VGGT is non-commercial and MapAnything has Apache-2.0 weights available ("the best fallback if you need permissive weights and metric scale. Slightly behind DA3 indoors"); this is a community project's assessment. [phone-video-3d-recon DESIGN.md](https://github.com/devanjanmishra/phone-video-3d-recon/blob/main/docs/DESIGN.md)

### Inferences

- **Unposed at object scale, among commercially usable options:** BASE (2.87 mm DTU) is the best Apache DA3, and MapAnything (Apache weights per the community note) is much worse on DTU (7.91 mm unposed, 3.97 posed). DA3-BASE plus known poses is the best licence-clean object option found.
- DTU Chamfer is computed after masking with RMBG and geometric-consistency fusion (earlier note). MONOCLE's TSDF over unmasked windows is not comparable. Adopting the DTU-style pipeline (foreground mask, consistency check in at least 4 views) is how to approach the paper's mm-level numbers.

### Gaps

- No 2026 object-scale benchmark (CO3D, OmniObject3D, GSO) comparing DA3-BASE with Pi3, MapAnything or MASt3R was found. SpatialBench's per-dataset DTU rows were not reachable in the portion read.
- MASt3R is absent from DA3's tables; only TUM ATE (MASt3R-SLAM) compares them.

---

## 8. Running on Apple Silicon: speed, exports, memory, community ports

### Takeaway

There is no official Apple path. The best-documented community routes for multi-view DA3 on a Mac are:

- fixed-view-count ONNX or CoreML exports of BASE/SMALL (one is traced with torch 2.4.x, the same torch MONOCLE is stuck on);
- a ggml/C++ port (depth-anything.cpp, MIT) with a Metal backend and multi-view depth plus pose;
- an MLX-Swift port including streaming (macOS 14+, so not the target machine).

Reported MPS speeds per image are about 93 ms for BASE and 618 ms for GIANT on an unspecified Apple chip with torch 2.9.

### Cited Findings

- **MPS speeds:** "Inference throughput measured on Apple Silicon (MPS) with PyTorch 2.9.0", batch 1: DA3-Small 46 ms (22 img/s), Base 93 ms (11 img/s), Large 265 ms (3.8 img/s), Giant 618 ms (1.6 img/s). The chip is not named. The fork adds "Smart CPU/GPU preprocessing for best MPS performance" and adaptive batching; Apache-2.0. [awesome-depth-anything-3 (HF Space README)](https://huggingface.co/spaces/Aedelon/awesome-depth-anything-3); [PyPI](https://pypi.org/project/awesome-depth-anything-3/)
- **CPU preprocessing:** faster than MPS preprocessing (earlier note). [ISSUE 123](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/123)
- **ONNX on CPU** (DA3-SMALL, ONNX Runtime CPU on an M4): 224x224 92.44 ms; 392x392 279.67 ms; 504x504 506.84 ms; 672x672 1101.54 ms; 840x840 2206.96 ms (96.1 MB model). [devin-lai/Depth-Anything-3-Onnx](https://github.com/devin-lai/Depth-Anything-3-Onnx)
- **Multi-view ONNX (Heliosoph, DA3-BASE, Apache-2.0)** ([HF Heliosoph/da3-base-4view-onnx](https://huggingface.co/Heliosoph/da3-base-4view-onnx)):
  - Shape: fixed 4 views at 504x504, input `[batch, 4, 3, 504, 504]`, outputs depth, depth_conf, extrinsics (w2c, view 0 reference), intrinsics.
  - Build: opset 17, traced with "torch 2.4.x" with shims for `cartesian_prod` and `affine_inverse`.
  - Files and accuracy: fp32 394 MB matches PyTorch to 6.0e-06; fp16 198 MB within 1.1e-03.
  - View count: "a graph traced at V=2 runs at V=4 but produces silently wrong numbers".
  - No extrinsics input (no pose conditioning).
- **ExecuTorch/CoreML multi-view on iPhone** ([on-device-3d-scanner](https://github.com/NorbertKlockiewicz/on-device-3d-scanner)):
  - Exports DA3 BASE/SMALL with 8 views at 560x420.
  - Export changes: reference view pinned to "first"; RoPE position tables precomputed for the fixed view count and resolution, because `int(positions.max()) + 1` is data-dependent; pose decoding moved outside the graph.
  - iPhone 16 Pro timings: BASE CoreML fp16 CPU+GPU about 3.1 s; SMALL CoreML fp32 about 2.0 s; a 448x336 SMALL export about 0.9 s.
  - "The Neural Engine silently kills the BASE model"; exporting with `ct.ComputeUnit.CPU_AND_GPU` avoids it.
- **CoreML vs ONNX conversion:**
  - The upstream model uses a bicubic `interpolate`, unsupported by ONNX Runtime and CoreML. Muna patched it by constant folding.
  - Muna's CoreML DA3-large (metric) runs in 300 to 400 ms vs over 2000 ms on ONNX Runtime.
  - LSQzzx published a CoreML conversion fork.
  - [ISSUE 63](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/63)
- **Other export scripts and models:**
  - Conversion scripts and models: [MSch8791/da3_onnx](https://github.com/MSch8791/da3_onnx) (Apache-2.0); TensorRT ROS2 node [ika-rwth-aachen/ros2-depth-anything-v3-trt](https://github.com/ika-rwth-aachen/ros2-depth-anything-v3-trt). [ISSUE 65](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/65)
  - A user reports the onnx-community DA3 exports give unexpected results. [ISSUE 141](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/141)
  - Community CoreML builds (DA3-SMALL and BASE at 504x504, GIANT and LARGE mono) are monocular only; the GIANT build bypasses the camera, sky and GS heads. [HF mlboydaisuke/Depth-Anything-3-Base-CoreML](https://huggingface.co/mlboydaisuke/Depth-Anything-3-Base-CoreML); [HF sdkv2/DA3-GIANT-CoreML](https://huggingface.co/sdkv2/DA3-GIANT-CoreML) (from search summaries)
- **ggml port (depth-anything.cpp, MIT, 1.36k stars, last push 2026-09-07)** ([depth-anything.cpp](https://github.com/mudler/depth-anything.cpp)):
  - "from-scratch C++17/ggml port of Depth Anything 3" covering "Monocular metric depth + camera pose from a single image, plus multi-view depth+pose".
  - The full family including NESTED and the GIANT 3D Gaussians, glb/COLMAP/PLY export, and CUDA/Metal/Vulkan backends (`DA_GGML_METAL`).
  - CPU f32 1.20x and q8_0 1.31x faster than PyTorch, in half the memory, with a 99 MB quantized file.
- **MLX:**
  - mlx-swift-da3 has DinoV2 vits/b/l/g multi-view, DualDPT, ray-based camera estimation and streaming; macOS 14+. Its README tells users to download `DA3-BASE-1.1` and `DA3-SMALL-1.1`, which do not exist on HF. [mlx-swift-da3](https://github.com/mnmly/mlx-swift-da3)
  - An MLX conversion of DA3MONO-LARGE exists. [HF Jup33QE/DA3Mono-LARGE-MLX](https://huggingface.co/Jup33QE/DA3Mono-LARGE-MLX)
- **Browser:** a quantized DA3-Small ONNX (from onnx-community/depth-anything-v3-small) runs through the transformers.js `depth-estimation` pipeline in a browser depth viewer. This is monocular only; no transformers.js multi-view support was found. [HF en970/depth-anything-v3-small-onnx](https://huggingface.co/en970/depth-anything-v3-small-onnx) (search summary)
- **GGUF repos on HF:** `Asher-1/DA3_GGUF`, `Hansda/DA3-SMALL-GGUF`, `mindqtrl/DA3-LARGE-1.1-GGUF`. [HF model search "da3"](https://huggingface.co/models?search=da3)
- **fp16:**
  - The maintainer says fp16 forward saves "significant" memory with "a small amount of quantization loss". [ISSUE 159](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/159)
  - Large batches with NESTED produce noise, especially in sky regions, and shift the global depth distribution (batch 1 or 2 clean, 10/64/128 noisy); another user sees the same with the mono model. No fix posted. [ISSUE 133](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/133)

### Inferences

- MONOCLE already ships onnxruntime and is stuck on torch 2.4.1 on macOS 12. The Heliosoph recipe (opset 17, torch 2.4.x, BASE, fixed V) shows a multi-view BASE ONNX with depth, conf and poses is exportable on the same torch.
- Adding pose conditioning to such an export means also tracing the `cam_enc` path (extrinsics and FOV to camera token), which no public export does. The on-device scanner's RoPE precomputation and reference-view pinning are the needed tricks.
- depth-anything.cpp is a candidate to replace the patched torch MPS sidecar: MIT, multi-view, Metal, quantized. It is unverified whether its Metal backend runs on macOS 12 and whether it accepts input extrinsics.
- The 16-view at 504 BASE run MONOCLE does now is roughly 16 x 93 ms plus global-attention overhead per window on MPS by the fork's numbers. That is not a bottleneck; the quality limits are elsewhere.

### Gaps

- No MPS memory measurements, and no multi-view timings for a named M-series chip, were found.
- No public ONNX, CoreML or MLX export of the pose-conditioned (camera-token input) path was found.
- macOS 12 compatibility of the ggml Metal backend and of the Muna CoreML build was not stated.

---

## 9. Community tools and integrations, and what they suggest for a scanning app

### Takeaway

The useful patterns are consistent across the official Space and the best community apps:

- show cameras and per-frame points;
- give the user a confidence-percentile slider;
- drop depth-edge "flying pixels";
- dedupe overlapping views on a voxel grid;
- render points as footprint-sized splats;
- offer a two-click metric measurement;
- pick sharp, well-exposed keyframes;
- optionally merge views by ICP instead of predicted poses.

One project (AutoDA3) adds uncertainty-driven next-best-view scanning on DA3.

### Cited Findings

- **Official Space views:**
  - 3D GLB viewer with camera frustums ("Show Camera").
  - "Show Points from Frame" filter.
  - Confidence "Filter Percentage" slider.
  - Black/white background filters.
  - Per-view colourized depth tab.
  - "Measure" tab: two clicks give metric depth and 3D distance.
  - 3DGS rendered-video tab.
  - Gallery save.
  - [Space ui_components.py](https://huggingface.co/spaces/depth-anything/depth-anything-3/blob/main/depth_anything_3/app/modules/ui_components.py); [Space visualization.py](https://huggingface.co/spaces/depth-anything/depth-anything-3/blob/main/depth_anything_3/app/modules/visualization.py)
- **on-device-3d-scanner (MIT app, DA3 BASE/SMALL Apache weights; 8 photos to a scan in about 3 s)** ([on-device-3d-scanner](https://github.com/NorbertKlockiewicz/on-device-3d-scanner)):
  - Guided capture: "Circle the object with small steps ... neighboring photos should overlap a lot".
  - Filters:
    - "a confidence percentile cut";
    - "a depth-edge test" ("A pixel whose depth differs from its neighbor by more than 8% sits on an occlusion boundary");
    - "a voxel dedupe ... sized at 1/420 of the scene radius".
  - On confidence: it "is doing real work. Distant or reflective regions (a glossy laptop screen, a far wall) get low confidence ... raise it for cleaner scans of a single object".
  - "The pipeline reconstructs the whole frame of every photo, so orbiting an object gets you the object and its surroundings."
- **ComfyUI-DepthAnythingV3 (MIT, 488 stars, active Aug 2026)** ([ComfyUI-DepthAnythingV3](https://github.com/PozzettiAndrea/ComfyUI-DepthAnythingV3)):
  - Multi-view node for video-consistent depth.
  - Point clouds from multiple views "with the option to either match them (with icp) or leave them to use the predicted camera positions", plus a per-point field "to show you which view each point came from".
  - Single image to mesh; sky-mask input to the point-cloud node.
- **video2cad / phone-video-3d-recon (Apache-2.0)** ([phone-video-3d-recon](https://github.com/devanjanmishra/phone-video-3d-recon); [USAGE.md](https://github.com/devanjanmishra/phone-video-3d-recon/blob/main/docs/USAGE.md)):
  - Blur-aware keyframes; `--conf-percentile` ("raise (e.g. 55) to drop noisy geometry"); `--voxel` 0.005 for fine detail; `--max-depth` to "clip window/mirror hallucinations".
  - Gravity alignment, RANSAC planes with semantic labels, Poisson mesh, DXF floor plan.
  - `--rescale-height` for metric from one known length.
  - `recommend.py`, which inspects the GPU and video and "prints the model, resolution, frame budget, and single-pass-vs-streaming choice that will actually fit".
- **DA3-blender:** optional YOLO segmentation masks, `min_confidence` 0.5, an edge filter on by default, fp16 with patches (earlier note). [DA3-blender](https://github.com/xy-gao/DA3-blender)
- **AutoDA3:** "Official implementation of Auto3R: Automated 3D Reconstruction and Scanning via Data-driven Uncertainty Quantification based on Depth-Anything-3" (under testing, CUDA, gsplat). [AutoDA3](https://github.com/tomatoma00/AutoDA3)
- **Other integrations:**
  - VideoDepthViewer3D streams DA3 metric depth to a Three.js/WebXR viewer. [VideoDepthViewer3D](https://github.com/amariichi/VideoDepthViewer3D)
  - pyocto-map-anything converts DA3 output to OctoMap voxel scenes. [pyocto-map-anything](https://github.com/Spinkoo/pyocto-map-anything)
  - ROS2 wrappers: [GerdsenAI ROS2 wrapper](https://github.com/GerdsenAI/GerdsenAI-Depth-Anything-3-ROS2-Wrapper); [TensorRT ROS2 node](https://github.com/ika-rwth-aachen/ros2-depth-anything-v3-trt).
- The official CLI has a model-caching backend (`da3 backend`), `da3 auto` and `da3 video` with `--export-feat` feature visualization (`feat_vis`), and `depth_vis` export. [README](https://github.com/ByteDance-Seed/Depth-Anything-3/blob/main/README.md)

### Inferences

Views and tools MONOCLE could add, each grounded in a source above:

1. Camera frustum overlay coloured by window or by DA3 confidence.
2. Live confidence-percentile slider that re-filters without re-inference (the Space default is 10 percent; GLB export uses 40 percent).
3. Depth-edge (8 percent neighbour jump) and voxel-dedupe toggles before TSDF.
4. Per-view source colouring, to spot a misaligned window immediately.
5. Two-click measure when scale comes from poses or Astra.
6. Keyframe sharpness/exposure scoring in capture.
7. A capture coach ("overlap a lot, small steps, landscape, keep the object centred").
8. Uncertainty-driven next-view hints in the style of AutoDA3.
9. Footprint-sized point splats as the default preview instead of a raw cloud.

### Gaps

- AutoDA3 has no published results or licence in its README. The Auto3R paper was not located in this pass.

---

## 10. Known failure modes and reported fixes

### Takeaway

DA3's documented failure modes are mostly about scene statistics and input handling:

- plain or no background breaks poses;
- large batches add noise;
- wide FOV and fisheye images bend geometry;
- 14-pixel grid artifacts and boundary spikes appear in some models;
- moving objects, aerial views and close range break metric scale;
- convention errors make known poses hurt.

Fixes are community-reported. Maintainer answers exist only for background, model choice and conventions.

### Cited Findings

- **Plain backgrounds:**
  - NESTED "degrades significantly on no-background samples (e.x. pure black or white background), which affects camera pose estimation" (open). [ISSUE 232](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/232)
  - The maintainer elsewhere recommends black backgrounds for matted object rigs (earlier note), which is a direct conflict. [ISSUE 14](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/14)
- **Background kept even when transparent:** reconstruction of a matted image with a transparent background still contains background. Alpha is discarded by `.convert("RGB")` (earlier note). [ISSUE 215](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/215)
- **Batch size and repeated content:**
  - With 10 images in the Space, per-image depth is worse than one at a time. A static black counterweight at the same pixel position in every image merges with the object; the user asks "Is this because the black counterweight is always in the same position across each image?" [ISSUE 68](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/68)
  - Batch 10 to 128 adds noise and shifts the depth distribution. [ISSUE 133](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/133)
  - The same input gives inconsistent output (open). [ISSUE 175](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/175)
- **14x14 patch-grid artifacts:**
  - Seen with NESTED-GIANT-LARGE on the repo's SOH example, with 2 views at 280x504. The reporter "found that each strange pattern is at 14*14 resolution" and resolved it by switching to DA3-LARGE.
  - Root cause found: `api.py` set `model_name` to `da3-large` regardless of the loaded model, so the wrong config was used for a non-default checkpoint. The local fix was `self.model_name = kwargs['config']['model_name']`.
  - [ISSUE 125](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/125)
- **Edges and distortion:**
  - Edge-of-image errors with MONO and NESTED; a commenter suspects a fisheye lens. [ISSUE 151](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/151)
  - Severe "spiky artifacts along object boundaries" with DA3MONO-LARGE at `process_res` 1536 (open). [ISSUE 279](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/279)
  - Wide FOV (120°) improves when cropped to 4:3. [ISSUE 254](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/254)
  - The fisheye support request is closed. [ISSUE 106](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/106)
- **Background context:** with the MONO model, depth sharpness on trees drops sharply when the background changes from sky to ground. [ISSUE 201](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/201)
- **High resolution:** for 4000x3000 inputs, tiling and merging gives layered depth and misaligned clouds; no fix posted. [ISSUE 205](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/205)
- **Moving objects:** "it doesn't handle moving objects natively" (earlier note). [ISSUE 173](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/173)
- **Low light:** a question on low-light performance is unanswered. [ISSUE 219](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/219)
- **Known poses making results worse:**
  - Caused by misordered or camera-to-world extrinsics and fixed by converting to world-to-camera. [ISSUE 169](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/169)
  - On ScanNet, posed RGB gave inferior reconstruction plus "SVD did not converge". [ISSUE 245](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/245)
  - Two collinear images fail. [ISSUE 144](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/144)
- **API usability bugs:**
  - The CLI's `--reference_view_strategy` vs `ref_view_strategy` NameError is reported twice (#250 open). [ISSUE 250](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/250)
  - `prepare_cls_token` fails on the second inference under nested `torch.inference_mode()`. [ISSUE 266](https://github.com/ByteDance-Seed/Depth-Anything-3/issues/266)
- **Scale and position bugs:** the GS bugs and the metric focal-resolution bug are covered in sections 4 and 5 and in the earlier note.

### Inferences

- MONOCLE's teddy failure has two likely sources. First, BASE unposed poses are weak; TUM is a room-scale handheld sequence with motion blur, the regime where BASE scores AUC3 about 19 on HiRoom. Second, independent 16-view windows are stitched without overlap alignment. The splayed floor in DA3's own GLB of the same 16 views points to the first: inconsistent per-view geometry inside one window, which only a larger model or known poses fixes.
- **For a turntable with a static background, two failure modes stack:**
  - the background contradicts the motion (pose failure);
  - masked or black backgrounds can also break poses (issue #232).
    So use known turntable poses rather than predicted ones, and mask.
- The ISSUE 68 counterweight case is the same mechanism as a static turntable base or clamp visible in every frame. Mask it.

### Gaps

- No maintainer guidance on turntables, textureless objects or specular objects was found. The only reflective-surface evidence is the community note that DA3 assigns low confidence to glossy screens.
- No fix is published for the large-batch noise in ISSUE 133.
