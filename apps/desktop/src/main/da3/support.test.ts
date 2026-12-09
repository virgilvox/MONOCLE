import { describe, expect, it } from 'vitest'
import { da3Support, torchPins } from './support'

describe('da3Support', () => {
  it('supports Apple Silicon on macOS 14 or newer (Darwin >= 23)', () => {
    expect(da3Support({ platform: 'darwin', arch: 'arm64', release: '23.5.0' })).toEqual({
      supported: true,
      reason: '',
    })
    expect(da3Support({ platform: 'darwin', arch: 'arm64', release: '24.0.0' }).supported).toBe(
      true,
    )
  })

  it('supports Apple Silicon from macOS 12.3 (Darwin 21.4), the MPS floor', () => {
    expect(da3Support({ platform: 'darwin', arch: 'arm64', release: '21.6.0' }).supported).toBe(
      true,
    )
    expect(da3Support({ platform: 'darwin', arch: 'arm64', release: '21.4.0' }).supported).toBe(
      true,
    )
    const r = da3Support({ platform: 'darwin', arch: 'arm64', release: '21.3.0' })
    expect(r.supported).toBe(false)
    expect(r.reason).toMatch(/macOS 12.3/)
  })

  it('pins torch 2.4.1 on macOS 12 and 13, where newer torch has no GPU', () => {
    expect(torchPins({ platform: 'darwin', arch: 'arm64', release: '21.6.0' })).toEqual([
      'torch==2.4.1',
      'torchvision==0.19.1',
    ])
    expect(torchPins({ platform: 'darwin', arch: 'arm64', release: '22.1.0' })).toHaveLength(2)
    expect(torchPins({ platform: 'darwin', arch: 'arm64', release: '23.0.0' })).toEqual([])
    expect(torchPins({ platform: 'win32', arch: 'x64', release: '10.0' })).toEqual([])
  })

  it('rejects Intel Mac (no x86_64 torch wheel)', () => {
    const r = da3Support({ platform: 'darwin', arch: 'x64', release: '23.5.0' })
    expect(r.supported).toBe(false)
    expect(r.reason).toMatch(/Apple Silicon/)
  })

  it('supports 64-bit Windows and Linux, rejects their ARM variants', () => {
    expect(da3Support({ platform: 'win32', arch: 'x64', release: '10.0' }).supported).toBe(true)
    expect(da3Support({ platform: 'linux', arch: 'x64', release: '6.5' }).supported).toBe(true)
    expect(da3Support({ platform: 'win32', arch: 'arm64', release: '10.0' }).supported).toBe(false)
    expect(da3Support({ platform: 'linux', arch: 'arm64', release: '6.5' }).supported).toBe(false)
  })

  it('rejects an unparseable macOS release rather than assuming support', () => {
    expect(da3Support({ platform: 'darwin', arch: 'arm64', release: '' }).supported).toBe(false)
  })
})
