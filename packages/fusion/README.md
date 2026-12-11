# @monoclejs/fusion

Real-time depth fusion for MONOCLE: a truncated signed distance (TSDF) volume
that depth frames are fused into, the poses that place each frame, and the
mesh and preview drawn from the volume.

Two engines implement one backend interface (`FusionBackend`):

- **CPU reference** (`CpuFusion`, plain TypeScript): exact, readable, and
  the oracle every GPU kernel is tested against. Also runs replays and tests
  in CI, where there is no GPU.
- **WebGPU engine** (`GpuFusion`, from `@monoclejs/fusion/gpu`): the live
  path. At 256^3 voxels and 640x480 depth on an M1, a frame's integrate and
  preview take about 5 ms, where the CPU reference takes about 800 ms to
  integrate alone.

A `FusionSession` drives either engine: frames go in, each is placed by the
scan's pose source and fused.

See `docs/FUSION-PLAN.md` for the plan and the research behind each choice.

## Pieces

| Module                     | Purpose                                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `math`                     | column-major rigid poses (`Mat4`), SE(3) exponential, symmetric eigen, packed 6x6 normal equations                                |
| `camera`                   | pinhole intrinsics per pyramid level, depth in metres, bilateral filter, depth-edge removal, pyramid, Nguyen noise model, normals |
| `volume`                   | dense TSDF grid, noise-weighted integrate with bilinear depth lookup, trilinear sampling with gradients                           |
| `mesh`                     | surface nets: a closed, outward-facing triangle mesh from the volume                                                              |
| `raycast`                  | the shaded preview image (drawing only, never used for poses)                                                                     |
| `pose`                     | turntable poses from the motor angle, cylinder crop, a grid sized to the cylinder                                                 |
| `calibrate`                | plane fitting, and the turntable axis from a board turned through known angles                                                    |
| `track`                    | markerless SDF tracking, off by default in the app (see below)                                                                    |
| `session`                  | the backend interface, the CPU backend, and `FusionSession` (frames placed by their pose source)                                  |
| `gpu` (subpath export)     | WGSL kernels, `GpuFusion`, `runGpuSelfTest` and `benchGpuFusion`                                                                  |
| `testing` (subpath export) | analytic scenes rendered to exact depth images, and a turntable rig with a known axis                                             |

## Where poses come from

The default scan modes take each frame's pose from something that knows it:
the turntable's motor angle, the phone's own tracking in an imported
recording, or (planned) a printed marker mat. Markerless tracking against
the volume (`track/sdfTracker`) is claimed by active patents (Microsoft US
9,251,590, Samsung US 9,892,552), so the app ships it switched off. The
reasoning and the claim-by-claim notes are in
`docs/research/notes/SDF tracking core and patents/patents.md`.

Rules the code follows, so the default path stays clear of those claims:

- default poses never come from the TSDF, ICP or frame-to-frame alignment;
- integration is one invocation per voxel, not a per-column sweep;
- the preview raycast never feeds pose estimation.

## Conventions

- Metres and radians throughout. Camera axes: x right, y down, z forward.
- Poses are camera to world (or camera to object), column-major 4x4 in a
  `Float64Array`, the layout WGSL's `mat4x4` expects.
- Twists are `[vx, vy, vz, wx, wy, wz]` and update poses on the left,
  `T <- exp(xi) T`.
- Volumes store distance divided by the truncation (so -1 to 1) and a
  weight; weight 0 means never observed.

## Example: a turntable scan on the GPU

```ts
import {
  cylinderGrid,
  DEFAULT_DEPTH_INPUT,
  DEFAULT_INTEGRATE_OPTIONS,
  FusionSession,
} from '@monoclejs/fusion'
import { GpuFusion } from '@monoclejs/fusion/gpu'

// axis: from calibrateFromSweep; k: the depth camera's intrinsics.
const crop = { radius: 0.12, minHeight: 0.003, maxHeight: 0.3 }
const engine = await GpuFusion.create(device, {
  grid: cylinderGrid(axis, crop, 0.002),
  camera: k,
  depth: DEFAULT_DEPTH_INPUT,
  fuse: DEFAULT_INTEGRATE_OPTIONS,
})
const session = new FusionSession(engine, { kind: 'turntable', axis, crop })
for (const frame of frames) {
  // frame: { index, raw: Uint16Array of millimetres, degrees }
  session.addFrame(frame)
  engine.renderPreview(session.lastPose!, k) // an rgba8 texture to draw
}
const mesh = await session.extractMesh()
```

Request the device with the adapter's `maxBufferSize` and
`maxStorageBufferBindingSize`: a 256^3 volume is 64 MiB and meshing needs as
much again. Swap `GpuFusion` for `CpuFusion` (same options) to run the same
scan on the CPU.

## Tests

```sh
pnpm --filter @monoclejs/fusion test
node apps/desktop/scripts/gpu-parity.mjs [--bench]   # needs a GPU
```

Tests render analytic scenes from known poses, so they measure error against
the truth rather than judging output by eye. The unit tests run anywhere. The
GPU parity script runs the self-test in Electron's Chromium: both engines on
the same frames, compared voxel by voxel, mesh by mesh and pixel by pixel,
and against the true surface. It exits non-zero when a check fails.
