# Public data runs

Scripts that put recorded public datasets through MONOCLE's engines, so every
scanning mode can be checked without hardware. The data stays outside the
repo (it is large); these scripts and their results are what matter.

| Dataset                                                                                                                             | What it stands in for                                                          | Ground truth                  |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------------- |
| [YCB](http://ycb-benchmarks.s3-website-us-east-1.amazonaws.com/) Berkeley rig, e.g. `006_mustard_bottle_berkeley_rgbd.tgz` (660 MB) | a depth camera on a turntable: five PrimeSense sensors, 120 stops of 3 degrees | turntable poses, Poisson mesh |
| [TUM RGB-D](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) `freiburg3_teddy` (1.2 GB)                                           | a handheld depth camera around an object                                       | motion-capture poses          |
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
tools/bin/python scripts/public-data/convert.py ring RAW/templeRing  sessions/templeRing

# 2a. The real-time core: GPU fusion with known poses (the turntable's, or
#     the dataset's), in the Chromium the app ships.
node apps/desktop/scripts/fuse-recording.mjs rec/ycb-mustard out/ycb.ply --voxel 0.001 --turntable 0.1,0.005,0.3
node apps/desktop/scripts/fuse-recording.mjs rec/tum-teddy out/teddy.ply --voxel 0.004 --max-depth 2

# 2b. What the app ships today: the sidecar's reconstruct path.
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

The fusion core is sound wherever poses are known. The depth-camera tracker
is the engine that needs rebuilding. Causes and the fix plan:
[Why the public data scans failed](../../docs/research/Why%20the%20public%20data%20scans%20failed.md).
