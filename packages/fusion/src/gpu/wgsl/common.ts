/**
 * WGSL shared by the kernels: the uniform structs (laid out to match
 * `uniforms.ts`), packed voxel access, and the noise model. Each kernel is its
 * own module that pastes in what it needs, so every module declares exactly
 * the bindings it uses and 'auto' pipeline layouts stay valid.
 *
 * Rounding: WGSL's round() sends halves to even, JavaScript's Math.round sends
 * them up, so pixel lookups use floor(x + 0.5) to match the CPU reference.
 */

/**
 * The camera a frame is fused from. `skip` is set by the GPU tracker when the
 * frame must not be fused; `hasColour` says the frame's colour image is in
 * the colour buffer, for a volume that keeps colour.
 */
export const CAMERA_STRUCT = /* wgsl */ `
struct Camera {
  camFromWorld: mat4x4<f32>,
  worldFromCam: mat4x4<f32>,
  fx: f32, fy: f32, cx: f32, cy: f32,
  width: u32, height: u32, skip: u32, hasColour: u32,
}`

export const GRID_STRUCT = /* wgsl */ `
struct Grid {
  origin: vec3<f32>,
  voxel: f32,
  dims: vec3<u32>,
  pad: u32,
}`

export const FRAME_STRUCT = /* wgsl */ `
struct FrameParams {
  depthScale: f32, minDepth: f32, maxDepth: f32, edgeJump: f32,
  edgeSlope: f32, removeEdges: u32, truncation: f32, maxWeight: f32,
  epsilon: f32, behindDecay: u32, noiseWeighted: u32, maxIncidence: f32,
  bilinear: u32, bilinearAgreement: f32, refSigma: f32, pad: f32,
}`

export const MESH_STRUCT = /* wgsl */ `
struct MeshParams {
  minWeight: f32, crop: u32, maxVertices: u32, maxTriangles: u32,
  cropMin: vec3<f32>, pad0: f32,
  cropMax: vec3<f32>, pad1: f32,
}`

/** Voxel index and packed (distance, weight) access; needs `grid` and `vol` bound. */
export const VOXEL_FNS = /* wgsl */ `
fn voxelIndex(i: vec3<u32>) -> u32 {
  return (i.z * grid.dims.y + i.y) * grid.dims.x + i.x;
}
fn voxelCentre(i: vec3<u32>) -> vec3<f32> {
  return grid.origin + (vec3<f32>(i) + vec3<f32>(0.5)) * grid.voxel;
}`

/** Nguyen et al. 2012 axial noise, metres. */
export const NOISE_FNS = /* wgsl */ `
const HALF_PI: f32 = 1.5707963267948966;
fn axialSigma(z: f32, incidence: f32) -> f32 {
  let d = z - 0.4;
  var sigma = 0.0012 + 0.0019 * d * d;
  if (incidence > 0.0) {
    let t = min(incidence, HALF_PI - 1e-3);
    let q = t / (HALF_PI - t);
    sigma += (0.0001 / sqrt(z)) * q * q;
  }
  return sigma;
}`

/**
 * Trilinear sample of the packed volume at world point p, mirroring
 * `sampleSdf`: valid only when all eight corners are observed. Returns
 * (distance in metres, gradient xyz) in a vec4 and sets *ok.
 */
export const SAMPLE_FNS = /* wgsl */ `
fn sampleSdf(p: vec3<f32>, truncation: f32, ok: ptr<function, bool>) -> vec4<f32> {
  let g = (p - grid.origin) / grid.voxel - vec3<f32>(0.5);
  let fi = floor(g);
  *ok = false;
  if (any(fi < vec3<f32>(0.0)) || any(fi >= vec3<f32>(grid.dims) - vec3<f32>(1.0))) {
    return vec4<f32>(0.0);
  }
  let i = vec3<u32>(fi);
  let f = g - fi;
  let sx = 1u;
  let sy = grid.dims.x;
  let sz = grid.dims.x * grid.dims.y;
  let b = voxelIndex(i);
  let v000 = unpack2x16float(vol[b]);
  let v100 = unpack2x16float(vol[b + sx]);
  let v010 = unpack2x16float(vol[b + sy]);
  let v110 = unpack2x16float(vol[b + sy + sx]);
  let v001 = unpack2x16float(vol[b + sz]);
  let v101 = unpack2x16float(vol[b + sz + sx]);
  let v011 = unpack2x16float(vol[b + sz + sy]);
  let v111 = unpack2x16float(vol[b + sz + sy + sx]);
  let minW = min(min(min(v000.y, v100.y), min(v010.y, v110.y)), min(min(v001.y, v101.y), min(v011.y, v111.y)));
  if (minW <= 0.0) {
    return vec4<f32>(0.0);
  }
  *ok = true;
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
}`
