# Phase 3: the object engine

Numbers measured on 2026-12-08 on the same M1 as Phase 1, on the same sixteen
fixtures (generator v2 adds an empty-scene frame to each). Regenerate from
`sidecar/` with:

```
python -m monocle_eval baseline --engine walk,object,object-bg --reuse-depth
```

Every run, scored, is in [object-engine-runs.md](object-engine-runs.md), with
per-frame detail in the JSON beside it. These tables include the audit fixes
and the finish stage below; the first Phase 3 numbers are in git history
(commit 8ab6b18). The orbit rows and the ISNet column come from the later
runs in [object-engine-isnet-runs.md](object-engine-isnet-runs.md), after
finding 5 was fixed.

## What was built

`ObjectScanFusion` in `sidecar/monocle_sidecar/tracking/`:

- **Tracks whatever holds still relative to the object.** On a turntable that
  is the object alone, so keypoints come only from inside its mask. When the
  camera moves around a still object it is the whole scene.
- **PnP against a map, in two passes.** A seed pose comes from descriptor
  matches against the newest keyframe; every point recent keyframes saw is
  then projected with it and matched by position (`guided.py`), and PnP runs
  again. After a lost stretch the seed comes from the whole map, with three
  times the usual evidence.
- **Windowed bundle adjustment** (numpy, Schur complement, Huber loss) with
  the depth model as a weak prior. Points seen by a single keyframe are left
  out of the solve, since they cannot inform a pose.
- **Deferred, masked fusion.** A keyframe is fused once it leaves the window,
  at its refined pose, with its own disparity-to-depth fit. A turned object
  fuses only its own pixels; a moving camera fuses the object plus a margin,
  then drops the surface outside the object's masks (finding 5).

And a finish stage, `sidecar/monocle_sidecar/finishing/`, that every Object
scan now runs, the shipped engine's included:

- **The axis** the cameras circled, fitted to the camera centers (a quarter
  turn or more, cameras above the object). Without one the mesh passes
  through unchanged.
- **Crop** to a cylinder around that axis, 0.6 of the camera circle's radius.
- **Cut the support:** the highest layer of upward-facing surface with
  almost nothing under it within its own footprint, cut a voxel above its
  top. Plate, board, table, or a plate on a table.

The harness compares four engines: `walk` (`LiveWalkFusion`, shipped before
Phase 3), `object` (the new engine with the fixtures' true masks),
`object-bg` (the new engine with masks from
`models/mask/background_diff.py`, which compares each frame with the empty
scene; still-camera fixtures only), and `object-isnet` (masks from the ISNet
model, `models/mask/salient.py`).

## Results

Mean F tracked (F-score at 5 mm, aligned only by the estimated camera track,
failed runs count as 0) and frames placed, per capture mode:

| mode            | depth             | shipped     | object      | empty-scene masks | ISNet masks |
| --------------- | ----------------- | ----------- | ----------- | ----------------- | ----------- |
| orbit           | exact             | 0.61 (100%) | 0.99 (100%) | n/a               | 0.99 (100%) |
| orbit           | Depth Anything V2 | 0.54 (100%) | 0.64 (100%) | n/a               | 0.64 (100%) |
| turntable       | exact             | 0 (0%)      | 0.83 (100%) | 0.83 (100%)       | 0.99 (100%) |
| turntable       | Depth Anything V2 | 0 (0%)      | 0.55 (100%) | 0.50 (100%)       | 0.59 (100%) |
| turntable+board | exact             | 0.09 (99%)  | 0.91 (100%) | 0.99 (100%)       | 0.99 (100%) |
| turntable+board | Depth Anything V2 | 0.04 (99%)  | 0.47 (100%) | 0.44 (100%)       | 0.31 (100%) |
| turntable+mask  | exact             | 0.14 (58%)  | 0.84 (100%) | 0.92 (100%)       | n/a         |
| turntable+mask  | Depth Anything V2 | 0.14 (58%)  | 0.09 (100%) | 0.16 (100%)       | n/a         |

Off the object: 0% on every exact-depth turntable run of the object engine,
0 to 2% on its orbits (8 to 11% on the flat book), 1 to 6% on board runs
with empty-scene masks and Depth Anything V2 (56 to 79% before the support
cut), and 0 to 13% for the shipped engine on orbits (94 to 99% in Phase 1).
ISNet masks keep the plate as part of the object; see finding 8.

## What the numbers say

**1. Turning the object works.** The shipped engine places none of the plain
turntable frames. The object engine places all of them, at 0.25 to 0.55
degrees of rotation error per 10 degree step with exact depth and 0.31 to
0.69 with Depth Anything V2.

**2. A printed board needs matching by position.** The board's corners all
look alike and the board repeats every quarter turn. Matching the recent
keyframes' 11,000 points by descriptor left about 10 true matches out of
205, so frames lost track and relocalized to the board's quarter-turn twin,
90 degrees off: F 0.00 on the mug and 0.07 on the blob with empty-scene
masks. Seeding from the newest keyframe and then matching by projected
position fixed it (0.97 to 1.00 on all four) and cut rotation error almost
everywhere (board fixtures 0.12 to 0.18 degrees per step down to 0.07 to
0.11). It also stops look-alike points being re-added as new map points.
Cost: bundle adjustment has more observations, so runs take 30 to 60%
longer (3 to 7 s for a turntable, 7 to 14 s for an orbit, 11 to 15 s for a
board with empty-scene masks).

**3. Moving the camera: track the scene, fuse the object.** On orbits the
engine tracks the whole scene, at 0.03 to 0.13 degrees per step with exact
depth (shipped: 0.73 to 1.27) and 0.05 to 0.31 with Depth Anything V2.

**4. The finish stage isolates the object.** Cropping to the camera axis and
cutting the support took the shipped engine's orbit meshes from 98% table
and wall to 0 to 13%, and doubled its F tracked (0.31 to 0.61 exact, 0.26 to
0.54 with the model). Cutting the table alone was worse than nothing: the
wall came loose as the largest piece and the cleanup kept it (F 0.15 to 0 on
orbit-box). With Depth Anything V2 a fused board is not flat (a layer 12 mm
thick whose rim bends 15 to 21 cm out), so "nothing under it" is tested only
within the layer's own footprint.

**5. Solved: a moving camera has to fuse some background.** On orbits with
Depth Anything V2 the shipped engine scored higher (0.54 against 0.38)
despite 5 to 10 times the rotation error. Measured per fused frame against
true depth on the object, both engines' depth was equally good (median
depth ratio 0.95 and 0.96 after the track's scale, frame-to-frame spread 2%
and 3%), and bypassing the finish stage changed nothing. Changing one
fusion setting at a time on the four orbits:

| change                              | mean F tracked | orbit-mug |
| ----------------------------------- | -------------- | --------- |
| none (object pixels only)           | 0.38           | 0.11      |
| truncation 3 cm (as the shipped)    | 0.28           | 0.11      |
| voxels 6 mm (as the shipped)        | 0.27*          | 0.10      |
| no silhouette trim                  | 0.31*          | 0.15      |
| no depth-edge test                  | 0.28*          | 0.11      |
| shared affine, not each frame's own | 0.54*          | 0.55      |
| object plus 8 px of surroundings    | 0.63           | 0.75      |
| object plus 20 px                   | 0.64           | 0.74      |
| every pixel                         | 0.64           | 0.75      |

Rows marked * ran on box and mug only, where the unchanged engine's mean is
0.27.

Fusing only the object's pixels throws away the observations that carve
free space: a background pixel near the silhouette says "nothing here, up
to the table", which removes the model's depth errors from the volume
around the object. Exact depth has no such errors, so it scored 0.97 to
0.99 either way. The engine now fuses the object plus an 8 grid pixel margin
when it tracks the scene (`fuse_on="around-object"`, `FUSE_MARGIN_PX` in
`tracking/frame.py`), which keeps the far room out; a turned object still
fuses only itself, since its background does not turn with it. Orbits with
the model: 0.63 (box 0.47, mug 0.75, blob 0.31, book 1.00), exact 0.99.
The blob stays low on tracked F (shape 0.79): its scale and placement, not
its shape. `tests/test_object_scan.py` holds the mug above 0.5.

The margin also fuses a ring of plate and table, and the support cut could
not always find it: on the flat book the plate was 8% of the mesh, under the
cut's 10% minimum, so the cut fell to the table and left the plate (41% of
the mesh off the object with exact depth, 79% with the model). Since the
masks already say what the object is, the engine now projects each fused
vertex into the fused keyframes and keeps it only when it lands inside the
object's mask (grown by 1 grid pixel) in at least 70% of the views that see
it (`tracking/silhouette.py`). The object projects inside its mask from
every view; the table beside it falls outside from most. Orbits: 0 to 2% off
the object (book 8 to 11%), F unchanged (0.64 with the model, 0.99 exact).

**6. Depth Anything V2 remains the limit elsewhere.** With exact depth the
engine scores 0.83 to 0.99; with the model 0.38 to 0.55. On turntables the
shape alone mostly survives (0.85 to 1.00 on box, book, mug), so what is lost
is scale and placement. That is Phase 5's job.

**7. Blacked-out frames still break Depth Anything V2** (turntable+mask, F
near 0), as Phase 1 found. The app masks depth after inference, so it never
feeds the model such frames; this fixture mode only tests tracking with exact
depth.

**8. ISNet masks score with the true masks, but keep the plate.** With no
empty scene (a moving camera, or a turntable whose empty-scene step was
skipped) the mask comes from ISNet. On orbits it matches the true masks
(0.64 and 0.99); on plain turntables it scores higher (0.59 against 0.55
with the model, 0.99 against 0.83 exact), since the plate it keeps turns
with the object and gives the tracker texture. It does keep the plate in the
mask, which leaves plate in the mesh when the support cut misses it: 42% on
the orbit book and 45% on the turntable mug with the model, 87% on the board
book (where the model also fuses the book into the board, F 0.08). Board
turntables with the model fall to 0.31 (0.44 to 0.47 with the other masks).
Phase 1 measured ISNet at 300 ms a frame on Core ML after a 35 s compile on
first load, which onnxruntime 1.19 cannot cache between runs; through the
harness an ISNet run takes 20 to 60 s against 8 to 12 s.

Measured along the way:

- F tracked on the mug swings by about 0.2 between runs that differ only in
  solver tolerances (0.39 to 0.63 with exact depth), while its shape F stays
  0.96: at a 5 mm threshold a few millimeters of track error move the whole
  mesh. Differences under 0.2 on one fixture are noise.
- Relocalizing on too little evidence was the worst failure in the first
  version: on the turntable book, two lost frames were followed by a
  relocalization on 22 inliers to a pose 122 degrees off. The whole-map
  search needs three times the usual inliers, and the depth-scale check
  compares each frame with the previous one (the book's scale drifted 1.17,
  1.28, 1.37 as it turned edge-on, all genuine).
- The empty-scene mask fills only pinholes, under 1% of the object. Filling
  every enclosed hole fused the wall seen through the mug handle (mask IoU
  0.91 against 0.93).
- From the audit: a mask provider that sees no object now gives an empty
  mask (it used to mean "no masking", so the whole room was tracked and
  fused), a mask at the wrong size is refused, and a frame whose depth
  cannot be measured keeps the previous frame's depth scale.

## Depth Anything 3 (2026-12-09)

`MultiViewObjectFusion` (harness engines `da3` and `da3-isnet`) predicts
depth and poses for up to 16 views in one Depth Anything 3 pass and fuses them
like the object engine. With true masks and DA3-BASE on MPS (about 23 s per
fixture), F at 5 mm tracked / after ICP: orbit-box 0.99 / 1.00, orbit-blob
0.93 / 0.95, orbit-mug 0.90 / 0.92, orbit-book 0.54 / 0.99 (alignment offset;
the shape is right). Every orbit view placed, median rotation error 0.6 to
0.7 degrees. One scale fits every view's depth to 1 to 1.5%, which Depth
Anything V2 per frame cannot do; that is the gap.

Turntables do not work yet: with the room still, DA3 puts every camera in one
place (rotation error 20 degrees, the step). With the background blanked the
poses come right (1.7 degrees) but F is 0.23 to 0.26.

## Not yet done

- The app runs the object engine for both choices: a moving camera with
  ISNet masks, a turned object with empty-scene masks (ISNet when skipped).
  Not yet tried on a real webcam capture of either.
- ISNet keeps the plate under the object (finding 8). A depth gate or a
  more tolerant support cut would take it out.
- The board recipe with true scale (the board's detected plane replaces the
  estimated support), closing the base, and the rest of the finishing chain
  (Phase 3 items 4 to 6).
- Real webcam captures.
