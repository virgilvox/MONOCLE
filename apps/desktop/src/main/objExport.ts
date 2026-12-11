import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'

/**
 * Save a sidecar OBJ with its material file. The OBJ names its `.mtl` by file
 * name (`mtllib scan.mtl`), so the material is saved beside the chosen path
 * under the chosen name and the OBJ's reference is rewritten to match.
 * Without it, viewers that need the material show the mesh untextured or
 * refuse it.
 */
export async function saveObjWithMaterial(source: string, destination: string): Promise<void> {
  const sourceMtl = join(dirname(source), `${basename(source, extname(source))}.mtl`)
  const mtlName = `${basename(destination, extname(destination))}.mtl`
  const text = await readFile(source, 'utf8')
  let hasMaterial = true
  try {
    await copyFile(sourceMtl, join(dirname(destination), mtlName))
  } catch {
    hasMaterial = false
  }
  const rewritten = hasMaterial ? text.replace(/^mtllib .*$/m, `mtllib ${mtlName}`) : text
  await writeFile(destination, rewritten)
}
