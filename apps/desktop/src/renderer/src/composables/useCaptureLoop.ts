/**
 * The capture polling loop: grab the camera a few times a second, run each
 * frame through the keyframe gate, and stage the keepers to the active session.
 * Owns the gate feedback the HUD shows, and the empty-scene step of a
 * turn-the-object scan, which also becomes the gate's reference.
 */

import { ref } from 'vue'
import { useCaptureStore } from '../stores/capture'
import { encodeBitmapToPng } from './useFrameEncoder'
import { type GateReason, useKeyframeGate } from './useKeyframeGate'

// Poll the camera a few times a second; the gate decides what to keep.
const GRAB_INTERVAL_MS = 200
// The empty scene is the median of a few frames, so sensor noise and anything
// passing through one frame drop out (the sidecar takes the same median).
const EMPTY_SCENE_FRAMES = 5
const EMPTY_SCENE_GAP_MS = 150

export interface StagedFrame {
  index: number
  grabbedAt: number
  width: number
  height: number
}

export function useCaptureLoop(options: {
  /** Grab one frame from the camera view; null when no camera is mounted. */
  grab: () => Promise<ImageBitmap | null>
  /** Ends the scan when a single-frame preset lands its frame. */
  onSingleFrameDone: () => Promise<void>
  /** Called after each frame is staged, with its index, when it was grabbed
   * (ms since the epoch) and its size. A depth camera writes its depth here. */
  onStaged?: (frame: StagedFrame) => Promise<void>
}) {
  const capture = useCaptureStore()
  const gate = useKeyframeGate()

  // HUD feedback from the keyframe gate.
  const gateReason = ref<GateReason>('searching')
  const gateSharpness = ref(0)

  const capturingEmptyScene = ref(false)

  let captureTimer: ReturnType<typeof setInterval> | null = null
  let grabbing = false

  /** Clear the gate and its HUD feedback ahead of a fresh scan. */
  function resetGate(): void {
    gate.reset()
    gateReason.value = 'searching'
    gateSharpness.value = 0
  }

  function startLoop(): void {
    // Never stack timers: an orphaned interval could not be cleared by stopLoop.
    stopLoop()
    captureTimer = setInterval(() => void grabFrame(), GRAB_INTERVAL_MS)
  }

  function stopLoop(): void {
    if (captureTimer) {
      clearInterval(captureTimer)
      captureTimer = null
    }
  }

  async function grabFrame(force = false): Promise<void> {
    // In-flight guard: never let two grabs overlap.
    if (grabbing || !capture.scanning) return
    grabbing = true
    try {
      // Taken before the grab: the depth paired with this frame is the one
      // nearest the moment the camera image was current.
      const grabbedAt = Date.now()
      const bitmap = await options.grab()
      if (!bitmap) return
      try {
        const metrics = gate.evaluate(bitmap)
        gateReason.value = metrics.reason
        gateSharpness.value = metrics.sharpness
        // Manual capture forces the frame through even when the gate would skip it.
        if (!force && !metrics.accept) return
        const png = await encodeBitmapToPng(bitmap)
        // The scan can end while the PNG encodes; staging to a closed session
        // throws "unknown session". Re-check before handing the frame over.
        if (!capture.scanning) return
        await capture.stageFrame(png)
        if (options.onStaged && capture.scanning) {
          await options.onStaged({
            index: capture.frameCount - 1,
            grabbedAt,
            width: bitmap.width,
            height: bitmap.height,
          })
        }
        // A single-frame preset is done as soon as one frame lands.
        if (capture.captureStrategy === 'single') await options.onSingleFrameDone()
      } finally {
        bitmap.close()
      }
    } finally {
      grabbing = false
    }
  }

  /**
   * Stage the empty scene of a turn-the-object scan and measure the gate's
   * change against it. Resolves true when every image was staged.
   */
  async function captureEmptyScene(): Promise<boolean> {
    if (capturingEmptyScene.value || !capture.scanning) return false
    capturingEmptyScene.value = true
    const staged: ImageBitmap[] = []
    try {
      for (let i = 0; i < EMPTY_SCENE_FRAMES; i += 1) {
        if (i > 0) await new Promise((resolve) => setTimeout(resolve, EMPTY_SCENE_GAP_MS))
        const bitmap = await options.grab()
        if (!bitmap) return false
        const png = await encodeBitmapToPng(bitmap)
        if (!capture.scanning) {
          bitmap.close()
          return false
        }
        await capture.stageBackground(png)
        staged.push(bitmap)
      }
      return true
    } finally {
      // Whatever reached the sidecar is the reference here too, so the gate and
      // the masks agree even when the step was cut short.
      if (staged.length > 0) gate.setReference(staged)
      for (const bitmap of staged) bitmap.close()
      capturingEmptyScene.value = false
    }
  }

  return {
    gateReason,
    gateSharpness,
    capturingEmptyScene,
    resetGate,
    startLoop,
    stopLoop,
    grabFrame,
    captureEmptyScene,
  }
}
