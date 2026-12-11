import { effectScope } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { toCameraDevices, useCamera, type MediaDevicesLike } from './useCamera'

function device(kind: MediaDeviceKind, deviceId: string, label = ''): MediaDeviceInfo {
  return { kind, deviceId, label, groupId: '', toJSON: () => ({}) } as MediaDeviceInfo
}

/** A fake mediaDevices whose device list the test changes, firing devicechange. */
function fakeMedia(initial: MediaDeviceInfo[]) {
  let list = initial
  const listeners = new Set<() => void>()
  const media = {
    enumerateDevices: vi.fn(async () => list),
    getUserMedia: vi.fn(),
    addEventListener: vi.fn((_type: string, fn: () => void) => listeners.add(fn)),
    removeEventListener: vi.fn((_type: string, fn: () => void) => listeners.delete(fn)),
  }
  return {
    media: media as unknown as MediaDevicesLike,
    listeners,
    plug(next: MediaDeviceInfo[]) {
      list = next
      for (const fn of listeners) fn()
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('toCameraDevices', () => {
  it('keeps video inputs and names the unlabeled ones', () => {
    const cams = toCameraDevices([
      device('audioinput', 'mic'),
      device('videoinput', 'a', 'FaceTime HD'),
      device('videoinput', 'b'),
    ])
    expect(cams).toEqual([
      { deviceId: 'a', label: 'FaceTime HD' },
      { deviceId: 'b', label: 'Camera 2' },
    ])
  })
})

describe('useCamera device list', () => {
  it('picks up a camera plugged in after launch', async () => {
    const fake = fakeMedia([device('videoinput', 'built-in', 'Built-in')])
    const scope = effectScope()
    const camera = scope.run(() => useCamera(fake.media))!
    await camera.listDevices()
    expect(camera.devices.value.map((d) => d.deviceId)).toEqual(['built-in'])

    fake.plug([device('videoinput', 'built-in', 'Built-in'), device('videoinput', 'usb', 'USB')])
    await flush()
    expect(camera.devices.value.map((d) => d.deviceId)).toEqual(['built-in', 'usb'])
    scope.stop()
  })

  it('stops listening when its scope ends', () => {
    const fake = fakeMedia([])
    const scope = effectScope()
    scope.run(() => useCamera(fake.media))
    expect(fake.listeners.size).toBe(1)
    scope.stop()
    expect(fake.listeners.size).toBe(0)
  })
})
