# @monoclejs/fusion

Real-time depth fusion for MONOCLE: a truncated signed distance (TSDF) volume
that depth frames are fused into, the poses that place each frame, and the
mesh and preview drawn from the volume.

Two implementations share one set of interfaces:

- **CPU reference** (this package's TypeScript): exact, readable, and the
  oracle every GPU kernel is tested against. Also runs replays and tests in
  CI, where there is no GPU.
- **WebGPU kernels** (`src/gpu`, in progress): the live path in the app's
  fusion worker. About 200 times faster than the CPU reference on an M1.

See `docs/FUSION-PLAN.md` for the plan and the research behind each choice.

## Pieces

| Module                     | Purpose                                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `math`                     | column-major rigid poses (`Mat4`), SE(3) exponential, symmetric eigen, packed 6x6 normal equations                                |
| `camera`                   | pinhole intrinsics per pyramid level, depth in metres, bilateral filter, depth-edge removal, pyramid, Nguyen noise model, normals |
| `volume`                   | dense TSDF grid, noise-weighted integrate with bilinear depth lookup, trilinear sampling with gradients                           |
| `mesh`                     | surface nets: a closed, outward-facing triangle mesh from the volume                                                              |
| `raycast`                  | the shaded preview image (drawing only, never used for poses)                                                                     |
| `pose`                     | turntable poses from the motor angle, cylinder crop                                                                               |
| `calibrate`                | plane fitting, and the turntable axis from a board turned through known angles                                                    |
| `track`                    | markerless SDF tracking, off by default in the app (see below)                                                                    |
| `testing` (subpath export) | analytic scenes rendered to exact depth images                                                                                    |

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

## Example: a turntable scan

```ts
import {
  cropToCylinder,
  cubeAround,
  DEFAULT_INTEGRATE_OPTIONS,
  extractSurfaceNets,
  TsdfVolume,
  turntablePose,
} from '@monoclejs/fusion'

const volume = new TsdfVolume(cubeAround(axis.point, 0.3, 256))
for (const { degrees, depth } of frames) {
  const cropped = cropToCylinder(depth, k, axis, { radius: 0.12, minHeight: 0.003, maxHeight: 0.3 })
  volume.integrate(cropped, k, turntablePose(axis, degrees), DEFAULT_INTEGRATE_OPTIONS)
}
const mesh = extractSurfaceNets(volume.grid, volume.tsdf, volume.weight)
```

## Tests

```sh
pnpm --filter @monoclejs/fusion test
```

Tests render analytic scenes from known poses, so they measure error against
the truth rather than judging output by eye.
