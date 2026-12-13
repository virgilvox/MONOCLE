import { describe, expect, it } from 'vitest'
import { warningText } from './resultWarnings'

describe('warningText', () => {
  it('says a sparse scan failed and how to do better', () => {
    const text = warningText('sparse')
    expect(text.title).toMatch(/mostly empty/)
    expect(text.advice).toMatch(/light/i)
  })
})

describe('pose-source warnings', () => {
  it('has words for every warning an engine can raise', () => {
    for (const code of [
      'tracking-gaps',
      'unclosed-loop',
      'missing-poses',
      'tracking-lost',
      'dim-stops',
      'da3-out-of-memory',
    ] as const) {
      const text = warningText(code)
      expect(text.title.length).toBeGreaterThan(10)
      expect(text.advice.length).toBeGreaterThan(20)
    }
  })

  it('still has words for a code it does not know', () => {
    const text = warningText('a-newer-warning')
    expect(text.title).toMatch(/off/)
    expect(text.advice.length).toBeGreaterThan(20)
  })
})
