/**
 * Frame-to-model camera tracking on WebGPU against a `GpuFusion` volume.
 *
 * One frame is one submit: convert the raw depth, build the pyramid, run
 * every Levenberg-Marquardt iteration of every level, score and grade the
 * result, then fuse it at the solved pose if it passed. The only CPU work is
 * writing the starting pose and reading back 560 bytes of state afterwards,
 * so tracking at 30 Hz costs the CPU almost nothing.
 *
 * Frames may come with a colour image registered to the depth. Then each
 * level also gets an intensity image, and the solve adds a colour residual
 * against the last frame that tracked (see trackAccumulate.ts). Two sets of
 * images alternate: the current frame's and the reference's. A frame that
 * tracks becomes the next reference; a failed one leaves no reference, so
 * the colour term restarts from a trusted pose.
 *
 * This is the markerless pose source the owner made opt-in: it estimates
 * pose from the fused volume. The preview raycast plays no part in it.
 */

import { atLevel, type Intrinsics } from '../../camera/intrinsics'
import { invertRigid, poseDistance, type Mat4 } from '../../math/mat4'
import type { TrackOutcome } from '../../track/outcome'
import type { TrackingLink } from '../gpuFusion'
import { CAMERA_BYTES } from '../uniforms'
import { ACCUMULATE_WGSL } from '../wgsl/trackAccumulate'
import { SUM_COUNT } from '../wgsl/trackCommon'
import { IMAGE_WGSL } from '../wgsl/trackImage'
import { BILATERAL_WGSL, HALVE_WGSL } from '../wgsl/trackPyramid'
import { BEGIN_LEVEL_WGSL, FINISH_WGSL, SOLVE_WGSL } from '../wgsl/trackSolve'
import { DEFAULT_GPU_TRACK_OPTIONS, type GpuTrackOptions } from './options'
import {
  meanBrightness,
  packBilateral,
  packGate,
  packHalve,
  packImageLevel,
  packLevel,
  packPhoto,
  packStateHead,
  PHOTO_BYTES,
  readState,
  STATE_BYTES,
} from './uniforms'

type Kernel = 'halve' | 'bilateral' | 'image' | 'accumulate' | 'begin' | 'solve' | 'finish'

const KERNELS: Record<Kernel, string> = {
  halve: HALVE_WGSL,
  image: IMAGE_WGSL,
  bilateral: BILATERAL_WGSL,
  accumulate: ACCUMULATE_WGSL,
  begin: BEGIN_LEVEL_WGSL,
  solve: SOLVE_WGSL,
  finish: FINISH_WGSL,
}

/** Bind groups that depend on which image set is current come in pairs. */
type Pair<T> = [T, T]

interface LevelGpu {
  k: Intrinsics
  iterations: number
  groups: [number, number]
  begin: GPUBindGroup
  accumulate: Pair<GPUBindGroup>
  solve: GPUBindGroup
  /** Builds the current frame's image at this level, into set 0 or 1. */
  image: Pair<GPUBindGroup>
  imageGroups: [number, number]
}

/** The colour term's reference frame: a recent frame that tracked. */
interface Reference {
  pose: Mat4
  fromWorld: Mat4
  brightness: number
}

interface PyramidStep {
  kernel: 'halve' | 'bilateral'
  bind: GPUBindGroup
  groups: [number, number]
}

const U = () => GPUBufferUsage

export class GpuTracker {
  readonly options: GpuTrackOptions
  private readonly link: TrackingLink
  private readonly device: GPUDevice
  private readonly pipelines: Record<Kernel, GPUComputePipeline>
  private readonly buffers: GPUBuffer[] = []
  private readonly state: GPUBuffer
  private readonly camOut: GPUBuffer
  private readonly staging: GPUBuffer
  private readonly pyramid: PyramidStep[] = []
  private readonly levels: LevelGpu[] = []
  private score!: { begin: GPUBindGroup; accumulate: Pair<GPUBindGroup>; finish: GPUBindGroup }
  private queue: Promise<unknown> = Promise.resolve()
  private readonly colour: GPUBuffer
  private readonly photo: GPUBuffer
  /** Which image set the next frame writes; the other holds the reference. */
  private current: 0 | 1 = 0
  private reference: Reference | null = null
  /** The frame in the current set: its brightness, or null if it had no colour. */
  private pending: number | null = null

  static async create(
    link: TrackingLink,
    options: GpuTrackOptions = DEFAULT_GPU_TRACK_OPTIONS,
  ): Promise<GpuTracker> {
    const names = Object.keys(KERNELS) as Kernel[]
    const compiled = await Promise.all(
      names.map((label) =>
        link.device.createComputePipelineAsync({
          label: `track ${label}`,
          layout: 'auto',
          compute: {
            module: link.device.createShaderModule({ label, code: KERNELS[label] }),
            entryPoint: 'main',
          },
        }),
      ),
    )
    const pipelines = Object.fromEntries(names.map((n, i) => [n, compiled[i]]))
    return new GpuTracker(link, options, pipelines as Record<Kernel, GPUComputePipeline>)
  }

  private constructor(
    link: TrackingLink,
    options: GpuTrackOptions,
    pipelines: Record<Kernel, GPUComputePipeline>,
  ) {
    if (options.levels.length < 1) throw new Error('the tracker needs at least one level')
    this.link = link
    this.device = link.device
    this.options = options
    this.pipelines = pipelines
    this.state = this.buffer('track state', STATE_BYTES, U().STORAGE | U().COPY_SRC | U().COPY_DST)
    this.camOut = this.buffer('tracked camera', CAMERA_BYTES, U().STORAGE | U().COPY_SRC)
    this.staging = this.buffer('track readback', STATE_BYTES, U().MAP_READ | U().COPY_DST)
    const { width, height } = link.camera
    this.colour = this.buffer('track colour', width * height * 4, U().STORAGE | U().COPY_DST)
    this.photo = this.buffer('track photo', PHOTO_BYTES, U().UNIFORM | U().COPY_DST)
    this.build()
  }

  /**
   * Fuse a frame at a known pose without tracking it: the scan's first
   * frame. With `colour` it also becomes the colour term's first reference,
   * so the second frame already has one.
   */
  fuseAt(raw: Uint16Array, pose: Mat4, colour?: Uint8Array | Uint8ClampedArray): Promise<void> {
    return this.serial(async () => {
      this.checkColour(colour)
      this.link.upload(raw, pose)
      this.pending = colour
        ? meanBrightness(colour, this.link.camera.width, this.link.camera.height)
        : null
      if (colour) this.writeColour(colour)
      const encoder = this.device.createCommandEncoder({ label: 'fuse first frame' })
      const pass = encoder.beginComputePass({ label: 'prepare' })
      this.link.encodePrepare(pass)
      this.encodePyramid(pass, colour !== undefined)
      pass.end()
      const fusePass = encoder.beginComputePass({ label: 'fuse' })
      this.link.encodeIntegrate(fusePass)
      fusePass.end()
      this.device.queue.submit([encoder.finish()])
      this.reference = null
      if (this.pending !== null) {
        this.reference = { pose, fromWorld: invertRigid(pose), brightness: this.pending }
        this.current = this.current === 0 ? 1 : 0
        this.pending = null
      }
    })
  }

  private checkColour(colour?: Uint8Array | Uint8ClampedArray): void {
    const { width, height } = this.link.camera
    if (colour && colour.length !== width * height * 4) {
      throw new Error(`colour frame is ${colour.length} bytes, expected ${width}x${height} RGBA`)
    }
  }

  private writeColour(colour: Uint8Array | Uint8ClampedArray): void {
    this.device.queue.writeBuffer(
      this.colour,
      0,
      colour.buffer as ArrayBuffer,
      colour.byteOffset,
      colour.byteLength,
    )
  }

  /**
   * Track a new frame starting from `initial` (camera to world), and fuse it
   * at the solved pose if it grades good and `fuse` is true. `colour`, if
   * given, is the frame's RGBA image, registered to the depth pixel for
   * pixel at the input size.
   */
  track(
    raw: Uint16Array,
    initial: Mat4,
    fuse: boolean,
    colour?: Uint8Array | Uint8ClampedArray,
  ): Promise<TrackOutcome> {
    return this.serial(async () => {
      const { width, height } = this.link.camera
      this.checkColour(colour)
      this.link.upload(raw, initial)
      this.device.queue.writeBuffer(this.state, 0, packStateHead(initial, fuse))
      this.pending = colour ? meanBrightness(colour, width, height) : null
      if (colour) this.writeColour(colour)
      this.writePhoto(this.pending !== null)
      const encoder = this.device.createCommandEncoder({ label: 'track frame' })
      const pass = encoder.beginComputePass({ label: 'prepare and track' })
      this.link.encodePrepare(pass)
      this.encodePyramid(pass, this.pending !== null)
      this.encodeSolve(pass)
      pass.end()
      encoder.copyBufferToBuffer(this.camOut, 0, this.link.cameraUniform, 0, CAMERA_BYTES)
      const fusePass = encoder.beginComputePass({ label: 'fuse tracked frame' })
      this.link.encodeIntegrate(fusePass)
      fusePass.end()
      return this.settle(await this.finishAndRead(encoder))
    })
  }

  /**
   * Track the last frame again from another start without fusing it, for
   * relocalisation: try a few candidate poses and keep one that grades good.
   * The colour term is off: the reference may be from anywhere.
   */
  retrack(initial: Mat4): Promise<TrackOutcome> {
    return this.serial(async () => {
      this.device.queue.writeBuffer(this.state, 0, packStateHead(initial, false))
      this.writePhoto(false)
      const encoder = this.device.createCommandEncoder({ label: 'retrack frame' })
      const pass = encoder.beginComputePass({ label: 'track' })
      this.encodeSolve(pass)
      pass.end()
      return this.settle(await this.finishAndRead(encoder))
    })
  }

  /** Whether the next frame with colour will have a reference to compare against. */
  get hasColourReference(): boolean {
    return this.reference !== null
  }

  private writePhoto(enabled: boolean): void {
    const ref = this.reference
    const usable = enabled && ref && this.pending !== null && ref.brightness > 0
    const data = usable
      ? packPhoto(
          {
            fromWorld: ref.fromWorld,
            gain: this.options.colour.exposure ? this.pending! / ref.brightness : 1,
          },
          this.options.colour,
        )
      : packPhoto(null, this.options.colour)
    this.device.queue.writeBuffer(this.photo, 0, data)
  }

  /** A frame that tracked becomes the colour reference; a failed one clears it. */
  private settle(outcome: TrackOutcome): TrackOutcome {
    if (outcome.status === 'failed') {
      this.reference = null
      return outcome
    }
    if (this.pending === null) return outcome
    const ref = this.reference
    const { distance, angle } = this.options.colour.keyframe
    const moved = ref ? poseDistance(ref.pose, outcome.pose) : null
    if (!moved || moved.distance >= distance || moved.angle >= angle) {
      this.reference = {
        pose: outcome.pose,
        fromWorld: invertRigid(outcome.pose),
        brightness: this.pending,
      }
      this.current = this.current === 0 ? 1 : 0
      // The frame now lives in the reference set; a retrack must not reuse it as current.
      this.pending = null
    }
    return outcome
  }

  destroy(): void {
    for (const b of this.buffers) b.destroy()
  }

  private async finishAndRead(encoder: GPUCommandEncoder): Promise<TrackOutcome> {
    encoder.copyBufferToBuffer(this.state, 0, this.staging, 0, STATE_BYTES)
    this.device.queue.submit([encoder.finish()])
    await this.staging.mapAsync(GPUMapMode.READ)
    const bytes = this.staging.getMappedRange().slice(0)
    this.staging.unmap()
    return readState(bytes)
  }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job)
    this.queue = next.catch(() => undefined)
    return next
  }

  private encodePyramid(pass: GPUComputePassEncoder, withColour: boolean): void {
    for (const step of this.pyramid) {
      pass.setPipeline(this.pipelines[step.kernel])
      pass.setBindGroup(0, step.bind)
      pass.dispatchWorkgroups(...step.groups)
    }
    if (!withColour) return
    pass.setPipeline(this.pipelines.image)
    for (const level of this.levels) {
      pass.setBindGroup(0, level.image[this.current])
      pass.dispatchWorkgroups(...level.imageGroups)
    }
  }

  private encodeSolve(pass: GPUComputePassEncoder): void {
    const p = this.pipelines
    for (let l = this.levels.length - 1; l >= 0; l--) {
      const level = this.levels[l]
      pass.setPipeline(p.begin)
      pass.setBindGroup(0, level.begin)
      pass.dispatchWorkgroups(1)
      for (let it = 0; it < level.iterations; it++) {
        pass.setPipeline(p.accumulate)
        pass.setBindGroup(0, level.accumulate[this.current])
        pass.dispatchWorkgroups(...level.groups)
        pass.setPipeline(p.solve)
        pass.setBindGroup(0, level.solve)
        pass.dispatchWorkgroups(1)
      }
    }
    pass.setPipeline(p.begin)
    pass.setBindGroup(0, this.score.begin)
    pass.dispatchWorkgroups(1)
    pass.setPipeline(p.accumulate)
    pass.setBindGroup(0, this.score.accumulate[this.current])
    pass.dispatchWorkgroups(...this.levels[0].groups)
    pass.setPipeline(p.finish)
    pass.setBindGroup(0, this.score.finish)
    pass.dispatchWorkgroups(1)
  }

  private build(): void {
    const { link, options } = this
    const input = link.camera
    const b = (buffer: GPUBuffer): GPUBindingResource => ({ buffer })
    const bind = (kernel: Kernel, resources: GPUBuffer[]) =>
      this.device.createBindGroup({
        layout: this.pipelines[kernel].getBindGroupLayout(0),
        entries: resources.map((buffer, binding) => ({ binding, resource: b(buffer) })),
      })
    const uniform = (label: string, data: ArrayBuffer) => {
      const buffer = this.buffer(label, data.byteLength, U().UNIFORM | U().COPY_DST)
      this.device.queue.writeBuffer(buffer, 0, data)
      return buffer
    }
    const depthBuffer = (label: string, k: Intrinsics) =>
      this.buffer(label, k.width * k.height * 4, U().STORAGE)
    const pixelGroups = (k: Intrinsics): [number, number] => [
      Math.ceil(k.width / 8),
      Math.ceil(k.height / 8),
    ]

    // Input frame down to the finest tracking level, filtered, then halved.
    let source = link.depth
    let k = input
    for (let h = 0; h < options.inputHalvings; h++) {
      const out = atLevel(k, 1)
      const target = depthBuffer(`track input /${2 << h}`, out)
      const params = packHalve(k.width, k.height, options.halveStep.base, options.halveStep.slope)
      this.pyramid.push({
        kernel: 'halve',
        bind: bind('halve', [uniform('halve', params), source, target]),
        groups: pixelGroups(out),
      })
      source = target
      k = out
    }
    const finest = depthBuffer('track level 0', k)
    this.pyramid.push({
      kernel: 'bilateral',
      bind: bind('bilateral', [
        uniform('bilateral', packBilateral(k.width, k.height, options.bilateral)),
        source,
        finest,
      ]),
      groups: pixelGroups(k),
    })
    const depths = [finest]
    const ks = [k]
    for (let l = 1; l < options.levels.length; l++) {
      const prev = ks[l - 1]
      const out = atLevel(prev, 1)
      const target = depthBuffer(`track level ${l}`, out)
      const params = packHalve(
        prev.width,
        prev.height,
        options.halveStep.base,
        options.halveStep.slope,
      )
      this.pyramid.push({
        kernel: 'halve',
        bind: bind('halve', [uniform('halve', params), depths[l - 1], target]),
        groups: pixelGroups(out),
      })
      depths.push(target)
      ks.push(out)
    }

    // The accumulate pass gives each workgroup a 16x16 block of pixels.
    const blockGroups = (kl: Intrinsics): [number, number] => [
      Math.ceil(kl.width / 16),
      Math.ceil(kl.height / 16),
    ]
    const groupsAt = (kl: Intrinsics) => blockGroups(kl)[0] * blockGroups(kl)[1]
    const partials = this.buffer('track partials', groupsAt(ks[0]) * SUM_COUNT * 4, U().STORAGE)
    // Two image sets per level: [set][level], vec4 per pixel.
    const images = [0, 1].map((set) =>
      ks.map((kl, l) =>
        this.buffer(`track image ${set}/${l}`, kl.width * kl.height * 16, U().STORAGE),
      ),
    )
    const accumulate = (params: GPUBuffer, l: number): Pair<GPUBindGroup> =>
      [0, 1].map((cur) =>
        bind('accumulate', [
          link.gridUniform,
          params,
          link.volume,
          depths[l],
          this.state,
          partials,
          this.photo,
          images[cur][l],
          images[1 - cur][l],
        ]),
      ) as Pair<GPUBindGroup>
    const setup = (l: number, mode: 0 | 1) => ({
      k: ks[l],
      level: options.levels[l],
      truncation: link.truncation,
      voxelSize: link.grid.voxelSize,
      groups: groupsAt(ks[l]),
      mode,
    })
    for (let l = 0; l < options.levels.length; l++) {
      const params = uniform(`track level ${l}`, packLevel(setup(l, 0), options))
      const factor = input.width / ks[l].width
      const imageParams = uniform(`track image ${l}`, packImageLevel(input, factor, ks[l]))
      this.levels.push({
        k: ks[l],
        iterations: options.levels[l].iterations,
        groups: blockGroups(ks[l]),
        begin: bind('begin', [params, this.state]),
        accumulate: accumulate(params, l),
        solve: bind('solve', [params, partials, this.state]),
        image: [0, 1].map((set) =>
          bind('image', [imageParams, this.colour, depths[l], images[set][l]]),
        ) as Pair<GPUBindGroup>,
        imageGroups: pixelGroups(ks[l]),
      })
    }
    const scoreParams = uniform('track score', packLevel(setup(0, 1), options))
    const gate = uniform('track gate', packGate(options.gate, link.truncation))
    this.score = {
      begin: bind('begin', [scoreParams, this.state]),
      accumulate: accumulate(scoreParams, 0),
      finish: bind('finish', [
        scoreParams,
        gate,
        link.cameraUniform,
        partials,
        this.state,
        this.camOut,
      ]),
    }
  }

  private buffer(label: string, size: number, usage: number): GPUBuffer {
    const buffer = this.device.createBuffer({
      label,
      size: Math.max(16, Math.ceil(size / 16) * 16),
      usage,
    })
    this.buffers.push(buffer)
    return buffer
  }
}
