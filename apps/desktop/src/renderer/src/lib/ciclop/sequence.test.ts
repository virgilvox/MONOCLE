import { describe, expect, it } from 'vitest'
import { calibrationStops, laserStops, turntableStops } from './sequence'

describe('Ciclop stops', () => {
  it('spreads turntable views evenly around one turn', () => {
    const stops = turntableStops(36)
    expect(stops).toHaveLength(36)
    expect(stops[1]!.angle).toBe(10)
    expect(stops.at(-1)!.angle).toBe(350)
    expect(stops.every((s) => !s.lasers)).toBe(true)
  })

  it('steps a laser scan without drifting past a turn', () => {
    const stops = laserStops(0.45)
    expect(stops).toHaveLength(800)
    expect(stops[3]!.angle).toBe(1.35)
    expect(stops.at(-1)!.angle).toBe(359.55)
  })

  it('sweeps the calibration from -90 to 90 with lasers only near the middle', () => {
    const stops = calibrationStops()
    expect(stops[0]).toEqual({ angle: -90, lasers: false })
    expect(stops.at(-1)!.angle).toBe(90)
    expect(stops).toHaveLength(61)
    const fired = stops.filter((s) => s.lasers).map((s) => s.angle)
    expect(Math.min(...fired)).toBe(-24)
    expect(Math.max(...fired)).toBe(24)
  })
})
