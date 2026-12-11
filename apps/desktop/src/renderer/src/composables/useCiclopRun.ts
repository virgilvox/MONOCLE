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
 *
 * Every run parks the scanner (lasers off, motor off) however it ends.
 */

import type { CiclopCalibration } from '@monoclejs/protocol'
import { computed, inject, provide, ref, type InjectionKey } from 'vue'
import { ciclopIntrinsics } from '../lib/ciclop/intrinsics'
import { humanCalibrationError, unwrapIpcError } from '../lib/errors'
import type { LaserIndex } from '../lib/ciclop/protocol'
import {
  calibrationStops,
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
import { useCaptureStore } from '../stores/capture'
import { useCiclopStore } from '../stores/ciclop'
import { encodeBitmapToPng } from './useFrameEncoder'

export type CiclopRunKind = 'turntable' | 'laser' | 'calibrate-pattern' | 'calibrate-platform'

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
  async function runTurntable(): Promise<boolean> {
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
        await capture.stageFrame(await encodeBitmapToPng(bitmap))
        // Rewritten after every frame, so a scan stopped early still has an
        // angle for each frame it kept.
        angles.push(stop.angle)
        await capture.stageTurntable(json(turntableRecord(angles, calibration)))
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
    calibrateWithPattern,
    calibrateOnEmptyPlatform,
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
