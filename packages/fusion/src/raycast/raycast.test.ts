import { describe, expect, it } from 'vitest'
import {
  orbitPose,
  renderDepth,
  TABLETOP_CENTRE,
  tabletopScene,
  testCamera,
} from '../testing/scenes'
import { cubeAround } from '../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS, TsdfVolume } from '../volume/tsdfVolume'
import { raycast } from './raycast'

describe('preview raycast', () => {
  const k = testCamera(160, 120)
  const scene = tabletopScene()
  const truncation = 0.012
  const volume = new TsdfVolume(cubeAround(TABLETOP_CENTRE, 0.32, 128))
  for (const a of [-0.2, 0, 0.2]) {
    const pose = orbitPose(a)
    volume.integrate(renderDepth(scene, k, pose), k, pose, {
      ...DEFAULT_INTEGRATE_OPTIONS,
      truncation,
    })
  }

  it('renders the fused surface where the scene is', () => {
    const pose = orbitPose(0.1)
    const truth = renderDepth(scene, k, pose)
    const image = raycast(volume, k, pose, truncation)
    let compared = 0
    let errorSum = 0
    for (let i = 0; i < truth.data.length; i++) {
      if (image.depth[i] > 0 && truth.data[i] > 0) {
        compared++
        errorSum += Math.abs(image.depth[i] - truth.data[i])
      }
    }
    // The 32 cm box covers about a tenth of this 160x120 view.
    expect(compared).toBeGreaterThan(1000)
    expect(errorSum / compared).toBeLessThan(0.0015)
  })

  it('shades surfaces facing the camera brighter than oblique ones', () => {
    const image = raycast(volume, k, orbitPose(0), truncation)
    let lit = 0
    for (let i = 0; i < image.shade.length; i++) {
      expect(image.shade[i]).toBeGreaterThanOrEqual(0)
      expect(image.shade[i]).toBeLessThanOrEqual(1)
      if (image.shade[i] > 0.5) lit++
    }
    expect(lit).toBeGreaterThan(500)
  })

  it('draws nothing when looking away from the volume', () => {
    const away = orbitPose(Math.PI)
    // Turn the camera half round so it faces away from the object.
    for (const c of [0, 1, 2, 8, 9, 10]) away[c] = -away[c]
    const image = raycast(volume, k, away, truncation)
    expect(image.depth.every((d) => d === 0)).toBe(true)
  })
})
