import { describe, expect, it } from 'vitest'
import { SensorHelper, type HelperLaunch } from './helper'
import type { WireMessage } from './wire'

/** A helper that is a short Node script, so these run real processes. */
function nodeLaunch(script: string): HelperLaunch {
  return {
    command: process.execPath,
    args: ['-e', script],
    cwd: process.cwd(),
    env: { ...process.env },
  }
}

function events(helper: SensorHelper) {
  const seen: string[] = []
  const messages: WireMessage[] = []
  helper.on('message', (message) => {
    messages.push(message)
    seen.push(`message:${message.kind}`)
  })
  helper.on('error', () => seen.push('error'))
  const exited = new Promise<number | null>((resolve) =>
    helper.on('exit', (code) => {
      seen.push('exit')
      resolve(code)
    }),
  )
  return { seen, messages, exited }
}

describe('SensorHelper', () => {
  it('tells the helper about the frames to come, one JSON line on its stdin', async () => {
    const helper = new SensorHelper(
      nodeLaunch(
        "process.stdin.once('data', (d) => process.exit(JSON.parse(String(d).split('\\n')[0]).degrees))",
      ),
    )
    const { exited } = events(helper)
    helper.tell({ degrees: 42 })
    expect(await exited).toBe(42)
    // Told after it is gone: nothing to write to, and no error.
    helper.tell({ degrees: 1 })
  })

  it('reports exit when the interpreter cannot be started', async () => {
    const helper = new SensorHelper({
      command: '/no/such/python',
      args: [],
      cwd: process.cwd(),
      env: {},
    })
    const { seen, exited } = events(helper)
    await exited
    expect(seen).toEqual(['error', 'exit'])
    // And stopping it afterwards returns at once instead of waiting for an exit.
    await helper.stop(50)
  })

  it('reads a FAIL message written just before the helper exits', async () => {
    // FAIL, a u32 length, then the JSON, as wire.py writes it; then exit 1.
    const script = `
      const body = Buffer.from(JSON.stringify({ message: 'No depth sensor is connected.' }))
      const head = Buffer.alloc(8); head.write('FAIL', 0, 'latin1'); head.writeUInt32LE(body.length, 4)
      process.stdout.write(Buffer.concat([head, body]), () => process.exit(1))
    `
    const helper = new SensorHelper(nodeLaunch(script))
    const { seen, messages, exited } = events(helper)
    expect(await exited).toBe(1)
    expect(seen).toEqual(['message:fail', 'exit'])
    expect(messages[0]).toEqual({ kind: 'fail', message: 'No depth sensor is connected.' })
  })

  it('stops a helper that ignores its stdin closing', async () => {
    const helper = new SensorHelper(nodeLaunch('setInterval(() => {}, 1000)'))
    const { exited } = events(helper)
    await helper.stop(100)
    expect(await exited).toBeNull()
  })
})
