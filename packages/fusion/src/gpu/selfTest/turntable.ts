/**
 * Self-test scenario: a fixed camera over a turning platter, poses from the
 * motor angle and the cylinder crop on. Covers the crop kernel and the
 * turntable session path on both engines.
 */

import { DEFAULT_DEPTH_INPUT } from '../../camera/depthInput'
import { cylinderGrid } from '../../pose/turntable'
import { CpuFusion } from '../../session/cpuBackend'
import { FusionSession, type PoseSource } from '../../session/fusionSession'
import { turntableRig } from '../../testing/rigs'
import { DEFAULT_INTEGRATE_OPTIONS } from '../../volume/tsdfVolume'
import { GpuFusion } from '../gpuFusion'
import { type Checker, checkFrame, checkMesh, checkVolume } from './checks'

export async function checkTurntable(
  device: GPUDevice,
  checker: Checker,
  options: { voxelSize: number; steps: number },
): Promise<void> {
  const scope = checker.scope('turntable')
  const rig = turntableRig()
  const grid = cylinderGrid(rig.axis, rig.crop, options.voxelSize)
  const fuse = { ...DEFAULT_INTEGRATE_OPTIONS, truncation: 3 * options.voxelSize }
  const engine = { grid, camera: rig.k, depth: { ...DEFAULT_DEPTH_INPUT, minDepth: 0.1 }, fuse }
  const source: PoseSource = { kind: 'turntable', axis: rig.axis, crop: rig.crop }
  const cpu = new CpuFusion(engine)
  const gpu = await GpuFusion.create(device, engine)
  const onCpu = new FusionSession(cpu, source)
  const onGpu = new FusionSession(gpu, source)
  try {
    for (let i = 0; i < options.steps; i++) {
      const degrees = (360 * i) / options.steps
      const raw = Uint16Array.from(rig.frameAt(degrees).data, (z) => Math.round(z * 1000))
      onCpu.addFrame({ index: i, raw, degrees })
      onGpu.addFrame({ index: i, raw, degrees })
    }
    const last = cpu.lastFrame
    if (last) checkFrame(scope, last, await gpu.readFrame(), rig.k, fuse.weightModel)
    const volume = await gpu.readVolume()
    checkVolume(scope, cpu.volume, volume)
    checkMesh(scope, grid, volume, await gpu.extractMesh(), rig.errorAt)
  } finally {
    gpu.destroy()
  }
}
