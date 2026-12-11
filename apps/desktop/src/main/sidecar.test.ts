import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A controllable fake child so the supervisor's restart logic can be tested
// without spawning a real interpreter. spawn() hands out the queued children in
// order; the health handshake never completes, which drives the failure path.
const hoisted = vi.hoisted(() => {
  const queue: unknown[] = []
  return { queue }
})

vi.mock('node:child_process', () => ({
  spawn: () => hoisted.queue.shift(),
}))

import { encodeMessage, MessageDecoder, PROTOCOL_VERSION } from '@monoclejs/protocol'
import { SidecarSupervisor, childTransport } from './sidecar'

class FakeChild extends EventEmitter {
  exitCode: number | null = null
  signalCode: string | null = null
  kill = vi.fn(() => true)
  stdin = Object.assign(new EventEmitter(), {
    write: vi.fn(),
    destroyed: false,
    writable: true,
  })
  stdout = new EventEmitter()
  stderr = new EventEmitter()
}

describe('SidecarSupervisor restart races', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    hoisted.queue.length = 0
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('does not let a deliberately-killed child tear down its replacement', async () => {
    const child1 = new FakeChild()
    const child2 = new FakeChild()
    hoisted.queue.push(child1, child2)

    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    const statuses: string[] = []
    supervisor.on('status', (s) => statuses.push(s as string))

    // launch 1: spawns child1, then awaits a health handshake that never lands.
    void supervisor.start()
    // child1 fails to start, so it is killed and a restart is scheduled.
    child1.emit('error', new Error('boom'))
    expect(statuses).toContain('error')
    expect(child1.kill).toHaveBeenCalled()

    // The scheduled restart fires and spawns child2 (the healthy replacement).
    await vi.advanceTimersByTimeAsync(600)
    expect(hoisted.queue.length).toBe(0)

    const child2KillsBefore = child2.kill.mock.calls.length
    const statusCountBefore = statuses.length

    // The already-killed child1 now exits late. Its lifecycle listeners were
    // detached on kill, so this must not disturb child2 or flap the status.
    child1.emit('exit', 1)

    expect(child2.kill.mock.calls.length).toBe(child2KillsBefore)
    expect(statuses.length).toBe(statusCountBefore)
  })

  it('keeps a single pending restart timer across repeated failures', async () => {
    const children = [new FakeChild(), new FakeChild(), new FakeChild()]
    hoisted.queue.push(...children)

    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    void supervisor.start()

    // Two failures back to back must not stack two timers that both spawn.
    children[0]!.emit('error', new Error('first'))
    children[0]!.emit('exit', 1) // the stale exit is now inert, so no extra schedule

    const queueBefore = hoisted.queue.length
    await vi.advanceTimersByTimeAsync(600)
    // Exactly one relaunch consumed exactly one queued child.
    expect(hoisted.queue.length).toBe(queueBefore - 1)
  })
})

describe('childTransport', () => {
  it('turns a stdin EPIPE into a log line instead of an uncaught error', () => {
    const child = new FakeChild()
    const logged: string[] = []
    childTransport(child as never, (message) => logged.push(message))
    expect(() => child.stdin.emit('error', new Error('write EPIPE'))).not.toThrow()
    expect(logged).toEqual(['sidecar stdin: write EPIPE'])
  })

  it('refuses a write once the pipe is no longer writable', () => {
    const child = new FakeChild()
    const transport = childTransport(child as never, () => {})
    child.stdin.writable = false
    expect(() => transport.send(new Uint8Array([1]))).toThrow(/closed/)
    expect(child.stdin.write).not.toHaveBeenCalled()
  })

  it('rejects a request at once when the pipe is dead, instead of hanging', async () => {
    const { RpcClient } = await import('@monoclejs/protocol')
    const child = new FakeChild()
    const transport = childTransport(child as never, () => {})
    const client = new RpcClient(transport)
    child.stdin.destroyed = true
    await expect(client.request('health')).rejects.toThrow(/closed/)
  })
})

describe('SidecarSupervisor jobs', () => {
  /** A ready supervisor whose client records requests and cancel notes. */
  function readySupervisor() {
    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    const requests: { method: string; params: { jobId?: string } }[] = []
    const pending: { reject: (e: unknown) => void; resolve: (v: unknown) => void }[] = []
    const notes: unknown[] = []
    const client = {
      request: (method: string, params: { jobId?: string }) => {
        requests.push({ method, params })
        return new Promise((resolve, reject) => pending.push({ resolve, reject }))
      },
      notify: (_method: string, params: unknown) => notes.push(params),
    }
    Object.assign(supervisor as object, { client, status: 'ready' })
    return { supervisor, requests, pending, notes }
  }

  it('names each job and cancels only the kinds asked for', async () => {
    const { supervisor, requests, pending, notes } = readySupervisor()
    const live = supervisor.liveReconstruct({ framesDir: 'f', outputDir: 'o' })
    const job = supervisor.prepareMedia({ source: 's', framesDir: 'f' })
    const [liveId, importId] = requests.map((r) => r.params.jobId)
    expect(liveId).toMatch(/^live-/)
    expect(importId).toMatch(/^import-/)

    await supervisor.cancel(['live'])
    expect(notes).toEqual([{ jobId: liveId }])

    pending[0]!.resolve({ cancelled: true })
    pending[1]!.resolve({ frameCount: 3 })
    await Promise.all([live, job])
    // Finished jobs are forgotten, so a later cancel sends nothing.
    await supervisor.cancel(['live', 'import'])
    expect(notes).toHaveLength(1)
  })

  it('waits for cancelled jobs of a kind to end', async () => {
    const { supervisor, pending } = readySupervisor()
    expect(await supervisor.settled(['depth'], 10)).toBe(true)
    const stream = supervisor.depthStream({ sensor: 'fake' })
    void supervisor.liveReconstruct({ framesDir: 'f', outputDir: 'o' })
    let done = false
    const waiting = supervisor.settled(['depth'], 5000).then((ended) => {
      done = true
      return ended
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(done).toBe(false)
    // The stream ending (even by an error) is what it waits for; the live job is another kind.
    pending[0]!.reject(new Error('cancelled'))
    await stream.catch(() => undefined)
    expect(await waiting).toBe(true)
    // A job that never ends runs out the clock.
    void supervisor.depthStream({ sensor: 'fake' })
    expect(await supervisor.settled(['depth'], 20)).toBe(false)
  })

  it('drops a mesh update from a live job that has ended', async () => {
    const { supervisor, requests, pending } = readySupervisor()
    const shown: unknown[] = []
    supervisor.on('meshUpdate', (note) => shown.push(note))
    const first = supervisor.liveReconstruct({ framesDir: 'f', outputDir: 'o' })
    const firstId = requests[0]!.params.jobId!
    pending[0]!.resolve({ cancelled: true })
    await first
    void supervisor.liveReconstruct({ framesDir: 'f', outputDir: 'o' })
    const secondId = requests[1]!.params.jobId!

    const note = { meshPath: 'm', vertexCount: 3, triangleCount: 1, frameCount: 25 }
    supervisor.handleMeshUpdate({ ...note, jobId: firstId })
    supervisor.handleMeshUpdate({ ...note, jobId: secondId, frameCount: 1 })
    supervisor.handleMeshUpdate(note) // an untagged note from an older sidecar still shows
    expect(shown).toEqual([{ ...note, jobId: secondId, frameCount: 1 }, note])
  })

  it('drops a depth preview from a stream that has ended', async () => {
    const { supervisor, requests, pending } = readySupervisor()
    const shown: unknown[] = []
    supervisor.on('depthPreview', (note) => shown.push(note))
    const first = supervisor.depthStream({ sensor: 'fake' })
    const firstId = requests[0]!.params.jobId!
    expect(firstId).toMatch(/^depth-/)
    pending[0]!.resolve({ previews: 3 })
    await first
    void supervisor.depthStream({ sensor: 'fake' })
    const secondId = requests[1]!.params.jobId!
    const sensor = { name: 'Fake', uri: 'fake://depth', width: 640, height: 480, k: [] }
    supervisor.handleDepthPreview({ jobId: firstId, sensor })
    supervisor.handleDepthPreview({ jobId: secondId, sensor })
    expect(shown).toEqual([{ jobId: secondId, sensor }])
  })

  it('remembers a cancel that lands before the job starts', async () => {
    const { supervisor } = readySupervisor()
    const liveStopped = supervisor.watchCancel('live')
    const importStopped = supervisor.watchCancel('import')
    await supervisor.cancel(['live'])
    expect(liveStopped()).toBe(true)
    expect(importStopped()).toBe(false)
    // A watch taken after the cancel starts clean.
    expect(supervisor.watchCancel('live')()).toBe(false)
  })

  it('rethrows a typed sidecar failure with its kind in the message', async () => {
    const { RpcError } = await import('@monoclejs/protocol')
    const { supervisor, pending } = readySupervisor()
    const run = supervisor.reconstruct({ framesDir: 'f', backend: 'b', outputDir: 'o' })
    pending[0]!.reject(new RpcError('no frames found in f', -32000, { kind: 'no-frames' }))
    await expect(run).rejects.toThrow('[no-frames] no frames found in f')
  })
})

describe('SidecarSupervisor failed starts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    hoisted.queue.length = 0
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('counts a child that exits during the handshake as one failed start', async () => {
    const child1 = new FakeChild()
    const child2 = new FakeChild()
    const child3 = new FakeChild()
    hoisted.queue.push(child1, child2, child3)
    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    void supervisor.start()
    // The child dies before answering health; its pipes close too.
    child1.emit('exit', 1)
    child1.emit('close', 1)
    await vi.advanceTimersByTimeAsync(0)
    expect((supervisor as unknown as { restartAttempts: number }).restartAttempts).toBe(1)
    // One restart: one more child spawned, not two.
    await vi.advanceTimersByTimeAsync(600)
    expect(hoisted.queue).toEqual([child3])
  })
})

describe('SidecarSupervisor.restartWhenIdle', () => {
  it('waits for running jobs to end before restarting', async () => {
    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    const restart = vi.spyOn(supervisor, 'restart').mockResolvedValue()
    const jobs = (supervisor as unknown as { jobs: Map<string, Set<string>> }).jobs
    jobs.set('reconstruct', new Set(['reconstruct-1']))
    await supervisor.restartWhenIdle()
    expect(restart).not.toHaveBeenCalled()

    // The job ends through runJob, which restarts once nothing is left.
    jobs.get('reconstruct')!.clear()
    const runJob = (
      supervisor as unknown as {
        runJob: (kind: string, start: (id: string) => Promise<number>) => Promise<number>
      }
    ).runJob.bind(supervisor)
    await runJob('import', async () => 1)
    expect(restart).toHaveBeenCalledTimes(1)
  })

  it('restarts at once when idle', async () => {
    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    const restart = vi.spyOn(supervisor, 'restart').mockResolvedValue()
    await supervisor.restartWhenIdle()
    expect(restart).toHaveBeenCalledTimes(1)
  })
})

/** A child that answers the health handshake with the given protocol version. */
function answeringChild(protocolVersion: number): FakeChild {
  const child = new FakeChild()
  const decoder = new MessageDecoder()
  child.stdin.write = vi.fn((data: Uint8Array) => {
    for (const message of decoder.push(data)) {
      if (!('id' in message) || message.id === null) continue
      const reply = encodeMessage({
        jsonrpc: '2.0',
        id: message.id,
        result: { protocolVersion, torchDevice: 'cpu' },
      })
      queueMicrotask(() => child.stdout.emit('data', Buffer.from(reply)))
    }
    return true
  })
  return child
}

describe('SidecarSupervisor handshake', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    hoisted.queue.length = 0
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('is ready once the engine answers health with the same protocol', async () => {
    hoisted.queue.push(answeringChild(PROTOCOL_VERSION))
    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    await supervisor.start()
    expect(supervisor.getStatus()).toBe('ready')
    expect(supervisor.getDevice()).toBe('cpu')
  })

  it('refuses an engine that speaks another protocol, and retries', async () => {
    const stale = answeringChild(PROTOCOL_VERSION - 1)
    hoisted.queue.push(stale, answeringChild(PROTOCOL_VERSION))
    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    const logs: string[] = []
    supervisor.on('log', (note) => logs.push((note as { message: string }).message))
    await supervisor.start()
    expect(supervisor.getStatus()).toBe('error')
    expect(stale.kill).toHaveBeenCalled()
    expect(logs.some((line) => line.includes('does not match app protocol'))).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    expect(supervisor.getStatus()).toBe('ready')
  })

  it('fails a start whose health never answers', async () => {
    const silent = new FakeChild()
    hoisted.queue.push(silent)
    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    void supervisor.start()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(supervisor.getStatus()).toBe('error')
    expect(silent.kill).toHaveBeenCalled()
  })

  it('gives up after repeated failed starts instead of looping', async () => {
    const children = Array.from({ length: 6 }, () => new FakeChild())
    hoisted.queue.push(...children)
    const supervisor = new SidecarSupervisor('/tmp/sidecar', 'python')
    void supervisor.start()
    // Fail whichever child is the current one, until no new one is spawned.
    for (let round = 0; round < 6; round++) {
      const current = children[children.length - hoisted.queue.length - 1]!
      if (current.listenerCount('error') > 0) current.emit('error', new Error('no python'))
      await vi.advanceTimersByTimeAsync(20_000)
    }
    // The first start and three retries; the rest are never spawned.
    expect(hoisted.queue.length).toBe(2)
    expect(supervisor.getStatus()).toBe('error')
  })
})
