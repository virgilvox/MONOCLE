/**
 * What the user scans with and how the model is built: the choices the setup
 * asks for on first launch and the Scan step names at its top. Pure data and
 * rules, no store or DOM, so the setup, the method line and the tests read one
 * source.
 *
 * A method is never stored on its own. It is read back from the scan settings
 * it sets (preset, model pin, depth model), so Settings and Advanced can
 * change those and the name shown always matches what will run.
 */

import type { CaptureMotion, DepthModel } from '@monoclejs/protocol'
import type { IconName } from '../components/icons/registry'
import { DA3_BACKEND } from './outputs'
import { PHOTOGRAMMETRY_BACKEND } from './reconstructRequest'
import { TURNED_OBJECT_BACKEND } from './scanEngine'

/** The hardware frames come from. */
export type ScannerKind = 'webcam' | 'ciclop' | 'depth-camera'

/** The ways a Ciclop scans: its camera's outlines, photogrammetry from its
 * camera's photos, its lasers, or a depth camera standing in front of it. */
export type CiclopMode = 'turntable' | 'depth-anything' | 'photogrammetry' | 'laser' | 'depth'

/** The two ways a depth camera is used: a sensor plugged in, or a recording. */
export type DepthCameraMode = 'live' | 'import'

export type MethodId =
  | 'object'
  | 'scene'
  | 'photogrammetry'
  | 'snapshot'
  | 'ciclop-turntable'
  | 'ciclop-depth-anything'
  | 'ciclop-photogrammetry'
  | 'ciclop-laser'
  | 'ciclop-depth'
  | 'depth-live'
  | 'depth-import'

export interface ScannerInfo {
  kind: ScannerKind
  label: string
  description: string
  icon: IconName
}

export interface MethodInfo {
  id: MethodId
  scanner: ScannerKind
  label: string
  description: string
  icon: IconName
  /** Runs Depth Anything 3, which needs the optional download. */
  needsDa3: boolean
}

export const SCANNERS: ScannerInfo[] = [
  {
    kind: 'webcam',
    label: 'Webcam',
    description: 'A built-in or USB camera. Move it around the object, or turn the object.',
    icon: 'camera',
  },
  {
    kind: 'ciclop',
    label: 'Ciclop 3D scanner',
    description: 'The bq Ciclop or a clone: a turntable, two lasers and a camera, over USB.',
    icon: 'orbit',
  },
  {
    kind: 'depth-camera',
    label: 'Depth camera',
    description:
      'An Orbbec Astra or another OpenNI2 sensor over USB, or a recording from an iPhone with LiDAR.',
    icon: 'lens',
  },
]

export const METHODS: MethodInfo[] = [
  {
    id: 'object',
    scanner: 'webcam',
    label: 'Object scan',
    description: 'One object on a table, from all around. The usual choice.',
    icon: 'orbit',
    needsDa3: false,
  },
  {
    id: 'scene',
    scanner: 'webcam',
    label: 'Room or large scene',
    description: 'Walk the camera through a room or around furniture. Uses Depth Anything 3.',
    icon: 'wireframe',
    needsDa3: true,
  },
  {
    id: 'photogrammetry',
    scanner: 'webcam',
    label: 'Photogrammetry',
    description:
      'Many overlapping photos of a still object become a model. Apple Object Capture with a texture on a Mac, COLMAP on any computer. Move the camera, not the object.',
    icon: 'camera',
    needsDa3: false,
  },
  {
    id: 'snapshot',
    scanner: 'webcam',
    label: 'Quick depth snapshot',
    description: 'One frame becomes a depth relief. Fast, front side only.',
    icon: 'lens',
    needsDa3: false,
  },
  {
    id: 'ciclop-turntable',
    scanner: 'ciclop',
    label: 'Turntable',
    description:
      'The turntable turns the object in exact steps and the shape is carved from its outline at each. Lasers stay off; no calibration.',
    icon: 'orbit',
    needsDa3: false,
  },
  {
    id: 'ciclop-depth-anything',
    scanner: 'ciclop',
    label: 'Depth Anything',
    description:
      'The turntable turns the object in exact steps and Depth Anything estimates the depth in each photo, so hollows and dents carving cannot see come through. Lasers stay off; no calibration.',
    icon: 'lens',
    needsDa3: false,
  },
  {
    id: 'ciclop-photogrammetry',
    scanner: 'ciclop',
    label: 'Photogrammetry',
    description:
      'The turntable turns the object in exact steps and its photos become a textured model: Apple Object Capture on a Mac, COLMAP elsewhere. Lasers stay off; no calibration. Sees the sides, not the top or underneath.',
    icon: 'camera',
    needsDa3: false,
  },
  {
    id: 'ciclop-laser',
    scanner: 'ciclop',
    label: 'Laser scan',
    description:
      'The classic Ciclop scan: the lasers trace the object as it turns. Precise; needs a one-time calibration.',
    icon: 'focus-box',
    needsDa3: false,
  },
  {
    id: 'ciclop-depth',
    scanner: 'ciclop',
    label: 'Depth camera on the turntable',
    description:
      'An Orbbec Astra or another OpenNI2 sensor faces the turntable. The turntable turns the object in exact steps and the measured depth is fused at each, on the GPU. Needs a one-time calibration with a flat board.',
    icon: 'lens',
    needsDa3: false,
  },
  {
    id: 'depth-live',
    scanner: 'depth-camera',
    label: 'Live depth camera',
    description:
      'Measured depth from a sensor plugged in, such as the Orbbec Astra Pro, fused live as you walk around an object, a person or a room. No model guesses the shape. Tracks the camera from the depth (Markerless tracking, on by default in Settings).',
    icon: 'lens',
    needsDa3: false,
  },
  {
    id: 'depth-import',
    scanner: 'depth-camera',
    label: 'Import a recording',
    description:
      'A Stray Scanner recording from an iPhone with LiDAR, placed where the phone tracked itself, or a TUM or ETH3D folder (needs Markerless tracking in Settings).',
    icon: 'reveal',
    needsDa3: false,
  },
]

export const DEPTH_MODELS: { id: DepthModel; label: string; description: string }[] = [
  {
    id: 'auto',
    label: 'Automatic',
    description: 'Depth Anything 3 when the camera moves and this machine has a GPU for it.',
  },
  { id: 'da2', label: 'Depth Anything V2', description: 'Runs on any machine. Smaller, faster.' },
  {
    id: 'da3',
    label: 'Depth Anything 3',
    description: 'Most accurate when the camera moves. Slow without a GPU.',
  },
]

export function methodsFor(scanner: ScannerKind): MethodInfo[] {
  return METHODS.filter((method) => method.scanner === scanner)
}

export function methodInfo(id: MethodId): MethodInfo {
  return METHODS.find((method) => method.id === id)!
}

export function scannerInfo(kind: ScannerKind): ScannerInfo {
  return SCANNERS.find((scanner) => scanner.kind === kind)!
}

/** The scan settings a method sets. `backendOverride: undefined` leaves the
 * user's Advanced pin alone; null clears it. */
export interface MethodSettings {
  presetId: string
  backendOverride: string | null | undefined
  /** What moves, when the method decides it; null lets the user choose. */
  motionLock: CaptureMotion | null
  /** The backend the method runs whatever Settings say, or null to follow
   * Settings. Hardware methods have one engine that reads their capture (the
   * laser lines, the turntable angles, measured depth); a preset or model
   * picked in Settings must not swap it out. */
  backendLock: string | null
}

export function settingsFor(id: MethodId): MethodSettings {
  switch (id) {
    case 'scene':
      return {
        presetId: 'object-scan',
        backendOverride: DA3_BACKEND,
        motionLock: 'camera',
        backendLock: null,
      }
    case 'photogrammetry':
      // Matching the same surface points between photos needs a still scene
      // and a moving camera.
      return {
        presetId: 'object-scan',
        backendOverride: null,
        motionLock: 'camera',
        backendLock: PHOTOGRAMMETRY_BACKEND,
      }
    case 'snapshot':
      return { presetId: 'quick-depth', backendOverride: null, motionLock: null, backendLock: null }
    case 'ciclop-turntable':
    case 'ciclop-depth':
      // The walk recipe, which picks the turntable engine from the angle
      // record, or for the depth camera finishes the mesh fused in the app.
      return {
        presetId: 'object-scan',
        backendOverride: null,
        motionLock: 'object',
        backendLock: TURNED_OBJECT_BACKEND,
      }
    case 'ciclop-depth-anything':
      // The turned-object recipe with depth from each photo. The run leaves
      // out the angle record, which would choose outline carving instead.
      return {
        presetId: 'object-scan',
        backendOverride: null,
        motionLock: 'object',
        backendLock: TURNED_OBJECT_BACKEND,
      }
    case 'ciclop-photogrammetry':
      // Photogrammetry with the object turning: the backend masks out the
      // still background so the photos match as if the camera circled.
      return {
        presetId: 'object-scan',
        backendOverride: null,
        motionLock: 'object',
        backendLock: PHOTOGRAMMETRY_BACKEND,
      }
    case 'ciclop-laser':
      // No model: the scanner's own triangulation.
      return {
        presetId: 'object-scan',
        backendOverride: null,
        motionLock: 'object',
        backendLock: 'ciclop-laser',
      }
    case 'depth-live':
    case 'depth-import':
      // The walk recipe, which fuses measured depth when the session has it.
      return {
        presetId: 'object-scan',
        backendOverride: null,
        motionLock: 'camera',
        backendLock: TURNED_OBJECT_BACKEND,
      }
    case 'object':
    default:
      return {
        presetId: 'object-scan',
        // Leaving the scene method clears its DA3 pin; any other pin stays.
        backendOverride: null,
        motionLock: null,
        backendLock: null,
      }
  }
}

/** The method each Ciclop mode runs, and the way back. */
export const CICLOP_METHODS: Record<CiclopMode, MethodId> = {
  turntable: 'ciclop-turntable',
  'depth-anything': 'ciclop-depth-anything',
  photogrammetry: 'ciclop-photogrammetry',
  laser: 'ciclop-laser',
  depth: 'ciclop-depth',
}

export function ciclopModeOf(id: MethodId): CiclopMode | null {
  const found = Object.entries(CICLOP_METHODS).find(([, method]) => method === id)
  return found ? (found[0] as CiclopMode) : null
}

/** What the scan settings amount to, as a method. */
export interface MethodFacts {
  scanner: ScannerKind
  ciclopMode: CiclopMode
  depthMode: DepthCameraMode
  presetId: string
  effectiveBackend: string
}

export function currentMethod(facts: MethodFacts): MethodId {
  if (facts.scanner === 'ciclop') return CICLOP_METHODS[facts.ciclopMode]
  if (facts.scanner === 'depth-camera') {
    return facts.depthMode === 'live' ? 'depth-live' : 'depth-import'
  }
  if (facts.presetId === 'quick-depth') return 'snapshot'
  if (facts.effectiveBackend === PHOTOGRAMMETRY_BACKEND) return 'photogrammetry'
  if (facts.effectiveBackend === DA3_BACKEND) return 'scene'
  return 'object'
}

/** The parts of the line at the top of the Scan step: the scanner, the
 * method, and for an object scan the depth model. */
export function methodSummary(method: MethodId, depthModel: DepthModel): string[] {
  const info = methodInfo(method)
  const parts = [scannerInfo(info.scanner).label, info.label]
  if (method === 'object') {
    parts.push(DEPTH_MODELS.find((m) => m.id === depthModel)?.label ?? 'Automatic')
  }
  return parts
}
