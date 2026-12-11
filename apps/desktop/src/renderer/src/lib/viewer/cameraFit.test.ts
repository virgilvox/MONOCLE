import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { fitCameraTo } from './cameraFit'

function boxAt(size: number, at: THREE.Vector3): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size))
  mesh.position.copy(at)
  return mesh
}

function controls() {
  return { target: new THREE.Vector3(1, 2, 3), update: vi.fn() }
}

describe('fitCameraTo', () => {
  it('recentres the object on the origin and orbits around it', () => {
    const object = boxAt(0.2, new THREE.Vector3(3, 1, -2))
    const orbit = controls()
    fitCameraTo(object, new THREE.PerspectiveCamera(50, 1, 0.1, 10), orbit)

    const center = new THREE.Box3().setFromObject(object).getCenter(new THREE.Vector3())
    expect(center.length()).toBeCloseTo(0)
    expect(orbit.target.toArray()).toEqual([0, 0, 0])
    expect(orbit.update).toHaveBeenCalled()
  })

  it('backs off in proportion to the size, with clip planes to match', () => {
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10)
    fitCameraTo(boxAt(0.2, new THREE.Vector3()), camera, controls())
    const near = camera.position.length()

    fitCameraTo(boxAt(2, new THREE.Vector3()), camera, controls())
    expect(camera.position.length()).toBeCloseTo(near * 10)
    expect(camera.near).toBeCloseTo(camera.position.z / 200)
    expect(camera.far).toBeCloseTo(camera.position.z * 200)
  })

  it('frames an empty object as at least 2 cm across', () => {
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10)
    fitCameraTo(new THREE.Group(), camera, controls())
    const expected = (0.01 / Math.tan((50 * Math.PI) / 360)) * 1.8
    expect(camera.position.z).toBeCloseTo(expected)
  })
})
