/**
 * Entry point of the relay's utility process (built to out/main/relay.js).
 * A thin adapter: commands from main drive a `SensorRelay`, frames go to the
 * port main handed over, and events go back to main.
 *
 * The relay runs in its own process so parsing 30 frames a second, encoding
 * PNGs and writing them never competes with the main process's event loop,
 * and a crash here cannot take the window down.
 */

import type { MessagePortMain } from 'electron'
import type { FramePortMessage, RecordingSummary } from '../../shared/sensorRelay'
import type { RelayCommand, RelayReport } from './messages'
import { SensorRelay } from './relay'

const parent = process.parentPort
let relay: SensorRelay | null = null
let frames: MessagePortMain | null = null

const reply = (id: number, answer: Promise<RecordingSummary | null | void>): void => {
  answer.then(
    (value) =>
      parent.postMessage({ type: 'reply', id, value: value ?? null } satisfies RelayReport),
    (error: unknown) =>
      parent.postMessage({
        type: 'reply',
        id,
        error: error instanceof Error ? error.message : String(error),
      } satisfies RelayReport),
  )
}

const send = (port: MessagePortMain | null, message: FramePortMessage): void => {
  try {
    port?.postMessage(message)
  } catch {
    // The renderer went away; main stops the relay when it notices.
  }
}

parent.on('message', (event) => {
  const command = event.data as RelayCommand
  if (command.type === 'start' && !relay) {
    frames = event.ports[0] ?? null
    frames?.start()
    relay = new SensorRelay({
      launch: command.launch,
      recordDir: command.recordDir,
      // Structured clone copies the frame (about 1 ms at 640x480);
      // MessagePortMain cannot transfer an ArrayBuffer.
      sink: (frame) => send(frames, { type: 'frame', frame }),
      onEvent: (relayEvent) => {
        if (relayEvent.kind === 'meta') send(frames, { type: 'meta', meta: relayEvent.meta })
        if (relayEvent.kind === 'stopped') {
          send(frames, { type: 'end' })
          frames?.close()
        }
        parent.postMessage({ type: 'event', event: relayEvent } satisfies RelayReport)
      },
    })
    relay.start()
  } else if (command.type === 'tags') {
    relay?.setTags(command.tags)
  } else if (command.type === 'record') {
    reply(
      command.id,
      relay
        ? relay.startRecording(command.dir)
        : Promise.reject(new Error('The depth camera is not streaming.')),
    )
  } else if (command.type === 'endRecording') {
    reply(command.id, relay?.stopRecording() ?? Promise.resolve(null))
  } else if (command.type === 'stop') {
    void (relay?.stop() ?? Promise.resolve())
  }
})
