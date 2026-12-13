# Local measurements, 12 December 2026

Measured on the project machine (M1, 16 GB, macOS 12.7.4, Swift 5.7.2 Command Line Tools). One job at a time, `nice -n 10`.

## Gallery review, shaded renders

Every gallery mesh was rendered with grey Lambert shading (geometry only) and with its colours, from three yaws.

| Scan                                                       | Pose source                             | Data            | Verdict                                                                                                        |
| ---------------------------------------------------------- | --------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------- |
| teddy-rebuilt                                              | depth camera, known poses, 2,276 frames | measured depth  | Clean. Fur folds, legs, box all right. 3.2 mm                                                                  |
| teddy-live                                                 | GPU SDF tracker                         | measured depth  | Clean shape, no colour                                                                                         |
| ycb-gpu                                                    | turntable motor poses                   | measured depth  | Clean bottle, 1.0 mm median                                                                                    |
| temple and dino reference hulls                            | Middlebury true cameras                 | silhouettes     | Columns separate, right shape, no colour                                                                       |
| teddy-da3-free / teddy-da3-posed                           | DA3 unposed / true poses                | monocular depth | Recognisable, colour fine, surface shredded by fins and layered sheets; the posed one is cleaner but not clean |
| teddy-webcam-da3-fixed (app output after the Dec 12 fixes) | DA3 unposed                             | monocular depth | Recognisable bear, lumpy, fringed edges, layered sheets on the back                                            |
| temple-app-turntable-truegeom                              | carving with true geometry              | silhouettes     | Lumpy block; columns not separated at the app's voxel size                                                     |
| temple-da3-posed                                           | true cameras into DA3                   | monocular depth | Noisy columns, holes                                                                                           |
| temple-app-da3                                             | DA3 unposed                             | monocular depth | Failed: scattered fragments (20 degree pose error, focal 45% short)                                            |
| dino-da3-posed                                             | true cameras into DA3                   | monocular depth | Failed: textureless, shredded                                                                                  |

Pattern: every good result had known camera poses plus measured geometry (a depth camera or silhouettes from calibrated cameras). Every monocular depth result is recognisable at best, because per-frame depth from DA2/DA3 is about 2 cm off even with perfect poses, and fusing several slightly wrong surfaces makes layered sheets and fins.

## Owner captures

Three webcam captures in MONOCLE-test-data/owner-scans, 1280x720:

- Two head-and-shoulders captures where the subject sits in front of the laptop and the laptop or the head turns. The face stays nearly frontal to the camera through most frames and the background swings, so there is little parallax on the subject. The room is dark and the clothing is black.
- One capture of a bed (black headboard, white duvet) in a dark room.

The app's saved outputs for these (old engine) are a room fragment with a face and some scattered fragments. Under Object Capture (below) they also fail. These are capture problems that no reconstruction method fixes: the subject must stay still while the camera moves around it, or turn while the camera and background stay still and the background is masked.

## Apple Object Capture on this Mac

A 120-line Swift command-line helper (`swiftc -parse-as-library -framework RealityKit`) runs `PhotogrammetrySession` and prints JSON progress lines. It compiled with the installed Command Line Tools and ran on macOS 12.7.4. No camera poses are given; Object Capture finds them.

| Input                                                      | Images          | Detail | Time | Peak memory | Result                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------- | --------------- | ------ | ---- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TUM teddy, every 39th frame, 640x480                       | 60 (13 skipped) | medium | 18 s | 534 MB      | Complete clean bear, background and box removed automatically, sharp texture (shirt logo readable). 4.6k triangles                                                                                                                                                |
| same                                                       | 60              | full   | 14 s | 541 MB      | Same geometry, adds normal, AO, roughness, displacement maps                                                                                                                                                                                                      |
| same                                                       | 60              | raw    | 14 s | 465 MB      | 4.7k triangles; geometry is limited by 640x480 input, texture carries the detail                                                                                                                                                                                  |
| Middlebury temple ring, 640x480, black background          | 47              | full   | 15 s | 550 MB      | Columns separated, right shape, textured. Matches or beats the true-camera reference hull. DA3 unposed failed on this set                                                                                                                                         |
| owner head capture 1, 1280x720                             | 63              | full   | 63 s | 599 MB      | Partial head-and-shoulders shell with face texture, not a usable head                                                                                                                                                                                             |
| owner head capture 2                                       | 55 (13 skipped) | full   | 64 s | 825 MB      | Fragments                                                                                                                                                                                                                                                         |
| owner bed capture                                          | 48              | full   | 47 s | 764 MB      | A blob, not a bed                                                                                                                                                                                                                                                 |
| YCB mustard turntable, 120 frames, no masks                | 120             | full   | 35 s | 268 MB      | "Camera alignment failed"                                                                                                                                                                                                                                         |
| same with ISNet masks as `PhotogrammetrySample.objectMask` | 120             | full   | 6 s  | 389 MB      | "Camera alignment failed". Not a fair test: these colour frames were registered to depth, so every pixel without depth is black, and the bottle is small in frame. The masked-sample input path itself works on macOS 12 (120 of 120 samples accepted with masks) |

Output on macOS 12 to a folder: `baked_mesh.obj`, `.mtl`, `.usda`, and PNG maps (diffuse, normal, AO, roughness; EXR displacement at full). Output to a `.usdz` path gives one packaged USDZ.

Conclusion: for a still, textured object with a moving camera, Object Capture on this machine beats every webcam path MONOCLE has, in seconds and under 1 GB. It needs a still subject and a moving camera (or masks with a turning subject), texture on the subject, and enough light.

## Export colour check

Checked the app's exports of the DA3 teddy (teddy-da3-v4):

- PLY: per-vertex uchar red, green, blue. Fine.
- OBJ: `v x y z r g b` extension, no UVs. Read by Blender 3.3+, MeshLab, three.js.
- 3MF: `m:colorgroup` with per-triangle colours (75,824 colours, 150,000 triangles). Read by Bambu Studio 2.5+.
- GLB: `COLOR_0` normalized unsigned byte, converted to linear. But no material at all, so glTF viewers fall back to the spec's default material, which is fully metallic and renders nearly black outside MONOCLE's own viewer (which replaces materials). Fixed in the sidecar on 12 December: GLB now carries a matte, double-sided material.
- USDZ: `primvars:displayColor` and no material. Rendered with `qlmanage -t` (Quick Look on macOS 12.7.4), it shows RealityKit's magenta missing-material stripes. Object Capture's textured USDZ of the same teddy renders correctly in Quick Look. USDZ needs a UV texture and a UsdPreviewSurface material.
- STL: no colour, as expected.

Fixed in the sidecar on 12 December after these checks:

- USDZ binds a UsdPreviewSurface material whose colour reads `displayColor` with a grey fallback. Quick Look now shows a plain grey model instead of magenta stripes; usdview and Blender read the vertex colours. Colour in Quick Look still needs a baked texture.
- Every fused export stands on the origin (centred across the ground, lowest point at y = 0). Before, the origin was the first camera, so the teddy export sat 0.47 to 0.71 m in front of the origin and entirely below it, out of view in AR Quick Look. The result records `exportFromFused`, the 4x4 transform from the fusion frame to the files.
- The walk evaluation gate (tests/test_eval_walk.py) had been failing since the levelling change, because the scorer only undid the y-up turn. It now inverts `exportFromFused`; the full sidecar suite passes (621 tests).
