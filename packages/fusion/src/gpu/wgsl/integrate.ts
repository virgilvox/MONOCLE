/**
 * Fuse one depth frame into the packed volume: one invocation per voxel over
 * a 3D dispatch of 4x4x4 workgroups, mirroring `TsdfVolume.integrate`.
 *
 * Keep it one invocation per voxel. Microsoft's US 8,587,583 (in force to
 * 2031) claims assigning one thread to each voxel of a plane and sweeping it
 * through the remaining planes; this kernel never does that.
 *
 * Each voxel is one u32: pack2x16float(distance / truncation, weight). Half
 * floats halve the memory traffic of an f32 pair (2 ms against 4.7 ms at
 * 256^3 on the M1) and keep 3 significant digits, ample for a live volume;
 * the offline rebuild works in full precision.
 *
 * The camera's `skip` flag is set by the GPU tracker, which writes the camera
 * this pass reads, when the frame should not be fused.
 *
 * Colour, for a volume that keeps it: one u32 per voxel,
 * pack4x8unorm(r, g, b, n / 255) with n the observations averaged, the
 * layout InfiniTAM keeps (RGB8 and an 8-bit weight). A frame adds its colour
 * only where the voxel sits within `COLOUR_BAND` of the truncation of the
 * measured surface, so colour comes from the surface and not from what lies
 * in front of it. n stops at `MAX_COLOUR_WEIGHT`, so the colour keeps
 * following the latest views a little (lighting changes as the camera
 * moves). A step is a 33rd of the difference, so once n is full a view that
 * differs by less than about 17 levels in 255 no longer moves the stored
 * colour: the price of 8 bits, small for a vertex colour.
 * The colour is that frame's pixel: the image is registered to the depth.
 */

import { CAMERA_STRUCT, FRAME_STRUCT, GRID_STRUCT, VOXEL_FNS } from './common'

/** Colour is fused within this share of the truncation of the surface. */
export const COLOUR_BAND = 0.5
/** Observations a voxel's colour averages at most. */
export const MAX_COLOUR_WEIGHT = 32

const COLOUR_CONSTANTS = /* wgsl */ `
const COLOUR_BAND: f32 = ${COLOUR_BAND.toFixed(3)};
const MAX_COLOUR_WEIGHT: f32 = ${MAX_COLOUR_WEIGHT.toFixed(1)};`

export const INTEGRATE_WGSL = /* wgsl */ `
${CAMERA_STRUCT}
${GRID_STRUCT}
${FRAME_STRUCT}
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<uniform> grid: Grid;
@group(0) @binding(2) var<uniform> fp: FrameParams;
@group(0) @binding(3) var<storage, read> depth: array<f32>;
@group(0) @binding(4) var<storage, read> conf: array<f32>;
@group(0) @binding(5) var<storage, read_write> vol: array<u32>;
@group(0) @binding(6) var<storage, read> colourFrame: array<u32>;
@group(0) @binding(7) var<storage, read_write> colourVol: array<u32>;
${VOXEL_FNS}
${COLOUR_CONSTANTS}

fn readDepth(x: f32, y: f32, u: i32, v: i32) -> f32 {
  let w = i32(cam.width);
  let h = i32(cam.height);
  let nearest = depth[v * w + u];
  if (fp.bilinear == 0u || nearest <= 0.0) { return nearest; }
  let x0 = i32(floor(x));
  let y0 = i32(floor(y));
  if (x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h) { return nearest; }
  let i = y0 * w + x0;
  let d00 = depth[i];
  let d10 = depth[i + 1];
  let d01 = depth[i + w];
  let d11 = depth[i + w + 1];
  let lo = min(min(d00, d10), min(d01, d11));
  let hi = max(max(d00, d10), max(d01, d11));
  if (lo <= 0.0 || hi - lo > fp.bilinearAgreement) { return nearest; }
  let fx = x - f32(x0);
  let fy = y - f32(y0);
  let top = d00 + fx * (d10 - d00);
  let bottom = d01 + fx * (d11 - d01);
  return top + fy * (bottom - top);
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  // The tracker sets skip when a frame failed its quality gate.
  if (cam.skip != 0u || any(g >= grid.dims)) { return; }
  let p = (cam.camFromWorld * vec4<f32>(voxelCentre(g), 1.0)).xyz;
  if (p.z <= 1e-6) { return; }
  let x = cam.fx * p.x / p.z + cam.cx;
  let y = cam.fy * p.y / p.z + cam.cy;
  let u = i32(floor(x + 0.5));
  let v = i32(floor(y + 0.5));
  if (u < 0 || v < 0 || u >= i32(cam.width) || v >= i32(cam.height)) { return; }
  let c = conf[v * i32(cam.width) + u];
  if (c <= 0.0) { return; }
  let measured = readDepth(x, y, u, v);
  if (measured <= 0.0) { return; }
  let sdf = measured - p.z;
  if (sdf < -fp.truncation) { return; }
  var w = c;
  if (fp.behindDecay == 1u && sdf < -fp.epsilon) {
    let fall = (fp.truncation + sdf) / max(1e-9, fp.truncation - fp.epsilon);
    if (fall <= 0.0) { return; }
    w = fall * c;
  }
  let value = min(1.0, sdf / fp.truncation);
  let index = voxelIndex(g);
  let old = unpack2x16float(vol[index]);
  let total = old.y + w;
  vol[index] = pack2x16float(vec2<f32>((old.x * old.y + value * w) / total, min(total, fp.maxWeight)));
  if (cam.hasColour != 0u && abs(sdf) < COLOUR_BAND * fp.truncation) {
    let seen = unpack4x8unorm(colourVol[index]);
    let n = round(seen.w * 255.0);
    let rgb = unpack4x8unorm(colourFrame[v * i32(cam.width) + u]).xyz;
    let mixed = (seen.xyz * n + rgb) / (n + 1.0);
    colourVol[index] = pack4x8unorm(vec4<f32>(mixed, min(n + 1.0, MAX_COLOUR_WEIGHT) / 255.0));
  }
}`

/**
 * Set every voxel to unobserved: distance 1, weight 0, and no colour. A
 * volume without colour binds a one-word colour buffer, left alone.
 */
export const CLEAR_VOLUME_WGSL = /* wgsl */ `
${GRID_STRUCT}
@group(0) @binding(0) var<uniform> grid: Grid;
@group(0) @binding(1) var<storage, read_write> vol: array<u32>;
@group(0) @binding(2) var<storage, read_write> colourVol: array<u32>;
${VOXEL_FNS}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (any(g >= grid.dims)) { return; }
  let index = voxelIndex(g);
  vol[index] = pack2x16float(vec2<f32>(1.0, 0.0));
  if (index < arrayLength(&colourVol)) { colourVol[index] = 0u; }
}`
