# Phase 3: the object engine

Numbers measured on 2026-12-08 on the same M1 as Phase 1, on the same sixteen
fixtures (generator v2 adds an empty-scene frame to each). Regenerate from
`sidecar/` with:

```
python -m monocle_eval baseline --engine walk,object,object-bg --reuse-depth
```

Every run, scored, is in [object-engine-runs.md](object-engine-runs.md), with
per-frame detail in the JSON beside it.

## What was built

`ObjectScanFusion` in `sidecar/monocle_sidecar/tracking/`:

- **Tracks whatever holds still relative to the object.** On a turntable that
  is the object alone, so keypoints come only from inside its mask. When the
  camera moves around a still object it is the whole scene.
- **PnP against a map** instead of a two-view essential matrix. Each frame is
  placed against points seen by recent keyframes and relocalizes against the
  whole map after a lost stretch, with three times the usual evidence.
- **Windowed bundle adjustment** (numpy, Schur complement, Huber loss) with
  the depth model as a weak prior. Points seen by a single keyframe are left
  out of the solve, since they cannot inform a pose.
- **Deferred, masked fusion.** A keyframe is fused once it leaves the window,
  at its refined pose, with its own disparity-to-depth fit, and only on the
  object's pixels.

The harness compares three engines: `walk` (the shipped `LiveWalkFusion`),
`object` (the new engine with the fixtures' true masks), and `object-bg` (the
new engine with masks from `models/mask/background_diff.py`, which compares
each frame with the empty scene; still-camera fixtures only).

## Results

Mean F tracked (F-score at 5 mm, aligned only by the estimated camera track,
failed runs count as 0) and frames placed, per capture mode:

| mode            | depth             | shipped     | object      | object, empty-scene masks |
| --------------- | ----------------- | ----------- | ----------- | ------------------------- |
| orbit           | exact             | 0.31 (100%) | 0.95 (100%) | n/a                       |
| orbit           | Depth Anything V2 | 0.26 (100%) | 0.36 (100%) | n/a                       |
| turntable       | exact             | 0 (0%)      | 0.87 (100%) | 0.83 (100%)               |
| turntable       | Depth Anything V2 | 0 (0%)      | 0.47 (100%) | 0.44 (100%)               |
| turntable+board | exact             | 0.06 (99%)  | 0.95 (100%) | 0.52 (100%)               |
| turntable+board | Depth Anything V2 | 0.03 (99%)  | 0.25 (100%) | 0.15 (99%)                |
| turntable+mask  | exact             | 0.08 (58%)  | 0.81 (100%) | 0.81 (100%)               |
| turntable+mask  | Depth Anything V2 | 0.13 (58%)  | 0.04 (100%) | 0.03 (100%)               |

## What the numbers say

**1. Turning the object works.** The shipped engine places none of the plain
turntable frames. The object engine places all of them, at 0.3 to 0.8 degrees
of rotation error per 10 degree step with exact depth and 0.4 to 1.1 with
Depth Anything V2.

**2. Moving the camera: track the scene, fuse the object.** On orbits the
engine tracks the whole scene, at 0.05 to 0.15 degrees per step with exact
depth (shipped: 0.73 to 1.27) and 0.06 to 0.32 with Depth Anything V2. Tracking
only the object there was worse than shipped (0.4 to 1.5 degrees, 23 of 36
blob frames). The mesh holds only the object: 0% off the object with exact
depth, against 98 to 99% table and wall from the shipped engine.

**3. Empty-scene masks nearly match true masks on plain turntables** (0.83
against 0.87 with exact depth). They need a still camera and one frame without
the object. Their limit is anything that turns with the object: on the board
fixtures the board is masked in as object and fused. The fix is a plate cut
(drop what lies on the turntable plane), not a better mask.

**4. Depth Anything V2 is now the limit.** With exact depth the engine scores
0.87 to 0.95. With the model it scores 0.25 to 0.47. On turntables the shape
alone (after ICP) mostly survives (0.95 to 1.00 on the box and book, 0.87 on
the mug), so what is lost there is scale and placement. On orbits even the
shape suffers (0.40 to 0.85): the object sits at a different depth in every
view, and the model's error changes from frame to frame, so the per-frame depth
fits disagree. That is Phase 5's job (temporally consistent or metric depth
models). Tracking is no longer the main problem: orbit poses with the model
are close to those with exact depth (0.06 to 0.32 degrees per step against 0.05
to 0.15).

**5. Blacked-out frames still break Depth Anything V2** (turntable+mask, F near
0), as Phase 1 found. The app masks depth after inference, so it never feeds
the model such frames; this fixture mode only tests tracking with exact depth.

**6. Speed.** About 2 to 4 s for 36 turntable frames and 6 to 8 s for an orbit,
after Depth Anything V2 (cached across engines here). The bundle solve was the
cost: dense einsum loops and every single-view point took an orbit to 33 s.

Measured along the way:

- Relocalizing on too little evidence was the worst failure: on the turntable
  book, two lost frames were followed by a relocalization on 22 inliers to a
  pose 122 degrees off. The whole-map search now needs three times the usual
  inliers, and the depth-scale sanity check compares each frame with the
  previous one rather than the first (the book's scale drifted 1.17, 1.28, 1.37
  as it turned edge-on, all genuine).
- The empty-scene mask fills only pinholes, under 1% of the object. Filling
  every enclosed hole fused the wall seen through the mug handle (mask IoU 0.91
  against 0.93). The more accurate mask cost the mug some tracking (fewer
  keypoints on the handle): its F tracked fell from 0.47 to 0.38 with exact
  depth while its shape F stayed 0.97.

## Not yet done

- **The app does not use the engine yet.** It needs the capture-mode choice
  (turn the object or move the camera, which decides what is tracked) and, for
  empty-scene masks, a "clear the table" capture step. Both wait on the
  default-mode decision in [OVERHAUL-PLAN.md](../OVERHAUL-PLAN.md) section 11.
- A model mask (ISNet) for moving-camera captures, where there is no empty
  scene to compare against.
- The plate cut for turntables, the board recipe with true scale, and the
  finishing chain (Phase 3 items 4 to 6).
- Real webcam captures.
