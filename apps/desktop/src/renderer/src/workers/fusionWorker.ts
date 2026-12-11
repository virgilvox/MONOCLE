/**
 * The fusion worker: depth frames arrive here straight from the sensor relay
 * on a MessagePort, off the page's main thread. For now it keeps the
 * stream's books (rate, gaps, latency) and reports them twice a second; the
 * WebGPU fusion engine moves in here next (docs/FUSION-PLAN.md, phase 3), on
 * this worker's own GPU device.
 *
 * Page to worker: { type: 'port', port } (transferred)
 * Worker to page: { type: 'stats', stats }
 */

import type { FramePortMessage } from '../../../shared/sensorRelay'
import { FrameStream } from '../lib/frameStream'

export type FusionWorkerRequest = { type: 'port'; port: MessagePort }
export type FusionWorkerReport = { type: 'stats'; stats: ReturnType<FrameStream['stats']> }

const REPORT_MS = 500
const scope = self as unknown as DedicatedWorkerGlobalScope
let stream: FrameStream | null = null
let timer: ReturnType<typeof setInterval> | null = null

function report(): void {
  if (stream)
    scope.postMessage({
      type: 'stats',
      stats: stream.stats(Date.now()),
    } satisfies FusionWorkerReport)
}

scope.onmessage = (event: MessageEvent<FusionWorkerRequest>) => {
  if (event.data?.type !== 'port') return
  const current = new FrameStream()
  stream = current
  const port = event.data.port
  port.onmessage = (message: MessageEvent<FramePortMessage>) => {
    current.take(message.data, Date.now())
    if (message.data.type === 'end') {
      report()
      port.close()
      // A newer stream may already have replaced this one; leave its timer.
      if (stream === current && timer !== null) {
        clearInterval(timer)
        timer = null
      }
    }
  }
  port.start()
  if (timer === null) timer = setInterval(report, REPORT_MS)
}
