/**
 * Per-pixel kernels that turn a raw depth frame into what integrate reads:
 * metres (`convert`), depth steps removed (`edges`), and each pixel's noise
 * confidence (`confidence`). Each mirrors its CPU reference: `fromRawDepth`,
 * `removeDepthEdges`, and `pixelConfidence` with `computeNormals`.
 */

import { CAMERA_STRUCT, FRAME_STRUCT, NOISE_FNS } from './common'

const HEADER = /* wgsl */ `
${CAMERA_STRUCT}
${FRAME_STRUCT}
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<uniform> fp: FrameParams;
`

/** raw (u16 pairs in u32 words) -> metres, 0 outside the depth range. */
export const CONVERT_WGSL = /* wgsl */ `
${HEADER}
@group(0) @binding(2) var<storage, read> raw: array<u32>;
@group(0) @binding(3) var<storage, read_write> depthOut: array<f32>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= cam.width || g.y >= cam.height) { return; }
  let i = g.y * cam.width + g.x;
  let word = raw[i >> 1u];
  let r = select(word & 0xffffu, word >> 16u, (i & 1u) == 1u);
  let z = f32(r) * fp.depthScale;
  depthOut[i] = select(0.0, z, z > 0.0 && z >= fp.minDepth && z <= fp.maxDepth);
}`

/** Zero pixels with a 4-neighbour more than jump + slope z^2 away; copy when edges are off. */
export const EDGES_WGSL = /* wgsl */ `
${HEADER}
@group(0) @binding(2) var<storage, read> depthIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> depthOut: array<f32>;

fn steps(zn: f32, z: f32, limit: f32) -> bool {
  return zn > 0.0 && abs(zn - z) > limit;
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= cam.width || g.y >= cam.height) { return; }
  let w = cam.width;
  let i = g.y * w + g.x;
  let z = depthIn[i];
  if (z <= 0.0 || fp.removeEdges == 0u) {
    depthOut[i] = z;
    return;
  }
  let limit = fp.edgeJump + fp.edgeSlope * z * z;
  var edge = false;
  if (g.x > 0u && steps(depthIn[i - 1u], z, limit)) { edge = true; }
  if (g.x + 1u < w && steps(depthIn[i + 1u], z, limit)) { edge = true; }
  if (g.y > 0u && steps(depthIn[i - w], z, limit)) { edge = true; }
  if (g.y + 1u < cam.height && steps(depthIn[i + w], z, limit)) { edge = true; }
  depthOut[i] = select(z, 0.0, edge);
}`

/** Noise-model confidence per pixel, 0 where no reading or too oblique. */
export const CONFIDENCE_WGSL = /* wgsl */ `
${HEADER}
${NOISE_FNS}
@group(0) @binding(2) var<storage, read> depth: array<f32>;
@group(0) @binding(3) var<storage, read_write> conf: array<f32>;

fn lift(u: u32, v: u32, z: f32) -> vec3<f32> {
  return vec3<f32>((f32(u) - cam.cx) * z / cam.fx, (f32(v) - cam.cy) * z / cam.fy, z);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= cam.width || g.y >= cam.height) { return; }
  let w = cam.width;
  let i = g.y * w + g.x;
  let z = depth[i];
  if (z <= 0.0) {
    conf[i] = 0.0;
    return;
  }
  if (fp.noiseWeighted == 0u) {
    conf[i] = 1.0;
    return;
  }
  // Incidence from central differences, as computeNormals; unknown at the border or a hole.
  var incidence = 0.0;
  var known = false;
  if (g.x > 0u && g.y > 0u && g.x + 1u < w && g.y + 1u < cam.height) {
    let zl = depth[i - 1u];
    let zr = depth[i + 1u];
    let zu = depth[i - w];
    let zd = depth[i + w];
    if (zl > 0.0 && zr > 0.0 && zu > 0.0 && zd > 0.0) {
      let a = lift(g.x + 1u, g.y, zr) - lift(g.x - 1u, g.y, zl);
      let b = lift(g.x, g.y + 1u, zd) - lift(g.x, g.y - 1u, zu);
      let n = -cross(a, b);
      let len = length(n);
      if (len > 0.0) {
        let p = lift(g.x, g.y, z);
        let c = -dot(n / len, p) / length(p);
        incidence = acos(clamp(c, -1.0, 1.0));
        known = true;
      }
    }
  }
  if (known && incidence > fp.maxIncidence) {
    conf[i] = 0.0;
    return;
  }
  let ratio = fp.refSigma / axialSigma(z, select(0.0, incidence, known));
  conf[i] = ratio * ratio;
}`

/**
 * Zero, in place, every pixel whose point lies outside the cylinder above a
 * turntable's platter, as `cropToCylinder`. Runs after edge removal and
 * before confidence, the CPU backend's order.
 */
export const CROP_WGSL = /* wgsl */ `
${CAMERA_STRUCT}
struct CropParams {
  axis: vec3<f32>, radius: f32,
  point: vec3<f32>, minHeight: f32,
  maxHeight: f32, pad0: f32, pad1: f32, pad2: f32,
}
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<uniform> crop: CropParams;
@group(0) @binding(2) var<storage, read_write> depth: array<f32>;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= cam.width || g.y >= cam.height) { return; }
  let i = g.y * cam.width + g.x;
  let z = depth[i];
  if (z <= 0.0) { return; }
  let d = vec3<f32>((f32(g.x) - cam.cx) * z / cam.fx, (f32(g.y) - cam.cy) * z / cam.fy, z) - crop.point;
  let h = dot(d, crop.axis);
  let r = d - h * crop.axis;
  if (h < crop.minHeight || h > crop.maxHeight || dot(r, r) > crop.radius * crop.radius) {
    depth[i] = 0.0;
  }
}`
