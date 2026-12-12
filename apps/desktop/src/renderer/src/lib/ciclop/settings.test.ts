import { describe, expect, it } from 'vitest'
import {
  decodeCiclopSettings,
  DEFAULT_CICLOP_SETTINGS,
  encodeCiclopSettings,
  laserIndices,
  patternProblem,
} from './settings'

const calibration = {
  version: 1,
  source: 'chessboard',
  camera: {
    fx: 1430,
    fy: 1430,
    cx: 480,
    cy: 620,
    width: 960,
    height: 1280,
    distortion: [0, 0, 0, 0, 0],
  },
  platform: {
    rotation: [
      [0, 1, 0],
      [0, 0, -1],
      [-1, 0, 0],
    ],
    translation: [-5, 90, 320],
  },
  lasers: [null, { normal: [1, 0, 0], distance: 3, rms: 0.1 }],
  direction: 1,
  report: { poses: 40 },
}

function depthAxis() {
  return {
    axis: [0, -0.9, -0.43] as [number, number, number],
    point: [0, 0.1, 0.72] as [number, number, number],
    direction: 1 as const,
    rms: 0.0008,
    angleScale: 1.003,
    sensor: { name: 'Astra Pro', width: 640, height: 480 },
    calibratedAt: '2026-12-12T10:00:00.000Z',
  }
}

describe('Ciclop settings', () => {
  it('round-trips every field', () => {
    const settings = {
      ...DEFAULT_CICLOP_SETTINGS,
      rotation: 270 as const,
      views: 48 as const,
      laserStep: 0.45 as const,
      lasers: 'right' as const,
      pattern: { columns: 9, rows: 6, square: 20, originHeight: 11.5 },
      calibration: calibration as never,
      calibratedAt: '2026-12-10T10:00:00.000Z',
      calibrationRotation: 90 as const,
      depthViews: 180 as const,
      depthAxis: depthAxis(),
    }
    expect(decodeCiclopSettings(encodeCiclopSettings(settings))).toEqual(settings)
  })

  it('drops only the damaged fields', () => {
    const raw = JSON.stringify({
      version: 1,
      rotation: 45,
      views: 36,
      laserStep: 0.3,
      lasers: 'middle',
      pattern: { columns: 2, rows: 7, square: 'big' },
      calibration: { version: 1, source: 'guess' },
      depthViews: 7,
      depthAxis: { ...depthAxis(), point: [0, Number.NaN, 1] },
    })
    const settings = decodeCiclopSettings(raw)
    expect(settings.depthViews).toBe(120)
    expect(settings.depthAxis).toBeNull()
    expect(settings.rotation).toBe(90)
    expect(settings.laserStep).toBe(DEFAULT_CICLOP_SETTINGS.laserStep)
    expect(settings.lasers).toBe('both')
    expect(settings.pattern).toEqual({ columns: 11, rows: 7, square: 13, originHeight: 0 })
    expect(settings.calibration).toBeNull()
  })

  it('ignores another version and unreadable text', () => {
    expect(decodeCiclopSettings('{"version":2,"rotation":0}')).toEqual(DEFAULT_CICLOP_SETTINGS)
    expect(decodeCiclopSettings('{')).toEqual(DEFAULT_CICLOP_SETTINGS)
  })

  it('maps the laser choice to the board lasers', () => {
    expect(laserIndices('both')).toEqual([0, 1])
    expect(laserIndices('left')).toEqual([0])
  })

  it('asks for the bottom corners height before a pattern calibration', () => {
    const pattern = { columns: 11, rows: 6, square: 13, originHeight: 0 }
    expect(patternProblem(pattern)).toMatch(/bottom row of inner corners/)
    expect(patternProblem({ ...pattern, originHeight: 38 })).toBeNull()
    expect(patternProblem({ ...pattern, originHeight: 38, columns: 2.5 })).toMatch(/whole numbers/)
    expect(patternProblem({ ...pattern, originHeight: 38, square: 0 })).toMatch(/one square/)
  })
})
