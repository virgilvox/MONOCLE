import { describe, expect, it } from 'vitest'
import { warningText } from './resultWarnings'

describe('warningText', () => {
  it('says a sparse scan failed and how to do better', () => {
    const text = warningText('sparse')
    expect(text.title).toMatch(/mostly empty/)
    expect(text.advice).toMatch(/light/i)
  })
})
