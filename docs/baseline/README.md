# Baselines

Phase 3's object engine, and the finish stage that crops every Object scan
to the object, have their own write-up: [object-engine.md](object-engine.md).
The rest of this page is Phase 1, measured before that stage existed.

## Phase 1

Numbers measured on 2026-12-07 on an M1 MacBook (macOS 12.7.4, onnxruntime
1.19.2). They answer the Phase 1 questions in
[OVERHAUL-PLAN.md](../OVERHAUL-PLAN.md) section 8 and set the floors the CI walk
tier enforces. Everything here is regenerated from `sidecar/` with
`python -m monocle_eval` (see the [README](../../README.md#development)).

Files:

- [walk-before.md](walk-before.md), [walk-after.md](walk-after.md): every
  fixture, scored, before and after the tracking fix below. The JSON beside
  each has per-frame detail.
- [compute-depth.md](compute-depth.md), [compute-mask.md](compute-mask.md):
  per-frame model timing by execution provider.
- [object-engine.md](object-engine.md) and
  [object-engine-runs.md](object-engine-runs.md): Phase 3, three engines on
  every fixture.

### Fixtures

Sixteen synthetic scans rendered with exact depth, camera poses, and object
masks: four objects (a 10 x 8 x 12 cm box, a mug with a handle, an organic
blob, a 2.5 cm thick book), each captured four ways, 36 frames at 640 x 480
over a full turn:

| mode            | what happens                                                              |
| --------------- | ------------------------------------------------------------------------- |
| orbit           | the camera circles a still object; the room (table, wall) is still        |
| turntable       | the camera is still, the object turns on a plate, the room is still       |
| turntable+mask  | as turntable, with everything but the object blacked out (a perfect mask) |
| turntable+board | as turntable, with a ChArUco board printed on the plate                   |

Since generator v2 each fixture also holds `background.png`, the empty scene
from the first camera (plate in, object out), for empty-scene masks.

Each fixture runs twice: with ground-truth depth, which isolates tracking and
fusion, and with the shipped Depth Anything V2 small.

### What the numbers say

**1. The tracker was the main defect, and it is fixed.** `LiveWalkFusion` ran
ORB on the image after striding it down to the depth grid, about 214 x 160 for a
640 x 480 webcam frame. On the same frame pairs ORB at full resolution has 0.4
to 2.5 degrees of rotation error, while on the strided image it has 9 to 18.
Tracking now runs on the full image and fusion stays on the depth grid:

| orbit fixtures                           | before          | after              |
| ---------------------------------------- | --------------- | ------------------ |
| frames placed                            | 50%             | 100%               |
| rotation error per 10 degree step        | about 6 degrees | 0.7 to 1.3 degrees |
| mean F tracked, exact depth              | 0.07            | 0.31               |
| mean F tracked, Depth Anything V2        | 0.07            | 0.26               |
| F on shape alone (after ICP), per object | about 0.25      | 0.43 to 0.74       |

Before the fix, exact depth did no better than Depth Anything V2. Tracking was
the bottleneck, not depth.

**2. Turning the object fails, as predicted, and a mask alone does not rescue
it.** With a still room in view the tracker sees no motion and places 0 of 36
frames, so no mesh forms. With a perfect mask it places 58% of frames, but with
4 to 9 degrees of rotation error, and the symmetric mug places only 4 frames:
too few features on the object alone for a two-view essential matrix. With a
board on the plate it places 99% of frames (it tracks the board), but the still
room is fused at the moving poses and smears over the object (F near 0). Phase 3
needs both pieces of its design: a mask that removes the room from fusion, and
pose from depth-backed 3D to 2D matches (PnP), not from a two-view essential
matrix.

**3. Depth Anything V2 is stable enough for one frozen scale on normal frames,
and breaks on blacked-out frames.** The median relative depth error on the
object with one inverse-depth affine fit on the first frame and reused stays at
2 to 10% across a full turn (worst frame 13%). Refitting every frame does not
help much, because the fit uses the whole image. On masked frames (black
background) the error jumps to 23 to 32%. The mask must be applied to the depth
map after inference, never to the image before it.

**4. Core ML through onnxruntime 1.19 does not speed up depth; WebGPU does.**
Depth Anything V2 small, per frame:

| input                      | sidecar CPU | sidecar Core ML               | in-app WebGPU (fp16) |
| -------------------------- | ----------- | ----------------------------- | -------------------- |
| 518 x 518 (sidecar size)   | 901 ms      | 1343 ms (best Core ML option) | not measured         |
| 308 x 308 (live view size) | 284 ms      | 490 ms                        | 115 ms               |

Core ML takes 534 of the model's 662 nodes and hands the rest back to the CPU;
the switching costs more than it saves. The fp16 export gets no Core ML nodes at
all. The plan's assumption that enabling the Core ML provider would speed up
depth on macOS 12 is wrong for the pinned runtime. WebGPU in the renderer is
2.5x faster than the sidecar CPU and works on this Mac. Phase 5 should weigh
running depth in the renderer (or a native Core ML model) over the onnxruntime
Core ML provider.

**5. ISNet is the mask model; BiRefNet-lite is out.** At 1024 x 1024:

| model         | CPU      | Core ML     | Core ML agrees with CPU |
| ------------- | -------- | ----------- | ----------------------- |
| ISNet         | 1811 ms  | 300 ms (6x) | yes (corr 1.0000)       |
| BiRefNet-lite | 12397 ms | 78742 ms    | no (corr 0.28)          |

ISNet on Core ML costs a 35 s compile on first load, so the compiled model must
be cached. Licensing: upstream DIS (ISNet) is Apache-2.0, but the
`onnx-community/ISNet-ONNX` conversion's model card says AGPL-3.0. The owner
accepted AGPL (plan section 11), so that conversion ships as is
(`models/mask/isnet_onnx.py`); its masks score with the true masks on the
fixtures ([object-engine.md](object-engine.md)). onnxruntime 1.19 cannot keep
the compiled Core ML model between runs, so the first masked frame of each
app session pays the compile.

### Not yet measured

- **Real captures.** The three real webcam captures the plan calls for
  (turn-the-object, move-the-camera, turntable with a board) need someone at a
  camera. Start the app with `MONOCLE_KEEP_SESSIONS=1`, scan, quit, and run
  `python -m monocle_eval score-capture <kept folder>/frames`.
- **Off-object share.** In every orbit run 94 to 99% of the mesh is table and
  wall, not object, which is why F tracked is far below F shape. Phase 3's
  masked fusion brings this to 0% with exact depth (see
  [object-engine.md](object-engine.md)).
