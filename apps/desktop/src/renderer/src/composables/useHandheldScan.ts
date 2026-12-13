/**
 * A hand-held depth scan from the page's side: begin it in the fusion
 * worker, record its frames into the capture session, follow its tracking
 * status, and when the user finishes, fuse the recorded frames again in a
 * volume fitted to the subject (lib/depth/handheldRebuild.ts). Then stage
 * the record of every frame's pose and the surface for the sidecar to finish
 * (pipelines/given_mesh.py). Without a recording, or when the rebuild fails
 * or the user skips it, the live surface is staged instead.
 *
 * This is markerless tracking: the scan session starts it only when the user
 * has turned that on (docs/FUSION-PLAN.md, section 2).
 *
 * App.vue creates one and provides it; the panels inject it.
 */

import { withColourFrom } from '../lib/depth/colourTransfer'
import { encodePly, type ScanPreset } from '@monoclejs/fusion'
import {
  getCurrentScope,
  inject,
  type InjectionKey,
  onScopeDispose,
  provide,
  ref,
  shallowRef,
} from 'vue'
import type { RecordingReadRequest } from '../../../shared/sensorRelay'
import {
  depthHandheldRecord,
  type HandheldRebuild,
  type HandheldRecording,
  handheldSummary,
  type HandheldSummary,
} from '../lib/depth/handheldRecord'
import { rebuildHandheld, type RebuildResult } from '../lib/depth/handheldRebuild'
import { useCaptureStore } from '../stores/capture'
import type { HandheldScanResult, HandheldStatus } from '../workers/fusion/protocol'
import type { SensorRelay } from './useSensorRelay'

/**
 * - `idle`: no scan.
 * - `starting`: waiting for the worker to fuse the first frame.
 * - `scanning`: tracking and fusing.
 * - `saving`: stopped; the surface and record are being staged.
 * - `refining`: fusing the recorded frames again at a finer voxel.
 */
export type HandheldPhase = 'idle' | 'starting' | 'scanning' | 'saving' | 'refining'

type Relay = Pick<SensorRelay, 'status' | 'fusion' | 'onReport' | 'record' | 'endRecording'>

/** Files of a session's recording; the preload's in the app. */
export type ReadRecording = (request: RecordingReadRequest) => Promise<Uint8Array<ArrayBuffer>[]>

/** The finished scan's surface: rebuilt from its recording, or the live one and why. */
export interface HandheldOutcome {
  /** Voxel edge the surface was rebuilt at, metres; null for the live surface. */
  voxel: number | null
  /** Frames fused again. */
  frames: number
  /** Why the live surface was kept, when it was. */
  note: string | null
}

/** A scan's take in its session, while it records. */
interface Take {
  sessionId: string
  folder: string
}

const readFromPreload: ReadRecording = (request) =>
  window.api.sensorRelay.readRecording(request) as Promise<Uint8Array<ArrayBuffer>[]>

export function useHandheldScan(relay: Relay, readRecording: ReadRecording = readFromPreload) {
  const capture = useCaptureStore()
  const phase = ref<HandheldPhase>('idle')
  const status = shallowRef<HandheldStatus | null>(null)
  const error = ref<string | null>(null)
  /** The last finished scan's totals. */
  const summary = shallowRef<HandheldSummary | null>(null)
  /** What the last finished scan's surface came from. */
  const outcome = shallowRef<HandheldOutcome | null>(null)
  /** Frames fused again so far, while refining. */
  const refineProgress = shallowRef<{ done: number; total: number } | null>(null)
  let take: Take | null = null
  /** Why frames are not being recorded, when they could not be. */
  let recordNote: string | null = null
  let skipRequested = false

  const unsubscribe = relay.onReport((report) => {
    if (report.type === 'handheld' && phase.value !== 'idle') status.value = report.status
  })
  if (getCurrentScope()) onScopeDispose(unsubscribe)

  /** Start a scan on the next depth frame. Resolves false (with `error` set) when it cannot. */
  async function begin(preset: ScanPreset): Promise<boolean> {
    if (phase.value !== 'idle') return false
    error.value = null
    summary.value = null
    outcome.value = null
    status.value = null
    if (relay.status.value !== 'streaming') {
      error.value = 'Start the depth camera first.'
      return false
    }
    phase.value = 'starting'
    take = null
    recordNote = null
    const sessionId = capture.sessionId
    if (sessionId) {
      await startRecording(sessionId)
      if (phase.value !== 'starting') {
        dropRecording()
        return false
      }
    }
    try {
      await relay.fusion.call('handheldBegin', { preset })
    } catch (cause) {
      // A cancel while starting has already gone back to idle: no error then.
      if (phase.value === 'starting') {
        error.value = messageOf(cause)
        phase.value = 'idle'
      }
      dropRecording()
      return false
    }
    if (phase.value !== 'starting') return false
    phase.value = 'scanning'
    return true
  }

  /** Record the frames from now into the scan's session. */
  async function startRecording(sessionId: string): Promise<void> {
    try {
      take = { sessionId, folder: await relay.record(sessionId) }
    } catch (cause) {
      recordNote = `The frames could not be recorded (${messageOf(cause)}), so the model is the live surface.`
    }
  }

  function dropRecording(): void {
    if (!take) return
    take = null
    void relay.endRecording().catch(() => undefined)
  }

  /**
   * Stop tracking and stage what was scanned: the record first, so the
   * surface is never staged without it. Resolves whether a surface was
   * staged; on failure `error` says why. Does nothing when not scanning.
   */
  async function finish(): Promise<boolean> {
    if (phase.value !== 'scanning') return false
    phase.value = 'saving'
    const recordedTake = take
    take = null
    let ended = false
    try {
      const scan = await relay.fusion.call('handheldStop', {})
      summary.value = handheldSummary(scan)
      const written = recordedTake ? await relay.endRecording().catch(() => null) : null
      const live = await relay.fusion.call('handheldMesh', {})
      if (live.indices.length === 0) {
        throw new Error(
          'Nothing was fused. Start with the subject in the middle of the view, 0.6 m away or ' +
            'more, and hold the depth camera still for a moment.',
        )
      }
      // The live volume goes before the rebuild allocates its own.
      ended = true
      await relay.fusion.call('handheldEnd', {}).catch(() => undefined)
      const refined = recordedTake
        ? await refine(scan, recordedTake)
        : { result: null, note: recordNote }
      const rebuilt =
        refined.result && refined.result.mesh.indices.length > 0 ? refined.result : null
      outcome.value = rebuilt
        ? { voxel: rebuilt.grid.voxelSize, frames: rebuilt.fused, note: null }
        : {
            voxel: null,
            frames: 0,
            note: refined.result
              ? 'The rebuild fused no surface, so the model is the live surface.'
              : refined.note,
          }
      const recording: HandheldRecording | undefined = recordedTake
        ? {
            folder: recordedTake.folder,
            frames: written?.frames ?? null,
            dropped: written?.dropped ?? null,
          }
        : undefined
      const rebuild: HandheldRebuild | undefined = rebuilt
        ? { grid: rebuilt.grid, truncation: rebuilt.truncation, frames: rebuilt.fused }
        : undefined
      await capture.stageDepthHandheld(json(depthHandheldRecord(scan, { recording, rebuild })))
      // Webcam colour is not in the recording; the rebuild takes the live surface's.
      await capture.stageFusedMesh(encodePly(rebuilt ? withColourFrom(rebuilt.mesh, live) : live))
      return true
    } catch (cause) {
      error.value = messageOf(cause)
      return false
    } finally {
      if (!ended) void relay.fusion.call('handheldEnd', {}).catch(() => undefined)
      refineProgress.value = null
      phase.value = 'idle'
    }
  }

  /**
   * Fuse the recorded frames again in a volume fitted to the subject. Null
   * keeps the live surface, with `outcome.note` saying why.
   */
  async function refine(
    scan: HandheldScanResult,
    recorded: Take,
  ): Promise<{ result: RebuildResult | null; note: string | null }> {
    phase.value = 'refining'
    skipRequested = false
    refineProgress.value = { done: 0, total: 0 }
    try {
      const result = await rebuildHandheld(scan, {
        read: (files) => readRecording({ ...recorded, files }),
        call: (method, params, transfer) => relay.fusion.call(method, params, transfer),
        progress: (done, total) => (refineProgress.value = { done, total }),
        stopped: () => skipRequested,
      })
      if (result || skipRequested) return { result, note: null }
      return {
        result: null,
        note: 'Too few frames were recorded to rebuild, so the model is the live surface.',
      }
    } catch (cause) {
      return {
        result: null,
        note: `The detailed rebuild failed (${messageOf(cause)}), so the model is the live surface.`,
      }
    }
  }

  /** Keep the live surface rather than wait for the rebuild. */
  function skipRefine(): void {
    if (phase.value === 'refining') skipRequested = true
  }

  /** Drop a scan without keeping it. */
  function cancel(): void {
    if (phase.value === 'idle' || phase.value === 'saving' || phase.value === 'refining') return
    phase.value = 'idle'
    dropRecording()
    void relay.fusion.call('handheldEnd', {}).catch(() => undefined)
  }

  return {
    phase,
    status,
    error,
    summary,
    outcome,
    refineProgress,
    begin,
    finish,
    skipRefine,
    cancel,
  }
}

export type HandheldScan = ReturnType<typeof useHandheldScan>

const KEY: InjectionKey<HandheldScan> = Symbol('handheld-scan')

export function provideHandheldScan(scan: HandheldScan): void {
  provide(KEY, scan)
}

export function injectHandheldScan(): HandheldScan {
  const scan = inject(KEY)
  if (!scan) throw new Error('injectHandheldScan needs a scan provided by App.vue')
  return scan
}

function json(value: object): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value))
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
