/**
 * One Gauss-Newton pass of point-to-SDF tracking (Bylow 2013, Canelhas 2013):
 * every pixel of a pyramid level is lifted to 3D, moved into the volume by
 * the pose being tried, and looked up in the fused TSDF. A point on the
 * surface reads 0, so the residual is the distance read there.
 *
 * The Jacobian is taken for a rotation about `centre` (the predicted camera
 * position) and a translation: for q = T p and d = q - centre,
 * J = [grad D(q), d x grad D(q)]. Rotating about the camera instead of the
 * volume origin keeps rotation and translation nearly decoupled.
 *
 * Each residual r is scaled by the sensor's axial noise at its depth (with a
 * floor) and weighted by Cauchy's function, so flying pixels, hands and
 * moved objects pull little. Each workgroup reduces its 16x16 pixels to the
 * 32 sums described in `trackCommon.ts`.
 *
 * With a registered colour frame, each pixel also adds a photometric
 * residual against the last frame that tracked (Steinbrucker, Sturm and
 * Cremers 2011; Kerl, Sturm and Cremers 2013): the pixel's 3D point, moved
 * by the pose being tried, is projected into that reference image, and the
 * residual is the brightness difference. Depth leaves a bare wall's slide
 * unconstrained; its faint texture does not. The colour residual uses the
 * same Jacobian form, J = [g, d x g], with g the image gradient carried back
 * to world space, and is scaled by its own noise and weight. It adds only
 * to the solve, never to the residual counts the grade reads.
 *
 * The preview raycast never feeds this: the model is the volume itself, and
 * the reference image is an input frame.
 */

import { GRID_STRUCT, NOISE_FNS, VOXEL_FNS } from './common'
import { LEVEL_STRUCT, PHOTO_STRUCT, TRACK_STATE_STRUCT } from './trackCommon'

export const ACCUMULATE_WGSL = /* wgsl */ `
${GRID_STRUCT}
${LEVEL_STRUCT}
${TRACK_STATE_STRUCT}
${PHOTO_STRUCT}
@group(0) @binding(0) var<uniform> grid: Grid;
@group(0) @binding(1) var<uniform> level: Level;
@group(0) @binding(2) var<storage, read> vol: array<u32>;
@group(0) @binding(3) var<storage, read> depth: array<f32>;
@group(0) @binding(4) var<storage, read> st: TrackState;
@group(0) @binding(5) var<storage, read_write> partials: array<vec4<f32>>;
@group(0) @binding(6) var<uniform> photo: Photo;
@group(0) @binding(7) var<storage, read> curImage: array<vec4<f32>>;
@group(0) @binding(8) var<storage, read> refImage: array<vec4<f32>>;
${VOXEL_FNS}
${NOISE_FNS}

/**
 * Trilinear lookup for tracking: distance (metres) and gradient, like
 * 'sampleSdf', plus the largest |normalised value| of the eight corners. A
 * corner at the band's clamp holds no distance, only "far", so lookups that
 * touch one give a wrong value and gradient (Canelhas 2013 rejects them).
 */
fn sampleTrack(p: vec3<f32>, truncation: f32, ok: ptr<function, bool>, sat: ptr<function, f32>) -> vec4<f32> {
  let g = (p - grid.origin) / grid.voxel - vec3<f32>(0.5);
  let fi = floor(g);
  *ok = false;
  if (any(fi < vec3<f32>(0.0)) || any(fi >= vec3<f32>(grid.dims) - vec3<f32>(1.0))) {
    return vec4<f32>(0.0);
  }
  let i = vec3<u32>(fi);
  let f = g - fi;
  let sy = grid.dims.x;
  let sz = grid.dims.x * grid.dims.y;
  let b = voxelIndex(i);
  let v000 = unpack2x16float(vol[b]);
  let v100 = unpack2x16float(vol[b + 1u]);
  let v010 = unpack2x16float(vol[b + sy]);
  let v110 = unpack2x16float(vol[b + sy + 1u]);
  let v001 = unpack2x16float(vol[b + sz]);
  let v101 = unpack2x16float(vol[b + sz + 1u]);
  let v011 = unpack2x16float(vol[b + sz + sy]);
  let v111 = unpack2x16float(vol[b + sz + sy + 1u]);
  let minW = min(min(min(v000.y, v100.y), min(v010.y, v110.y)), min(min(v001.y, v101.y), min(v011.y, v111.y)));
  if (minW <= 0.0) { return vec4<f32>(0.0); }
  *ok = true;
  *sat = max(
    max(max(abs(v000.x), abs(v100.x)), max(abs(v010.x), abs(v110.x))),
    max(max(abs(v001.x), abs(v101.x)), max(abs(v011.x), abs(v111.x))),
  );
  let c00 = v000.x + f.x * (v100.x - v000.x);
  let c10 = v010.x + f.x * (v110.x - v010.x);
  let c01 = v001.x + f.x * (v101.x - v001.x);
  let c11 = v011.x + f.x * (v111.x - v011.x);
  let c0 = c00 + f.y * (c10 - c00);
  let c1 = c01 + f.y * (c11 - c01);
  let value = c0 + f.z * (c1 - c0);
  let dx0 = (1.0 - f.y) * (v100.x - v000.x) + f.y * (v110.x - v010.x);
  let dx1 = (1.0 - f.y) * (v101.x - v001.x) + f.y * (v111.x - v011.x);
  let ddx = (1.0 - f.z) * dx0 + f.z * dx1;
  let ddy = (1.0 - f.z) * (c10 - c00) + f.z * (c11 - c01);
  let ddz = c1 - c0;
  let scale = truncation / grid.voxel;
  return vec4<f32>(value * truncation, ddx * scale, ddy * scale, ddz * scale);
}

var<workgroup> scratch: array<array<vec4<f32>, 8>, 64>;

/** Add w J^T J and w J^T r for J = [g, (q - centre) x g]; the cost is the caller's. */
fn addJacobian(g: vec3<f32>, q: vec3<f32>, r: f32, w: f32, s: ptr<function, array<vec4<f32>, 8>>) {
  let rot = cross(q - st.centre, g);
  var t = g;
  if (level.rotationOnly != 0u) { t = vec3<f32>(0.0); }
  let j0 = t.x;
  let j1 = t.y;
  let j2 = t.z;
  let j3 = rot.x;
  let j4 = rot.y;
  let j5 = rot.z;
  let a0 = w * j0;
  let a1 = w * j1;
  let a2 = w * j2;
  let a3 = w * j3;
  let a4 = w * j4;
  let a5 = w * j5;
  (*s)[0] += vec4<f32>(a0 * j0, a0 * j1, a0 * j2, a0 * j3);
  (*s)[1] += vec4<f32>(a0 * j4, a0 * j5, a1 * j1, a1 * j2);
  (*s)[2] += vec4<f32>(a1 * j3, a1 * j4, a1 * j5, a2 * j2);
  (*s)[3] += vec4<f32>(a2 * j3, a2 * j4, a2 * j5, a3 * j3);
  (*s)[4] += vec4<f32>(a3 * j4, a3 * j5, a4 * j4, a4 * j5);
  (*s)[5] += vec4<f32>(a5 * j5, a0 * r, a1 * r, a2 * r);
  (*s)[6] += vec4<f32>(a3 * r, a4 * r, a5 * r, 0.0);
}

/**
 * The colour residual of pixel (x, y), whose point is q in the world: the
 * reference image's brightness where q lands, scaled by the exposure gain,
 * minus this pixel's. Skipped where q falls outside the reference or behind
 * something the reference saw in front of it.
 */
fn addPhoto(x: u32, y: u32, q: vec3<f32>, s: ptr<function, array<vec4<f32>, 8>>) {
  let qr = (photo.refFromWorld * vec4<f32>(q, 1.0)).xyz;
  if (qr.z <= 0.05) { return; }
  let iz = 1.0 / qr.z;
  let u = level.fx * qr.x * iz + level.cx;
  let v = level.fy * qr.y * iz + level.cy;
  if (u < 0.0 || v < 0.0 || u >= f32(level.width - 1u) || v >= f32(level.height - 1u)) { return; }
  let x0 = u32(u);
  let y0 = u32(v);
  let fu = u - f32(x0);
  let fv = v - f32(y0);
  let i = y0 * level.width + x0;
  let a = refImage[i];
  let b = refImage[i + 1u];
  let c = refImage[i + level.width];
  let d = refImage[i + level.width + 1u];
  let zs = vec4<f32>(a.w, b.w, c.w, d.w);
  let tol = photo.depthBase + photo.depthSlope * qr.z * qr.z;
  if (any(zs <= vec4<f32>(0.0)) || any(abs(zs - vec4<f32>(qr.z)) > vec4<f32>(tol))) { return; }
  let m = mix(mix(a, b, fu), mix(c, d, fu), fv);
  let r = photo.gain * m.x - curImage[y * level.width + x].x;
  let gu = photo.gain * m.y * level.fx;
  let gv = photo.gain * m.z * level.fy;
  let dq = vec3<f32>(gu * iz, gv * iz, -(gu * qr.x + gv * qr.y) * iz * iz);
  let rot = mat3x3<f32>(photo.refFromWorld[0].xyz, photo.refFromWorld[1].xyz, photo.refFromWorld[2].xyz);
  // dq * rot is rot^T dq: the gradient carried from the reference camera to the world.
  let g = dq * rot;
  let sk = r / (photo.sigma * level.robustK);
  let w = photo.weight / ((1.0 + sk * sk) * photo.sigma * photo.sigma);
  addJacobian(g, q, r, w, s);
  (*s)[6].w += photo.weight * 0.5 * level.robustK * level.robustK * log(1.0 + sk * sk);
}

// The 32 sums live in 8 vec4 registers, indexed only by constants, so the
// compiler keeps them out of memory. Packed order (see trackCommon.ts):
// H00 H01 H02 H03 | H04 H05 H11 H12 | H13 H14 H15 H22 | H23 H24 H25 H33 |
// H34 H35 H44 H45 | H55 g0 g1 g2 | g3 g4 g5 cost | count depth free r2
fn addPixel(x: u32, y: u32, s: ptr<function, array<vec4<f32>, 8>>) {
  if (x >= level.width || y >= level.height) { return; }
  let z = depth[y * level.width + x];
  if (z <= 0.0 || z > level.maxDepth) { return; }
  let pc = vec3<f32>((f32(x) - level.cx) * z / level.fx, (f32(y) - level.cy) * z / level.fy, z);
  let q = (st.pose * vec4<f32>(pc, 1.0)).xyz;
  if (photo.enabled != 0u) { addPhoto(x, y, q, s); }
  // The shares count only pixels whose point lands in the volume: the room
  // behind a scanned object is not a poor fit, only somewhere not modelled.
  let cell = (q - grid.origin) / grid.voxel;
  if (any(cell < vec3<f32>(0.0)) || any(cell >= vec3<f32>(grid.dims))) { return; }
  (*s)[7].y += 1.0;
  var ok = false;
  var sat = 0.0;
  let smp = sampleTrack(q, level.truncation, &ok, &sat);
  if (!ok) { return; }
  if (smp.x >= level.band) {
    (*s)[7].z += 1.0;
    return;
  }
  if (smp.x <= -level.band || sat >= level.saturation) { return; }
  let gn = length(smp.yzw);
  if (gn < level.minGradient || gn > level.maxGradient) { return; }
  // The volume stores projective distances: on a surface seen at angle t
  // from the ray they read 1/cos(t) times the true distance, gradient
  // included. Dividing both by the gradient's length gives every surface
  // the same footing, as a point-to-plane distance would.
  let r = smp.x / gn;
  var sigma = level.sigmaFloor;
  if (level.noiseWeighted != 0u) { sigma = max(sigma, axialSigma(z, 0.0)); }
  let sk = r / (sigma * level.robustK);
  let w = 1.0 / ((1.0 + sk * sk) * sigma * sigma);
  addJacobian(smp.yzw / gn, q, r, w, s);
  (*s)[6].w += 0.5 * level.robustK * level.robustK * log(1.0 + sk * sk);
  (*s)[7] += vec4<f32>(1.0, 0.0, 0.0, r * r);
}

// Each thread takes four pixels 8 apart, so a workgroup of 8x8 covers 16x16.
@compute @workgroup_size(8, 8, 1)
fn main(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(local_invocation_index) li: u32,
  @builtin(workgroup_id) wg: vec3<u32>,
  @builtin(num_workgroups) nwg: vec3<u32>,
) {
  var s: array<vec4<f32>, 8>;
  if (st.converged == 0u) {
    let x = wg.x * 16u + lid.x;
    let y = wg.y * 16u + lid.y;
    addPixel(x, y, &s);
    addPixel(x + 8u, y, &s);
    addPixel(x, y + 8u, &s);
    addPixel(x + 8u, y + 8u, &s);
  }
  for (var k = 0u; k < 8u; k++) { scratch[li][k] = s[k]; }
  workgroupBarrier();
  for (var stride = 32u; stride > 0u; stride = stride >> 1u) {
    if (li < stride) {
      for (var k = 0u; k < 8u; k++) { scratch[li][k] += scratch[li + stride][k]; }
    }
    workgroupBarrier();
  }
  if (li == 0u) {
    let base = (wg.y * nwg.x + wg.x) * 8u;
    for (var k = 0u; k < 8u; k++) { partials[base + k] = scratch[0][k]; }
  }
}`

/**
 * Sum a level's per-workgroup partials in one workgroup of 64; `totals()`
 * then gives thread 0 the 32 sums as floats.
 */
export const REDUCE_FNS = /* wgsl */ `
var<workgroup> scratch: array<array<vec4<f32>, 8>, 64>;

fn reducePartials(li: u32, groups: u32) {
  var c: array<vec4<f32>, 8>;
  for (var p = li; p < groups; p += 64u) {
    for (var k = 0u; k < 8u; k++) { c[k] += partials[p * 8u + k]; }
  }
  for (var k = 0u; k < 8u; k++) { scratch[li][k] = c[k]; }
  workgroupBarrier();
  for (var stride = 32u; stride > 0u; stride = stride >> 1u) {
    if (li < stride) {
      for (var k = 0u; k < 8u; k++) { scratch[li][k] += scratch[li + stride][k]; }
    }
    workgroupBarrier();
  }
}

fn totals() -> array<f32, 32> {
  var out: array<f32, 32>;
  for (var k = 0u; k < 8u; k++) {
    let v = scratch[0][k];
    out[k * 4u] = v.x;
    out[k * 4u + 1u] = v.y;
    out[k * 4u + 2u] = v.z;
    out[k * 4u + 3u] = v.w;
  }
  return out;
}`
