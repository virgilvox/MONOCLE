/**
 * Self-test scenario: a camera circling a tabletop still life, poses given
 * with each frame. Covers preprocessing, integrate, meshing and the preview.
 */

import { DEFAULT_DEPTH_INPUT } from '../../camera/depthInput'
import type { Intrinsics } from '../../camera/intrinsics'
import { raycast } from '../../raycast/raycast'
import { CpuFusion } from '../../session/cpuBackend'
import { FusionSession } from '../../session/fusionSession'
import { orbitPose, renderDepth, tabletopScene, TABLETOP_CENTRE } from '../../testing/scenes'
import { cubeAround } from '../../volume/grid'
import { DEFAULT_INTEGRATE_OPTIONS, TsdfVolume } from '../../volume/tsdfVolume'
import { GpuFusion } from '../gpuFusion'
import { type Checker, checkFrame, checkMesh, checkVolume, SELF_TEST_LIMITS } from './checks'
import { compareImages } from './compare'

export async function checkOrbit(
  device: GPUDevice,
  checker: Checker,
  options: { dims: number; frames: number; k: Intrinsics },
): Promise<void> {
  const { dims, frames, k } = options
  const scope = checker.scope('orbit')
  const scene = tabletopScene()
  const grid = cubeAround(TABLETOP_CENTRE, 0.4, dims)
  const fuse = DEFAULT_INTEGRATE_OPTIONS
  const engine = { grid, camera: k, depth: { ...DEFAULT_DEPTH_INPUT, minDepth: 0.1 }, fuse }
  const cpu = new CpuFusion(engine)
  const gpu = await GpuFusion.create(device, engine)
  const onCpu = new FusionSession(cpu, { kind: 'given' })
  const onGpu = new FusionSession(gpu, { kind: 'given' })
  try {
    let cpuMs = 0
    for (let f = 0; f < frames; f++) {
      const pose = orbitPose((2 * Math.PI * f) / frames)
      const raw = Uint16Array.from(renderDepth(scene, k, pose).data, (z) => Math.round(z * 1000))
      const t0 = performance.now()
      onCpu.addFrame({ index: f, raw, pose })
      cpuMs += performance.now() - t0
      onGpu.addFrame({ index: f, raw, pose })
    }
    scope.note('CPU integrate ms per frame', cpuMs / frames)

    const last = cpu.lastFrame
    if (last) checkFrame(scope, last, await gpu.readFrame(), k, fuse.weightModel)
    const volume = await gpu.readVolume()
    checkVolume(scope, cpu.volume, volume)
    checkMesh(scope, grid, volume, await gpu.extractMesh(), (p) => Math.abs(scene(...p)))

    // The preview, from a view between the fused ones, against the CPU
    // raycast of the same volume.
    const readBack = new TsdfVolume(grid)
    readBack.tsdf.set(volume.tsdf)
    readBack.weight.set(volume.weight)
    const view = orbitPose(Math.PI / frames)
    gpu.renderPreview(view, k)
    const preview = compareImages(
      raycast(readBack, k, view, fuse.truncation).depth,
      await gpu.readPreviewDepth(),
    )
    scope.check(
      'preview hit mask mismatch',
      preview.maskMismatch,
      SELF_TEST_LIMITS.previewMaskMismatch,
    )
    scope.check('preview p99 |depth diff| (m)', preview.diff.p99, SELF_TEST_LIMITS.previewP99Diff)
    scope.note('preview hit pixels', preview.diff.count)
    scope.note('preview max |depth diff| (mm)', preview.diff.max * 1000)
  } finally {
    gpu.destroy()
  }
}
