import { describe, expect, it } from 'vitest'
import {
  humanCameraError,
  humanDa3InstallError,
  humanCalibrationError,
  humanDeviceError,
  humanReconstructError,
  isDa3CancelMessage,
  reconstructFailure,
  unwrapIpcError,
} from './errors'

describe('unwrapIpcError', () => {
  it('strips the Electron IPC wrapper and the error-class name', () => {
    expect(
      unwrapIpcError(
        "Error invoking remote method 'sidecar:reconstruct': RpcError: walk-around could not establish a metric scale: ...",
      ),
    ).toBe('walk-around could not establish a metric scale: ...')
  })

  it('strips a bare Error: prefix without the IPC wrapper', () => {
    expect(unwrapIpcError('Error: pipeline crashed')).toBe('pipeline crashed')
  })

  it('strips nested class names', () => {
    expect(unwrapIpcError('Error: RpcError: no frames staged')).toBe('no frames staged')
  })

  it('is idempotent on an already-clean message', () => {
    const clean = 'walk-around could not establish a metric scale: try a slower sweep'
    expect(unwrapIpcError(clean)).toBe(clean)
    expect(unwrapIpcError(unwrapIpcError(clean))).toBe(clean)
  })

  it('keeps colons inside the detail intact', () => {
    expect(
      unwrapIpcError("Error invoking remote method 'da3:install': fetch failed: offline"),
    ).toBe('fetch failed: offline')
  })
})

describe('humanReconstructError', () => {
  it("keeps the sidecar's in-app fix for a missing pack", () => {
    expect(
      humanReconstructError(
        '[missing-component] Depth Anything 3 is not installed. Download it in Settings, or pick Depth Anything V2.',
      ),
    ).toBe('Depth Anything 3 is not installed. Download it in Settings, or pick Depth Anything V2.')
    expect(humanReconstructError('[missing-component] pip install .[walk]')).toMatch(
      /not installed/,
    )
  })

  it('picks guidance from a typed failure before matching words', () => {
    const wrapped =
      "Error invoking remote method 'sidecar:reconstruct': Error: [empty-result] whatever"
    expect(humanReconstructError(wrapped)).toMatch(/no geometry/i)
    expect(humanReconstructError('[timeout] reconstruction timed out')).toMatch(/too long/i)
    expect(humanReconstructError('[bad-media] could not open video')).toMatch(/could not be read/i)
    expect(humanReconstructError('[out-of-memory] MPS backend out of memory')).toMatch(
      /more memory than the GPU/i,
    )
    expect(humanReconstructError('[no-poses] no camera poses')).toMatch(
      /Markerless tracking \(experimental\) in Settings/,
    )
  })

  it('falls back to the message for kinds without specific guidance', () => {
    expect(humanReconstructError('[invalid-params] gaussians need a giant checkpoint')).toMatch(
      /giant/i,
    )
    expect(humanReconstructError('[internal] something odd')).toBe(
      'Reconstruction failed: something odd',
    )
  })

  it('maps known sidecar failures to plain guidance', () => {
    expect(humanReconstructError('no frames found in /tmp/x')).toMatch(/capture a scan/i)
    expect(humanReconstructError('reconstruction timed out')).toMatch(/too long/i)
    expect(humanReconstructError('multi-view fusion produced an empty mesh')).toMatch(
      /no geometry/i,
    )
    expect(humanReconstructError('gaussians need a giant checkpoint')).toMatch(/giant/i)
    expect(humanReconstructError("No module named 'open3d'")).toMatch(/not installed/i)
  })

  it('maps a wrapped known failure the same as a bare one', () => {
    expect(
      humanReconstructError(
        "Error invoking remote method 'sidecar:reconstruct': RpcError: no frames staged",
      ),
    ).toMatch(/capture a scan/i)
  })

  it('wraps an unknown failure in a friendly line with the unwrapped detail', () => {
    const wrapped =
      "Error invoking remote method 'sidecar:reconstruct': RpcError: walk-around could not establish a metric scale: not enough parallax"
    expect(humanReconstructError(wrapped)).toBe(
      'Reconstruction failed: walk-around could not establish a metric scale: not enough parallax',
    )
    // The raw wrapper must never reach the user.
    expect(humanReconstructError(wrapped)).not.toContain('invoking remote method')
  })

  it('falls back to a plain sentence when the detail is empty', () => {
    expect(humanReconstructError('Error: ')).toBe('Reconstruction failed.')
  })
})

describe('humanDa3InstallError', () => {
  it('maps network failures to a connection hint', () => {
    expect(humanDa3InstallError('fetch failed')).toMatch(/network/i)
    expect(humanDa3InstallError('getaddrinfo ENOTFOUND huggingface.co')).toMatch(/network/i)
    expect(
      humanDa3InstallError("Error invoking remote method 'da3:install': Error: read ECONNRESET"),
    ).toMatch(/network/i)
  })

  it('maps a full disk to a free-space hint', () => {
    expect(humanDa3InstallError('ENOSPC: no space left on device')).toMatch(/disk space/i)
  })

  it('maps a pip failure to the Diagnostics log', () => {
    expect(humanDa3InstallError('pip install exited with code 1')).toMatch(/diagnostics/i)
  })

  it('wraps an unknown failure with the unwrapped detail', () => {
    expect(
      humanDa3InstallError("Error invoking remote method 'da3:install': Error: archive corrupt"),
    ).toBe('The pack install failed: archive corrupt')
  })
})

describe('isDa3CancelMessage', () => {
  it('recognizes the explicit cancelled message from runPip', () => {
    expect(isDa3CancelMessage('install cancelled')).toBe(true)
  })

  it('recognizes a mid-stream AbortError from the weights download', () => {
    expect(isDa3CancelMessage('The operation was aborted')).toBe(true)
    expect(
      isDa3CancelMessage(
        "Error invoking remote method 'da3:install': AbortError: The operation was aborted",
      ),
    ).toBe(true)
  })

  it('does not swallow real failures', () => {
    expect(isDa3CancelMessage('fetch failed')).toBe(false)
    expect(isDa3CancelMessage('ENOSPC: no space left on device')).toBe(false)
    expect(isDa3CancelMessage('pip install exited with code 1')).toBe(false)
  })
})

describe('turntable and calibration errors', () => {
  it('gives turntable advice instead of hand-held advice', () => {
    const raw = '[empty-result] empty mesh'
    expect(humanReconstructError(raw)).toMatch(/slower sweep/)
    expect(humanReconstructError(raw, { onTurntable: true })).toMatch(/middle of the platform/)
    // Kinds without turntable wording keep the usual guidance.
    expect(humanReconstructError('[timeout] x', { onTurntable: true })).toMatch(/too long/)
  })

  it('keeps the sidecar calibration message, minus the plumbing', () => {
    const raw =
      "Error invoking remote method 'ciclop:calibrate': RpcError: [too-few-frames] the pattern was found in 2 of 61 images; it needs 6"
    expect(humanCalibrationError(raw)).toBe('The pattern was found in 2 of 61 images; it needs 6.')
    expect(humanCalibrationError('')).toBe('The calibration failed.')
  })

  it('keeps what a depth sensor error says to check', () => {
    const raw =
      "Error invoking remote method 'depth:stream': Error: [device] No depth sensor is connected"
    expect(humanDeviceError(raw)).toBe('No depth sensor is connected.')
    expect(
      humanDeviceError('[missing-component] Depth camera support is not built. Run build.sh.'),
    ).toMatch(/not built into this copy/)
    expect(humanDeviceError('')).toBe('The depth sensor failed.')
  })
})

describe('humanCameraError', () => {
  it('says what to do for each way a camera fails to start', () => {
    expect(humanCameraError({ name: 'NotAllowedError', message: 'Permission denied' })).toMatch(
      /not allowed to use the camera/,
    )
    expect(humanCameraError({ name: 'NotReadableError' })).toMatch(/another app/)
    expect(humanCameraError({ name: 'NotFoundError' })).toMatch(/not connected/)
    expect(humanCameraError(new Error(''))).toBe('The camera did not start.')
    expect(humanCameraError(new Error('odd'))).toBe('The camera did not start: odd')
  })
})

describe('reconstructFailure', () => {
  it('reads a user cancel as no failure at all', () => {
    expect(reconstructFailure(new Error('[cancelled] cancelled'))).toBeNull()
  })

  it('humanizes a typed failure, from an Error or a bare string', () => {
    expect(reconstructFailure(new Error('[bad-media] unreadable'))).toMatch(/could not be read/)
    expect(reconstructFailure('[no-frames] none')).toMatch(/No frames to reconstruct/)
  })

  it('passes the capture context through to the advice', () => {
    expect(reconstructFailure(new Error('[too-few-frames] 2'), { onTurntable: true })).toMatch(
      /Let the turntable finish/,
    )
  })
})
