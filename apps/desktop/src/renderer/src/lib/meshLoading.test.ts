import { describe, expect, it, vi } from 'vitest'
import { loadMeshArtifact, type MeshLoadHandlers } from './meshLoading'

function handlers(): MeshLoadHandlers & {
  onLoad: ReturnType<typeof vi.fn>
  onError: ReturnType<typeof vi.fn>
} {
  return {
    makeMeshMaterial: vi.fn(),
    makePointsMaterial: vi.fn(),
    onLoad: vi.fn(),
    onError: vi.fn(),
  }
}

const garbage = new TextEncoder().encode('not a mesh at all')

describe('loadMeshArtifact on corrupt bytes', () => {
  it('reports a GLB without the glTF magic as an error instead of throwing', () => {
    const h = handlers()
    expect(() => loadMeshArtifact(garbage, 'glb', h)).not.toThrow()
    expect(h.onError).toHaveBeenCalledTimes(1)
    expect(h.onLoad).not.toHaveBeenCalled()
  })
})
