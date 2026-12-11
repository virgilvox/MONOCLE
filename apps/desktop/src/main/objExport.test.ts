import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { saveObjWithMaterial } from './objExport'

describe('saveObjWithMaterial', () => {
  it('saves the material beside the OBJ under its new name', async () => {
    const from = mkdtempSync(join(tmpdir(), 'obj-src-'))
    const to = mkdtempSync(join(tmpdir(), 'obj-dst-'))
    writeFileSync(join(from, 'scan.obj'), 'mtllib scan.mtl\nusemtl monocle\nv 0 0 0\n')
    writeFileSync(join(from, 'scan.mtl'), 'newmtl monocle\n')
    await saveObjWithMaterial(join(from, 'scan.obj'), join(to, 'mug.obj'))
    expect(readFileSync(join(to, 'mug.obj'), 'utf8')).toMatch(/^mtllib mug\.mtl$/m)
    expect(readFileSync(join(to, 'mug.mtl'), 'utf8')).toBe('newmtl monocle\n')
  })

  it('saves the OBJ as it is when there is no material', async () => {
    const from = mkdtempSync(join(tmpdir(), 'obj-src-'))
    const to = mkdtempSync(join(tmpdir(), 'obj-dst-'))
    writeFileSync(join(from, 'scan.obj'), 'mtllib scan.mtl\nv 0 0 0\n')
    await saveObjWithMaterial(join(from, 'scan.obj'), join(to, 'mug.obj'))
    expect(readFileSync(join(to, 'mug.obj'), 'utf8')).toMatch(/^mtllib scan\.mtl$/m)
    expect(existsSync(join(to, 'mug.mtl'))).toBe(false)
  })
})
