# WebGPU, WASM or Rust for MONOCLE's real-time scanning core

Scope: where projective ICP, TSDF integration, raycasting, mesh extraction, image filtering, feature tracking and depth-model inference should run, given Electron 33 (Chromium 130) on an M1 with macOS 12.7, plus Windows x64 and Linux. Researched 2026-12-11.

Read this together with `docs/research/research_notes/Real time fusion and depth models/local_webgpu_measurements.md`. That note has WebGPU TSDF kernel timings that a sibling researcher measured on the owner's M1 inside MONOCLE's Electron 33 build. These notes cite those numbers as "local".

Repo context checked for this note:

- `apps/desktop/src/renderer/src/workers/depthWorker.ts` runs Depth Anything V2 Small, or DA3 Small, on onnxruntime-web WebGPU inside a dedicated worker. Frames arrive as transferable ImageBitmaps and depth leaves as a transferable Float32Array.
- `apps/desktop/src/main/sidecar.ts` speaks JSON-RPC over stdio.
- `sidecar/monocle_sidecar/live.py` takes webcam frames as image file paths (`add_frame(image_path)`).
- `sidecar/monocle_sidecar/sensors/wire.py` already uses a binary, length-prefixed framing for Astra depth.

## Prior art: KinectFusion, TSDF and voxel fusion on WebGPU or wgpu, GPU marching cubes and surface nets, GPU TSDF raycasting

### Takeaway

I found no open-source KinectFusion or TSDF fusion that runs on WebGPU in a browser. The nearest pieces are:

- Will Usher's WebGPU marching cubes, which is close to native Vulkan speed.
- A young Rust/wgpu crate, threecrate-gpu, with TSDF integration and ICP in WGSL.
- Native GPU KinectFusion lineages: the original paper, InfiniTAM and SLAMBench's kfusion.

MONOCLE would be writing the first browser KinectFusion it can point to. The kernels are simple and well documented, and the local M1 test shows they work.

### Cited Findings

- **No browser KinectFusion or TSDF repo turned up.**
  - A web search for "WebGPU TSDF fusion" found only CUDA and CPU TSDF code plus one Rust/wgpu crate ([search result set incl. andyzeng/tsdf-fusion](https://www.github.com/andyzeng/tsdf-fusion/blob/master/old-version); [threecrate-gpu tsdf.rs](https://docs.rs/threecrate-gpu/0.6.0/src/threecrate_gpu/tsdf.rs.html)).
  - A search for a KinectFusion WebGPU or wgpu port found only the WebGPU spec and the original paper ([KinectFusion UIST 2011](https://courses.cs.washington.edu/courses/cse590v/11au/KinectFusionUIST2011.pdf)).
  - GitHub repository searches (`gh search repos`) returned zero repositories for "tsdf webgpu", "kinectfusion webgpu", "kinect fusion wgpu", "tsdf wgpu" and "surface nets webgpu". These are exact-phrase searches over repo metadata. The API rate-limited me partway through, so treat this as indicative only.
- **threecrate-gpu (Rust, wgpu, v0.12.1).**
  - Modules: `tsdf` (`create_tsdf_volume`, `gpu_tsdf_integrate`, `gpu_tsdf_extract_surface`), `icp` (`gpu_icp`), `normals`, `filtering` (statistical and radius outlier removal, voxel grid), `nearest_neighbor`, `segmentation` (RANSAC plane), and a mesh and point renderer ([docs.rs threecrate_gpu](https://docs.rs/threecrate-gpu/latest/threecrate_gpu/)).
  - Its integration runs a WGSL compute shader, `shaders/tsdf_integration.wgsl` ([threecrate-gpu tsdf.rs source](https://docs.rs/crate/threecrate-gpu/0.7.0/source/src/tsdf.rs)).
  - The docs make no performance claims, and I could not confirm a license or maturity.
- **WebGPU marching cubes, Will Usher (2024).**
  - Four 256^3 datasets (16.77M cells). Whole-pipeline times: 40.8 to 54.4 ms on an M2 Max in WebGPU, and 31 to 37.5 ms on an RTX 3080 in WebGPU against 27.45 to 33.43 ms in native Vulkan.
  - On the 3080, WebGPU is within about 3 to 6% of Vulkan on three datasets and 37% slower on Aneurysm.
  - The author calls it "very close to the native Vulkan version". There is no per-stage breakdown and no M1 number.
  - Repos: [Twinklebear/webgpu-marching-cubes](https://github.com/Twinklebear/webgpu-marching-cubes) and [Twinklebear/vulkan-marching-cubes](https://github.com/Twinklebear/vulkan-marching-cubes). Source: [Will Usher, WebGPU Marching Cubes](https://www.willusher.io/graphics/2024/04/22/webgpu-marching-cubes).
- **Usher and Pascucci (LDAV 2020).** They built a GPU-driven, block-compressed isosurface extraction pipeline in WebGPU for very large volumes in the browser ([teraweb-ldav20.pdf](https://www.sci.utah.edu/~will/papers/teraweb-ldav20.pdf); [arXiv 2009.03254](https://ar5iv.arxiv.org/html/2009.03254)).
- **Smaller WebGPU and wgpu meshing code:**
  - conorpo/marching-cubes-webgpu, a 4-star course project updated 2026-11-01 (from the `gh search repos` query above).
  - A wgpu marching cubes module in the sci-form crate ([sci-form marching_cubes.rs](https://docs.rs/sci-form/0.11.2/src/sci_form/gpu/marching_cubes.rs.html)).
  - The mesh-gpu crate ships a WGSL surface nets shader, but its own benchmarks put GPU surface nets at 0.03 to 0.37x the speed of CPU. It recommends the CPU `fast-surface-nets` crate for typical meshes ([mesh-gpu surface_nets.rs](https://docs.rs/mesh-gpu/0.2.0/src/mesh_gpu/surface_nets.rs.html); [mesh-gpu 0.2.0](https://docs.rs/crate/mesh-gpu/0.2.0)).
- **fast-surface-nets (Rust, CPU).** About 20 million triangles per second on one core of a 2.5 GHz Intel Core i7. It uses small lookup tables and glam SIMD. Latest release 0.2.1, January 2025 ([lib.rs fast-surface-nets](https://lib.rs/crates/fast-surface-nets); [GitHub bonsairobo/fast-surface-nets-rs](https://github.com/bonsairobo/fast-surface-nets-rs)).
- **Original KinectFusion (Newcombe et al. 2011).**
  - Integration is memory-bound: "over 65 gigavoxels/second (≈ 2ms per full volume update for a 512^3 voxel reconstruction)". The SDF value and weight are each stored in 16 bits, and "as few as 6 bits are required for the SDF value".
  - Raycasting that skips empty space by the truncation distance gives about a 6x speedup (70 against 10 marching iterations).
  - Fusion uses raw depth. The bilateral-filtered depth is used only for tracking.
  - Source: [Newcombe et al., ISMAR 2011](https://www.cs.princeton.edu/courses/archive/fall16/cos526/papers/newcombe11.pdf). I extracted the text from the PDF; the GPU model is not in the extracted text.
- **SLAMBench kfusion.**
  - Setup: 256^3 volume, 640x480 input halved to 320x240, integration every 2 frames.
  - Sequential C++ share of frame time: raycast 35.87%, bilateralFilter 33.68%, integrate 12.85%, renderVolume 9.18%, track 4.72%, reduce 2.99%.
  - Throughput: 135 FPS on a desktop NVIDIA TITAN, about 22 FPS on Jetson TK1, 5.46 FPS on Mali-T628. OpenMP CPU-only runs reach 0.8 to 2.76 FPS on ARM boards.
  - The paper notes that reduce and track scale poorly on many-core devices.
  - Source: [SLAMBench, arXiv 1410.2167](https://ar5iv.arxiv.org/html/1410.2167).
- **InfiniTAM (voxel block hashing).** It tracks and integrates IMU-augmented 320x240 depth at up to 47 Hz on an NVIDIA Shield tablet and 20 Hz on an iPad Air 2. The repo lists Metal among its languages ([Kähler et al. 2015](https://typeset.io/pdf/very-high-frame-rate-volumetric-integration-of-depth-images-3ux8h8bxv8.pdf); [InfiniTAM mirror](https://github.com/AndreiBarsan/InfiniTAM); [InfiniTAM framework paper](https://arxiv.org/pdf/1410.0925)).
- **Metal-native iOS KinectFusion.** A blog links sjy234sjy234/KinectFusion-ios, which has TSDF, ICP and marching cubes modules. I did not verify whether it uses Metal ([CSDN post](https://damodev.csdn.net/6aa3c2bc1a35784c8420bb5b.html)). A 2018 thesis covers TrueDepth and Metal TSDF on iOS ([core.ac.uk thesis](https://core.ac.uk/download/161963248.pdf)).
- **Python KinectFusion references:** [JingwenWang95/KinectFusion](https://github.com/JingwenWang95/KinectFusion) (PyTorch) and [VladimirYugay/KinectFusion](https://github.com/VladimirYugay/KinectFusion) (C++).

### Inferences

- **Usher's MC numbers are whole-pipeline, full-volume extractions.** The M1 GPU has 8 cores and about 68 GB/s of bandwidth, against roughly 38 cores and 400 GB/s on an M2 Max (the M1 figures are sourced in the next section; the M2 Max figures are from background knowledge, unverified here). So full 256^3 marching cubes on the M1 would likely take well over 50 ms. That rules out per-frame full extraction. The live view should be a raycast of the TSDF, and meshes should be extracted on demand or incrementally for dirty blocks.
- **The 2011 "65 gigavoxels/s" figure only works because voxels outside the camera frustum skip their memory traffic.** Full read and write of 512^3 x 4 bytes in 2 ms would need about 500 GB/s, which no GPU of that era had. A WebGPU port should early-out on voxels that project outside the image before touching the TSDF.
- **There is no WebGPU KinectFusion to copy.** The closest drop-in starting points are Usher's MC (WGSL, MIT-style academic code, license not checked) and threecrate-gpu's WGSL integrate and ICP shaders. Both would need review before reuse.

### Gaps

- No measured numbers for threecrate-gpu, sci-form MC or conorpo's project.
- I could not confirm whether any WebGPU TSDF raycaster exists as a standalone open-source project. TSDF raycasting appears only inside native systems (KinectFusion, InfiniTAM).
- The GPU used in the 2011 KinectFusion timings was not in the extracted text.

## WebGPU compute capability in Chromium 130 on Apple M1, with realistic TSDF throughput

### Takeaway

On the owner's M1 in Electron 33:

- WebGPU grants 4 GiB buffers, 32 KiB workgroup memory, shader-f16 and timestamp queries.
- It does not have subgroups; those need Chromium 134, which is Electron 35.
- Dense 256^3 integrate plus naive raycast costs about 11 ms per 640x480 frame, already at the memory-bandwidth limit.

256^3 KinectFusion at 30 fps is feasible. Dense 512^3 per frame is not.

### Cited Findings

- **Local adapter on the owner's M1 (Electron 33, macOS 12.7.4).**
  - Vendor `apple`, architecture `common-3`.
  - Features: `shader-f16`, `timestamp-query`, `float32-filterable`, `bgra8unorm-storage`, `dual-source-blending` and others. No `subgroups`.
  - Limits when requested: `maxBufferSize` 4 GiB, `maxStorageBufferBindingSize` 4 GiB minus 4 bytes, `maxComputeWorkgroupStorageSize` 32 KiB, `maxComputeInvocationsPerWorkgroup` 1024.
  - Source: local, `docs/research/research_notes/Real time fusion and depth models/local_webgpu_measurements.md`.
- **Population data for Macs.**
  - `maxComputeWorkgroupStorageSize` is at least 32768 bytes on 99% of Mac OS reports ([web3dsurvey](https://web3dsurvey.com/webgpu/limits/maxComputeWorkgroupStorageSize/platform/Mac%20OS)).
  - `maxStorageBufferBindingSize` is at least 2,147,483,647 on 67% of Apple-GPU reports and at least 536,870,912 on 100% ([web3dsurvey](https://web3dsurvey.com/webgpu/limits/maxStorageBufferBindingSize/platform/Mac%20OS)).
  - shader-f16 is supported on 99.96% of Apple GPU reports ([web3dsurvey shader-f16](https://web3dsurvey.com/webgpu/features/shader-f16/platform/Mac%20OS)).
- **Default limits and atomics.**
  - Defaults are 128 MiB `maxStorageBufferBindingSize` and 256 MiB `maxBufferSize`. Larger values must be requested in `requestDevice` ([W3C WebGPU spec, limits](https://www.w3.org/TR/webgpu/#limits); [Safari vs Chrome limits report](https://bugs.webkit.org/show_bug.cgi?id=270079)).
  - WGSL atomics exist only for `i32` and `u32` in storage and workgroup memory. There are no float atomics ([WGSL spec, atomic types](https://www.w3.org/TR/WGSL/#atomic-types)).
- **Feature timeline.**
  - 16-bit floats in WGSL arrived in Chrome 120 ([New in WebGPU 121 index](https://developer.chrome.com/blog/new-in-webgpu-121)).
  - Timestamp queries arrived in Chrome 121, quantized to 100 microseconds unless the "WebGPU Developer Features" flag is on ([New in WebGPU 121](https://developer.chrome.com/blog/new-in-webgpu-121)).
  - Subgroups shipped in Chrome 134, with f16 usable alongside them. Google Meet measured 2.3 to 2.9x speedups on matrix-vector shaders ([New in WebGPU 134](https://developer.chrome.com/blog/new-in-webgpu-134)).
  - The `subgroup_id` and `num_subgroups` built-ins arrived in Chrome 144 ([New in WebGPU 144](https://developer.chrome.com/blog/new-in-webgpu-144.md.txt)).
  - The `linear_indexing` built-ins arrived in Chrome 147-148 ([New in WebGPU 147-148](https://developer.chrome.com/blog/new-in-webgpu-147-148.md.txt)).
- **Electron to Chromium mapping.** Electron 33 = M130 (EOL Apr 28, 2025), 34 = M132, 35 = M134, 36 = M136, 37 = M138, 38 = M140, 39 = M142, 40 = M144, 41 = M146, 42 = M148, and 43 = M150 (tentative EOL Jan 5, 2027) ([Electron release schedule](https://releases.electronjs.org/schedule)).
- **Local M1 WebGPU TSDF timings.**
  - Dense f32 TSDF plus f32 weight, 640x480 depth, naive kernels.
  - 128^3 (17 MB): integrate 0.74 ms, raycast 3.29 ms.
  - 256^3 (134 MB): integrate 3.98 to 4.26 ms, raycast 6.65 to 6.73 ms.
  - Source: local, same file.
- **M1 hardware.** The GPU has 8 cores and up to 2.6 TFLOPS. Memory is LPDDR4X-4266 on a 128-bit bus, about 67 to 68 GB/s depending on source ([Apple at Work M1 Overview](https://images.apple.com/by/business/mac/pdf/Apple-at-Work-M1-Overview.pdf); [TechARP M1 review](https://www.techarp.com/computer/apple-m1-soc-review/?amp=1); [flopper.io M1](https://flopper.io/gpu/apple-m1/spec-sheet)).
- **Python/Open3D CPU baseline on the same M1.** Open3D legacy RGB-D odometry takes about 260 ms per depth-camera frame. The webcam live preview takes about 1.2 s per frame (local, same file).
- **Open3D tensor TSDF.** The docs quote about 25 Hz for the optimized prototype without naming hardware, and about 100 Hz on a GTX 1070 with custom kernels ([Open3D TSDF integration tutorial](https://www.open3d.org/docs/latest/tutorial/t_reconstruction_system/integration.html)).
- **Dispatch overhead.**
  - A withdrawn arXiv paper (superseded by 2608.08730) put the WebGPU API cost alone at 24 to 36 µs per dispatch on Vulkan and 32 to 71 µs on Metal. It found a 2.2x spread between implementations on Metal, and 53% higher throughput from kernel fusion on Vulkan ([arXiv 2604.02344 abstract](https://arxiv.org/abs/2604.02344)).
  - The superseding paper concludes that, for single-stream inference, reducing dispatch count matters more than kernel quality. It gives no numbers in the abstract ([arXiv 2608.08730](https://arxiv.org/abs/2608.08730)).
- **Browser against native on the same WGSL.** On an M2 Pro, wgpu-native on Metal ran 326.5 gen/s against 170.3 gen/s in Chrome WebGPU, a 1.92x browser overhead, for a sequential 1,500-step dispatch-heavy workload. A parallel workload tied. This is a single-author blog post, so treat it as unverified ([dev.to, fused 1500 dispatches](https://dev.to/barisgunaydin/i-fused-1500-gpu-dispatches-into-one-heres-what-happened-39op)).

### Inferences

- **256^3 integrate is already bandwidth-bound.** A dense f32 pair is 8 bytes read and 8 bytes written per voxel, about 268 MB per frame. At about 68 GB/s that is about 3.9 ms, which matches the measured 4.0 to 4.3 ms. More ALU tuning will not help.
- **What 512^3 costs** (computed, not measured).
  - Packing distance and weight as two 16-bit values in one `u32` with `pack2x16float` (core WGSL, no extension) halves traffic. So does f16 storage under `shader-f16`. Either gives about 2 ms at 256^3, and the paper says 16 bits suffice.
  - Dense 512^3 is 134M voxels: 537 MB at 4 bytes per voxel, 1.07 GB at 8 bytes. Integrate traffic would be about 16 ms or 31 ms per frame, before raycast and ICP.
  - So 512^3 needs frustum culling, a sparse block or hash structure (InfiniTAM style), or integration at a reduced rate.
- **Raycast at 256^3 (6.7 ms naive) should fall toward 2 ms or less** with empty-space skipping by the truncation distance (the paper's roughly 6x) and trilinear sampling. This is unmeasured.
- **Projective ICP fits under the M1 limits without subgroups.**
  - A per-pixel pass writes 27 floats: 21 for the upper triangle of the 6x6 matrix, 6 for the vector, plus residual and count.
  - A 256-thread workgroup tree reduction needs 256 x 27 x 4 = 27,648 bytes of workgroup memory, which fits the 32 KiB limit. 512 threads would not.
  - Subgroups (Electron 35+) would shrink this further.
  - With about 19 iterations over 3 pyramid levels at 2 to 3 dispatches each, dispatch overhead alone is about 2 to 4 ms at the 32 to 71 µs Metal figure.
  - Solving the 6x6 system on the GPU in one thread avoids a CPU readback per iteration, so the whole frame can be encoded in one submission.
- **A rough per-frame budget at 256^3 on the M1:** about 2 to 4 ms integrate, 2 to 7 ms raycast, about 3 to 8 ms for the pyramid, bilateral filter and ICP. That totals 10 to 20 ms, which fits a 33 ms frame. These are estimates; only integrate and raycast are measured.
- **Do not port 256^3 fusion to Python/Open3D CPU.** On the same M1 its odometry alone is about 25x slower (260 ms) than the whole projected WebGPU frame.

### Gaps

- No measured Metal-native (MSL) TSDF numbers on an M1 for a direct WebGPU against Metal comparison. Usher's Vulkan comparison is on NVIDIA.
- No published numbers for Chrome's `mapAsync` readback latency on macOS.
- The full numeric tables of arXiv 2608.08730 were not read, so Apple-specific per-dispatch numbers are unconfirmed. The withdrawn version did not name the Apple chip.

## Running depth models in the renderer at real-time rates

### Takeaway

On this M1, onnxruntime-web WebGPU is already the fastest depth runtime: 115 ms at 308 px fp16, about 8 to 9 fps. That beats the sidecar's CPU and Core ML paths but is not 30 fps.

onnxruntime-web can keep outputs on the GPU and exposes its `GPUDevice`, so fusion kernels can consume model depth with no copies if they live in the same worker. WebNN is not an option on macOS 12. Transformers.js adds pipeline overhead without a speed advantage.

### Cited Findings

- **Local M1 numbers** (from `docs/baseline/README.md`, quoted in the local note):

  | Runtime                 | DA V2 Small, 308 px | DA V2 Small, 518 px |
  | ----------------------- | ------------------- | ------------------- |
  | Sidecar onnxruntime CPU | 284 ms              | 901 ms              |
  | Sidecar Core ML         | 490 ms              | 1343 ms             |
  | Renderer WebGPU fp16    | 115 ms              | not measured        |

  Source: local, same file.

- **Transformers.js leaderboard** (headless Chrome 140, Linux, NVIDIA A10G, onnx-community/depth-anything-v2-small, fp32, batch 1, full pipeline):
  - WebGPU warm inference p50 159 ms (p90 169 ms).
  - WASM on 32 cores p50 7,718 ms.
  - Source: [whitphx transformersjs-performance-leaderboard-results, depth-estimation](https://huggingface.co/datasets/whitphx/transformersjs-performance-leaderboard-results/tree/main/depth-estimation). I read the raw JSON files `web_warm_webgpu_fp32_b1_chromium_32c_8gb.json` and `web_warm_wasm_fp32_b1_chromium_32c_8gb.json`.
- **No published Apple M1 or M2 browser fps figure for Depth Anything V2 Small turned up.** Demos exist without timings: [Xenova webgpu-depth-anything-v2](https://huggingface.co/spaces/Xenova/webgpu-depth-anything-v2/tree/main), [webnn depth-estimation-video](https://huggingface.co/spaces/webnn/depth-estimation-video/blob/main/src/index.html), and [a DEV write-up using Q4F16](https://dev.to/martindelophy/building-cinematic-depth-in-the-browser-with-depth-anything-v2-small-and-webgpu-1k07).
- **onnxruntime-web IO binding** ([ORT WebGPU EP tutorial](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html)).
  - `ort.Tensor.fromGpuBuffer(buffer, {dataType, dims})` feeds a GPU buffer as input.
  - `preferredOutputLocation: 'gpu-buffer'` keeps outputs on the GPU, globally or per output.
  - The app can get the device with `ort.env.webgpu.device` and allocate its own buffers with `COPY_SRC | COPY_DST | STORAGE`, sizes rounded to 16 bytes.
  - User-created GPU tensors do not own their buffer. ORT-created output tensors do, and need `dispose()`.
- **ORT environment options** ([ORT env flags and session options](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html)).
  - `env.webgpu.device` and `env.webgpu.adapter` are documented for reading after session creation. `adapter` can be set before the first session. The page does not say an app can inject its own `GPUDevice`.
  - `enableGraphCapture` replays captured kernels when the model has static shapes and every kernel runs on WebGPU.
  - WASM multithreading needs `crossOriginIsolated`.
- **ORT deprecations and the native EP.**
  - onnxruntime 1.29.0 "announced the deprecation of WebGL and JSEP. The native WebGPU EP is the recommended path going forward" ([onnxruntime v1.29.0 release](https://github.com/microsoft/onnxruntime/releases/tag/v1.29.0)).
  - The native WebGPU EP is C++ on Dawn. It runs on Metal (macOS), D3D12 or Vulkan (Windows) and Vulkan (Linux), and shares a host app's existing Dawn device through `webgpuInstance` and `webgpuDevice` pointers ([ORT WebGPU EP docs](https://onnxruntime.ai/docs/execution-providers/WebGPU-ExecutionProvider.html)).
- **ORT and subgroups.** ORT began requesting subgroups when available in 2024. Measured ORT subgroup matmul gains are hardware-specific, about 12.7% on Intel Xe-3LPG ([ORT commit via semanticdiff](https://app.semanticdiff.com/gh/microsoft/onnxruntime/commit/02789a58014446207d43eaba09fa3b043e23074a); [Chrome I/O 24 Web AI post](https://developer.chrome.com/blog/io24-webassembly-webgpu-2)).
- **WebNN.**
  - The Chrome origin trial was delayed and re-enabled for M147 to M149. Android is excluded ([blink-dev OT update](https://mid.mail-archive.com/blink-dev@chromium.org/msg15748.html); [blink-dev delay](https://go.mail-archive.com/blink-dev@chromium.org/msg15933.html); [Android exclusion](https://mid.mail-archive.com/blink-dev@chromium.org/msg15857.html)).
  - A WebNN docs draft says the Core ML path applies only to macOS 14.4 or later on Apple Silicon. Older macOS falls back to TFLite plus XNNPACK on the CPU ([webnn-docs PR 34](https://github.com/webmachinelearning/webnn-docs/pull/34/files)).
  - W3C minutes from May 2026 still describe WebNN as in origin trial ([W3C WebML minutes 2026-05-28](https://www.w3.org/2026/05/28-webmachinelearning-minutes.html)).

### Inferences

- **WebNN is not usable for MONOCLE on the owner's machine.** It is not shipped in Chromium 130, and its Core ML path needs macOS 14.4 or later.
- **Transformers.js wraps the same onnxruntime-web.** The 159 ms A10G figure includes CPU pre- and post-processing. Calling ORT directly, as `depthWorker.ts` already does, is the faster path.
- **Zero-copy model-to-fusion is possible only inside one worker.**
  - Create the ORT session first, take `ort.env.webgpu.device`, and build the fusion pipelines on that same device. Request `preferredOutputLocation: 'gpu-buffer'` and bind the depth output buffer directly into the scale-and-shift and integrate shaders.
  - As far as I know a `GPUDevice` cannot be shared across workers or with the page in Chromium 130, so ORT, fusion and the preview canvas (OffscreenCanvas) should share one worker. This is unverified; test it.
- **The M1 is far from peak on this model.** A rough FLOP estimate for ViT-S/14 at 308 px is a few tens of GFLOPs. Against 2.6 TFLOPS peak, the measured 115 ms suggests about 10% utilization, likely from per-op dispatch overhead and no subgroups. This is an estimate.
- **Moving to Electron 35+ and a newer onnxruntime-web (native WebGPU EP) is the cheapest speedup to try.** It brings subgroups and drops the deprecated JSEP. Pair it with graph capture and a fixed input size. No M1 measurement backs a specific gain.
- **No-WebGPU Linux machines will not get real-time depth inference.** The WASM EP runs at seconds per frame (7.7 s fp32 on 32 cores in the leaderboard), and the WebGL EP is deprecated.

### Gaps

- No M1 measurement of DA V2 Small at 256 or 518 px under WebGPU, or with graph capture or newer ORT versions.
- No public M-series browser benchmark for Depth Anything.
- Not verified whether `GPUDevice` objects can be transferred between workers in current Chromium.

## WASM for CPU stages: opencv.js, Rust to WASM, SIMD128, threads without SharedArrayBuffer, memory limits

### Takeaway

WASM is a good fit for CPU-side tracking pieces in the renderer: ORB, PnP, optical flow and small solvers. With SIMD it typically runs about 1.1 to 1.6x slower than native.

Three constraints shape how far it can go:

- Without cross-origin isolation, which once broke WebGPU on this machine, it is single-threaded per worker.
- wasm32 caps memory at 4 GB.
- memory64 needs Chromium 133 (Electron 35) and runs slower.

WASM should not carry dense per-voxel or per-pixel work that WebGPU can do.

### Cited Findings

- **opencv.js build whitelist.** The official config (4.x branch) includes `ORB`, `AKAZE`, `Feature2D.detectAndCompute`, `solvePnP`, `solvePnPRansac`, `solvePnPRefineLM`, `calcOpticalFlowPyrLK` and `bilateralFilter` ([opencv_js.config.py](https://raw.githubusercontent.com/opencv/opencv/4.x/platforms/js/opencv_js.config.py); I read the file directly).
- **opencv.js threading and SIMD.** OpenCV docs say threads work only in browsers with a wasm build, and SIMD was described as experimental ([OpenCV.js setup](https://docs.opencv.org/4.x/d4/da1/tutorial_js_setup.html)).
- **opencv.js speedups** (i7-8700, 2019 Chrome dev build). A kernel ran 29.8x faster with threads plus SIMD over scalar (SIMD alone 9.5x, threads alone 4.5x). A face recognition sample went from 3 fps to 26 fps ([opencv.js SIMD/threads proposal gist](https://gist.github.com/Wenzhao-Xiang/8636e239c20e0eda839833f9d363828e)).
- **Independent opencv.js benchmark.** WASM with SIMD and threads ran 2 to 10x faster than JavaScript, against C++ at 2 to 90x faster than JavaScript ([zenn.dev benchmark](https://zenn.dev/marmooo/articles/3619eb6461c202)).
- **WASM against native.**
  - SPEC averaged 1.55x slower in Chrome and 1.45x slower in Firefox ([Not So Fast, arXiv 1901.09056](https://arxiv.org/pdf/1901.09056)).
  - A later rerun found 13 of 24 benchmarks within 10% of native ([USENIX ;login: 2019](https://usenix.org/system/files/login/articles/login_fall19_03_jangda.pdf)).
  - An HPC study attributes the SIMD gap to WASM's 128-bit SIMD against 512-bit AVX-512 on Intel ([arXiv 2301.03982](https://arxiv.org/pdf/2301.03982)).
  - TF.js reports SIMD giving 1.7 to 4.5x over plain WASM ([InfoQ](https://www.infoq.com/articles/webassembly-simd-multithreading-performance-gains/)).
- **Threads.**
  - wasm-bindgen-rayon requires `SharedArrayBuffer` and therefore cross-origin isolation, plus nightly Rust with `+atomics,+bulk-memory`. Its fallback is a separate non-threaded build ([wasm-bindgen-rayon](https://github.com/RReverser/wasm-bindgen-rayon)).
  - ORT WASM multithreading also needs `crossOriginIsolated` ([ORT env flags](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html)).
  - Chrome's desktop exception that allowed SharedArrayBuffer without isolation was time-limited and extended only to Chrome 124. An `enable-features` SharedArrayBuffer switch in Electron has mixed reports ([Chrome SAB blog](https://developer.chrome.com/blog/enabling-shared-array-buffer); [SAB trial extension to 124](https://developer.chrome.com/blog/shared-array-buffer-origin-trial-extension-124.md.txt); [Stack Overflow on Electron SAB](https://kiwix.lema.org/stackoverflow.com_en_all_2023-11/questions/71770369/use-sharearraybuffer-from-an-electron-app)).
- **Project history.** Enabling COOP/COEP in MONOCLE (commit 4c2b2dc) broke WebGPU device acquisition in the depth worker on the owner's macOS 12 M1. It was reverted in v1.0.1.
- **Memory.**
  - wasm32 tops out at 4 GB ([V8, Up to 4GB of memory in WebAssembly](https://v8.dev/blog/4gb-wasm-memory)).
  - Memory64 shipped in Chrome 133 ([Chrome 133 release notes](https://developer.chrome.com/release-notes/133); [blink-dev intent to ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/5vTbd1dttwc)).
  - SpiderMonkey's measurements show memory64 is slower, because engines can no longer elide bounds checks with a reserved 4 GB region. Their advice is to use it only when you need more than 4 GB ([SpiderMonkey, Is Memory64 worth using?](https://spidermonkey.dev/blog/2025/01/15/is-memory64-actually-worth-using.html)).
- **Rust crates.**
  - kornia-rs has Rust crates and Python bindings, and its paper cites WebAssembly deployment as a motivation. I found no wasm32 target, npm package or wasm CI ([kornia-rs GitHub](https://github.com/kornia/kornia-rs); [kornia-rs paper](https://arxiv.org/html/2505.12425v1)).
  - The paper claims 3 to 5x speedups on image transforms against native Rust alternatives ([arXiv 2505.12425](https://arxiv.org/abs/2505.12425)).
  - fast-surface-nets is plain Rust with glam SIMD ([lib.rs](https://lib.rs/crates/fast-surface-nets)).
  - napi-rs documents compiling a single crate to WASM/WASI as well as native ([napi-rs WebAssembly](https://napi.rs/docs/concepts/webassembly)).
- **Browser SLAM prior art.** AlvaAR is real-time visual SLAM compiled to WebAssembly, a modified fork of OV²SLAM and ORB-SLAM2. It has no published fps, and one migration guide called it not ready for commercial use ([AlvaAR](https://github.com/alanross/AlvaAR); [framesixty WebAR guide](https://framesixty.com/web-augmented-reality-framework)).

### Inferences

- **The SIMD width gap from Intel studies does not apply on the M1.** NEON is 128-bit, the same width as WASM SIMD128, so WASM SIMD on the M1 should land nearer the 1.1 to 1.5x band. This needs measuring.
- **The isolation conflict can be split by process.**
  - Keep the WebGPU worker in a non-isolated document.
  - Run any thread-hungry CPU code either single-threaded in additional dedicated workers (several single-thread WASM instances, one per worker, exchanging data by transferables), or in an Electron utilityProcess or Node worker_threads. Node provides SharedArrayBuffer without COOP/COEP ([Node worker_threads](https://nodejs.org/api/worker_threads.html)).
- **Good WASM candidates:**
  - Sparse ORB plus `solvePnPRansac` or PyrLK on keyframes for webcam modes.
  - Small dense solvers: the 6x6 Gauss-Newton solve if done on the CPU, and pose graph steps.
  - CPU surface nets on extracted TSDF blocks (fast-surface-nets).
- **Poor WASM candidates:** full-frame bilateral filtering, TSDF integration and raycasting. These are bandwidth or parallel kernels that WebGPU already runs in single-digit ms.
- **Memory needs to stay within budget.** A 256^3 TSDF copy (67 to 134 MB) fits wasm32 easily. Anything near 512^3 dense (0.5 to 1 GB) should stay on the GPU and never be mirrored into WASM memory.

### Gaps

- No measured opencv.js ORB `detectAndCompute` timing at 640x480 on an M1.
- No measured fast-surface-nets WASM throughput.
- No confirmed status for the `enable-features` SharedArrayBuffer switch in Electron 33.
- No source on why COOP/COEP broke WebGPU on this machine; it may be Chromium 130 or macOS 12 specific.

## Native Rust or C++ addon (napi-rs, node-addon-api) versus the Python sidecar, frame transport costs, and how other Electron apps do it

### Takeaway

Frame transport, not language, is the first cost to remove:

- JSON-RPC with base64 costs 10 to 20 ms per 640x480 frame on this M1.
- A binary pipe costs about 1 ms.
- Staying in the renderer costs nothing extra, because webcam frames are already there.

A native addon in Electron cannot hand zero-copy buffers to JavaScript because of the V8 memory cage. A separate native GPU process would also need its own GPU device and an experimental shared-texture path to show results. For real-time fusion, the renderer with WebGPU is the simpler and faster home. Native Rust (wgpu) makes sense later only if browser overhead or missing features bite.

### Cited Findings

- **Local transport benchmark on the owner's M1.** I ran a throwaway script, not committed, using Node 22.18 spawning MONOCLE's sidecar Python 3.12 venv with numpy. The system load average was about 10 during the run, so absolute values are pessimistic. Results, 200 frames each, first 20 dropped:

  | Payload                                        | Round trip, median | Round trip, p95 | Node encode, median |
  | ---------------------------------------------- | ------------------ | --------------- | ------------------- |
  | JSON-RPC line, base64, 640x480 uint16 (600 KB) | 10.25 ms           | 17.40 ms        | 3.66 ms             |
  | Same, float32 (1.2 MB)                         | 19.72 ms           | 33.07 ms        | 6.71 ms             |
  | Binary length-prefixed, uint16                 | 0.76 ms            | 2.45 ms         | not reported        |
  | Binary length-prefixed, float32                | 1.28 ms            | 2.47 ms         | not reported        |
  | In-process 1.2 MB `TypedArray.set`             | 0.048 ms           | not reported    | not reported        |

- **V8 memory cage.** Electron 21+ enables it, and "ArrayBuffers which point to external ("off-heap") memory are no longer allowed". The workarounds are copying into the cage with `napi_create_buffer_copy`, which is slow for large buffers, or allocating with V8 ([Electron blog, V8 memory cage](https://www.electronjs.org/blog/v8-memory-cage)).
- **napi-rs under the cage.** napi-rs copies returned bytes when the runtime rejects external buffers. "Electron will not be able to create Buffer in zero copy way". Inputs passed as `&[u8]` or `BufferSlice` avoid copies ([napi-rs typed arrays](https://napi.rs/docs/concepts/typed-array)).
- **Node-API status.** Node added `napi_no_external_buffers_allowed` for such runtimes ([node-addon-api external buffer doc](https://chromium.googlesource.com/external/github.com/nodejs/node-addon-api/+show/ab3e5fe59570cbb5ed7cc9891b3f25fe373f028f/doc/external_buffer.md); [Electron issue 35801](https://github-redirect.dependabot.com/electron/electron/issues/35801)).
- **utilityProcess.** It is a Node child launched through Chromium's Services API and communicates with `postMessage` and `MessagePortMain`. `stdin` must be `ignore` ([Electron utilityProcess docs](https://www.electronjs.org/docs/latest/api/utility-process)).
- **Electron sharedTexture.** It imports platform GPU handles as `VideoFrame` objects that can be transferred across Electron processes. All its methods are marked Experimental. `importSharedTexture` and `sendSharedTexture` run in the main process and `setSharedTextureReceiver` in the renderer ([Electron sharedTexture](https://electronjs.org/docs/latest/api/shared-texture)). A 2026 PR fixed crashes in sharedTexture and `utilityProcess.fork()` ([Electron PR 53259](https://releases.electronjs.org/pr/53259)). I could not find the Electron version that introduced it.
- **How other Electron apps move frames.**
  - A libretro emulator runs its loop in a utilityProcess with a native addon and writes frames into SharedArrayBuffer for the renderer to read with Atomics. Its stated reason: about 120 MB/s of IPC copying at 60 fps otherwise ([gamelord worker client docs](https://www.mintlify.com/ryanmagoon/gamelord/api/emulator/worker-client)).
  - A webcam app with a native ffmpeg addon forwards frames from main to renderer over IPC ([electron_camera_ffmpeg](https://github.com/khomin/electron_camera_ffmpeg)).
  - The Zoom Electron SDK addon pipes raw frames and silently drops them if the renderer side has not connected ([Zoom dev forum](https://devforum.zoom.us/t/electron-sdk-v6-6-5-getting-sdkrawdataerror-no-share-data-from-zoomrawdata-subscribe-func/141871)).
- **Camera frames into WebGPU.** Since Chrome 116, WebGPU accepts WebCodecs `VideoFrame` in `importExternalTexture` and `copyExternalImageToTexture`, "potentially in a 0-copy way" from YUV data ([New in WebGPU 116](https://developer.chrome.com/blog/new-in-webgpu-116)).
- **ORT native WebGPU EP.** It can share a host's Dawn device ([ORT WebGPU EP](https://onnxruntime.ai/docs/execution-providers/WebGPU-ExecutionProvider.html)). A native C++ process using Dawn could run the depth model and fusion on one Metal device.

### Inferences

- **What stays in the renderer.** Webcam modes already have frames in the renderer, and depth inference already runs there. Moving ICP, TSDF and raycast into the depth worker removes both the PNG-on-disk handoff in `live.py` and any IPC. That is the largest available latency win.
- **Astra depth frames are 614 KB of uint16 at 30 fps, about 18 MB/s.**
  - Route them from the OpenNI2 helper through main to the renderer as binary over a MessagePort, then `writeBuffer` them into the fusion worker's device. Do not route them as JSON.
  - The measured binary pipe round trip is under 1 ms median. An Electron IPC hop adds a structured-clone copy (unmeasured, likely sub-ms for 600 KB).
- **Native Rust (napi-rs or a Rust sidecar) does not beat in-renderer WebGPU for this pipeline.**
  - It would need its own GPU device (wgpu on Metal) separate from the renderer's.
  - It would have to return the live preview through the experimental sharedTexture path or as copied pixels.
  - It would need its own macOS 12 build floor, the class of problem that broke v1.0.0's bundled onnxruntime.
  - Its advantages are no browser dispatch overhead (about 1.9x on one dispatch-heavy M2 Pro workload) and full Metal features such as SIMD-group ops.
- **The portable middle path is to write the kernels in WGSL.** wgpu consumes WGSL natively, so the same shaders can later move into a Rust/wgpu native core, or into Bevy, without a rewrite if the renderer path hits limits.
- **The Python sidecar should keep the non-real-time work:** DA3 and multi-view reconstruction, global pose-graph optimization, Poisson meshing and final exports. Every one of those is offline and depends on numpy, Open3D or torch. Its MPS memory crash history argues against putting torch on the live path.

### Gaps

- Electron IPC latency for 600 KB to 1.2 MB ArrayBuffers between main and renderer was not measured.
- Not tested whether sharedTexture works on macOS 12 or with WebGPU `importExternalTexture`.
- I did not find a documented Electron app that runs KinectFusion-style GPU fusion.

## Mesh-side WASM libraries usable in the renderer

### Takeaway

meshoptimizer, three-mesh-bvh, Manifold and Draco all have maintained JS/WASM builds that fit a three.js renderer. I found no maintained in-browser screened Poisson, so Poisson should stay in the sidecar.

### Cited Findings

- **meshoptimizer JS/WASM.**
  - Modules: decoder, encoder, simplifier (`simplify`, `simplifyWithAttributes`, `simplifySloppy`, `simplifyPoints`, `simplifyPrune`), clusterizer, and tangents and normals.
  - With SIMD, decoders run at 1 to 3 GB/s on desktop. Only the decoder has worker support. The README gives no simplifier throughput ([meshoptimizer js README](https://github.com/zeux/meshoptimizer/blob/master/js/README.md)).
- **three-mesh-bvh.**
  - Claims 500 rays against an 80,000-polygon model at 60 fps.
  - Provides a `PointsBVH` for point clouds, `refit` for edited vertices, serialization, and `GenerateMeshBVHWorker`. `ParallelMeshBVHWorker` requires SharedArrayBuffer and falls back without it.
  - Includes a WebGPU SDF generation example ([three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)).
- **Manifold (`manifold-3d` on npm, WASM).**
  - Puts reliability first and performance second. Booleans are evaluated lazily, so costs land on `getMesh()`.
  - Uses TBB for parallelism natively. I could not confirm threading in the WASM build.
  - WASM objects need explicit cleanup ([manifold GitHub](https://github.com/elalish/manifold); [Performance Considerations wiki](https://github.com/elalish/manifold/wiki/Performance-Considerations); [npm manifold-3d](https://npmjs.com/package/manifold-3d); [PolygonJS note](https://unpkg.com/@polygonjs/polygonjs@1.5.97/src/core/geometry/modules/sdf/manifold/README.md)).
- **Draco.** Google's geometry compression library ships JavaScript and WASM encoders and decoders ([google/draco](https://github.com/google/draco)).
- **Screened Poisson.**
  - The official PoissonRecon is native code (Windows executables plus source) ([PoissonRecon 6.13](https://www.cs.jhu.edu/~misha/Code/PoissonRecon/Version6.13/)).
  - A VTK forum thread asked about porting surface reconstruction to the web, with no reported outcome ([VTK discourse](https://discourse.vtk.org/t/porting-surface-reconstruction-to-web/4442)).
  - Large inputs need significant memory and time ([distributed Poisson paper](https://www.hhoppe.com/distribpoisson.pdf)).

### Inferences

- **Renderer roles:**
  - meshoptimizer for decimating a live or extracted mesh before display or export.
  - three-mesh-bvh for picking, measuring and crop tools on large scans.
  - Manifold for watertight booleans, such as cutting a base or making a mesh printable.
  - Draco or meshopt compression for GLB export.
- **The live mesh does not need Poisson.** A TSDF zero crossing from marching cubes or surface nets is already watertight inside the volume. Poisson belongs to the offline point-cloud and multi-view paths in the sidecar.

### Gaps

- No throughput numbers for the meshoptimizer simplifier or Manifold booleans in WASM on an M1.
- No in-browser Poisson implementation found; an Emscripten port of PoissonRecon may exist without showing in search.

## Risks: WebGPU availability, device loss, Metal on macOS 12, and debugging

### Takeaway

The main risks:

- **macOS 12 is near the end of its Chromium line.** Chrome 150, and so Electron 43, is the last version that supports it, with Electron 43's EOL tentatively January 2027.
- **MONOCLE's Electron 33 has been out of support since April 2025.**
- **Linux WebGPU is still rolling out:** Intel Gen12+ since Chrome 144 and NVIDIA on Wayland since Chrome 147-148.
- **Long GPU submissions can trip watchdogs.**

Every WebGPU fusion path needs a CPU fallback, or a "capture then process" fallback, for machines without WebGPU.

### Cited Findings

- **Chrome and macOS 12.** Chrome 150 is the last version for macOS 12. Chrome 151, around July 28, 2026, requires macOS 13 ([MacRumors](https://www.macrumors.com/2026/01/12/google-chrome-150-last-version-support-macos-12/); [9to5Mac](https://9to5mac.com/2026/01/12/google-chrome-151-to-drop-support-for-macos-12-monterey/)).
- **Electron support dates.** Electron 43 = M150 with a tentative EOL of Jan 5, 2027. Electron 33 reached EOL on Apr 28, 2025 ([Electron schedule](https://releases.electronjs.org/schedule)).
- **Linux WebGPU rollout.**
  - Chrome 144 began "carefully rolling out WebGPU for Linux, starting with support for Intel Gen12+ GPUs", on Vulkan, while the rest of Chromium stays on OpenGL ([New in WebGPU 144](https://developer.chrome.com/blog/new-in-webgpu-144.md.txt)).
  - Chrome 147-148 added "modern NVIDIA drivers (2024-05) on Wayland" ([New in WebGPU 147-148](https://developer.chrome.com/blog/new-in-webgpu-147-148.md.txt)).
  - Before that, Linux needed the `enable-unsafe-webgpu` and Vulkan flags ([Chrome WebGPU troubleshooting](https://developer.chrome.com/docs/web-platform/webgpu/troubleshooting-tips)).
  - An Electron.NET user reported those switches did not take effect through `app.commandLine.appendSwitch`, with no resolution ([Electron.NET issue 830](https://www.Github.com/ElectronNET/Electron.NET/issues/830)).
- **No compute on WebGL2.** WebGL 2.0 Compute is obsolete, and WebGPU is the path for compute on the web ([Khronos WebGL 2.0 Compute](https://registry.khronos.org/webgl/specs/latest/2.0-compute/)). ORT deprecated its WebGL EP in 1.29.0 ([ORT v1.29.0](https://github.com/microsoft/onnxruntime/releases/tag/v1.29.0)).
- **Device loss.**
  - Metal enforces a command-buffer timeout that surfaces as device lost ([MoltenVK discussion 2080](https://github.com/KhronosGroup/MoltenVK/discussions/2080)).
  - Chromium's GPU watchdog restarts the GPU process when work runs too long ([public-gpu list, Corentin Wallez](https://lists.w3.org/Archives/Public/public-webapps-github/2021Dec/0233.html)).
  - Compute crashes in Babylon.js grew more frequent with larger workgroups ([Babylon forum](https://forum.babylonjs.com/t/compute-shaders-on-webgpu-cause-crashes/27833)).
  - A long shader crashed an M1 Mac in ANGLE ([angleproject issue 5701](https://groups.google.com/g/angleproject-review/c/1alWXxELtZw)).
- **Project history on macOS 12.** COOP/COEP isolation broke WebGPU device acquisition in Electron 33 on the owner's M1 (commit 4c2b2dc, reverted in v1.0.1). Torch on MPS crashed the machine from memory pressure.
- **Debugging and profiling.**
  - Timestamp queries are quantized to 100 µs unless the WebGPU Developer Features flag is on. That flag also exposes memory heap info ([New in WebGPU 121](https://developer.chrome.com/blog/new-in-webgpu-121)).
  - `env.webgpu.profiling` turns on ORT WebGPU profiling ([ORT env flags](https://onnxruntime.ai/docs/tutorials/web/env-flags-and-session-options.html)).

### Inferences

- **Upgrade path.**
  - Electron 35 (M134) brings subgroups and memory64.
  - Electron 40 (M144) adds Linux Intel WebGPU and `subgroup_id`.
  - Electron 43 (M150) is the newest line that still runs on macOS 12.
  - After Electron 43's EOL there is no supported Electron for Monterey. A Rust/wgpu native core would not have that ceiling, which is one reason to keep kernels in portable WGSL.
- **Device-loss and memory guards:**
  - Keep each submission short: one frame per submit, ICP iterations bounded.
  - Handle `device.lost` by rebuilding the TSDF from a CPU-side keyframe log, or by pausing the scan.
  - Cap the volume at 256^3 (67 to 134 MB) on 8 GB machines, since unified memory is shared with the ORT model and Chromium.
- **Linux and Windows fallback.** Feature-detect `navigator.gpu` plus adapter limits. Without WebGPU, fall back to the sidecar's CPU TSDF at a reduced rate, or to capture-then-process. Do not try WebGL2 fragment-shader TSDF.
- **For timing during development**, pass `app.commandLine.appendSwitch('enable-webgpu-developer-features')` in dev builds to get unquantized timestamps. This is unverified in Electron 33.

### Gaps

- No source found on macOS 12 specific Metal driver bugs affecting Dawn compute.
- No source on whether a GPU out-of-memory in Chromium's GPU process can take down macOS, as torch MPS did, or only loses the device.
- WebGPU debugging tools (frame capture through Xcode for Chromium's GPU process, browser inspector extensions) were not researched in depth.

## Where each stage should run (synthesis)

### Takeaway

Run the real-time loop in the renderer:

- One dedicated worker owns one WebGPU device shared with onnxruntime-web.
- That device carries depth inference, filtering, ICP, TSDF integration and raycast preview.
- WASM handles sparse CPU tracking.
- The Python sidecar handles offline and global work.

Rust is a later option for a portable native core, not the first move.

### Cited Findings

- **Renderer WebGPU on the owner's M1:**
  - 256^3 integrate about 4 ms and raycast about 6.7 ms naive (local).
  - Depth model 115 ms at 308 px (local).
  - Python/Open3D CPU odometry 260 ms per frame (local).
  - JSON-RPC base64 transport 10 to 20 ms per frame against about 1 ms binary (local benchmark above).
- **WebGPU compute is close to native Vulkan** on full marching cubes on an RTX 3080 ([Will Usher](https://www.willusher.io/graphics/2024/04/22/webgpu-marching-cubes)).
- **Browser dispatch overhead was 1.92x** against wgpu-native in one dispatch-heavy M2 Pro test ([dev.to](https://dev.to/barisgunaydin/i-fused-1500-gpu-dispatches-into-one-heres-what-happened-39op)).
- **onnxruntime-web exposes its `GPUDevice`** and keeps outputs on the GPU ([ORT WebGPU tutorial](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html)).

### Inferences

Stage placement (recommendations, not measured end to end):

| Stage                                                            | Where                                                                                                                         | Why                                                                          |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Webcam capture and upload                                        | Renderer, `importExternalTexture` or `copyExternalImageToTexture`                                                             | Frames already in the renderer, no IPC                                       |
| Astra depth ingest                                               | OpenNI2 helper, then main, then renderer as binary over a MessagePort, then `writeBuffer`                                     | 18 MB/s; binary pipe about 1 ms against 10 ms or more for JSON               |
| Depth model (webcam modes)                                       | Renderer worker, onnxruntime-web WebGPU, `gpu-buffer` outputs, fixed size, graph capture                                      | Fastest runtime measured on this M1; output stays on the GPU                 |
| Bilateral filter, depth pyramid, vertex and normal maps          | Same worker, WGSL compute                                                                                                     | 34% of SLAMBench CPU time; trivially parallel                                |
| Projective ICP (point to plane, 3 levels)                        | Same worker, WGSL; workgroup tree reduction (27 floats x 256 threads fits 32 KiB); 6x6 solve on the GPU; one submit per frame | No float atomics or subgroups in Chromium 130; avoids per-iteration readback |
| TSDF integrate                                                   | Same worker, WGSL, 256^3, 16-bit packed distance and weight, frustum early-out                                                | Bandwidth-bound; about 2 ms projected at 4 bytes per voxel                   |
| Raycast preview                                                  | Same worker, WGSL, truncation-distance skipping, drawn to an OffscreenCanvas                                                  | Replaces per-frame meshing; about 6x fewer steps per the paper               |
| Live mesh                                                        | Marching cubes in WGSL on dirty blocks at 1 to 2 Hz, or CPU surface nets in WASM on read-back blocks                          | Full 256^3 marching cubes per frame is too slow on the M1                    |
| Feature tracking and relocalization (webcam RGB, keyframes)      | WASM in its own worker (opencv.js ORB, PyrLK, solvePnPRansac), single-threaded                                                | Sparse work; avoids COOP/COEP                                                |
| Loop closure, pose graph, DA3, multi-view, Poisson, final export | Python sidecar (offline)                                                                                                      | Not real-time; depends on Open3D, torch and PoissonRecon                     |
| Mesh tools                                                       | Renderer: meshoptimizer, three-mesh-bvh, Manifold, Draco                                                                      | Mature WASM builds                                                           |
| Fallback (no WebGPU: some Linux, old GPUs)                       | Sidecar CPU TSDF at reduced rate, or capture-then-process                                                                     | No compute in WebGL2; ORT WebGL deprecated                                   |

- **WASM or Rust instead of Python?**
  - For the real-time core, neither: WebGPU beats both. The dense kernels are GPU work, and the renderer already holds the frames and the GPU device.
  - WASM is the right tool for sparse CPU pieces in the renderer.
  - Rust earns its place as a future native core (wgpu on Metal, reusing the same WGSL) if MONOCLE outgrows Electron's Chromium on macOS 12, or needs to drop browser dispatch overhead.
  - Python stays for offline, library-heavy work.
- **Electron upgrade.** Moving from Electron 33 to at least 35, and ideally 40 to 43, is a prerequisite worth doing first: subgroups, memory64, Linux WebGPU, and security support. It must be checked against the COOP/COEP and macOS 12 regressions already seen.

### Gaps

- No end-to-end prototype timing of depth inference, ICP, integration and raycast together on the M1. GPU contention between ORT and fusion in one device queue is unmeasured.
- No measurement of ICP accuracy or robustness differences between the planned WebGPU implementation and Open3D's.
