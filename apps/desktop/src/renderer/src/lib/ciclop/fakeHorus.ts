/**
 * A simulated Ciclop board for tests and for trying the app without one: it
 * answers like Horus firmware 0.2 and keeps the turntable angle and laser
 * states, recording every command it was sent.
 */
import type { LineTransport } from './board'
import { LineQueue } from './lineQueue'

export interface FakeHorusOptions {
  /** What the board prints on reset. */
  banner?: string
  /** Print the banner as soon as the port opens (an Arduino reboot). */
  bannerOnOpen?: boolean
  /** Commands answered with an error instead of "ok". */
  refuse?: string[]
  /** Commands answered with an ALARM line instead of "ok". */
  alarm?: string[]
  /** Commands never answered, as from a board that hung or lost power. */
  silent?: string[]
  /** Milliseconds before a command's answer, as a move answers once the
   * platform stops. */
  delayMs?: (line: string) => number
  /** A line printed before every answer (a status line, a banner after a
   * brown-out), which the driver must skip. */
  noise?: string | null
}

export class FakeHorus implements LineTransport {
  readonly sent: string[] = []
  angle = 0
  readonly lasers: [boolean, boolean] = [false, false]
  motor = false
  closed = false
  private readonly incoming = new LineQueue()
  private readonly options: Required<FakeHorusOptions>

  constructor(options: FakeHorusOptions = {}) {
    this.options = {
      banner: "Horus 0.2 ['$' for help]",
      bannerOnOpen: true,
      refuse: [],
      alarm: [],
      silent: [],
      delayMs: () => 0,
      noise: null,
      ...options,
    }
    if (this.options.bannerOnOpen) this.reply(`\r\n${this.options.banner}`)
  }

  async write(text: string): Promise<void> {
    if (this.closed) throw new Error('port closed')
    if (text === '\x18') {
      this.reply(`\r\n${this.options.banner}`)
      return
    }
    for (const raw of text.split('\n')) {
      const line = raw.trim()
      if (!line) continue
      this.sent.push(line)
      if (this.options.silent.includes(line)) continue
      const answer = this.options.noise
        ? `${this.options.noise}\r\n${this.execute(line)}`
        : this.execute(line)
      this.reply(answer, this.options.delayMs(line))
    }
  }

  readLine(timeoutMs: number): Promise<string | null> {
    return this.incoming.next(timeoutMs)
  }

  discard(): void {
    this.incoming.clear()
  }

  async close(): Promise<void> {
    this.closed = true
    this.incoming.close()
  }

  private reply(text: string, delayMs = 0): void {
    // Replies arrive on a later tick, as from a real port.
    setTimeout(() => this.incoming.push(`${text}\r\n`), delayMs)
  }

  private execute(line: string): string {
    if (this.options.refuse.includes(line)) return 'error:Unsupported command'
    if (this.options.alarm.includes(line)) return 'ALARM:Hard limit'
    let match: RegExpExecArray | null
    if ((match = /^G1X(-?[\d.]+)$/.exec(line))) this.angle = Number(match[1])
    else if (line === 'G50') this.angle = 0
    else if (line === 'M17') this.motor = true
    else if (line === 'M18') this.motor = false
    else if ((match = /^M7([01])T([12])$/.exec(line)))
      this.lasers[Number(match[2]) - 1] = match[1] === '1'
    else if (!/^(G1F[\d.]+|\$120=[\d.]+)$/.test(line)) return 'error:Unsupported command'
    return 'ok'
  }
}
