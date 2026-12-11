import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeshFormat } from '../meshFormat'
import {
  fakeHost,
  FakeOrbitControls,
  FakeRenderer,
  installBrowserFakes,
  type BrowserFakes,
  type FakeHost,
} from './fakeWebGl'
import { MeshScene, type MeshSceneOptions, type ViewMode } from './meshScene'

vi.mock('three', async (importOriginal) => {
  const three = await importOriginal<typeof import('three')>()
  const { FakeRenderer } = await import('./fakeWebGl')
  return { ...three, WebGLRenderer: FakeRenderer }
})
vi.mock('three/examples/jsm/controls/OrbitControls.js', async () => {
  const { FakeOrbitControls } = await import('./fakeWebGl')
  return { OrbitControls: FakeOrbitControls }
})

// The scene's lifecycle against a fake renderer: what it mounts, how it pauses
// and rebuilds on a lost context, and that it frees everything it made.

const STL = new TextEncoder().encode(
  [
    'solid t',
    'facet normal 0 0 1',
    'outer loop',
    'vertex 0 0 0',
    'vertex 0.1 0 0',
    'vertex 0 0.1 0',
    'endloop',
    'endfacet',
    'endsolid t',
    '',
  ].join('\n'),
)

let fakes: BrowserFakes

beforeEach(() => {
  fakes = installBrowserFakes()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function setup(overrides: Partial<MeshSceneOptions> = {}) {
  const host = fakeHost()
  const options: MeshSceneOptions = {
    data: vi.fn((): Uint8Array | null => STL),
    format: (): MeshFormat => 'stl',
    previewable: () => true,
    keepView: () => false,
    mode: (): ViewMode => 'shaded',
    pointSize: () => 3,
    background: () => 'dark',
    onContextLost: vi.fn(),
    onLoadFailed: vi.fn(),
    ...overrides,
  }
  const scene = new MeshScene(host as unknown as HTMLElement, options)
  return { host, options, scene }
}

function latestRenderer(): FakeRenderer {
  return FakeRenderer.created.at(-1)!
}

/** The loaded content groups in the scene the renderer last drew. */
function contentGroups(renderer: FakeRenderer): THREE.Group[] {
  const scene = renderer.lastScene as THREE.Scene
  return scene.children.filter((child): child is THREE.Group => child instanceof THREE.Group)
}

describe('MeshScene', () => {
  it('puts its canvas in the host and draws the loaded artifact every frame', () => {
    const { host, options, scene } = setup()
    const renderer = latestRenderer()
    expect(host.children).toEqual([renderer.domElement])
    expect(FakeOrbitControls.created[0]!.keyHost).toBe(host)

    scene.load()
    scene.start()
    expect(renderer.renders).toBe(1)
    fakes.frame()
    expect(renderer.renders).toBe(2)
    expect(fakes.pendingFrames()).toBe(1)

    const [group] = contentGroups(renderer)
    expect(group?.children.some((child) => child instanceof THREE.Mesh)).toBe(true)
    expect(options.onLoadFailed).toHaveBeenLastCalledWith(false)
  })

  it('shows nothing for an output that is not geometry', () => {
    const { scene } = setup({ previewable: () => false })
    scene.load()
    scene.start()
    expect(contentGroups(latestRenderer())).toEqual([])
  })

  it('reports bytes that do not parse', () => {
    const { options, scene } = setup({ data: () => new Uint8Array(10) })
    scene.load()
    expect(options.onLoadFailed).toHaveBeenLastCalledWith(true)
  })

  it('replaces the content on each load, freeing the old', () => {
    const { scene } = setup()
    scene.load()
    scene.start()
    const [first] = contentGroups(latestRenderer())
    const mesh = first!.children[0] as THREE.Mesh
    const freed = vi.fn()
    mesh.geometry.addEventListener('dispose', freed)

    scene.load()
    fakes.frame()
    const groups = contentGroups(latestRenderer())
    expect(groups).toHaveLength(1)
    expect(groups[0]).not.toBe(first)
    expect(freed).toHaveBeenCalled()
  })

  it('frames a live mesh once, then leaves the camera where the user put it', () => {
    const { scene } = setup({ keepView: () => true })
    scene.load()
    scene.start()
    const camera = latestRenderer().lastCamera as THREE.PerspectiveCamera
    const framed = camera.position.clone()

    camera.position.set(9, 9, 9) // the user orbits away
    scene.load()
    expect(camera.position.toArray()).toEqual([9, 9, 9])

    scene.forgetLiveFraming()
    scene.load()
    expect(camera.position.distanceTo(framed)).toBeCloseTo(0)
  })

  it('samples points only when Points mode asks for them', () => {
    let mode: ViewMode = 'shaded'
    const { scene } = setup({ mode: () => mode })
    scene.load()
    scene.start()
    const [group] = contentGroups(latestRenderer())
    expect(group!.children.some((child) => child instanceof THREE.Points)).toBe(false)

    mode = 'points'
    scene.applyMode()
    const points = group!.children.find((child) => child instanceof THREE.Points)
    const mesh = group!.children.find((child) => child instanceof THREE.Mesh)
    expect(points?.visible).toBe(true)
    expect(mesh?.visible).toBe(false)
  })

  it('pauses on a lost context and rebuilds on restore with the current artifact', () => {
    const data = vi.fn((): Uint8Array | null => STL)
    const { host, options, scene } = setup({ data })
    scene.load()
    scene.start()
    const lost = latestRenderer()

    expect(lost.domElement.fire('webglcontextlost').defaultPrevented).toBe(true)
    expect(options.onContextLost).toHaveBeenLastCalledWith(true)
    expect(fakes.pendingFrames()).toBe(0)

    data.mockClear()
    lost.domElement.fire('webglcontextrestored')
    const rebuilt = latestRenderer()
    expect(rebuilt).not.toBe(lost)
    expect(lost.disposed).toBe(true)
    expect(lost.domElement.removed).toBe(true)
    expect(lost.domElement.listenerCount()).toBe(0)
    expect(host.children.at(-1)).toBe(rebuilt.domElement)
    expect(options.onContextLost).toHaveBeenLastCalledWith(false)
    expect(data).toHaveBeenCalled()
    expect(contentGroups(rebuilt)).toHaveLength(1)
    // The resize observer outlives the rebuild; there is still only one.
    expect(fakes.observers).toHaveLength(1)
  })

  it('frees the renderer, controls, observer and frame loop on dispose', () => {
    const { scene } = setup()
    scene.load()
    scene.start()
    const renderer = latestRenderer()

    scene.dispose()
    expect(renderer.disposed).toBe(true)
    expect(renderer.domElement.removed).toBe(true)
    expect(renderer.domElement.listenerCount()).toBe(0)
    expect(FakeOrbitControls.created[0]!.disposed).toBe(true)
    expect(fakes.observers[0]!.disconnected).toBe(true)
    expect(fakes.pendingFrames()).toBe(0)
  })

  it('throws without leaving anything behind when WebGL cannot start', () => {
    FakeRenderer.failNext = true
    const host: FakeHost = fakeHost()
    expect(
      () =>
        new MeshScene(host as unknown as HTMLElement, {
          data: () => STL,
          format: () => 'stl',
          previewable: () => true,
          keepView: () => false,
          mode: () => 'shaded',
          pointSize: () => 3,
          background: () => 'dark',
          onContextLost: vi.fn(),
          onLoadFailed: vi.fn(),
        }),
    ).toThrow('WebGL unavailable')
    expect(host.children).toEqual([])
    expect(fakes.observers).toEqual([])
  })
})
