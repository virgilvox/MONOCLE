import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('./window', () => ({ APP_SCHEME: 'app' }))

import { isTrustedSenderUrl } from './ipcGuard'

describe('isTrustedSenderUrl', () => {
  it('trusts the packaged renderer', () => {
    expect(isTrustedSenderUrl('app://bundle/index.html')).toBe(true)
  })

  it('trusts the dev server origin only when one is configured', () => {
    expect(isTrustedSenderUrl('http://localhost:5173/', 'http://localhost:5173')).toBe(true)
    expect(isTrustedSenderUrl('http://localhost:5173/')).toBe(false)
    expect(isTrustedSenderUrl('http://localhost:5174/', 'http://localhost:5173')).toBe(false)
  })

  it('rejects other origins, hosts, and lookalikes', () => {
    expect(isTrustedSenderUrl('https://example.com/')).toBe(false)
    expect(isTrustedSenderUrl('app://evil/index.html')).toBe(false)
    expect(isTrustedSenderUrl('file:///Users/x/index.html')).toBe(false)
    expect(isTrustedSenderUrl('http://localhost:5173.evil.com/', 'http://localhost:5173')).toBe(
      false,
    )
    expect(isTrustedSenderUrl('not a url')).toBe(false)
    expect(isTrustedSenderUrl(undefined)).toBe(false)
  })
})
