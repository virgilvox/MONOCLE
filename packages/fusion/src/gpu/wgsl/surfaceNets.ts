/**
 * Surface nets on the GPU, mirroring `extractSurfaceNets`: a cell pass that
 * appends one vertex per surface-crossing cell (all eight corners observed),
 * then a quad pass that joins the four cells around each crossing edge, with
 * the same winding as the CPU version. Only the mesh is read back.
 *
 * `cellVertex` holds vertex index + 1 per cell (0 = none) and must be cleared
 * before the cell pass; `counters` [0] vertices, [1] triangles.
 *
 * The cell pass also colours each vertex from the colour volume: the mean of
 * its cell's corners, weighted by how often each was seen, packed as
 * pack4x8unorm with alpha 1, or 0 where no corner has colour. A volume that
 * keeps no colour binds a one-word buffer, which reads as none.
 */

import { GRID_STRUCT, MESH_STRUCT, VOXEL_FNS } from './common'

const HEADER = /* wgsl */ `
${GRID_STRUCT}
${MESH_STRUCT}
@group(0) @binding(0) var<uniform> grid: Grid;
@group(0) @binding(1) var<uniform> mp: MeshParams;
@group(0) @binding(2) var<storage, read> vol: array<u32>;
@group(0) @binding(3) var<storage, read_write> counters: array<atomic<u32>, 4>;
@group(0) @binding(4) var<storage, read_write> cellVertex: array<u32>;
${VOXEL_FNS}

fn observed(i: vec3<u32>) -> bool {
  return unpack2x16float(vol[voxelIndex(i)]).y > mp.minWeight;
}
fn value(i: vec3<u32>) -> f32 {
  return unpack2x16float(vol[voxelIndex(i)]).x;
}
`

export const SURFACE_CELLS_WGSL = /* wgsl */ `
${HEADER}
@group(0) @binding(5) var<storage, read_write> vertices: array<vec4<f32>>;
@group(0) @binding(6) var<storage, read_write> vertexCell: array<u32>;
@group(0) @binding(7) var<storage, read> colourVol: array<u32>;
@group(0) @binding(8) var<storage, read_write> vertexColour: array<u32>;

fn cellColour(g: vec3<u32>) -> u32 {
  var rgb = vec3<f32>(0.0);
  var seen = 0.0;
  for (var k = 0u; k < 8u; k++) {
    let index = voxelIndex(g + vec3<u32>(k & 1u, (k >> 1u) & 1u, k >> 2u));
    if (index >= arrayLength(&colourVol)) { continue; }
    let c = unpack4x8unorm(colourVol[index]);
    rgb += c.xyz * c.w;
    seen += c.w;
  }
  if (seen <= 0.0) { return 0u; }
  return pack4x8unorm(vec4<f32>(rgb / seen, 1.0));
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (any(g + vec3<u32>(1u) >= grid.dims)) { return; }
  var v: array<f32, 8>;
  var inside = 0u;
  for (var k = 0u; k < 8u; k++) {
    let corner = g + vec3<u32>(k & 1u, (k >> 1u) & 1u, k >> 2u);
    if (!observed(corner)) { return; }
    v[k] = value(corner);
    if (v[k] < 0.0) { inside |= 1u << k; }
  }
  if (inside == 0u || inside == 255u) { return; }
  var sum = vec3<f32>(0.0);
  var count = 0.0;
  for (var a = 0u; a < 8u; a++) {
    for (var b = 0u; b < 3u; b++) {
      let c = a | (1u << b);
      if (c == a) { continue; }
      if (((inside >> a) & 1u) == ((inside >> c) & 1u)) { continue; }
      let t = v[a] / (v[a] - v[c]);
      let pa = vec3<f32>(f32(a & 1u), f32((a >> 1u) & 1u), f32(a >> 2u));
      let pc = vec3<f32>(f32(c & 1u), f32((c >> 1u) & 1u), f32(c >> 2u));
      sum += pa + t * (pc - pa);
      count += 1.0;
    }
  }
  let p = grid.origin + (vec3<f32>(g) + vec3<f32>(0.5) + sum / count) * grid.voxel;
  if (mp.crop == 1u && (any(p < mp.cropMin) || any(p > mp.cropMax))) { return; }
  let index = atomicAdd(&counters[0], 1u);
  if (index >= mp.maxVertices) { return; }
  cellVertex[voxelIndex(g)] = index + 1u;
  vertices[index] = vec4<f32>(p, 1.0);
  vertexCell[index] = voxelIndex(g);
  vertexColour[index] = cellColour(g);
}`

export const SURFACE_QUADS_WGSL = /* wgsl */ `
${HEADER}
@group(0) @binding(5) var<storage, read> vertexCell: array<u32>;
@group(0) @binding(6) var<storage, read_write> triangles: array<u32>;

@compute @workgroup_size(256, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let count = min(atomicLoad(&counters[0]), mp.maxVertices);
  let vi = gid.x + gid.y * 65535u * 256u;
  if (vi >= count) { return; }
  let ci = vertexCell[vi];
  let nx = grid.dims.x;
  let ny = grid.dims.y;
  let p = vec3<u32>(ci % nx, (ci / nx) % ny, ci / (nx * ny));
  if (!observed(p)) { return; }
  let s0 = value(p) < 0.0;
  for (var a = 0u; a < 3u; a++) {
    var q = p;
    q[a] += 1u;
    if (q[a] >= grid.dims[a]) { continue; }
    if (!observed(q) || (value(q) < 0.0) == s0) { continue; }
    let b = (a + 1u) % 3u;
    let c = (a + 2u) % 3u;
    if (p[b] == 0u || p[c] == 0u) { continue; }
    var pb = p;
    pb[b] -= 1u;
    var pc = p;
    pc[c] -= 1u;
    var pbc = pb;
    pbc[c] -= 1u;
    let i0 = cellVertex[voxelIndex(p)];
    let i1 = cellVertex[voxelIndex(pb)];
    let i2 = cellVertex[voxelIndex(pc)];
    let i3 = cellVertex[voxelIndex(pbc)];
    if (i0 == 0u || i1 == 0u || i2 == 0u || i3 == 0u) { continue; }
    let t = atomicAdd(&counters[1], 2u);
    if (t + 2u > mp.maxTriangles) { continue; }
    let o = t * 3u;
    if (s0) {
      triangles[o] = i0 - 1u; triangles[o + 1u] = i1 - 1u; triangles[o + 2u] = i3 - 1u;
      triangles[o + 3u] = i0 - 1u; triangles[o + 4u] = i3 - 1u; triangles[o + 5u] = i2 - 1u;
    } else {
      triangles[o] = i0 - 1u; triangles[o + 1u] = i3 - 1u; triangles[o + 2u] = i1 - 1u;
      triangles[o + 3u] = i0 - 1u; triangles[o + 4u] = i2 - 1u; triangles[o + 5u] = i3 - 1u;
    }
  }
}`
