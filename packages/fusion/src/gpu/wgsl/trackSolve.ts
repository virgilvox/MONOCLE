/**
 * The tracking solve, kept on the GPU so a frame's iterations never wait on
 * the CPU. Each pass is one workgroup: 64 threads sum the accumulate pass's
 * partials, then thread 0 works on the 6x6 system.
 *
 * - `BEGIN_LEVEL_WGSL` starts a pyramid level from the previous level's best
 *   pose (mode 0), or readies the final scoring pass (mode 1).
 * - `SOLVE_WGSL` is one Levenberg-Marquardt iteration in the style of
 *   InfiniTAM: keep the pose if its cost fell (and relax the damping),
 *   otherwise return to the best pose and damp harder. The cost carries a
 *   motion prior around the prediction (Gaussian, sigma per frame in metres
 *   and radians). The step is solved in the prior-whitened eigenbasis, where
 *   eigenvalues compare like with like, and motions the depth barely
 *   constrains next to the best-constrained one take no step: sliding along
 *   a bare wall or floor stays at the prediction instead of following small
 *   biases in the fused field (solution remapping, Zhang, Kaess and Singh
 *   2016). Measured on ICL-NUIM living room 0: a wall-and-ceiling view has
 *   its weakest motion at 1e-4 of its strongest, furnished views 3e-3 to 6e-3.
 * - `FINISH_WGSL` scores the final pose at the finest level, grades it
 *   (good, poor, failed) and writes the camera the integrate pass reads,
 *   with `skip` set to 1 when the frame must not be fused.
 */

import { CAMERA_STRUCT } from './common'
import { REDUCE_FNS } from './trackAccumulate'
import { GATE_STRUCT, JACOBI_FNS, LEVEL_STRUCT, TRACK_STATE_STRUCT } from './trackCommon'

const POSE_FNS = /* wgsl */ `
fn rotationOf(m: mat4x4<f32>) -> mat3x3<f32> {
  return mat3x3<f32>(m[0].xyz, m[1].xyz, m[2].xyz);
}

fn skew(w: vec3<f32>) -> mat3x3<f32> {
  return mat3x3<f32>(
    vec3<f32>(0.0, w.z, -w.y),
    vec3<f32>(-w.z, 0.0, w.x),
    vec3<f32>(w.y, -w.x, 0.0),
  );
}

fn expRotation(w: vec3<f32>) -> mat3x3<f32> {
  let th = length(w);
  let k = skew(w);
  let k2 = k * k;
  let eye = mat3x3<f32>(vec3<f32>(1.0, 0.0, 0.0), vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(0.0, 0.0, 1.0));
  if (th < 1e-6) { return eye + k + 0.5 * k2; }
  return eye + (sin(th) / th) * k + ((1.0 - cos(th)) / (th * th)) * k2;
}

/** Rotation vector of a rotation matrix. */
fn logRotation(r: mat3x3<f32>) -> vec3<f32> {
  let v = vec3<f32>(r[1].z - r[2].y, r[2].x - r[0].z, r[0].y - r[1].x);
  let s = 0.5 * length(v);
  let c = 0.5 * (r[0].x + r[1].y + r[2].z - 1.0);
  if (s < 1e-7) { return 0.5 * v; }
  return v * (atan2(s, c) / (2.0 * s));
}

/**
 * The twist from the starting pose to 'pose' in the solve's coordinates:
 * the centre is the starting camera position, so the translation part is
 * the plain difference of positions.
 */
fn deviation(pose: mat4x4<f32>) -> array<f32, 6> {
  let v = pose[3].xyz - st.initial[3].xyz;
  let w = logRotation(rotationOf(pose) * transpose(rotationOf(st.initial)));
  return array<f32, 6>(v.x, v.y, v.z, w.x, w.y, w.z);
}

fn priorCost(pose: mat4x4<f32>) -> f32 {
  let d = deviation(pose);
  let t = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  let r = d[3] * d[3] + d[4] * d[4] + d[5] * d[5];
  return 0.5 * (level.priorTranslation * t + level.priorRotation * r);
}

/** T <- (rotation w about centre, then translation v) o T, re-orthonormalised. */
fn applyStep(dx: array<f32, 6>, pose: mat4x4<f32>, centre: vec3<f32>) -> mat4x4<f32> {
  let v = vec3<f32>(dx[0], dx[1], dx[2]);
  let w = vec3<f32>(dx[3], dx[4], dx[5]);
  let rd = expRotation(w);
  let r = rd * rotationOf(pose);
  let t = rd * (pose[3].xyz - centre) + centre + v;
  let c0 = normalize(r[0]);
  let c1 = normalize(r[1] - dot(r[1], c0) * c0);
  let c2 = cross(c0, c1);
  return mat4x4<f32>(vec4<f32>(c0, 0.0), vec4<f32>(c1, 0.0), vec4<f32>(c2, 0.0), vec4<f32>(t, 1.0));
}`

export const BEGIN_LEVEL_WGSL = /* wgsl */ `
${LEVEL_STRUCT}
${TRACK_STATE_STRUCT}
@group(0) @binding(0) var<uniform> level: Level;
@group(0) @binding(1) var<storage, read_write> st: TrackState;

@compute @workgroup_size(1)
fn main() {
  if (level.mode == 1u) {
    st.converged = 0u;
    return;
  }
  if (st.hasBest != 0u) { st.pose = st.best; }
  st.hasBest = 0u;
  st.bestCost = 3.0e38;
  st.lambda = level.lambda0;
  st.converged = 0u;
}`

export const SOLVE_WGSL = /* wgsl */ `
${LEVEL_STRUCT}
${TRACK_STATE_STRUCT}
@group(0) @binding(0) var<uniform> level: Level;
@group(0) @binding(1) var<storage, read> partials: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> st: TrackState;
${REDUCE_FNS}
${JACOBI_FNS}
${POSE_FNS}

fn solve() {
  if (st.converged != 0u) { return; }
  st.iterations += 1u;
  var sums = totals();
  let n = sums[28];
  var accepted = false;
  if (n >= f32(level.minCount)) {
    let cost = (sums[27] + priorCost(st.pose)) / n;
    if (st.hasBest == 0u || cost < st.bestCost) {
      if (st.hasBest != 0u) { st.lambda = max(st.lambda * 0.1, 1e-6); }
      accepted = true;
      st.best = st.pose;
      st.bestCost = cost;
      st.hasBest = 1u;
      for (var k = 0u; k < SUMS; k++) { st.bestSums[k] = sums[k]; }
    }
  }
  if (!accepted) {
    if (st.hasBest == 0u) {
      st.converged = 1u;
      return;
    }
    st.pose = st.best;
    st.lambda = st.lambda * 10.0;
    if (st.lambda > 1e5) {
      st.converged = 1u;
      return;
    }
  }
  // The step at the best pose, in prior-whitened coordinates (W = P^-1/2):
  // (W H W + I) y = -(W g + P^1/2 xi), dx = W y. In the eigenbasis of W H W
  // each eigenvalue is how much the depth says about that motion relative to
  // the prediction. Motions far weaker than the best-constrained one (a slide
  // along a bare wall) take no step and stay predicted: solution remapping.
  var h: array<f32, 32>;
  for (var k = 0u; k < SUMS; k++) { h[k] = st.bestSums[k]; }
  loadHessian(1.0, &h);
  let xi = deviation(st.best);
  var root: array<f32, 6>;
  var bw: array<f32, 6>;
  for (var i = 0u; i < 6u; i++) {
    root[i] = sqrt(select(level.priorRotation, level.priorTranslation, i < 3u));
    bw[i] = h[21u + i] / root[i] + root[i] * xi[i];
  }
  for (var i = 0u; i < 6u; i++) {
    for (var k = 0u; k < 6u; k++) { EA[i * 6u + k] = EA[i * 6u + k] / (root[i] * root[k]); }
  }
  if (level.rotationOnly != 0u) {
    for (var i = 0u; i < 3u; i++) {
      for (var k = 0u; k < 6u; k++) {
        EA[i * 6u + k] = 0.0;
        EA[k * 6u + i] = 0.0;
      }
      bw[i] = 0.0;
    }
  }
  jacobi6();
  var emax = 0.0;
  for (var i = 0u; i < 6u; i++) { emax = max(emax, EA[i * 7u]); }
  var dx: array<f32, 6>;
  for (var i = 0u; i < 6u; i++) {
    let e = EA[i * 7u];
    if (e <= level.degenerate * emax) { continue; }
    var proj = 0.0;
    for (var k = 0u; k < 6u; k++) { proj += EV[k * 6u + i] * bw[k]; }
    let coef = -proj / ((e + 1.0) * (1.0 + st.lambda));
    for (var k = 0u; k < 6u; k++) { dx[k] += coef * EV[k * 6u + i] / root[k]; }
  }
  var largest = 0.0;
  for (var k = 0u; k < 6u; k++) { largest = max(largest, abs(dx[k])); }
  if (largest < level.minStep) {
    st.converged = 1u;
    st.pose = st.best;
    return;
  }
  st.pose = applyStep(dx, st.best, st.centre);
}

@compute @workgroup_size(64)
fn main(@builtin(local_invocation_index) li: u32) {
  reducePartials(li, level.groups);
  if (li == 0u) { solve(); }
}`

export const FINISH_WGSL = /* wgsl */ `
${CAMERA_STRUCT}
${LEVEL_STRUCT}
${GATE_STRUCT}
${TRACK_STATE_STRUCT}
@group(0) @binding(0) var<uniform> level: Level;
@group(0) @binding(1) var<uniform> gate: Gate;
@group(0) @binding(2) var<uniform> cam: Camera;
@group(0) @binding(3) var<storage, read> partials: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read_write> st: TrackState;
@group(0) @binding(5) var<storage, read_write> camOut: Camera;
${REDUCE_FNS}
${JACOBI_FNS}
${POSE_FNS}

fn finish() {
  var sums = totals();
  let n = sums[28];
  let scored = n >= f32(gate.minCount) && (st.hasBest == 0u || sums[27] / n <= st.bestCost);
  if (!scored && st.hasBest != 0u) {
    st.pose = st.best;
    for (var k = 0u; k < SUMS; k++) { sums[k] = st.bestSums[k]; }
  }
  for (var k = 0u; k < SUMS; k++) { st.finalSums[k] = sums[k]; }
  let count = sums[28];
  let pixels = max(sums[29], 1.0);
  let share = count / pixels;
  let freeShare = sums[30] / pixels;
  let rms = sqrt(sums[31] / max(count, 1.0));
  let pose = st.pose;
  let jump = length(pose[3].xyz - st.initial[3].xyz);
  let rel = transpose(rotationOf(st.initial)) * rotationOf(pose);
  let angle = acos(clamp((rel[0].x + rel[1].y + rel[2].z - 1.0) * 0.5, -1.0, 1.0));
  // Conditioning: the weakest direction's data information over the motion
  // prior's, from the eigenvalues of P^-1/2 H P^-1/2. Unit-free: below about
  // 1 the depth says less about that motion than the prediction does.
  var conditioning = 0.0;
  if (count > 0.0) {
    loadHessian(1.0, &sums);
    for (var i = 0u; i < 6u; i++) {
      for (var k = 0u; k < 6u; k++) {
        let pi = select(level.priorRotation, level.priorTranslation, i < 3u);
        let pk = select(level.priorRotation, level.priorTranslation, k < 3u);
        EA[i * 6u + k] = EA[i * 6u + k] / sqrt(pi * pk);
      }
    }
    jacobi6();
    var emin = 3.0e38;
    for (var i = 0u; i < 6u; i++) {
      let e = EA[i * 7u];
      st.eig[i] = e;
      emin = min(emin, e);
    }
    conditioning = max(emin, 0.0);
  }
  st.metrics[0] = share;
  st.metrics[1] = freeShare;
  st.metrics[2] = rms;
  st.metrics[3] = jump;
  st.metrics[4] = angle;
  st.metrics[5] = conditioning;
  st.metrics[6] = count;
  st.metrics[7] = sums[29];
  var status = 0u;
  if (count < f32(gate.minCount) || share < gate.failShare || rms > gate.failRms ||
      freeShare > gate.failFree || jump > gate.maxJump || angle > gate.maxJumpAngle) {
    status = 2u;
  } else if (share < gate.goodShare || rms > gate.goodRms || freeShare > gate.maxFree ||
             conditioning < gate.minConditioning) {
    status = 1u;
  }
  st.status = status;
  let fuse = status == 0u && st.allowFuse != 0u;
  st.fuse = select(0u, 1u, fuse);

  let r = rotationOf(pose);
  let rt = transpose(r);
  let ti = -(rt * pose[3].xyz);
  camOut.camFromWorld = mat4x4<f32>(vec4<f32>(rt[0], 0.0), vec4<f32>(rt[1], 0.0), vec4<f32>(rt[2], 0.0), vec4<f32>(ti, 1.0));
  camOut.worldFromCam = pose;
  camOut.fx = cam.fx;
  camOut.fy = cam.fy;
  camOut.cx = cam.cx;
  camOut.cy = cam.cy;
  camOut.width = cam.width;
  camOut.height = cam.height;
  camOut.skip = select(1u, 0u, fuse);
  camOut.hasColour = cam.hasColour;
}

@compute @workgroup_size(64)
fn main(@builtin(local_invocation_index) li: u32) {
  reducePartials(li, level.groups);
  if (li == 0u) { finish(); }
}`
