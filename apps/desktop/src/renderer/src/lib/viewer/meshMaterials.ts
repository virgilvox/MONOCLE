import * as THREE from 'three'
import { viewport as vp } from '../../styles/theme'
import { meshMaterialColors } from '../viewerFraming'

/**
 * The materials the mesh viewer draws loaded artifacts with, and the disposal
 * that frees them (and their textures) when content is replaced.
 */

/** Shaded material for a mesh: its vertex colors when it has them, else the
 * neutral viewport color. */
export function shadedMaterial(geometry?: THREE.BufferGeometry): THREE.Material {
  const hasColor = geometry?.getAttribute('color') !== undefined
  return new THREE.MeshStandardMaterial({
    ...meshMaterialColors(hasColor, vp.mesh),
    metalness: 0.1,
    roughness: 0.75,
    side: THREE.DoubleSide,
  })
}

/** Material for a pure point cloud at the given world-space point size. */
export function cloudMaterial(geometry: THREE.BufferGeometry, size: number): THREE.Material {
  const hasColor = geometry.getAttribute('color') !== undefined
  return new THREE.PointsMaterial({
    size,
    vertexColors: hasColor,
    color: hasColor ? 0xffffff : vp.points,
  })
}

/** Draw every mesh under `object` as wireframe, or shaded again. */
export function setWireframe(object: THREE.Object3D, wireframe: boolean): void {
  object.traverse((node) => {
    const mesh = node as THREE.Mesh
    if (!mesh.isMesh) return
    const material = mesh.material
    const list = Array.isArray(material) ? material : [material]
    for (const m of list) {
      const line = m as THREE.MeshStandardMaterial
      if ('wireframe' in line) line.wireframe = wireframe
    }
  })
}

/** Dispose every geometry and material (with its textures) under `root`. */
export function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((node) => {
    const mesh = node as THREE.Mesh
    mesh.geometry?.dispose()
    const material = mesh.material
    const list = Array.isArray(material) ? material : material ? [material] : []
    for (const m of list) disposeMaterial(m)
  })
}

/**
 * Dispose a material and any GPU textures it holds. `material.dispose()` frees
 * the program but not its textures, so a GLB with baked maps leaks texture
 * memory across repeated reconstructions unless they are disposed explicitly.
 */
export function disposeMaterial(material: THREE.Material): void {
  for (const value of Object.values(material as unknown as Record<string, unknown>)) {
    if (value instanceof THREE.Texture) value.dispose()
  }
  material.dispose()
}
