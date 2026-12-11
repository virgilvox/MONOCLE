# Implementing a GPU-resident depth fusion and SDF tracking core in WebGPU (Electron 33, Chromium 130)

Scope: how to build MONOCLE's real-time core (bilateral filter and pyramid, direct SDF tracking with Gauss-Newton, TSDF integrate, raycast preview, periodic surface extraction) as WGSL compute in a dedicated renderer worker, and how to test it. Researched 2026-12-11.

This builds on `docs/research/notes/Real time fusion and depth models/webgpu_wasm_rust.md` and does not repeat it. That note already covers the adapter limits on the owner's M1, the Electron to Chromium version map, the 4 ms integrate and 6.7 ms raycast baseline, the arXiv dispatch-overhead paper, Usher's whole-pipeline marching cubes times, and the JSON-RPC against binary pipe transport numbers.

Method. Most open questions here had no published numbers, so I measured them with a throwaway harness (not committed): a minimal Electron app run with the repo's own Electron binary, doing all GPU work in a dedicated Web Worker the way the fusion worker would.

- Machine: Apple M1, 16 GB (the `hw.memsize` reading on the owner's machine; the brief said 8 GB), macOS 12.7.4.
- Runtime: Electron 33.4.11, Chromium 130.0.6723.191, Node 20.18.3.
- GPU times come from timestamp queries with the `enable-webgpu-developer-features` switch, which removes quantization (verified below). Each figure is the median of 10 to 15 reps after warm-up. The same kernel varied by up to about 50% between runs, so treat single figures as plus or minus a third.
- These are labelled "local" below.

## Reductions without float atomics or subgroups (27 to 29 floats per pixel over 300k pixels)

### Takeaway

On the M1 in Chromium 130, use a two-pass workgroup tree reduction:

- Accumulate each thread's pixels in seven `vec4<f32>` registers plus a count.
- Tree-reduce in 29.7 KB of workgroup memory.
- Reduce the per-workgroup partials in one final workgroup.

With 4 pixels per thread this reduced 307,200 x 29 values in about 0.5 ms locally. Its error matched Kahan summation and was about 1,000 times smaller than sequential f32. Two alternatives are worse here:

- **64-bit fixed point built from two u32 atomics** is deterministic and slightly more accurate on JᵀJ, but no faster.
- **Plain i32 fixed point** with a single global scale is not accurate enough for Jᵀr.

### Cited Findings

- **No float atomics.** WGSL atomics are i32 and u32 only, so float sums need one of three things:
  - a tree reduction;
  - integer fixed point;
  - a compare-and-swap loop over bit-cast floats. Brush, Apache-2.0, does this for gradients with `atomicCompareExchangeWeak` in a `loop` ([Brush rasterize_backwards.wgsl, mirrored in google-research](https://github.com/google-research/google-research/blob/master/brush_splat/crates/brush-render/src/shaders/rasterize_backwards.wgsl); [Brush repo, Apache-2.0](https://github.com/ArthurBrussee/brush)).
  - Futhark's WGSL runtime, ISC licence, uses the same CAS-loop idiom for sub-word atomics ([futhark rts/wgsl/atomics.wgsl](https://github.com/diku-dk/futhark/blob/master/rts/wgsl/atomics.wgsl)).
  - An HLSL spec discussion warns that heavy CAS contention on one address can make a shader time out, and that fixed-point accumulation can overflow silently ([hlsl-specs issue 367 mirror](https://worker-github.zxx930427.workers.dev/microsoft/hlsl-specs/issues/367)).
- **Summation error theory.**
  - Naive sequential summation error grows as O(εn).
  - Pairwise (tree) summation grows as O(ε log n) and does the same n−1 additions.
  - Kahan is roughly O(ε) at several times the arithmetic ([Pairwise summation, Wikipedia](https://en.wikipedia.org/wiki/Pairwise_summation)).
- **Apple GPUs give no forward-progress guarantee between workgroups.**
  - Gridwise (UC Davis WebGPU primitives) reports that a decoupled-lookback chained scan "locks up the entire machine" on Apple hardware, and calls designs that rely on forward progress not viable in WebGPU.
  - On an M1 Max with subgroups disabled, their reduce-then-scan `HierarchicalScan` ran roughly 20 to 30 times faster than the emulated-subgroup chained scan.
  - The page states no licence ([Gridwise scan and reduce](https://gridwise-webgpu.github.io/gridwise/scan-and-reduce); [Decoupled Fallback paper](https://escholarship.org/uc/item/0bk9z4bt)).
- **Metal reduction on M1.** A Metal article targets about 55 GB/s for an M1 reduction kernel and treats reduction as bandwidth-bound. I saw only the search snippet, so this is unverified ([Better Programming](https://betterprogramming.pub/optimizing-parallel-reduction-in-metal-for-apple-m1-8e8677b49b01)).
- **Local setup.** 640x480 synthetic point-to-plane rows: J = [p×n, n], r = J·ξ + N(0, 1 mm). Each pixel contributes 21 JᵀJ terms, 6 Jᵀr terms, r² and a count. Errors are the maximum over components of |sum − f64 reference| divided by the sum of |terms|, plus the relative error of the solved 6-vector.

  "PPT" is pixels per thread, using a grid-stride loop with 256 threads per workgroup.

  | Variant (PPT, workgroups)                                                         | GPU ms     | JᵀJ err | Jᵀr err | Solution rel. err |
  | --------------------------------------------------------------------------------- | ---------- | ------- | ------- | ----------------- |
  | JS sequential f32 (`Math.fround`)                                                 | n/a        | 9.4e-5  | 1.4e-5  | 1.8e-4            |
  | JS Kahan f32                                                                      | n/a        | 3.8e-8  | 2.2e-8  | 3.2e-8            |
  | vec4 registers + tree + final pass (4, 300)                                       | 0.49       | 5.7e-8  | 3.6e-8  | 7.1e-8            |
  | vec4 registers + tree + final pass (8, 150)                                       | 0.86       | 7.2e-8  | 3.6e-8  | 1.1e-7            |
  | vec4 registers + tree + final pass (1, 1200)                                      | 2.40       | 7.2e-8  | 3.9e-8  | 1.1e-7            |
  | `array<f32,29>` per thread + 29 KB tree + final (4, 300)                          | 2.6 to 3.7 | 5.7e-8  | 3.6e-8  | 7.1e-8            |
  | same, narrow 1 KB tree run 29 times (4, 300)                                      | 2.9 to 3.6 | same    | same    | same              |
  | One pass: tree, then 64-bit fixed-point atomics, 24 fraction bits (8, 150)        | 1.6 to 4.9 | 5.8e-9  | 1.1e-8  | 6.1e-8            |
  | same (1, 1200)                                                                    | 5.1 to 5.2 | 2.8e-9  | 1.8e-7  | 7.2e-7            |
  | One pass: per-thread i32 `round(v*1024)`, workgroup atomics, then global (8, 150) | 1.1 to 2.6 | 3.7e-5  | 1.2e-3  | 4.6e-3            |
  | same (1, 1200)                                                                    | 1.1        | 4.5e-3  | 0.12    | 0.44              |
  | Per-pixel global i32 atomics, 29 per pixel (1, 1200)                              | 1.7 to 3.2 | 4.5e-3  | 0.12    | 0.44              |

  Source: local.

- **Function-scope arrays are the slow part.** The same algorithm went from 2.6 to 3.7 ms down to 0.49 ms when the dynamically indexed `var acc: array<f32, 29>` became seven named `vec4` accumulators. Source: local.
- **Pitfall: `final` is a reserved word in WGSL.** Naming an entry point `final` failed in Chromium 130 with "'final' is a reserved keyword". Source: local.
- **Uniform early exit before barriers needs `workgroupUniformLoad`.** The working pattern is `if (li == 0u) { skip = flag; }` followed by `if (workgroupUniformLoad(&skip) != 0u) { return; }`. It compiled and ran in Chromium 130. Source: local.

### Inferences

- **Recommended kernel shape for the ICP or SDF row pass:**
  - 256 threads, 4 pixels per thread.
  - Seven `vec4` accumulators plus a count. The order follows the upper triangle row by row (00 01 02 03 | 04 05 11 12 | 13 14 15 22 | 23 24 25 33 | 34 35 44 45 | 55 r0 r1 r2 | r3 r4 r5 rr), then count.
  - Store as `array<vec4<f32>, 1792>` plus `array<f32, 256>` in workgroup memory: 29,696 bytes, under the 32 KiB limit.
  - Write 8 `vec4`s per workgroup, then run a one-workgroup final pass.
  - Fuse the residual and Jacobian computation into the same kernel, so the 28 bytes per pixel never go to memory.
- **Why the tree reduction is accurate enough.** It is already pairwise: a short serial sum per thread, a log2(256) tree, then a short serial loop and log2(256) tree in the final pass. Its error is Kahan-level, so f32 is adequate for the 6x6 system and Kahan or f64 emulation is unnecessary.
- **When to use 64-bit fixed-point atomics.** Use them when bitwise determinism across runs matters, for example for regression tests on pose output: integer addition makes the result order-independent. Put a workgroup tree first so only 29 x 2 atomics per workgroup reach global memory. The code that ran locally:

  ```wgsl
  fn addFixed(k: u32, v: f32) {            // exact f32 to 64-bit fixed point, 24 fraction bits
    let a = abs(v) * 16777216.0;
    let hiF = floor(a * 2.3283064365386963e-10);
    let loF = a - hiF * 4294967296.0;       // exact because a has 24 significant bits
    var lo = u32(loF); var hi = u32(hiF);
    if (v < 0.0) { lo = ~lo + 1u; hi = ~hi + select(0u, 1u, lo == 0u); }
    let old = atomicAdd(&fx[2u * k], lo);
    atomicAdd(&fx[2u * k + 1u], hi + select(0u, 1u, old + lo < old));   // carry
  }
  ```

  Convert on the CPU, or in the solve kernel, as `(i32(hi) * 2^32 + lo) / 2^24`.

- **Do not use single-scale i32 fixed point.** Per-thread rounding of small Jᵀr terms dominates; the solution was off by 0.5% to 44% depending on how many terms were pre-summed in f32.
- **Never spin-wait across workgroups.** No "last block done" flags and no lookback, because of the Apple forward-progress hazard. Use two dispatches, or atomics that never wait.

### Gaps

- No published WebGPU reduction timings on Apple GPUs turned up; all M1 numbers here are local.
- I did not test `f16` accumulation or the Kahan-in-registers variant; the tree result made them unnecessary.
- The local data is synthetic. Real ICP rows with outlier rejection may have different magnitude spreads.

## Keeping the whole Gauss-Newton loop on the GPU

### Takeaway

Encode every iteration of a frame in one compute pass in one command buffer. Each iteration is three dispatches:

1. Rows plus workgroup reduce.
2. Final reduce.
3. A single-invocation LDLᵀ solve that updates the pose in a storage buffer and sets a per-level "converged" flag.

Locally, 19 iterations over 3 pyramid levels (57 dispatches) took 4.4 to 4.9 ms of GPU time with no CPU readback. The same 19 iterations with a CPU solve and readback each iteration took 61.5 to 63.3 ms, about 3.2 ms per iteration of round trip.

- **Per-dispatch cost on the M1 through Dawn** is about 2.7 to 2.8 µs of GPU time for back-to-back tiny dispatches, the same whether they share one pass or use one pass each.
- **Each extra `queue.submit`** costs 72 to 127 µs of CPU.
- **Each awaited completion** costs about 2.4 ms.

### Cited Findings

- **Local GN loop.**
  - Schedule: KinectFusion-style 10, 5, 4 iterations on 160x120, 320x240 and 640x480 prefixes of the synthetic data. Each iteration runs rows (vec4 kernel, PPT 4), final reduce, and a solve with `@workgroup_size(1)`.
  - All 19 iterations, one pass: 4.9 ms GPU, 6.9 ms wall, 0.1 ms JS encode.
  - Same work with one pass per dispatch: 4.4 ms GPU, 7.3 ms wall, 0.2 ms encode.
  - With a convergence threshold, so later iterations early-out on the flag: 1.49 ms GPU.
  - Solved twist: [0.00399, −0.00601, 0.00299, 0.00201, −0.001, 0.003] against the true [0.004, −0.006, 0.003, 0.002, −0.001, 0.003].
  - CPU round trip per iteration (submit, `mapAsync` the 29 sums, JS f64 Cholesky, `writeBuffer` pose): 61.5 to 63.3 ms for 19 iterations.
  - Source: local.
- **Local dispatch overhead,** measured with a tiny 64-thread dependent kernel:

  | Shape                                                        | GPU time      | Per dispatch |
  | ------------------------------------------------------------ | ------------- | ------------ |
  | 1 dispatch                                                   | 7.8 µs        | n/a          |
  | 60 dispatches, one pass                                      | 0.169 ms      | 2.8 µs       |
  | 60 passes, one dispatch each                                 | 0.175 ms      | 2.9 µs       |
  | 300 dispatches, one pass                                     | 0.82 ms       | 2.7 µs       |
  | 300 passes                                                   | 0.85 ms       | 2.8 µs       |
  | 300 `dispatchWorkgroupsIndirect` with (0,1,1)                | 2.84 ms       | 9.5 µs       |
  | 300 indirect with (1,1,1)                                    | 3.6 ms        | 12 µs        |
  | 300 dispatches of 1,200 workgroups that all return on a flag | 2.8 to 4.6 ms | 9 to 15 µs   |
  - JS encode time for 300 passes was 0.2 ms.
  - Separate submits cost 72 µs (one run) and 127 µs (another) of wall time each, awaited only at the end.
  - Source: local.

- **Published per-dispatch figures.** The arXiv paper's Dawn figures (32 to 71 µs per dispatch on Metal) come from a sequential-dispatch method with an encoder and submit per dispatch. Its breakdown puts command-buffer submission at 12.9 µs and encoder creation and finish at 12.5 µs, against under 1.5 µs each for pipeline, bind group and dispatch calls ([arXiv 2608.08730](https://arxiv.org/html/2608.08730)).
- **Indirect dispatch in Chromium.** It cost 3.5 to 4.4 times a direct dispatch locally. A plausible cause is Dawn's validation of indirect arguments; I found no source confirming it for Chromium 130.
- **6x6 solvers in WGSL.**
  - I found no published KinectFusion-style single-invocation solve in WGSL.
  - Nearby code: stensor ships `cholesky.wgsl` for 2x2 to 4x4 ([stensor cholesky](https://docs.rs/crate/stensor/0.4.0/source/src/geometry/cholesky.rs)).
  - numr has an all-WGSL Cholesky in its wgpu backend and notes WGSL has no f64 ([numr wgpu linalg](https://docs.rs/crate/numr/0.6.1/source/src/runtime/wgpu/linalg/mod.rs)).
  - Licences for both are unverified.
- **Ordering guarantee from the spec.** In a compute pass "each dispatch command (`dispatchWorkgroups()` or `dispatchWorkgroupsIndirect()`) is one usage scope" ([WebGPU spec, synchronization](https://www.w3.org/TR/webgpu/#programming-model-synchronization)).
  - Two consequences follow from per-dispatch scopes (my reading, not quoted): a buffer written as storage in dispatch k can be used as `INDIRECT` in dispatch k+1 of the same pass, and dependent dispatches see each other's writes.
  - Locally, the solve kernel's output was read correctly by the next iteration's row kernel within one pass.
- **Measured hardware limits.** The local M1 adapter in Electron 33 reports `maxComputeWorkgroupsPerDimension` 65,535. Source: local.

### Inferences

- **Frame encoding pattern** (TypeScript, one submit per frame):

  ```ts
  const enc = device.createCommandEncoder({ label: 'frame' })
  enc.clearBuffer(ctrl) // per-level converged flags = 0
  const p = enc.beginComputePass({ label: 'track', timestampWrites })
  for (const L of levels)
    for (let it = 0; it < L.iters; it++) {
      p.setPipeline(rowsPipe)
      p.setBindGroup(0, L.bind)
      p.dispatchWorkgroups(L.groups)
      p.setPipeline(finalPipe)
      p.dispatchWorkgroups(1)
      p.setPipeline(solvePipe)
      p.dispatchWorkgroups(1)
    }
  p.end()
  // integrate, raycast and shading passes follow in the same encoder, reading pose from storage
  enc.copyBufferToBuffer(poseBuf, 0, poseRing[k], 0, 64)
  device.queue.submit([enc.finish()])
  ```

- **Single-invocation solve that ran locally.** A small damping term keeps the system positive definite. Each pose increment ξ is accumulated in the `state` buffer:

  ```wgsl
  @compute @workgroup_size(1) fn solve() {
    if (state[8u + prm.level] != 0.0) { return; }        // level already converged
    var A: array<array<f32, 6>, 6>; var b: array<f32, 6>; var c = 16u;
    for (var i = 0u; i < 6u; i++) { for (var j = i; j < 6u; j++) { A[i][j] = state[c]; A[j][i] = state[c]; c++; } }
    for (var i = 0u; i < 6u; i++) { b[i] = state[37u + i]; A[i][i] = A[i][i] * (1.0 + 1e-6) + 1e-9; }
    var L: array<array<f32, 6>, 6>; var D: array<f32, 6>;
    for (var j = 0u; j < 6u; j++) {
      var d = A[j][j]; for (var k = 0u; k < j; k++) { d -= L[j][k] * L[j][k] * D[k]; }
      D[j] = d; L[j][j] = 1.0;
      for (var i = j + 1u; i < 6u; i++) { var s = A[i][j]; for (var k = 0u; k < j; k++) { s -= L[i][k] * L[j][k] * D[k]; } L[i][j] = s / d; }
    }
    var y: array<f32, 6>; var x: array<f32, 6>;
    for (var i = 0u; i < 6u; i++) { var s = b[i]; for (var k = 0u; k < i; k++) { s -= L[i][k] * y[k]; } y[i] = s; }
    for (var ii = 0; ii < 6; ii++) { let i = u32(5 - ii); var s = y[i] / D[i]; for (var k = i + 1u; k < 6u; k++) { s -= L[k][i] * x[k]; } x[i] = s; }
    var n2 = 0.0;
    for (var k = 0u; k < 6u; k++) { state[k] += x[k]; n2 += x[k] * x[k]; }
    if (n2 < state[7] * state[7]) { state[8u + prm.level] = 1.0; }   // converged flag for this level
  }
  ```

  - For a real tracker, replace `state[k] += x[k]` with an SE(3) update of a `mat4x4<f32>` pose: T ← exp(ξ)·T, with Rodrigues for R and V·v for t, and Taylor terms when θ < 1e-4. That variant was not run.
  - Store a float flag such as 1.0, not `bitcast<f32>(1u)`. That bit pattern is a subnormal that GPUs may flush to zero; this is a precaution, not a measured failure.

- **Early termination.** The cheapest option on Chromium 130 is the flag plus `workgroupUniformLoad` early return in the row and final kernels. A skipped full-resolution row dispatch costs about 9 to 15 µs, so even 15 skipped iterations add under 0.25 ms. Indirect dispatch with solver-written zero counts works but costs more per dispatch here (9.5 µs) and adds `INDIRECT` usage bookkeeping.
- **Pass and submit counts.** Several hundred passes per command buffer are fine: pass-per-dispatch cost the same GPU time as one pass, and encoding 300 passes took 0.2 ms of JS. The budget that matters is submits and awaits: one submit per frame, and never await inside the frame.
- **Implied dispatch count per frame.** At about 2.8 µs per dispatch, a full frame of about 70 dispatches (pyramid 3, bilateral 1, vertex and normal maps 3, 57 tracking, integrate 1, raycast 1, shade 1) costs about 0.2 ms in dispatch gaps. Kernel time dominates.

### Gaps

- The SE(3) composition and a real SDF residual (trilinear TSDF gradient as the Jacobian) were not run in the harness; only the linear test problem was.
- I found no source on whether Dawn's Metal backend issues one encoder per WebGPU pass or merges them. Local timings show no penalty either way.

## Readback: mapAsync latency, ring buffers, reading a pose one frame late

### Takeaway

In Chromium 130 on this M1, a copy of 256 bytes followed by `mapAsync` resolves in about 2.6 ms even though the GPU work takes microseconds. Mapping an idle buffer takes 0.2 ms, and an empty submit followed by `onSubmittedWorkDone` takes 2.4 ms, so about 2.4 ms is Chromium's completion round trip.

A ring of 3 staging buffers, mapped right after each submit and never awaited in the frame loop, delivered the pose 2.6 to 2.7 ms after submit at 30 Hz with no stalls. The same `mapAsync` through Dawn's Node bindings took 0.16 to 0.22 ms, so the extra cost is in Chromium's GPU-process path.

### Cited Findings

- **Local, Chromium 130 in a worker** (100 trials):
  - copy then `mapAsync`: median 2.6 ms, p95 2.8 to 2.9 ms.
  - `mapAsync` on an idle buffer: 0.2 ms.
  - empty submit then `onSubmittedWorkDone`: 2.4 ms.
  - `await Promise.resolve()`: under 0.05 ms.
  - Ring of 3 at 30 Hz: latency median 2.6 to 2.7 ms, p95 2.7 to 2.9 ms, 0 frames skipped because a ring slot was still mapped.
  - The developer-features switch did not change these.
  - Source: local.
- **Local, Dawn Node bindings on the same machine.** `webgpu@0.2.12` gave a `mapAsync` median of 0.16 ms, and `webgpu@0.3.0` gave 0.215 ms. Source: local.
- **Spec promise ordering.** If `b.mapAsync()` is called before `q.onSubmittedWorkDone()` on the same device, the map promise settles first; "Applications must not rely on any other promise settlement ordering" ([WebGPU spec](https://www.w3.org/TR/webgpu/#programming-model-synchronization)).
- **Upcoming synchronous mapping.** Chrome 145 prototyped an experimental worker-only `GPUBuffer.mapSync()` behind the `WebGPUMapSyncOnWorkers` feature switch ([New in WebGPU 145](https://developer.chrome.com/blog/new-in-webgpu-145)). That needs Chromium 145 or later, which first ships in Electron 41 (M146), and it is not standardized.
- **Readback hygiene.** webgpufundamentals copies into a mappable buffer only when its `mapState` is `'unmapped'`, and keeps the latest value when no fresh one is ready ([webgpufundamentals timing](https://webgpufundamentals.org/webgpu/lessons/webgpu-timing.html)).

### Inferences

- **Ring pattern for poses and diagnostics:**

  ```ts
  const ring = [0, 1, 2].map(() =>
    device.createBuffer({ size: 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
  )
  // per frame k, after encoding:  if (ring[k % 3].mapState === 'unmapped') enc.copyBufferToBuffer(state, 0, ring[k % 3], 0, 256)
  // after submit:  ring[k % 3].mapAsync(GPUMapMode.READ).then(() => { latest = new Float32Array(ring[k % 3].getMappedRange().slice(0)); ring[k % 3].unmap() })
  ```

  - The pose for frame k is visible to JS about 3 ms later, well inside the next frame's 33 ms.
  - The GPU never needs it, because the next frame's kernels read the pose from the storage buffer directly.

- **Never `await` inside the per-frame path.** Each awaited completion adds about 2.4 ms of latency even for trivial work. That is why the CPU-solve Gauss-Newton variant cost 3.2 ms per iteration.
- **Large readbacks are bandwidth-bound, not latency-bound.** Locally, reading back the 134 MB f32 TSDF plus weight took 78 to 103 ms (next section). Read meshes or bricks, not volumes.

### Gaps

- I found no published Chromium `mapAsync` latency measurements on macOS; the figures here are local only.
- The local measurements are on an idle GPU. Latency while ORT inference is queued on the same device was not measured.

## TSDF storage: packed f16 buffers, f32, 3D textures, read-write storage textures, hazards, colour

### Takeaway

Integrate is bandwidth-bound:

- Packing distance and weight as `pack2x16float` in one u32 (4 bytes per voxel) ran in 1.9 to 2.0 ms at 256^3.
- f32 pairs (8 bytes) took 4.6 to 4.9 ms.
- An r32float read-write storage texture plus an f32 weight buffer took 4.2 to 4.3 ms.

Raycast is where textures pay off. Hardware trilinear sampling of an r32float 3D texture (`float32-filterable`) took 5.5 to 5.7 ms against 11.0 to 11.3 ms for manual trilinear from a buffer. Adding SDF-distance step skipping brought it to 2.0 to 2.4 ms.

Chromium 130 allows read-write storage textures only for r32float, r32uint and r32sint. rgba16float, rgba8unorm, rgba32float and rg32float are read-only or write-only there; read-write for more formats needs `texture-formats-tier2` (Chrome 142, Electron 39).

### Cited Findings

- **Local 256^3 kernels.** 30 cm cube, 10 cm sphere, 640x480 depth, same projection code in each.

  | Kernel                                                                               | Bytes per voxel touched | GPU ms (two runs) |
  | ------------------------------------------------------------------------------------ | ----------------------- | ----------------- |
  | Integrate, f32 tsdf + f32 weight buffers                                             | 8 read + 8 write        | 4.57, 4.95        |
  | Integrate, `pack2x16float` u32 buffer                                                | 4 + 4                   | 2.04, 1.91        |
  | Integrate, `texture_storage_3d<r32float, read_write>` + f32 weight buffer            | 8 + 8                   | 4.21, 4.33        |
  | Raycast, buffer, nearest voxel, 0.75-voxel steps                                     | n/a                     | 6.63, 6.80        |
  | Raycast, buffer, manual trilinear (8 loads)                                          | n/a                     | 11.26, 11.03      |
  | Raycast, `texture_3d<f32>` + linear sampler, `textureSampleLevel`                    | n/a                     | 5.46, 5.66        |
  | Raycast, as above + step = max(0.75 voxel, 0.8·sdf·trunc) + linear hit interpolation | n/a                     | 1.98, 2.40        |
  | Integrate (storage write) then raycast (sampled) of the same texture, one pass       | n/a                     | 6.64, 6.37        |
  - All raycasts hit the sphere at 0.401 m on the centre ray; the skipping variant gave 0.4006 m.
  - Source: local.

- **Local storage-texture support in Chromium 130,** from bind group layout validation with 3D views:

  | Format                                          | read-write | read-only | write-only |
  | ----------------------------------------------- | ---------- | --------- | ---------- |
  | r32float, r32uint, r32sint                      | yes        | yes       | yes        |
  | rgba16float, rgba8unorm, rgba32float, rg32float | no         | yes       | yes        |
  | r16float                                        | no         | no        | no         |
  - `maxStorageTexturesPerShaderStage` is 8 and `maxTextureDimension3D` is 2048.
  - WGSL language features exposed: `packed_4x8_integer_dot_product`, `pointer_composite_access`, `readonly_and_readwrite_storage_textures`, `unrestricted_pointer_parameters`.
  - Source: local.

- **Feature timeline for storage textures and float filtering.**
  - Read-only and read-write storage textures shipped in Chrome 124 as the `readonly_and_readwrite_storage_textures` WGSL language feature. It also added `textureBarrier()` and recommends `requires readonly_and_readwrite_storage_textures;` at the top of the shader ([New in WebGPU 124](https://developer.chrome.com/blog/new-in-webgpu-124)). Pitfall found locally: the `requires` directive must come before any declaration, or the shader fails to compile.
  - Filterable 32-bit float textures shipped in Chrome 119 ([New in WebGPU 119](https://developer.chrome.com/blog/new-in-webgpu-119)).
  - Rendering to a slice of a 3D texture shipped in Chrome 125 ([New in WebGPU 124, feature list](https://developer.chrome.com/blog/new-in-webgpu-124.md.txt)).
  - `texture-formats-tier1` (more storage formats, read-only or write-only) and `texture-formats-tier2` (read-write for "specific formats") shipped in Chrome 142. The post's sample code spells them in the singular, `texture-format-tier1`, which conflicts with its prose ([New in WebGPU 142](https://developer.chrome.com/blog/new-in-webgpu-142)).
- **Hazards.**
  - In a compute pass each dispatch is its own usage scope.
  - Writable storage cannot share a usage scope with a sampled (constant) usage of the same subresource.
  - A render pass is one usage scope for the whole pass ([WebGPU spec](https://www.w3.org/TR/webgpu/#programming-model-synchronization)).
  - Locally, integrate-then-sample of the same 3D texture in two dispatches of one pass validated and gave correct hits.
- **The paper's 16-bit argument.** KinectFusion stores distance and weight in 16 bits each, and the paper says 6 bits suffice for distance (see the earlier note).

### Inferences

- **Bandwidth arithmetic.**
  - At 256^3 (16.8M voxels), each byte per voxel of read plus write costs about 0.25 ms at the measured roughly 4.3 ms for 16 B/voxel. That is about 62 GB/s effective, near the M1's roughly 68 GB/s.
  - 384^3 is 3.375 times the voxels: about 6.5 ms packed and 16 ms as f32 pairs (computed, not measured).
- **Recommended layout on Chromium 130:**
  - **TSDF and weight:** one `array<u32>` with `pack2x16float(vec2(tsdf, weight))`. That is 4 B per voxel, 67 MB at 256^3 and 226 MB at 384^3, and the fastest integrate measured.
  - **Colour:** a second `array<u32>` with `pack4x8unorm`, updated as a weighted average in f32 and repacked. That adds 4 B per voxel and only touches voxels inside the truncation band.
  - **Raycast:** march coarse steps on the packed buffer with nearest samples and SDF-based skipping. Do manual trilinear only in the final bracket and for normals.
  - **Alternative that was measured:** keep the TSDF in an r32float read-write texture to get hardware trilinear and the 2.0 to 2.4 ms skipping raycast. This costs 8 B per voxel unless the weight is packed elsewhere; integrate was about 4.2 ms with an f32 weight.
- **`shader-f16` storage (`array<vec2<f16>>`)** has the same 4-byte footprint as `pack2x16float`. It is not needed for bandwidth, and core `pack2x16float` works without the feature.
- **rgba16float and rgba8unorm 3D textures** can be written (write-only) and sampled, but not read-modify-written in one dispatch on Chromium 130. They suit a derived per-frame copy, such as a shading volume, not the fused state.

### Gaps

- I did not measure f16-precision artefacts in the fused surface.
- I did not measure a packed-buffer raycast with skipping; its 3 to 5 ms estimate is an inference.
- The `texture-formats-tier2` format list was not found, so whether `rg16float` or `rgba16float` get read-write there is unknown.
- I found no source confirming that Dawn inserts Metal barriers between dependent dispatches; correctness was only checked by results.

## Sparse volumes (voxel block hashing) versus a dense grid with a movable origin

### Takeaway

I found no WebGPU or WGSL voxel-block-hashing implementation to adapt. The pattern is implementable: open-addressing hash on packed block coordinates with `atomicCompareExchangeWeak` on u32, block allocation with `atomicAdd` on a pool counter, and visible-block lists by atomic append.

For 5 to 40 cm objects a dense grid is enough:

- 256^3 gives 0.24 mm voxels on a 6 cm cube and 1.95 mm on a 50 cm cube.
- 384^3 gives 1.3 mm on a 50 cm cube, at 226 MB packed.

Make the origin movable with toroidal indexing rather than hashing.

### Cited Findings

- **GitHub code search** for WGSL files containing "voxel hash" or "atomicCompareExchangeWeak hash" returned no TSDF hashing code. `atomicCompareExchangeWeak` shows up in WGSL mostly for float-add CAS loops (Brush) and sub-word atomics (Futhark). Source: local `gh search code`, 2026-12-11. Indicative only.
- **Block structure.**
  - ASH uses small dense blocks (8^3 or 16^3) as the hash unit, with simple 3D indexing inside a block ([ASH, arXiv 2110.00511](https://arxiv.org/pdf/2110.00511)).
  - A hash-blocked TSDF study uses open addressing with linear probing, keeps the table at most half full, and maps block coordinates to indices in a flat voxel pool ([arXiv 2608.08287](https://arxiv.org/pdf/2608.08287)).
  - A GPU voxel hashing post builds a cuckoo table with only atomic exchanges ([liamp, GPU hash tables for voxels](https://liamp.gitlab.io/posts/voxel-gpu-hashing)).
- **Forward-progress hazard on Apple.** Any insertion scheme that waits on another workgroup's in-progress write risks the machine-wide lockup Gridwise saw ([Gridwise](https://gridwise-webgpu.github.io/gridwise/scan-and-reduce)).
- **Local costs** (dense 256^3, 4 B/voxel): integrate 1.9 to 2.0 ms, raycast with skipping 2.0 to 2.4 ms. Source: local.

### Inferences

- **Dense voxel sizes** (computed, with 25% margin around the object):

  | Object size | Box edge | 256^3 voxel | 384^3 voxel |
  | ----------- | -------- | ----------- | ----------- |
  | 5 cm        | 6.25 cm  | 0.24 mm     | 0.16 mm     |
  | 20 cm       | 25 cm    | 0.98 mm     | 0.65 mm     |
  | 40 cm       | 50 cm    | 1.95 mm     | 1.30 mm     |
  - Depth-camera noise at close range is likely larger than these voxels. If so, 256^3 is sufficient and 384^3 only helps the 40 cm case. The noise figure is unsourced here.
  - Pick the box size per scan from the first frame's object extent.

- **Movable origin.** Address voxel v as `((v + offset) mod n)` per axis. Shifting the volume by k voxels then only clears the k slabs that wrap, with no copy. Keep the offset in the uniform block; integrate, raycast and meshing all add it before indexing.
- **If hashing is needed later** (room-scale or turntable-plus-handheld):
  - Pack (bx, by, bz) as 10 bits each into a u32 key, with 0xffffffff as the empty key.
  - Insert with a bounded probe loop: `let r = atomicCompareExchangeWeak(&keys[h], EMPTY, key)`; if `r.exchanged`, or `r.old_value == key`, take slot h; otherwise h = (h + 1) & mask. Retry spurious weak failures.
  - Allocate block data with `atomicAdd(&poolTop, 1u)` after a successful key insert. Use a separate value array written only by the winning thread. Readers treat value 0xffffffff as "allocating" and skip the block this frame instead of spinning.
  - Build the visible-block list each frame with atomic append from a per-pixel or per-block pass, then dispatch integrate and raycast indirectly over that list. Indirect costs about 10 to 12 µs per dispatch locally, which is negligible.

### Gaps

- No WebGPU voxel hashing implementation, benchmark or licence was found.
- I did not measure the probe-loop cost under contention on Apple GPUs.

## Surface extraction at 1 to 2 Hz for a 256^3 volume

### Takeaway

Do extraction on the GPU and read back only the mesh. A naive two-pass GPU surface nets (cells with atomic vertex append, then quads with atomic triangle append) took 12 ms of GPU time on the full 256^3 volume. Including clears and two readbacks, the end-to-end time was 23.7 ms for 81,172 vertices and 177,172 triangles, matching a JS reference exactly.

The CPU route costs about 80 to 100 ms just to read back 134 MB (f32 pair) and about 1 s for naive JS surface nets. A WASM fast-surface-nets would cut the meshing part but not the readback.

Usher's MIT-licensed WebGPU marching cubes is the reference for a scan-based, ordered output.

### Cited Findings

- **Local GPU surface nets** (256^3 sphere, f32 TSDF and weight):
  - Pass 1 runs over 255^3 cells with 8 corner loads each. Surface cells place a vertex at the mean of edge crossings, take an index by `atomicAdd`, and store index+1 in a dense u32 cell map (67 MB), cleared with `clearBuffer`.
  - Pass 2 runs one thread per vertex and emits 2 triangles per sign-changing edge from the cell's minimum corner, using the 4 cells sharing that edge.
  - GPU 12.0 ms (p95 12.4); end to end, with the count readback then range readbacks, 23.7 ms.
  - Source: local.
- **Local CPU path.** Copy plus `mapAsync` of tsdf and weight (2 x 67 MB) took 78 to 103 ms; naive JS surface nets over 16.6M cells took 943 to 1,149 ms in the worker. Source: local.
- **Usher's WebGPU marching cubes.**
  - Pipeline: mark active voxels; exclusive scan; compact active voxel IDs; count vertices per active voxel from the case table; exclusive scan; write vertices; draw unindexed.
  - The scan is a GPU Gems 3 work-efficient scan in three shaders: `exclusive_scan_prefix_sum.wgsl`, `exclusive_scan_prefix_sum_blocks.wgsl` and `exclusive_scan_add_block_sums.wgsl`. Large arrays are chunked within the max dispatch size using dynamic buffer offsets.
  - It reports no per-stage timings ([Will Usher, WebGPU Marching Cubes](https://www.willusher.io/graphics/2024/04/22/webgpu-marching-cubes)).
  - The repo is MIT licensed ([Twinklebear/webgpu-marching-cubes](https://github.com/Twinklebear/webgpu-marching-cubes)).
- **CPU meshing libraries.**
  - fast-surface-nets (Rust) is dual licensed MIT OR Apache-2.0; version 0.2.1, January 2025 ([fast-surface-nets Cargo.toml](https://docs.rs/crate/fast-surface-nets/0.2.0/source/Cargo.toml); [repo](https://github.com/bonsairobo/fast-surface-nets-rs)). I found no wasm32 build or WASM benchmark.
  - JS: `isosurface` (surface nets, marching cubes and marching tetrahedra; MIT; last published 2014) and `surface-nets` (ndarray, MIT) by Mikola Lysenko. No benchmarks were found ([mikolalysenko/isosurface](https://github.com/mikolalysenko/isosurface); [surface-nets on npm](https://npmjs.org/package/surface-nets)).

### Inferences

- **What the GPU route costs.** At 1 to 2 Hz, 12 ms of GPU work is 1.2% to 2.4% of GPU time, cheaper than a single CPU readback.
- **How to make it cheaper:**
  - Keep a per-brick (8^3) occupancy or dirty bitmask written during integrate, and run the cell pass only over bricks that contain a sign change.
  - Replace the dense cell map with a per-brick map.
  - Store vertices in world units, with normals from the TSDF gradient, so three.js can upload them directly.
- **Which algorithm.** Atomic-append ordering is nondeterministic. If stable vertex order matters, for diffing or tests, use Usher's scan-and-compact order instead; it costs a few more passes. Surface nets give fewer, better-shaped triangles than marching cubes on noisy TSDFs. Marching cubes is the safer choice where exact watertightness per cell is required.
- **Where the CPU belongs.** The CPU route (readback plus WASM meshing) only makes sense for export-time meshing at higher resolution, where seconds are acceptable. The readback of a packed 4 B/voxel volume would be about half of the measured 134 MB time (inference).

### Gaps

- No M1 timing for Usher's marching cubes (his figures are M2 Max and RTX 3080).
- No WASM fast-surface-nets timing.
- The GPU surface nets here did not compute normals or world-space transforms.

## Rendering the preview from the worker (OffscreenCanvas, presenting, three.js)

### Takeaway

In Electron 33 a canvas transferred with `transferControlToOffscreen()` to a dedicated worker accepts a `'webgpu'` context. The worker has `requestAnimationFrame`, which ran at 16.7 ms intervals even with the BrowserWindow hidden (`show: false`, `paintWhenInitiallyHidden: true`).

For compositing with three.js on the main thread:

- **Layered canvases:** place the WebGPU canvas under or over the three.js canvas with CSS, which costs no copies.
- **ImageBitmap transfer:** render into a worker-owned `OffscreenCanvas` and post `transferToImageBitmap()` results (0 to 0.1 ms per frame locally) for three.js to use as a texture.

A GPUDevice or GPUBuffer cannot be posted between threads.

### Cited Findings

- **Local OffscreenCanvas results.**
  - `canvas.getContext('webgpu')` on the transferred canvas succeeded.
  - `navigator.gpu.getPreferredCanvasFormat()` returned `bgra8unorm`.
  - Worker `requestAnimationFrame` existed, with 39 intervals at median 16.7 ms.
  - A worker-created `new OffscreenCanvas(640, 480)` with a WebGPU context: `transferToImageBitmap()` took median 0.0 ms, p95 0.1 ms.
  - On the page, `bitmaprenderer.transferFromImageBitmap` took 0.9 ms (one sample).
  - Source: local.
- **Local clone attempts.** `postMessage(device)` threw "DataCloneError: ... GPUDevice object could not be cloned", and the same for GPUBuffer. Source: local.
- **History of the cloning question.**
  - In 2020 the WebGPU editors said the intent was for GPUDevice to become cloneable for multi-worker use ([public-gpu, Kai Ninomiya, 2020](https://lists.w3.org/Archives/Public/public-gpu/2020Apr/0016.html)).
  - The current spec notes WebGPU "does not expose new states to JavaScript" shared between agents ([WebGPU spec](https://www.w3.org/TR/webgpu/#programming-model-synchronization)).
- **Resizing a transferred canvas.**
  - After transfer, setting `width` on the placeholder canvas throws; size is controlled from the worker's OffscreenCanvas ([Mozilla bug 1747476](https://bugzilla.mozilla.org/show_bug.cgi?id=1747476); [HN comment](https://news.ycombinator.com/item?id=48299102), informal).
  - The WebGPU canvas texture tracks the OffscreenCanvas size at each `getCurrentTexture()` (spec behaviour; not separately verified here).
- **Headless capture.** WebGPU canvas presentation may not reach the compositor in headless Chrome, so screenshots come out black while buffer readback still works ([agent-browser WebGPU notes](https://agent-browser.dev/webgpu), third-party).

### Inferences

- **Preview path in the fusion worker:**
  - The raycast writes depth, normals and colour to storage buffers.
  - A full-screen-triangle render pass shades them into the canvas texture: a fragment shader reads the buffers by `@builtin(position)`.
  - Use `alphaMode: 'premultiplied'` if the canvas sits over three.js, and clear to transparent where there was no hit.
  - Drive it from the worker's `requestAnimationFrame` or from frame arrival, not from the main thread.
- **three.js integration options, cheapest first:**
  1. **Two stacked canvases.** three.js (WebGL) on top draws gizmos and the extracted mesh with a transparent clear; the WebGPU canvas is underneath. The camera pose is sent from the worker per frame through the pose ring readback (about 3 ms latency).
  2. **ImageBitmap per frame** into a `THREE.Texture` on a full-screen quad. This costs a texture upload per frame in WebGL; its time was not measured.
  3. **Mesh only.** Post vertex and index ArrayBuffers (transferred) from the extraction readback at 1 to 2 Hz into a `BufferGeometry`. This is the right path for the 3D mesh view and export.
- **Resizing.** Handle resize by posting the new size to the worker, setting `offscreen.width` and `offscreen.height` there, and reconfiguring only if the format changes.

### Gaps

- I did not measure three.js ImageBitmap texture upload cost or the compositing cost of stacked canvases.
- I did not test whether a WebGPU canvas in a worker keeps presenting when the window is occluded or minimized on macOS 12.

## Device sharing with onnxruntime-web, and one worker or two

### Takeaway

A GPUDevice cannot cross threads, so zero-copy model-to-fusion requires ORT and fusion in the same worker on the same device. In the installed onnxruntime-web 1.27.0 the `onnxruntime-web/webgpu` import is the native WebGPU EP build, which accepts a user device per session via `executionProviders: [{ name: 'webgpu', device }]`. MONOCLE can therefore create the device itself, with `float32-filterable`, `timestamp-query`, `shader-f16` and maximum limits, and hand it to ORT.

The older JSEP backend always creates its own device: it ignores a device you set on `env.webgpu.device` and does not request `float32-filterable`. `preferredOutputLocation: 'gpu-buffer'` dates from 1.17.

### Cited Findings

- **What the installed package resolves to.**
  - Its `package.json` pins `"onnxruntime-web": "^1.23.0"`, and the lockfile resolves 1.27.0.
  - In 1.27.0 the `./webgpu` export maps to `dist/ort.webgpu.bundle.min.mjs`, which loads `ort-wasm-simd-threaded.asyncify.wasm` (the native EP build), not the `.jsep` build ([onnxruntime-web 1.27.0 package.json](https://cdn.jsdelivr.net/npm/onnxruntime-web@1.27.0/package.json)).
  - Source: local inspection of the installed package.
- **Custom device in the native EP.** `session-options.ts` in 1.27.0 accepts `webgpuOptions.device` and throws "Invalid GPU device set in WebGPU EP options." unless it is a `GPUDevice` ([session-options.ts 1.27.0](https://cdn.jsdelivr.net/npm/onnxruntime-web@1.27.0/lib/wasm/session-options.ts)).
- **ORT docs on `env.webgpu.device`.** The current docs call the property output-only and say to pass a custom device per session through `executionProviders` ([Env.WebGpuFlags](https://onnxruntime.ai/docs/api/js/interfaces/Env.WebGpuFlags.html)).
- **The JSEP backend ignores a user device.**
  - In 1.27.0, JSEP `initialize()` always calls `adapter.requestDevice()`. It requires `chromium-experimental-timestamp-query-inside-passes` or `timestamp-query`, `shader-f16` and `subgroups` when available, plus the adapter's maximum limits.
  - It then redefines `env.webgpu.device` as a non-writable property holding its own device ([backend-webgpu.ts 1.27.0](https://cdn.jsdelivr.net/npm/onnxruntime-web@1.27.0/lib/wasm/jsep/backend-webgpu.ts)).
  - This conflicts with the `onnxruntime-common` typings, which say a device set before the first session "will be used" ([onnxruntime-common 1.27.0 env.ts](https://cdn.jsdelivr.net/npm/onnxruntime-common@1.27.0/lib/env.ts)).
- **IO binding rules** ([ORT WebGPU EP tutorial](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html)):
  - `preferredOutputLocation: 'gpu-buffer'`, or a per-output map, keeps outputs on the GPU.
  - `Tensor.fromGpuBuffer(buffer, { dataType, dims })` wraps app buffers, which need `STORAGE | COPY_SRC | COPY_DST` and sizes rounded up to 16 bytes.
  - App-created GPU tensors do not own their buffer. ORT-created outputs do, and must be `dispose()`d.
- **Version history.**
  - IO binding arrived with WebGPU in 1.17 ([Microsoft Open Source blog, ORT Web WebGPU](https://opensource.microsoft.com/blog/?p=95110)).
  - The 1.29.0 release deprecated JSEP in favour of the native WebGPU EP (earlier note).

### Inferences

- **Recommended setup for webcam modes (one worker):**

  ```ts
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  const want: GPUFeatureName[] = ['float32-filterable', 'timestamp-query', 'shader-f16']
  const L = adapter.limits
  const device = await adapter.requestDevice({
    requiredFeatures: want.filter((f) => adapter.features.has(f)),
    requiredLimits: {
      maxBufferSize: L.maxBufferSize,
      maxStorageBufferBindingSize: L.maxStorageBufferBindingSize,
      maxComputeWorkgroupStorageSize: L.maxComputeWorkgroupStorageSize,
      maxComputeInvocationsPerWorkgroup: L.maxComputeInvocationsPerWorkgroup,
      maxComputeWorkgroupSizeX: L.maxComputeWorkgroupSizeX,
      maxComputeWorkgroupsPerDimension: L.maxComputeWorkgroupsPerDimension,
    },
  })
  const session = await ort.InferenceSession.create(modelBytes, {
    executionProviders: [{ name: 'webgpu', device }],
    preferredOutputLocation: 'gpu-buffer',
  })
  const { depth } = await session.run(feeds) // depth.gpuBuffer stays on the GPU
  // bind depth.gpuBuffer as read-only storage in the scale-and-shift and integrate passes, then depth.dispose()
  ```

- **One worker or two:**
  - **Webcam modes:** put depth inference and fusion in one worker. Model depth is the fusion input, so the two stages are sequential anyway, and sharing the device avoids a 2.6 ms readback plus a copy.
  - **Astra depth mode:** ORT is not needed and the fusion worker runs alone.
  - **Running both concurrently** (for example, model depth to fill sensor holes) would put the 100 ms-class inference on the same GPU queue as 33 ms fusion frames. ORT's submissions would delay tracking, so time-slice inference (every Nth frame) or keep a second device in a second worker and pass depth through a CPU readback.
- **Pin or test the ORT version.** If the import ever resolves to a JSEP build, the user device is ignored silently and bindings fail later with "device mismatch" validation errors. Check `session` creation against `ort.env.webgpu.device === device` in a test.

### Gaps

- I did not run the native EP with a user-created device in Electron 33, and I did not check the native EP's output buffer usage flags.
- GPU queue contention between ORT and fusion on one device is unmeasured.
- I could not find which onnxruntime-web version first mapped `./webgpu` to the native EP build.

## Moving binary frames: MessagePortMain, webContents.postMessage, utilityProcess, stdout framing

### Takeaway

For 614,400-byte uint16 frames at 30 fps every Electron path measured costs about 1 to 1.5 ms round trip, including the worker's `writeBuffer`. Bursts reach 600 to 870 MB/s, so transport is not a bottleneck:

- Main to worker over a `MessageChannelMain` port: 1.24 ms.
- `webContents.send` to the page, then a transfer to the worker: 1.49 ms.
- A `utilityProcess` posting directly to the worker's port: 1.00 ms, which keeps main's JS thread off the path.

ArrayBuffers are copied at every process hop: `MessagePortMain.postMessage` can only transfer ports. Only the page-to-worker hop is zero-copy.

Recommended topology:

1. The sensor helper (OpenNI2 C or Python) writes length-prefixed frames to its stdout.
2. A `utilityProcess` reads and parses them.
3. The utility process posts each frame on a port whose other end main has handed to the renderer, which forwards it to the fusion worker.

### Cited Findings

- **Local transport measurements.** 150 frames per phase of 614,400 B; the worker calls `queue.writeBuffer` then acks on the port. RTT is measured in the sender.

  | Path                                                                                                                      | Paced 30 fps RTT median / p95 / max | Burst throughput                |
  | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------- |
  | Main `MessagePortMain` to worker port                                                                                     | 1.24 / 1.75 / 3.04 ms               | 606 MB/s (150 frames in 152 ms) |
  | Main `webContents.send` to page, page transfers ArrayBuffer to worker                                                     | 1.49 / 1.95 / 4.43 ms               | 839 MB/s (110 ms)               |
  | `utilityProcess` port to worker port (channel made in main, both ends transferred, so main's JS never handles the frames) | 1.00 / 1.49 / 4.04 ms               | 868 MB/s (106 ms)               |
  - One-way latencies computed from `performance.timeOrigin` across processes were inconsistent (utility one-way 1.8 ms against 1.0 ms RTT), so cross-process clocks are not comparable at the ms level.
  - Source: local.

- **What Electron 33 can transfer.**
  - `MessagePortMain.postMessage(message, transfer?: MessagePortMain[])` transfers only ports ([MessagePortMain docs](https://www.electronjs.org/docs/latest/api/message-port-main)).
  - `webContents.postMessage(channel, message, transfer?: MessagePortMain[])` delivers ports that become DOM `MessagePort`s in the renderer, on `event.ports` ([webContents docs](https://www.electronjs.org/docs/latest/api/web-contents)).
  - Source: also the Electron 33.4.11 typings in the installed package.
- **Handing a port to an isolated renderer.**
  - The ordinary `send` and `invoke` cannot transfer ports.
  - With `contextIsolation: true`, the preload receives the port and forwards it to the main world with `window.postMessage('main-world-port', '*', event.ports)`, checking `event.source === window` on the page side.
  - Ports can also be sent on to Web Workers ([Electron MessagePorts tutorial](https://www.electronjs.org/docs/latest/tutorial/message-ports)).
  - Locally, the page forwarded the port to a dedicated worker with `worker.postMessage(msg, [port])`, and the worker used `port.onmessage` directly.
- **utilityProcess.**
  - It arrived in Electron 22: a Chromium-service child with Node integration that can talk to sandboxed renderers over MessageChannel ([Electron 22 release](https://electronjs.org/blog/electron-22-0)).
  - `utilityProcess.fork(path, args, { stdio: 'pipe', serviceName })` exposes `child.stdout` as a stream. stdin must be `ignore`.
  - Ports go to the child with `child.postMessage(msg, [port])` and arrive as `e.ports` on `process.parentPort` ([utilityProcess docs](https://www.electronjs.org/docs/latest/api/utility-process)).
- **Upcoming Electron IPC change.** Electron PR 52923 moves IPC to a `SerializedValue` with BigBuffer that writes large values to shared memory ([Electron PR 52923](https://releases.electronjs.org/pr/52923)). I did not find which release carries it; it is not in Electron 33.
- **Existing project assets.** `sidecar/monocle_sidecar/sensors/wire.py` already does binary length-prefixed framing for Astra depth. The earlier note measured a binary pipe round trip of about 0.76 ms for uint16 frames.

### Inferences

- **Wiring in main:**

  ```ts
  const { port1, port2 } = new MessageChannelMain()
  const sensor = utilityProcess.fork(sensorEntry, [], {
    serviceName: 'monocle-sensor',
    stdio: 'ignore',
  })
  sensor.postMessage({ kind: 'frames-port' }, [port1]) // utility gets one end
  win.webContents.postMessage('frames-port', null, [port2]) // renderer gets the other
  // preload: ipcRenderer.on('frames-port', (e) => window.postMessage({ kind: 'frames-port' }, '*', e.ports))
  // page:    worker.postMessage({ kind: 'frames-port' }, [event.ports[0]])
  ```

- **Inside the utility process:**
  - Spawn the native or Python helper with Node's `child_process.spawn` and read its stdout.
  - Frame format: fixed header (magic u32, sequence u32, timestamp u64 in µs, width u16, height u16, pixel format u16, payload length u32), then the payload.
  - Parse with a growable buffer; pipe chunks will not align to frames.
  - Post `{ seq, ts, buf }` with `buf` as a fresh ArrayBuffer per frame, and drop frames if the worker's ack lags by more than two frames.
- **Why not route through main.** Main is the UI and window-management thread. A utility process keeps 18 MB/s of copies off it and isolates helper crashes, and the measured cost is the lowest of the three paths.
- **Inside the worker.** `device.queue.writeBuffer(depthU16, 0, buf)` into a `u32` storage buffer. Unpack pairs in WGSL with `extractBits` or shifts, or upload into an `r16uint` texture. No CPU conversion to float is needed.

### Gaps

- I did not measure the utility-to-helper stdout leg inside Electron; the earlier note's Node measurement stands in.
- I did not check whether `child_process.spawn` inside a `utilityProcess` behaves differently under macOS hardened runtime or sandbox entitlements in a signed build.

## Testing WGSL: CPU references, vitest, Dawn Node bindings, Deno, wgpu, Electron with Playwright, CI runners

### Takeaway

Use three layers of tests:

1. **Fast vitest unit tests in Node** against TypeScript CPU reference implementations in f64.
2. **WGSL-on-GPU tests through the `webgpu` npm package (Dawn Node bindings).** Only versions up to 0.3.0 load on macOS 12; 0.3.5 and later fail with a missing Metal symbol, and 0.6.2 is built for macOS 26.
3. **A Playwright `_electron.launch` integration suite** that runs the same kernels inside the real Electron 33, as `apps/desktop/scripts/bench-webgpu-tsdf.mjs` already does.

Compare GPU output against the CPU reference with tolerances scaled by the sum of absolute terms for reductions, and with geometric tolerances for TSDF and meshes.

On GitHub Actions, standard runners have no usable GPU. Linux can run WebGPU on SwiftShader or lavapipe; real GPUs need paid GPU runners; macOS arm64 runners are virtualized, so Metal there is unreliable.

### Cited Findings

- **Local, `webgpu` npm on macOS 12.7.4 arm64:**
  - 0.2.12 (April 2025) and 0.3.0 (June 2025) load and run compute correctly, with an adapter description of "Metal driver on macOS Version 12.7.4".
  - 0.3.5 (September 2025), 0.3.8, 0.4.0 and 0.6.2 fail at `dlopen` with "Symbol not found: (_OBJC_CLASS_$_MTLLogStateDescriptor)". 0.3.3 did not install.
  - The 0.6.2 `dawn.node` has `minos 26.0` in its Mach-O load commands.
  - 0.6.2 ships prebuilt binaries for darwin-universal, linux-arm64, linux-x64, win32-arm64 and win32-x64, and its package.json says MIT.
  - Dawn Node 0.2.12 exposes the `subgroups` feature on this M1, which Chromium 130 does not.
  - Source: local.
- **node-webgpu usage and limits.**
  - Usage: `import { create, globals } from 'webgpu'; Object.assign(globalThis, globals); const gpu = create([])`.
  - Options: `backend=`, `adapter=`, `enable-dawn-features=`.
  - No canvas, VideoFrame or image integration.
  - Node will not exit while the GPU object is referenced; delete `navigator.gpu` to fix ([dawn-gpu/node-webgpu](https://github.com/dawn-gpu/node-webgpu)).
  - The README lists both BSD-3-Clause and MIT in different places.
- **Software adapters for dawn.node.** Use `VK_ICD_FILENAMES` pointing at SwiftShader's or lavapipe's ICD JSON. Dawn can build lavapipe on Linux ([dawn.node README](https://dawn.googlesource.com/dawn/+/HEAD/src/dawn/node/README.md)).
- **Headless Chrome WebGPU on Linux.**
  - Chrome's blog uses `headless=new`, `use-angle=vulkan`, `enable-features=Vulkan`, `disable-vulkan-surface` and `enable-unsafe-webgpu`, all passed as command-line switches. Without a working driver it falls back to "SwiftShader Device (Subzero)" ([Chrome, Supercharge Web AI testing](https://developer.chrome.com/blog/supercharge-web-ai-testing)).
  - Emscripten's CI used `enable-unsafe-webgpu`, `use-webgpu-adapter=swiftshader` and `enable-features=Vulkan` ([emscripten webgpu_testing commit](https://chromium.googlesource.com/external/github.com/emscripten-core/emscripten/+/refs/heads/webgpu_testing%5E%21/)).
- **Deno.** Its WebGPU is built on wgpu, sits behind an unstable flag, and returns a null adapter without a GPU. Deno's own tests use WARP and lavapipe ([Deno WebGPU compute example](https://docs.deno.com/examples/webgpu_compute/); [Deno WebGPU docs](https://docs.deno.com/runtime/desktop/webgpu/)).
- **wgpu.** Its CI matrix runs DX12 on WARP, Vulkan on lavapipe ("cts hangs") and GLES on llvmpipe; Metal needs a real GPU ([gfx-rs/wgpu README testing table, seen via a mirror](https://github.com/gfx-rs/wgpu)). A Mozilla bug says the WebGPU CTS needs Mesa lavapipe 22.1.2 or later ([Mozilla bug 1837027](https://bugzilla.mozilla.org/show_bug.cgi?id=1837027)).
- **GitHub Actions.**
  - GPU-hosted runners (NVIDIA T4, Linux and Windows) have been GA since July 2024, for Team and Enterprise Cloud plans only ([GitHub changelog](https://github.blog/changelog/2024-07-08-github-actions-gpu-hosted-runners-are-now-generally-available)).
  - On macOS arm64 runners, PyTorch reports MPS as available when it is not ([pytorch issue 125197](https://www.github.com/pytorch/pytorch/issues/125197)).
  - WebGL failed on macos-13 runners but worked on macos-14 ([WebKit bug 278277](https://bugs.webkit.org/show_bug.cgi?id=278277)).
  - CircleCI's macOS VMs report "no available Metal device" ([CircleCI](https://support.circleci.com/hc/en-us/articles/360052160592-Tests-Fail-With-Error-There-is-no-available-Metal-device-on-this-system)).
  - The macos-14 image was retired on November 2, 2026 ([GitHub changelog](https://github.blog/changelog/2026-10-01-github-actions-macos-14-runner-image-retirement)).
- **Vitest browser mode.** It passes Playwright launch options to `browser.launch`. Recent docs use `provider: playwright({ launchOptions: { args: [...] } })` ([Vitest playwright provider](https://vitest.dev/config/browser/playwright)). The repo has vitest 3.2.7 in Node environment, and no `@vitest/browser` installed. Source: local.
- **Playwright Electron harness.** `apps/desktop/scripts/bench-webgpu-tsdf.mjs` launches the built app with `_electron.launch` and runs WebGPU in `page.evaluate`. The repo has playwright 1.61.1. Source: local.

### Inferences

- **Test pyramid for the core:**
  1. **Pure TS references** (vitest, Node, every CI OS): f64 versions of bilateral filter, pyramid, residual and Jacobian rows, the 6x6 solve, SE(3) update, integrate on small grids (32^3), raycast on a few rays, and surface nets on tiny grids. Keep them next to the WGSL modules, for example `fusion/integrate.wgsl` with `fusion/integrate.ref.ts` and `integrate.test.ts`.
  2. **GPU kernel tests** (vitest, Node, `webgpu` pinned to 0.3.0 for macOS 12 developers; newer on Linux and Windows CI). Load the same WGSL strings, run on small inputs, and compare to layer 1:
     - **Reductions:** max |gpu − ref| / Σ|terms| < 1e-6 (local tree runs gave 4e-8 to 7e-8).
     - **Solves:** relative error < 1e-5.
     - **TSDF:** |gpu − ref| < 1e-3 of truncation in f32, about 1e-3 absolute for packed f16 (11-bit mantissa).
     - **Meshes:** equal vertex and triangle counts on symmetric scenes (as in the local surface nets check), otherwise a Hausdorff bound in voxels.
  3. **Electron integration** (Playwright `_electron`, the real Chromium 130 and Dawn): a smoke suite of the full frame on synthetic depth, asserting pose recovery within 1 mm and 0.1 degrees, and timing budgets on developer machines only.
- **Guarding against Dawn version skew.** Dawn Node is newer than Chromium 130's Dawn: it exposes `subgroups` and newer WGSL. Have the kernel loader reject `enable subgroups` and any `requires` not present in `navigator.gpu.wgslLanguageFeatures` on Chromium 130, and run layer 3 before release.
- **CI plan:**
  - Linux x64 runs layers 1 and 2 on lavapipe (`mesa-vulkan-drivers` with `VK_ICD_FILENAMES`), or SwiftShader through headless Chrome for browser-mode tests.
  - Windows runs layer 2 on D3D12 WARP if the runner has it (unverified).
  - macOS runners run layer 1 only.
  - Layer 3 and performance checks run on the owner's M1 as a manual or self-hosted job.
- **Determinism for golden tests.** Use the fixed-point reduction variant or sort atomic-append outputs before comparing.

### Gaps

- I did not run `webgpu` npm on GitHub's Linux or Windows runners, so lavapipe and WARP availability there is unconfirmed.
- I did not confirm the exact vitest 3.2 browser-mode config shape (`instances[].launch` against `launchOptions`); check the installed `@vitest/browser` typings when adding it.
- I did not try Deno or Rust wgpu against these kernels.

## Profiling: timestamp queries, quantization, Dawn and Metal tools

### Takeaway

`timestamp-query` is available in Chromium 130 without flags. Values are quantized: locally they were exact multiples of 65,536 ns, and a single tiny dispatch read 0. Adding `app.commandLine.appendSwitch('enable-webgpu-developer-features')` in Electron 33 removed quantization (a single dispatch read 7.8 µs). Locally this verifies the earlier note's open item.

Only pass-level `timestampWrites` exist on this adapter. Per-kernel timing therefore means one dispatch per pass, which cost no measurable GPU time.

For shader inspection use Dawn's `dump_shaders` and `disable_symbol_renaming` toggles. Label every object, because Dawn's error messages quote labels.

### Cited Findings

- **Local quantization evidence.** Without the switch, GPU times for 60 and 300 dispatches read 196,608 ns and 851,968 ns, that is 3 x 65,536 and 13 x 65,536, and 1 dispatch read 0. With the switch, the same tests read 7,800 ns, 169,000 ns and 823,400 ns. Source: local.
- **Feature exposure.** The adapter lists `timestamp-query` but not `chromium-experimental-timestamp-query-inside-passes`. Source: local.
- **Documented quantization.** The default is 100 µs, and the developer-features flag "may" remove it ([webgpufundamentals timing](https://webgpufundamentals.org/webgpu/lessons/webgpu-timing.html)). Timestamp queries came in Chrome 121, with quantization in 120 ([New in WebGPU 124 feature list](https://developer.chrome.com/blog/new-in-webgpu-124.md.txt)).
- **Timestamp pitfalls** ([webgpufundamentals timing](https://webgpufundamentals.org/webgpu/lessons/webgpu-timing.html)):
  - Results are implementation-defined.
  - A start can exceed its end, so discard negative intervals.
  - Subtract as BigInt before converting to a number.
  - Read results from a mappable buffer only when its `mapState` is `'unmapped'`.
- **Apple stage-boundary sampling.**
  - Dawn's Metal backend notes Apple GPUs "do not support sampling between different Metal commands", so timestamps come from encoder (stage) boundaries ([Dawn PhysicalDeviceMTL.mm](https://dawn.googlesource.com/dawn.git/+/chromium/6594/src/dawn/native/metal/PhysicalDeviceMTL.mm)).
  - Apple documents stage-boundary counters on Apple silicon and says GPU timestamps align with `mach_absolute_time` ([Apple, GPU counters](https://developer.apple.com/documentation/metal/gpu-counters-and-counter-sample-buffers)).
- **Dawn debug toggles** ([Debugging Dawn](https://dawn.googlesource.com/dawn/+/HEAD/docs/dawn/debugging.md)):
  - Chrome accepts `enable-dawn-features=dump_shaders,disable_symbol_renaming` to log the WGSL and generated MSL with readable names.
  - The same document describes a Metal capture to a `.gputrace` for Xcode, needing `MTL_CAPTURE_ENABLED=1`.
- **ORT profiling.** ORT has `env.webgpu.profiling = { mode: 'default', ondata }` for per-kernel timings of the model ([Env.WebGpuFlags](https://onnxruntime.ai/docs/api/js/interfaces/Env.WebGpuFlags.html)).

### Inferences

- **Development builds.** Append `enable-webgpu-developer-features` in main before `app.whenReady()` when an env var such as `MONOCLE_GPU_PROFILE=1` is set. Wrap each stage in its own pass with `timestampWrites` into one query set of 2 x stages entries. Resolve once per frame into a ring of mappable buffers, and show a rolling median per stage in a dev overlay.
- **Production.** Leave the switch off: quantized values still catch regressions above about 0.1 ms, and the switch is a developer feature.
- **Shader inspection.** Use `dump_shaders` through `app.commandLine.appendSwitch('enable-dawn-features', 'dump_shaders,disable_symbol_renaming')` to see the MSL Tint generates for the row kernel. That is how to confirm the vec4 accumulators stay in registers.

### Gaps

- I did not test whether `MTL_CAPTURE_ENABLED` and the Dawn trace path produce an Xcode capture from Electron's GPU process on macOS 12.
- I did not confirm whether Chromium 130's quantization step is 65,536 ns by design or by coincidence of the observed values.

## Robustness: device loss, watchdogs, long dispatches, memory on an M1

### Takeaway

- **Device loss.** Handle `device.lost` by rebuilding the whole GPU state from a fresh adapter. Keep enough CPU-side state to restart a scan: the keyframe log and last pose. Chrome blocks adapters after repeated GPU process crashes.
- **Chromium's GPU watchdog** fires after 25 s on Mac (current main; an older revision said 15 s). It guards the GPU main thread, not individual dispatches.
- **macOS's own Metal watchdog** kills command buffers that block display compositing (`ImpactingInteractivity`), with no documented threshold. Keep every submit well under a frame. Never write kernels that spin-wait across workgroups.
- **Memory.** This 16 GB M1 reports a Metal `recommendedMaxWorkingSetSize` of 10,922 MB, about two thirds of RAM. On an 8 GB M1 the same ratio would give about 5.3 GB (unverified), which comfortably holds a 256^3 or 384^3 packed volume, mesh buffers and the depth model.

### Cited Findings

- **Device loss practice** ([toji.dev, device loss](https://toji.dev/webgpu-best-practices/device-loss)):
  - Reasons are `'destroyed'` or `'unknown'`. Do not await `device.lost` directly.
  - All objects of a lost device are dead. Always request a new adapter, because adapters are single-use.
  - Test with `device.destroy()` or `about:gpucrash`.
  - Chrome refuses an adapter to the page after a second GPU crash within two minutes, and blocks all pages after three. The switches `disable-domain-blocking-for-3d-apis` and `disable-gpu-process-crash-limit` lift this for testing.
- **Chromium watchdog constants.** `kGpuWatchdogTimeout` is 25 s on Mac (50 s under ASan), 30 s on Windows and 15 s elsewhere, doubled after resume and for software rendering ([gpu_watchdog_timeout.h, main](https://chromium.googlesource.com/chromium/src/+/main/gpu/ipc/common/gpu_watchdog_timeout.h)). I did not check the Chromium 130 branch value; an older revision showed 15 s for Mac.
- **Metal's own watchdog.**
  - An MLX issue reports `kIOGPUCommandBufferCallbackErrorImpactingInteractivity` killing long training command buffers only while the laptop display was active, with an undocumented `AGX_RELAX_CDM_CTXSTORE_TIMEOUT=1` workaround ([MLX issue 3267 mirror](https://upd.dev/ml-explore/mlx/issues/3267)).
  - Apple documents that the timeout error means the system terminated the command buffer, without a duration ([MTLCommandBufferError code](https://developer.apple.com/documentation/metal/mtlcommandbuffererror-swift.struct/code)).
  - An unanswered MoltenVK discussion asks the same question ([MoltenVK discussion 2080](https://github.com/KhronosGroup/MoltenVK/discussions/2080)).
- **Forward-progress lockups.** Decoupled lookback "locks up the entire machine" on Apple hardware ([Gridwise](https://gridwise-webgpu.github.io/gridwise/scan-and-reduce)).
- **Local Metal numbers on the owner's machine.**
  - `MTLDevice.recommendedMaxWorkingSetSize` = 10,922 MB, `maxBufferLength` = 8,192 MB, `maxThreadgroupMemoryLength` = 32,768 B, `hw.memsize` = 16 GB, macOS 12.7.4.
  - A llama.cpp-oriented guide cites about 75% of RAM on larger Macs; that is not a figure for 8 GB machines ([llmconfigurator guide](https://llmconfigurator.com/en/guides/troubleshooting/increase-metal-vram-limit-apple-silicon)).
  - Source: local.
- **Error surfacing.** Errors were reported both as `uncapturederror` events and as Chromium console errors quoting object labels, for example "[ShaderModuleDescriptor "reduction"]". Source: local.

### Inferences

- **Budget for 256^3 / 384^3** (computed):

  | Item                                                                             | 256^3                           | 384^3               |
  | -------------------------------------------------------------------------------- | ------------------------------- | ------------------- |
  | TSDF + weight, packed u32                                                        | 67 MB                           | 226 MB              |
  | Colour, packed rgba8 u32                                                         | 67 MB                           | 226 MB              |
  | Optional r32float sampling copy                                                  | 67 MB                           | 226 MB              |
  | Surface nets: dense cell map (u32) + 1M verts (16 B) + 2M tris (12 B)            | 67 + 16 + 25 MB                 | 226 + 16 + 25 MB    |
  | Frame buffers (depth u16, 3-level vertex and normal maps f32x4, raycast outputs) | about 25 MB                     | about 25 MB         |
  | Depth model (DA V2 Small fp16) plus activations                                  | about 100 to 300 MB, unmeasured | same                |
  | Total                                                                            | about 0.45 to 0.65 GB           | about 1.2 to 1.3 GB |

  Both fit an 8 GB M1's estimated working set with Chromium and the OS. Switch the cell map to per-brick maps before going past 384^3.

- **Allocation guards:**
  - Wrap large `createBuffer` calls in `pushErrorScope('out-of-memory')` and fall back to a smaller grid on error.
  - Destroy volumes explicitly on scan end; do not wait for garbage collection.
  - Keep the depth model resident only in webcam modes.
- **Watchdog-safe design:**
  - One submit per frame of about 10 to 15 ms of GPU work at most.
  - Surface extraction (12 ms) in its own submit on frames without heavy tracking.
  - Offline high-resolution meshing split into per-slab submits.
  - No loops whose trip count depends on another workgroup's progress.
- **Recovery flow:**
  1. On `device.lost` with reason `'unknown'`, stop frame intake and post "GPU reset" to the UI.
  2. Request a new adapter and device, rebuild pipelines (WGSL is already in memory), and reset the volume.
  3. Either re-integrate the last N keyframes from a CPU ring buffer of depth frames and poses (30 frames x 614 KB = 18 MB), or ask the user to restart the scan.
  4. If a new adapter is `null`, fall back to capture-then-process in the sidecar.

### Gaps

- I did not measure the real `recommendedMaxWorkingSetSize` on an 8 GB M1.
- I did not find the Metal interactivity watchdog threshold.
- I did not test whether a GPU out-of-memory inside Chromium on macOS 12 loses only the device or affects the system, as the torch MPS crash did.
