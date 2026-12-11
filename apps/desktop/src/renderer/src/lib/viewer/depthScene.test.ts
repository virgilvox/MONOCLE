import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DepthScene, type DepthSceneOptions } from './depthScene'
import {
  fakeHost,
  FakeOrbitControls,
  FakeRenderer,
  installBrowserFakes,
  type BrowserFakes,
} from './fakeWebGl'

vi.mock('three', async (importOriginal) => {
  const three = await importOriginal<typeof import('three')>()
  const { FakeRenderer } = await import('./fakeWebGl')
  return { ...three, WebGLRenderer: FakeRenderer }
})
vi.mock('three/examples/jsm/controls/OrbitControls.js', async () => {
  const { FakeOrbitControls } = await import('./fakeWebGl')
  return { OrbitControls: FakeOrbitControls }
})

// The live depth scene's lifecycle against a fake renderer: the loop runs only
// while shown, textures upload only on new frames, and a lost context or a
// dispose leaves nothing running or allocated.

let fakes: BrowserFakes

beforeEach(() => {
  fakes = installBrowserFakes()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function setup() {
  const source = { active: true, revision: 0, size: 4, depth: new Float32Array(16) }
  const options: DepthSceneOptions = {
    active: () => source.active,
    revision: () => source.revision,
    depthData: () => source.depth,
    depthSize: () => source.size,
    colorData: new Uint8Array(4 * 4 * 4),
    colorSize: 4,
  }
  const host = fakeHost()
  const scene = new DepthScene(host as unknown as HTMLElement, options)
  return { source, host, scene, renderer: FakeRenderer.created.at(-1)! }
}

/** The point cloud's shader material in the scene the renderer last drew. */
function cloudMaterial(renderer: FakeRenderer): THREE.ShaderMaterial {
  const scene = renderer.lastScene as THREE.Scene
  const points = scene.children.find((child) => child instanceof THREE.Points) as THREE.Points
  return points.material as THREE.ShaderMaterial
}

function textures(renderer: FakeRenderer): { depth: THREE.DataTexture; color: THREE.DataTexture } {
  const { uniforms } = cloudMaterial(renderer)
  return { depth: uniforms.depthMap!.value, color: uniforms.colorMap!.value }
}

describe('DepthScene', () => {
  it('runs one render loop, only while the view is shown', () => {
    const { source, scene, renderer, host } = setup()
    expect(host.children).toEqual([renderer.domElement])

    scene.ensureRenderLoop()
    scene.ensureRenderLoop()
    expect(fakes.pendingFrames()).toBe(1)
    fakes.frame()
    expect(renderer.renders).toBe(1)

    source.active = false
    fakes.frame()
    expect(renderer.renders).toBe(1)
    expect(fakes.pendingFrames()).toBe(0)
    scene.ensureRenderLoop()
    expect(fakes.pendingFrames()).toBe(0)

    source.active = true
    scene.ensureRenderLoop()
    fakes.frame()
    expect(renderer.renders).toBe(2)
  })

  it('uploads the textures only when the source has a new frame', () => {
    const { source, scene, renderer } = setup()
    scene.ensureRenderLoop()
    fakes.frame()
    const { depth, color } = textures(renderer)
    const before = [depth.version, color.version]

    fakes.frame()
    expect([depth.version, color.version]).toEqual(before)

    source.revision += 1
    fakes.frame()
    expect([depth.version, color.version]).toEqual(before.map((v) => v + 1))
  })

  it('rebuilds the depth texture at the new size and frees the old one', () => {
    const { source, scene, renderer } = setup()
    scene.ensureRenderLoop()
    fakes.frame()
    const old = textures(renderer).depth
    const freed = vi.fn()
    old.addEventListener('dispose', freed)

    source.size = 8
    source.depth = new Float32Array(64)
    scene.rebuildDepthTexture()
    const next = textures(renderer).depth
    expect(next).not.toBe(old)
    expect(next.image.width).toBe(8)
    expect(next.image.data).toBe(source.depth)
    expect(freed).toHaveBeenCalled()
  })

  it('stops on a lost context and resumes with fresh textures on restore', () => {
    const { scene, renderer } = setup()
    scene.ensureRenderLoop()
    fakes.frame()
    const old = textures(renderer).depth
    const freed = vi.fn()
    old.addEventListener('dispose', freed)

    expect(renderer.domElement.fire('webglcontextlost').defaultPrevented).toBe(true)
    expect(fakes.pendingFrames()).toBe(0)
    scene.ensureRenderLoop()
    expect(fakes.pendingFrames()).toBe(0)

    renderer.domElement.fire('webglcontextrestored')
    expect(freed).toHaveBeenCalled()
    expect(fakes.pendingFrames()).toBe(1)
    fakes.frame()
    // The renderer survives a restore; only the GL resources are rebuilt.
    expect(FakeRenderer.created).toEqual([renderer])
    expect(textures(renderer).depth).not.toBe(old)
  })

  it('frees the textures, grid, renderer, controls and observer on dispose', () => {
    const { scene, renderer } = setup()
    scene.ensureRenderLoop()
    fakes.frame()
    const material = cloudMaterial(renderer)
    const { depth, color } = textures(renderer)
    const freed = vi.fn()
    for (const item of [material, depth, color]) item.addEventListener('dispose', freed)

    scene.dispose()
    expect(freed).toHaveBeenCalledTimes(3)
    expect(renderer.disposed).toBe(true)
    expect(renderer.domElement.removed).toBe(true)
    expect(renderer.domElement.listenerCount()).toBe(0)
    expect(FakeOrbitControls.created[0]!.disposed).toBe(true)
    expect(fakes.observers[0]!.disconnected).toBe(true)
    expect(fakes.pendingFrames()).toBe(0)
  })

  it('throws without leaving anything behind when WebGL cannot start', () => {
    FakeRenderer.failNext = true
    const host = fakeHost()
    expect(
      () =>
        new DepthScene(host as unknown as HTMLElement, {
          active: () => true,
          revision: () => 0,
          depthData: () => new Float32Array(16),
          depthSize: () => 4,
          colorData: new Uint8Array(64),
          colorSize: 4,
        }),
    ).toThrow('WebGL unavailable')
    expect(host.children).toEqual([])
    expect(fakes.observers).toEqual([])
  })
})
