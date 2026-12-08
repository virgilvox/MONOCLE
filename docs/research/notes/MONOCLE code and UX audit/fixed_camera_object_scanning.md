# Fixed-camera object scanning: reconstructing an object that turns in front of a still webcam

Scope: how existing systems get pose when the object moves and the camera and background stay still, which segmentation models MONOCLE can run on-device, turntable and flip-merge patterns, hand occlusion, and a recommended pipeline for MONOCLE (Electron + Python sidecar, onnxruntime 1.19 with CoreML EP, Open3D CPU, OpenCV, Apple M1 on macOS 12.7.4, Depth Anything V2 monocular depth). Licenses below were read from the repos' LICENSE files on 2026-12-07 unless noted.

## Q1. How do object-centric pipelines get pose when the object moves?

### Takeaway

Every system that works with a moving object and a still camera does the same core thing: cut the object out (mask), treat the object frame as the world frame, and estimate pose only from pixels inside the mask (features, PnP with depth, or ICP on the masked point cloud), or else get pose from a known turntable angle or markers. The static background is the enemy: it pulls whole-frame odometry toward "no motion", which is exactly MONOCLE's failure. The research-grade trackers (BundleSDF, FoundationPose) need CUDA and are non-commercial, so MONOCLE should copy their design pattern, not their code.

### Cited Findings

- BundleSDF does "6-DoF tracking of an unknown object from a monocular RGBD video sequence" while reconstructing it. Inputs are RGB, depth PNGs (mm, uint16), per-frame masks, and intrinsics; the object is "segmented in the first frame only" and propagated with a video segmenter (XMem referenced but not bundled "due to license issues"). It learns a neural object field alongside pose graph optimization, sharing information through a dynamic pool of posed memory frames; the repo bundles a LoFTR matcher and a `mycuda` folder. [BundleSDF GitHub](https://github.com/NVlabs/BundleSDF)
- BundleSDF license: NVIDIA Source Code License, section 3.3: "The Work and any derivative works thereof only may be used or intended for use non-commercially." [BundleSDF LICENSE.txt](https://raw.githubusercontent.com/NVlabs/BundleSDF/master/LICENSE.txt)
- FoundationPose: model-based (CAD) or model-free (a few reference images used to train a neural object field via `bundlesdf/run_nerf.py`). Estimates pose on the first frame, then switches to tracking. Setup requires CUDA toolkit with nvcc, PyTorch3D and NVDiffRast compiled from source; Docker recommended. License is the same NVIDIA Source Code License with the section 3.3 non-commercial limitation. [FoundationPose GitHub](https://github.com/NVlabs/FoundationPose); [FoundationPose LICENSE](https://raw.githubusercontent.com/NVlabs/FoundationPose/main/LICENSE)
- OnePose (original) is Apache 2.0. [OnePose LICENSE](https://raw.githubusercontent.com/zju3dv/OnePose/main/LICENSE)
- OnePose++ is now under a "Project Registration License (PRL) v1.0" (copyright 2026): free for research, education, evaluation, personal use; any use "by a company, organization, or other entity as part of any internal or external product" is free but must be registered via a Google Form before use begins, whether commercial or not. [OnePose++ LICENSE](https://raw.githubusercontent.com/zju3dv/OnePose_Plus_Plus/main/LICENSE)
- Gen6D is GPL-3.0. [Gen6D LICENSE](https://raw.githubusercontent.com/liuyuan-pal/Gen6D/main/LICENSE)
- Meta's "In-Hand 3D Object Scanning from an RGB Sequence" (Hampali, Hodan, Tran, Ma, Keskin, Lepetit; CVPR 2023) jointly optimizes shape and the object pose trajectory without known poses. It splits the sequence into overlapping segments, reconstructs and tracks within each segment, merges, then runs a global optimization, because "direct optimization over all shape and pose parameters is prone to fail without coarse-level initialization." Works on textured and texture-less objects. [arXiv 2211.16193](https://arxiv.org/abs/2211.16193)
- Meshroom's turntable tutorial states that features are detected on both foreground and background and a static background confuses reconstruction because only the subject moves; remedies are a plain background that is easy to mask, an ImageMasking node feeding FeatureExtraction and PrepareDenseScene, and setting FeatureMatching "Minimal 2D Motion" to 2 px so points that do not move between images are not matched. Meshroom 2025.1 added ImageSegmentation nodes, which the manual calls less reliable than color keying. [Meshroom manual, turntable](https://meshroom-manual.readthedocs.io/en/latest/tutorials/turntable/turntable.html); [Meshroom discussion 1993 (user wiring)](https://github-users.yhajoa.workers.dev/alicevision/Meshroom/discussions/1993)
- Agisoft Metashape "From Background" masks: with a fixed camera, shoot one empty-background photo; Metashape differences every frame against it with a tolerance, then aligns with "Apply masks to Key points". The article says this applies to turntable scenarios and depends on the background not changing; if the camera moved, mask the background photo fully and use "Apply masks to Tie points" instead. [Agisoft support article](https://agisoft.freshdesk.com/support/solutions/articles/31000162414)
- Apple Object Capture (WWDC21): "We recommend turntable capture to get the best results possible"; "If you would like to reconstruct the bottom of the object, flip it and continue to capture images"; the object must be rigid if flipped; "20 to 200 close-up images"; "maintain a high degree of overlap"; uncluttered background; advanced input can include "a custom segmentation mask" per PhotogrammetrySample. [WWDC21 session 10076](https://developer.apple.com/wwdc21/10076/)
- RealityKit exposes an object-masking configuration option that blocks out image regions around the object. [Apple docs, creating 3D objects from photographs](https://developer.apple.com/documentation/realitykit/creating-3d-objects-from-photographs.md)
- Apple developer forum reports: the API was described as designed for the user moving around the object; one thread reports a regression where the turntable was not excluded from the generated USDZ. [Apple forum 731599](https://developer.apple.com/forums/thread/731599); [Apple forum 718215](https://developer.apple.com/forums/thread/718215)
- Adobe Substance Sampler community: turntable capture with a changing background can make alignment "completely fail". [Adobe community thread](https://community.adobe.com/t5/substance-3d-sampler-discussions/substance-sampler-3d-capture-how-to-get-the-bottom/td-p/14589690)
- Revopoint Revo Scan: tracking modes are Feature Tracking (image texture features, for richly detailed objects), Marker Tracking (markers on or around the object, for flat featureless surfaces), and Global Marker Tracking (markers on a turntable or lazy susan captured into a saved global marker file first, then the object is scanned against it; "more accurate scanning results and smoother frame stitching"). At least five markers must face the scanner at each angle, spaced 6 to 7 cm. Auto Turntable mode sets rotation direction, interval, and total rotations from the software. [Revo Scan 6 manual](https://revopedia.revopoint3d.com/en/Revoscan/Revoscan6usermanual); [Revo Scan 5 MetroX steps](https://revopedia.revopoint3d.com/en/Revoscan/Revoscan5metrox/Scanningsteps); [Revo Scan 5 MetroX functions](https://revopedia.revopoint3d.com/en/Revoscan/Revoscan5metrox/Functions)
- Skanect: "Object" scene type uses a default 0.6 m cube bounding box; config.ini allows arbitrary box size, orientation, and position. Forum advice for turntables: shrink the bounding box so walls are not registered; stationary parts like the turntable support still get captured because they do not rotate. Larger box means lower resolution. [Structure support, scene types](https://support.structure.io/article/317-can-i-use-structure-core-with-ios); [Structure support, bounding box](https://support.structure.io/article/304-how-can-i-fully-customize-the-bounding-box); [Skanect Google Group](https://groups.google.com/g/skanect/c/yvO_X36xoq0)
- KIRI Engine "Featureless Object Mode" is built on Neural Surface Reconstruction; the user walks around the object recording steady video at top, middle, and bottom heights. Only a secondary news source was found. [Trend Hunter](https://www.trendhunter.com/trends/kiri-engine)

### Inferences

- Skanect's trick is the cheapest possible fix and maps directly onto MONOCLE's TSDF: a tight volume around the object means the static background is never integrated, and depth-based ICP inside that box tracks the object. But it still relies on depth ICP having enough geometry, and monocular depth (Depth Anything V2) is relative and frame-inconsistent, so MONOCLE needs per-frame scale alignment or a pose source that does not rely on depth alone.
- The practical pattern for MONOCLE: mask, then 2D features restricted to the mask (ORB or SIFT with `mask=` argument in OpenCV), lift matched keypoints to 3D with the depth map, solve PnP + RANSAC (`cv2.solvePnPRansac`) for object-relative camera pose, refine with point-to-plane or colored ICP on masked, cropped clouds in Open3D, integrate into a TSDF whose volume is cropped to the object. Inverting the object motion gives a "virtual camera orbiting a static object", so the existing TSDF integration code can stay.
- Meshroom's "Minimal 2D Motion" rule is a useful sanity filter even with masks: discard matches whose pixel displacement is near zero, because those are background leaking through the mask edge.
- Metashape's background-photo approach is free for a fixed webcam: capture 1 to 2 s of empty scene before the user brings the object in, then background differencing gives a strong prior mask that can seed or validate a learned segmenter.

### Gaps

- I did not verify HO-3D, HOLD, NeuS, or instant-NGP repos and licenses in this pass. instant-NGP and most NeuS variants need CUDA in my understanding, but that is unverified here.
- No primary KIRI help page on featureless mode capture or on handling rotating objects was found.
- No official Skanect "turntable mode" document was found; only forum guidance.
- Apple's WWDC24 remark about flipping a vase (session 10107) was seen only via search snippet, not fetched.

## Q2. Segmentation models for the mask: licenses, ONNX, Apple Silicon speed, box tracking

### Takeaway

For a commercially clean, on-device stack: BiRefNet (MIT, ONNX available via rembg releases) or ISNet/U2Net (Apache 2.0, ONNX) for per-frame salient-object masks, and SAM 2.1 tiny or EdgeTAM (both Apache 2.0) for "user draws a box, track it through the video". Avoid BRIA RMBG-2.0 (CC BY-NC 4.0), and note that rembg's current default model is RMBG-2.0, so using rembg with defaults silently pulls in a non-commercial model.

### Cited Findings

- rembg code is MIT. Its README now lists `bria-rmbg` (RMBG-2.0, about 1.02 GB, 1024x1024) as "The default" and says it "requires a paid agreement for commercial use"; "Model weights carry their own licenses, independent of rembg's MIT license." Available ONNX downloads include u2net, u2netp, silueta (43 MB), isnet-general-use, BiRefNet-general, BiRefNet-general-lite (Swin-tiny backbone), birefnet-dis, birefnet-hrsod, birefnet-massive, birefnet-dynamic, and SAM ViT-B quantized encoder/decoder. The fp16 BiRefNet variant is "on CPU usually slower than birefnet-general". [rembg README](https://github.com/danielgatis/rembg); [rembg LICENSE](https://raw.githubusercontent.com/danielgatis/rembg/main/LICENSE.txt)
- BRIA RMBG-2.0: "released under a CC BY-NC 4.0 license for non-commercial use"; commercial use needs an agreement with BRIA; built on BiRefNet architecture plus BRIA's proprietary data. [HF model card](https://huggingface.co/briaai/RMBG-2.0)
- BiRefNet is MIT. [BiRefNet LICENSE](https://raw.githubusercontent.com/ZhengPeng7/BiRefNet/main/LICENSE)
- U-2-Net (u2net, u2netp, silueta) is Apache 2.0; DIS (ISNet) is Apache 2.0. [U-2-Net LICENSE](https://raw.githubusercontent.com/xuebinqin/U-2-Net/master/LICENSE); [DIS LICENSE.md](https://raw.githubusercontent.com/xuebinqin/DIS/main/LICENSE.md)
- SAM 2 is Apache 2.0. MobileSAM is Apache 2.0. EfficientSAM is Apache 2.0. [SAM 2 LICENSE](https://raw.githubusercontent.com/facebookresearch/sam2/main/LICENSE); [MobileSAM LICENSE](https://raw.githubusercontent.com/ChaoningZhang/MobileSAM/master/LICENSE); [EfficientSAM LICENSE](https://raw.githubusercontent.com/yformer/EfficientSAM/main/LICENSE)
- EdgeTAM: on-device SAM 2 variant, "runs 22x faster than SAM 2", 16 FPS on iPhone 15 Pro Max without quantization (15.7 FPS video segmentation; 40.4 FPS image mode). Apache 2.0 for code and checkpoints. Video predictor accepts point or box prompts and `propagate_in_video` carries masklets through the video. Ships a CoreML export script producing image encoder, prompt encoder, and mask decoder; no ONNX mentioned. [EdgeTAM GitHub](https://github.com/facebookresearch/EdgeTAM)
- The EdgeTAM CoreML export covers the image path; its video path runs through `build_sam2_video_predictor` separately, and no CoreML export of SAM 2 memory modules was found. A community HF repo claims an EdgeTAM CoreML video package (unverified). [EdgeTAM CoreML Video (HF, community)](https://huggingface.co/AhmadYarAI/EdgeTAM-CoreML-Video)
- square-zero-labs/sam2.1-tiny-video-onnx (Apache 2.0): five fp32 ONNX graphs: vision_encoder ([1,3,1024,1024]), mask_decoder (point prompts and labels), memory_encoder, memory_attention, pointer_tpos. Tracking loop uses conditioning memory, up to six recent frame memories, and 16 object pointers. Worst per-frame IoU 0.9967 vs PyTorch on a synthetic clip. No speed or CoreML notes; built for in-browser WebGPU. Box prompts are not listed as an input. [HF model card](https://huggingface.co/square-zero-labs/sam2.1-tiny-video-onnx)
- A community model repo notes upstream SAM 2 has no published ONNX export of the video path and memory attention needed a real-valued RoPE rewrite because complex tensors have no ONNX representation. [glowskeleton/goblin-models](https://huggingface.co/glowskeleton/goblin-models)
- Hugging Face's segment-anything-2 conversion says its CoreML models run on the Apple Neural Engine (image path). [huggingface/segment-anything-2](https://github.com/huggingface/segment-anything-2)
- Cutie (XMem follow-up, "better consistency, robustness, and speed"): MIT, first-frame mask then propagation, "Tested on Ubuntu only", demo uses `.cuda()`, no ONNX export mentioned, no FPS on the README. XMem is MIT. [Cutie GitHub](https://github.com/hkchengrex/Cutie); [XMem LICENSE](https://raw.githubusercontent.com/hkchengrex/XMem/main/LICENSE)

### Inferences

- Box-to-track: SAM 2 box prompts are equivalent to two corner points with labels 2 and 3 in the original SAM prompt encoder, so the square-zero-labs point-only decoder can likely accept a box by encoding corners that way. This needs a test before relying on it.
- Simplest robust MONOCLE mask: (a) background difference against an empty-scene plate, AND (b) a salient-object model (BiRefNet-lite or ISNet) at reduced resolution, AND (c) depth gating (object is nearer than the background plane). Voting across these three cues is cheap and does not need a video tracker. Add SAM 2.1 tiny / EdgeTAM tracking only when the user draws a box, or when the hand is in frame (salient-object models will include the hand).
- Hands: salient-object models (BiRefNet, ISNet, RMBG) will typically segment hand plus object as one foreground. Separating them needs a hand segmenter or a prompted tracker with negative points on the hand.
- Memory attention dominates SAM 2 per-frame cost and is the piece least likely to map cleanly to the CoreML EP in onnxruntime 1.19; expect it to fall back to CPU. Running tracking at reduced frame rate (every 2nd or 3rd frame) and interpolating is reasonable for a scan.

### Gaps

- No measured M1 or macOS 12 latency was found for BiRefNet, ISNet, U2Net, SAM 2.1 tiny ONNX, or EdgeTAM on onnxruntime 1.19 CoreML EP. These must be benchmarked in MONOCLE.
- EdgeTAM CoreML models likely target newer CoreML/macOS versions; compatibility with macOS 12.7.4 was not verified.
- BRIA RMBG-1.4 license was not re-verified in this pass (it is BRIA's own non-commercial license per my prior knowledge; treat as non-commercial until checked on its HF card).
- Cutie CPU or MPS speed not documented.

## Q3. Turntable approaches: markers, cheap turntables, angle estimation, silhouettes

### Takeaway

A printed ChArUco board taped to the turntable top (or a ring of ArUco markers around the turntable edge) gives the object pose per frame directly via OpenCV, which is the most reliable pose source available without CUDA. Commercial scanners (Revopoint global markers, Apple's turntable-synced shutter) use exactly this kind of known-motion prior.

### Cited Findings

- OpenCV ChArUco: board pose estimation needs detected corners plus camera calibration; the board frame lies in the board plane with Z out of the board; a valid pose needs at least four ChArUco corners (per one version of the tutorial). [OpenCV 4.x ChArUco tutorial](https://docs.opencv.org/4.x/df/d4a/tutorial_charuco_detection.html)
- A US patent on characterizing pose estimators uses objects on a turntable with a ChArUco board as fiducial. [USPTO 11195303](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/11195303)
- Revopoint Global Marker Scan: place markers across a turntable or lazy susan, capture their global coordinates first, then scan the object against that file; do not move the markers if reusing the file. [Revo Scan 5 MetroX steps](https://revopedia.revopoint3d.com/en/Revoscan/Revoscan5metrox/Scanningsteps)
- Apple CaptureSample has a timed shutter mode "synced with the motion of the turntable"; Apple suggests "flip the object and do multiple turntable passes". [WWDC21 session 10076](https://developer.apple.com/wwdc21/10076/)
- Skanect forum: stationary turntable parts get captured because they do not rotate. [Skanect Google Group](https://groups.google.com/g/skanect/c/yvO_X36xoq0)

### Inferences

- Marker on the turntable: each frame, `cv2.aruco` detects the board, `estimatePoseCharucoBoard` (or `solvePnP` on board corners) gives T_cam_from_board. Since the object sits on the board, T_cam_from_object = T_cam_from_board, so camera poses in object frame are the inverses. No feature tracking on the object at all; works for textureless objects. Board corners also give metric scale, which fixes Depth Anything V2's relative-scale problem (fit scale and shift of depth to the board plane each frame).
- If the board is partly hidden by the object, fit a circle to the board center trajectory over the first frames to recover the rotation axis, then any later frame with 4+ visible corners still gives pose; frames with none can be skipped.
- A lazy susan with a printed ring of ArUco markers around the rim is the cheapest no-motor setup and keeps markers visible regardless of object size.
- Silhouette carving: with known poses from markers and masks per frame, a visual hull (voxel grid, keep voxels that project inside every mask) gives a closed outer shell that is immune to monocular depth errors. Intersecting the TSDF with the visual hull (or using the hull as a carve-away constraint during integration) removes floating depth artifacts. This is my inference; no source in this pass benchmarks it with monocular depth.

### Gaps

- No source found for cheap motorized turntable products with USB/serial control documented for third-party apps (Revopoint's turntable is controlled from Revo Scan only, per their docs).
- No source found that covers turntable rotation-axis calibration in detail.

## Q4. Flipping the object to capture the bottom: merging two passes

### Takeaway

Apple's guidance is to flip a rigid object and keep capturing (or do multiple turntable passes) and let the photogrammetry solver merge them. For a TSDF pipeline like MONOCLE's, the standard Open3D recipe is: reconstruct each pass separately in its own object frame, then register pass B to pass A with FPFH + RANSAC global registration followed by point-to-plane (or colored) ICP, then fuse.

### Cited Findings

- Apple: "flip it and continue to capture images"; object must be rigid; "flip the object and do multiple turntable passes to capture the object from all sides". [WWDC21 session 10076](https://developer.apple.com/wwdc21/10076/)
- A developer forum report says the bottom of a sneaker was always missing from a command-line reconstruction even with bottom captures. [Apple forum 682655](https://developer.apple.com/forums/thread/682655)
- Open3D global registration tutorial (0.19): voxel downsample (`voxel_size` 0.05 in the example); normals with `KDTreeSearchParamHybrid(radius=2*voxel, max_nn=30)`; 33-D FPFH with `compute_fpfh_feature(radius=5*voxel, max_nn=100)`; `registration_ransac_based_on_feature_matching` with mutual filter, `distance_threshold=1.5*voxel`, PointToPoint, `ransac_n=3`, checkers `CorrespondenceCheckerBasedOnEdgeLength(0.9)` and `CorrespondenceCheckerBasedOnDistance(1.5*voxel)`, `RANSACConvergenceCriteria(100000, 0.999)`. Alternative: `registration_fgr_based_on_feature_matching` with `maximum_correspondence_distance=0.5*voxel`. Refine with `registration_icp`, threshold `0.4*voxel`, PointToPlane, initialized from RANSAC. Example result: RANSAC fitness about 0.673, ICP fitness about 0.621, inlier RMSE about 0.0066. [Open3D global registration](https://www.open3d.org/docs/release/tutorial/pipelines/global_registration.html)
- Adobe Substance Sampler's community manager says capturing the bottom is complicated without specific tools. [Adobe community thread](https://community.adobe.com/t5/substance-3d-sampler-discussions/substance-sampler-3d-capture-how-to-get-the-bottom/td-p/14589690)

### Inferences

- The example voxel size (5 cm) is for room scans; for a hand-held object MONOCLE should scale voxel size to the object (for example 1/50 of the bounding box diagonal) and keep the tutorial's multipliers.
- Symmetric objects (cups, bottles) make FPFH + RANSAC ambiguous. Mitigations: try several RANSAC seeds and keep the result that maximizes ICP fitness and color consistency (colored ICP), or ask the user to roughly align the two passes with one drag in the UI before ICP.
- Because each pass is reconstructed from monocular depth, scale can differ between passes. Either scale both passes to the same metric reference (marker board) or estimate a similarity transform (scale + rigid) before ICP.
- Separate TSDFs per pass, registered meshes fused via point cloud merge and Poisson reconstruction, is simpler and more robust than re-integrating pass B frames into pass A's TSDF.

### Gaps

- No primary documentation found on how RealityScan, KIRI, or Meshroom specifically merge flipped passes (beyond Apple's "keep capturing" advice and standard SfM).
- Colored ICP tutorial page was not fetched in this pass.

## Q5. Hand occlusion in in-hand scanning

### Takeaway

Classic real-time in-hand scanners simply discard the hand pixels; newer research adds priors to fill the hand-occluded areas. For MONOCLE the practical approach is to remove hand pixels from the mask, integrate only object pixels, and rely on the user re-gripping so every surface is seen unoccluded at least once.

### Cited Findings

- Weise et al. built a real-time in-hand scanning system, later extended with online loop closure; those systems discard the hand. Tzionas and Gall instead track hand motion as an extra cue for textureless objects. [Tzionas and Gall, 3D Object Reconstruction from Hand-Object Interactions](https://ar5iv.arxiv.org/html/1704.00529)
- Methods ignoring occlusion "result in incomplete surfaces in the hand-occluded part of the object"; one monocular RGB method adds amodal mask priors and contact constraints. [arXiv 2312.16425](https://arxiv.org/abs/2312.16425v1)
- Meta's in-hand RGB scanning work avoids using hand poses because they "cannot be reliably estimated under occlusion in case of dynamic grasps". [arXiv 2211.16193](https://ar5iv.labs.arxiv.org/html/2211.16193)
- Search results surfaced a 2026 paper proposing occlusion-aware 2DGS (OA-2DGS) with a loss to suppress hand regions for in-hand object scanning, and a 2026 robotic in-hand reconstruction paper (AURORA). Seen only via search snippets, not fetched; treat as unverified. [arXiv 2611.33824](https://arxiv.org/pdf/2611.33824); [arXiv 2609.08493](https://arxiv.org/pdf/2609.08493)

### Inferences

- Hand removal options on M1 without CUDA: a prompted tracker (SAM 2.1 tiny / EdgeTAM) seeded on the object with negative points on the hand; or skin-color plus a hand landmark model to build a hand mask and subtract it. Either way, features and depth inside the hand mask must be excluded from pose estimation, otherwise the hand (which moves differently from the object during re-grips) corrupts tracking.
- Re-grip moments are the biggest risk: the hand and object can move independently. Treat a sudden drop in inlier count as a "pose lost" event and require relocalization against keyframes before integrating again.
- A turntable avoids the hand problem entirely, which argues for making it the recommended high-quality path.

### Gaps

- No license or Apple Silicon runtime data gathered for hand segmentation or landmark models in this pass.
- HOLD (CVPR 2024) and HO-3D were not fetched.

## Q6. Recommendation for MONOCLE

### Takeaway

Default "keep the camera still, turn the object" mode should be object-centric: plate the empty background, mask the object (background difference + BiRefNet/ISNet + depth gate, optionally SAM 2.1 tiny/EdgeTAM box tracking), estimate object pose from in-mask features lifted by depth with PnP-RANSAC, refine with ICP on masked clouds, integrate into an object-cropped TSDF, and offer a marker-turntable path for best quality and a flip-and-merge step with Open3D FPFH + RANSAC + ICP. "Move the camera" mode keeps the current whole-frame ORB odometry + TSDF, plus keyframe relocalization and loop closure.

### Cited Findings

- Background plate masking for fixed cameras works in commercial practice. [Agisoft support article](https://agisoft.freshdesk.com/support/solutions/articles/31000162414)
- Static background breaks matching unless masked; ignore near-zero-motion matches. [Meshroom manual, turntable](https://meshroom-manual.readthedocs.io/en/latest/tutorials/turntable/turntable.html)
- Tight bounding volume prevents background integration in TSDF scanners. [Skanect Google Group](https://groups.google.com/g/skanect/c/yvO_X36xoq0)
- Segment-wise reconstruction then global optimization is the research-validated pattern for moving objects. [arXiv 2211.16193](https://arxiv.org/abs/2211.16193)
- Two-pass merge recipe. [Open3D global registration](https://www.open3d.org/docs/release/tutorial/pipelines/global_registration.html)

### Inferences

Ranked by feasibility on M1 / macOS 12 / no CUDA:

1. Highest feasibility, highest quality: Marker turntable mode. Print a ChArUco board (MONOCLE can generate the PDF), put it on a lazy susan. Pose from `cv2.aruco` per frame; metric scale from the board; depth scale-shift fit to the board plane; mask from background plate + depth gate above the board plane. TSDF integration with known poses, then optional visual hull carve. All OpenCV/Open3D CPU, Apache 2.0 / MIT stacks. No ML needed for pose.
2. High feasibility: Markerless fixed-camera mode (the new default). Steps: (a) 1 to 2 s empty-scene plate at start; (b) per-frame mask = vote of background difference, BiRefNet-general-lite or ISNet ONNX (MIT / Apache 2.0) at about 512 px, and depth gate; (c) ORB or SIFT keypoints with the mask passed to the detector, drop matches with near-zero pixel motion; (d) lift to 3D with scale-aligned depth, `solvePnPRansac` between current frame and nearest keyframes; (e) refine with Open3D point-to-plane or colored ICP on masked clouds; (f) keyframe graph with loop closure when the object comes back to its start orientation; (g) TSDF volume cropped to the object's 3D bounding box from the first frames. Express everything as virtual camera poses around a static object so existing TSDF code is reused.
3. Medium feasibility: Prompted tracking upgrade. User draws a box on frame 0; SAM 2.1 tiny video ONNX (Apache 2.0) or EdgeTAM (Apache 2.0, CoreML export) propagates the mask and can exclude the hand with negative points. Needs benchmarking; memory attention may run on CPU under onnxruntime 1.19.
4. Medium feasibility: Flip-and-merge. Reconstruct pass A (upright) and pass B (flipped) separately, align with FPFH + RANSAC + ICP (Open3D, voxel scaled to object), with a manual coarse-align fallback for symmetric objects, then fuse and remesh.
5. Low feasibility / avoid: BundleSDF, FoundationPose (NVIDIA non-commercial, CUDA build), Gen6D (GPL-3.0), OnePose++ (registration required for any project use), RMBG-2.0 and rembg's default model (CC BY-NC 4.0). Neural SDF methods (NeuS, instant-NGP) are not practical on M1 CPU in an interactive scanner.

What "move the camera" mode should keep:

- Whole-frame ORB visual odometry is correct there because the scene is static; keep it, but still apply the object mask for TSDF integration so only the object is fused, and add a static-scene check (if most matched features show near-zero motion while the masked object shows motion, warn the user they are in the wrong mode or auto-switch).
- Shared modules between modes: mask provider, depth scale alignment, keyframe store, ICP refinement, TSDF integrator, flip-merge. Only the pose source differs (whole-frame VO vs in-mask PnP vs marker board), which suits a pluggable "pose source" interface.

### Gaps

- No measured end-to-end frame rates for this pipeline on M1; all speed claims need local benchmarks.
- Depth Anything V2's frame-to-frame scale consistency on a rotating object was not researched here and is the largest technical risk for options 2 to 4 without markers.
