/**
 * The Ciclop board over Web Serial. TypeScript's DOM library has no Web Serial
 * types yet, so the small part used here is declared below.
 */

import type { LineTransport } from './board'
import { LineQueue } from './lineQueue'
import { BAUD_RATE } from './protocol'

interface SerialPortLike {
  open(options: { baudRate: number; bufferSize?: number }): Promise<void>
  close(): Promise<void>
  readonly readable: ReadableStream<Uint8Array> | null
  readonly writable: WritableStream<Uint8Array> | null
  addEventListener(type: 'disconnect', listener: () => void): void
  removeEventListener(type: 'disconnect', listener: () => void): void
}

interface SerialLike {
  requestPort(options?: object): Promise<SerialPortLike>
}

function serialApi(): SerialLike | null {
  const nav = navigator as Navigator & { serial?: SerialLike }
  return nav.serial ?? null
}

export function hasWebSerial(): boolean {
  return serialApi() !== null
}

/**
 * Ask for the board's port. The main process answers the request: the one
 * likely board, or the user's pick when it asks. Rejects with a NotFoundError
 * DOMException when nothing was chosen.
 */
export async function requestBoardPort(): Promise<SerialPortLike> {
  const serial = serialApi()
  if (!serial) throw new Error('This build has no Web Serial support.')
  return serial.requestPort()
}

/** True for the error requestPort gives when no port was picked. */
export function isNoPortChosen(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotFoundError'
}

export class WebSerialTransport implements LineTransport {
  private readonly lines = new LineQueue()
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null
  private readonly encoder = new TextEncoder()
  private reading: Promise<void> = Promise.resolve()
  private closed = false
  private readonly onDisconnect = (): void => {
    this.closed = true
    this.lines.close()
    this.disconnected?.()
  }

  private constructor(
    private readonly port: SerialPortLike,
    /** Called once if the cable is pulled while connected. */
    private readonly disconnected?: () => void,
  ) {}

  static async open(port: SerialPortLike, disconnected?: () => void): Promise<WebSerialTransport> {
    await port.open({ baudRate: BAUD_RATE })
    const transport = new WebSerialTransport(port, disconnected)
    transport.start()
    return transport
  }

  private start(): void {
    const readable = this.port.readable
    const writable = this.port.writable
    if (!readable || !writable) throw new Error('The serial port opened without streams.')
    this.reader = readable.getReader()
    this.writer = writable.getWriter()
    this.port.addEventListener('disconnect', this.onDisconnect)
    const decoder = new TextDecoder()
    const reader = this.reader
    this.reading = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          if (value) this.lines.push(decoder.decode(value, { stream: true }))
        }
      } catch {
        // A read error means the port went away; close() reports it.
      } finally {
        this.lines.close()
      }
    })()
  }

  async write(text: string): Promise<void> {
    if (this.closed || !this.writer) throw new Error('The serial port is closed.')
    await this.writer.write(this.encoder.encode(text))
  }

  readLine(timeoutMs: number): Promise<string | null> {
    if (this.closed) return Promise.resolve(null)
    return this.lines.next(timeoutMs)
  }

  discard(): void {
    this.lines.clear()
  }

  async close(): Promise<void> {
    this.closed = true
    this.port.removeEventListener('disconnect', this.onDisconnect)
    // Release the stream locks before closing, or close() rejects.
    await this.reader?.cancel().catch(() => undefined)
    await this.reading
    this.reader?.releaseLock()
    await this.writer?.close().catch(() => undefined)
    this.writer?.releaseLock()
    await this.port.close().catch(() => undefined)
  }
}
