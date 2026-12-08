import { describe, expect, it } from 'vitest'
import { isJobKindList, readErrorTag, tagError } from './jobs'

describe('error tags', () => {
  it('round-trips a kind through a message', () => {
    expect(readErrorTag(tagError('empty-result', 'no mesh'))).toEqual({
      kind: 'empty-result',
      detail: 'no mesh',
    })
  })

  it('leaves untagged messages alone', () => {
    expect(readErrorTag('[not a tag because of spaces] x').kind).toBeNull()
    expect(readErrorTag('plain failure')).toEqual({ kind: null, detail: 'plain failure' })
  })
})

describe('isJobKindList', () => {
  it('accepts known kinds only', () => {
    expect(isJobKindList(['live', 'import'])).toBe(true)
    expect(isJobKindList([])).toBe(true)
    expect(isJobKindList(['live', 'rm -rf'])).toBe(false)
    expect(isJobKindList('live')).toBe(false)
  })
})
