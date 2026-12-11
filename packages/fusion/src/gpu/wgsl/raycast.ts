/**
 * The live preview: one invocation per preview pixel marches its ray through
 * the packed volume, mirroring the CPU `raycast`, and writes the depth it hit
 * and a shaded colour. Drawing only: nothing here feeds pose estimation.
 */

import { CAMERA_STRUCT, GRID_STRUCT, SAMPLE_FNS, VOXEL_FNS } from './common'

export const RAYCAST_WGSL = /* wgsl */ `
${CAMERA_STRUCT}
${GRID_STRUCT}
struct RayParams { truncation: f32, maxSteps: u32, pad0: u32, pad1: u32 }
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<uniform> grid: Grid;
@group(0) @binding(2) var<uniform> rp: RayParams;
@group(0) @binding(3) var<storage, read> vol: array<u32>;
@group(0) @binding(4) var<storage, read_write> depthOut: array<f32>;
@group(0) @binding(5) var image: texture_storage_2d<rgba8unorm, write>;
${VOXEL_FNS}
${SAMPLE_FNS}

// Entry and exit of the ray o + t d through the grid's box; (1, 0) when it misses.
fn boxSpan(o: vec3<f32>, d: vec3<f32>) -> vec2<f32> {
  let lo = grid.origin;
  let hi = grid.origin + vec3<f32>(grid.dims) * grid.voxel;
  var enter = 0.0;
  var exit = 1e30;
  for (var a = 0u; a < 3u; a++) {
    if (abs(d[a]) < 1e-12) {
      if (o[a] < lo[a] || o[a] > hi[a]) { return vec2<f32>(1.0, 0.0); }
      continue;
    }
    var t0 = (lo[a] - o[a]) / d[a];
    var t1 = (hi[a] - o[a]) / d[a];
    if (t0 > t1) { let s = t0; t0 = t1; t1 = s; }
    enter = max(enter, t0);
    exit = min(exit, t1);
  }
  return vec2<f32>(enter, exit);
}

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= cam.width || g.y >= cam.height) { return; }
  let i = g.y * cam.width + g.x;
  let m = cam.worldFromCam;
  let o = m[3].xyz;
  // Direction for unit camera z, so t is depth along the camera axis.
  let c = vec3<f32>((f32(g.x) - cam.cx) / cam.fx, (f32(g.y) - cam.cy) / cam.fy, 1.0);
  let d = (m * vec4<f32>(c, 0.0)).xyz;
  let span = boxSpan(o, d);
  var hitDepth = 0.0;
  var shade = 0.0;
  if (span.x < span.y) {
    let scale = length(d);
    let s = grid.voxel;
    var t = span.x + s / scale;
    var havePrevious = false;
    var previous = 0.0;
    var previousT = t;
    for (var n = 0u; n < rp.maxSteps && t < span.y; n++) {
      var ok = false;
      let sample = sampleSdf(o + d * t, rp.truncation, &ok);
      if (!ok) {
        havePrevious = false;
        t += s / scale;
        continue;
      }
      let dist = sample.x;
      if (havePrevious && previous > 0.0 && dist <= 0.0) {
        let hit = previousT + (t - previousT) * previous / (previous - dist);
        hitDepth = hit;
        var okHit = false;
        let atHit = sampleSdf(o + d * hit, rp.truncation, &okHit);
        let grad = atHit.yzw;
        let gl = length(grad);
        if (okHit && gl > 0.0) {
          shade = max(0.0, -dot(grad, d) / (gl * scale));
        }
        break;
      }
      havePrevious = true;
      previous = dist;
      previousT = t;
      t += max(0.5 * s, dist) / scale;
    }
  }
  depthOut[i] = hitDepth;
  // A warm grey surface on a dark background; slightly lit floor so empty is visible.
  let lit = 0.18 + 0.82 * shade;
  let colour = select(vec4<f32>(0.07, 0.07, 0.08, 1.0), vec4<f32>(lit * 0.93, lit * 0.9, lit * 0.84, 1.0), hitDepth > 0.0);
  textureStore(image, vec2<i32>(g.xy), colour);
}`
