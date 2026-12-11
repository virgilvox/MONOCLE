import * as THREE from 'three'
import { viewport as vp } from '../../styles/theme'

/**
 * Sample every mesh vertex under `object` into a single Points cloud, in the
 * local space of `root` (the group the cloud will join). `root` carries the
 * centering offset the viewer applied when framing, so expressing each vertex
 * relative to it avoids a double offset. Vertex colors are kept; a mesh without
 * them takes its material's color, or the neutral viewport mesh color.
 *
 * @param size the points' world-space size
 */
export function sampleMeshPoints(
  object: THREE.Object3D,
  root: THREE.Object3D | null,
  size: number,
): THREE.Points {
  object.updateMatrixWorld(true)
  const toRoot = new THREE.Matrix4()
  if (root) {
    root.updateMatrixWorld(true)
    toRoot.copy(root.matrixWorld).invert()
  }
  const positions: number[] = []
  const colors: number[] = []
  let anyColor = false
  const vertex = new THREE.Vector3()

  object.traverse((node) => {
    const mesh = node as THREE.Mesh
    if (!mesh.isMesh) return
    const pos = mesh.geometry.getAttribute('position')
    if (!pos) return
    const colAttr = mesh.geometry.getAttribute('color')
    const material = mesh.material
    const base = new THREE.Color(vp.mesh)
    if (!Array.isArray(material) && (material as THREE.MeshStandardMaterial)?.color) {
      base.copy((material as THREE.MeshStandardMaterial).color)
    }
    for (let i = 0; i < pos.count; i += 1) {
      vertex.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld).applyMatrix4(toRoot)
      positions.push(vertex.x, vertex.y, vertex.z)
      if (colAttr) {
        anyColor = true
        colors.push(colAttr.getX(i), colAttr.getY(i), colAttr.getZ(i))
      } else {
        colors.push(base.r, base.g, base.b)
      }
    }
  })

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  const material = new THREE.PointsMaterial({
    size,
    vertexColors: true,
    color: anyColor ? 0xffffff : vp.points,
  })
  return new THREE.Points(geometry, material)
}
