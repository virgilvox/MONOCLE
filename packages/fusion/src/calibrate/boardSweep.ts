/**
 * Turntable axis calibration from depth frames of a flat board turning on
 * the platter: find the board in each frame, then solve the axis
 * (see `axisFromPlanes`).
 *
 * Finding the board: in the frame nearest 0 degrees the board stands facing
 * the camera and is the nearest large surface near the image centre, so the
 * largest plane among the nearest points there is the board. In the other
 * frames only points near that first board count, and a plane is accepted
 * only if its normal has turned from the first by roughly the motor's angle,
 * which keeps the platter top and the wall out. Every board plane must also
 * stand roughly upright, or a camera looking down at a table would take the
 * table for the board.
 */

import type { DepthImage } from '../camera/depthImage'
import type { Intrinsics } from '../camera/intrinsics'
import type { Vec3 } from '../math/mat4'
import {
  axisFromPlanes,
  CalibrationError,
  type AxisCalibration,
  type PlaneAtAngle,
} from './axisFromPlanes'
import { fitPlane, type Plane, seededRandom } from './planes'

export interface SweepFrame {
  degrees: number
  depth: DepthImage
}

export interface SweepOptions {
  /** Points farther than this from the first board's centre are ignored, metres. */
  searchRadius: number
  /** RANSAC inlier distance, metres. */
  inlierDistance: number
  /** A board plane needs this many inlier pixels. */
  minInliers: number
  /** Allowed difference between the normal's turn and the motor's, degrees. */
  angleTolerance: number
  /** A rough up direction in the camera frame. */
  up: Vec3
  /** The board stands upright: its normal is within this many degrees of
   * level (square to `up`). Keeps the table and the platter top out, which
   * from a camera looking down can be the largest plane in view. */
  maxBoardTilt: number
  /** A gap this tall in the board's points along the axis ends the board,
   * metres: below it is whatever the board's plane meets past the platter. */
  footGap: number
}

export const DEFAULT_SWEEP_OPTIONS: SweepOptions = {
  searchRadius: 0.15,
  inlierDistance: 0.004,
  minInliers: 300,
  angleTolerance: 25,
  up: [0, -1, 0],
  maxBoardTilt: 45,
  footGap: 0.01,
}

export interface SweepResult {
  calibration: AxisCalibration
  /** Frames whose board was found. */
  used: number
  /** Degrees of frames where no board was found. */
  skipped: number[]
}

export function calibrateFromSweep(
  frames: SweepFrame[],
  k: Intrinsics,
  options: SweepOptions = DEFAULT_SWEEP_OPTIONS,
): SweepResult {
  if (frames.length === 0) throw new CalibrationError('No calibration frames.')
  const random = seededRandom(7)
  const sorted = [...frames].sort((a, b) => Math.abs(a.degrees) - Math.abs(b.degrees))
  const first = sorted[0]
  const seedPoints = nearestCentralPoints(first.depth, k)
  const upLength = Math.hypot(...options.up)
  const maxUpDot = Math.sin((options.maxBoardTilt * Math.PI) / 180)
  const upright = (normal: Vec3) => Math.abs(dot(normal, options.up)) / upLength <= maxUpDot
  const seed = bestPlane(seedPoints, options, random, upright)
  if (!seed)
    throw new CalibrationError('No board found facing the camera at the start of the sweep.')
  const centre = centroid(seed.inliers)

  const observations: PlaneAtAngle[] = []
  const skipped: number[] = []
  const footCandidates: Vec3[] = []
  for (const frame of frames) {
    const points = pointsNear(frame.depth, k, centre, options.searchRadius)
    const expected = Math.abs(frame.degrees - first.degrees)
    const found = bestPlane(points, options, random, (normal) => {
      if (!upright(normal)) return false
      const turned =
        (Math.acos(Math.min(1, Math.abs(dot(normal, seed.plane.normal)))) * 180) / Math.PI
      return Math.abs(turned - Math.min(expected, 180 - expected)) <= options.angleTolerance
    })
    if (!found) {
      skipped.push(frame.degrees)
      continue
    }
    // Keep the board's normal on the same side as the first one.
    const plane =
      dot(found.plane.normal, seed.plane.normal) >= 0 || expected > 90
        ? found.plane
        : { normal: neg(found.plane.normal), offset: -found.plane.offset }
    observations.push({ degrees: frame.degrees, plane })
    footCandidates.push(...found.inliers)
  }
  // The board stands on the platter, so its lowest points mark the platter
  // top: lowest along the rough up direction first, then along the solved
  // axis. The board's plane runs on below the platter and can meet the table
  // past its edge; those points lie below a gap, which `boardFoot` cuts off.
  let calibration = axisFromPlanes(observations, options.up, lowest(footCandidates, options.up))
  for (let round = 0; round < 2; round++) {
    const foot = boardFoot(footCandidates, calibration.axis, options.footGap)
    calibration = axisFromPlanes(observations, options.up, foot)
  }
  return { calibration, used: observations.length, skipped }
}

/**
 * The board's foot: its lowest point along `up`, counting only the board's
 * own run of heights. Going down from the median point (the board itself),
 * the run ends at the first gap taller than `gap`; the foot is the run's
 * 2nd percentile, robust to a few stray low points.
 */
export function boardFoot(points: Vec3[], up: Vec3, gap: number): Vec3 {
  const sorted = [...points].sort((a, b) => dot(a, up) - dot(b, up))
  let bottom = Math.floor(sorted.length / 2)
  while (bottom > 0 && dot(sorted[bottom], up) - dot(sorted[bottom - 1], up) <= gap) bottom--
  return sorted[bottom + Math.floor((sorted.length - bottom) * 0.02)]
}

/** The point at the 2nd percentile of height along `up`, robust to a few stray low points. */
function lowest(points: Vec3[], up: Vec3): Vec3 {
  const sorted = [...points].sort((a, b) => dot(a, up) - dot(b, up))
  return sorted[Math.floor(sorted.length * 0.02)]
}

/** Points in the middle half of the image no more than 10 cm behind the nearest one there. */
function nearestCentralPoints(depth: DepthImage, k: Intrinsics): Vec3[] {
  const x0 = Math.floor(depth.width / 4)
  const x1 = Math.ceil((depth.width * 3) / 4)
  const y0 = Math.floor(depth.height / 4)
  const y1 = Math.ceil((depth.height * 3) / 4)
  let nearest = Infinity
  for (let v = y0; v < y1; v++) {
    for (let u = x0; u < x1; u++) {
      const z = depth.data[v * depth.width + u]
      if (z > 0) nearest = Math.min(nearest, z)
    }
  }
  const out: Vec3[] = []
  for (let v = y0; v < y1; v++) {
    for (let u = x0; u < x1; u++) {
      const z = depth.data[v * depth.width + u]
      if (z > 0 && z < nearest + 0.1) out.push(lift(k, u, v, z))
    }
  }
  return out
}

function pointsNear(depth: DepthImage, k: Intrinsics, centre: Vec3, radius: number): Vec3[] {
  const out: Vec3[] = []
  const r2 = radius * radius
  for (let v = 0; v < depth.height; v++) {
    for (let u = 0; u < depth.width; u++) {
      const z = depth.data[v * depth.width + u]
      if (z <= 0) continue
      const p = lift(k, u, v, z)
      const dx = p[0] - centre[0]
      const dy = p[1] - centre[1]
      const dz = p[2] - centre[2]
      if (dx * dx + dy * dy + dz * dz <= r2) out.push(p)
    }
  }
  return out
}

/** RANSAC over `points` keeping only planes `accept` allows; refit to the inliers. */
function bestPlane(
  points: Vec3[],
  options: SweepOptions,
  random: () => number,
  accept: (normal: Vec3) => boolean,
): { plane: Plane; inliers: Vec3[] } | null {
  const n = points.length
  if (n < options.minInliers) return null
  let best: Vec3[] = []
  for (let it = 0; it < 200; it++) {
    const a = points[Math.floor(random() * n)]
    const b = points[Math.floor(random() * n)]
    const c = points[Math.floor(random() * n)]
    const normal = cross(sub(b, a), sub(c, a))
    const len = Math.hypot(normal[0], normal[1], normal[2])
    if (len < 1e-9) continue
    const unit: Vec3 = [normal[0] / len, normal[1] / len, normal[2] / len]
    if (!accept(unit)) continue
    const d = dot(unit, a)
    const inliers = points.filter((p) => Math.abs(dot(unit, p) - d) <= options.inlierDistance)
    if (inliers.length > best.length) best = inliers
  }
  if (best.length < options.minInliers) return null
  // Refit, then tighten to points near the refitted plane: the RANSAC band
  // is wide enough to catch the edge of whatever the board stands on.
  let inliers = best
  let plane = fitTo(inliers)
  for (let round = 0; round < 3; round++) {
    const band = options.inlierDistance / 2
    const tighter = points.filter((p) => Math.abs(dot(plane.normal, p) - plane.offset) <= band)
    if (tighter.length < options.minInliers) break
    inliers = tighter
    plane = fitTo(inliers)
  }
  if (!accept(plane.normal)) return null
  return { plane, inliers }
}

function fitTo(points: Vec3[]): Plane {
  const flat = new Float64Array(points.length * 3)
  points.forEach((p, i) => flat.set(p, i * 3))
  return fitPlane(flat)
}

function lift(k: Intrinsics, u: number, v: number, z: number): Vec3 {
  return [((u - k.cx) * z) / k.fx, ((v - k.cy) * z) / k.fy, z]
}
function centroid(points: Vec3[]): Vec3 {
  const c: Vec3 = [0, 0, 0]
  for (const p of points) for (let a = 0; a < 3; a++) c[a] += p[a] / points.length
  return c
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
function neg(a: Vec3): Vec3 {
  return [-a[0], -a[1], -a[2]]
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
