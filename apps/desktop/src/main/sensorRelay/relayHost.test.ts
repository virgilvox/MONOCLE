import { EventEmitter } from 'node:events'
import type { MessagePortMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { RelayEvent, RelayStats } from '../../shared/sensorRelay'
import type { RelayCommand, RelayReport } from './messages'
import { frameTags, sensorRelayRequest } from './params'
import { type RelayChild, SensorRelayHost } from './relayHost'

const stats: RelayStats = { received: 3, missed: 0, fps: 30, recorded: 3, recordPeakQueue: 1 }
const launch = { command: 'python', args: [], cwd: '.', env: {} }

class FakeChild extends EventEmitter {
  sent: { message: RelayCommand; transfer?: MessagePortMain[] }[] = []
  killed = false
  /** Answer stop with a stopped report, as the relay does. */
  answerStop = true
  /** Answer each record and endRecording command, as the relay does. */
  answer: (message: RelayCommand) => RelayReport | null = () => null
  postMessage(message: RelayCommand, transfer?: MessagePortMain[]): void {
    this.sent.push({ message, transfer })
    const reply = this.answer(message)
    if (reply) queueMicrotask(() => this.emit('message', reply))
    if (message.type === 'stop' && this.answerStop) {
      queueMicrotask(() => this.report({ kind: 'stopped', stats, recording: null }))
    }
  }
  kill(): boolean {
    this.killed = true
    queueMicrotask(() => this.emit('exit', 0))
    return true
  }
  report(event: RelayEvent): void {
    this.emit('message', { type: 'event', event } satisfies RelayReport)
  }
}

function setup() {
  const children: FakeChild[] = []
  const awake = { held: 0, taken: 0 }
  const host = new SensorRelayHost(
    '/out/main/relay.js',
    {
      fork: () => {
        const child = new FakeChild()
        children.push(child)
        return child as unknown as RelayChild
      },
      keepAwake: () => {
        awake.held++
        awake.taken++
        return () => awake.held--
      },
      channel: () => ({
        port1: 'relay-end' as unknown as MessagePortMain,
        port2: 'renderer-end' as unknown as MessagePortMain,
      }),
    },
    'sensor:port',
  )
  const target = { postMessage: vi.fn() }
  const events: RelayEvent[] = []
  host.on('event', (e) => events.push(e))
  return { host, children, target, events, awake }
}

describe('sensor relay host', () => {
  it('gives the relay one end of the channel and the renderer the other', async () => {
    const { host, children, target } = setup()
    await host.start(launch, target, '/tmp/session/frames/recording')
    expect(target.postMessage).toHaveBeenCalledWith('sensor:port', null, ['renderer-end'])
    expect(children[0]!.sent[0]).toEqual({
      message: { type: 'start', launch, recordDir: '/tmp/session/frames/recording' },
      transfer: ['relay-end'],
    })
    expect(host.active).toBe(true)
  })

  it('passes events on, and stopping waits for the relay to report', async () => {
    const env = setup()
    const { host, children, target, events } = env
    await host.start(launch, target)
    children[0]!.report({ kind: 'stats', stats })
    host.setTags({ degrees: 30 })
    expect(children[0]!.sent[1]!.message).toEqual({ type: 'tags', tags: { degrees: 30 } })
    const result = await host.stop()
    expect(result).toEqual({ stats, recording: null })
    expect(env.awake.held).toBe(0)
    expect(events.map((e) => e.kind)).toEqual(['stats', 'stopped'])
    expect(children[0]!.killed).toBe(true)
    expect(host.active).toBe(false)
    expect(await host.stop()).toBeNull()
  })

  it('stops the running stream before starting another', async () => {
    const { host, children, target, awake } = setup()
    await host.start(launch, target)
    await host.start(launch, target)
    expect(awake).toEqual({ held: 1, taken: 2 })
    expect(children[0]!.sent.map((s) => s.message.type)).toEqual(['start', 'stop'])
    expect(children[0]!.killed).toBe(true)
    expect(children).toHaveLength(2)
    expect(host.active).toBe(true)
  })

  it('reports a relay that exits without stopping', async () => {
    const { host, children, target, events, awake } = setup()
    await host.start(launch, target)
    children[0]!.emit('exit', 1)
    expect(events).toEqual([
      { kind: 'error', message: 'The depth sensor relay stopped unexpectedly.' },
      {
        kind: 'stopped',
        stats: { received: 0, missed: 0, fps: 0, recorded: 0, recordPeakQueue: 0 },
        recording: null,
      },
    ])
    expect(host.active).toBe(false)
    expect(awake.held).toBe(0)
  })

  it('reports the last numbers it saw when the relay crashes mid-stream', async () => {
    const { host, children, target, events } = setup()
    await host.start(launch, target)
    children[0]!.report({ kind: 'stats', stats })
    children[0]!.emit('exit', 1)
    expect(events.at(-1)).toEqual({ kind: 'stopped', stats, recording: null })
  })

  it('never leaves a relay running when starts overlap', async () => {
    const { host, children, target, awake } = setup()
    const started = await Promise.all([
      host.start(launch, target),
      host.start(launch, target),
      host.start(launch, target),
    ])
    // The later start overtakes the queued ones, which never fork a relay.
    expect(started).toEqual([false, false, true])
    expect(children).toHaveLength(1)
    expect(awake.held).toBe(1)
    await host.stop()
    expect(children.every((c) => c.killed)).toBe(true)
    expect(awake.held).toBe(0)
  })

  it('does not start after a stop that came while the sensor was being freed', async () => {
    const { host, children, target, awake } = setup()
    let free: () => void = () => {}
    const freeing = new Promise<void>((resolve) => (free = resolve))
    const starting = host.start(launch, target, undefined, () => freeing)
    const stopping = host.stop()
    free()
    expect(await starting).toBe(false)
    expect(await stopping).toBeNull()
    expect(children).toHaveLength(0)
    expect(host.active).toBe(false)
    expect(awake.taken).toBe(0)
  })

  it('does not start when freeing the sensor fails', async () => {
    const { host, children, target } = setup()
    await expect(
      host.start(launch, target, undefined, () => Promise.reject(new Error('still held'))),
    ).rejects.toThrow('still held')
    expect(children).toHaveLength(0)
    // The queue carries on.
    expect(await host.start(launch, target)).toBe(true)
  })

  it('tells the page once when a relay that is being stopped crashes', async () => {
    const { host, children, target, events } = setup()
    await host.start(launch, target)
    children[0]!.answerStop = false
    const stopping = host.stop()
    children[0]!.emit('exit', 1)
    await stopping
    expect(events.filter((e) => e.kind === 'stopped')).toHaveLength(1)
  })

  it('asks the relay to record and to stop recording, and waits for its answers', async () => {
    const { host, children, target } = setup()
    await expect(host.record('/tmp/s/frames/recording')).rejects.toThrow(/not streaming/)
    expect(await host.endRecording()).toBeNull()
    await host.start(launch, target)
    const child = children[0]!
    const summary = {
      dir: '/tmp/s/frames/recording',
      frames: 40,
      startedAt: 'a',
      endedAt: 'b',
      dropped: 0,
    }
    child.answer = (message) =>
      message.type === 'record'
        ? message.dir.endsWith('taken')
          ? { type: 'reply', id: message.id, error: 'A recording is already running.' }
          : { type: 'reply', id: message.id, value: null }
        : message.type === 'endRecording'
          ? { type: 'reply', id: message.id, value: summary }
          : null
    await host.record('/tmp/s/frames/recording')
    await expect(host.record('/tmp/s/frames/taken')).rejects.toThrow(/already running/)
    expect(await host.endRecording()).toEqual(summary)
    expect(child.sent.map((s) => s.message.type)).toEqual([
      'start',
      'record',
      'record',
      'endRecording',
    ])
  })

  it('settles questions the relay never answered when it stops', async () => {
    const { host, children, target } = setup()
    await host.start(launch, target)
    const recording = host.record('/tmp/s/frames/recording')
    const ending = host.endRecording()
    children[0]!.emit('exit', 1)
    await expect(recording).rejects.toThrow(/stopped/)
    expect(await ending).toBeNull()
  })

  it('kills a relay that does not answer stop', async () => {
    vi.useFakeTimers()
    try {
      const { host, children, target, events } = setup()
      await host.start(launch, target)
      children[0]!.answerStop = false
      const stopping = host.stop()
      await vi.advanceTimersByTimeAsync(9000)
      expect(await stopping).toBeNull()
      expect(children[0]!.killed).toBe(true)
      // The relay never said it stopped, so the host says so for it.
      expect(events.filter((e) => e.kind === 'stopped')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('sensor relay requests', () => {
  it('accepts a source, a uri and a session id', () => {
    expect(sensorRelayRequest({ sensor: 'fake' })).toEqual({ sensor: 'fake' })
    expect(
      sensorRelayRequest({ sensor: 'openni2', uri: '2bc5/0403@0/11', sessionId: 's1' }),
    ).toEqual({
      sensor: 'openni2',
      uri: '2bc5/0403@0/11',
      sessionId: 's1',
    })
    expect(sensorRelayRequest({ sensor: 'fake', recordDir: '/etc' })).toEqual({ sensor: 'fake' })
    expect(sensorRelayRequest({ sensor: 'fake', scene: 'turntable' })).toEqual({
      sensor: 'fake',
      scene: 'turntable',
    })
  })

  it('rejects anything else', () => {
    expect(() => sensorRelayRequest(null)).toThrow()
    expect(() => sensorRelayRequest({ sensor: 'kinect' })).toThrow(/sensor must be/)
    expect(() => sensorRelayRequest({ sensor: 'fake', sessionId: 5 })).toThrow(/session id/)
    expect(() => sensorRelayRequest({ sensor: 'fake', sessionId: '' })).toThrow(/session id/)
    expect(() => sensorRelayRequest({ sensor: 'openni2', scene: 'turntable' })).toThrow(/scene/)
    expect(() => sensorRelayRequest({ sensor: 'fake', scene: 'orbit' })).toThrow(/scene/)
  })

  it('checks frame tags', () => {
    expect(frameTags({ degrees: 42.5 })).toEqual({ degrees: 42.5 })
    expect(frameTags({})).toEqual({})
    expect(frameTags({ degrees: 1, extra: 'x' })).toEqual({ degrees: 1 })
    expect(() => frameTags({ degrees: Number.NaN })).toThrow()
    expect(() => frameTags('30')).toThrow()
  })
})

describe('helper launch', () => {
  it('plays a recording in place of the simulated scene, when given one', async () => {
    const { helperLaunch } = await import('./helper')
    const python = { path: '/venv/bin/python', source: 'venv' } as const
    const replay = helperLaunch(
      python,
      '/repo/sidecar',
      { sensor: 'fake', scene: 'turntable', replayDir: '/data/teddy' },
      process.env,
    )
    expect(replay.args.slice(-4)).toEqual(['--sensor', 'replay', '--dir', '/data/teddy'])
    // A real sensor is never replaced.
    const real = helperLaunch(
      python,
      '/repo/sidecar',
      { sensor: 'openni2', uri: 'astra', replayDir: '/data/teddy' },
      process.env,
    )
    expect(real.args.slice(-4)).toEqual(['--sensor', 'openni2', '--uri', 'astra'])
  })

  it('is a plain object that survives structured clone', async () => {
    const { helperLaunch } = await import('./helper')
    const launch = helperLaunch(
      { path: '/venv/bin/python', source: 'venv' },
      '/repo/sidecar',
      { sensor: 'fake' },
      process.env,
    )
    expect(launch.args).toEqual(['-m', 'monocle_sidecar.sensors.serve', '--sensor', 'fake'])
    expect(() => structuredClone(launch)).not.toThrow()
    expect(Object.getPrototypeOf(launch.env)).toBe(Object.prototype)
  })
})
