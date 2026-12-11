/**
 * A connected Ciclop board: the turntable and the two lasers. Commands go out
 * one at a time, each waiting for its "ok", over a LineTransport, so the same
 * code drives Web Serial in the app and a simulated firmware in the tests.
 */

import {
  checkBanner,
  classifyReply,
  command,
  LASERS,
  SOFT_RESET,
  SUPPORTED_FIRMWARE,
  type LaserIndex,
} from './protocol'

/** A line-based link to the board. */
export interface LineTransport {
  write(text: string): Promise<void>
  /** The next line received, or null after the timeout or once closed. */
  readLine(timeoutMs: number): Promise<string | null>
  /** Drop lines received but not read yet. */
  discard(): void
  close(): Promise<void>
}

export class BoardError extends Error {
  constructor(
    message: string,
    readonly kind: 'no-reply' | 'refused' | 'firmware' | 'closed',
  ) {
    super(message)
    this.name = 'BoardError'
  }
}

export interface BoardTiming {
  /** How long a board takes to answer a reset (it may also be rebooting). */
  bannerMs: number
  /** How long one command may take to answer, a move's dwell included. */
  replyMs: number
  /** Pause after turning the motor on, so the first step does not jerk. */
  motorSettleMs: number
}

export const DEFAULT_TIMING: BoardTiming = {
  bannerMs: 3000,
  // A full turn at the slowest sensible speed (10 deg/s) is 36 s.
  replyMs: 40000,
  motorSettleMs: 300,
}

export class CiclopBoard {
  /** Turntable angle in degrees since the last origin reset. */
  position = 0
  readonly lasers: [boolean, boolean] = [false, false]
  motorEnabled = false
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false

  private constructor(
    private readonly transport: LineTransport,
    readonly firmware: string,
    private readonly timing: BoardTiming,
  ) {}

  /**
   * Handshake: an Arduino reboots when its port opens and prints its banner;
   * if none comes, a soft reset asks for it again. Refuses anything that is
   * not Horus firmware 0.2.
   */
  static async connect(
    transport: LineTransport,
    timing: BoardTiming = DEFAULT_TIMING,
  ): Promise<CiclopBoard> {
    let banner = await findBanner(transport, timing.bannerMs)
    if (!banner) {
      transport.discard()
      await transport.write(SOFT_RESET)
      banner = await findBanner(transport, timing.bannerMs)
    }
    if (!banner) {
      throw new BoardError(
        'The board did not answer. Check that it is a Ciclop board with the Horus firmware, and that no other program has the port open.',
        'no-reply',
      )
    }
    const check = checkBanner(banner)
    if (check.kind === 'old') {
      throw new BoardError(
        `The board runs Horus firmware ${check.version}; this needs ${SUPPORTED_FIRMWARE}. Flash the current Horus firmware.`,
        'firmware',
      )
    }
    if (check.kind !== 'ok') {
      throw new BoardError(`Not a Horus board: it said "${banner}".`, 'firmware')
    }
    const board = new CiclopBoard(transport, check.version, timing)
    await board.resetOrigin()
    return board
  }

  /** Send one line and wait for its "ok". Lines go out strictly in order. */
  send(line: string, timeoutMs = this.timing.replyMs): Promise<void> {
    const run = async (): Promise<void> => {
      if (this.closed) throw new BoardError('The board is disconnected.', 'closed')
      this.transport.discard()
      await this.transport.write(`${line}\r\n`)
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const reply = await this.transport.readLine(Math.max(1, deadline - Date.now()))
        if (reply === null) {
          throw new BoardError(`The board did not answer "${line}".`, 'no-reply')
        }
        const kind = classifyReply(reply)
        if (kind === 'ok') return
        if (kind === 'error' || kind === 'alarm') {
          throw new BoardError(`The board refused "${line}": ${reply}`, 'refused')
        }
        // Anything else (a banner after a brown-out, a status line) is noise.
      }
    }
    const next = this.queue.then(run, run)
    // A failed command must not block the ones after it.
    this.queue = next.catch(() => undefined)
    return next
  }

  async setSpeed(degreesPerSecond: number): Promise<void> {
    await this.send(command.speed(degreesPerSecond))
  }

  async setAcceleration(degreesPerSecond2: number): Promise<void> {
    await this.send(command.acceleration(degreesPerSecond2))
  }

  async enableMotor(): Promise<void> {
    if (this.motorEnabled) return
    await this.send(command.motorOn())
    this.motorEnabled = true
    await sleep(this.timing.motorSettleMs)
  }

  async disableMotor(): Promise<void> {
    if (!this.motorEnabled) return
    await this.send(command.motorOff())
    this.motorEnabled = false
  }

  /** Call the current angle zero. */
  async resetOrigin(): Promise<void> {
    await this.send(command.resetOrigin())
    this.position = 0
  }

  /** Turn to an absolute angle and return once the platform has stopped. */
  async moveTo(degrees: number): Promise<void> {
    await this.enableMotor()
    // The firmware answers a move once the platform has stopped.
    await this.send(command.moveTo(degrees))
    this.position = degrees
  }

  async moveBy(degrees: number): Promise<void> {
    await this.moveTo(this.position + degrees)
  }

  async setLaser(laser: LaserIndex, on: boolean): Promise<void> {
    await this.send(on ? command.laserOn(laser) : command.laserOff(laser))
    this.lasers[laser] = on
  }

  async lasersOff(): Promise<void> {
    for (const laser of LASERS) await this.setLaser(laser, false)
  }

  /** Lasers off and motor off: the safe state to leave the scanner in. */
  async park(): Promise<void> {
    await this.lasersOff()
    await this.disableMotor()
  }

  /** Park, then close the link. Never throws: the port may already be gone. */
  async close(): Promise<void> {
    if (this.closed) return
    try {
      await this.park()
    } catch {
      // Unplugged boards cannot be parked.
    }
    this.closed = true
    await this.transport.close().catch(() => undefined)
  }
}

async function findBanner(transport: LineTransport, timeoutMs: number): Promise<string | null> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const left = deadline - Date.now()
    if (left <= 0) return null
    const line = await transport.readLine(left)
    if (line === null) return null
    if (checkBanner(line).kind !== 'unknown' || /grbl/i.test(line)) return line
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
