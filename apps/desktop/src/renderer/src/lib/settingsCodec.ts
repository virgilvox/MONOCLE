/**
 * The settings MONOCLE remembers between launches, and how they are read back.
 * Every field is checked on the way in: a value that is missing, of the wrong
 * type, or no longer offered (a removed preset, say) is dropped, and the app
 * keeps its default for it. Pure, so the rules are tested without storage.
 */

import type { Rotation } from './frameRotation'
import type { ScanPreset } from '@monoclejs/fusion'
import type {
  CaptureMotion,
  DepthModel,
  PhotogrammetryOptions,
  ReconstructDevice,
  ReconstructOutput,
  SplatSource,
} from '@monoclejs/protocol'
import type { CiclopMode, DepthCameraMode, ScannerKind } from './methods'
import { DA3_SIZES, OUTPUT_KINDS, SPLAT_SOURCES } from './outputs'
import { QUALITY_TIERS, SCAN_PRESETS, type Quality } from './presets'

/** Bump when a field changes meaning; older saves are then ignored, or
 * read without that field (see MARKERLESS_SINCE). */
export const SETTINGS_VERSION = 2
/** Markerless tracking became on by default in version 2 (1.3.1). A version 1
 * save holds the old default, off, which is not a choice the user made, so it
 * is not restored; everything else in that save is. */
const MARKERLESS_SINCE = 2
export const SETTINGS_KEY = 'monocle.settings'

export interface SavedSettings {
  setupDone: boolean
  scanner: ScannerKind
  ciclopMode: CiclopMode
  depthMode: DepthCameraMode
  presetId: string
  backendOverride: string | null
  qualityOverride: Quality | null
  colorOverride: boolean | null
  checkpointOverride: string | null
  device: ReconstructDevice
  output: ReconstructOutput
  motion: CaptureMotion
  cameraRotation: Rotation
  depthModel: DepthModel
  markerless: boolean
  handheldPreset: ScanPreset
  liveEnabled: boolean
  cameraDeviceId: string | null
  refinePoses: boolean
  splat: SplatSource
  photogrammetry: Required<PhotogrammetryOptions>
}

const SCANNERS: ScannerKind[] = ['webcam', 'ciclop', 'depth-camera']
const ROTATIONS: Rotation[] = [0, 90, 180, 270]
const CICLOP_MODES: CiclopMode[] = [
  'turntable',
  'depth-anything',
  'photogrammetry',
  'laser',
  'depth',
]
const DEPTH_MODES: DepthCameraMode[] = ['live', 'import']
const DEVICES: ReconstructDevice[] = ['auto', 'cpu', 'mps', 'cuda']
const MOTIONS: CaptureMotion[] = ['camera', 'object']
const HANDHELD_PRESETS: ScanPreset[] = ['object', 'person', 'room']
const DEPTH_MODELS: DepthModel[] = ['auto', 'da2', 'da3']
const PG_ENGINES = ['auto', 'apple', 'colmap'] as const
const PG_DETAILS = ['preview', 'reduced', 'medium', 'full', 'raw'] as const
const PG_DEPTHS = ['auto', 'da3', 'da2'] as const

/** Saved photogrammetry options, each field checked; any bad field drops the lot. */
function photogrammetryOptions(value: unknown): Required<PhotogrammetryOptions> | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const data = value as Record<string, unknown>
  const engine = oneOf(data.engine, PG_ENGINES)
  const detail = oneOf(data.detail, PG_DETAILS)
  const depth = oneOf(data.depth, PG_DEPTHS)
  return engine && detail && depth ? { engine, detail, depth } : undefined
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined
}

function nullableOneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | null | undefined {
  return value === null ? null : oneOf(value, allowed)
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function nullableBool(value: unknown): boolean | null | undefined {
  return value === null ? null : bool(value)
}

function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null
  return typeof value === 'string' && value.length > 0 && value.length < 512 ? value : undefined
}

/**
 * The valid fields of a saved settings string. Unparseable text, another
 * version, or a non-object gives nothing, so the defaults stand.
 */
export function decodeSettings(raw: string | null): Partial<SavedSettings> {
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null) return {}
  const data = parsed as Record<string, unknown>
  if (data.version !== SETTINGS_VERSION && data.version !== 1) return {}

  const fields: Partial<SavedSettings> = {
    setupDone: bool(data.setupDone),
    scanner: oneOf(data.scanner, SCANNERS),
    ciclopMode: oneOf(data.ciclopMode, CICLOP_MODES),
    depthMode: oneOf(data.depthMode, DEPTH_MODES),
    presetId: oneOf(
      data.presetId,
      SCAN_PRESETS.map((p) => p.id),
    ),
    backendOverride: nullableString(data.backendOverride),
    qualityOverride: nullableOneOf(
      data.qualityOverride,
      QUALITY_TIERS.map((q) => q.id),
    ),
    colorOverride: nullableBool(data.colorOverride),
    checkpointOverride: nullableOneOf(
      data.checkpointOverride,
      DA3_SIZES.map((size) => size.id),
    ),
    device: oneOf(data.device, DEVICES),
    output: oneOf(
      data.output,
      OUTPUT_KINDS.map((kind) => kind.id),
    ),
    motion: oneOf(data.motion, MOTIONS),
    cameraRotation: ROTATIONS.includes(data.cameraRotation as Rotation)
      ? (data.cameraRotation as Rotation)
      : undefined,
    depthModel: oneOf(data.depthModel, DEPTH_MODELS),
    markerless: (data.version as number) >= MARKERLESS_SINCE ? bool(data.markerless) : undefined,
    handheldPreset: oneOf(data.handheldPreset, HANDHELD_PRESETS),
    liveEnabled: bool(data.liveEnabled),
    cameraDeviceId: nullableString(data.cameraDeviceId),
    refinePoses: bool(data.refinePoses),
    splat: oneOf(
      data.splat,
      SPLAT_SOURCES.map((source) => source.id),
    ),
    photogrammetry: photogrammetryOptions(data.photogrammetry),
  }
  // Drop what did not pass, so callers can spread the result over defaults.
  for (const key of Object.keys(fields) as (keyof SavedSettings)[]) {
    if (fields[key] === undefined) delete fields[key]
  }
  return fields
}

export function encodeSettings(settings: SavedSettings): string {
  return JSON.stringify({ version: SETTINGS_VERSION, ...settings })
}
