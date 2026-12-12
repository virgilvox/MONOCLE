/**
 * WGSL shared by the tracking kernels: the per-frame state the solve keeps on
 * the GPU, the per-level parameters, and the gate thresholds. The layouts
 * match `trackUniforms.ts` byte for byte.
 *
 * The 32 sums every accumulate pass produces, per workgroup and in total:
 *
 *   [0..20]  upper triangle of H = sum w J^T J, row by row
 *   [21..26] g = sum w J r
 *   [27]     sum of the robust cost
 *   [28]     residuals counted
 *   [29]     pixels with a usable depth reading
 *   [30]     pixels that land in observed free space (the model says empty)
 *   [31]     sum of r^2, unweighted, for the plain RMS
 */

export const SUM_COUNT = 32

export const TRACK_STATE_STRUCT = /* wgsl */ `
const SUMS: u32 = 32u;
struct TrackState {
  pose: mat4x4<f32>,
  best: mat4x4<f32>,
  initial: mat4x4<f32>,
  centre: vec3<f32>,
  bestCost: f32,
  lambda: f32,
  hasBest: u32,
  converged: u32,
  iterations: u32,
  status: u32,
  fuse: u32,
  allowFuse: u32,
  spare: u32,
  eig: array<f32, 8>,
  bestSums: array<f32, 32>,
  finalSums: array<f32, 32>,
  metrics: array<f32, 8>,
}`

export const LEVEL_STRUCT = /* wgsl */ `
struct Level {
  fx: f32, fy: f32, cx: f32, cy: f32,
  width: u32, height: u32, rotationOnly: u32, minCount: u32,
  truncation: f32, band: f32, robustK: f32, sigmaFloor: f32,
  lambda0: f32, minStep: f32, priorTranslation: f32, noiseWeighted: u32,
  maxDepth: f32, minGradient: f32, maxGradient: f32, groups: u32,
  mode: u32, priorRotation: f32, degenerate: f32, saturation: f32,
}`

/**
 * The colour term's frame-wide settings. `refFromWorld` places the reference
 * frame (the last frame that tracked); `gain` scales its brightness to the
 * current frame's, for cameras that adjust exposure as they move.
 */
export const PHOTO_STRUCT = /* wgsl */ `
struct Photo {
  refFromWorld: mat4x4<f32>,
  sigma: f32, weight: f32, enabled: u32, gain: f32,
  depthBase: f32, depthSlope: f32, pad0: f32, pad1: f32,
}`

export const GATE_STRUCT = /* wgsl */ `
struct Gate {
  goodShare: f32, failShare: f32, goodRms: f32, failRms: f32,
  maxFree: f32, failFree: f32, maxJump: f32, maxJumpAngle: f32,
  minConditioning: f32, minCount: u32, pad0: u32, pad1: u32,
}`

/**
 * Symmetric 6x6 eigen-decomposition by cyclic Jacobi rotations on private
 * arrays: load `EA` (row-major), call `jacobi6()`, read eigenvalues from the
 * diagonal of `EA` and eigenvectors from the columns of `EV`.
 */
export const JACOBI_FNS = /* wgsl */ `
var<private> EA: array<f32, 36>;
var<private> EV: array<f32, 36>;

fn jacobi6() {
  for (var i = 0u; i < 36u; i++) { EV[i] = 0.0; }
  for (var i = 0u; i < 6u; i++) { EV[i * 7u] = 1.0; }
  for (var sweep = 0u; sweep < 12u; sweep++) {
    var off = 0.0;
    var diag = 0.0;
    for (var p = 0u; p < 6u; p++) {
      diag += EA[p * 7u] * EA[p * 7u];
      for (var q = p + 1u; q < 6u; q++) { off += EA[p * 6u + q] * EA[p * 6u + q]; }
    }
    if (off <= 1e-14 * diag) { break; }
    for (var p = 0u; p < 5u; p++) {
      for (var q = p + 1u; q < 6u; q++) {
        let apq = EA[p * 6u + q];
        if (abs(apq) < 1e-30) { continue; }
        let theta = (EA[q * 7u] - EA[p * 7u]) / (2.0 * apq);
        var t = 0.5 / theta;
        if (abs(theta) < 1e10) {
          t = select(1.0, -1.0, theta < 0.0) / (abs(theta) + sqrt(theta * theta + 1.0));
        }
        let c = 1.0 / sqrt(t * t + 1.0);
        let s = t * c;
        for (var k = 0u; k < 6u; k++) {
          let akp = EA[k * 6u + p];
          let akq = EA[k * 6u + q];
          EA[k * 6u + p] = c * akp - s * akq;
          EA[k * 6u + q] = s * akp + c * akq;
        }
        for (var k = 0u; k < 6u; k++) {
          let apk = EA[p * 6u + k];
          let aqk = EA[q * 6u + k];
          EA[p * 6u + k] = c * apk - s * aqk;
          EA[q * 6u + k] = s * apk + c * aqk;
        }
        for (var k = 0u; k < 6u; k++) {
          let vkp = EV[k * 6u + p];
          let vkq = EV[k * 6u + q];
          EV[k * 6u + p] = c * vkp - s * vkq;
          EV[k * 6u + q] = s * vkp + c * vkq;
        }
      }
    }
  }
}

/**
 * Solve EA x = b in place by Cholesky (EA's lower triangle becomes L).
 * False when EA is not positive definite.
 */
fn cholesky6(b: ptr<function, array<f32, 6>>) -> bool {
  for (var i = 0u; i < 6u; i++) {
    for (var j = 0u; j <= i; j++) {
      var s = EA[i * 6u + j];
      for (var k = 0u; k < j; k++) { s -= EA[i * 6u + k] * EA[j * 6u + k]; }
      if (i == j) {
        if (s <= 0.0) { return false; }
        EA[i * 7u] = sqrt(s);
      } else {
        EA[i * 6u + j] = s / EA[j * 7u];
      }
    }
  }
  for (var i = 0u; i < 6u; i++) {
    var s = (*b)[i];
    for (var k = 0u; k < i; k++) { s -= EA[i * 6u + k] * (*b)[k]; }
    (*b)[i] = s / EA[i * 7u];
  }
  for (var ii = 0u; ii < 6u; ii++) {
    let i = 5u - ii;
    var s = (*b)[i];
    for (var k = i + 1u; k < 6u; k++) { s -= EA[k * 6u + i] * (*b)[k]; }
    (*b)[i] = s / EA[i * 7u];
  }
  return true;
}

/** Load H / n from 32 packed sums into EA. */
fn loadHessian(n: f32, h: ptr<function, array<f32, 32>>) {
  var k = 0u;
  for (var a = 0u; a < 6u; a++) {
    for (var b = a; b < 6u; b++) {
      let v = (*h)[k] / n;
      EA[a * 6u + b] = v;
      EA[b * 6u + a] = v;
      k++;
    }
  }
}`
