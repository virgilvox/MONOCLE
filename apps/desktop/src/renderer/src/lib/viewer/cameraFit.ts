import * as THREE from 'three'

/** The part of OrbitControls the fit moves: its orbit target. */
export interface OrbitTarget {
  target: THREE.Vector3
  update(): unknown
}

/**
 * Recentre `object` on the origin (and so on the grid) and move the camera to
 * frame it from above and to the side, with near and far planes scaled to its
 * size so a tiny scan and a whole room both render without clipping. A
 * degenerate (flat or empty) object is framed as at least 2 cm across.
 */
export function fitCameraTo(
  object: THREE.Object3D,
  camera: THREE.PerspectiveCamera,
  controls: OrbitTarget,
): void {
  const box = new THREE.Box3().setFromObject(object)
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  object.position.sub(center) // recenter on the origin and the grid

  const radius = Math.max(size.x, size.y, size.z, 0.02) * 0.5
  const distance = (radius / Math.tan((camera.fov * Math.PI) / 360)) * 1.8
  camera.position.set(distance * 0.7, distance * 0.6, distance)
  camera.near = Math.max(distance / 200, 0.0001)
  camera.far = distance * 200
  camera.updateProjectionMatrix()
  controls.target.set(0, 0, 0)
  controls.update()
}
