# Public data runs

Scripts that put recorded public datasets through MONOCLE's engines, so every
scanning mode can be checked without hardware. The data stays outside the
repo (it is large); these scripts and their results are what matter.

| Dataset                                                                                                                             | What it stands in for                                                          | Ground truth                  |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------- |
| [YCB](http://ycb-benchmarks.s3-website-us-east-1.amazonaws.com/) Berkeley rig, e.g. `006_mustard_bottle_berkeley_rgbd.tgz` (660 MB) | a depth camera on a turntable: five PrimeSense sensors, 120 stops of 3 degrees | turntable poses, Poisson mesh |
| [TUM RGB-D](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) `freiburg3_teddy` (1.2 GB)                                           | a handheld depth camera around an object                                       | motion-capture poses          |
| [ICL-NUIM](https://www.doc.ic.ac.uk/~ahanda/VaFRIC/iclnuim.html) living room `lr kt0`, `lr kt2` (noisy, TUM format)                 | a depth camera walked around a room, bare walls included                       | the renderer's poses          |
| [Middlebury](https://vision.middlebury.edu/mview/data/) `templeRing`, `dinoRing` (11 MB each)                                       | a webcam with the object turned in front of it                                 | calibrated cameras            |

Redwood's object scans would be the next set, but their CDN refused
downloads in December 2026.

## Steps

```sh
# A venv for the converter (numpy, Pillow, h5py), outside the sidecar's.
uv venv tools && uv pip install --python tools/bin/python h5py numpy pillow

# 1. Convert. Depth sets become recordings in the sensor relay's format with
#    each frame's pose; rings become webcam turntable sessions.
tools/bin/python scripts/public-data/convert.py ycb  RAW/006_mustard_bottle  rec/ycb-mustard
tools/bin/python scripts/public-data/convert.py tum  RAW/rgbd_dataset_freiburg3_teddy  rec/tum-teddy
tools/bin/python scripts/public-data/convert.py icl  RAW/living_room_traj0n_frei_png  rec/icl-lr-kt0n
tools/bin/python scripts/public-data/convert.py ring RAW/templeRing  sessions/templeRing

# 2a. The real-time core: GPU fusion with known poses (the turntable's, or
#     the dataset's), in the Chromium the app ships.
node apps/desktop/scripts/fuse-recording.mjs rec/ycb-mustard out/ycb.ply --voxel 0.001 --turntable 0.1,0.005,0.3
node apps/desktop/scripts/fuse-recording.mjs rec/tum-teddy out/teddy.ply --voxel 0.004 --max-depth 2

# 2b. Markerless tracking: the GPU tracker and hand-held session follow the
#     camera in its first frame's coordinates, as the app does (so the volume
#     sits where the app would put it; --world-frame starts at the first true
#     pose instead), depth plus colour, with a colour volume as in the app.
#     The poses are scored against the truth (ATE after rigid alignment, RPE
#     per second), which does not depend on the starting frame.
node apps/desktop/scripts/track-recording.mjs rec/icl-lr-kt0n --preset room --poses out/kt0.jsonl
node apps/desktop/scripts/track-recording.mjs rec/tum-teddy --no-colour   # depth only

# 2c. The same tracker in the built app: the recording is played back as the
#     live sensor at its recorded pace, and the poses the app saved are scored.
node apps/desktop/scripts/depth-handheld-e2e.mjs rec/icl-lr-kt2n --preset room

# 2d. The sidecar's reconstruct path.
sidecar/.venv/bin/python scripts/public-data/run_app.py rgbd rec/ycb-mustard out/ycb-app --camera NP3
sidecar/.venv/bin/python scripts/public-data/run_app.py rgbd rec/tum-teddy out/teddy-app --every 2 --motion camera
sidecar/.venv/bin/python scripts/public-data/run_app.py webcam sessions/templeRing out/temple-turntable --motion object

# 3. Score against a reference and render previews.
sidecar/.venv/bin/python scripts/public-data/score.py compare out/ycb.ply RAW/006_mustard_bottle/poisson/nontextured.ply --crop-below 0.005
sidecar/.venv/bin/python scripts/public-data/score.py render out/ycb.png out/ycb.ply
```

Run the heavy steps one at a time.

## Recording fields beyond a live recording

`convert.py` writes the relay's recording format (`recording.json`,
`frames.jsonl`, `depth/NNNNNN.png` in 16-bit millimetres) and adds, per
frame: `pose` (camera to world, row-major, the dataset's own), `k` (that
frame's `[fx, fy, cx, cy]`, for a rig of several sensors), `color` (a JPEG
registered to the depth image) and `degrees` (the turntable angle).
`recording.json` gains `source` and, for a turntable, `turntable.axis` and
`turntable.platter` in the world frame, fitted from the circle the reference
camera travels.

## Results (2026-12-11, M1)

| Run                                                                     | Result                                                                                                      |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| YCB mustard, GPU core, turntable poses, 600 frames at 1 mm              | 55 s; median 1.0 mm from the reference, F-score 0.82 at 2 mm, 0.96 at 5 mm                                  |
| YCB mustard, app RGB-D engine, one sensor                               | no mesh: tracking follows the still room, the bottle never fuses; finishing refuses                         |
| TUM teddy, GPU core, ground-truth poses, 2,339 frames at 4 mm           | 3 min; clean bear, box and floor                                                                            |
| TUM teddy, app RGB-D engine, every second frame                         | drifts over the loop; offset copies across 3.5 m, exported with no warning                                  |
| Middlebury rings, app turntable engine, uncalibrated                    | squashed hulls: these cameras look down at 30 degrees, outside the search from the stock Ciclop geometry    |
| Middlebury temple, app turntable engine, true geometry as a calibration | recognisable temple; hulls cannot carve between the columns                                                 |
| Middlebury rings, app Depth Anything 3 engine                           | fragments: DA3-BASE's own poses are off by a median 22 degrees on these black-background, narrow-lens views |
| TUM teddy colour frames, app Depth Anything 3 engine                    | recognisable bear; DA3-BASE poses within a median 2.4 degrees of ground truth                               |

## Markerless tracking results (2026-12-12, M1)

`track-recording.mjs`, room preset (5.12 m at 2 cm), live only: no loop
closure and no offline refinement. ATE in millimetres after rigid alignment.

| Sequence                         | Frames | Depth only | Depth and colour | Lost frames |
| -------------------------------- | -----: | ---------: | ---------------: | ----------: |
| ICL-NUIM living room kt0 (noisy) |  1,508 |        444 |              9.8 |           0 |
| ICL-NUIM living room kt2 (noisy) |    880 |        6.0 |              9.1 |           0 |
| TUM fr3 teddy                    |  2,339 |       19.9 |             19.6 |          10 |
| TUM fr3 cabinet                  |  1,117 |       14.4 |             14.3 |           0 |
| TUM fr3 structure_notexture_far  |    790 |       22.0 |             22.1 |           0 |
| TUM fr3 long_office_household    |  2,505 |       22.7 |             21.6 |           0 |

Grading counts only the pixels whose point lands inside the volume (since
2026-12-12, so the object preset is not graded on the background). That took
kt2 with colour from 9.1 to 8.3 mm and left the others no worse. With it,
the object preset (0.768 m at 3 mm, depth to 2 m) tracks TUM teddy depth
only to 15.6 mm, 44 frames lost where the camera looks away; before, a
0.8 m volume read to 4 m lost 412.

The room cube is marginal on kt2. Placed from the first view, 5.12 m leaves
up to half of some later views outside it; frames 430 to 510 then sit on the
free-space gate (about 10% of pixels in space the model calls empty), are
graded poor and not fused. The harness gets through (56 poor, 8.3 mm); the
app, which skipped one early frame, lost the camera at frame 512 and placed
494 of 759. A 6.4 m cube at 2.5 cm (same memory) leaves no poor frames on
either ICL room (kt0 10.2 mm, kt2 8.7) and keeps cabinet, structure_far and
long_office within 1 mm, but takes TUM teddy from 20.3 mm and 10 lost to
26.6 mm and 128 lost, so the preset is unchanged until a shape that keeps
2 cm voxels is measured.

About 19 ms a frame through the harness (6.5 ms of it the GPU's track and
fuse). Depth alone slides along kt0's bare wall and ceiling (frames 955 to
1000); the colour term holds it. For scale, published live results on kt0:
Kintinuous 72 mm, ElasticFusion 9 mm with its loop closures.

## In the app, live (2026-12-12, M1)

`depth-handheld-e2e.mjs`: the built app, the recording replayed as the sensor
at its recorded 30 frames a second with each frame's registered colour, the
hand-held host tracking only the newest frame. ATE in millimetres.

| Sequence     | Preset | Depth only | Depth and colour | Placed, with colour | Tracked a second |
| ------------ | ------ | ---------: | ---------------: | ------------------- | ---------------: |
| ICL-NUIM kt0 | room   |          - |              8.2 | 1500 of 1500        |             29.5 |
| ICL-NUIM kt2 | room   |        5.3 |              7.7 | 870 of 870          |             29.3 |
| TUM teddy    | person |       18.2 |             15.5 | 2304 of 2333        |             28.8 |

Depth only lost 113 of teddy's frames and slid along kt0's wall (444 mm in
the harness); colour placed all but 29 of teddy's. Tracking kept the sensor's
rate with colour decoding included.

ICL stamps its frames with frame numbers. `convert.py` writes them as
seconds at 30 Hz; a recording converted before 2026-12-12 replays at one
frame a second until its `hostTime` values are divided by 30.

The fusion core is sound wherever poses are known. The depth-camera tracker
is the engine that needs rebuilding. Causes and the fix plan:
[Why the public data scans failed](../../docs/research/Why%20the%20public%20data%20scans%20failed.md).
