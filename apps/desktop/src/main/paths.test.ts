import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertUnderTmp } from './paths'

describe('assertUnderTmp', () => {
  it('returns the real path of a file in the temp directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paths-'))
    writeFileSync(join(dir, 'scan.stl'), 'x')
    const real = await assertUnderTmp(join(dir, 'scan.stl'))
    expect(real.endsWith('scan.stl')).toBe(true)
  })

  it('refuses a path outside the temp directory', async () => {
    await expect(assertUnderTmp(homedir())).rejects.toThrow(/outside the temp directory/)
  })

  it('refuses a path that climbs out with ..', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paths-'))
    await expect(assertUnderTmp(join(dir, '..', '..', '..', '..', 'etc'))).rejects.toThrow()
  })

  it('refuses a link in the temp directory that points outside it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paths-'))
    symlinkSync(homedir(), join(dir, 'escape'))
    await expect(assertUnderTmp(join(dir, 'escape'))).rejects.toThrow(/outside the temp directory/)
  })
})
