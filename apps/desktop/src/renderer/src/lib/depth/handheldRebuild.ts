/**
 * Rebuilding a finished hand-held scan from its recording, the page's side:
 * which recorded files hold the frames the scan fused, the volume to fuse
 * them in again, and the loop that reads them in batches and hands them to
 * the fusion worker (workers/fusion/rebuildHost.ts).
 *
 * Only frames the live scan fused are fused again, at the poses tracking
 * gave them. A frame tracking had just found again after losing the camera
 * can sit far from the truth until it settles, and the live scan kept those
 * out; so does this.
 *
 * Pure apart from the ports it is given, so it is tested without files or a GPU.
 */

import { type GridSpec, lookAtPoints, type MeshData, rebuildVolume } from '@monoclejs/fusion'
import type {
  FusionMethods,
  HandheldScanResult,
  RebuildFrame,
  RebuildMethod,
  RebuildSetup,
} from '../../workers/fusion/protocol'

/** A recorded frame's files, relative to its recording's folder. */
export interface RecordedFrame {
  file: string
  color?: string
}

/** A frame to fuse again: its files and its pose. */
export interface PlannedFrame {
  depth: string
  colour?: string
  /** Camera to scan frame, column-major 4x4, metres. */
  pose: number[]
}

export interface RebuildPorts {
  /** Files of the scan's recording, in the order asked. */
  read(files: string[]): Promise<Uint8Array<ArrayBuffer>[]>
  call<M extends RebuildMethod>(
    method: M,
    params: FusionMethods[M]['params'],
    transfer?: Transferable[],
  ): Promise<FusionMethods[M]['result']>
  progress?(done: number, total: number): void
  /** Checked between batches: true gives up the rebuild. */
  stopped?(): boolean
}

export interface RebuildResult {
  mesh: MeshData
  grid: GridSpec
  truncation: number
  /** Frames fused again, of those planned. */
  fused: number
  planned: number
}

/** Frames per read and per call: 32 files, about 10 MB at VGA. */
export const REBUILD_BATCH = 16

/** Fewer frames than this in the recording and the live surface stands. */
export const MIN_REBUILD_FRAMES = 10

/** frames.jsonl as a map from the sensor's frame number to the frame's files. */
export function recordingIndex(text: string): Map<number, RecordedFrame> {
  const index = new Map<number, RecordedFrame>()
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let record: unknown
    try {
      record = JSON.parse(line)
    } catch {
      // A line cut off by a crash; the rest still count.
      continue
    }
    const { index: number, file, color } = record as Record<string, unknown>
    if (typeof number !== 'number' || typeof file !== 'string') continue
    index.set(number, { file, ...(typeof color === 'string' ? { color } : {}) })
  }
  return index
}

/** The frames the scan fused that the recording holds, in scan order. */
export function rebuildPlan(
  frames: HandheldScanResult['frames'],
  recorded: Map<number, RecordedFrame>,
): PlannedFrame[] {
  const plan: PlannedFrame[] = []
  for (const frame of frames) {
    const files = recorded.get(frame.frame)
    if (!frame.fused || !frame.pose || !files) continue
    plan.push({
      depth: files.file,
      ...(files.color ? { colour: files.color } : {}),
      pose: frame.pose,
    })
  }
  return plan
}

/** The rebuild's volume: fitted to where the scan looked, as fine as the budget allows. */
export function rebuildSetup(scan: HandheldScanResult, colour: boolean): RebuildSetup {
  const { grid, truncation } = rebuildVolume({
    preset: scan.preset,
    live: scan.grid,
    lookAt: lookAtPoints(scan.frames),
  })
  return { grid, camera: scan.camera, depth: scan.depth, truncation, colour }
}

/**
 * Fuse the scan again from its recording and mesh it. Resolves null when
 * there is too little recorded to beat the live surface, or when `stopped`
 * says to give up.
 */
export async function rebuildHandheld(
  scan: HandheldScanResult,
  ports: RebuildPorts,
): Promise<RebuildResult | null> {
  const [index] = await ports.read(['frames.jsonl'])
  const plan = rebuildPlan(scan.frames, recordingIndex(new TextDecoder().decode(index)))
  if (plan.length < MIN_REBUILD_FRAMES) return null
  const setup = rebuildSetup(
    scan,
    plan.some((frame) => frame.colour !== undefined),
  )
  await ports.call('rebuildBegin', setup)
  try {
    const fused = await fuseAll(plan, ports)
    if (fused === null) return null
    const mesh = await ports.call('rebuildMesh', {})
    return { mesh, grid: setup.grid, truncation: setup.truncation, fused, planned: plan.length }
  } finally {
    await ports.call('rebuildEnd', {}).catch(() => undefined)
  }
}

/** Read and fuse the plan batch by batch, reading the next while this one fuses. */
async function fuseAll(plan: PlannedFrame[], ports: RebuildPorts): Promise<number | null> {
  const batches: PlannedFrame[][] = []
  for (let at = 0; at < plan.length; at += REBUILD_BATCH) {
    batches.push(plan.slice(at, at + REBUILD_BATCH))
  }
  let fused = 0
  let done = 0
  let reading: Promise<RebuildFrame[]> | null = readBatch(batches[0]!, ports)
  for (let b = 0; b < batches.length; b++) {
    const frames = await reading!
    reading = b + 1 < batches.length ? readBatch(batches[b + 1]!, ports) : null
    if (ports.stopped?.()) {
      // Settle the read in flight so its failure goes nowhere.
      void reading?.catch(() => undefined)
      return null
    }
    const result = await ports.call('rebuildFrames', { frames }, transferList(frames))
    fused += result.fused
    done += frames.length
    ports.progress?.(done, plan.length)
  }
  return fused
}

async function readBatch(batch: PlannedFrame[], ports: RebuildPorts): Promise<RebuildFrame[]> {
  const files = batch.flatMap((frame) =>
    frame.colour ? [frame.depth, frame.colour] : [frame.depth],
  )
  const bytes = await ports.read(files)
  let at = 0
  return batch.map((frame) => {
    const depth = bytes[at++]!
    if (!frame.colour) return { depth, pose: frame.pose }
    const data = bytes[at++]!
    const type = frame.colour.endsWith('.png') ? 'image/png' : 'image/jpeg'
    return { depth, colour: { type, data }, pose: frame.pose }
  })
}

/** Each buffer once: the worker takes them rather than copying. */
function transferList(frames: RebuildFrame[]): Transferable[] {
  const buffers = new Set<ArrayBuffer>()
  for (const frame of frames) {
    buffers.add(frame.depth.buffer)
    if (frame.colour) buffers.add(frame.colour.data.buffer)
  }
  return [...buffers]
}
