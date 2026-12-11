import { onScopeDispose, ref, shallowRef } from 'vue'
import { humanCameraError } from '../lib/errors'

export interface CameraDevice {
  deviceId: string
  label: string
}

/** The parts of navigator.mediaDevices the camera uses, injectable for tests. */
export type MediaDevicesLike = Pick<
  MediaDevices,
  'enumerateDevices' | 'getUserMedia' | 'addEventListener' | 'removeEventListener'
>

/** The video inputs among all media devices, with a name for unlabeled ones. */
export function toCameraDevices(all: MediaDeviceInfo[]): CameraDevice[] {
  return all
    .filter((device) => device.kind === 'videoinput')
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label || `Camera ${index + 1}`,
    }))
}

/**
 * Manage the webcam lifecycle: device enumeration, stream start/stop, and a
 * single-frame grab. Exposure and focus are locked where the device allows it,
 * which matters for stable geometry across a scan.
 *
 * The device list follows the system: a camera plugged in after launch shows
 * up without a restart, and unplugging the running camera stops it with a
 * message instead of leaving a frozen frame.
 */
export function useCamera(media: MediaDevicesLike = navigator.mediaDevices) {
  const stream = shallowRef<MediaStream | null>(null)
  const devices = ref<CameraDevice[]>([])
  const activeDeviceId = ref<string | null>(null)
  const error = ref<string | null>(null)
  const active = ref(false)

  async function listDevices(): Promise<void> {
    devices.value = toCameraDevices(await media.enumerateDevices())
  }

  /** Open a camera. `size` asks for a capture size (the Ciclop's C270 is
   * calibrated at 1280 x 960); without it, 720p. */
  async function start(deviceId?: string, size?: { width: number; height: number }): Promise<void> {
    stop()
    try {
      const video: MediaTrackConstraints = {
        width: { ideal: size?.width ?? 1280 },
        height: { ideal: size?.height ?? 720 },
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      }
      const opened = await media.getUserMedia({ video, audio: false })
      stream.value = opened
      active.value = true
      error.value = null
      activeDeviceId.value = deviceId ?? opened.getVideoTracks()[0]?.getSettings().deviceId ?? null
      opened.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (stream.value !== opened) return
        stop()
        error.value = 'The camera was disconnected. Plug it back in or pick another one.'
      })
      await lockExposureAndFocus(opened)
      // Labels are only populated after permission is granted.
      await listDevices()
    } catch (cause) {
      error.value = humanCameraError(cause)
      active.value = false
    }
  }

  function stop(): void {
    for (const track of stream.value?.getTracks() ?? []) track.stop()
    stream.value = null
    active.value = false
  }

  function onDeviceChange(): void {
    // A failed listing keeps the last known list; the next change retries.
    listDevices().catch(() => {})
  }
  media.addEventListener('devicechange', onDeviceChange)

  onScopeDispose(() => {
    media.removeEventListener('devicechange', onDeviceChange)
    stop()
  })

  return { stream, devices, activeDeviceId, error, active, listDevices, start, stop }
}

async function lockExposureAndFocus(media: MediaStream): Promise<void> {
  const track = media.getVideoTracks()[0]
  if (!track) return
  // Constraints beyond the standard set are device-specific; ignore rejections.
  const advanced = [
    { exposureMode: 'manual' },
    { focusMode: 'manual' },
  ] as unknown as MediaTrackConstraintSet[]
  try {
    await track.applyConstraints({ advanced })
  } catch {
    // The camera does not support manual control; the browser default stands.
  }
}
