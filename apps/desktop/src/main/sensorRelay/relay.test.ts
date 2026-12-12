import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolvePython } from '../python'
import { helperLaunch, type SensorHelper } from './helper'
import { decodePng16 } from './png16'
import type { FrameRecord } from './recorder'
import { type RelayEvent, SensorRelay } from './relay'
import type { DepthFrameMessage, WireMessage } from './wire'

const meta = {
  name: 'Test',
  uri: 'test://',
  width: 8,
  height: 6,
  k: [
    [5, 0, 4],
    [0, 5, 3],
    [0, 0, 1],
  ],
}
const launch = { command: 'unused', args: [], cwd: '.', env: {} }

/** A helper that emits what the test tells it to. */
class ScriptedHelper extends EventEmitter {
  log = ''
  stopped = false
  /** What the relay told the helper on its stdin. */
  told: Record<string, unknown>[] = []
  async stop(): Promise<void> {
    this.stopped = true
  }
  tell(command: Record<string, unknown>): void {
    this.told.push(command)
  }
  send(message: WireMessage): void {
    this.emit('message', message)
  }
}

function frame(index: number): DepthFrameMessage {
  const depth = Uint16Array.from({ length: 48 }, (_, i) => 700 + index + i)
  return {
    index,
    deviceTimeUs: index * 33_333,
    hostTime: 1000 + index / 30,
    width: 8,
    height: 6,
    depth,
  }
}

const dirs: string[] = []
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'monocle-relay-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function readRecording(
  dir: string,
): Promise<{ manifest: Record<string, unknown>; records: FrameRecord[] }> {
  const manifest = JSON.parse(await readFile(join(dir, 'recording.json'), 'utf8'))
  const text = await readFile(join(dir, 'frames.jsonl'), 'utf8')
  const records = text.trim()
    ? text
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : []
  return { manifest, records }
}

describe('sensor relay', () => {
  it('forwards frames, counts the ones the sensor skipped, and records them all', async () => {
    const dir = await tempDir()
    const helper = new ScriptedHelper()
    const events: RelayEvent[] = []
    const sunk: DepthFrameMessage[] = []
    const relay = new SensorRelay({
      launch,
      recordDir: dir,
      sink: (f) => sunk.push(f),
      onEvent: (e) => events.push(e),
      createHelper: () => helper as unknown as SensorHelper,
      statsIntervalMs: 60_000,
    })
    relay.start()
    helper.send({ kind: 'meta', meta })
    helper.send({ kind: 'frame', frame: frame(0) })
    relay.setTags({ degrees: 15 })
    helper.send({ kind: 'frame', frame: frame(1) })
    helper.send({ kind: 'frame', frame: frame(4) })
    await relay.stop()

    expect(helper.stopped).toBe(true)
    // The angle goes to the helper too: the simulated turntable follows it.
    expect(helper.told).toEqual([{ degrees: 15 }])
    expect(sunk.map((f) => f.index)).toEqual([0, 1, 4])
    const stopped = events.find((e) => e.kind === 'stopped')
    if (stopped?.kind !== 'stopped') throw new Error('no stopped event')
    expect(stopped.stats).toMatchObject({ received: 3, missed: 2, recorded: 3 })
    expect(stopped.recording?.frames).toBe(3)

    const { manifest, records } = await readRecording(dir)
    expect(manifest).toMatchObject({ format: 'monocle-depth-recording', frames: 3, sensor: meta })
    expect(records.map((r) => [r.file, r.index, r.degrees])).toEqual([
      ['depth/000000.png', 0, undefined],
      ['depth/000001.png', 1, 15],
      ['depth/000002.png', 4, 15],
    ])
    const png = decodePng16(await readFile(join(dir, records[2]!.file)))
    expect(Array.from(png.data)).toEqual(Array.from(frame(4).depth))
  })

  it('gives a frame the colour sent just before it, and records both', async () => {
    const dir = await tempDir()
    const helper = new ScriptedHelper()
    const sunk: DepthFrameMessage[] = []
    const relay = new SensorRelay({
      launch,
      recordDir: dir,
      // Taking the colour's bytes, as a transfer would, must not touch the recording.
      sink: (f) => {
        sunk.push({ ...f, ...(f.colour ? { colour: { ...f.colour } } : {}) })
        f.colour?.data.fill(0)
      },
      onEvent: () => {},
      createHelper: () => helper as unknown as SensorHelper,
    })
    const jpeg = () => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 7, 7])
    const colour = { type: 'image/jpeg' as const, width: 8, height: 6, data: jpeg() }
    relay.start()
    helper.send({ kind: 'meta', meta })
    helper.send({ kind: 'colour', index: 0, colour })
    helper.send({ kind: 'frame', frame: frame(0) })
    // A colour for another frame is not this one's.
    helper.send({ kind: 'colour', index: 9, colour: { ...colour, data: jpeg() } })
    helper.send({ kind: 'frame', frame: frame(1) })
    await relay.stop()

    expect(sunk.map((f) => f.colour?.type ?? null)).toEqual(['image/jpeg', null])
    const { records } = await readRecording(dir)
    expect(records.map((r) => r.color)).toEqual(['color/000000.jpg', undefined])
    expect(Array.from(await readFile(join(dir, 'color/000000.jpg')))).toEqual(Array.from(jpeg()))
  })

  it('records a copy, so a sink that takes the buffer cannot corrupt the recording', async () => {
    const dir = await tempDir()
    const helper = new ScriptedHelper()
    const relay = new SensorRelay({
      launch,
      recordDir: dir,
      // A transfer detaches the buffer; zeroing it has the same effect on the original.
      sink: (f) => f.depth.fill(0),
      onEvent: () => {},
      createHelper: () => helper as unknown as SensorHelper,
    })
    relay.start()
    helper.send({ kind: 'meta', meta })
    helper.send({ kind: 'frame', frame: frame(2) })
    await relay.stop()
    const { records } = await readRecording(dir)
    const png = decodePng16(await readFile(join(dir, records[0]!.file)))
    expect(Array.from(png.data)).toEqual(Array.from(frame(2).depth))
  })

  it('records only between startRecording and stopRecording, while the stream goes on', async () => {
    const root = await tempDir()
    const helper = new ScriptedHelper()
    const sunk: number[] = []
    const events: RelayEvent[] = []
    const relay = new SensorRelay({
      launch,
      sink: (f) => sunk.push(f.index),
      onEvent: (e) => events.push(e),
      createHelper: () => helper as unknown as SensorHelper,
    })
    relay.start()
    helper.send({ kind: 'meta', meta })
    helper.send({ kind: 'frame', frame: frame(0) })
    await relay.startRecording(join(root, 'take'))
    helper.send({ kind: 'frame', frame: frame(1) })
    helper.send({ kind: 'frame', frame: frame(2) })
    await expect(relay.startRecording(join(root, 'other'))).rejects.toThrow(/already running/)
    const summary = await relay.stopRecording()
    helper.send({ kind: 'frame', frame: frame(3) })

    expect(summary).toMatchObject({ dir: join(root, 'take'), frames: 2, dropped: 0 })
    const { manifest, records } = await readRecording(join(root, 'take'))
    expect(manifest.endedAt).not.toBeNull()
    expect(records.map((r) => r.index)).toEqual([1, 2])
    expect(sunk).toEqual([0, 1, 2, 3])
    expect(await relay.stopRecording()).toBeNull()

    // A second take in the same stream.
    await relay.startRecording(join(root, 'take-2'))
    helper.send({ kind: 'frame', frame: frame(4) })
    await relay.stop()
    const stopped = events.find((e) => e.kind === 'stopped')
    if (stopped?.kind !== 'stopped') throw new Error('no stopped event')
    expect(stopped.recording).toMatchObject({ dir: join(root, 'take-2'), frames: 1 })
    expect((await readRecording(join(root, 'take-2'))).records.map((r) => r.index)).toEqual([4])
  })

  it('starts a recording asked for before the meta once the sensor says what it is', async () => {
    const dir = join(await tempDir(), 'take')
    const helper = new ScriptedHelper()
    const relay = new SensorRelay({
      launch,
      sink: () => {},
      onEvent: () => {},
      createHelper: () => helper as unknown as SensorHelper,
    })
    relay.start()
    await relay.startRecording(dir)
    helper.send({ kind: 'meta', meta })
    helper.send({ kind: 'frame', frame: frame(0) })
    const summary = await relay.stopRecording()
    expect(summary?.frames).toBe(1)
    expect((await readRecording(dir)).manifest).toMatchObject({ sensor: meta })
  })

  it('refuses a folder that already holds a recording, and records into the next', async () => {
    const root = await tempDir()
    const helper = new ScriptedHelper()
    const errors: string[] = []
    const relay = new SensorRelay({
      launch,
      sink: () => {},
      onEvent: (e) => (e.kind === 'error' ? errors.push(e.message) : undefined),
      createHelper: () => helper as unknown as SensorHelper,
    })
    relay.start()
    helper.send({ kind: 'meta', meta })
    await relay.startRecording(join(root, 'take'))
    await relay.stopRecording()
    await expect(relay.startRecording(join(root, 'take'))).rejects.toThrow(/Could not start/)
    expect(errors[0]).toMatch(/Could not start recording/)
    // The failed attempt does not count as running.
    await relay.startRecording(join(root, 'take-2'))
    expect((await relay.stopRecording())?.dir).toBe(join(root, 'take-2'))
    await relay.stop()
  })

  it('reports the helper failing and dying, then stops once', async () => {
    const helper = new ScriptedHelper()
    helper.log = 'Traceback...\nRuntimeError: No depth sensor is connected.\n'
    const events: RelayEvent[] = []
    const relay = new SensorRelay({
      launch,
      sink: () => {},
      onEvent: (e) => events.push(e),
      createHelper: () => helper as unknown as SensorHelper,
    })
    relay.start()
    helper.send({ kind: 'fail', message: 'No depth sensor is connected.' })
    helper.emit('exit', 1)
    await relay.stop()
    expect(events.map((e) => e.kind)).toEqual(['error', 'error', 'stopped'])
    expect(events[1]).toMatchObject({
      kind: 'error',
      message: 'The depth sensor stopped (exit 1): RuntimeError: No depth sensor is connected.',
    })
  })
})

// The real helper with the simulated sensor, when the sidecar's Python is set up.
const sidecarDir = resolve(__dirname, '../../../../../sidecar')
const python = resolvePython({ sidecarDir, isPackaged: false })
const hasPython =
  spawnSync(python.path, ['-c', 'import numpy, monocle_sidecar.sensors.serve'], { cwd: sidecarDir })
    .status === 0

describe.skipIf(!hasPython)('sensor relay with the simulated sensor', () => {
  // Whether it keeps the sensor's full rate depends on the machine's load, so
  // that is the soak's job (scripts/relay-soak.mjs); this checks correctness.
  it('passes on and records every frame the sensor delivers, bit for bit', async () => {
    const dir = await tempDir()
    const events: RelayEvent[] = []
    const sunk = new Map<number, Uint16Array>()
    const relay = new SensorRelay({
      launch: helperLaunch(python, sidecarDir, { sensor: 'fake' }, process.env),
      recordDir: dir,
      sink: (f) => sunk.set(f.index, f.depth),
      onEvent: (e) => events.push(e),
      statsIntervalMs: 500,
    })
    relay.start()
    const started = Date.now()
    while (sunk.size < 45 && Date.now() - started < 20_000)
      await new Promise((r) => setTimeout(r, 50))
    await relay.stop()

    const metaEvent = events.find((e) => e.kind === 'meta')
    expect(metaEvent).toMatchObject({ kind: 'meta', meta: { width: 640, height: 480 } })
    expect(events.filter((e) => e.kind === 'error')).toEqual([])
    const stopped = events.find((e) => e.kind === 'stopped')
    if (stopped?.kind !== 'stopped') throw new Error('no stopped event')
    expect(stopped.stats.received).toBeGreaterThanOrEqual(45)
    expect(stopped.recording?.frames).toBe(stopped.stats.received)

    const { records } = await readRecording(dir)
    expect(records.length).toBe(stopped.stats.received)
    // Frames the sensor skipped show as gaps in its numbering, and only there.
    const indices = records.map((r) => r.index)
    const gaps = indices.slice(1).reduce((sum, index, i) => sum + index - indices[i]! - 1, 0)
    expect(indices.every((index, i) => i === 0 || index > indices[i - 1]!)).toBe(true)
    expect(stopped.stats.missed).toBe(gaps)
    expect(sunk.size).toBe(stopped.stats.received)
    for (const record of records.filter((_, i) => i % 9 === 0)) {
      const png = decodePng16(await readFile(join(dir, record.file)))
      const sent = sunk.get(record.index)
      expect(sent).toBeDefined()
      expect(Buffer.from(png.data.buffer).equals(Buffer.from(sent!.buffer))).toBe(true)
    }
  }, 40_000)
})

describe.skipIf(!hasPython)('the simulated turntable', () => {
  it('turns its object to the angle the relay passes on', async () => {
    const frames: DepthFrameMessage[] = []
    const relay = new SensorRelay({
      launch: helperLaunch(python, sidecarDir, { sensor: 'fake', scene: 'turntable' }, process.env),
      sink: (f) => frames.push(f),
      onEvent: () => {},
      statsIntervalMs: 60_000,
    })
    relay.start()
    const waitFor = async (count: number) => {
      const started = Date.now()
      while (frames.length < count && Date.now() - started < 20_000)
        await new Promise((r) => setTimeout(r, 20))
    }
    relay.setTags({ degrees: 0 })
    await waitFor(10)
    const atZero = frames[frames.length - 1]!.depth
    relay.setTags({ degrees: 90 })
    const seen = frames.length
    await waitFor(seen + 10)
    const atNinety = frames[frames.length - 1]!.depth
    await relay.stop()

    // The object's face toward the camera changed: many pixels moved by
    // centimetres, far beyond the sensor's noise.
    let moved = 0
    for (let i = 0; i < atZero.length; i++) {
      if (atZero[i]! > 0 && atNinety[i]! > 0 && Math.abs(atZero[i]! - atNinety[i]!) > 15) moved++
    }
    expect(moved).toBeGreaterThan(2000)
  }, 40_000)
})
