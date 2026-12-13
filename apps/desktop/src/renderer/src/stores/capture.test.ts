import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCaptureStore } from './capture'

// The advanced overrides are the model-flexibility surface: they must layer on
// top of a preset without mutating it, and reset cleanly when the preset
// changes. None of this path touches window.api, so it tests in the node env.

describe('capture store overrides', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('follows the preset until an override is set', () => {
    const store = useCaptureStore()
    expect(store.presetId).toBe('object-scan')
    expect(store.quality).toBe('balanced')
    expect(store.color).toBe(true)
    expect(store.effectiveBackend).toBe('depth-anything-v2-walk')
    expect(store.hasOverrides).toBe(false)
  })

  it('pins quality, color, and backend when overridden', () => {
    const store = useCaptureStore()
    store.setQualityOverride('high')
    store.setColorOverride(false)
    store.setBackendOverride('synthetic')
    expect(store.quality).toBe('high')
    expect(store.color).toBe(false)
    expect(store.effectiveBackend).toBe('synthetic')
    expect(store.hasOverrides).toBe(true)
  })

  it('clears an override set back to the preset default', () => {
    const store = useCaptureStore()
    store.setQualityOverride('high')
    store.setQualityOverride(null)
    expect(store.hasOverrides).toBe(false)
    expect(store.quality).toBe('balanced')
  })

  it('resets every override when the preset changes', () => {
    const store = useCaptureStore()
    store.setQualityOverride('fast')
    store.setColorOverride(false)
    store.selectPreset('quick-depth')
    expect(store.hasOverrides).toBe(false)
    // Now the quick-depth defaults apply, not the old overrides.
    expect(store.quality).toBe('balanced')
    expect(store.color).toBe(true)
  })

  it('resetOverrides restores the preset defaults in place', () => {
    const store = useCaptureStore()
    store.setBackendOverride('synthetic')
    store.setQualityOverride('fast')
    store.resetOverrides()
    expect(store.hasOverrides).toBe(false)
    expect(store.effectiveBackend).toBe('depth-anything-v2-walk')
    expect(store.quality).toBe('balanced')
  })

  it('exposes a DA3 checkpoint only when Depth Anything 3 may run', () => {
    const store = useCaptureStore()
    // The default Object scan of a moving camera runs DA3 when it can.
    expect(store.effectiveMotion).toBe('camera')
    expect(store.usesCheckpoint).toBe(true)
    expect(store.effectiveCheckpoint).toBe('base')
    // Pinned to V2, or the object turning, it never does.
    store.setDepthModel('da2')
    expect(store.usesCheckpoint).toBe(false)
    store.setDepthModel('auto')
    store.setMotion('object')
    expect(store.usesCheckpoint).toBe(false)
    store.setMotion('camera')

    store.setBackendOverride('depth-anything-3')
    expect(store.usesCheckpoint).toBe(true)
    store.setCheckpointOverride('large')
    expect(store.effectiveCheckpoint).toBe('large')
    expect(store.hasOverrides).toBe(true)

    store.resetOverrides()
    expect(store.effectiveCheckpoint).toBe('base')
  })

  it('does not reset overrides while a scan is running', () => {
    const store = useCaptureStore()
    store.setQualityOverride('fast')
    store.setColorOverride(false)
    store.scanning = true
    store.resetOverrides()
    // The settings the capture is running against must not change mid-scan.
    expect(store.hasOverrides).toBe(true)
    expect(store.quality).toBe('fast')
    store.scanning = false
    store.resetOverrides()
    expect(store.hasOverrides).toBe(false)
  })
})

// The adaptive default lets the simple UI pick a good method from the machine
// profile without the user choosing a model. It stands in for the preset's own
// backend, and an explicit override still wins over it.
describe('adaptive default backend', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('follows the recommendation when there is no override', () => {
    const store = useCaptureStore()
    expect(store.effectiveBackend).toBe('depth-anything-v2-walk')
    store.setRecommendedBackend('depth-anything-3')
    expect(store.effectiveBackend).toBe('depth-anything-3')
    expect(store.hasOverrides).toBe(false)
  })

  it('lets an explicit backend override win over the recommendation', () => {
    const store = useCaptureStore()
    store.setRecommendedBackend('depth-anything-3')
    store.setBackendOverride('depth-anything-v2-small')
    expect(store.effectiveBackend).toBe('depth-anything-v2-small')
    expect(store.hasOverrides).toBe(true)
    store.setBackendOverride(null)
    expect(store.effectiveBackend).toBe('depth-anything-3')
  })

  it('exposes the recommendation as the picker default', () => {
    const store = useCaptureStore()
    store.setRecommendedBackend('depth-anything-3')
    expect(store.defaultBackend).toBe('depth-anything-3')
  })
})

// Device, output, and pose are standalone settings sent to the sidecar. runReconstruction
// reads device.value and effectiveOutput.value, so asserting those covers what it sends.
describe('device and output settings', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('defaults to auto device and mesh output', () => {
    const store = useCaptureStore()
    expect(store.device).toBe('auto')
    expect(store.output).toBe('mesh')
    expect(store.effectiveOutput).toBe('mesh')
  })

  it('pins the compute device', () => {
    const store = useCaptureStore()
    store.setDevice('cuda')
    expect(store.device).toBe('cuda')
  })

  it('only sends a rich output when Depth Anything 3 is selected', () => {
    const store = useCaptureStore()
    store.setOutput('pointCloud')
    // The default walk backend cannot emit a point cloud, so it coerces to mesh.
    expect(store.supportsRichOutput).toBe(false)
    expect(store.effectiveOutput).toBe('mesh')

    store.setBackendOverride('depth-anything-3')
    expect(store.supportsRichOutput).toBe(true)
    expect(store.effectiveOutput).toBe('pointCloud')
  })

  it('sends a splat with any Depth Anything 3 size, learned only with Giant', () => {
    const store = useCaptureStore()
    store.setBackendOverride('depth-anything-3')
    store.setOutput('gaussian')
    store.setSplat('learned')
    // Base makes a quick splat: the learned choice falls back to automatic.
    expect(store.effectiveOutput).toBe('gaussian')
    expect(store.effectiveSplat).toBe('auto')

    store.setCheckpointOverride('giant')
    expect(store.effectiveSplat).toBe('learned')
  })

  it('tracks a depth camera markerless unless the user turns it off', () => {
    const store = useCaptureStore()
    expect(store.markerless).toBe(true)
  })

  it('refines camera positions unless the user turns it off', () => {
    const store = useCaptureStore()
    expect(store.refinePoses).toBe(true)
    store.setRefinePoses(false)
    expect(store.refinePoses).toBe(false)
  })

  it('keeps device and output across a preset change', () => {
    const store = useCaptureStore()
    store.setDevice('mps')
    store.setOutput('pointCloud')
    store.selectPreset('quick-depth')
    // These are user intent, not preset-scoped, so they persist.
    expect(store.device).toBe('mps')
    expect(store.output).toBe('pointCloud')
  })
})

// The machine recommendation must only stand in for a preset whose own backend is
// itself an adaptive multi-view reconstruction. A purpose-pinned preset keeps its
// backend so the recommendation never silently runs the wrong model.
describe('adaptive default gating', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('keeps the synthetic preset on its own backend despite a recommendation', () => {
    const store = useCaptureStore()
    store.setRecommendedBackend('depth-anything-3')
    store.selectPreset('synthetic')
    expect(store.effectiveBackend).toBe('synthetic')
    expect(store.effectiveOutput).toBe('mesh')
  })

  it('keeps the quick-depth snapshot on its single-frame backend', () => {
    const store = useCaptureStore()
    store.setRecommendedBackend('depth-anything-3')
    store.selectPreset('quick-depth')
    expect(store.effectiveBackend).toBe('depth-anything-v2-small')
  })
})

describe('synthetic pipeline test', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('runs the synthetic backend without touching the preset or overrides', async () => {
    const reconstruct = vi.fn(async () => ({ meshPath: '/tmp/x/scan.stl' }))
    ;(globalThis as unknown as { window: unknown }).window = {
      api: {
        sidecar: { reconstruct },
        readArtifact: vi.fn(async () => new Uint8Array([1])),
      },
    }
    try {
      const store = useCaptureStore()
      store.setQualityOverride('high')
      store.setColorOverride(false)
      store.setBackendOverride('depth-anything-3')

      await store.runSyntheticTest()

      expect(reconstruct).toHaveBeenCalledWith(
        expect.objectContaining({ backend: 'synthetic', output: 'mesh' }),
      )
      expect(store.presetId).toBe('object-scan')
      expect(store.qualityOverride).toBe('high')
      expect(store.colorOverride).toBe(false)
      expect(store.backendOverride).toBe('depth-anything-3')
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window
    }
  })
})

describe('what moves during the scan', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  function fakeApi() {
    const reconstruct = vi.fn(async () => ({ meshPath: '/tmp/x/scan.stl' }))
    const stageFrame = vi.fn(async (_request: { kind?: string }) => 1)
    ;(globalThis as unknown as { window: unknown }).window = {
      api: {
        sidecar: {
          reconstruct,
          prepareMedia: vi.fn(async () => ({ sessionId: '/tmp/m', frameCount: 3 })),
        },
        session: {
          begin: vi.fn(async () => '/tmp/s'),
          end: vi.fn(async () => {}),
          discard: vi.fn(async () => {}),
          stageFrame,
        },
        chooseMedia: vi.fn(async () => ({ token: 't', kind: 'video' })),
        readArtifact: vi.fn(async () => new Uint8Array([1])),
      },
    }
    return { reconstruct, stageFrame }
  }

  function dropApi(): void {
    delete (globalThis as unknown as { window?: unknown }).window
  }

  it('runs a turned object on the walk-around engine even when another is recommended', () => {
    const store = useCaptureStore()
    store.setRecommendedBackend('depth-anything-3')
    expect(store.effectiveBackend).toBe('depth-anything-3')
    store.setMotion('object')
    expect(store.effectiveBackend).toBe('depth-anything-v2-walk')
  })

  it('keeps a method-locked backend through presets, pins and reset', () => {
    const store = useCaptureStore()
    store.setBackendLock('ciclop-laser')
    store.selectPreset('quick-depth')
    store.setBackendOverride('depth-anything-3')
    store.resetOverrides()
    expect(store.effectiveBackend).toBe('ciclop-laser')
    store.setBackendLock(null)
    expect(store.effectiveBackend).not.toBe('ciclop-laser')
  })

  it('asks only multi-view presets what moves', () => {
    const store = useCaptureStore()
    store.setMotion('object')
    store.selectPreset('quick-depth')
    expect(store.usesMotion).toBe(false)
    expect(store.effectiveMotion).toBe('camera')
  })

  it('waits for the empty scene, then reconstructs with the motion the scan began with', async () => {
    const { reconstruct, stageFrame } = fakeApi()
    try {
      const store = useCaptureStore()
      store.setMotion('object')
      await store.beginScan()
      expect(store.needsEmptyScene).toBe(true)
      store.setMotion('camera') // locked while scanning
      expect(store.motion).toBe('object')

      await store.stageBackground(new Uint8Array([1]))
      expect(stageFrame).toHaveBeenCalledWith(expect.objectContaining({ kind: 'background' }))
      expect(store.needsEmptyScene).toBe(false)
      await store.endScan()

      store.setMotion('camera') // a later change does not relabel the captured frames
      await store.runReconstruction()
      expect(reconstruct).toHaveBeenCalledWith(expect.objectContaining({ motion: 'object' }))
    } finally {
      dropApi()
    }
  })

  it('waits for the object to be put back after the empty scene', async () => {
    const { stageFrame } = fakeApi()
    try {
      const store = useCaptureStore()
      store.setMotion('object')
      await store.beginScan()
      store.confirmPlacement() // nothing to confirm before the empty scene
      expect(store.needsPlacement).toBe(false)
      await store.stageBackground(new Uint8Array([1]))
      expect(stageFrame).toHaveBeenCalledWith(expect.objectContaining({ kind: 'background' }))
      expect(store.needsEmptyScene).toBe(false)
      expect(store.needsPlacement).toBe(true)
      store.confirmPlacement()
      expect(store.needsPlacement).toBe(false)

      await store.endScan()
      await store.beginScan()
      expect(store.needsEmptyScene).toBe(true)
      expect(store.needsPlacement).toBe(false)
    } finally {
      dropApi()
    }
  })

  it('never asks a moving camera to place anything', async () => {
    fakeApi()
    try {
      const store = useCaptureStore()
      store.setMotion('camera')
      await store.beginScan()
      expect(store.needsEmptyScene).toBe(false)
      expect(store.needsPlacement).toBe(false)
    } finally {
      dropApi()
    }
  })

  it('lets a turned-object scan skip the empty scene, until the next scan', async () => {
    const { reconstruct, stageFrame } = fakeApi()
    try {
      const store = useCaptureStore()
      store.skipEmptyScene() // nothing to skip before a scan asks for it
      store.setMotion('object')
      await store.beginScan()
      expect(store.needsEmptyScene).toBe(true)
      store.skipEmptyScene()
      expect(store.needsEmptyScene).toBe(false)
      expect(store.needsPlacement).toBe(false) // the object never left
      expect(stageFrame).not.toHaveBeenCalled()
      await store.endScan()
      await store.runReconstruction()
      // Still a turned object: the sidecar masks it with a model instead.
      expect(reconstruct).toHaveBeenCalledWith(expect.objectContaining({ motion: 'object' }))

      await store.beginScan()
      expect(store.needsEmptyScene).toBe(true)
    } finally {
      dropApi()
    }
  })

  it('reconstructs imported media as a moving camera, which needs no empty scene', async () => {
    const { reconstruct } = fakeApi()
    try {
      const store = useCaptureStore()
      store.setMotion('object')
      await store.importMedia('video')
      expect(window.api.chooseMedia).toHaveBeenCalledWith('video')
      expect(reconstruct).toHaveBeenCalledWith(expect.objectContaining({ motion: 'camera' }))
    } finally {
      dropApi()
    }
  })

  it('counts a capture or result as unsaved until it is saved', async () => {
    fakeApi()
    try {
      const store = useCaptureStore()
      expect(store.hasUnsavedWork).toBe(false)
      await store.beginScan()
      expect(store.hasUnsavedWork).toBe(true)
      await store.stageFrame(new Uint8Array([1]))
      await store.endScan()
      expect(store.hasUnsavedWork).toBe(true)
      store.savedPath = '/Users/me/scan.stl'
      expect(store.hasUnsavedWork).toBe(false)
    } finally {
      dropApi()
    }
  })

  it('keeps the earlier capture when an import fails or is cancelled', async () => {
    fakeApi()
    try {
      const store = useCaptureStore()
      await store.beginScan()
      await store.stageFrame(new Uint8Array([1]))
      await store.endScan()
      const prepare = window.api.sidecar.prepareMedia as ReturnType<typeof vi.fn>
      prepare.mockRejectedValueOnce(new Error('[bad-media] That video could not be read'))
      expect(await store.importMedia('video')).toBe(false)
      expect(store.frameCount).toBe(1)
      expect(store.sessionId).toBe('/tmp/s')
      expect(store.reconstructError).toMatch(/could not be read/)
      prepare.mockRejectedValueOnce(new Error('[cancelled] cancelled'))
      expect(await store.importMedia('folder')).toBe(false)
      expect(store.reconstructError).toBeNull()
      expect(store.frameCount).toBe(1)
    } finally {
      dropApi()
    }
  })
})

describe('clearResult', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('puts the result away so the workflow returns to scanning', () => {
    const store = useCaptureStore()
    store.result = { meshPath: '/tmp/scan.stl' } as never
    store.savedPath = '/tmp/out.stl'
    store.clearResult()
    expect(store.result).toBeNull()
    expect(store.savedPath).toBeNull()
  })
})
