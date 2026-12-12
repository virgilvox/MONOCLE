/**
 * `@monoclejs/fusion/gpu`: the WebGPU engine. A separate entry so code that
 * only needs the CPU reference never pulls in WebGPU types.
 */

export { GpuFusion, halfToFloat } from './gpuFusion'
export type { GpuFusionOptions, MeshOptions } from './gpuFusion'
export { runGpuSelfTest, SELF_TEST_LIMITS } from './selfTest/runSelfTest'
export type { SelfTestCheck, SelfTestOptions, SelfTestReport } from './selfTest/runSelfTest'
export { benchGpuFusion } from './selfTest/bench'
export type { BenchOptions, BenchReport } from './selfTest/bench'
export { GpuTracker } from './tracker/gpuTracker'
export { gpuTrackerPort } from './tracker/port'
export { DEFAULT_GPU_TRACK_OPTIONS } from './tracker/options'
export type { GpuTrackLevel, GpuTrackOptions } from './tracker/options'
export type { TrackingLink } from './gpuFusion'
