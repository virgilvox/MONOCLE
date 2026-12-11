import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { disposeObjectTree, setWireframe, shadedMaterial } from './meshMaterials'

describe('setWireframe', () => {
  it('switches every mesh material under the object, arrays included', () => {
    const single = new THREE.MeshStandardMaterial()
    const pair = [new THREE.MeshStandardMaterial(), new THREE.MeshStandardMaterial()]
    const group = new THREE.Group()
    group.add(new THREE.Mesh(new THREE.BufferGeometry(), single))
    group.add(new THREE.Mesh(new THREE.BufferGeometry(), pair))

    setWireframe(group, true)
    expect([single, ...pair].every((m) => m.wireframe)).toBe(true)
    setWireframe(group, false)
    expect([single, ...pair].some((m) => m.wireframe)).toBe(false)
  })
})

describe('shadedMaterial', () => {
  it('shades with vertex colors only when the geometry has them', () => {
    const plain = shadedMaterial(new THREE.BufferGeometry()) as THREE.MeshStandardMaterial
    expect(plain.vertexColors).toBe(false)

    const colored = new THREE.BufferGeometry()
    colored.setAttribute('color', new THREE.Float32BufferAttribute([1, 0, 0], 3))
    expect((shadedMaterial(colored) as THREE.MeshStandardMaterial).vertexColors).toBe(true)
  })
})

describe('disposeObjectTree', () => {
  it('frees geometries, materials, and the textures materials hold', () => {
    const geometry = new THREE.BufferGeometry()
    const map = new THREE.Texture()
    const material = new THREE.MeshStandardMaterial({ map })
    const group = new THREE.Group()
    group.add(new THREE.Mesh(geometry, material))
    const spies = [geometry, map, material].map((item) => vi.spyOn(item, 'dispose'))

    disposeObjectTree(group)
    for (const spy of spies) expect(spy).toHaveBeenCalled()
  })
})
