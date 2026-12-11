/**
 * The Ciclop board's serial protocol: the Horus firmware (a GRBL fork by bq)
 * at 115200 baud, one G-code line in, "ok" or "error:..." out. Command
 * meanings, from the Horus driver (horus/engine/driver/board.py, GPL; this is
 * an independent implementation):
 *
 *   G1 F<deg/s>   turntable speed        $120=<deg/s2>  acceleration
 *   G1 X<deg>     move to an angle       G50            this angle is zero
 *   M17 / M18     motor on / off         M71 T<n> / M70 T<n>  laser n on / off
 *
 * Nothing else is implemented: the firmware refuses every other G word,
 * G4 included (horus-fw gcode.c). Unlike stock GRBL, its "ok" for a move
 * comes after the platform has stopped: every line ends in laser_run(),
 * which first waits for the motion buffer to empty (laser_control.c).
 */

export const BAUD_RATE = 115200
/** Ctrl-X: GRBL's soft reset; the firmware answers with its banner. */
export const SOFT_RESET = '\x18'
export const LASERS = [0, 1] as const
export type LaserIndex = (typeof LASERS)[number]

/** The firmware version this protocol was written against. */
export const SUPPORTED_FIRMWARE = '0.2'

export type BannerCheck =
  { kind: 'ok'; version: string } | { kind: 'old'; version: string } | { kind: 'unknown' }

/** Read the line a board prints on reset: "Horus 0.2 ['$' for help]". */
export function checkBanner(line: string): BannerCheck {
  const match = /Horus\s+(\d+\.\d+)/.exec(line)
  if (!match) return { kind: 'unknown' }
  const version = match[1]!
  return version === SUPPORTED_FIRMWARE ? { kind: 'ok', version } : { kind: 'old', version }
}

export type Reply = 'ok' | 'error' | 'alarm' | 'other'

export function classifyReply(line: string): Reply {
  if (line === 'ok') return 'ok'
  if (line.startsWith('error')) return 'error'
  if (line.startsWith('ALARM')) return 'alarm'
  return 'other'
}

/** A number as the firmware reads it: fixed decimals, no exponent. */
function num(value: number, digits = 3): string {
  if (!Number.isFinite(value)) throw new Error(`not a number: ${value}`)
  return Number(value.toFixed(digits)).toString()
}

export const command = {
  speed: (degPerSecond: number) => `G1F${num(degPerSecond, 1)}`,
  acceleration: (degPerSecond2: number) => `$120=${num(degPerSecond2, 1)}`,
  motorOn: () => 'M17',
  motorOff: () => 'M18',
  resetOrigin: () => 'G50',
  moveTo: (degrees: number) => `G1X${num(degrees)}`,
  laserOn: (laser: LaserIndex) => `M71T${laser + 1}`,
  laserOff: (laser: LaserIndex) => `M70T${laser + 1}`,
}
