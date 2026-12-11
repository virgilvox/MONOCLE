import { describe, expect, it } from 'vitest'
import { resolveRedirect } from './download'

describe('resolveRedirect', () => {
  const from = 'https://huggingface.co/depth-anything/DA3-BASE/resolve/abc/config.json'

  it('resolves a relative Location against the requesting URL', () => {
    expect(
      resolveRedirect(from, '/api/resolve-cache/models/depth-anything/DA3-BASE/abc/config.json'),
    ).toBe(
      'https://huggingface.co/api/resolve-cache/models/depth-anything/DA3-BASE/abc/config.json',
    )
  })

  it('keeps an absolute https Location as is', () => {
    const cdn = 'https://cas-bridge.xethub.hf.co/xet-bridge-us/abc?sig=1'
    expect(resolveRedirect(from, cdn)).toBe(cdn)
  })

  it('refuses a redirect that downgrades to http', () => {
    expect(() => resolveRedirect(from, 'http://example.com/config.json')).toThrow(/non-https/)
  })
})
