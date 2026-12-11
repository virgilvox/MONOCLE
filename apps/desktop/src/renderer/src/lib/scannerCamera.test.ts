import { describe, expect, it } from 'vitest'
import { depthColorCamera, scannerCameraSize } from './scannerCamera'

describe('scannerCameraSize', () => {
  it('asks each scanner for the size its geometry is calibrated at', () => {
    expect(scannerCameraSize('ciclop', false)).toEqual({ width: 1280, height: 960 })
    expect(scannerCameraSize('depth-camera', true)).toEqual({ width: 640, height: 480 })
    expect(scannerCameraSize('depth-camera', false)).toBeUndefined()
    expect(scannerCameraSize('webcam', false)).toBeUndefined()
  })
})

describe('depthColorCamera', () => {
  it("finds the depth sensor's color camera by name", () => {
    const devices = [
      { deviceId: 'a', label: 'FaceTime HD Camera' },
      { deviceId: 'b', label: 'Astra Pro HD Camera' },
    ]
    expect(depthColorCamera(devices)).toBe('b')
    expect(depthColorCamera(devices.slice(0, 1))).toBeUndefined()
  })
})
