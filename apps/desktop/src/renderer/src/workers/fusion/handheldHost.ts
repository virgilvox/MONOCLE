/**
 * The fusion worker's hand-held scan, apart from the worker and the GPU so
 * it runs in tests with a fake engine: depth frames in from the relay, each
 * one tracked against the volume and fused when it tracks well
 * (docs/FUSION-PLAN.md, phase 5; the policy is `HandheldSession`'s).
 *
 * This is markerless tracking, so the page starts it only when the user has
 * turned that on (FUSION-PLAN rule 2). The preview is drawn from the tracked
 * pose and does nothing else (rule 4).
 *
 * The camera at the first frame is the scan's frame, and the volume is
 * placed along that first view (`placeVolume`). Frames arrive at the
 * sensor's rate; while one is being tracked only the newest waiting frame is
 * kept, so tracking never falls behind the sensor. A skipped frame only
 * makes the next step longer. A frame's colour image, when the sensor sent
 * one, is decoded only once the frame is taken, and adds the tracker's colour
 * term; a frame whose colour will not decode is tracked on depth alone.
 */

import {
  DEFAULT_DEPTH_INPUT,
  DEFAULT_HANDHELD_OPTIONS,
  DEFAULT_INTEGRATE_OPTIONS,
  type DepthInput,
  type GridSpec,
  type HandheldFrame,
  HandheldSession,
  type IntegrateOptions,
  type Intrinsics,
  type Mat4,
  type MeshData,
  placeVolume,
  type ScanPreset,
  type TrackerPort,
  viewDepth,
  VOLUME_PRESETS,
  voxelCount,
} from '@monoclejs/fusion'
import type { DepthFrameMessage, EncodedImage, SensorMeta } from '../../../../shared/sensorRelay'
import type {
  HandheldBeginResult,
  HandheldLogEntry,
  HandheldMethod,
  HandheldMethods,
  HandheldScanResult,
  HandheldState,
  HandheldStatus,
} from './protocol'
import type { ColourDecoder } from './colourDecode'
import type { ColourFeed } from './colourFeed'
import { intrinsicsOf, MAX_VOXELS, wholeFrame } from './sensorCamera'
import { TrackingWatch } from './trackingWatch'

/** The first frame must arrive this soon after `handheldBegin`. */
export const FIRST_FRAME_TIMEOUT_MS = 5000
/** Status goes to the page this often while frames flow, and on every change of state. */
export const REPORT_MS = 250
/** The preview is redrawn at most this often. */
export const PREVIEW_MS = 50
/**
 * Voxels seen fewer times than this are left out of the mesh: one stray
 * frame's noise should not become surface.
 */
export const MESH_MIN_WEIGHT = 2

/** Identity: the first frame's camera is the scan frame. */
const FIRST_POSE: Mat4 = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

export interface HandheldEngineOptions {
  grid: GridSpec
  camera: Intrinsics
  depth: DepthInput
  fuse: IntegrateOptions
  /** Keep a colour per voxel: the stream sends colour this worker can decode. */
  colour: boolean
}

/** What a hand-held scan needs from the GPU. */
export interface HandheldEngine {
  /** The tracker the session drives. */
  readonly tracker: TrackerPort
  /** Draw the volume as seen from `pose`. Only draws. */
  preview(pose: Mat4): void
  mesh(minWeight: number): Promise<MeshData>
  destroy(): void
}

export interface HandheldHostDeps {
  /** Rejects where a hand-held scan cannot run (no WebGPU). */
  createEngine(options: HandheldEngineOptions): Promise<HandheldEngine>
  report(status: HandheldStatus): void
  /** RGBA at the depth's size; without it colour images are ignored. */
  decodeColour?: ColourDecoder
  /** Colour from a separate webcam (fusion/colourFeed.ts), for a sensor
   * that sends depth alone. */
  liveColour?: Pick<ColourFeed, 'live' | 'registered'>
  /** Milliseconds; injected for tests. */
  now?: () => number
}

interface Starting {
  preset: ScanPreset
  resolve(result: HandheldBeginResult): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
  /** The first frame is being fused. */
  busy: boolean
}

interface Scan {
  preset: ScanPreset
  grid: GridSpec
  truncation: number
  camera: Intrinsics
  depth: DepthInput
  engine: HandheldEngine
  session: HandheldSession
  watch: TrackingWatch
  log: HandheldLogEntry[]
  /** Still taking frames (false after Stop, the stream's end, or an error). */
  taking: boolean
  state: HandheldState
  error: string | null
  skipped: number
}

export class HandheldHost {
  private readonly deps: HandheldHostDeps
  private readonly now: () => number
  private meta: SensorMeta | null = null
  private starting: Starting | null = null
  private scan: Scan | null = null
  /** The newest frame waiting while another is tracked. */
  private waiting: DepthFrameMessage | null = null
  /** The frames being tracked now, if any. */
  private pumping: Promise<void> | null = null
  /** A finished scan's preview is still on show (see `end`). */
  private held = false
  private lastReport = -Infinity
  private lastReported: string | null = null
  private lastPreview = -Infinity

  constructor(deps: HandheldHostDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => performance.now())
  }

  /** Whether a scan is starting or open. */
  get fusing(): boolean {
    return this.starting !== null || this.scan !== null
  }

  /** Whether the preview shows a scan's surface rather than the live depth. */
  get showsSurface(): boolean {
    return this.scan !== null || this.held
  }

  onMeta(meta: SensorMeta): void {
    this.meta = meta
  }

  onFrame(frame: DepthFrameMessage): void {
    if (!wholeFrame(frame)) return
    const starting = this.starting
    if (starting) {
      if (!starting.busy) void this.start(starting, frame)
      return
    }
    const scan = this.scan
    if (!scan?.taking) return
    if (frame.width !== scan.camera.width || frame.height !== scan.camera.height) return
    if (this.pumping) {
      if (this.waiting) scan.skipped++
      this.waiting = frame
      return
    }
    this.pumping = this.pump(scan, frame)
  }

  /** The stream ended: a scan keeps what it fused, but takes no more frames. */
  onEnd(): void {
    this.cancelStart('The depth camera stopped sending frames.')
    const scan = this.scan
    if (scan?.taking) this.halt(scan, 'stopped', 'The depth camera stopped sending frames.')
  }

  async call(method: HandheldMethod, params: unknown): Promise<unknown> {
    switch (method) {
      case 'handheldBegin':
        return this.begin(params as HandheldMethods['handheldBegin']['params'])
      case 'handheldStop':
        return this.stop()
      case 'handheldMesh':
        return this.mesh(params as HandheldMethods['handheldMesh']['params'])
      case 'handheldEnd':
        return this.end()
      default:
        throw new Error(`unknown hand-held call ${String(method)}`)
    }
  }

  begin(params: HandheldMethods['handheldBegin']['params']): Promise<HandheldBeginResult> {
    const preset = params.preset
    if (!Object.hasOwn(VOLUME_PRESETS, preset)) throw new Error(`no scan preset ${String(preset)}`)
    if (!this.meta) throw new Error('No depth camera is streaming.')
    this.end()
    this.held = false
    return new Promise<HandheldBeginResult>((resolve, reject) => {
      const starting: Starting = {
        preset,
        resolve,
        reject,
        busy: false,
        timer: setTimeout(
          () => this.cancelStart('The depth camera sent no frames for 5 seconds.', starting),
          FIRST_FRAME_TIMEOUT_MS,
        ),
      }
      this.starting = starting
      this.lastReported = null
      this.deps.report(new TrackingWatch().status('starting', 0))
    })
  }

  /** Stop tracking and return the scan's log. The volume stays for `mesh`. */
  async stop(): Promise<HandheldScanResult> {
    this.cancelStart('The scan was stopped before it began.')
    const scan = this.scan
    if (!scan) throw new Error('There is no hand-held scan to stop.')
    if (scan.taking) this.halt(scan, 'stopped', null)
    await this.pumping
    return {
      preset: scan.preset,
      grid: scan.grid,
      truncation: scan.truncation,
      camera: scan.camera,
      depth: scan.depth,
      engine: 'gpu',
      frames: scan.log,
      skipped: scan.skipped,
    }
  }

  async mesh(params: HandheldMethods['handheldMesh']['params'] = {}): Promise<MeshData> {
    const scan = this.scan
    if (!scan) throw new Error('There is no hand-held scan to mesh.')
    if (scan.taking) throw new Error('Stop the scan before meshing it.')
    await this.pumping
    return scan.engine.mesh(params.minWeight ?? MESH_MIN_WEIGHT)
  }

  /** Free the volume. A scan that fused anything keeps its preview on show. */
  end(): null {
    this.cancelStart('The scan ended.')
    const scan = this.scan
    if (!scan) return null
    scan.taking = false
    this.waiting = null
    this.scan = null
    this.held = scan.log.some((entry) => entry.fused)
    // A frame still on the GPU finishes against buffers being freed; WebGPU
    // makes that an error on a dead object, which the pump ignores.
    scan.engine.destroy()
    return null
  }

  release(): void {
    this.held = false
  }

  private async start(starting: Starting, frame: DepthFrameMessage): Promise<void> {
    starting.busy = true
    let engine: HandheldEngine | null = null
    try {
      const meta = this.meta
      if (!meta) throw new Error('No depth camera is streaming.')
      const camera = intrinsicsOf(meta)
      if (frame.width !== camera.width || frame.height !== camera.height) {
        throw new Error('The depth frame does not match the depth camera.')
      }
      const preset = VOLUME_PRESETS[starting.preset]
      const depth: DepthInput = { ...DEFAULT_DEPTH_INPUT, maxDepth: preset.maxDepth }
      const grid = placeVolume(
        { ...preset, kind: starting.preset },
        frame.depth,
        camera,
        depth.scale,
        FIRST_POSE,
        { min: depth.minDepth, max: depth.maxDepth },
      )
      if (voxelCount(grid) > MAX_VOXELS) {
        throw new Error(`the ${starting.preset} volume holds more than ${MAX_VOXELS} voxels`)
      }
      engine = await this.deps.createEngine({
        grid,
        camera,
        depth,
        fuse: { ...DEFAULT_INTEGRATE_OPTIONS, truncation: preset.truncation },
        colour:
          (frame.colour !== undefined && this.deps.decodeColour !== undefined) ||
          this.deps.liveColour?.live === true,
      })
      const session = new HandheldSession(engine.tracker, FIRST_POSE, camera, {
        ...DEFAULT_HANDHELD_OPTIONS,
        depthScale: depth.scale,
      })
      const began = this.now()
      const colour = frame.colour
        ? await this.colourOf(frame.colour, camera)
        : this.liveColourOf(frame, camera)
      const first = await session.addFrame(frame.depth, colour)
      if (this.starting !== starting) throw new Error('The scan ended.')
      const scan: Scan = {
        preset: starting.preset,
        grid,
        truncation: preset.truncation,
        camera,
        depth,
        engine,
        session,
        watch: new TrackingWatch(),
        log: [],
        taking: true,
        state: 'tracking',
        error: null,
        skipped: 0,
      }
      engine = null
      this.starting = null
      clearTimeout(starting.timer)
      this.scan = scan
      this.record(scan, frame, first, began, colour !== undefined)
      starting.resolve({ preset: scan.preset, grid, truncation: scan.truncation, engine: 'gpu' })
    } catch (cause) {
      engine?.destroy()
      this.cancelStart(messageOf(cause), starting)
    }
  }

  /** Track `first`, then whichever frame is newest when each one is done. */
  private async pump(scan: Scan, first: DepthFrameMessage): Promise<void> {
    let frame: DepthFrameMessage | null = first
    try {
      while (frame && scan.taking) {
        const began = this.now()
        const colour = frame.colour
          ? await this.colourOf(frame.colour, scan.camera)
          : this.liveColourOf(frame, scan.camera)
        if (!scan.taking) break
        const tracked = await scan.session.addFrame(frame.depth, colour)
        // Stop may have come meanwhile; the frame is in the volume all the
        // same, so it goes in the log. After `end` there is no log to keep.
        if (this.scan !== scan) break
        this.record(scan, frame, tracked, began, colour !== undefined)
        frame = this.waiting
        this.waiting = null
      }
    } catch (cause) {
      if (scan.taking) this.halt(scan, 'failed', messageOf(cause))
    } finally {
      this.pumping = null
    }
  }

  private record(
    scan: Scan,
    frame: DepthFrameMessage,
    tracked: HandheldFrame,
    began: number,
    colour: boolean,
  ): void {
    const now = this.now()
    scan.log.push({
      frame: frame.index,
      hostTime: frame.hostTime,
      status: tracked.status,
      fused: tracked.fused,
      relocalised: tracked.relocalised,
      colour,
      pose: tracked.pose ? Array.from(tracked.pose) : null,
      // Where the view's middle met the surface fixes the rebuild's volume.
      viewDepth: tracked.fused
        ? viewDepth(frame.depth, frame.width, frame.height, scan.depth.scale, {
            min: scan.depth.minDepth,
            max: scan.depth.maxDepth,
          })
        : null,
    })
    scan.watch.add(tracked, scan.session.state === 'lost', now, now - began, colour)
    if (scan.taking) scan.state = scan.watch.running
    if (now - this.lastPreview >= PREVIEW_MS) {
      this.lastPreview = now
      scan.engine.preview(tracked.pose ?? scan.session.lastPose)
    }
    this.report(scan, now)
  }

  /** A frame's colour as RGBA, or undefined to track on depth alone. */
  private async colourOf(
    image: EncodedImage,
    camera: Intrinsics,
  ): Promise<Uint8ClampedArray | undefined> {
    const decode = this.deps.decodeColour
    if (!decode) return undefined
    try {
      return await decode(image, camera.width, camera.height)
    } catch {
      return undefined
    }
  }

  /** The colour webcam's frame nearest a depth-only frame, registered to it.
   * Synchronous, so a frame without colour costs no extra turn. */
  private liveColourOf(
    frame: DepthFrameMessage,
    camera: Intrinsics,
  ): Uint8ClampedArray | undefined {
    try {
      return this.deps.liveColour?.registered(frame.hostTime, camera)
    } catch {
      return undefined
    }
  }

  /** Stop taking frames, and say why. */
  private halt(scan: Scan, state: 'stopped' | 'failed', error: string | null): void {
    scan.taking = false
    scan.state = state
    scan.error = error
    this.waiting = null
    this.report(scan, this.now(), true)
  }

  /** Report when the state or advice changed, or every `REPORT_MS`. */
  private report(scan: Scan, now: number, force = false): void {
    const status = scan.watch.status(scan.state, scan.skipped, scan.error)
    const key = `${status.state}/${status.advice}`
    if (!force && key === this.lastReported && now - this.lastReport < REPORT_MS) return
    this.lastReported = key
    this.lastReport = now
    this.deps.report(status)
  }

  private cancelStart(message: string, only?: Starting): void {
    const starting = this.starting
    if (!starting || (only && starting !== only)) return
    this.starting = null
    clearTimeout(starting.timer)
    starting.reject(new Error(message))
    this.deps.report(new TrackingWatch().status('failed', 0, message))
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
