# M1 GPU and Neural Engine acceleration for MONOCLE (M1 16 GB on macOS 12.7.4, as of Dec 2026)

## What is the newest macOS the M1 MacBook (2020) supports, and can it upgrade from 12.7.4?

### Takeaway

Both the M1 MacBook Air (2020) and the 13-inch M1 MacBook Pro (2020) are on Apple's official compatibility list for macOS 27 "Golden Gate", the current release. So they can run Ventura (13), Sonoma (14), Sequoia (15), Tahoe (26) and 27. Every framework floor in this report is cleared by moving to any of those, and macOS 15 or newer clears all of them at once, including PyTorch 2.15.

### Cited Findings

- Apple's macOS 27 Golden Gate compatibility page lists "MacBook Air M1 (2020)", "MacBook Pro 13-inch (M1, 2020)", "Mac mini M1 (2020)" and "iMac 24-inch (M1, 2021)" | Source: [Apple Support 127255](https://support.apple.com/127255)
- macOS 27 runs only on Apple silicon Macs and drops Intel | Source: [MacRumors](https://www.macrumors.com/2026/04/18/macos-27-compatibility-change/); [MacObserver](https://www.macobserver.com/news/macos-27-compatibility-list-here-are-all-the-supported-macs/)
- EveryMac rates the M1 Air as "Mostly Compatible*", meaning some macOS 27 features are missing on M1. Its footnote was not retrieved, and Apple's page does not list per-feature exclusions | Source: [EveryMac](https://everymac.com/systems/by_capability/all-macs-compatible-with-macos-27-golden-gate.html); [TidBITS on real system requirements](https://tidbits.com/2026/07/20/the-real-system-requirements-for-%ef%a3%bfos-27/)
- Apple no longer supports macOS 12, which is Google's stated reason for dropping it from Chrome | Source: [9to5Google](https://9to5google.com/2026/01/23/google-chrome-ending-support-for-macos-monterey-in-july-2026/)

### Inferences

- From 12.7.4, Software Update should offer the newest release (27) directly. Older installers (14, 15, 26) can usually be fetched from the App Store or with `softwareupdate --fetch-full-installer --full-installer-version X` if a specific target is wanted. These commands are standard macOS tooling, not something I verified for this report.
- None of the framework floors below need anything newer than macOS 15. Sequoia (15) or Tahoe (26) are the conservative targets, and 27 also works. Jumping straight to 27 gets the longest support window, and it is the only line Apple still patches without restriction.
- Back up before upgrading. The upgrade cannot be undone without a wipe and reinstall.

### Gaps

- I found no source saying which macOS 27 features are missing on M1 (EveryMac's "Mostly Compatible" footnote). They are probably Apple Intelligence or AI features, which do not matter for Metal compute, but that is unconfirmed.
- I did not verify which installer Software Update offers when starting from 12.7.4.

## PyTorch MPS: minimum macOS per release, op fallbacks, and why it fails today

### Takeaway

The PyTorch source is unambiguous. MPS needs macOS 12.3+ in torch 2.0 to 2.4, macOS 13+ in 2.5 to 2.8, and macOS 14+ from 2.9 on. torch 2.12 and later also ship only `macosx_14_0_arm64` wheels, and the 2.15 docs say macOS 15+. The sidecar pins `torch>=2.3`, so on macOS 12 pip installs 2.11 (the newest wheel tagged `macosx_11_0`). That build imports fine but reports MPS unavailable, because its runtime gate is macOS 14. This is why DA3 runs on CPU.

### Cited Findings

- **Runtime gate, 2.0 to 2.4:** `MPSDevice.mm` checks for an MPSGraph LSTM selector "introduced in 12.3+", so these releases work on macOS 12.3 or later | Source: [pytorch v2.4.0 MPSDevice.mm](https://raw.githubusercontent.com/pytorch/pytorch/v2.4.0/aten/src/ATen/mps/MPSDevice.mm)
- **Runtime gate, 2.5 to 2.8:** the constructor returns without a device unless MPSGraph responds to `cumulativeSumWithTensor:axis:name:`. The code comment reads "Check that MacOS 13.0+ version of MPS framework is available" | Source: [pytorch v2.5.0 MPSDevice.mm](https://raw.githubusercontent.com/pytorch/pytorch/v2.5.0/aten/src/ATen/mps/MPSDevice.mm), [v2.8.0](https://raw.githubusercontent.com/pytorch/pytorch/v2.8.0/aten/src/ATen/mps/MPSDevice.mm)
- **Runtime gate, 2.9 to 2.12:** the check becomes `HermiteanToRealFFTWithTensor:axes:descriptor:name:`, a "method introduced in 14.0" | Source: [pytorch v2.9.0 MPSDevice.mm](https://raw.githubusercontent.com/pytorch/pytorch/v2.9.0/aten/src/ATen/mps/MPSDevice.mm), [v2.11.0](https://raw.githubusercontent.com/pytorch/pytorch/v2.11.0/aten/src/ATen/mps/MPSDevice.mm), [v2.12.0](https://raw.githubusercontent.com/pytorch/pytorch/v2.12.0/aten/src/ATen/mps/MPSDevice.mm)
- **Docs per release:**
  - The MPS notes say "MacOS version is not 12.3+" for 2.9, 2.10 and 2.11, which is stale against the code above.
  - They say "macOS version is not 14.0+" for 2.12, 2.13 and 2.14.
  - They say "macOS version is not 15.0+" for 2.15 and main.
  - Sources: [2.11 docs](https://docs.pytorch.org/docs/2.11/notes/mps.html), [2.12 docs](https://docs.pytorch.org/docs/2.12/notes/mps.html), [2.15 docs](https://docs.pytorch.org/docs/2.15/notes/mps.html), [main docs](https://docs.pytorch.org/docs/main/notes/mps.html)
- **Apple's page:** Apple's "Accelerated PyTorch training on Mac" lists macOS 14.0 or later and Python 3.10 or later for the latest stable release, which it gives as 2.11.0 | Source: [Apple Developer](https://developer.apple.com/metal/pytorch/)
- **Wheel tags from the PyPI JSON API (cp312, arm64):** torch 2.2.0 through 2.11.0 are `macosx_11_0_arm64`. torch 2.12.0, 2.12.1, 2.13.0, 2.14.0, 2.14.1 and 2.15.0 are `macosx_14_0_arm64`, and 2.15.0 is the latest | Source: [PyPI torch](https://pypi.org/pypi/torch/json)
- **Bundled docs agree:** the repo's own docs already say MPS is unavailable on this macOS 12 box | Source: docs/SLAM.md lines 95-102, and `sidecar/pyproject.toml` pins `torch>=2.3`
- **Verifying MPS:** call `torch.backends.mps.is_available()`. If it is False, `torch.backends.mps.is_built()` tells you whether the problem is the build or the OS and hardware | Source: [PyTorch MPS notes](https://docs.pytorch.org/docs/main/notes/mps.html)
- **float64:** float64 and complex128 cannot be put on MPS because of a Metal Shading Language limitation, and `PYTORCH_ENABLE_MPS_FALLBACK=1` does not help with them. Code needing float64 must stay on CPU | Source: [PyTorch MPS notes](https://docs.pytorch.org/docs/main/notes/mps.html)
- **Fallback cost:** `PYTORCH_ENABLE_MPS_FALLBACK` reroutes unimplemented ops to CPU. Apple's WWDC23 session shows such fallbacks leaving large gaps in the GPU timeline | Source: [WWDC23 10050](https://developer.apple.com/videos/play/wwdc2023/10050/)
- **Per-version expected failures:** PyTorch's MPS test suite keeps separate expected-failure lists for macOS before 13.3, 13.3 and later, and 12.3 and earlier. Some dtype support, such as int64 in some pooling ops, starts only at macOS 13 | Source: [test_mps.py (Debian mirror of 2.6)](https://sources.debian.org/data/main/p/pytorch/2.6.0%2Bdfsg-9/test/test_mps.py)
- **bf16:** bf16 on MPS needs macOS 14.0 or later, while fp16 has worked from the start | Source: [HF Transformers Apple silicon docs](https://huggingface.co/docs/transformers/main/perf_train_special)
- **Version dispatch:** newer torch picks some op paths by macOS version, with hooks for 14.4+, 15.0+ and 15.1+ in `MPSHooks.mm` and `MACOS_26_0` in 2.15. Newer macOS gets more native kernels | Source: [v2.9.0 MPSHooks.mm](https://raw.githubusercontent.com/pytorch/pytorch/v2.9.0/aten/src/ATen/mps/MPSHooks.mm), [v2.15.0 MPSDevice.mm](https://raw.githubusercontent.com/pytorch/pytorch/v2.15.0/aten/src/ATen/mps/MPSDevice.mm)

### Inferences

- **Staying on macOS 12:** the only route to MPS is pinning `torch<=2.4.1`, the last line gated at 12.3, with cp312 wheels. Expect many CPU fallbacks and per-version op bugs on 12.x. DA3 or VGGT code may also need features newer than torch 2.4. This is a fragile stopgap, not a recommendation.
- **On macOS 14:** torch up to 2.14.x gets MPS. **On macOS 15 or newer:** current torch 2.15 works, with the most native ops. To track current PyTorch, target macOS 15 or newer.
- **Hardening:** set `PYTORCH_ENABLE_MPS_FALLBACK=1`, which the sidecar already does, and keep DA3 and VGGT in fp16 or fp32, never float64. Pose and geometry math that needs float64 belongs on CPU.

### Gaps

- I did not find published end-to-end numbers for DINOv2 ViT-L or DA3-LARGE on M1 (8-core GPU) MPS.
- I did not find an authoritative per-op list of what DA3 hits on MPS. Running once with `PYTORCH_ENABLE_MPS_FALLBACK=1` logs a warning for every fallback op, and that log is the practical way to find them.
- I could not locate where the 2.15 constructor enforces macOS 15; the file was restructured. The 15.0+ floor is cited from the 2.15 docs only.

## MLX: minimum macOS, wheels, and maturity for vision and depth models

### Takeaway

MLX needs macOS 14.0 or later, native Python 3.10 or later, and Apple silicon. Its wheels have been `macosx_14_0` and up since 0.29.4. A community MLX port of DA3 Mono LARGE already exists, which shows that DINOv2 plus DPT depth models run on MLX. MLX is not an option on macOS 12.

### Cited Findings

- The MLX install docs list "Using Apple silicon", "Using a native Python >= 3.10" and "macOS >= 14.0", and add "MLX is only available on devices running macOS >= 14.0 and higher" | Source: [MLX install docs](https://ml-explore.github.io/mlx/build/html/install.html)
- **Wheel tags from PyPI:**
  - mlx 0.3 through 0.29.3 shipped `macosx_13_0_arm64` wheels.
  - From 0.29.4 on, the lowest tag is `macosx_14_0_arm64`.
  - 0.30.x and later add `macosx_15_0` and `macosx_26_0` variants.
  - 0.32.5, the latest seen, also ships `macosx_27_0_arm64`.
  - Source: [PyPI mlx](https://pypi.org/pypi/mlx/json)
- An MLX conversion of Depth Anything 3 Mono LARGE exists. It uses a DINOv2 ViT-L/14 backbone with a DPT head, ships fp32 and fp16 variants, and reports close agreement with the PyTorch reference. The weights are CC-BY-NC-4.0 | Source: [HF DA3Mono-LARGE-MLX](https://huggingface.co/Jup33QE/DA3Mono-LARGE-MLX)
- A community MLX port of Apple Depth Pro exists | Source: [HF DepthPro-mlx](https://huggingface.co/ntoan199/DepthPro-mlx)

### Inferences

- **What MLX buys:** an fp16 GPU route that does not depend on PyTorch's MPS op coverage, with lazy evaluation and unified-memory arrays. The cost is maintaining a second model implementation. The DA3 Mono port covers monocular depth only, not DA3's multi-view or pose heads.
- Older mlx 0.29.3 wheels are tagged `macosx_13_0`, so macOS 13 could run old MLX, but the docs now state 14.0. Treat 14 as the floor.

### Gaps

- I found no official mlx-community DINOv2 backbone or Depth Anything V2 port in the search results. There may be ports I did not find.
- I found no published M1 timings for the MLX DA3 port.

## onnxruntime (Python): CoreML EP and wheel floors

### Takeaway

The pinned `onnxruntime<1.20` (1.19.x) wheel is tagged `macosx_11_0` and includes the CoreML Execution Provider. CoreML's MLProgram format needs only macOS 12+, so the sidecar can use the M1 GPU and Neural Engine through CoreML today, on macOS 12, without upgrading. Newer onnxruntime wheels have higher floors:

| onnxruntime               | Lowest wheel tag         |
| ------------------------- | ------------------------ |
| 1.20.0 to 1.22.x          | `macosx_13_0_universal2` |
| 1.23.x                    | `macosx_13_0_arm64`      |
| 1.24.1 to 1.32.0 (latest) | `macosx_14_0_arm64`      |

### Cited Findings

- **Wheel tags (cp312) from PyPI:** 1.19.0 and 1.19.2 are `macosx_11_0_universal2`. 1.20.0 to 1.22.1 are `macosx_13_0_universal2`. 1.23.0 to 1.23.2 are `macosx_13_0_arm64`. 1.24.1 to 1.32.0 are `macosx_14_0_arm64` | Source: [PyPI onnxruntime](https://pypi.org/pypi/onnxruntime/json)
- **CoreML EP in pip wheels:** the official macOS Python wheels include the CoreML EP, which you can confirm with `ort.get_available_providers()`. Custom builds need `--use_coreml` | Source: [ORT CoreML EP docs](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)
- **Model formats:** NeuralNetwork needs Core ML 3 (macOS 10.15+). MLProgram needs Core ML 5 (macOS 12+ / iOS 15+) | Source: [ORT CoreML EP docs](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)
- **Provider options:**
  - `ModelFormat`: NeuralNetwork or MLProgram.
  - `MLComputeUnits`: ALL, CPUOnly, CPUAndNeuralEngine or CPUAndGPU.
  - `AllowLowPrecisionAccumulationOnGPU`: 0 keeps fp32 accumulation, 1 uses fp16.
  - `RequireStaticInputShapes`: dynamic shapes are allowed by default and can hurt performance.
  - `ModelCacheDirectory`: caches compiled models but is not invalidated automatically.
  - Source: [ORT CoreML EP docs](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)
- **Ops relevant to ViTs:**
  - Under MLProgram, Softmax, LayerNormalization, Gelu and Erf are supported.
  - MatMul is supported only with transA == 0, alpha == 1 and beta == 1.
  - Resize is supported "with many constraints".
  - Einsum is not listed.
  - Slice parameters must be constant, and Pad supports constant mode only.
  - Ops that are not supported run on ORT's CPU EP, and enabling the Neural Engine does not guarantee the whole model runs there.
  - Source: [ORT CoreML EP docs](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)
- **C API change:** ORT 1.20.0 replaced the C API `OrtSessionOptionsAppendExecutionProvider_CoreML` with the generic `OrtSessionOptionsAppendExecutionProvider` | Source: [ORT CoreML EP docs](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)

### Inferences

- **Quickest win, no OS upgrade:** create ORT sessions with `providers=[("CoreMLExecutionProvider", {"ModelFormat": "MLProgram", "MLComputeUnits": "ALL", "RequireStaticInputShapes": "1", "ModelCacheDirectory": <app cache dir>}), "CPUExecutionProvider"]`. Export depth ONNX with static input shapes and no Einsum, so the graph is not split into many CoreML and CPU partitions.
- **After upgrading:** on macOS 14 or newer, lift the `<1.20` pin to current 1.3x for newer CoreML op coverage and fixes. On macOS 13 the ceiling is 1.23.x.

### Gaps

- I did not find onnxruntime release notes stating which CoreML ops need macOS 13, 14 or 15 at runtime. The docs only give the format-level floor, macOS 12 for MLProgram.
- I found no published DA-V2 or DA3 ONNX-on-CoreML-EP timings for M1.

## Core ML directly (coremltools, Neural Engine) and Apple's depth models

### Takeaway

coremltools 9.0 ships `macosx_11_0_arm64` wheels, and Apple publishes Core ML builds of Depth Anything V2 Small. On an M1 Max that model runs in about 33 ms per inference on the Neural Engine. The Base model ran on the GPU instead of the ANE on M1 Max. Core ML is the only route that reaches the Neural Engine, and it partly works on macOS 12 already. The newest Core ML opsets need newer OS deployment targets.

### Cited Findings

- **coremltools wheels:** 8.1 through 9.0 (the latest) are `macosx_11_0_arm64` | Source: [PyPI coremltools](https://pypi.org/pypi/coremltools/json)
- **DA-V2 Small for Core ML:** Apple's Hugging Face repo provides a float16 variant of 49.8 MB, with abs-rel error 0.0089 against the fp32 PyTorch reference. Reported Neural Engine timings are 32.80 ms on a MacBook Pro M1 Max, 24.58 ms on an M3 Max and about 31 ms on an iPhone 12 Pro Max. The Small model is Apache-2.0, and Base and Large are CC-BY-NC-4.0 | Source: [HF apple/coreml-depth-anything-v2-small](https://huggingface.co/apple/coreml-depth-anything-v2-small)
- **Mirror caveat:** a mirror of that card has shifted columns, so the exact OS/time column pairing in mirrors is unreliable | Source: [HF f-labor mirror](https://huggingface.co/f-labor/coreml-depth-anything-v2-small)
- **Larger models:** for the larger Depth Anything Core ML model, Apple's card shows M1 Max execution on the GPU rather than the Neural Engine, at roughly 99 to 161 ms on iPhone 14 and 15 class devices. This was reported through search summaries of the card and was not re-verified line by line | Source: [HF coreml-projects/coreml-depth-anything-small](https://huggingface.co/coreml-projects/coreml-depth-anything-small)
- **Load-time risk:** an Apple developer forum thread reports Core ML model loads hanging or taking very long with `.all` or `.cpuAndNeuralEngine` compute units on iOS 18.2. First-time ANE compilation is a real latency cost | Source: [Apple Developer Forums 770530](https://developer.apple.com/forums/thread/770530)

### Inferences

- **The M1 is slower:** its 16-core ANE is the same generation as M1 Max's, but the base M1 GPU has 7 or 8 cores against M1 Max's 24 or 32. ANE-resident small models should land near the M1 Max figure, while GPU-resident larger models will be several times slower than on M1 Max.
- **DA3-LARGE and VGGT-1B** are probably too large or too dynamic to sit fully on the ANE, so in practice they will run on the GPU through Core ML.
- **Deployment targets:** Core ML models converted with a newer `minimum_deployment_target` (macOS 13, 14 or 15 opsets) will not load on macOS 12. Building for macOS 12 limits you to older opsets and loses the stateful and SDPA-related ops added later. This comes from general coremltools behavior and was not verified with a source here.
- **Electron and Core ML:** Core ML is not reachable from the renderer. It needs the Python sidecar (coremltools prediction or ORT CoreML EP) or a native Swift helper.

### Gaps

- I did not retrieve the coremltools docs on per-opset macOS floors (iOS15, iOS16, iOS17, iOS18 / macOS 12 to 15).
- I found no base M1 (non-Max) Core ML depth timings.

## Electron and Chromium on macOS 12, and WebGPU features

### Takeaway

The current Electron 33 (Chromium 130) runs on macOS 11 and up. Electron 38 dropped macOS 11, and Electron 44 dropped macOS 12, following Chromium 151. So Electron 43 (Chromium 150) is the newest version that runs on macOS 12. Staying on macOS 12 freezes MONOCLE at Electron 43 or older, and 43 is at or near end of life now that Electron 46 is stable. WebGPU already works on this machine. Upgrading macOS mainly buys newer Electron and Chromium with ongoing security fixes, not WebGPU itself.

### Cited Findings

- **Electron 44:** "macOS 12 (Monterey) is no longer supported by Chromium. Older versions of Electron will continue to run on Monterey, but macOS 13 (Ventura) or later will be required to run Electron v44.0.0 and higher." | Source: [Electron breaking changes](https://www.electronjs.org/docs/latest/breaking-changes) (raw: [breaking-changes.md](https://raw.githubusercontent.com/electron/electron/main/docs/breaking-changes.md))
- **Electron 38** dropped macOS 11 and requires 12+. **Electron 33** dropped 10.15 and requires 11+ | Source: [Electron breaking changes](https://www.electronjs.org/docs/latest/breaking-changes)
- **Node.js** deployment target was raised to 13.0 after macOS 12 support was dropped | Source: [Electron PR #52286](https://releases.electronjs.org/pr/52286)
- **Release schedule:**
  - Electron 43.0.0 uses Chromium 150, with schedule dates of 2026-05-06, 2026-06-04 and 2026-06-29.
  - 44.0.0 uses Chromium 152, EOL 2027-03-02.
  - 45.0.0 uses Chromium 156.
  - 46.0.0 uses Chromium 160, with dates of 2026-10-23 and 2026-12-07.
  - 42 is listed with EOL 2026-10-20, and 40 with EOL 2026-07-01.
  - Source: [Electron releases schedule](https://releases.electronjs.org/schedule)
- **Chrome:** Chrome 150 is the last version for macOS 12, and Chrome 151 (about July 28, 2026) requires macOS 13 | Source: [MacRumors](https://www.macrumors.com/2026/01/12/google-chrome-150-last-version-support-macos-12/); [9to5Mac](https://9to5mac.com/2026/01/12/google-chrome-151-to-drop-support-for-macos-12-monterey/)
- **WebGPU shader-f16:** this WGSL extension shipped in Chrome 120. You detect it with `adapter.features.has('shader-f16')`, request it on the device, and shaders must declare `enable f16;` | Source: [Chrome: New in WebGPU 120](https://developer.chrome.com/blog/new-in-webgpu-120)
- **f16 speedup:** Chrome reports Hugging Face's WebGPU text-embedding benchmark running about 3x faster with f16 than f32 on an M1 Max | Source: [Chrome I/O 24 WebGPU blog](https://developer.chrome.com/blog/io24-webassembly-webgpu-2)

### Inferences

- **Monterey ceiling:** on macOS 12 the ceiling is Electron 43 (Chromium 150). Its Electron EOL likely falls around now (Dec 2026 to early 2027), because Electron supports the latest three majors. After that, no Electron security fixes reach Monterey.
- **Inside Electron 33 now:** WebGPU and shader-f16 should both be available. Check `adapter.features` at runtime and request `shader-f16` so onnxruntime-web can run fp16 models. MONOCLE's own notes say WebGPU already works here.
- **What a newer macOS adds for WebGPU:** mostly newer Metal drivers under Dawn and access to Electron 44 and later, not a step change in features.

### Gaps

- I did not confirm whether onnxruntime-web's WebGPU EP requests `shader-f16` automatically, or which version MONOCLE uses.
- I did not confirm whether the `timestamp-query` feature is exposed by default in Chromium 130 or 150 on macOS. In older Chrome versions it was behind a flag or quantized for privacy.
- I found no source on how Dawn's Metal backend differs between macOS 12 and macOS 14 or newer on M1.

## Open3D GPU on macOS, and alternatives for GPU TSDF fusion

### Takeaway

I found no Metal backend in Open3D. On Apple silicon the open3d wheel (0.20.0, `macosx_11_0_arm64`) does CPU-only TSDF and meshing. Open3D's GPU paths are CUDA and an experimental SYCL backend whose preview wheel was Linux-only. GPU TSDF on an M1 means writing it yourself, in WebGPU compute in the renderer, in PyTorch MPS or MLX tensor ops, or in a native Metal kernel.

### Cited Findings

- **open3d wheels:** 0.20.0 (latest) is `macosx_11_0_arm64` and 0.19.0 is `macosx_10_15_universal2` | Source: [PyPI open3d](https://pypi.org/pypi/open3d/json)
- **SYCL backend:**
  - Open3D documents an experimental SYCL backend for cross-platform GPU support, introduced in 0.19.
  - The VoxelBlockGrid TSDF pipeline is listed as supported on CPU, CUDA and SYCL.
  - The SYCL preview wheel was announced for Python 3.10 on Ubuntu 22.04+, with no macOS build mentioned.
  - Source: [Open3D SYCL docs](https://www.open3d.org/docs/latest/sycl.html)
- **Search result:** no Open3D doc, issue or roadmap entry for a Metal or Apple-GPU TSDF backend turned up. This is an absence-of-evidence finding. Open3D's Apple silicon notes cover CPU wheels and 3DML support only | Source: [Open3D news](https://www.open3d.org/news/)

### Inferences

- **Practical GPU TSDF routes on M1, roughly in order of fit for MONOCLE:**
  1. **WebGPU compute TSDF in the renderer.** This works today on macOS 12 because WebGPU already works, and it sits next to the live depth preview.
  2. **TSDF as vectorized torch ops on MPS**, such as scatter-add into a dense voxel grid. This needs macOS 14 or newer for current torch.
  3. **The same in MLX**, also macOS 14 or newer.
  4. **A small Swift/Metal helper.**
- Keep Open3D for meshing, Poisson reconstruction and I/O on CPU.
- A dense 256^3 fp32 TSDF plus weight grid is about 128 MB, which is trivial on 16 GB unified memory. A 512^3 grid is about 1 GB. These figures are arithmetic, not sourced.

### Gaps

- I did not search for existing open-source Metal or WebGPU TSDF implementations to reuse.

## Practical checklist and 16 GB memory limits

### Takeaway

Upgrade the M1 to macOS 15 or newer (26 Tahoe or 27 is fine). Then raise the pins: torch to current (2.15 wants macOS 15+), onnxruntime to current 1.3x (wants 14+), and add MLX if wanted (14+). Use the CoreML EP for ONNX models and MPS (fp16) for DA3. Before upgrading, the CoreML EP in the existing onnxruntime 1.19 and WebGPU in the renderer are the only GPU routes.

### Cited Findings

- **Version floors on M1:**

| Component   | macOS 12 (today)                  | Needs 13         | Needs 14          | Needs 15   |
| ----------- | --------------------------------- | ---------------- | ----------------- | ---------- |
| PyTorch MPS | torch 2.0 to 2.4                  | torch 2.5 to 2.8 | torch 2.9 to 2.14 | torch 2.15 |
| onnxruntime | 1.19.x, CoreML EP MLProgram works | 1.20 to 1.23     | 1.24 to 1.32      |            |
| MLX         | not available                     |                  | all current       |            |
| Electron    | up to 43                          | 44+              |                   |            |
| open3d      | 0.20 (CPU only)                   |                  |                   |            |
| coremltools | 9.0                               |                  |                   |            |

Sources: [pytorch MPSDevice.mm v2.4.0](https://raw.githubusercontent.com/pytorch/pytorch/v2.4.0/aten/src/ATen/mps/MPSDevice.mm), [v2.5.0](https://raw.githubusercontent.com/pytorch/pytorch/v2.5.0/aten/src/ATen/mps/MPSDevice.mm), [v2.9.0](https://raw.githubusercontent.com/pytorch/pytorch/v2.9.0/aten/src/ATen/mps/MPSDevice.mm), [2.15 MPS docs](https://docs.pytorch.org/docs/2.15/notes/mps.html), [PyPI onnxruntime](https://pypi.org/pypi/onnxruntime/json), [ORT CoreML EP](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html), [MLX install](https://ml-explore.github.io/mlx/build/html/install.html), [Electron breaking changes](https://www.electronjs.org/docs/latest/breaking-changes), [PyPI open3d](https://pypi.org/pypi/open3d/json), [PyPI coremltools](https://pypi.org/pypi/coremltools/json)

- **MPS and fallback flags:**
  - `PYTORCH_ENABLE_MPS_FALLBACK=1` routes unimplemented ops to CPU, but not float64.
  - Verify MPS with `torch.backends.mps.is_available()` and `is_built()`.
  - Source: [PyTorch MPS notes](https://docs.pytorch.org/docs/main/notes/mps.html)
- **ORT CoreML EP verification:** check that `"CoreMLExecutionProvider" in ort.get_available_providers()` | Source: [ORT CoreML EP](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html)
- **WebGPU verification:** `navigator.gpu.requestAdapter()`, then `adapter.features.has('shader-f16')` | Source: [Chrome: New in WebGPU 120](https://developer.chrome.com/blog/new-in-webgpu-120)

### Inferences

- **Upgrade path:**
  1. Back up the machine.
  2. Upgrade macOS 12.7.4 to 15, 26 or 27 through Software Update. 27 is supported on both M1 2020 laptops.
  3. Install Xcode command-line tools (`xcode-select --install`), which Apple's PyTorch page lists.
  4. Rebuild the bundled Python 3.12 sidecar venv with:
     - `torch` 2.15 (or `>=2.12`)
     - `onnxruntime>=1.24` (drop the `<1.20` pin)
     - optionally `mlx>=0.30`
  5. Raise the app's `LSMinimumSystemVersion` and release notes to the new floor. Combined with the earlier memory note about the 1.0.0 macOS 12 regressions, this is a deliberate support-matrix decision: either keep a macOS 12 CPU-plus-CoreML-EP build or move the app floor to 14 or 15.
  6. Bump Electron past 43 only once the floor is 13 or higher.
- **Before upgrading (macOS 12):**
  - Switch sidecar ONNX sessions to the CoreML EP with MLProgram and static shapes.
  - Keep WebGPU in the renderer, with shader-f16 for fp16 models.
  - Optionally do TSDF in WebGPU compute.
  - PyTorch MPS is only reachable by pinning `torch<=2.4.1`, which is fragile.
- **Memory on 16 GB unified memory (weights arithmetic, unsourced):**
  - DA3-LARGE, about 0.35B params, takes about 1.4 GB in fp32 or 0.7 GB in fp16 for weights.
  - VGGT-1B takes about 4 to 5 GB in fp32 or 2 to 2.5 GB in fp16 for weights.
  - Activations for multi-frame VGGT grow with frame count and resolution, and attention over all frames' tokens dominates.
  - Metal caps GPU working-set size below total RAM. PyTorch exposes `PYTORCH_MPS_HIGH_WATERMARK_RATIO` to change its allocator limit.
  - Practical guidance: run VGGT-1B in fp16 with a bounded frame batch, around 8 to 24 frames at 518 px, while Electron and the renderer also hold GPU memory.

### Gaps

- No authoritative source was retrieved for:
  - Metal's `recommendedMaxWorkingSetSize` on a 16 GB M1.
  - The default `PYTORCH_MPS_HIGH_WATERMARK_RATIO` value.
  - Measured peak memory for DA3-LARGE or VGGT-1B on MPS.
- These should be measured on the device after the upgrade, using `torch.mps.current_allocated_memory()` and `torch.mps.driver_allocated_memory()`.
- No base M1 benchmarks were found for DA3 or VGGT on MPS, MLX or Core ML.
