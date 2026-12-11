# Local measurements: WebGPU TSDF fusion on the owner's M1

Measured 2026-12-11 on the owner's machine: Apple M1, 16 GB, macOS 12.7.4,
inside MONOCLE's own Electron 33 build (Chromium 130), with other work running
(load average about 4). Script: `apps/desktop/scripts/bench-webgpu-tsdf.mjs`.

## Adapter

- Vendor `apple`, architecture `common-3`.
- Features: `shader-f16`, `timestamp-query`, `float32-filterable`,
  `bgra8unorm-storage`, `depth32float-stencil8`, `dual-source-blending`,
  `indirect-first-instance`, `rg11b10ufloat-renderable`, BC, ETC2 and ASTC
  texture compression. No `subgroups` in Chromium 130.
- Limits granted on request: `maxBufferSize` 4 GiB, `maxStorageBufferBindingSize`
  4 GiB minus 4 bytes, `maxComputeWorkgroupStorageSize` 32 KiB,
  `maxComputeInvocationsPerWorkgroup` 1024, `maxComputeWorkgroupsPerDimension` 65535.

## KinectFusion-style kernels

A dense TSDF of f32 distance and f32 weight per voxel covering a 30 cm cube,
one 640 x 480 f32 depth map (a 10 cm sphere 50 cm from the camera), a pinhole
camera with fx = fy = 525.

- Integrate: one thread per voxel, workgroup 4 x 4 x 4, project into the depth
  map, truncated update with weight cap 64.
- Raycast: one thread per pixel, fixed step of 0.75 voxel, nearest-voxel
  sampling, first positive-to-negative crossing.
- Times are the mean of 20 dispatches in one submission after warm-up, waited on
  with `onSubmittedWorkDone`.

| Volume | Memory | Integrate       | Raycast         | Center ray hit | Hit pixels |
| ------ | ------ | --------------- | --------------- | -------------- | ---------- |
| 128^3  | 17 MB  | 0.74 ms         | 3.29 ms         | 0.4027 m       | 36,615     |
| 256^3  | 134 MB | 3.98 to 4.26 ms | 6.65 to 6.73 ms | 0.4010 m       | 36,326     |

The expected hit is 0.400 m, and the sphere's projected disk is about 36,000
pixels, so the kernels are correct and not short-circuiting.

## What it means

Integrate plus raycast at 256^3 cost about 11 ms per 640 x 480 frame on this
M1 under WebGPU on macOS 12. That leaves roughly 20 ms of a 30 fps budget for
the depth pyramid, projective ICP (a per-pixel pass plus a 6 x 6 reduction per
iteration) and the preview. The kernels here are naive: no trilinear sampling,
no empty-space skipping, no voxel hashing, and f32 rather than f16 storage.
A production version would be faster per voxel but would also do more work.

For comparison, the current Python path tracks one depth-camera frame in about
260 ms with Open3D legacy RGB-D odometry on the CPU, and the webcam live
preview takes about 1.2 s per frame.

## Depth and mask model latency already measured on this M1

From `docs/baseline/README.md` (Phase 1 compute benchmark, same machine, macOS
12.7, onnxruntime 1.19 in the sidecar and onnxruntime-web in the renderer):

| Model and input                | Sidecar CPU | Sidecar Core ML | Renderer WebGPU fp16 |
| ------------------------------ | ----------- | --------------- | -------------------- |
| Depth Anything V2 Small 518 px | 901 ms      | 1343 ms         | not measured         |
| Depth Anything V2 Small 308 px | 284 ms      | 490 ms          | 115 ms               |
| ISNet (object mask)            | 1811 ms     | 300 ms          | not measured         |

So WebGPU in the renderer is the fastest depth runtime on this machine, at
about 8 to 9 fps at 308 px. Core ML through onnxruntime 1.19 is slower than the
CPU for Depth Anything but six times faster for ISNet.
