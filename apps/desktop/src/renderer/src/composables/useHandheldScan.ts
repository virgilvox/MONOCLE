/**
 * A hand-held depth scan from the page's side: begin it in the fusion
 * worker, follow its tracking status, and when the user finishes, stage the
 * record of every frame's pose and the fused surface in the capture session,
 * for the sidecar to finish (pipelines/given_mesh.py).
 *
 * This is markerless tracking: the scan session starts it only when the user
 * has turned that on (docs/FUSION-PLAN.md, section 2).
 *
 * App.vue creates one and provides it; the panels inject it.
 */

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
import {
  depthHandheldRecord,
  handheldSummary,
  type HandheldSummary,
} from '../lib/depth/handheldRecord'
import { useCaptureStore } from '../stores/capture'
import type { HandheldStatus } from '../workers/fusion/protocol'
import type { SensorRelay } from './useSensorRelay'

/**
 * - `idle`: no scan.
 * - `starting`: waiting for the worker to fuse the first frame.
 * - `scanning`: tracking and fusing.
 * - `saving`: stopped; the surface and record are being staged.
 */
export type HandheldPhase = 'idle' | 'starting' | 'scanning' | 'saving'

type Relay = Pick<SensorRelay, 'status' | 'fusion' | 'onReport'>

export function useHandheldScan(relay: Relay) {
  const capture = useCaptureStore()
  const phase = ref<HandheldPhase>('idle')
  const status = shallowRef<HandheldStatus | null>(null)
  const error = ref<string | null>(null)
  /** The last finished scan's totals. */
  const summary = shallowRef<HandheldSummary | null>(null)

  const unsubscribe = relay.onReport((report) => {
    if (report.type === 'handheld' && phase.value !== 'idle') status.value = report.status
  })
  if (getCurrentScope()) onScopeDispose(unsubscribe)

  /** Start a scan on the next depth frame. Resolves false (with `error` set) when it cannot. */
  async function begin(preset: ScanPreset): Promise<boolean> {
    if (phase.value !== 'idle') return false
    error.value = null
    summary.value = null
    status.value = null
    if (relay.status.value !== 'streaming') {
      error.value = 'Start the depth camera first.'
      return false
    }
    phase.value = 'starting'
    try {
      await relay.fusion.call('handheldBegin', { preset })
    } catch (cause) {
      // A cancel while starting has already gone back to idle: no error then.
      if (phase.value === 'starting') {
        error.value = messageOf(cause)
        phase.value = 'idle'
      }
      return false
    }
    if (phase.value !== 'starting') return false
    phase.value = 'scanning'
    return true
  }

  /**
   * Stop tracking and stage what was scanned: the record first, so the
   * surface is never staged without it. Resolves whether a surface was
   * staged; on failure `error` says why. Does nothing when not scanning.
   */
  async function finish(): Promise<boolean> {
    if (phase.value !== 'scanning') return false
    phase.value = 'saving'
    try {
      const scan = await relay.fusion.call('handheldStop', {})
      summary.value = handheldSummary(scan)
      const mesh = await relay.fusion.call('handheldMesh', {})
      if (mesh.indices.length === 0) {
        throw new Error(
          'Nothing was fused. Start with the subject in the middle of the view, 0.6 m away or ' +
            'more, and hold the depth camera still for a moment.',
        )
      }
      await capture.stageDepthHandheld(json(depthHandheldRecord(scan)))
      await capture.stageFusedMesh(encodePly(mesh))
      return true
    } catch (cause) {
      error.value = messageOf(cause)
      return false
    } finally {
      void relay.fusion.call('handheldEnd', {}).catch(() => undefined)
      phase.value = 'idle'
    }
  }

  /** Drop a scan without keeping it. */
  function cancel(): void {
    if (phase.value === 'idle' || phase.value === 'saving') return
    phase.value = 'idle'
    void relay.fusion.call('handheldEnd', {}).catch(() => undefined)
  }

  return { phase, status, error, summary, begin, finish, cancel }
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
