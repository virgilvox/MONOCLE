import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RecordingSummary, RelayEvent, RelayStats } from '../../../shared/sensorRelay'
import { SENSOR_PORT_MESSAGE } from '../../../shared/sensorRelay'
import { useSensorRelay, type WorkerLike } from './useSensorRelay'

const stats: RelayStats = { received: 30, missed: 0, fps: 30, recorded: 30, recordPeakQueue: 2 }
const meta = { name: 'Simulated', uri: 'fake://depth', width: 640, height: 480, k: [] }

function install() {
  let emit: ((event: RelayEvent) => void) | null = null
  const target = new EventTarget()
  const api = {
    sensorRelay: {
      start: vi.fn(() => Promise.resolve()),
      stop: vi.fn(() => Promise.resolve({ stats, recording: null })),
      setTags: vi.fn(() => Promise.resolve()),
      record: vi.fn((_sessionId: string) => Promise.resolve('recording-2')),
      endRecording: vi.fn((): Promise<RecordingSummary | null> => Promise.resolve(null)),
      onEvent: vi.fn((fn: (event: RelayEvent) => void) => {
        emit = fn
        return () => {
          emit = null
        }
      }),
    },
  }
  const win = Object.assign(target, { api })
  vi.stubGlobal('window', win)
  const worker: WorkerLike & { posted: unknown[] } = {
    posted: [],
    onmessage: null,
    postMessage(message) {
      this.posted.push(message)
    },
    terminate: vi.fn(),
  }
  return {
    api,
    win,
    worker,
    emit: (event: RelayEvent) => emit?.(event),
    hasListener: () => emit !== null,
    /** The preload posting the frames port to the page. */
    postPort: (source: unknown = win) => {
      const port = { name: 'port' }
      const event = new Event('message') as Event & {
        data: unknown
        source: unknown
        ports: unknown[]
      }
      Object.assign(event, { data: { type: SENSOR_PORT_MESSAGE }, source, ports: [port] })
      target.dispatchEvent(event)
      return port
    },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('useSensorRelay', () => {
  it('starts the relay, hands the frames port to the worker, and follows events', async () => {
    const env = install()
    const relay = useSensorRelay(() => env.worker)
    await relay.start({ sensor: 'fake', sessionId: 's1' })
    expect(env.api.sensorRelay.start).toHaveBeenCalledWith({ sensor: 'fake', sessionId: 's1' })
    expect(relay.status.value).toBe('starting')

    const port = env.postPort()
    expect(env.worker.posted).toEqual([{ type: 'port', port }])

    env.emit({ kind: 'meta', meta })
    expect(relay.status.value).toBe('streaming')
    expect(relay.meta.value).toEqual(meta)
    env.emit({ kind: 'stats', stats })
    expect(relay.relayStats.value).toEqual(stats)

    env.worker.onmessage?.({ data: { type: 'stats', stats: { received: 29 } } } as MessageEvent)
    expect(relay.workerStats.value).toEqual({ received: 29 })
  })

  it('ignores window messages that are not the relay port from this page', async () => {
    const env = install()
    useSensorRelay(() => env.worker)
    env.postPort({})
    expect(env.worker.posted).toEqual([])
  })

  it('stops, keeping the final numbers, and reports errors in plain words', async () => {
    const env = install()
    const relay = useSensorRelay(() => env.worker)
    await relay.start({ sensor: 'openni2' })
    env.emit({ kind: 'error', message: '[device] No depth sensor is connected' })
    expect(relay.error.value).toMatch(/depth sensor/i)
    await relay.stop()
    expect(env.api.sensorRelay.stop).toHaveBeenCalled()
    expect(relay.status.value).toBe('idle')
    expect(relay.relayStats.value).toEqual(stats)
  })

  it('records a take into a session and ends it, the stream going on', async () => {
    const env = install()
    const relay = useSensorRelay(() => env.worker)
    await relay.start({ sensor: 'fake' })
    env.emit({ kind: 'meta', meta })
    expect(await relay.record('/tmp/s')).toBe('recording-2')
    expect(env.api.sensorRelay.record).toHaveBeenCalledWith('/tmp/s')
    const summary = {
      dir: '/tmp/s/frames/recording-2',
      frames: 9,
      startedAt: 'a',
      endedAt: 'b',
      dropped: 0,
    }
    env.api.sensorRelay.endRecording.mockResolvedValueOnce(summary)
    expect(await relay.endRecording()).toEqual(summary)
    expect(relay.status.value).toBe('streaming')
  })

  it("ends a take the stream's stop already closed with the summary the stop reported", async () => {
    const env = install()
    const relay = useSensorRelay(() => env.worker)
    await relay.start({ sensor: 'fake' })
    env.emit({ kind: 'meta', meta })
    const summary = {
      dir: '/tmp/s/frames/recording',
      frames: 30,
      startedAt: 'a',
      endedAt: 'b',
      dropped: 0,
    }
    env.emit({ kind: 'stopped', stats, recording: summary })
    expect(await relay.endRecording()).toEqual(summary)
  })

  it('goes back to idle when the relay will not start', async () => {
    const env = install()
    env.api.sensorRelay.start.mockRejectedValueOnce(new Error('relay failed to start'))
    const relay = useSensorRelay(() => env.worker)
    await relay.start({ sensor: 'fake' })
    expect(relay.status.value).toBe('idle')
    expect(relay.error.value).toBeTruthy()
  })

  it("passes the worker's unprompted reports to listeners, and answers to calls", async () => {
    const env = install()
    const relay = useSensorRelay(() => env.worker)
    const heard: unknown[] = []
    const stop = relay.onReport((report) => heard.push(report))
    const answer = relay.fusion.call('release', {})
    const status = { state: 'tracking', fused: 3 }
    env.worker.onmessage?.({ data: { type: 'handheld', status } } as MessageEvent)
    env.worker.onmessage?.({ data: { type: 'result', id: 1, value: null } } as MessageEvent)
    await expect(answer).resolves.toBeNull()
    expect(heard).toEqual([{ type: 'handheld', status }])

    stop()
    env.worker.onmessage?.({ data: { type: 'handheld', status } } as MessageEvent)
    expect(heard).toHaveLength(1)
  })

  it('lets go of everything on dispose', async () => {
    const env = install()
    const relay = useSensorRelay(() => env.worker)
    await relay.start({ sensor: 'fake' })
    env.postPort()
    relay.dispose()
    expect(env.hasListener()).toBe(false)
    expect(env.worker.terminate).toHaveBeenCalled()
    expect(env.api.sensorRelay.stop).toHaveBeenCalled()
  })
})
