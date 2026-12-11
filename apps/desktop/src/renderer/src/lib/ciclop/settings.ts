/**
 * The Ciclop settings MONOCLE remembers: how the camera is mounted, how a
 * scan steps, which lasers it uses, the printed pattern, and the scanner's
 * calibration. Read back field by field like lib/settingsCodec, so a damaged
 * save costs only the damaged field.
 */

import type { CiclopCalibration } from '@monoclejs/protocol'
import { isRotation, type Rotation } from '../frameRotation'
import {
  DEFAULT_LASER_STEP,
  DEFAULT_VIEWS,
  LASER_STEPS,
  VIEW_CHOICES,
  type LaserStepDegrees,
  type ViewCount,
} from './sequence'

export const CICLOP_SETTINGS_VERSION = 1
export const CICLOP_SETTINGS_KEY = 'monocle.ciclop'

export type LaserChoice = 'both' | 'left' | 'right'
export const LASER_CHOICES: readonly LaserChoice[] = ['both', 'left', 'right']

export interface PatternSettings {
  columns: number
  rows: number
  /** Square size, mm. */
  square: number
  /** Height of the bottom inner-corner row above the platform, mm. */
  originHeight: number
}

export interface CiclopSettings {
  /** The camera is mounted on its side on a Ciclop: Horus turns it 90. */
  rotation: Rotation
  views: ViewCount
  laserStep: LaserStepDegrees
  lasers: LaserChoice
  pattern: PatternSettings
  calibration: CiclopCalibration | null
  /** When the calibration was made, ISO 8601. */
  calibratedAt: string | null
  /** The camera rotation the calibration was made at (null: not recorded).
   * The calibration's camera and platform are in that image's frame. */
  calibrationRotation: Rotation | null
}

export const DEFAULT_PATTERN: PatternSettings = {
  columns: 11,
  rows: 6,
  square: 13,
  originHeight: 0,
}

export const DEFAULT_CICLOP_SETTINGS: CiclopSettings = {
  rotation: 90,
  views: DEFAULT_VIEWS,
  laserStep: DEFAULT_LASER_STEP,
  lasers: 'both',
  pattern: DEFAULT_PATTERN,
  calibration: null,
  calibratedAt: null,
  calibrationRotation: null,
}

/**
 * What is wrong with the pattern's numbers for a calibration, or null. The
 * bottom corners' height has no usable default: left at 0, the platform lands
 * that far too high and every scan loses its base (Horus refuses 0 too).
 */
export function patternProblem(pattern: PatternSettings): string | null {
  const count = (v: number) => Number.isInteger(v) && v >= 3 && v <= 30
  if (!count(pattern.columns) || !count(pattern.rows)) {
    return 'Corners across and down are whole numbers from 3 to 30: count the inner corners.'
  }
  if (!(pattern.square > 0)) return 'Enter the size of one square in mm.'
  if (!(pattern.originHeight > 0)) {
    return 'Measure how high the bottom row of inner corners sits above the platform, in mm, and enter it.'
  }
  return null
}

/** The laser indices a choice uses. */
export function laserIndices(choice: LaserChoice): (0 | 1)[] {
  if (choice === 'left') return [0]
  if (choice === 'right') return [1]
  return [0, 1]
}

export function decodeCiclopSettings(raw: string | null): CiclopSettings {
  const settings: CiclopSettings = { ...DEFAULT_CICLOP_SETTINGS }
  if (!raw) return settings
  let data: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return settings
    data = parsed as Record<string, unknown>
  } catch {
    return settings
  }
  if (data.version !== CICLOP_SETTINGS_VERSION) return settings

  if (isRotation(data.rotation)) settings.rotation = data.rotation
  if (VIEW_CHOICES.includes(data.views as ViewCount)) settings.views = data.views as ViewCount
  if (LASER_STEPS.some((s) => s.degrees === data.laserStep)) {
    settings.laserStep = data.laserStep as LaserStepDegrees
  }
  if (LASER_CHOICES.includes(data.lasers as LaserChoice))
    settings.lasers = data.lasers as LaserChoice
  settings.pattern = decodePattern(data.pattern)
  if (looksLikeCalibration(data.calibration)) {
    settings.calibration = data.calibration
    settings.calibratedAt = typeof data.calibratedAt === 'string' ? data.calibratedAt : null
    settings.calibrationRotation = isRotation(data.calibrationRotation)
      ? data.calibrationRotation
      : null
  }
  return settings
}

export function encodeCiclopSettings(settings: CiclopSettings): string {
  return JSON.stringify({ version: CICLOP_SETTINGS_VERSION, ...settings })
}

function decodePattern(raw: unknown): PatternSettings {
  const pattern = { ...DEFAULT_PATTERN }
  if (typeof raw !== 'object' || raw === null) return pattern
  const data = raw as Record<string, unknown>
  const count = (v: unknown) => Number.isInteger(v) && (v as number) >= 3 && (v as number) <= 30
  const length = (v: unknown, min: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= 200
  if (count(data.columns)) pattern.columns = data.columns as number
  if (count(data.rows)) pattern.rows = data.rows as number
  if (length(data.square, 1)) pattern.square = data.square as number
  if (length(data.originHeight, 0)) pattern.originHeight = data.originHeight as number
  return pattern
}

/** A shape check only: the sidecar validates a calibration fully on use. */
export function looksLikeCalibration(value: unknown): value is CiclopCalibration {
  if (typeof value !== 'object' || value === null) return false
  const data = value as Record<string, unknown>
  return (
    data.version === 1 &&
    (data.source === 'chessboard' ||
      data.source === 'empty-platform' ||
      data.source === 'nominal') &&
    typeof data.camera === 'object' &&
    data.camera !== null &&
    typeof data.platform === 'object' &&
    data.platform !== null &&
    Array.isArray(data.lasers) &&
    data.lasers.length === 2
  )
}
