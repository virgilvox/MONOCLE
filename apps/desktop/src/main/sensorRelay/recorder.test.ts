import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { DepthFrameMessage, SensorMeta } from '../../shared/sensorRelay'
import { DepthRecorder, MAX_QUEUE } from './recorder'

const meta: SensorMeta = {
  name: 'fake',
  uri: 'fake://',
  width: 4,
  height: 3,
  k: [
    [100, 0, 2],
    [0, 100, 1.5],
    [0, 0, 1],
  ],
}

function frame(index: number): DepthFrameMessage {
  return {
    index,
    deviceTimeUs: index * 33_333,
    hostTime: index / 30,
    width: 4,
    height: 3,
    depth: new Uint16Array(12).fill(500 + index),
  }
}

const dirs: string[] = []
async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'monocle-recorder-'))
  dirs.push(dir)
  return join(dir, 'recording')
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('DepthRecorder', () => {
  it('writes every frame and a closing manifest', async () => {
    const dir = await freshDir()
    const recorder = await DepthRecorder.create(dir, meta)
    for (let i = 0; i < 5; i++) recorder.write(frame(i), { degrees: i * 3 })
    const summary = await recorder.close()
    expect(summary).toMatchObject({ frames: 5, dropped: 0 })
    const lines = (await readFile(join(dir, 'frames.jsonl'), 'utf8')).trim().split('\n')
    expect(lines.map((l) => JSON.parse(l).degrees)).toEqual([0, 3, 6, 9, 12])
    const manifest = JSON.parse(await readFile(join(dir, 'recording.json'), 'utf8'))
    expect(manifest).toMatchObject({ frames: 5, dropped: 0 })
    expect(manifest.endedAt).not.toBeNull()
  })

  it('refuses a folder that already holds a recording', async () => {
    const dir = await freshDir()
    await (await DepthRecorder.create(dir, meta)).close()
    await expect(DepthRecorder.create(dir, meta)).rejects.toThrow()
  })

  it('drops and counts frames once the disk is a full queue behind', async () => {
    const dir = await freshDir()
    const recorder = await DepthRecorder.create(dir, meta)
    // Written in one go: the first starts draining, the next MAX_QUEUE wait,
    // and the rest find the queue full.
    for (let i = 0; i < MAX_QUEUE + 10; i++) recorder.write(frame(i))
    expect(recorder.droppedFrames).toBe(9)
    const summary = await recorder.close()
    expect(summary).toMatchObject({ frames: MAX_QUEUE + 1, dropped: 9 })
  })
})
