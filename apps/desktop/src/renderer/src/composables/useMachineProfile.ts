/**
 * What this machine can do, combining the sidecar's reconstruction device with
 * the renderer's WebGPU/WebGL2 tier. Feeds the advisor.
 */

import { computed } from 'vue'
import { toComputeDevice, type MachineProfile } from '../lib/capability'
import { useEngineStore } from '../stores/engine'
import { useGpu } from './useGpu'

export function useMachineProfile() {
  const { capabilities, detect } = useGpu()
  const engine = useEngineStore()

  const machineProfile = computed<MachineProfile>(() => ({
    torchDevice: toComputeDevice(engine.torchDevice),
    webgpu: capabilities.value.webgpu,
    webgl2: capabilities.value.webgl2,
    crossOriginIsolated: capabilities.value.crossOriginIsolated,
  }))

  return { capabilities, detect, machineProfile }
}
