// Measures WebGPU on this machine inside MONOCLE's own Electron build:
// adapter limits and features, then a KinectFusion-style TSDF integrate and
// raycast at 128^3 and 256^3 voxels from a 640x480 depth map.
// Build first (pnpm --filter @monoclejs/desktop build), then:
//   node apps/desktop/scripts/bench-webgpu-tsdf.mjs
// The 30 cm volume holds a 10 cm sphere 50 cm from the camera, so the center
// ray should hit at about 0.40 m; hitPixels is the sphere's projected disk.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const userData = await mkdtemp(join(tmpdir(), 'monocle-gpu-bench-'))
const app = await electron.launch({
  executablePath: electronPath,
  args: [appDir],
  env: { ...process.env, ELECTRON_RENDERER_URL: '', MONOCLE_USER_DATA: userData },
})
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')

const result = await page.evaluate(async () => {
  const out = {}
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) return { error: 'no adapter' }
  const info = adapter.info ?? (await adapter.requestAdapterInfo?.())
  out.adapter = info
    ? { vendor: info.vendor, architecture: info.architecture, description: info.description }
    : null
  out.features = [...adapter.features].sort()
  const L = adapter.limits
  out.limits = {
    maxBufferSize: L.maxBufferSize,
    maxStorageBufferBindingSize: L.maxStorageBufferBindingSize,
    maxComputeWorkgroupStorageSize: L.maxComputeWorkgroupStorageSize,
    maxComputeInvocationsPerWorkgroup: L.maxComputeInvocationsPerWorkgroup,
    maxComputeWorkgroupsPerDimension: L.maxComputeWorkgroupsPerDimension,
  }
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxBufferSize: L.maxBufferSize,
      maxStorageBufferBindingSize: L.maxStorageBufferBindingSize,
    },
  })

  const W = 640,
    H = 480
  const fx = 525,
    fy = 525,
    cx = 319.5,
    cy = 239.5
  // Synthetic depth: a 10 cm sphere 50 cm away on a background plane at 80 cm.
  const depth = new Float32Array(W * H)
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const x = (u - cx) / fx,
        y = (v - cy) / fy
      const a = x * x + y * y + 1,
        b = -2 * 0.5,
        c = 0.25 - 0.01
      const disc = b * b - 4 * a * c
      depth[v * W + u] = disc > 0 ? (-b - Math.sqrt(disc)) / (2 * a) : 0.8
    }
  }

  const shader = /* wgsl */ `
struct Params {
  n: u32, w: u32, h: u32, _pad: u32,
  voxel: f32, trunc: f32, fx: f32, fy: f32,
  cx: f32, cy: f32, originZ: f32, maxW: f32,
};
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> depth: array<f32>;
@group(0) @binding(2) var<storage, read_write> tsdf: array<f32>;
@group(0) @binding(3) var<storage, read_write> weight: array<f32>;
@group(0) @binding(4) var<storage, read_write> hits: array<f32>;

fn voxelCenter(i: vec3<u32>) -> vec3<f32> {
  let half = f32(P.n) * P.voxel * 0.5;
  return vec3<f32>(f32(i.x) * P.voxel - half, f32(i.y) * P.voxel - half, P.originZ + f32(i.z) * P.voxel);
}

@compute @workgroup_size(4, 4, 4)
fn integrate(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= P.n || g.y >= P.n || g.z >= P.n) { return; }
  let p = voxelCenter(g);
  if (p.z <= 0.0) { return; }
  let u = i32(round(P.fx * p.x / p.z + P.cx));
  let v = i32(round(P.fy * p.y / p.z + P.cy));
  if (u < 0 || v < 0 || u >= i32(P.w) || v >= i32(P.h)) { return; }
  let d = depth[u32(v) * P.w + u32(u)];
  if (d <= 0.0) { return; }
  let sdf = d - p.z;
  if (sdf < -P.trunc) { return; }
  let t = min(1.0, sdf / P.trunc);
  let idx = (g.z * P.n + g.y) * P.n + g.x;
  let w0 = weight[idx];
  tsdf[idx] = (tsdf[idx] * w0 + t) / (w0 + 1.0);
  weight[idx] = min(w0 + 1.0, P.maxW);
}

fn sampleTsdf(p: vec3<f32>) -> f32 {
  let half = f32(P.n) * P.voxel * 0.5;
  let q = vec3<f32>((p.x + half) / P.voxel, (p.y + half) / P.voxel, (p.z - P.originZ) / P.voxel);
  if (any(q < vec3<f32>(0.0)) || any(q >= vec3<f32>(f32(P.n) - 1.0))) { return 1.0; }
  let i = vec3<u32>(q);
  let idx = (i.z * P.n + i.y) * P.n + i.x;
  if (weight[idx] <= 0.0) { return 1.0; }
  return tsdf[idx];
}

@compute @workgroup_size(8, 8, 1)
fn raycast(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= P.w || g.y >= P.h) { return; }
  let dir = normalize(vec3<f32>((f32(g.x) - P.cx) / P.fx, (f32(g.y) - P.cy) / P.fy, 1.0));
  var t = P.originZ;
  let far = P.originZ + f32(P.n) * P.voxel * 1.8;
  var prev = 1.0;
  var hit = 0.0;
  loop {
    if (t > far) { break; }
    let s = sampleTsdf(dir * t);
    if (prev > 0.0 && s < 0.0) { hit = t; break; }
    prev = s;
    t = t + P.voxel * 0.75;
  }
  hits[g.y * P.w + g.x] = hit;
}
`
  const module = device.createShaderModule({ code: shader })
  const info2 = await module.getCompilationInfo()
  const errors = info2.messages.filter((m) => m.type === 'error').map((m) => m.message)
  if (errors.length) return { ...out, shaderErrors: errors }

  const depthBuf = device.createBuffer({
    size: depth.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  })
  device.queue.writeBuffer(depthBuf, 0, depth)
  const hitsBuf = device.createBuffer({
    size: W * H * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  })
  const readBuf = device.createBuffer({
    size: W * H * 4,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  })
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ],
  })
  const pl = device.createPipelineLayout({ bindGroupLayouts: [layout] })
  const integratePipe = device.createComputePipeline({
    layout: pl,
    compute: { module, entryPoint: 'integrate' },
  })
  const raycastPipe = device.createComputePipeline({
    layout: pl,
    compute: { module, entryPoint: 'raycast' },
  })

  out.runs = []
  for (const n of [128, 256]) {
    const voxel = 0.3 / n // a 30 cm cube
    const params = new ArrayBuffer(48)
    const u32 = new Uint32Array(params),
      f32 = new Float32Array(params)
    u32[0] = n
    u32[1] = W
    u32[2] = H
    f32[4] = voxel
    f32[5] = voxel * 4
    f32[6] = fx
    f32[7] = fy
    f32[8] = cx
    f32[9] = cy
    f32[10] = 0.35
    f32[11] = 64
    const paramBuf = device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    })
    device.queue.writeBuffer(paramBuf, 0, params)
    const bytes = n * n * n * 4
    const tsdfBuf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE })
    const weightBuf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE })
    const bind = device.createBindGroup({
      layout,
      entries: [paramBuf, depthBuf, tsdfBuf, weightBuf, hitsBuf].map((buffer, binding) => ({
        binding,
        resource: { buffer },
      })),
    })
    const time = async (pipe, groups, reps) => {
      // Warm-up, then time `reps` dispatches in one submission.
      for (let pass = 0; pass < 2; pass++) {
        const enc = device.createCommandEncoder()
        const count = pass === 0 ? 2 : reps
        for (let r = 0; r < count; r++) {
          const c = enc.beginComputePass()
          c.setPipeline(pipe)
          c.setBindGroup(0, bind)
          c.dispatchWorkgroups(...groups)
          c.end()
        }
        const t0 = performance.now()
        device.queue.submit([enc.finish()])
        await device.queue.onSubmittedWorkDone()
        if (pass === 1) return (performance.now() - t0) / reps
      }
    }
    const integrateMs = await time(integratePipe, [n / 4, n / 4, n / 4], 20)
    const raycastMs = await time(raycastPipe, [W / 8, H / 8, 1], 20)
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(hitsBuf, 0, readBuf, 0, W * H * 4)
    device.queue.submit([enc.finish()])
    await readBuf.mapAsync(GPUMapMode.READ)
    const hits = new Float32Array(readBuf.getMappedRange().slice(0))
    readBuf.unmap()
    const center = hits[240 * W + 320]
    let hitCount = 0
    for (const h of hits) if (h > 0) hitCount++
    out.runs.push({
      voxels: `${n}^3`,
      volumeMB: Math.round((2 * bytes) / 1e6),
      integrateMs: +integrateMs.toFixed(2),
      raycastMs: +raycastMs.toFixed(2),
      centerHitM: +center.toFixed(4),
      hitPixels: hitCount,
    })
    tsdfBuf.destroy()
    weightBuf.destroy()
    paramBuf.destroy()
  }
  device.destroy()
  return out
})

console.log(JSON.stringify(result, null, 1))
await app.close()
await rm(userData, { recursive: true, force: true })
