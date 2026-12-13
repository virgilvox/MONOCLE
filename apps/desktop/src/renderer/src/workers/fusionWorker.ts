/**
 * The fusion worker: depth frames arrive here straight from the sensor relay
 * on a MessagePort, off the page's main thread, and are fused on this
 * worker's own GPU device (docs/FUSION-PLAN.md). This file only wires things
 * together and routes the page's calls:
 *
 * - `fusion/turntableHost.ts`: the depth camera on a turntable.
 * - `fusion/handheldHost.ts`: the depth camera held in the hand.
 * - `fusion/rebuildHost.ts`: a hand-held scan fused again from its recording.
 * - `fusion/engines.ts`: the GPU (or CPU) engines they drive.
 * - `fusion/previewCanvas.ts`: the page's canvas, which shows the live depth
 *   until a scan begins, then the surface fused so far.
 *
 * One scan at a time: beginning one while another kind is open fails.
 * Messages are in `fusion/protocol.ts`. Stream stats go to the page twice a
 * second while frames flow.
 */

import { paintDepth } from '../lib/depthPreview'
import { FrameStream } from '../lib/frameStream'
import type { DepthFrameMessage, FramePortMessage } from '../../../shared/sensorRelay'
import { colourDecoder } from './fusion/colourDecode'
import { ColourFeed } from './fusion/colourFeed'
import { depthDecoder } from './fusion/depthDecode'
import { handheldEngines, rebuildEngines, turntableEngines } from './fusion/engines'
import { WorkerGpu } from './fusion/gpuDevice'
import { HandheldHost } from './fusion/handheldHost'
import { PreviewCanvas } from './fusion/previewCanvas'
import {
  type FusionMethod,
  type FusionReport,
  type FusionRequest,
  isHandheldMethod,
  isRebuildMethod,
} from './fusion/protocol'
import { RebuildHost } from './fusion/rebuildHost'
import { TurntableHost } from './fusion/turntableHost'

const REPORT_MS = 500
/** The live depth is painted at most this often; the sensor sends 30 a second. */
const DEPTH_PAINT_MS = 100
const scope = self as unknown as DedicatedWorkerGlobalScope
let stream: FrameStream | null = null
let timer: ReturnType<typeof setInterval> | null = null
let lastDepthPaint = 0

const gpu = new WorkerGpu()
const canvas = new PreviewCanvas(gpu)
const turntable = new TurntableHost({ createEngine: turntableEngines(gpu, canvas) })
const decodeColour = colourDecoder()
const liveColour = new ColourFeed()
const handheld = new HandheldHost({
  createEngine: handheldEngines(gpu, canvas),
  report: (status) => post({ type: 'handheld', status }),
  decodeColour,
  liveColour,
})
const rebuild = new RebuildHost({
  createEngine: rebuildEngines(gpu),
  decodeDepth: depthDecoder(),
  decodeColour,
})
const hosts = [turntable, handheld] as const

function post(report: FusionReport, transfer: Transferable[] = []): void {
  scope.postMessage(report, transfer)
}

function report(): void {
  if (stream) post({ type: 'stats', stats: stream.stats(Date.now()) })
}

/** The live depth, a few times a second, while no scan's surface is on show. */
function paintLiveDepth(frame: DepthFrameMessage): void {
  const now = Date.now()
  if (!canvas.attached || now - lastDepthPaint < DEPTH_PAINT_MS) return
  if (hosts.some((host) => host.showsSurface)) return
  lastDepthPaint = now
  const pixels = new Uint8ClampedArray(frame.width * frame.height * 4)
  paintDepth(frame.depth, pixels)
  canvas.draw(pixels, frame.width, frame.height)
}

function attachPort(port: MessagePort): void {
  const current = new FrameStream()
  stream = current
  port.onmessage = (message: MessageEvent<FramePortMessage>) => {
    const data = message.data
    const frame = current.take(data, Date.now())
    if (data.type === 'meta') {
      for (const host of hosts) host.onMeta(data.meta)
    } else if (frame) {
      for (const host of hosts) host.onFrame(frame)
      paintLiveDepth(frame)
    } else if (data.type === 'end') {
      for (const host of hosts) host.onEnd()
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

/** Send a call to the host it belongs to. */
function route(method: FusionMethod, params: unknown): unknown {
  if (method === 'release') {
    for (const host of hosts) host.release()
    return null
  }
  if (isRebuildMethod(method)) {
    if (method === 'rebuildBegin' && (turntable.fusing || handheld.fusing)) {
      throw new Error('A scan is open. Finish it before rebuilding.')
    }
    return rebuild.call(method, params)
  }
  if (isHandheldMethod(method)) {
    if (method === 'handheldBegin' && (turntable.fusing || rebuild.open)) {
      throw new Error('A turntable scan or a rebuild is open. Finish it before scanning by hand.')
    }
    return handheld.call(method, params)
  }
  if (method === 'begin' && (handheld.fusing || rebuild.open)) {
    throw new Error('A hand-held scan or a rebuild is open. Finish it before a turntable scan.')
  }
  return turntable.call(method, params)
}

/** The buffers of a mesh result, moved to the page rather than copied. */
function transferables(value: unknown): Transferable[] {
  if (!value || typeof value !== 'object') return []
  const { positions, indices, colors } = value as Record<string, unknown>
  if (!(positions instanceof Float32Array && indices instanceof Uint32Array)) return []
  return colors instanceof Uint8Array
    ? [positions.buffer, indices.buffer, colors.buffer]
    : [positions.buffer, indices.buffer]
}

async function answer(id: number, method: FusionMethod, params: unknown): Promise<void> {
  try {
    const value = await route(method, params)
    post({ type: 'result', id, value }, transferables(value))
  } catch (cause) {
    post({ type: 'failed', id, message: cause instanceof Error ? cause.message : String(cause) })
  }
}

scope.onmessage = (event: MessageEvent<FusionRequest>) => {
  const message = event.data
  if (message?.type === 'port') attachPort(message.port)
  else if (message?.type === 'canvas') canvas.attach(message.canvas)
  else if (message?.type === 'colour') liveColour.setSource(message.readable)
  else if (message?.type === 'call') void answer(message.id, message.method, message.params)
}
