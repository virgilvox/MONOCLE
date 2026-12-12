/**
 * The rebuild in the fusion worker: a finished hand-held scan fused again
 * from its recorded frames, at the poses tracking gave them, in a volume
 * fitted to the subject and finer than the live one. The page reads the
 * files and sends them in batches; this decodes and fuses them, and meshes
 * the result. It never estimates a pose: every pose comes from the scan's
 * record (docs/FUSION-PLAN.md, phase 6).
 */

import type { Mat4, MeshData } from '@monoclejs/fusion'
import type { ColourDecoder } from './colourDecode'
import type { DepthDecoder } from './depthDecode'
import type { RebuildFrame, RebuildMethod, RebuildMethods, RebuildSetup } from './protocol'

/** The volume a rebuild fuses into: the GPU engine in the app, a fake in tests. */
export interface RebuildEngine {
  integrate(raw: Uint16Array, pose: Mat4, colour?: Uint8ClampedArray): void
  mesh(minWeight: number): Promise<MeshData>
  destroy(): void
}

export interface RebuildHostDeps {
  createEngine(setup: RebuildSetup): Promise<RebuildEngine>
  decodeDepth: DepthDecoder
  decodeColour?: ColourDecoder
}

/** Surfaces seen fewer times than this are left out of the mesh, as live. */
const MIN_WEIGHT = 1

export class RebuildHost {
  private readonly deps: RebuildHostDeps
  private engine: RebuildEngine | null = null
  private setup: RebuildSetup | null = null
  /** Bumped by every begin and end, so a begin that lost the race frees its engine. */
  private generation = 0

  constructor(deps: RebuildHostDeps) {
    this.deps = deps
  }

  /** A rebuild volume is open. */
  get open(): boolean {
    return this.engine !== null
  }

  call(method: RebuildMethod, params: unknown): Promise<unknown> | unknown {
    switch (method) {
      case 'rebuildBegin':
        return this.begin(params as RebuildMethods['rebuildBegin']['params'])
      case 'rebuildFrames':
        return this.frames((params as RebuildMethods['rebuildFrames']['params']).frames)
      case 'rebuildMesh':
        return this.mesh((params as RebuildMethods['rebuildMesh']['params']).minWeight)
      case 'rebuildEnd':
        this.end()
        return null
    }
  }

  private async begin(setup: RebuildSetup): Promise<null> {
    this.end()
    const generation = this.generation
    const engine = await this.deps.createEngine(setup)
    if (generation !== this.generation) {
      engine.destroy()
      throw new Error('The rebuild was ended.')
    }
    this.engine = engine
    this.setup = setup
    return null
  }

  private async frames(frames: RebuildFrame[]): Promise<{ fused: number }> {
    let fused = 0
    for (const frame of frames) {
      const decoded = await this.decode(frame)
      // Ended meanwhile: nothing left to fuse into.
      const engine = this.engine
      if (!engine) throw new Error('No rebuild is open.')
      if (!decoded) continue
      engine.integrate(decoded.raw, Float64Array.from(frame.pose), decoded.colour)
      fused++
    }
    return { fused }
  }

  /** A frame's depth and colour, or null when its depth does not decode to the camera's size. */
  private async decode(
    frame: RebuildFrame,
  ): Promise<{ raw: Uint16Array; colour?: Uint8ClampedArray } | null> {
    const setup = this.setup
    if (!setup) throw new Error('No rebuild is open.')
    const { width, height } = setup.camera
    let raw: Uint16Array
    try {
      const image = await this.deps.decodeDepth(frame.depth)
      if (image.width !== width || image.height !== height) return null
      raw = image.data
    } catch {
      return null
    }
    const decode = this.deps.decodeColour
    if (!setup.colour || !frame.colour || !decode) return { raw }
    try {
      return { raw, colour: await decode(frame.colour, width, height) }
    } catch {
      // The depth is still worth fusing; the colour volume skips this view.
      return { raw }
    }
  }

  private async mesh(minWeight = MIN_WEIGHT): Promise<MeshData> {
    const engine = this.engine
    if (!engine) throw new Error('No rebuild is open.')
    return engine.mesh(minWeight)
  }

  private end(): void {
    this.generation++
    this.engine?.destroy()
    this.engine = null
    this.setup = null
  }
}
