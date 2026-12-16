# Mesh fixing: audit, research and plan

Written 16 December 2026 for planning. The owner's intent: after a scan,
show the raw result, then let the user dial in fixes and experiment, and
never make a scan worse without saying so. This file audits what MONOCLE
does today against that intent and against the agreed design in
`Safe mesh repair and DA3 refinement.md`, and collects web research on
repair methods and on how other scanning tools handle post-processing.
Three full reports follow the summary. The synthetic experiments behind
the code findings are in `mesh-fixing-experiments/`; the handle deletion
was re-run and confirmed by hand.

## Where we are

- **The raw scan is never shown.** Every engine runs a fixed, destructive
  finish (isolate, crop, support cut, keep-pieces, Taubin smoothing,
  decimation, levelling, ground placement) before anything reaches the
  viewer. The raw fused mesh survives in the session cache
  (`cache/fuse/<key>/fused.ply`) but nothing reads it back. The only lever
  is the quality tier, chosen before the run. Nothing is labelled,
  reversible or comparable.
- **Measured silent losses** (synthetic scenes through the shipped code, no
  warning in any case):
  - the 0.2-of-largest piece rule deleted a mug handle left 5 mm apart by
    fusion (1,828 handle vertices after isolate, 0 after cleanup) and a cap
    beside a can;
  - the support cut took a figurine's 6 mm base and 4.7 mm of the figure;
  - on a dinner plate the support cut took the plate's own well as the
    table and left the rim;
  - every object on a table loses its bottom 4 mm or more and is left open
    there, so the STL is not watertight;
  - the camera-axis crop cut 8 cm off a 50 cm object.
- **Done as agreed:** hole filling off, smoothing moves positions only,
  decimation keeps measured colours, pieces judged before the non-manifold
  repair. Decimation costs little detail (high tier kept 0.81 of a 0.8 mm
  relief) but is the slowest step (7 to 17 s at 637k triangles).
- **Missing from the agreed design:** labelled layers, checks against the
  recorded views, any confirmation when the piece count changes, a
  seen-count rule for pieces (the fused mesh keeps no weights), a base cap,
  a print check. The turntable hull, laser and silhouette paths finish
  inside their engines, before the raw mesh is cached.
- **Tests:** one end-to-end check scores a finished box against truth. No
  test has a handle, base, cavity or plate; nothing compares raw to
  finished.

## What works and what does not (research)

- **Fix before the mesh where possible.** Filtering depth images before
  fusion, a constrained or calibrated table plane, cropping before
  meshing, and re-extracting the TSDF at a different weight floor or voxel
  size beat global repairs afterwards. Re-fusion as a slider is
  non-destructive and stays near-manifold.
- **Keep-largest deletes real parts** in every tool that has it (MeshLab,
  Meshmixer, EXScan's own docs). Show pieces as a list the user ticks, and
  judge by how often each was seen, not by area alone.
- **Hole filling** caps openings that are meant to be there (cup mouths);
  screened Poisson bulges on open scans; watertight wrappers thicken thin
  walls. Only for printing, only on request, with the change shown.
- **Smoothing** (Taubin, HC) is safe in small doses; bilateral or
  normal-filtering keeps edges. Laplacian shrinks.
- **Decimation** by quadric error is the standard; specify it by a
  deviation in millimetres or a triangle budget with the error reported.
  three.js `SimplifyModifier` is slow and poor on scans; meshoptimizer
  (MIT, WASM) is the in-browser choice.
- **Levelling** from the support plane, not PCA; print orientation from
  stable poses (trimesh).
- **Units** written in every export (glTF metres, 3MF millimetres, USD
  `metersPerUnit`).
- **USDZ:** AR Quick Look is reported to show vertex colours wrong (pink);
  a baked texture via xatlas avoids it. Unverified here: test on an iPhone.
- **Libraries and licences (checked 16 Dec):** meshoptimizer, manifold3d,
  xatlas, QuadriFlow, Instant Meshes are MIT/Apache/BSD. pymeshfix is now
  GPL-3.0 on GitHub (PyPI still says AGPL). MeshLib is non-commercial only:
  excluded. CGAL and MeshLab are GPL: optional, separately installed, for
  fair hole fill, isotropic remeshing and alpha wrap.
- **Patents to check before use:** the Waechter et al. multi-view texturing
  (mvs-texturing) and Wolff et al. visibility outlier removal both have US
  patents; claims not yet read.
- **Learned completion** invents geometry; not for a measuring tool.

## How other tools do it (UX research)

Most scanner suites run one dialog per step with Preview then Confirm, and
Confirm overwrites; undo is linear and MeshLab has none. Only Meshroom
(node graph recompute) and Blender (modifier stack) keep steps editable.
User complaints: cannot go back to try other fusion settings, meshing or
watertight loses detail the raw data had, keep-largest deletes parts, very
long high-detail runs. Patterns worth copying: presets that state their
budget (Apple's detail levels), view-only clipping kept apart from
destructive crops (Polycam), problems shown apart from the tools that fix
them (Blender 3D-Print Toolbox), a decimated proxy while dragging with the
full result after, labelled as which is on screen.

## Proposed direction

1. **Raw first.** `reconstruct` returns the raw fused mesh plus suggested
   fixes, not applied. The Result step opens on raw with its stats and a
   confidence view (how many views saw each area).
2. **A fix stack, fixed order, each step on/off with its own settings and
   a report:** crop, pieces (a list, not keep-largest), clean, smooth,
   close holes (print only, off by default), simplify (by mm), orient and
   scale, colour or texture. Presets (Print, Web/AR, Keep raw) fill the
   stack; they never hide it.
3. **Non-destructive data model.** The fuse stage keeps an immutable raw
   mesh with stable face ids, per-vertex evidence (view count, silhouette
   share) and the poses. Removals are masks over raw faces; additions are
   labelled patches; smoothing and decimation run last; levelling is a
   stored transform. Each step caches on the steps before it, so changing
   one setting reuses the rest. Sidecar calls: `finish.preview`,
   `finish.export`, `finish.analyse`.
4. **Where it runs.** Live in a worker in the app: clip-plane crop, piece
   list and highlighting, brush selection (three-mesh-bvh). On slider
   release: smoothing, meshoptimizer simplify, with a precomputed level of
   detail ladder for dragging. In the engine with progress and cancel:
   re-fusion, watertight rebuild, view-consistency checks, texture bake.
   Browser timings are estimates: benchmark on the M1 first. Avoid
   threaded WASM (COOP/COEP broke live depth on macOS 12 before).
5. **Make engines hand back raw.** Turntable hull, laser and silhouette
   paths must cache their raw output before any cleanup.
6. **Tests that would have caught today's losses:** mug with a gapped
   handle, figurine on a base, plate, cup mouth, long object; each asserts
   raw versus finished (piece count, volume, extent, watertightness).

## Open questions for the owner

- Should the Print preset make models watertight by default, with the
  change shown, or only on request?
- Should a scan's fix stack be saved and reopened later, or is re-running
  from raw enough?
- How long may a step take before it moves from the app to the engine with
  a progress bar?
- Is GPL acceptable for optional, separately installed repair tools
  (CGAL, MeshLab), as AGPL is?

## Review

Scope: every step between the fused mesh and the files the user saves, checked against `docs/research/Safe mesh repair and DA3 refinement.md` and the owner's intent (show the raw scan first, then let the user dial in fixes). Code read at `overhaul/phase-0` (95be45a). Synthetic experiments are in `docs/research/mesh-fixing-experiments/` (run `run.py <scene>` from the repo root with the sidecar venv) (`run.py`, `scenes.py`, `decimate.py`). They render known geometry at 36 circling poses, fuse it with the same legacy Open3D `ScalableTSDFVolume` the sidecar uses (2 mm voxels, 8-voxel truncation), then call the shipped `isolate_object` and `finish_fused_mesh` in the order `walk._finish` uses.

### Verdict

The user never sees the raw scan. Every engine runs a fixed, destructive finish before anything reaches the viewer. The only control after a scan is "Reconstruct again", and the only finishing parameter the user can change is the quality tier, which sets the decimation budget and is chosen in Advanced settings before the run. The raw fused mesh does survive on disk (`<session>/cache/fuse/<key>/fused.ply`), but nothing reads it back for display or export. Of the agreed design, two items have shipped: Taubin moves positions only, and decimation re-samples colour. Hole filling is also still off. No step is labelled, gated against the recorded views, reversible or comparable before/after. In the synthetic runs, four separate steps silently deleted real object parts, and none raised a warning.

### 1. Pipeline map

Object scan (`pipelines/walk.py`), which carries walk-around DA2, DA3, turntable, RGB-D, the in-app GPU mesh (`given_mesh`) and COLMAP photogrammetry:

| #   | Stage / step                                                                                                          | Where                                                                                               | Parameters                                         | User-tunable?                                            |
| --- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------- | -------------------------------------------------------- |
| 0   | Engine-internal carve: keep a vertex only if it lands inside the object mask in at least 70% of the views that see it | `tracking/silhouette.py:84-96`, called in `object_fusion.py:118,125`, `multiview_object.py:204,217` | `MIN_INSIDE_SHARE=0.7`, `RIM_TOLERANCE_PX=1`       | No                                                       |
| 0b  | Ciclop turntable hull: visual hull, Poisson, drop lowest 2% density                                                   | `ciclop/hull.py:22-29`                                                                              | `MISS_SHARE=1/12`, depth 8                         | No                                                       |
| 1   | Fuse, write `fused.ply`, placed poses, `up`, `isolated`, orbit warning                                                | `walk.py:231-293` (write at :266, orbit at :276-284)                                                | Cached by frames+engine, `FUSE_VERSION=8`          | Engine choice only                                       |
| 2   | Verdict (`sparse`) on the fused mesh                                                                                  | `walk.py:306`, `finishing/verdict.py:46-57`                                                         | 5000 / 400 tris, 0.5 piece share, 0.05 area/extent | No                                                       |
| 3   | Crop to a cylinder round the camera-circle axis                                                                       | `walk.py:309`, `finishing/isolate.py:39-53`, `crop.py:24,33-41`                                     | radius = 0.6 x camera radius                       | No                                                       |
| 4   | Find support layer and cut everything below `top + 4 mm`                                                              | `plate_cut.py:23,32-46`, `support_plane.py:128-173`                                                 | margin 4 mm, highest qualifying layer wins         | No                                                       |
| 5   | Degenerate/duplicate removal                                                                                          | `fusion/cleanup.py:58-61`                                                                           | none                                               | No                                                       |
| 6   | Keep pieces with area >= 0.2 of the largest                                                                           | `cleanup.py:23,66-76`                                                                               | `_KEEP_AREA_FRACTION=0.2`                          | No                                                       |
| 7   | Non-manifold edges repaired by deleting faces                                                                         | `cleanup.py:78`                                                                                     | Open3D default                                     | No                                                       |
| 8   | Hole fill (off)                                                                                                       | `cleanup.py:80-87`                                                                                  | Open3D default radius (unbounded)                  | No, off                                                  |
| 9   | Taubin x5, positions only                                                                                             | `cleanup.py:89-94`, `mesh_export.py:24`                                                             | 5 passes                                           | No                                                       |
| 10  | Quadric decimation to tier, then nearest-vertex colour                                                                | `cleanup.py:96-100,120-133`, `mesh_export.py:21`                                                    | fast 40k / balanced 150k / high 400k               | **Yes, before the run** (`AdvancedControls.vue:115-117`) |
| 11  | Drop non-finite vertices, recompute normals                                                                           | `cleanup.py:102-117`                                                                                | none                                               | No                                                       |
| 12  | Level: rotate so up = engine axis, else support normal, else path axis, else horizon                                  | `walk.py:317-324`, `level.py:42-97`                                                                 | horizon flatness 0.05, swing 0.1                   | No                                                       |
| 13  | Export: y-up turn, centre on origin, floor at y=0; STL and 3MF in mm, PLY/OBJ/GLB/USDZ in m; 3MF only with colour     | `mesh_export.py:49-97`, `outputs/export.py:33-111`                                                  | none                                               | Colour on/off                                            |
| 14  | Photogrammetry (COLMAP) texture bake from the finished `scan.ply`                                                     | `backends/photogrammetry.py:203-264`                                                                | texture size per tier                              | Tier                                                     |

Finish cache key: `stage_key("finish", FINISH_VERSION=6, {"quality"}, [fuse_key])` (`walk.py:123`). Isolation, cleanup, levelling and verdict are one atomic stage with one global version.

Paths that skip the walk recipe but still finish destructively:

- DA3 direct (`backends/multiview.py:176`) and the two-pass walk-around (`backends/walkaround.py:218`): `finish_fused_mesh` with no isolate or level, and no stage cache.
- Ciclop laser (`backends/ciclop_laser.py:100-108,150-159`): 0.4 mm downsample, statistical outlier removal, Poisson depth 8/9/10, drop the lowest 4% of vertices by density, crop to the point bounding box, then `finish_fused_mesh` (keep-largest, Taubin, decimation).
- COLMAP photogrammetry passes an injected engine, so `walk.py:99` gives it a throwaway cache. Every rerun repeats the whole SfM and fusion.
- Apple Object Capture (`_apple`, `photogrammetry.py:121-168`): only `ground_offset`. No MONOCLE finishing at all.

### 2. Findings ranked by risk

Each result comes from the synthetic scenes. "Silent" means `assess()` returned no warning and the result has no field saying that anything was removed.

**R1. The piece filter deletes handles and second objects (step 6). High risk, demonstrated.**

- Mug with its handle fused as a separate shell, 5 mm gap at the joints: handle 48.7 cm² against a 326.8 cm² body (0.149 < 0.2). The handle's 1,828 red vertices went to 0. Silent.
- Two objects on a table, an 8 cm can and a 2.4 cm cap beside it: the cap (23.7 cm², share 0.075) was deleted. Silent.
- With the handle attached, it survived, so the risk is whenever fusion breaks a joint. On DA2/DA3 that is common at depth edges, which the engines zero deliberately.
- The rule also runs on room scans (`given_records.py:152` marks only `isolated`, and rooms still get `clean_mesh`), so furniture split from the floor faces the same deletion.
- Test coverage: `test_fusion_export.py:139` asserts that a speck is dropped. Nothing asserts that a small real part survives.

**R2. The support cut takes a display base, or a whole flat object (step 4). High risk, demonstrated.**

- Figurine on a 6 mm display base, table masked out (the turntable case): the base top was taken as the support. All 2,112 base vertices were removed, plus another 4.7 mm of the figure (lowest point went from 6 mm to 11 mm). Silent.
- Dinner plate lying on a table: the plate's own well (z 4.7 mm) qualified as the "highest support". Only the rim ring survived (20,488 to 6,058 plate vertices). Silent.
- Every object standing on a table loses its bottom `top + 4 mm` (mug: lowest point 0 to 5 mm). On a warped DA2 board `top` reaches about 12 mm (`support_plane.py:17-19`), so roughly 16 mm goes. The base is left as an open rim. The promised base cap (`plate_cut.py:9-10`) does not exist, so the "STL (for 3D printing)" is not watertight.
- Tests cover a box on a plate and "a flat top over its own walls". They do not cover a base, a flat object or base height lost.

**R3. The axis crop cuts long objects (step 3). Medium-high, demonstrated.**

- 50 cm box with cameras 35 cm from the axis: crop radius 210 mm, ends cut at 211 mm. That is 8 cm of length (16%) gone, silently.
- Any object wider than 1.2x the camera-circle radius is cut: a close scan of a skateboard, a sword, or a person scanned at arm's length.

**R4. No "before" exists for the user (stages 1-13). High risk by design.** The viewer loads `previewPath`, the finished GLB or STL (`captureResult.ts:55-56`). The live GPU mesh shows during depth capture (`StageView.vue:87-93`) and is then replaced by the finished one. `verdict.py` judges the fused mesh but never compares fused against finished. The user cannot know a handle existed.

**R5. Non-manifold repair deletes faces (step 7). Medium, not separately measured.** The ordering fix (pieces judged first, `cleanup.py:63-65`) stops the bridge-then-island cascade that `test_fusion_export.py:202` pins. The deletion itself is unchanged, and the design asks for vertex splitting.

**R6. Levelling picks a wrong up without saying so (step 12). Medium, by reading.** Levelling is a pure rotation and is safe for geometry. The trouble is which up it picks:

- A wrongly chosen support (R2's plate well, or a slanted board within 10 degrees, `support_plane.py:63,195-203`) outranks the path axis.
- A tilted walk-around circle with no support levels to the tilt.
- Scanning from below flips `Axis.up` (`support_plane.py:122-125`), which turns the mesh upside down.
- The chosen source is stored in stage meta but never shown to the user.

In the synthetic runs up was exact (0.00 to 0.01 degrees).

**R7. Decimation and smoothing cost fine relief, not colour (steps 9-10). Low-medium, measured.** On a 637k-triangle sphere with 0.8 mm bumps at 5 mm wavelength:

| Tier     | Relief kept | p95 error | Time  |
| -------- | ----------- | --------- | ----- |
| high     | 0.81        | 0.15 mm   | 7 s   |
| balanced | 0.76        | 0.19 mm   | 11 s  |
| fast     | 0.75        | 0.25 mm   | 8.5 s |

At 12 mm wavelength every tier kept 0.96 or more. Colour stayed binary in both runs: the nearest-vertex re-sample works, though it aliases edges instead of greying them. Most of the loss at "high" comes from Taubin, which works per edge, so its strength depends on mesh density rather than voxel size. Decimation is the slowest finishing step, at 7 to 17 s for a large mesh. Isolation and piece filtering took 0.01 to 0.8 s.

**R8. The engines finish before finishing (steps 0, 0b, Ciclop). Medium.**

- The silhouette carve runs inside the engine, so `fused.ply` is already carved. A part a mask missed (a thin antenna, a handle the matting model cut) is gone before the cache.
- The Ciclop hull fills every cavity by construction, so cups come back solid.
- Ciclop laser Poisson plus a 4% density trim plus a bounding-box crop is a volumetric closure. The design ranks that as costing detail, and its output then goes through the 0.2 rule as well.

**R9. Hole filler stays wired with an unbounded radius (step 8). Latent.** It is off everywhere. Nothing yet stops whoever enables it from capping cup mouths.

**R10. Export details. Low.**

- 3MF is written only when colour exists (`export.py:83`). A no-colour scan has no 3MF.
- STL is the only print format offered without colour, and it has the open base from R2.

**Ground-truth coverage.** The only end-to-end gate, `test_eval_walk.py`, scores the finished, exported mesh of an orbiting box against truth (F >= 0.45). A box has no handle, no base, no cavity and no thin part. Nothing measures fused against finished, or what any step removed. `monocle_eval/scoring.py` undoes `exportFromFused` but never sees the raw mesh. The unit tests (test_isolate, test_support_plane, test_level, test_verdict, test_orbit, test_fusion_export, test_cleanup) check each step's intended behaviour on hand-made meshes. None checks a failure case from R1 to R3. All 72 tests in those files, plus the two cache-test files, pass on this machine (258 s).

### 3. Gaps against the agreed design and the raw-first intent

| Design requirement                                                                     | State                                                                                         |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Raw fused mesh immutable                                                               | Kept in the session cache only. Not exposed, not exportable, and already silhouette-carved    |
| Each correction a local, labelled layer                                                | No. One fused-in-place pass, no face labels                                                   |
| Accept only if the recorded views agree (free space, half-voxel fidelity, silhouettes) | No gate at finishing. Poses and masks are available (`placed.json`) but unused after the crop |
| No silent change in volume, genus or piece count                                       | Piece count changes silently (R1). Base height and base pieces silently (R2, R3)              |
| Hole filling off by default                                                            | Yes                                                                                           |
| Weight/observation-based piece filter instead of 0.2 area                              | No. The legacy TSDF exports no weights, and `fused.ply` stores none                           |
| Split non-manifold vertices instead of deleting                                        | No                                                                                            |
| Smoothing moves positions only                                                         | Yes (`cleanup.py:92-94`), tested                                                              |
| Colour re-sampled after decimation                                                     | Yes, tested                                                                                   |
| Before/after toggle, per-step metrics in mm                                            | No                                                                                            |
| Observed / weak / filled / inferred labels; "measured only" export                     | No                                                                                            |
| Base cap on the support plane; print gate (manifold check)                             | No. The base is an open rim and there is no watertight check                                  |
| Raw first, then user-dialled fixes                                                     | No. The only lever is the quality tier, set before the run                                    |

### 4. Proposed architecture: raw first, then user-dialled, reversible fixes

**Principle.** Fusion produces an immutable raw mesh with stable face ids plus the evidence needed to judge edits. Finishing becomes a recipe: an ordered list of operations, each pure and parameterised, evaluated lazily and cached by its prefix. The viewer shows raw by default. Fixes are proposed, never pre-applied.

#### What the fuse stage must keep (per fuse key)

- `raw.ply` with vertex and face order frozen. Face id = row index, and it never changes.
- `evidence.npz`:
  - per-vertex observation count (views that see it, from projecting into `placed.json` with a depth test against the recorded or predicted depth);
  - per-vertex silhouette inside-share (`inside_share` already computes this);
  - TSDF weight where the engine has one (the GPU path does, and the sidecar could move to the tensor `VoxelBlockGrid`).
- `seen_empty.npz` (later): the coarse 4 to 8 mm free-space grid for hole classification.
- `context.json`: placed poses, intrinsics, mask source and refs, voxel, truncation, engine `up`, `isolated`, warnings. Most of this is already in stage meta.
- The pre-carve mesh, or the carve demoted to a recipe op (`silhouette_keep`) for engines where it removes surface. Ciclop keeps `points.ply` and the untrimmed Poisson mesh with its densities.

#### Operation model

Three kinds of operation, applied in this order:

1. **Selections** produce a keep-mask over raw face ids: `crop_axis{fraction}`, `cut_support{layer, margin_mm}`, `remove_pieces{rule | ids}`, `silhouette_keep{share}`. They compose by AND. They are reversible by definition, and "show removed" is just the inverted mask drawn as a ghost.
2. **Additions** are labelled patches stored beside raw, never merged into it: `cap_base{plane}`, `fill_holes{max_perimeter_mm, require: never-seen}`, later `close_for_print`. Each patch carries its face label.
3. **Derivations** run last on the selected mesh plus patches, and their output is cached: `repair{nonManifold: split}`, `smooth{method, iterations}`, `decimate{triangles}`. `level{source}` and the export placement are 4x4 transforms stored with the recipe, never baked into geometry.

Each operation returns `(output, OpReport)`. The report holds:

- area and pieces removed or added;
- genus and volume change;
- observed-region fidelity p95 and max in mm (raw vertices above the evidence floor to the output);
- worst-view silhouette IoU;
- `needsConfirmation` when piece count or genus changes, or a removed piece has observation count above the body's 25th percentile.

An `analyse` pass, cached per fuse key, proposes the operations with their candidate parameters:

- every support layer, not just the highest, with its height and area;
- every piece, with area, observation and silhouette share;
- the crop radius against how far the object reaches;
- up candidates with their sources.

#### Sidecar API (JSON-RPC, alongside `reconstruct`)

- `reconstruct(...)` → `{ fuseKey, raw: {previewPath, counts, bbox}, analysis, proposedRecipe, warnings }`. Nothing is applied. `proposedRecipe` has each op with `enabled` set to the current defaults, so today's behaviour is one click away and the result can be compared with it.
- `finish.preview({ fuseKey, recipe, lod })` → `{ previewPath, faceLabels (uint8 per preview face: raw / removed / added / moved), reports: OpReport[] }`. Selection-only recipes answer in well under a second: the masks are bitsets, and isolate plus piece analysis measured 0.01 to 0.8 s. Previews of large meshes use a fixed viewer LOD that is labelled as a preview, so the 7 to 17 s decimation runs only for export.
- `finish.export({ fuseKey, recipe, formats, colour })` → today's `ReconstructResult` plus `recipe.json` written beside the files, with `exportFromFused` including the level turn. The default "measured only" export skips additions.
- `finish.analyse({ fuseKey })` for re-analysis after the analyser's version changes.

#### Cache

Replace the single `FINISH_VERSION` with per-op versions. The key for op i is `hash(fuse_key, op_0..op_i with params and versions)`, so changing the last op reuses every earlier output. Masks are stored as `npz` bitsets of raw face ids, which makes them cheap. Derived meshes are stored as PLY.

The fuse cache must persist for every engine. COLMAP and other injected engines should get the session cache keyed by their own parameters, not a temp directory, so dialling never re-fuses. The `provisional` discard rule stays. The recipe is persisted with the session, so reopening a scan restores the user's dial settings.

#### Renderer

The Result step opens on Raw, with a "Fixes" list:

- one row per op, with a toggle, its main parameter (crop radius, cut height, piece list with checkboxes, smoothing passes, triangle budget), and its report badge ("removed 1 piece, 48.7 cm², seen in 31 views: review");
- a before/after switch;
- a ghost overlay of removed faces;
- hatching for added patches.

Save exports the current recipe. Reconstruct again stays for fusion settings only.

#### Order of work

1. Return the raw preview and report what finish removed (pieces, base height lost, crop). This is small and ends silent loss on its own.
2. Split `_finish` into mask-based selection ops over stable face ids, with prefix caching.
3. Add the evidence arrays and the observation-based piece rule.
4. Add the renderer toggles.
5. Add the regression fixtures from section 2 to `monocle_eval`: handle with a gap, second object, display base, plate, long object, cup mouth. Each scores fused against finished as well as finished against truth.

## Research

This builds on `docs/research/Safe mesh repair and DA3 refinement.md` (called "the safe-repair report" below). That report already settled: weight-based island rules instead of the 0.2 area rule, free-space hole classification, HC over Taubin, the `FilterScope.Vertex` colour bug, decimation colour loss, the three watertight families with measured offset-wrapper thickening, the library install table on the M1, the view-consistency gates, and why learned completion fails. This note covers the operations it did not, adds licence and platform facts checked today (16 December 2026), and points back to it rather than repeating its numbers.

Labels used: **Established** means a paper, library doc or source code says it. **Reported** means issue trackers or forums. **Opinion** means my engineering judgement for MONOCLE, not measured.

### 1. Floater and island removal

Covered in depth by the safe-repair report (size rules delete handles; use fused weight or view count instead). Additions:

- **Visibility rule for photogrammetry and DA3.** Wolff et al. remove points "geometrically or photometrically inconsistent with the colored surface implied by the input" depth maps and images, which lets Poisson smooth less ([Wolff et al., 3DV 2016](https://ieeexplore.ieee.org/document/7785084); [Disney Research page](https://studios.disneyresearch.com/2016/10/25/point-cloud-noise-and-outlier-removal-for-image-based-3d-reconstruction/)). Established. Two US patents with the same title exist ([US10074160](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/10074160), [US10319080](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/10319080)); I did not check claims or status, so treat a direct reimplementation as a patent question. MONOCLE's existing 70 percent silhouette vote is a simpler, older idea (visual hull) and is not what those patents describe, as far as the abstract shows.
- **Libraries.** Open3D `cluster_connected_triangles` (MIT), trimesh `split(only_watertight=False)` (MIT), PyMeshLab `meshing_remove_connected_component_by_diameter` / `by_face_number` (GPL-3.0). All fine on macOS 12 arm64 per the safe-repair report. In the browser, connected components are a union-find over the index buffer, trivial to write in TypeScript; no library needed.
- **Cost.** Linear in faces. Never the bottleneck.

### 2. Outlier removal on points (Ciclop, COLMAP dense, DA3 clouds)

**Established.** Open3D provides statistical outlier removal (tutorial uses `nb_neighbors=20, std_ratio=2.0`) and radius outlier removal (`nb_points=16, radius=0.05` in the tutorial's units) ([Open3D outlier tutorial](https://www.open3d.org/docs/latest/tutorial/geometry/pointcloud_outlier_removal.html)). Both are local density tests. The Horus post-processing guide for the Ciclop says the cloud should be "largely free from noise" before Poisson, and that Poisson "partly filters the noise" ([CTU Horus guide](https://courses.fit.cvut.cz/BI-3DT/@B171/media/tutorials/scan/horus-guide-to-post-processing-of-the-point-cloud-1475833823.pdf)).

**What fails (opinion, from how the tests work).** Density tests remove isolated points but keep dense clusters of wrong points: laser reflections off a glossy part on the Ciclop, the "flying pixels" between foreground and background in Astra and DA3 depth, and doubled surfaces from pose error. They also thin real sparse regions, such as the top of a Ciclop scan where the laser hits at grazing angles. Radius must be set in scene units; Open3D tutorial values are for a metre-scale room, so on a 10 cm object in metres they are meaningless. Scale parameters to the voxel or median neighbour spacing, never constants.

**What works for MONOCLE.** Filter in image space before lifting to 3D: depth-jump edge masks (already in `frame.py` and `weights.ts`), confidence cuts for DA3, and for the Ciclop, Horus's own ROI and laser-line thresholds. Then one statistical pass with `std_ratio` 2 to 3 and neighbours 20 to 30 as a safety net. **Learned point cleaning** (PointCleanNet, Rakotosaona et al. 2020, [arXiv 1901.01060](https://arxiv.org/abs/1901.01060)) is trained on synthetic noise; I found no evidence it beats the density test on structured-light or laser data, so opinion: skip.

### 3. Support-plane and table removal (RANSAC)

**Established.** Open3D `segment_plane(distance_threshold, ransac_n=3, num_iterations)` returns the plane and inliers ([Open3D docs, same tutorial family](https://www.open3d.org/docs/latest/tutorial/geometry/pointcloud.html)). Older Open3D versions had a non-deterministic sampler, fixed in PR #6308 ([Open3D releases](https://github.com/isl-org/Open3D/releases)). Reported: Poisson in Open3D also varies run to run ([Open3D forum](https://forum.open3d.org/t/poisson-surface-reconstruction-has-random-behavior/222)). Seed both for reproducible tests.

**What fails.** RANSAC picks the plane with the most inliers, which on a close-up object is often the object's own flat face (a box side, a book cover), and on a room scan the wall. A distance threshold wider than the sensor noise cuts the bottom millimetres off the object; narrower leaves a noisy skirt. The object's base and the table share the contact ring, so removing the plane leaves a hole at the base that must then be capped (safe-repair report recommends a planar cap on the fitted plane).

**What works (opinion, consistent with MONOCLE's `support_plane.py`).** Constrain the fit: the plane normal must be near the gravity or turntable axis (known on the turntable, estimated from the camera's up vector or IMU otherwise), and it must lie below the object's centroid. For turntable scans the plane is known from calibration; do not estimate it at all. Cut at plane plus 1 to 2 sigma of sensor noise, then cap. Cost is milliseconds.

### 4. Cropping

**Established practice.** Every commercial scan app exposes a box or cylinder crop before meshing (Artec, Skanect: [Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)). Open3D `crop(AxisAlignedBoundingBox | OrientedBoundingBox)` on meshes and clouds.

**What works.** Crop before fusion or before meshing, not after, because volumetric methods (Poisson, TSDF) otherwise spend resolution on background and can bridge object to background. A turntable cylinder is the natural default since its axis is calibrated. In the UI, three.js `TransformControls` on a box gizmo plus a shader clip plane gives live preview for free. Opinion: an automatic "keep the cluster the camera was pointing at" seed (largest component intersecting the view centre ray) beats "largest component", which Meshroom disabled because the largest piece is sometimes background ([Meshroom manual](https://meshroom-manual.readthedocs.io/en/bibtex1/node-reference/nodes/MeshFiltering.html)).

### 5. Hole filling

The safe-repair report covers Liepa, CGAL fair fill, Open3D/VTK fill, the cup test and free-space classification. Additions:

- **Liepa's method** assumes "oriented connected manifold meshes" ([Liepa 2003](https://diglib.eg.org/items/bd5c3658-4de6-4336-a7bd-0baf4f5618ac/full)); it is implemented in OpenMesh ([OpenMesh HoleFiller](https://graphics.rwth-aachen.de/media/openmesh_static/Documentations/OpenMesh-Doc-Latest/a06308.html), BSD), Easy3D (GPL) and CGAL (GPL). The minimum-weight triangulation is O(n^3) in boundary length, which is why products cap hole size (established for the DP; CGAL offers a faster 3D Delaunay-restricted variant). Fails on holes whose boundary crosses itself in projection, on holes next to non-manifold vertices, and produces flat-ish patches on large curved holes.
- **Screened Poisson** ([Kazhdan and Hoppe 2013](https://www.cs.jhu.edu/~misha/MyPapers/ToG13.pdf); [PoissonRecon, MIT](https://github.com/mkazhdan/PoissonRecon)) fills every hole by construction. Parameters that matter: depth, `--pointWeight` (0 gives unscreened Poisson; default 4), `--samplesPerNode` (docs suggest 15 to 20 for noisy samples versus 1 to 5 for clean), and density output plus `SurfaceTrimmer --trim` (docs' example uses 7) ([PoissonRecon v6 docs](https://www.cs.jhu.edu/~misha/Code/PoissonRecon/Version6/)). Trim values are scene-dependent; nobody publishes a universal one. Needs oriented normals, which is its main failure source on Ciclop clouds (normals flip at thin parts).
- **Watertight wrapping**: CGAL Alpha Wrap (GPL), Huang Manifold (BSD-style licence, checked in the repo's LICENSE, [hjwdzh/Manifold](https://github.com/hjwdzh/Manifold)), point-cloud-utils (MIT). Measured thickening in the safe-repair report.
- **MeshFix / pymeshfix.** The upstream pymeshfix repo is now GPL-3.0 with a dual commercial option from IMATI-GE/CNR ([pymeshfix README](https://github.com/pyvista/pymeshfix)); the PyPI 0.18.1 classifier still says AGPL-3.0. Either is compatible with an AGPL app. MeshFix claims "regions of the surface without defects are left unmodified" ([pymeshfix 0.10 PyPI](https://pypi.org/project/pymeshfix/0.10/)), but by default keeps only the largest component and caps every hole (safe-repair report test). Reported odd results on meshes with holes plus self-intersections ([StackOverflow via archive](https://kiwix.lema.org/stackoverflow.com_en_all_2023-11/questions/73151037/pymeshfix-pyvista-unexpected-cleaning-result)).
- **MeshLib.** Strong hole filling and repair, macOS 12 arm64 wheels exist (`macosx_12_0_arm64` on PyPI 3.2.0.75, checked via the PyPI JSON API), and it lists WebAssembly support ([MeshLib licence page](https://meshlib.io/license/)). The licence is source-available, free only for "non-commercial research and educational projects", commercial use needs a paid licence. It is not OSI open source, so it cannot ship inside an MIT or AGPL app that others may sell. Exclude.
- **manifold3d** does not fill holes; it refuses non-manifold input and its `Mesh.merge` only welds near-coincident vertices ([manifold-3d types](https://unpkg.com/manifold-3d@4.0.0/manifold.d.ts)). It is a gate, not a repairer.

### 6. Making manifold and watertight for printing

Covered by the safe-repair report's six-step print path. Platform notes: **manifold3d 4.0.0** has arm64 wheels tagged macOS 11 and an npm WASM build (Apache-2.0, [elalish/manifold](https://github.com/elalish/manifold)), so the same strict check can run in Python and in the Electron renderer. Its `levelSet(sdf, bounds, edgeLength)` also extracts a guaranteed-manifold mesh from any SDF, which gives an in-browser re-extraction route from MONOCLE's GPU TSDF (opinion: worth a spike, since it removes the marching-cubes topology ambiguity cases). For 3MF, the core spec requires closed, consistently oriented meshes ([3MF core spec](https://github.com/3MFConsortium/spec_core/blob/master/3MF%20Core%20Specification.md)); STL has no such enforcement, so slicers auto-repair silently and Prusa warns those repairs recalculate everything ([Prusa blog](https://blog.prusa3d.com/repair-3d-models-errors_7529/)). Opinion: export 3MF as the print default and gate it.

### 7. Smoothing

The safe-repair report measured Taubin, Laplacian, HC, TwoStep and bilateral normal filtering. Primary sources for the methods: Taubin's lambda/mu filter ([Taubin 1995](https://graphics.stanford.edu/courses/cs468-01-fall/Papers/taubin-smoothing.pdf)), HC Laplacian ([Vollmer, Mencl, Müller 1999](https://doi.org/10.1111/1467-8659.00334)), bilateral mesh denoising ([Fleishman, Drori, Cohen-Or 2003](https://doi.org/10.1145/882262.882368)), bilateral normal filtering ([Zheng et al. 2011](https://doi.org/10.1109/TVCG.2010.264)). Parameters that matter: iteration count (every filter), lambda/mu for Taubin, sigma_c (spatial, should be about one to two voxels) and sigma_s (normal/range) for bilateral filters. Additions:

- **Browser.** None of these exist as a maintained JS library I could find; HC and Taubin are 50 lines over a CSR adjacency in TypeScript or WGSL and run in milliseconds on 200k vertices. Opinion: implement HC natively in the renderer for preview, keep Python as the reference.
- **Apply before decimation**, because decimation's quadrics lock in noise as features (opinion, consistent with the safe-repair ordering).

### 8. Decimation

**Established.** Quadric error metrics ([Garland and Heckbert 1997](https://www.cs.cmu.edu/~garland/Papers/quadrics.pdf)) are the standard. Edge-collapse methods "preserve the original topology but require a manifold input mesh" (paraphrased from [arXiv 2409.15458](https://arxiv.org/html/2409.15458v1)); decimation can also create non-manifold edges (reported for VTK, [VTK issue 9000](https://gitlab.kitware.com/vtk/vtk/-/issues/9000)). A 2025 paper states Open3D's QEM "often produce[s] simplified meshes that fail to meet quality goals" ([Kyushu proceedings](https://catalog.lib.kyushu-u.ac.jp/opac_download_md/7395564/2025_p0518.pdf)), though the safe-repair report measured it close to PyMeshLab on a planar test.

| Library                                | Licence | Python on macOS 12 arm64                                     | Browser       | Notes                                                                                                                                                                                                                                                                                                |
| :------------------------------------- | :------ | :----------------------------------------------------------- | :------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open3D `simplify_quadric_decimation`   | MIT     | Yes (0.19 installed; 0.20.0 wheel tagged macOS 11, untested) | No            | Has `boundary_weight`; averages colour                                                                                                                                                                                                                                                               |
| fast-simplification (pyvista)          | MIT     | Wheel tagged macOS 11                                        | No            | Fast-QEM; very fast, no attribute weighting                                                                                                                                                                                                                                                          |
| PyMeshLab quadric edge collapse        | GPL-3.0 | Imports; dylibs declare macOS 15 (safe-repair report)        | No            | Best controls (preserve boundary, normal, topology, texture)                                                                                                                                                                                                                                         |
| meshoptimizer `simplifyWithAttributes` | MIT     | No arm64 wheel for the Python port (sdist only)              | Yes, npm WASM | Attribute-aware error, vertex locks; [README](https://cdn.jsdelivr.net/gh/zeux/meshoptimizer@master/README.md)                                                                                                                                                                                       |
| three.js `SimplifyModifier`            | MIT     | n/a                                                          | Yes           | Reported unusably slow (55 s for 100 vertex removals on 203k positions) and shape-destroying on scans ([three.js forum](https://discourse.threejs.org/t/modifiers-simplifymodifier-performance-issue/10137), [forum](https://discourse.threejs.org/t/mesh-simplification-using-meshoptimizer/63002)) |

Opinion: meshoptimizer in the renderer for the GLB/web path (it also gives `EXT_meshopt_compression` via gltfpack), Open3D or fast-simplification in the sidecar, then re-sample colour from the full-resolution mesh as the safe-repair report showed. meshoptimizer needs indexed geometry, so weld first ([three.js forum](https://discourse.threejs.org/t/mesh-simplification-using-meshoptimizer/63002)).

### 9. Remeshing

**Isotropic.** Botsch and Kobbelt's split/collapse/flip/relax loop ([Botsch and Kobbelt 2004](https://doi.org/10.1145/1057432.1057457)) is in CGAL `isotropic_remeshing` (GPL), PyMeshLab `meshing_isotropic_explicit_remeshing` (GPL) and OpenMesh-based code. It improves triangle quality for UV unwrapping and normal filters but adds no detail, and its tangential relaxation drifts the surface by a fraction of the target edge (established property of projecting onto the input). The safe-repair report notes the target edge must be set to about one voxel explicitly.

**Quad.** Instant Meshes ([Jakob et al. 2015](https://rgl.epfl.ch/publications/Jakob2015Instant); BSD-3-style licence in [repo](https://github.com/wjakob/instant-meshes)), QuadriFlow (BSD-3-style, [repo](https://github.com/hjwdzh/QuadriFlow); "about four times fewer singularities than Instant Meshes" per [project page](https://stanford.edu/~jingweih/papers/quadriflow/)), QuadWild (GPL-3.0, original needs Gurobi; the Bi-MDF fork drops it, [repo](https://github.com/cgg-bern/quadwild-bimdf)). On scans: a 2026 comparison says Instant Meshes "frequently introduces an excessive density of singularities" ([TopGen, arXiv 2603.10606](https://arxiv.org/pdf/2603.10606)); a vendor claims Blender's QuadriFlow "refuses many" scanned meshes ([Superhive listing](https://superhivemarket.com/products/quadmend), marketing, unverified). QuadriFlow needs manifold, watertight input. `pynanoinstantmeshes` (BSD, macOS 11 arm64 wheel) wraps Instant Meshes for Python. Opinion: quads serve artists retopologising for games, not makers printing; offer Instant Meshes as an export option at most.

### 10. Re-fusing as a fix

**Established.** Open3D's tensor `VoxelBlockGrid.extract_triangle_mesh(weight_threshold=3.0)` skips voxels at or below the threshold ([Open3D VoxelBlockGrid](https://www.open3d.org/docs/latest/python_api/open3d.t.geometry.VoxelBlockGrid.html)). BundleFusion re-integrates frames at corrected poses ([Dai et al. 2017](https://arxiv.org/abs/1604.01093)). The safe-repair report measured that DA3 teddy detail depended on voxel size (4 mm lost the face, 2 mm kept it).

**What works.** Re-extraction at a higher weight threshold is the cheapest floater fix there is: it removes weakly observed surface without any mesh operation and keeps topology consistent. Re-fusing at a finer voxel recovers detail only if depth noise is below the voxel; DA3's 15 to 20 mm error means finer voxels mainly add noise there (safe-repair report numbers). Re-fusing at a coarser voxel is a legitimate "make it printable" path because TSDF output is already near-manifold, cheaper and more honest than offset wrapping. **What fails:** a higher threshold opens holes where coverage was thin (underside, crevices) and can disconnect thin parts. Opinion: keep the frames and poses for every scan so "re-fuse" is an always-available, non-destructive slider (voxel, weight floor), and report piece count and hole count beside it. Cost: seconds to tens of seconds on the M1 for an object.

### 11. Colour and texture

**Vertex colour versus bake.** Vertex colour resolution equals vertex spacing (2 mm vertices give at best 2 mm colour). Decimation averages it (safe-repair report). GLB carries `COLOR_0`, so web output can stay vertex-coloured. **USDZ cannot rely on vertex colour**: AR Quick Look users report `displayColor` renders pink and that "the only primvars currently supported in ARQL are texture coordinates" ([Apple forum 691674](https://developer.apple.com/forums/thread/691674)); a 2024 report says vertex colours show on Mac and Vision Pro but not iPhone ([Apple forum 757087](https://developer.apple.com/forums/thread/757087)). Apple's validation doc lists vertex colours as RealityKit-supported ([Apple docs](https://developer.apple.com/documentation/usd/validating-usd-files.md)), which conflicts. Reported, not settled; bake a texture for USDZ.

**Baking.** xatlas (MIT, [repo](https://github.com/jpcy/xatlas); Python wheel MIT, macOS 11 arm64; `xatlas-web` on npm) generates charts; it adds seam vertices, so per-vertex data must be remapped through its `vmapping` ([xatlas-python](https://pypi.org/project/xatlas/)). Two routes: (a) bake from the fused vertex colours (cheap, no sharper than the fusion), (b) project the keyframes onto the atlas with view selection and seam levelling as in Waechter et al. ([Let There Be Color, ECCV 2014](https://doi.org/10.1007/978-3-319-10602-1_54)). mvs-texturing is BSD-3, but its README warns of a US patent on the main algorithm and a research-only graph-cut dependency ([mvs-texturing](https://github.com/dthul/mvs-texturing)). Open3D's colour map optimisation (Zhou and Koltun 2014, MIT, cited in the safe-repair report) corrects camera drift for vertex colouring. **Seams:** visible seams come from exposure differences between keyframes and from bilinear bleeding across chart borders; fix with per-view gain compensation and padding/dilation of charts (established practice in xatlas `padding` and Waechter's leveling). Opinion: route (a) now for USDZ correctness, route (b) with a simple per-face best-view plus gain matching later, avoiding the patented MRF formulation until checked.

**Object Capture output** is already textured (`.full` produces five texture maps; preview, reduced and medium one) ([Apple PhotogrammetrySession detail docs](https://developer.apple.com/documentation/realitykit/photogrammetrysession/request/detail.md)). Any repair on it must carry UVs; operations that regenerate topology (Poisson, wrap, remesh) discard the texture and need a re-bake from the original. I found no Apple statement on whether its meshes are watertight; check per scan.

### 12. Orientation, levelling and scale

**Established.** trimesh `compute_stable_poses` returns transforms putting the object at rest on a plane with probabilities (implementation in `trimesh/poses.py`; [scene_synthesizer docs](https://scene-synthesizer.github.io/python_api/scene_synthesizer.assets.compute_stable_poses.html) describe the same API). Object Capture uses a gravity vector to make models upright and embedded depth to recover "actual scale" ([WWDC21 session 10076](https://developer.apple.com/videos/play/wwdc2021/10076/)); forum reports show inconsistent scale when depth is supplied by developers ([Apple forum 698334](https://developer.apple.com/forums/thread/698334)). Units: glTF is metres ([glTF 2.0 spec](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)), 3MF declares a `unit` attribute defaulting to millimetre ([3MF core spec](https://github.com/3MFConsortium/spec_core/blob/master/3MF%20Core%20Specification.md)), USD uses `metersPerUnit` stage metadata, STL has no units (slicers assume mm).

**What works for MONOCLE (opinion).** Level from the support plane normal (step 3) or the turntable axis; do not use PCA (it aligns to the longest dimension, not gravity). Scale is metric for Astra depth and Ciclop (calibrated), arbitrary for DA3 unless anchored, and arbitrary for webcam photogrammetry; require a known reference (ArUco or ChArUco board, or user-entered dimension) and show the scale source on the export screen. Offer `compute_stable_poses` as "place flat for printing" since the scan-up pose is often not the best print pose. Write units explicitly in every format; the commonest maker complaint is a 1000x size error between metre-based scans and mm slicers (reported widely; opinion on frequency).

### 13. Evaluation

The safe-repair report defines the gates (view consistency, silhouettes, volume, topology, F-score). Tools:

- **Chamfer, Hausdorff, F-score.** Metro ([Cignoni, Rocchini, Scopigno 1998](https://doi.org/10.1111/1467-8659.00236)) is the classic two-sided Hausdorff sampler and lives in PyMeshLab's Hausdorff filter (GPL). For MIT code: Open3D `compute_point_cloud_distance` on Poisson-disk samples, point-cloud-utils `chamfer_distance` / `hausdorff_distance`, or `trimesh.proximity.closest_point`. Vertex-only sampling misses maxima on edges and faces ([arXiv 1611.02147](https://arxiv.org/pdf/1611.02147)); sample surfaces densely. Tanks and Temples F-score at a distance tau is the benchmark convention ([T&T tutorial](https://tanksandtemples.org/tutorial/)).
- **Invariants.** `trimesh` gives `is_watertight`, `is_winding_consistent`, `euler_number` (genus = (2 minus Euler characteristic)/2 per closed component), `volume`, and `split()` for piece count. Self-intersection: CGAL (GPL) or manifold3d's status. These are cheap and should run on every operation.
- **Reference data.** Ciclop laser meshes as reference for Astra scans of the same object (safe-repair report suggests this); YCB objects with published meshes; TUM and ICL sequences already used in this repo.

### 14. Learned methods

The safe-repair report covers completion (SC-Diff, COMPC, Amodal3R, GenComplete, TRELLIS, Hunyuan3D licence) and learned denoisers (none tested on depth-camera scans). Additions: learned outlier removal (PointCleanNet) is trained on synthetic noise models (established from the paper's training data description); learned meshers in the "3D generation" family produce plausible geometry that is not measured, so they fail the "keep measured millimetres" rule by design. Opinion: no learned step in any default path through 2027 on this hardware; revisit only for an opt-in "suggest unseen side" layer as the safe-repair report proposes.

### Recommended toolkit for MONOCLE

| Operation                | Default method                                                                    | Library (licence)                                                  | Where it runs                | Key parameters                                              | Do not                                                                                |
| :----------------------- | :-------------------------------------------------------------------------------- | :----------------------------------------------------------------- | :--------------------------- | :---------------------------------------------------------- | :------------------------------------------------------------------------------------ |
| Pre-fusion point cleanup | Depth-edge mask, confidence cut, then statistical outlier pass                    | numpy/OpenCV; Open3D (MIT)                                         | Sidecar, GPU core            | `std_ratio` 2 to 3, k 20 to 30, radii in voxel units        | Use tutorial radii in metres                                                          |
| Plane removal            | Constrained RANSAC, axis from gravity/turntable, cap the base                     | Open3D (MIT)                                                       | Sidecar                      | threshold 1 to 2 sigma, normal within ~10 deg of up, seeded | Trust the largest plane                                                               |
| Crop                     | Turntable cylinder or user box before meshing                                     | Open3D; three.js `TransformControls`                               | Both                         | Calibrated axis                                             | Crop only after Poisson                                                               |
| Floater removal          | Raise extraction weight floor, then weight-aware island filter                    | Own TSDF; Open3D clusters                                          | Sidecar, renderer            | weight floor 2 to 3, island rule per safe-repair report     | Area ratio alone                                                                      |
| Non-manifold repair      | Split vertices, re-orient                                                         | PyMeshLab (GPL) or own code; trimesh                               | Sidecar                      | n/a                                                         | Delete faces on non-manifold edges                                                    |
| Hole fill                | Free-space classify, CGAL fair patch for missing data, planar base cap            | CGAL (GPL-3.0+)                                                    | Sidecar                      | max hole by perimeter in voxels                             | Uncapped `fill_holes`, MeshFix defaults                                               |
| Print closure            | Local closure, else TSDF re-extract with unseen-as-inside, else alpha wrap        | Own TSDF; CGAL; manifold3d (Apache-2.0) gate                       | Sidecar; gate also in WASM   | offset below sensor noise                                   | Ship MeshLib or ManifoldPlus (licence)                                                |
| Smoothing                | HC x10 after marching cubes, 0 to 2 Taubin after surface nets, positions only     | trimesh (MIT); own TS/WGSL port                                    | Both                         | iterations, `FilterScope.Vertex`                            | Paper-default bilateral settings                                                      |
| Decimation               | QEM, then re-sample colour from full mesh                                         | Open3D / fast-simplification (MIT); meshoptimizer (MIT) in browser | Both                         | target faces per export tier                                | three.js `SimplifyModifier`                                                           |
| Remesh                   | Isotropic only before UV bake; quads as opt-in export                             | CGAL or PyMeshLab (GPL); pynanoinstantmeshes (BSD)                 | Sidecar                      | target edge about 1 voxel                                   | Remesh measured surface by default                                                    |
| Re-fuse                  | Non-destructive slider for voxel and weight floor                                 | Own TSDF; manifold3d `levelSet` spike                              | Sidecar, GPU                 | voxel ~2 px footprint, weight floor                         | Expect finer voxels to fix DA3 noise                                                  |
| Colour                   | Vertex colour for GLB; baked texture for USDZ via xatlas                          | xatlas (MIT); Open3D colour map opt (MIT)                          | Sidecar; xatlas-web optional | texel size vs vertex spacing, chart padding                 | Rely on `displayColor` in AR Quick Look; reimplement patented MRF texturing unchecked |
| Orientation and scale    | Level from support plane; scale from calibration or marker; stable-pose for print | trimesh (MIT); OpenCV ArUco                                        | Sidecar                      | units written per format                                    | PCA levelling; unitless STL as default                                                |
| Evaluation               | Gates from safe-repair report plus dense-sampled Chamfer/Hausdorff and invariants | point-cloud-utils, trimesh, Open3D (MIT)                           | Sidecar tests                | tau = 1 and 2 voxels                                        | Vertex-only Hausdorff                                                                 |
| Learned                  | None in defaults                                                                  | n/a                                                                | n/a                          | n/a                                                         | Learned completion in measured output                                                 |

Licence summary: MIT/BSD/Apache tools cover everything except fair hole filling, isotropic remeshing and alpha wrap (CGAL, GPL-3.0+) and MeshLab filters (GPL-3.0). Both are compatible with an AGPL distribution; under MIT they would force the sidecar's combined work to GPL, so keep them as optional, separately installed components if MIT is to be kept for the core. MeshLib, ManifoldPlus and research-only graph-cut code are excluded.

## Research

Research date: 2026-12-16. Sections 1 and 2 report what vendors and users say, with sources. Sections 3 to 5 are my proposal and estimates, and are marked as opinion.

### 1. What existing products do (established practice)

#### Desktop scanner suites

**Artec Studio.** Manual pipeline: revise scans, erase (2D, 3D, lasso, cutoff plane, "Base", "Object"), outlier removal, alignment, global registration, fusion (Smart fusion "sharp" or "smooth", with a 3D resolution), then mesh optimization (small-object filter, hole filling, simplification), then smoothing and texturing. The small-object filter offers "All except largest" or "Smaller than specified" (by polygon count). Simplification can target a polygon count, a maximum shape deviation in mm, or a minimum edge length; the manual notes that with a polygon target "the final deviation is unknown until processing ends". Hole fill and edge fixes preview in red and yellow and only commit on Apply. Undo is Ctrl+Z with a dropdown to jump back several steps, but the manual states that each processing algorithm replaces the original data with its result, and that a failed algorithm is undone to restore the original. Autopilot asks a few questions about the object and the desired result, then runs the pipeline, including automatic base removal. Sources: [Artec Studio 18 Data Processing](https://docs.artec3d.com/as/18/en/process.html), [Autopilot support article](https://support.artec3d.com/hc/en-us/articles/115001706189-Autopilot-in-Artec-Studio-11-12), [Develop3D first look at Autopilot](https://develop3d.com/develop3d-blog/first-look-artec-studio-11-automation-added-to-3d-scan-post-processing/).

**Shining3D EXScan / EinScan.** Mesh step is a single dialog: Watertight or Unwatertight (some products add Semi-watertight, which fills holes up to 5x resolution), then Quality (watertight only), Filter (None/Low/Med/High), Smooth (Low/Med/High), Remove Small Floating Parts (slider, 0 disables, default 1 in Libre), Max Triangles, Fill Small Hole (default perimeter 10 mm), Remove Spike, Marker Hole Filling. There is an explicit **Preview** button, a restore icon to discard and change parameters, and **Confirm** to commit. Warnings are inline text: High filter "may lose details", Max Triangles too low degrades quality, and "if the scanned data contains disconnected parts, only the larger data will be retained after meshing". Sources: [EXScan HX mesh](https://docs.shining3d.com/exscan/1.4.1/hx/en-us/mesh/), [EXScan Libre generate mesh](https://docs.shining3d.com/exscan-libre/1.0.0/en-us/s-generate-mesh).

**Revopoint Revo Scan / Revo Studio.** Point cloud stage first (fusion with suggested point distance, overlap removal, isolation by ratio, simplify), then mesh (auto hole fill by ratio of hole diameter to model size, manual fill with plane or curved patch, simplify). The docs warn that a high isolation ratio also flags large attached parts. Users complain that meshing loses detail the point cloud had ([forum](https://forum.revopoint3d.com/t/losing-resolution-and-data-upon-meshing-in-revoscan/24671)), and asked for the ability "to undo the point fusion and meshing so that you can try different settings"; the workaround is reloading the auto-saved raw PLY ([forum](https://forum.revopoint3d.com/t/revo-scan-ability-to-undo-fusion-and-meshing/5696)). Sources: [Revo Scan point cloud post-processing](https://www.revopoint3d.com/blogs/blog/post-processing-your-point-cloud-in-revo-scan), [mesh post-processing](https://revopoint3d.com/blogs/blog/post-processing-your-mesh-in-revo-scan).

**Creality Scan.** Fusion, Meshing (triangle count, smoothness, isolated-part percentage, spike removal, hole fill, watertight), Hole Filling by perimeter in mm, export watertight STL. One-click Processing exposes Resolution, Noise Removal, Triangles, Mesh Smoothing, Watertight, Texture; Creality itself says not to use it when quality matters. A clipping plane deletes table or floor data. Users ask for undo during post-processing and for re-importing an externally cleaned mesh to recolour it ([Creality forum](https://forum.creality.com/t/scan-cleanup-workflow/5191)). Sources: [Otter tutorial](https://wiki.creality.com/en/3d-scanner/cr-scan-otter/tutorial), [one-click processing](https://wiki.creality.com/en/3d-scanner/crealityscan/one-click-processing), [editing tool](https://wiki.creality.com/en/3d-scanner/crealityscan/editing-tool).

**Skanect.** Record with "All Frames" so you can re-run Reconstruct (Fusion) later on a stronger machine. Process menu: Mesh (Watertight with four smoothing levels, External Edit), Geometry (Simplify, Fill Holes, Move & Crop, Remove Parts), Color (Colorize, Remove Colors, Inpaint Colorless). The watertight doc is explicit about the trade: more smoothing, better chance of closure, more detail lost. External Edit round-trips through a file of the same name. Users found watertight scans contain interior pockets that print as voids ([Skanect group](https://groups.google.com/g/skanect/c/OJtiJd9PiBo)). Sources: [Structure support: settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do), [All3DP Skanect guide](https://all3dp.com/2/how-to-3d-scan-with-skanect/).

#### Photogrammetry and phone apps

**Apple Object Capture.** Detail levels are presets with explicit triangle budgets: Preview <25k, Reduced <50k, Medium <100k, Full <250k, Raw <30M (Raw "for custom workflows"). Reconstruction can be limited by a bounding box. The pattern Apple and Unity's wrapper describe: generate a fast preview, crop the box and set the pivot, then generate the final model. Sources: [RealityKit detail levels](https://developer.apple.com/documentation/realitykit/photogrammetrysession/request/detail), [WWDC21 10076](https://developer.apple.com/videos/play/wwdc2021/10076/), [Unity Object Capture getting started](https://docs.unity3d.com/Packages/com.unity.xr.object-capture@1.0/manual/GettingStarted.html).

**RealityScan (RealityCapture).** Reconstruction region box, then Preview, Normal or High detail. Users report High detail runs for many hours ([forum](https://forums.unrealengine.com/t/very-long-time-for-reconstruction-on-high-detail-level/711350)) and sometimes loses areas that Normal kept ([forum](https://forums.unrealengine.com/t/reconstruction-works-in-normal-detail-but-loses-areas-in-high-detail/710389/17)). Source: [RealityScan reconstruction commands](https://dev.epicgames.com/documentation/realityscan/reconstruction-commands).

**Meshroom.** Node graph (MeshFiltering, MeshDecimate with a 0 to 1 factor, MeshResampling). Changing a node invalidates only downstream nodes; cached upstream results are reused. This is the clearest open-source example of a recomputable step stack. Sources: [Meshroom README](https://github.com/alicevision/Meshroom), [MeshDecimate docs](https://meshroom-manual.readthedocs.io/en/latest/feature-documentation/nodes/MeshDecimate.html).

**Polycam, Scaniverse, KIRI Engine.** Editing is mostly a crop box with handles plus a confirm checkmark ([Polycam crop](https://learn.poly.cam/hc/en-us/articles/29647360522516), [Scaniverse crop tutorial](https://mediacommons.psu.edu/2022/10/29/cropping-your-scan)). Polycam separates a non-destructive clipping plane (view only) from the destructive crop ([clipping planes](https://learn.poly.cam/hc/en-us/articles/49626683716756-How-to-Use-Clipping-Planes)). Detail is chosen at processing time ("Optimized" for web and engines, "Full" for render). KIRI's Auto Object Masking isolates the object before reconstruction and is recommended for turntable captures; quad retopology happens at export with a target count ([KIRI masking FAQ](https://www.kiriengine.app/faq/what-is-auto-object-masking), [KIRI quad retopology](https://kiriengine.app/features/quad-mesh-retopology)).

#### General mesh tools

**MeshLab.** Huge filter set, some with a preview checkbox, but no undo; the standard advice is to duplicate the layer before every filter ([Stack Overflow via archive](https://kiwix.lema.org/stackoverflow.com_en_all_2023-11/questions/47222638/where-is-undo-function), [feature request #74](https://sourceforge.net/p/meshlab/feature-requests/74)).

**Meshmixer.** Inspector auto-repair fills holes and deletes small floating components below "Small Thresh", which can delete real small parts. Make Solid has Solid Accuracy and Mesh Density with an Update button and then Accept, a preview-then-commit pattern on a voxel remesh. No updates since 3.5. Sources: [Meshmixer Inspector help](https://help.autodesk.com/cloudhelp/2019/ENU/MSHMXR/files/GUID-83BC663B-FA1C-46D3-8C2F-82EB6892DFC3.htm), [Tom's Hardware Meshmixer guide](https://www.tomshardware.com/3d-printing/how-to-use-meshmixer-to-prepare-files-for-3d-printing).

**Blender.** Modifier stack: each modifier has viewport and render toggles, order matters, and Apply bakes it permanently. The 3D-Print Toolbox separates **checks** (non-manifold, intersecting, degenerate, thin walls, overhang) that highlight problems from **clean-up** operators (Make Manifold). Sources: [modifier introduction](https://docs.blender.org/manual/en/4.2/modeling/modifiers/introduction.html), [3D Print Toolbox](https://docs.blender.org/manual/en/3.6/addons/mesh/3d_print_toolbox.html).

**Slicers and 3D Builder.** PrusaSlicer and Bambu Studio auto-repair lightly on import and offer "Fix model" through the Windows Netfabb API, which is Windows-only ([Prusa help](https://help.prusa3d.com/article/repairing-models_2205), [Bambu wiki](https://wiki.bambulab.com/en/software/bambu-studio/fix-model)). 3D Builder offers repair, Simplify (users apply it in small steps to avoid distortion) and Settle to lay flat ([3D Builder guide](https://developer.microsoft.com/es-es/windows/hardware/3d-builder-users-guide)). A mac-first tool cannot rely on the slicer to fix a broken export.

#### Summary of patterns across products

| Pattern                                                 | Where it appears                                                |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| Raw capture kept, reconstruction rerunnable             | Skanect "All Frames", Revo raw PLY, Meshroom cache              |
| Crop box / plane before or right after reconstruction   | Apple, RealityScan, Polycam, Scaniverse, Creality, Artec "Base" |
| Single dialog of mesh settings with Preview and Confirm | EXScan, Creality, Meshmixer Make Solid                          |
| Detail presets with stated budgets                      | Apple (triangle caps), Polycam, RealityScan                     |
| Watertight as an explicit mode, with detail loss stated | EXScan, Skanect, Artec                                          |
| Keep-largest / floater removal on by default            | Artec, EXScan, Creality                                         |
| Checks separated from fixes                             | Blender 3D-Print Toolbox                                        |
| Destructive commit with linear undo                     | Artec, Revo, Creality                                           |
| No undo at all                                          | MeshLab                                                         |

Recurring complaints: no way to undo fusion or meshing to try other settings (Revo, Creality); meshing or watertight loses detail that was visible in the raw data (Revo, Skanect); auto floater removal deletes real parts (Meshmixer, Artec docs, EXScan "only the larger data will be retained"); high-detail settings take hours with no clear gain (RealityScan); preview proxies that do not match the full-resolution result (Lightroom smart preview reports: [Adobe community](https://community.adobe.com/questions-675/exposure-adjustment-reverts-when-switching-from-smart-preview-to-original-with-gpu-acceleration-enabled-lightroom-classic-15-2-1552097)).

### 2. Established UX patterns for dialling heavy geometry

- **Preview then commit.** EXScan Preview/Confirm, Meshmixer Update/Accept, Artec's red/yellow preview with Apply. Users understand it. The weakness is that commit is final.
- **Non-destructive stack.** Blender modifiers and Meshroom nodes: parameters stay editable, only downstream work recomputes, Apply is an explicit separate act.
- **Proxy for interaction, full for output.** Apple's Preview detail level, Lightroom smart previews, render proxies in Houdini/Redshift ([Redshift proxies](https://help.maxon.net/r3d/houdini/en-us/Content/html/Intro+to+Proxies.html)). Known failure: proxy and final disagree. Mitigation is to show which one is on screen and to render the final before export.
- **View-only versus destructive tools named differently.** Polycam's clipping plane versus crop.
- **Presets tied to an outcome with a stated budget.** Apple's triangle caps per level are the cleanest example.
- **Inline warnings next to the parameter that causes loss** (EXScan) rather than modal confirmations.

### 3. Proposal for MONOCLE (opinion)

This builds on the rules already agreed in `docs/research/Safe mesh repair and DA3 refinement.md`: the raw fused mesh never changes, corrections are labelled layers, hole fill off by default, no silent part deletion.

#### Screen 1: Result (shown the moment reconstruction finishes)

- Show the **raw result unmodified**, labelled "Raw scan". Nothing is cropped, filled or deleted yet. Stats strip: triangles, pieces (connected components), open edges, holes, bounding size in mm.
- One row of view toggles that never change data: Shaded / Vertex colour / Confidence (per-vertex view count or weight as a heat map) / Wireframe. Confidence is the key one: it tells a maker which areas are trustworthy before any fix is chosen.
- A short "What we see" line generated from the stats, in plain words: "3 floating pieces, 1 large hole at the bottom, table surface attached".
- Primary action: **Finish for...** with three targets (Print, Web/AR, Keep raw). Secondary: Rescan, Export raw.

#### Screen 2: Finish (step stack, non-destructive)

Left panel is an ordered stack of steps, each a card with an enable checkbox, its few parameters, and a per-step "what changed" count. The raw mesh stays at the bottom of the stack and is always one click away ("Show raw" toggle, plus a split slider for side-by-side). Editing any step recomputes only that step and those after it (Meshroom's rule). Undo/redo covers parameter changes; there is no "Apply" that destroys the raw.

Fixed order, because the order matters and makers should not have to reason about it:

1. **Crop** (box and ground plane). Box gizmo with handles plus "Cut at table" that proposes the plane fitted from the turntable or the fused floor. Live via clip planes.
2. **Remove pieces.** Lists every disconnected piece with its size and confidence; small low-confidence pieces pre-ticked for removal, anything above a size or confidence threshold never pre-ticked. Hovering a row highlights the piece. This replaces "keep largest" with a visible list, which answers the most common complaint (silent part deletion).
3. **Clean surface.** Spike and thin-sliver removal, confidence-weighted. One strength slider.
4. **Smooth.** Positions only, strength and iterations; Taubin so volume does not shrink.
5. **Close holes.** Off by default except under Print. Two modes: "small holes up to N mm" (slider, default 10 mm, matching EXScan) and "Make watertight" (rebuild). Inline note on watertight: "Rebuilds the surface. Fine detail below X mm will soften." The cup-mouth case means large holes are always listed for the user to tick, not filled automatically.
6. **Simplify.** Target by triangles or by max deviation in mm, with the resulting deviation always displayed (Artec's complaint that deviation is unknown with a count target). Lock borders unless watertight.
7. **Orient and scale.** Lay flat (pick a face or "lowest stable"), known-dimension scale ("this edge is 40 mm").
8. **Colour/texture.** Bake vertex colour to texture for Web/AR targets.

Output target presets set the stack, they do not hide it:

| Step          | Print                             | Web/AR                          | Keep raw          |
| ------------- | --------------------------------- | ------------------------------- | ----------------- |
| Crop          | on (proposed box and table plane) | on                              | off               |
| Remove pieces | small low-confidence only         | same                            | off               |
| Clean surface | low                               | low                             | off               |
| Smooth        | low                               | low                             | off               |
| Close holes   | watertight on, with warning       | small holes only                | off               |
| Simplify      | to 0.05 mm deviation or 500k tris | 100k tris (like Apple "Medium") | off               |
| Orient/scale  | lay flat on                       | Y-up, centred                   | off               |
| Colour        | dropped (STL) or kept (3MF)       | baked texture (GLB/USDZ)        | vertex colour PLY |

A **Checks** strip (Blender toolbox style) sits under the viewport for the Print target: watertight yes/no, non-manifold edges, self-intersections, thin walls under nozzle width. Each check is clickable to highlight the faces. Checks never fix anything on their own.

Export writes the stack settings next to the file (and records `exportFromFused`, as the eval gate requires), so a result can be reproduced and the user can reopen the scan and change one setting.

#### What to show for each scan method's raw output

- **Webcam / Depth Anything (monocular).** Show the fused mesh with the confidence overlay on by default, because monocular depth is 15 to 70 mm off in places (per the project's own measurements). Put a one-line expectation note above the result. Offer "Rescan" prominently. Do not offer aggressive smoothing as the fix for wrong geometry.
- **Ciclop laser.** Show the point cloud first (it is what was measured), coloured by laser pass, then the mesh. The turntable plate and table plane are predictable, so Crop proposes them immediately. Holes at top and bottom are expected; say so.
- **Astra depth (live fusion).** During capture the live TSDF preview is the raw view. After capture, show the extracted mesh with view-count confidence. Floaters from depth edge noise are the common defect, so Remove pieces is the step that matters most here.
- **Apple Object Capture / photogrammetry.** Already a mesh with texture; show it with its detail level and the crop box. Most steps start off.

#### What to avoid (opinion, grounded in the complaints above)

- Any step that silently overwrites the reconstruction (Revo, Creality complaints). No "Confirm" that removes the raw.
- Keep-largest by default without a visible piece list.
- Watertight on by default outside the Print target, and watertight without saying it softens detail.
- One-click "Auto" that hides the settings it chose. Presets should open the stack populated.
- Detail settings with no stated budget or time estimate (RealityScan High detail).
- Previews that differ from the export without saying so (Lightroom proxy reports).
- Modal "Are you sure?" dialogs. Since nothing is destructive, they are not needed.
- Relying on a slicer to repair the export; Fix Model is Windows-only.

### 4. Interactivity budgets and where work runs (estimates, to be measured on the M1)

No vendor publishes WASM timings for these libraries. The figures below are my estimates from algorithm complexity and typical WASM overhead (roughly 1.5 to 3x slower than native, single-threaded unless built with threads and served cross-origin isolated). They need a benchmark on the owner's M1 before they set UI behaviour. Note the existing memory that COOP/COEP headers broke live depth on macOS 12, so threaded WASM is not a safe assumption.

**Rendering.** three.js draws 1M triangles at interactive rates on an M1 if it is one indexed BufferGeometry. Clip planes (material.clippingPlanes) give a live crop at zero compute cost; actual triangle removal happens on release.

**In browser, in a Web Worker, live while dragging (target under 100 ms):**

- Crop by box or plane: linear pass over triangles. Tens of ms at 1M.
- Connected components: union-find over the index buffer. Roughly 50 to 150 ms at 1M; compute once per upstream change, then toggling pieces is a mask update.
- Piece highlight, confidence colouring, check highlighting: attribute updates only.
- Brush selection: [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) for raycasts on 1M triangles.

**In browser, in a worker, on slider release (target under 1 s, show a spinner):**

- Laplacian or Taubin smoothing: each iteration is a pass over edges; about 20 to 80 ms per iteration at 1M in typed arrays, so 5 to 10 iterations fits.
- Simplify with [meshoptimizer.js](https://cdn.jsdelivr.net/npm/meshoptimizer@1.3.0/README.md) (MeshoptSimplifier.simplify / simplifyWithAttributes, with LockBorder, ErrorAbsolute and Prune flags, and getScale to report mm deviation). My estimate is a few hundred ms to about 1 s for 1M to 100k in WASM. To make the slider feel live, precompute a short ladder of levels once (for example 50%, 25%, 10%, 5%) and snap the preview to the nearest, then compute the exact target on release.
- Small-hole fill (boundary loops up to N mm, fan or ear-clip): fast for small loops.
- Transfer typed arrays between worker and main thread as transferables, never structured-clone copies of a 1M mesh.

**Python engine, with progress and Cancel (multi-second):**

- Watertight rebuild (screened Poisson or TSDF re-extraction at a chosen voxel size), confidence-weighted cleaning that needs the recorded views, view-consistency checks for any correction layer, texture baking, COLMAP refinement. These need the source frames or are seconds to minutes.
- [manifold-3d](https://github.com/elalish/manifold) requires manifold input and its WASM build is serial; scans are rarely manifold before rebuild, so it is useful only after watertight, for booleans like flat-base cuts or hollowing. Run those in the engine too, or in browser only after a watertight result exists.
- Engine jobs stream progress (stage name, fraction) and support cancel; the stack card shows "computing" and keeps the previous result visible until the new one arrives. One heavy job at a time, consistent with the DA3 memory limits.

**Preview fidelity rule (opinion).** For meshes over about 1M triangles, compute live steps on a decimated proxy only for the drag itself, and always recompute on the full mesh on release. Label the viewport "Preview (reduced)" whenever the proxy is shown, so the proxy-mismatch problem cannot go unnoticed.

### 5. Open questions for the owner

1. Should the Print preset turn watertight on by default, given the cup-mouth problem, or should it stop at "small holes" and show the check failure?
2. Is a per-scan saved stack (reopen and change one setting) worth the file-format work, or is "re-run from raw" enough?
3. Acceptable wait before a step must move to the engine: 1 s or 3 s?
