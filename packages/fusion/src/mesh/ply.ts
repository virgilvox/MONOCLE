/**
 * A mesh as binary little-endian PLY: float xyz per vertex and one
 * triangle per face. This is how a fused surface leaves the app for the
 * sidecar's finishing and export (Open3D and trimesh both read it).
 */

import type { MeshData } from './surfaceNets'

export function encodePly(mesh: MeshData): Uint8Array {
  const vertices = mesh.positions.length / 3
  const faces = mesh.indices.length / 3
  if (!Number.isInteger(vertices) || !Number.isInteger(faces)) {
    throw new Error('positions and indices must hold whole vertices and triangles')
  }
  const header = new TextEncoder().encode(
    'ply\nformat binary_little_endian 1.0\n' +
      `element vertex ${vertices}\nproperty float x\nproperty float y\nproperty float z\n` +
      `element face ${faces}\nproperty list uchar int vertex_indices\nend_header\n`,
  )
  const out = new Uint8Array(header.length + vertices * 12 + faces * 13)
  out.set(header, 0)
  const view = new DataView(out.buffer)
  let at = header.length
  for (let i = 0; i < mesh.positions.length; i++, at += 4) {
    view.setFloat32(at, mesh.positions[i], true)
  }
  for (let f = 0; f < faces; f++) {
    view.setUint8(at, 3)
    at += 1
    for (let c = 0; c < 3; c++, at += 4) {
      const index = mesh.indices[f * 3 + c]
      if (index >= vertices) throw new Error(`triangle ${f} names vertex ${index} of ${vertices}`)
      view.setInt32(at, index, true)
    }
  }
  return out
}
