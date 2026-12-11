import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { viewport as vp } from '../../styles/theme'
import { sampleMeshPoints } from './meshPoints'

// Points mode samples the shaded mesh on demand. The cloud joins the group the
// viewer recentred, so it must sit exactly where the mesh does.

function triangle(colors?: number[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3),
  )
  if (colors) geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  return geometry
}

function positionsOf(points: THREE.Points): number[] {
  return Array.from(points.geometry.getAttribute('position').array)
}

describe('sampleMeshPoints', () => {
  it('takes every vertex, in the local space of the root it joins', () => {
    const root = new THREE.Group()
    root.position.set(-5, 0, 0)
    const mesh = new THREE.Mesh(triangle(), new THREE.MeshStandardMaterial())
    root.add(mesh)

    const points = sampleMeshPoints(mesh, root, 0.01)
    expect(positionsOf(points)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0])
    expect((points.material as THREE.PointsMaterial).size).toBe(0.01)
  })

  it('uses world space when there is no root', () => {
    const mesh = new THREE.Mesh(triangle(), new THREE.MeshStandardMaterial())
    mesh.position.set(0, 0, 2)
    expect(positionsOf(sampleMeshPoints(mesh, null, 0.01))).toEqual([0, 0, 2, 1, 0, 2, 0, 1, 2])
  })

  it('keeps vertex colors on a white base', () => {
    const colors = [1, 0, 0, 0, 1, 0, 0, 0, 1]
    const mesh = new THREE.Mesh(triangle(colors), new THREE.MeshStandardMaterial())
    const points = sampleMeshPoints(mesh, null, 0.01)
    expect(Array.from(points.geometry.getAttribute('color').array)).toEqual(colors)
    expect((points.material as THREE.PointsMaterial).color.getHex()).toBe(0xffffff)
  })

  it("colors an uncolored mesh with its material, on the viewport's points color", () => {
    const material = new THREE.MeshStandardMaterial({ color: 0xff0000 })
    const points = sampleMeshPoints(new THREE.Mesh(triangle(), material), null, 0.01)
    expect(Array.from(points.geometry.getAttribute('color').array)).toEqual([
      1, 0, 0, 1, 0, 0, 1, 0, 0,
    ])
    expect((points.material as THREE.PointsMaterial).color.getHex()).toBe(vp.points)
  })
})
