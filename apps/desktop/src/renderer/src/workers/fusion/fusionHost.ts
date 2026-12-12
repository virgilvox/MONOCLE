/**
 * The fusion worker's logic, apart from the worker and the GPU so it runs
 * in tests on the CPU reference: depth frames in from the relay, the median
 * of a few frames at each platter stop, fused at the motor angle
 * (docs/FUSION-PLAN.md, phase 3), or kept to calibrate the turntable axis.
 *
 * The pose is the motor angle about the calibrated axis and nothing else:
 * nothing here estimates a pose from the depth (FUSION-PLAN rule 1).
 */

import {
  calibrateFromSweep,
  CalibrationError,
  cylinderGrid,
  DEFAULT_DEPTH_INPUT,
  DEFAULT_INTEGRATE_OPTIONS,
  DEFAULT_SWEEP_OPTIONS,
  type DepthInput,
  fromRawDepth,
  FusionSession,
  type FusionBackend,
  type GridSpec,
  type IntegrateOptions,
  type Intrinsics,
  type Mat4,
  medianOfFrames,
  type MeshData,
  turntablePose,
  voxelCount,
} from '@monoclejs/fusion'
import type { DepthFrameMessage, SensorMeta } from '../../../../shared/sensorRelay'
import type {
  BeginResult,
  CalibrationResult,
  FusionMethod,
  FusionMethods,
  StopResult,
  TurntableSetup,
} from './protocol'

/** The volume's size limit: 256^3 packed voxels is 64 MiB, and as much again to mesh. */
export const MAX_VOXELS = 256 ** 3
/** A stop that gets no frames for this long fails: the sensor has stopped. */
export const CAPTURE_TIMEOUT_MS = 5000
/** Voxels observed with less weight than this are left out of the mesh. */
export const MESH_MIN_WEIGHT = 1

export interface EngineOptions {
  grid: GridSpec
  camera: Intrinsics
  depth: DepthInput
  fuse: IntegrateOptions
}

/** A backend and a way to show what it holds. */
export interface Engine {
  backend: FusionBackend
  kind: BeginResult['engine']
  /** Draw the fused surface as seen from `pose`; may do nothing. */
  preview(pose: Mat4, k: Intrinsics): void
}

export interface HostDeps {
  createEngine(options: EngineOptions): Promise<Engine>
}

interface PendingCapture {
  degrees: number
  want: number
  fuse: boolean
  frames: Uint16Array[]
  numbers: number[]
  resolve(result: StopResult): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
}

interface KeptStop {
  degrees: number
  raw: Uint16Array
}

export class FusionHost {
  private readonly deps: HostDeps
  private meta: SensorMeta | null = null
  private engine: Engine | null = null
  private session: FusionSession | null = null
  private setup: TurntableSetup | null = null
  private readonly queue: PendingCapture[] = []
  private kept: KeptStop[] = []
  /** A finished scan's preview is still on show (see `end`). */
  private held = false
  private fusedStops = 0
  private ended = false

  constructor(deps: HostDeps) {
    this.deps = deps
  }

  get sensor(): SensorMeta | null {
    return this.meta
  }

  /** Whether a scan is open. */
  get fusing(): boolean {
    return this.session !== null
  }

  /** Whether the preview shows a scan's surface (an open one, or a finished
   * one kept on show) rather than the live depth. */
  get showsSurface(): boolean {
    return this.session !== null || this.held
  }

  /** A new stream from the relay. Stops kept for calibration from another sensor are dropped. */
  onMeta(meta: SensorMeta): void {
    if (this.meta && (this.meta.width !== meta.width || this.meta.height !== meta.height)) {
      this.kept = []
    }
    this.meta = meta
    this.ended = false
  }

  onFrame(frame: DepthFrameMessage): void {
    const head = this.queue[0]
    if (!head) return
    if (frame.depth.length !== frame.width * frame.height) return
    head.frames.push(frame.depth)
    head.numbers.push(frame.index)
    if (head.frames.length >= head.want) {
      this.queue.shift()
      clearTimeout(head.timer)
      this.complete(head)
    }
  }

  /** The stream ended: no stop waiting now will get its frames. */
  onEnd(): void {
    this.ended = true
    this.failAll('The depth camera stopped sending frames.')
  }

  /** Run one call from the page. */
  async call(method: FusionMethod, params: unknown): Promise<unknown> {
    switch (method) {
      case 'begin':
        return this.begin(params as TurntableSetup)
      case 'capture':
        return this.capture(params as FusionMethods['capture']['params'])
      case 'startSweep':
        this.kept = []
        this.held = false
        return null
      case 'release':
        this.held = false
        return null
      case 'calibrate':
        return this.calibrate(params as FusionMethods['calibrate']['params'])
      case 'mesh':
        return this.mesh(params as FusionMethods['mesh']['params'])
      case 'end':
        return this.end()
      default:
        throw new Error(`unknown fusion call ${String(method)}`)
    }
  }

  async begin(setup: TurntableSetup): Promise<BeginResult> {
    const camera = this.camera()
    this.end()
    const grid = boundedGrid(setup)
    const engine = await this.deps.createEngine({
      grid,
      camera,
      depth: DEFAULT_DEPTH_INPUT,
      fuse: {
        ...DEFAULT_INTEGRATE_OPTIONS,
        truncation: Math.max(DEFAULT_INTEGRATE_OPTIONS.truncation, 4 * grid.voxelSize),
      },
    })
    this.engine = engine
    this.setup = setup
    this.held = false
    this.fusedStops = 0
    this.session = new FusionSession(engine.backend, {
      kind: 'turntable',
      axis: setup.axis,
      crop: setup.crop,
    })
    return { grid, engine: engine.kind }
  }

  capture(params: FusionMethods['capture']['params']): Promise<StopResult> {
    const { degrees, frames, fuse } = params
    if (!Number.isFinite(degrees)) throw new Error('a stop needs its platter angle')
    if (!Number.isInteger(frames) || frames < 1 || frames > 60) {
      throw new Error(`frames per stop must be 1 to 60, got ${frames}`)
    }
    if (fuse && !this.session) throw new Error('begin a scan before fusing stops')
    this.camera()
    if (this.ended) throw new Error('The depth camera stopped sending frames.')
    return new Promise<StopResult>((resolve, reject) => {
      const pending: PendingCapture = {
        degrees,
        want: frames,
        fuse,
        frames: [],
        numbers: [],
        resolve,
        reject,
        timer: setTimeout(() => {
          const at = this.queue.indexOf(pending)
          if (at >= 0) this.queue.splice(at, 1)
          reject(new Error('The depth camera sent no frames for 5 seconds.'))
        }, CAPTURE_TIMEOUT_MS),
      }
      this.queue.push(pending)
    })
  }

  calibrate(params: FusionMethods['calibrate']['params'] = {}): CalibrationResult {
    const camera = this.camera()
    const stops = this.kept
    this.kept = []
    if (stops.length < 3) {
      throw new CalibrationError(`Calibration needs at least 3 stops, got ${stops.length}.`)
    }
    const input = DEFAULT_DEPTH_INPUT
    const frames = stops.map((stop) => ({
      degrees: stop.degrees,
      depth: fromRawDepth(
        stop.raw,
        camera.width,
        camera.height,
        1 / input.scale,
        input.minDepth,
        input.maxDepth,
      ),
    }))
    const options = { ...DEFAULT_SWEEP_OPTIONS, ...(params.up ? { up: params.up } : {}) }
    const { calibration, used, skipped } = calibrateFromSweep(frames, camera, options)
    return {
      axis: { axis: calibration.axis, point: calibration.point, direction: calibration.direction },
      rms: calibration.rms,
      angleScale: calibration.angleScale,
      used,
      skipped,
    }
  }

  async mesh(params: FusionMethods['mesh']['params'] = {}): Promise<MeshData> {
    if (!this.session) throw new Error('there is no scan to mesh')
    return this.session.extractMesh({ minWeight: params.minWeight ?? MESH_MIN_WEIGHT })
  }

  end(): null {
    this.held = this.session !== null && this.fusedStops > 0
    this.failAll('The scan ended.')
    this.engine?.backend.destroy()
    this.engine = null
    this.session = null
    this.setup = null
    return null
  }

  private complete(pending: PendingCapture): void {
    try {
      const raw = medianOfFrames(pending.frames)
      let read = 0
      for (const value of raw) if (value > 0) read++
      const result: StopResult = {
        degrees: pending.degrees,
        frames: pending.numbers,
        valid: raw.length ? read / raw.length : 0,
        fused: pending.fuse,
      }
      if (pending.fuse) {
        this.fuse(raw, pending)
      } else {
        this.kept.push({ degrees: pending.degrees, raw })
      }
      pending.resolve(result)
    } catch (cause) {
      pending.reject(cause instanceof Error ? cause : new Error(String(cause)))
    }
  }

  private fuse(raw: Uint16Array, pending: PendingCapture): void {
    const session = this.session
    const engine = this.engine
    const setup = this.setup
    if (!session || !engine || !setup) throw new Error('the scan ended before this stop was fused')
    const index = pending.numbers[pending.numbers.length - 1]!
    const outcome = session.addFrame({ index, raw, degrees: pending.degrees })
    if (!outcome.fused)
      throw new Error(`stop at ${pending.degrees} degrees was not fused: ${outcome.skipped}`)
    this.fusedStops++
    engine.preview(turntablePose(setup.axis, pending.degrees), engine.backend.camera)
  }

  private camera(): Intrinsics {
    const meta = this.meta
    if (!meta) throw new Error('No depth camera is streaming.')
    return intrinsicsOf(meta)
  }

  private failAll(message: string): void {
    for (const pending of this.queue.splice(0)) {
      clearTimeout(pending.timer)
      pending.reject(new Error(message))
    }
  }
}

/** The sensor's pinhole from the relay's row-major 3x3. */
export function intrinsicsOf(meta: SensorMeta): Intrinsics {
  return {
    fx: meta.k[0]![0]!,
    fy: meta.k[1]![1]!,
    cx: meta.k[0]![2]!,
    cy: meta.k[1]![2]!,
    width: meta.width,
    height: meta.height,
  }
}

/**
 * The grid that holds the crop cylinder at the asked voxel size, or at the
 * smallest coarser size that keeps it within `MAX_VOXELS`.
 */
export function boundedGrid(setup: TurntableSetup, maxVoxels = MAX_VOXELS): GridSpec {
  if (!(setup.voxel > 0)) throw new Error(`voxel size must be positive, got ${setup.voxel}`)
  let voxel = setup.voxel
  let grid = cylinderGrid(setup.axis, setup.crop, voxel)
  while (voxelCount(grid) > maxVoxels) {
    voxel *= Math.cbrt(voxelCount(grid) / maxVoxels) * 1.01
    grid = cylinderGrid(setup.axis, setup.crop, voxel)
  }
  return grid
}
