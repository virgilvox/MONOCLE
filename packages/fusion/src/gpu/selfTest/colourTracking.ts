/**
 * Self-test scenario: the colour term. The camera faces a flat, textured
 * wall and slides along it, turning slowly about its optical axis. Depth
 * alone sees only the wall's distance and tilt: the slide and the turn leave
 * it unchanged. Every frame starts off by `kick` in exactly those motions,
 * so a tracker without a working colour term keeps the error and one with
 * it removes it. The same frames are tracked both ways; the check needs the
 * colour run accurate and several times better than the depth-only one.
 *
 * The colour run also keeps colour in the volume, and the mesh's vertex
 * colours are measured against the wall's texture where each vertex lies.
 */

import { DEFAULT_DEPTH_INPUT } from '../../camera/depthInput'
import type { Intrinsics } from '../../camera/intrinsics'
import { invertRigid, multiply, poseDistance, type Mat4 } from '../../math/mat4'
import { applyTwist, expTwist } from '../../math/se3'
import { lookAt } from '../../testing/scenes'
import { cubeAround } from '../../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS } from '../../volume/tsdfVolume'
import { GpuFusion } from '../gpuFusion'
import { GpuTracker } from '../tracker/gpuTracker'
import type { Checker } from './checks'
import { type Stats, vertexColourError } from './compare'
import { CLEAN_DEPTH_TRACKING } from './tracking'

/** The wall is the plane z = WALL_Z in world metres. */
const WALL_Z = 1.0

export const COLOUR_TRACKING_LIMITS = {
  /** Worst position error with colour, metres. */
  maxDistance: 0.002,
  /** Worst rotation error with colour, radians (0.25 degrees). */
  maxAngle: 0.0044,
  /** Colour's worst position error over depth-only's: colour must fix what depth cannot. */
  maxRatio: 0.33,
  /** Mean vertex colour error, levels of 255 (measured 0.5 on the M1). */
  maxColourMean: 2,
  /** Nearly every vertex within this of the texture, levels of 255 (measured 2.1). */
  maxColourP99: 8,
} as const

/** Brightness 0 to 1 of the wall at (x, y): smooth, aperiodic and textured at several scales. */
export function wallTexture(x: number, y: number): number {
  return (
    0.5 +
    0.18 * Math.sin(11 * x + 3 * Math.sin(7 * y)) +
    0.14 * Math.sin(17 * y + 2 * Math.sin(9 * x)) +
    0.08 * Math.sin(29 * (x + 0.6 * y))
  )
}

/** Depth (millimetres) and RGBA of the wall seen from `pose`. */
export function renderWall(k: Intrinsics, pose: Mat4): { raw: Uint16Array; rgba: Uint8Array } {
  const raw = new Uint16Array(k.width * k.height)
  const rgba = new Uint8Array(k.width * k.height * 4)
  for (let v = 0; v < k.height; v++) {
    for (let u = 0; u < k.width; u++) {
      const c = [(u - k.cx) / k.fx, (v - k.cy) / k.fy, 1]
      const d = [0, 1, 2].map((r) => pose[r] * c[0] + pose[4 + r] * c[1] + pose[8 + r] * c[2])
      if (d[2] <= 0) continue
      // c has z = 1, so the ray parameter at the wall is the camera-space depth.
      const s = (WALL_Z - pose[14]) / d[2]
      const i = v * k.width + u
      raw[i] = Math.round(s * 1000)
      const grey = Math.round(255 * wallTexture(pose[12] + s * d[0], pose[13] + s * d[1]))
      rgba.set([grey, grey, grey, 255], i * 4)
    }
  }
  return { raw, rgba }
}

async function trackWall(
  device: GPUDevice,
  k: Intrinsics,
  frames: number,
  kick: number,
  useColour: boolean,
): Promise<{ distance: number; angle: number; ms: number; colour: Stats }> {
  const grid = cubeAround([0, 0, WALL_Z], 1.2, 128)
  const gpu = await GpuFusion.create(device, {
    grid,
    camera: k,
    depth: { ...DEFAULT_DEPTH_INPUT, minDepth: 0.1 },
    fuse: { ...DEFAULT_INTEGRATE_OPTIONS, truncation: 4 * grid.voxelSize },
    colour: useColour,
  })
  const tracker = await GpuTracker.create(gpu.trackingLink(), CLEAN_DEPTH_TRACKING)
  // 8 mm across and 4 mm down per frame, turning 0.3 degrees about the view axis.
  const truth = (f: number) =>
    multiply(
      lookAt([0.008 * f - 0.1, 0.004 * f - 0.05, 0], [0.008 * f - 0.1, 0.004 * f - 0.05, 1]),
      expTwist([0, 0, 0, 0, 0, (0.3 * f * Math.PI) / 180]),
    )
  try {
    const first = renderWall(k, truth(0))
    await tracker.fuseAt(first.raw, truth(0), useColour ? first.rgba : undefined)
    const poses: Mat4[] = [truth(0)]
    let distance = 0
    let angle = 0
    let ms = 0
    for (let f = 1; f < frames; f++) {
      const last = poses[poses.length - 1]
      const before = poses[poses.length - 2] ?? last
      const predicted = multiply(last, multiply(invertRigid(before), last))
      const sign = f % 2 === 0 ? 1 : -1
      // Only the motions the wall's depth cannot see: across, down, and about the view axis.
      const initial = applyTwist([kick * sign, kick, 0, 0, 0, (kick / 0.5) * sign], predicted)
      const frame = renderWall(k, truth(f))
      const t0 = performance.now()
      const outcome = await tracker.track(
        frame.raw,
        initial,
        true,
        useColour ? frame.rgba : undefined,
      )
      ms += performance.now() - t0
      poses.push(outcome.pose)
      const error = poseDistance(truth(f), outcome.pose)
      distance = Math.max(distance, error.distance)
      angle = Math.max(angle, error.angle)
    }
    const mesh = await gpu.extractMesh({ minWeight: 0 })
    const colour = vertexColourError(mesh, (x, y) => {
      const grey = 255 * wallTexture(x, y)
      return [grey, grey, grey]
    })
    return { distance, angle, ms: ms / (frames - 1), colour }
  } finally {
    tracker.destroy()
    gpu.destroy()
  }
}

export async function checkColourTracking(
  device: GPUDevice,
  checker: Checker,
  options: { frames: number; kick: number; k: Intrinsics },
): Promise<void> {
  const scope = checker.scope('colour tracking')
  const depthOnly = await trackWall(device, options.k, options.frames, options.kick, false)
  const colour = await trackWall(device, options.k, options.frames, options.kick, true)
  scope.check('worst position error (m)', colour.distance, COLOUR_TRACKING_LIMITS.maxDistance)
  scope.check('worst rotation error (rad)', colour.angle, COLOUR_TRACKING_LIMITS.maxAngle)
  scope.check(
    'worst position error over depth-only',
    colour.distance / Math.max(depthOnly.distance, 1e-9),
    COLOUR_TRACKING_LIMITS.maxRatio,
  )
  scope.check(
    'fused colour, mean error (levels)',
    colour.colour.mean,
    COLOUR_TRACKING_LIMITS.maxColourMean,
  )
  scope.check(
    'fused colour, 99th percentile (levels)',
    colour.colour.p99,
    COLOUR_TRACKING_LIMITS.maxColourP99,
  )
  scope.note('coloured vertices', colour.colour.count)
  scope.note('depth-only worst position error (m)', depthOnly.distance)
  scope.note('track and fuse ms per frame', colour.ms)
}
