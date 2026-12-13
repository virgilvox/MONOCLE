// What scripts/track-recording.mjs loads into the page: a hand-held session
// on the GPU tracker, driven one recorded frame at a time.
import {
  DEFAULT_DEPTH_INPUT,
  type DepthInput,
} from '../../../../packages/fusion/src/camera/depthInput'
import type { Intrinsics } from '../../../../packages/fusion/src/camera/intrinsics'
import { GpuFusion } from '../../../../packages/fusion/src/gpu/gpuFusion'
import { GpuTracker } from '../../../../packages/fusion/src/gpu/tracker/gpuTracker'
import { gpuTrackerPort } from '../../../../packages/fusion/src/gpu/tracker/port'
import {
  DEFAULT_GPU_TRACK_OPTIONS,
  type GpuTrackOptions,
} from '../../../../packages/fusion/src/gpu/tracker/options'
import {
  DEFAULT_HANDHELD_OPTIONS,
  HandheldSession,
  type HandheldFrame,
  type HandheldOptions,
} from '../../../../packages/fusion/src/track/handheld/handheldSession'
import {
  placeVolume,
  type ScanPreset,
  type VolumePreset,
} from '../../../../packages/fusion/src/track/handheld/volumePlacement'
import { DEFAULT_TRACK_GATE } from '../../../../packages/fusion/src/track/outcome'
import { DEFAULT_INTEGRATE_OPTIONS } from '../../../../packages/fusion/src/volume/tsdfVolume'

export interface SetupConfig {
  camera: Intrinsics
  preset: VolumePreset & { kind: ScanPreset }
  firstPose: number[]
  firstRaw: string
  firstColour?: { b64: string; type: string }
  depth: Partial<DepthInput>
  track: Partial<GpuTrackOptions> & { gate?: Partial<GpuTrackOptions['gate']> }
  handheld: Partial<HandheldOptions>
  maxWeight?: number
}

let gpu: GpuFusion | null = null
let tracker: GpuTracker | null = null
let session: HandheldSession | null = null
const errors: string[] = []
let gpuMs = 0

const decode = (b64: string) => {
  const text = atob(b64)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return new Uint16Array(bytes.buffer)
}

function compact(f: HandheldFrame) {
  const o = f.outcome
  return {
    pose: f.pose ? Array.from(f.pose) : null,
    status: f.status,
    fused: f.fused,
    relocalised: f.relocalised,
    share: o?.inlierShare ?? null,
    free: o?.freeShare ?? null,
    rms: o?.rms ?? null,
    jump: o?.jump ?? null,
    angle: o?.jumpAngle ?? null,
    cond: o?.conditioning ?? null,
    eig: o ? o.eigenvalues.map((e) => +e.toPrecision(3)).sort((a, b) => a - b) : null,
    it: o?.iterations ?? null,
    res: o?.residuals ?? null,
  }
}

export async function setup(cfg: SetupConfig) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('no WebGPU adapter')
  const device = await adapter.requestDevice({
    requiredLimits: {
      maxBufferSize: adapter.limits.maxBufferSize,
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
    },
  })
  device.addEventListener('uncapturederror', (e) =>
    errors.push((e as GPUUncapturedErrorEvent).error.message),
  )
  const depth = { ...DEFAULT_DEPTH_INPUT, ...cfg.depth }
  const raw = decode(cfg.firstRaw)
  const pose = Float64Array.from(cfg.firstPose)
  const grid = placeVolume(cfg.preset, raw, cfg.camera, depth.scale, pose, {
    min: depth.minDepth,
    max: depth.maxDepth,
  })
  gpu = await GpuFusion.create(device, {
    grid,
    camera: cfg.camera,
    depth,
    fuse: {
      ...DEFAULT_INTEGRATE_OPTIONS,
      truncation: cfg.preset.truncation,
      maxWeight: cfg.maxWeight ?? 64,
    },
    // As the app's volume does when the sensor sends colour.
    colour: cfg.firstColour !== undefined,
  })
  const track: GpuTrackOptions = {
    ...DEFAULT_GPU_TRACK_OPTIONS,
    maxDepth: depth.maxDepth,
    ...cfg.track,
    gate: { ...DEFAULT_TRACK_GATE, ...(cfg.track.gate ?? {}) },
  }
  tracker = await GpuTracker.create(gpu.trackingLink(), track)
  const t = tracker
  session = new HandheldSession(gpuTrackerPort(t), pose, cfg.camera, {
    ...DEFAULT_HANDHELD_OPTIONS,
    depthScale: depth.scale,
    ...cfg.handheld,
  })
  const first = await session.addFrame(
    raw,
    cfg.firstColour ? await decodeColour(cfg.firstColour) : undefined,
  )
  return { grid, first: compact(first), errors }
}

/** RGBA pixels of an encoded colour image (JPEG or PNG). */
async function decodeColour(file: { b64: string; type: string }): Promise<Uint8ClampedArray> {
  const text = atob(file.b64)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  const bitmap = await createImageBitmap(new Blob([bytes], { type: file.type }), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  })
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data
}

export async function addFrame(b64: string, colourFile?: { b64: string; type: string }) {
  if (!session) throw new Error('setup first')
  const raw = decode(b64)
  const colour = colourFile ? await decodeColour(colourFile) : undefined
  const t0 = performance.now()
  const frame = await session.addFrame(raw, colour)
  gpuMs += performance.now() - t0
  return compact(frame)
}

export function stats() {
  return { gpuMs, errors }
}

export async function mesh() {
  if (!gpu) throw new Error('setup first')
  const m = await gpu.extractMesh({ minWeight: 2 })
  const b64 = (a: Float32Array | Uint32Array) => {
    const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000)
      s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(s)
  }
  return { positions: b64(m.positions), indices: b64(m.indices) }
}
