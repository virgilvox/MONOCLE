/**
 * The tracking pyramid: edge-aware halving (the GPU twin of `halve` in
 * camera/preprocess.ts) and a small bilateral filter at the finest tracking
 * level. Neither ever averages across a depth step, so a near object and the
 * wall behind it stay apart.
 *
 * The step limit grows with depth (base + slope z^2), because the sensor's
 * noise and quantisation do: 3 cm at 1 m is a step, 3 cm at 4 m is noise.
 */

const HALVE_STRUCT = /* wgsl */ `
struct Halve {
  inWidth: u32, inHeight: u32, stepBase: f32, stepSlope: f32,
}`

export const HALVE_WGSL = /* wgsl */ `
${HALVE_STRUCT}
@group(0) @binding(0) var<uniform> hp: Halve;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  let w = hp.inWidth >> 1u;
  let h = hp.inHeight >> 1u;
  if (g.x >= w || g.y >= h) { return; }
  let i = 2u * g.y * hp.inWidth + 2u * g.x;
  var block = array<f32, 4>(src[i], src[i + 1u], src[i + hp.inWidth], src[i + hp.inWidth + 1u]);
  var first = 0.0;
  for (var k = 0u; k < 4u; k++) {
    if (first == 0.0 && block[k] > 0.0) { first = block[k]; }
  }
  var result = 0.0;
  if (first > 0.0) {
    let limit = hp.stepBase + hp.stepSlope * first * first;
    var sum = 0.0;
    var n = 0.0;
    for (var k = 0u; k < 4u; k++) {
      let z = block[k];
      if (z > 0.0 && abs(z - first) <= limit) {
        sum += z;
        n += 1.0;
      }
    }
    result = sum / n;
  }
  dst[g.y * w + g.x] = result;
}`

const BILATERAL_STRUCT = /* wgsl */ `
struct Bilateral {
  width: u32, height: u32, radius: i32, sigmaSpace: f32,
  sigmaBase: f32, sigmaSlope: f32, pad0: f32, pad1: f32,
}`

export const BILATERAL_WGSL = /* wgsl */ `
${BILATERAL_STRUCT}
@group(0) @binding(0) var<uniform> bp: Bilateral;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= bp.width || g.y >= bp.height) { return; }
  let w = i32(bp.width);
  let h = i32(bp.height);
  let x = i32(g.x);
  let y = i32(g.y);
  let z = src[y * w + x];
  if (z <= 0.0) {
    dst[y * w + x] = 0.0;
    return;
  }
  let sd = bp.sigmaBase + bp.sigmaSlope * z * z;
  let cut = 3.0 * sd;
  let is = -0.5 / (bp.sigmaSpace * bp.sigmaSpace);
  let id = -0.5 / (sd * sd);
  var sum = 0.0;
  var total = 0.0;
  for (var dy = -bp.radius; dy <= bp.radius; dy++) {
    let yy = y + dy;
    if (yy < 0 || yy >= h) { continue; }
    for (var dx = -bp.radius; dx <= bp.radius; dx++) {
      let xx = x + dx;
      if (xx < 0 || xx >= w) { continue; }
      let zn = src[yy * w + xx];
      let dz = zn - z;
      if (zn <= 0.0 || abs(dz) > cut) { continue; }
      let wt = exp(f32(dx * dx + dy * dy) * is + dz * dz * id);
      sum += wt * zn;
      total += wt;
    }
  }
  dst[y * w + x] = sum / total;
}`
