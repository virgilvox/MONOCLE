/**
 * The Ciclop's automatic runs: the board turns, the camera is read at each
 * stop, and what was seen is staged.
 *
 * - turntable: one frame per stop for the object engine (Depth Anything),
 *   started from the scan session once the object is in place.
 * - laser: at each stop a laser-off frame, then each laser on in turn; the
 *   stripe is found here and only it is staged.
 * - calibrate: the Horus chessboard sweep, or the lasers' lines across the
 *   empty platform; staged to a session of its own and sent to the sidecar.
 * - depth-turntable: a depth camera faces the platform; at each stop the
 *   fusion worker fuses the median of a few depth frames at the motor angle,
 *   and the mesh it ends with is staged (docs/FUSION-PLAN.md, phase 3).
 * - calibrate-depth: a flat board turned through a sweep, seen by the depth
 *   camera, gives the turntable axis in the depth camera's frame.
 *
 * Every run parks the scanner (lasers off, motor off) however it ends.
 */

import { encodePly } from '@monoclejs/fusion'
import type { CiclopCalibration } from '@monoclejs/protocol'
import { computed, inject, provide, ref, type InjectionKey } from 'vue'
import {
  axisOf,
  calibrationFits,
  calibrationProblem,
  type DepthAxisCalibration,
  depthAxisFrom,
  DEPTH_CROP,
  depthTurntableRecord,
  DEPTH_VOXEL,
  FRAMES_PER_STOP,
} from '../lib/ciclop/depthTurntable'
import { ciclopIntrinsics } from '../lib/ciclop/intrinsics'
import { humanCalibrationError, unwrapIpcError } from '../lib/errors'
import type { LaserIndex } from '../lib/ciclop/protocol'
import {
  calibrationStops,
  depthSweepStops,
  emptyPlatformStops,
  laserStops,
  turntableStops,
  type Stop,
} from '../lib/ciclop/sequence'
import { laserIndices } from '../lib/ciclop/settings'
import { turntableRecord } from '../lib/ciclop/turntableRecord'
import {
  CALIBRATION_STRIPE,
  findStripe,
  SCAN_STRIPE,
  type StripeOptions,
} from '../lib/ciclop/stripe'
import type { StopResult } from '../workers/fusion/protocol'
import { useCaptureStore } from '../stores/capture'
import { useCiclopStore } from '../stores/ciclop'
import { encodeBitmapToPng } from './useFrameEncoder'
import type { SensorRelay } from './useSensorRelay'

export type CiclopRunKind =
  | 'turntable'
  | 'laser'
  | 'depth-turntable'
  | 'calibrate-pattern'
  | 'calibrate-platform'
  | 'calibrate-depth'

// After a move, wait for the platform (and anything on it) to stop swaying
// and for the camera to deliver a frame taken after it stopped.
const MOVE_SETTLE_MS = 250
// A turntable view: a heavier wait, so a tall object has stopped rocking.
const VIEW_SETTLE_MS = 450
// After a laser switches, the camera's next frames still show the old state.
const LASER_SETTLE_MS = 180

export interface CiclopRunOptions {
  /** The current camera frame, turned upright. */
  grab: () => Promise<ImageBitmap | null>
  /** The depth camera's stream and the fusion worker behind it. */
  relay?: SensorRelay
}

interface Pixels {
  data: Uint8ClampedArray
  width: number
  height: number
}

export function useCiclopRun(options: CiclopRunOptions) {
  const ciclop = useCiclopStore()
  const capture = useCaptureStore()

  const running = ref<CiclopRunKind | null>(null)
  /** The kind of the last run, kept after it ends, so its error shows in the
   * panel that started it. */
  const lastKind = ref<CiclopRunKind | null>(null)
  const done = ref(0)
  const total = ref(0)
  const error = ref<string | null>(null)
  // The last calibration's outcome, shown until the next one.
  const calibrationReport = ref<CiclopCalibration['report'] | null>(null)
  let cancelled = false

  const progress = computed(() => (total.value > 0 ? done.value / total.value : 0))

  function cancel(): void {
    cancelled = true
  }

  /** Run a sequence of stops, then `finish`, parking the scanner whatever
   * happens. Resolves true when every stop was visited. */
  async function run(
    kind: CiclopRunKind,
    stops: Stop[],
    visit: (stop: Stop) => Promise<void>,
    finish?: () => Promise<void>,
  ): Promise<boolean> {
    if (running.value) return false
    running.value = kind
    lastKind.value = kind
    cancelled = false
    error.value = null
    done.value = 0
    total.value = stops.length
    try {
      ciclop.requireBoard()
      await ciclop.zero()
      for (const stop of stops) {
        if (cancelled) return false
        await ciclop.moveTo(stop.angle)
        await visit(stop)
        done.value += 1
      }
      if (cancelled) return false
      await finish?.()
      return true
    } catch (cause) {
      // Stopped by the user: the stop that was measuring may fail on its way
      // out (its session is gone), which is not an error to show.
      if (cancelled) return false
      // A board error is already plain; a failed frame upload comes over IPC.
      error.value = unwrapIpcError(cause instanceof Error ? cause.message : String(cause))
      return false
    } finally {
      await ciclop.park().catch(() => undefined)
      running.value = null
    }
  }

  /**
   * The turntable views of an object scan. The scan session has started and
   * the object is in place; each stop keeps one frame. Resolves true when
   * every view was taken.
   */
  async function runTurntable({ angles: recordAngles = true } = {}): Promise<boolean> {
    let intrinsicsStaged = false
    const calibration = ciclop.plainCalibration()
    const angles: number[] = []
    return run('turntable', turntableStops(ciclop.settings.views), async (stop) => {
      await sleep(VIEW_SETTLE_MS)
      const bitmap = await grabOrThrow()
      try {
        if (!intrinsicsStaged) {
          const camera = ciclopIntrinsics(bitmap.width, bitmap.height, calibration)
          await capture.stageIntrinsics(json(camera))
          intrinsicsStaged = true
        }
        // The angle is written before its frame: Stop can end the session
        // between the two, and a frame without an angle fails the whole
        // build, where an angle without a frame is never read.
        angles.push(stop.angle)
        if (recordAngles) await capture.stageTurntable(json(turntableRecord(angles, calibration)))
        await capture.stageFrame(await encodeBitmapToPng(bitmap))
      } finally {
        bitmap.close()
      }
    })
  }

  /** A laser scan into the open capture session. */
  async function runLaserScan(): Promise<boolean> {
    const lasers = laserIndices(ciclop.settings.lasers)
    return run('laser', laserStops(ciclop.settings.laserStep), async (stop) => {
      const step = await measureStop(stop, lasers, SCAN_STRIPE, false)
      await capture.stageLaserStep(json(step.data))
    })
  }

  /**
   * Calibrate with the printed pattern standing on the platform, facing the
   * camera. Sweeps it from -90 to +90 degrees and back to the middle.
   */
  async function calibrateWithPattern(): Promise<CiclopCalibration | null> {
    return calibrate('calibrate-pattern', 'chessboard', calibrationStops(), true)
  }

  /** Calibrate the lasers from their lines across the bare platform. */
  async function calibrateOnEmptyPlatform(): Promise<CiclopCalibration | null> {
    return calibrate('calibrate-platform', 'empty-platform', emptyPlatformStops(), false)
  }

  async function calibrate(
    kind: CiclopRunKind,
    method: 'chessboard' | 'empty-platform',
    stops: Stop[],
    withImages: boolean,
  ): Promise<CiclopCalibration | null> {
    const sessionId = await window.api.session.begin()
    let ok: boolean
    try {
      ok = await run(
        kind,
        stops,
        async (stop) => {
          const lasers: LaserIndex[] = stop.lasers ? [0, 1] : []
          const step = await measureStop(stop, lasers, CALIBRATION_STRIPE, withImages)
          if (step.png) {
            await window.api.session.stageFrame({ sessionId, data: step.png, kind: 'calibration' })
          }
          await window.api.session.stageFrame({ sessionId, data: json(step.data), kind: 'laser' })
        },
        // The pattern ends facing the camera again, ready to come off.
        () => ciclop.moveTo(0),
      )
    } finally {
      await window.api.session.end(sessionId)
    }
    if (!ok) {
      void window.api.session.discard(sessionId)
      return null
    }

    running.value = kind
    try {
      const result = await window.api.ciclop.calibrate({
        sessionId,
        method,
        calibration: ciclop.plainCalibration(),
        pattern: { ...ciclop.settings.pattern },
      })
      calibrationReport.value = result.report
      ciclop.setCalibration(result)
      return result
    } catch (cause) {
      error.value = humanCalibrationError(cause instanceof Error ? cause.message : String(cause))
      return null
    } finally {
      running.value = null
      // The sweep's images (61 PNGs for the pattern) are read; free them.
      void window.api.session.discard(sessionId)
    }
  }

  /** The relay, streaming; otherwise says what to do and returns null. */
  function streamingRelay(): SensorRelay | null {
    const relay = options.relay
    if (relay?.status.value === 'streaming') return relay
    error.value = 'Start the depth camera first.'
    return null
  }

  /**
   * Tell the relay the platform's angle (it tags the frames with it, and the
   * simulated sensor turns its object to it), then let the platform settle.
   */
  async function settleAt(relay: SensorRelay, degrees: number): Promise<void> {
    await relay.setTags({ degrees })
    await sleep(VIEW_SETTLE_MS)
  }

  /**
   * Find the turntable's axis with the depth camera: a flat board stands on
   * the platform facing the camera and is turned through a sweep. Saved with
   * the scanner's settings when it is good. Resolves to the saved axis.
   */
  async function calibrateDepth(): Promise<DepthAxisCalibration | null> {
    lastKind.value = 'calibrate-depth'
    const relay = streamingRelay()
    if (!relay) return null
    const stops = depthSweepStops()
    await relay.fusion.call('startSweep', {})
    const ok = await run(
      'calibrate-depth',
      stops,
      async (stop) => {
        await settleAt(relay, stop.angle)
        await relay.fusion.call('capture', {
          degrees: stop.angle,
          frames: FRAMES_PER_STOP,
          fuse: false,
        })
      },
      () => ciclop.moveTo(0),
    )
    if (!ok) return null
    running.value = 'calibrate-depth'
    try {
      const result = await relay.fusion.call('calibrate', {})
      const problem = calibrationProblem(result, stops.length)
      const sensor = relay.meta.value
      if (problem || !sensor) {
        error.value = problem ?? 'The depth camera stopped during the calibration.'
        return null
      }
      const saved = depthAxisFrom(result, sensor, new Date())
      ciclop.setDepthAxis(saved)
      return saved
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause)
      return null
    } finally {
      running.value = null
    }
  }

  /**
   * A turntable scan with the depth camera into the open capture session: a
   * stop every few degrees, each fused at its motor angle on the GPU, then
   * the fused surface is staged with the record of its stops. Resolves true
   * when every stop was fused and the mesh staged.
   */
  async function runDepthTurntable(): Promise<boolean> {
    lastKind.value = 'depth-turntable'
    error.value = null
    const relay = streamingRelay()
    if (!relay) return false
    const saved = ciclop.settings.depthAxis
    if (!saved || !calibrationFits(saved, relay.meta.value)) {
      error.value = saved
        ? 'The turntable was calibrated with another depth camera or image size. Calibrate again.'
        : 'Calibrate the turntable for the depth camera first.'
      return false
    }
    const axis = axisOf(saved)
    let begun
    try {
      begun = await relay.fusion.call('begin', { axis, crop: DEPTH_CROP, voxel: DEPTH_VOXEL })
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause)
      return false
    }
    const fused: StopResult[] = []
    try {
      return await run(
        'depth-turntable',
        turntableStops(ciclop.settings.depthViews),
        async (stop) => {
          await settleAt(relay, stop.angle)
          fused.push(
            await relay.fusion.call('capture', {
              degrees: stop.angle,
              frames: FRAMES_PER_STOP,
              fuse: true,
            }),
          )
        },
        async () => {
          const mesh = await relay.fusion.call('mesh', {})
          if (mesh.indices.length === 0) {
            throw new Error(
              "Nothing was fused inside the turntable's cylinder. Check that the object stands " +
                "near the middle of the platform, in the depth camera's view, at least 0.6 m away.",
            )
          }
          await capture.stageFusedMesh(encodePly(mesh))
          const record = depthTurntableRecord(axis, DEPTH_CROP, begun.grid, begun.engine, fused)
          await capture.stageDepthTurntable(json(record))
        },
      )
    } finally {
      void relay.fusion.call('end', {}).catch(() => undefined)
    }
  }

  /**
   * At one stop: the laser-off frame, then each laser's stripe. Returns the
   * step's JSON body, and the laser-off frame as a PNG when asked for.
   */
  async function measureStop(
    stop: Stop,
    lasers: LaserIndex[],
    stripeOptions: StripeOptions,
    withImage: boolean,
  ): Promise<{ data: object; png: Uint8Array | null }> {
    await sleep(MOVE_SETTLE_MS)
    const offBitmap = await grabOrThrow()
    let png: Uint8Array | null = null
    let off: Pixels
    try {
      off = pixels(offBitmap)
      if (withImage) png = await encodeBitmapToPng(offBitmap)
    } finally {
      offBitmap.close()
    }
    const found = []
    for (const laser of lasers) {
      await ciclop.setLaser(laser, true)
      await sleep(LASER_SETTLE_MS)
      const onBitmap = await grabOrThrow()
      let on: Pixels
      try {
        on = pixels(onBitmap)
      } finally {
        onBitmap.close()
      }
      await ciclop.setLaser(laser, false)
      const stripe = findStripe(on.data, off.data, off.width, off.height, stripeOptions)
      found.push({ laser, ...stripe })
    }
    return {
      data: { angle: stop.angle, width: off.width, height: off.height, lasers: found },
      png,
    }
  }

  async function grabOrThrow(): Promise<ImageBitmap> {
    const bitmap = await options.grab()
    if (!bitmap) throw new Error('The camera stopped. Start it again and retry.')
    return bitmap
  }

  return {
    running,
    lastKind,
    done,
    total,
    progress,
    error,
    calibrationReport,
    cancel,
    runTurntable,
    runLaserScan,
    runDepthTurntable,
    calibrateWithPattern,
    calibrateOnEmptyPlatform,
    calibrateDepth,
  }
}

export type CiclopRun = ReturnType<typeof useCiclopRun>

const KEY: InjectionKey<CiclopRun> = Symbol('ciclop-run')

export function provideCiclopRun(run: CiclopRun): void {
  provide(KEY, run)
}

export function injectCiclopRun(): CiclopRun {
  const run = inject(KEY)
  if (!run) throw new Error('injectCiclopRun needs a run provided by App.vue')
  return run
}

function pixels(bitmap: ImageBitmap): Pixels {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('No 2D canvas to read the frame.')
  context.drawImage(bitmap, 0, 0)
  const image = context.getImageData(0, 0, bitmap.width, bitmap.height)
  return { data: image.data, width: image.width, height: image.height }
}

function json(value: object): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
