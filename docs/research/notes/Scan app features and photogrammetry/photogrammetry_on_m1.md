# Photogrammetry as a MONOCLE scanning mode on an M1 16 GB with macOS 12.7

Researched 2026-12-12. Machine facts below were checked locally on the owner's machine without running any reconstruction: macOS 12.7.4 (21H1123), arm64, Command Line Tools SDK macOS 13.1, Swift 5.7.2, Homebrew 7.0.15, sidecar pycolmap 3.11.1. Earlier notes already cover parts of this ground and are referenced rather than repeated: [capture_apps_turntable_laser.md](../Real%20time%20fusion%20and%20depth%20models/capture_apps_turntable_laser.md), [native_libraries.md](../Real%20time%20fusion%20and%20depth%20models/native_libraries.md), [webcam_photogrammetry_and_splats.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/webcam_photogrammetry_and_splats.md), [feedforward_models_and_depth_anchoring.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/feedforward_models_and_depth_anchoring.md) and [ciclop_laser_and_turntable.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/ciclop_laser_and_turntable.md).

One correction to an earlier note: capture_apps_turntable_laser.md lists `checkpointDirectory`, `customDetailSpecification`, `ignoreBoundingBox`, `meshPrimitive`, `pointCloud` and `poses` as if they were part of the macOS 12 API. They are not. They arrived in macOS 13, 14 and 15 (details in section 1).

## 1. Apple Object Capture (PhotogrammetrySession) on this exact machine

### Takeaway

PhotogrammetrySession runs on any M1 Mac from macOS 12.0, so it runs on the owner's M1 16 GB with 12.7. A Swift helper using only the macOS 12 API surface type checks against a macOS 12.0 target with the installed Command Line Tools. On macOS 12 it gives five preset detail levels, USDZ or OBJ plus textures, an axis-aligned crop box, object masking (automatic or per-sample masks), sequential ordering, high feature sensitivity, and per-sample depth (scale only) and gravity (up direction). It cannot accept camera poses on any macOS version, and on macOS 12 it cannot return poses or a point cloud either. Reported times on M1 are a few minutes for 40 to 112 images, with most research datasets finishing inside 15 minutes.

### Cited Findings

**Hardware and OS requirements**

- Apple: "RealityKit Object Capture is only available on Mac computers that meet the minimum requirements for performing object reconstruction, including a GPU with at least 4 GB of RAM and ray tracing support." The article and the class are listed as available from macOS 12.0. [Apple: Creating 3D objects from photographs](https://developer.apple.com/documentation/realitykit/creating-3d-objects-from-photographs.md); [Apple: PhotogrammetrySession](https://developer.apple.com/documentation/realitykit/photogrammetrysession.md)
- The WWDC21 slide quoted on the forums said any M1 works, while Intel Macs need 16 GB RAM and an AMD GPU with at least 4 GB VRAM. [Apple forums thread 683240](https://developer.apple.com/forums/thread/683240); same statement in [9to5Mac hands-on, June 2021](https://9to5mac.com/2021/06/09/hands-on-macos-12-brings-new-object-capture-api-for-creating-3d-models-using-iphone-camera/)
- Accepted forum answer (January 2022): "all M1 Macs support Object Capture"; the poster ran Apple's test page on an M1 MacBook Pro and all tests passed. [Apple forums thread 698001](https://developer.apple.com/forums/thread/698001)
- Apple engineer (August 2021): "in most cases 8 GB RAM is enough for Photogrammetry, but some downsampling may be carried out. You should keep your dataset below 500 images on 8GB M1 Mac." A user on an 8 GB M1 Air with 150 to 250 photos found it "just fine" and recommended 16 GB for headroom. [Apple forums thread 683240](https://developer.apple.com/forums/thread/683240)
- An Intel MacBook with an integrated GPU failed with `cantCreateSession("A GPU that is not in low power mode is required...")`. [Apple forums thread 689082](https://developer.apple.com/forums/thread/689082)
- WWDC21: it runs on recent Intel Macs "but will run fastest on all the newest Apple silicon Macs since we can utilize the Apple Neural Engine." [WWDC21 session 10076](https://developer.apple.com/videos/play/wwdc2021/10076/)
- `PhotogrammetrySession.isSupported` exists only from macOS 13.0. On macOS 12 the only check is whether the initializer throws. Local check: the 13.1 SDK's RealityFoundation swiftinterface marks `isSupported` `@available(macOS 13.0, ...)`. [Local SDK: RealityFoundation.swiftinterface, lines 7370 to 7373]

**API on macOS 12 versus later (from the installed macOS 13.1 SDK and Apple's per-symbol availability)**

- Present on macOS 12.0 (local swiftinterface, no availability gate beyond macOS 12): `init(input: URL, configuration:)` for an image folder; `init(input: Sequence<PhotogrammetrySample>, configuration:)`; requests `.modelFile(url:detail:geometry:)`, `.modelEntity(detail:geometry:)` and `.bounds`; `Detail` cases `.preview`, `.reduced`, `.medium`, `.full`, `.raw`; `Geometry(bounds: BoundingBox, transform:)` (axis-aligned box plus a root transform); `Configuration.isObjectMaskingEnabled`, `sampleOrdering` (`.unordered`, `.sequential`) and `featureSensitivity` (`.normal`, `.high`); `PhotogrammetrySample` with `image`, `metadata` (EXIF), `depthDataMap`, `gravity` and `objectMask`; outputs `inputComplete`, `requestProgress`, `requestComplete`, `requestError`, `processingComplete`, `processingCancelled`, `invalidSample`, `skippedSample`, `automaticDownsampling`; `process(requests:)` and `cancel()`. [Local SDK: /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk/System/Library/Frameworks/RealityFoundation.framework/Versions/A/Modules/RealityFoundation.swiftmodule/arm64e-apple-macos.swiftinterface, lines 7229 to 7380]
- macOS 13.0: `.pointCloud` request and result, `Geometry.orientedBounds`, `isSupported`. [Local SDK swiftinterface]; local typecheck of `[.pointCloud]` against `arm64-apple-macos12.0` fails with "'pointCloud' is only available in macOS 13.0 or newer". [Local swiftc 5.7.2 check]
- macOS 14.0: `.poses` request ("the estimated pose of the camera in each shot"), `checkpointDirectory`, `customDetailSpecification` (used only with the `.custom` detail level). [Apple: Request.poses](https://developer.apple.com/documentation/realitykit/photogrammetrysession/request/poses.md); [Apple: checkpointDirectory](https://developer.apple.com/documentation/realitykit/photogrammetrysession/configuration-swift.struct/checkpointdirectory.md); [Apple: customDetailSpecification](https://developer.apple.com/documentation/realitykit/photogrammetrysession/configuration-swift.struct/customdetailspecification-swift.property.md)
- macOS 15.0: `meshPrimitive` (quad meshes in OBJ and USD) and `ignoreBoundingBox`. [Apple: meshPrimitive](https://developer.apple.com/documentation/realitykit/photogrammetrysession/configuration-swift.struct/meshprimitive-swift.property.md); [Apple: ignoreBoundingBox](https://developer.apple.com/documentation/realitykit/photogrammetrysession/configuration-swift.struct/ignoreboundingbox.md)
- The current `PhotogrammetrySample` page also lists `camera`, `boundingBox`, `captureTime`, `depthConfidenceMap`, `orientation`, `scanPassID`, `sessionID` and `init(contentsOf:)`. None of these is in the macOS 13.1 SDK, so they are macOS 14 or later. [Apple: PhotogrammetrySample](https://developer.apple.com/documentation/realitykit/photogrammetrysample.md); [Local SDK swiftinterface]
- Apple's current HelloPhotogrammetry sample page lists macOS 13.0 and Xcode 15.2 as minimums, so the shipped sample is not a drop-in for macOS 12. [Apple: Creating a photogrammetry command-line app](https://developer.apple.com/documentation/realitykit/creating-a-photogrammetry-command-line-app.md)
- Local check: a probe that builds a sequential, high-sensitivity, masked session, sets `objectMask` and `gravity` on a sample, and requests `.modelFile(..., detail: .medium, geometry: .init(bounds:))` plus `.bounds` passes `swiftc -typecheck -target arm64-apple-macos12.0` with the installed Command Line Tools. Nothing was executed. [Local swiftc 5.7.2 check]

**Known camera poses, depth, gravity, masks**

- Apple DTS (August 2026, accepted answer): there is no public API to set camera transforms or intrinsics. `PhotogrammetrySample.Camera` has no public initializer; poses are output only, through the `poses` request. Supplied `depthDataMap` is documented for real-world scale ("a depth map for recovering metric scale"), gravity is used for uprighting, and the LiDAR point cloud cannot be supplied as input. [Apple forums thread 840946](https://developer.apple.com/forums/thread/840946)
- WWDC21: embedded depth "allows the recovery of the actual object size"; gravity makes the model "automatically created right-side up"; custom samples can carry a depth map, gravity vector or segmentation mask. [WWDC21 session 10076](https://developer.apple.com/videos/play/wwdc2021/10076/)
- `isObjectMaskingEnabled`: if true and samples lack masks, "RealityKit attempts to automatically create a mask algorithmically. If it's unable to create a mask, RealityKit reverts to reconstructing the object using the entire image." If samples include masks, it uses them. If false, it ignores masks even when supplied. [Apple: isObjectMaskingEnabled](https://developer.apple.com/documentation/realitykit/photogrammetrysession/configuration-swift.struct/isobjectmaskingenabled.md)
- Apple DTS (May 2026): masking "removes background features that Object Capture uses for camera pose"; hard hangs or traps with sample input usually mean a pixel format or orientation mismatch between `image` and `objectMask`; use a lazy sequence rather than a pre-built array; start with folder input. A second thread reports a trap at about 4 GB of memory with `[PhotogrammetrySample]` plus masks on an M4 24 GB Mac running macOS 15.7.7; unresolved, filed as FB22823733. [Apple forums thread 827311](https://developer.apple.com/forums/thread/827311); [Apple forums thread 827043](https://developer.apple.com/forums/thread/827043)

**Outputs and detail levels**

- `.modelFile`: "The request saves a USDZ file if the url ends with .usdz. If url refers to a directory, the request saves an OBJ object and every texture map there." WWDC21 says a directory gets USDA and OBJ with textures and materials. [Apple: modelFile](<https://developer.apple.com/documentation/realitykit/photogrammetrysession/request/modelfile(url:detail:geometry:).md>); [WWDC21 session 10076](https://developer.apple.com/videos/play/wwdc2021/10076/)
- Apple's detail table: preview under 25k triangles, about 5 MB, 1024 px textures; reduced under 50k, about 10 MB, 2048 px; medium under 100k, about 30 MB, 4096 px; full under 250k, about 100 MB, 8192 px; raw under 30M triangles, size varies, up to 16 diffuse maps of 8192 px. Full produces diffuse, normal, ambient occlusion, roughness and displacement maps; preview, reduced and medium produce diffuse, normal and AO; raw produces diffuse only. Texture memory at runtime: 42.7 MB (reduced), 170.7 MB (medium), 853.3 MB (full). [Apple: Request.Detail](https://developer.apple.com/documentation/realitykit/photogrammetrysession/request/detail.md)
- Requesting several detail levels in one `process` call "allows the engine to share computation". The `bounds` request returns an estimated capture volume that can be edited and passed back as `geometry` to crop, for example, a pedestal. [WWDC21 session 10076](https://developer.apple.com/videos/play/wwdc2021/10076/)

**Speed and memory reported on Apple Silicon**

- Entry-level M1 MacBook Air: 40 images to USDZ in 3 min 43 s (detail level not stated). [9to5Mac, June 2021](https://9to5mac.com/2021/06/09/hands-on-macos-12-brings-new-object-capture-api-for-creating-3d-models-using-iphone-camera/)
- M1: 112 images in "only a couple of minutes" (detail level not stated). [Fabbaloo hands-on](https://fabbaloo.com/news/hands-on-with-apples-new-object-capture)
- PLoS One 2024 (PhotoCatch 1.6 wrapping Object Capture; M1 MacBook Air 16 GB and M2 Max 64 GB, both on macOS 14.0; 34 objects; 64 to 1,189 images; raw and "high" settings): 1 min 36 s to 1 h 49 min; 91% under 15 min, 79.5% under 10 min, 53% about 5 min; runs over 15 min all had more than 250 images. [Hurst et al., PLoS One 2024](https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0314560)
- An M1 Ultra finished the same Object Capture benchmark "almost to the second" with an M2 Pro (no times given, April 2023). [Apple forums thread 728156](https://developer.apple.com/forums/thread/728156)
- The `automaticDownsampling` output reports that "RealityKit downsampled the input images because of resource constraints." [Apple: Creating 3D objects from photographs](https://developer.apple.com/documentation/realitykit/creating-3d-objects-from-photographs.md)

**Image counts and capture guidance**

- WWDC21: "Depending on the object, 20 to 200 close-up images should be enough"; "We recommend turntable capture to get the best results possible"; flip the object and capture again for the bottom. [WWDC21 session 10076](https://developer.apple.com/videos/play/wwdc2021/10076/)
- Apple capture article: "70% overlap or more. Anything less than 50% overlap between neighboring shots, and the object-creation process may fail"; shoot at the highest resolution, RAW if possible; narrow aperture; diffuse light; keep camera settings fixed; on a turntable use "a well-lit, solid color background" and a tripod; stand the object on different sides; masking out the background "removes unnecessary data that can confuse the photogrammetry algorithm". [Apple: Capturing photographs for RealityKit Object Capture](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md)
- No official minimum image resolution was found. Third-party guidance (Vuforia) says at least 100 images, highest resolution, 70% overlap. [Vuforia: Model Targets from Object Capture](https://library.vuforia.com/using-3d-scans/model-targets-apples-object-capture)

**Failure modes**

- Apple: avoid objects "very thin in one dimension, highly reflective, transparent, or translucent"; objects "that are a single, solid color or have a very smooth surface may not provide enough data"; deformable objects that change shape when flipped break matching; hard light and hard shadows confuse it. [Apple: Capturing photographs](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md)
- PLoS study: 6 of 34 objects needed manual masks because the clay base was visible and caused misalignment; masks took 10 to 20 minutes each. Thin Folsom points aligned in PhotoCatch but not in Metashape. [Hurst et al., PLoS One 2024](https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0314560)
- Forum reports of folder runs failing with `CoreOC.PhotogrammetrySession.Error 6` (alignment) and "No SfM map found" (4004). [Apple forums Object Capture tag, search summary](https://developer.apple.com/forums/tags/object-capture); [Apple forums thread 794169](https://developer.apple.com/forums/thread/794169)
- The iOS guided ObjectCaptureSession flow (2023 onward) is for moving around the object; for turntables the macOS PhotogrammetrySession path is the one to use (secondhand relay of Apple's WWDC23 Slack Q&A). [Apple forums thread 731599](https://developer.apple.com/forums/thread/731599)

**Licensing for a shipped helper**

- PhotogrammetrySession is a public API of a macOS system framework (RealityKit/RealityFoundation) available to any Mac app from macOS 12. [Apple: PhotogrammetrySession](https://developer.apple.com/documentation/realitykit/photogrammetrysession.md). Third-party desktop products already wrap it: PhotoCatch and the Rhino plugin "Object Capture From Photos". [Hurst et al., PLoS One 2024](https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0314560); [food4rhino](https://www.food4rhino.com/en/app/object-capture-photos)
- Apple Sample Code License (governs HelloPhotogrammetry-style sample code): Apple grants "a personal, non-exclusive license ... to use, reproduce, modify and redistribute the Apple Software, with or without modifications, in source and/or binary forms"; unmodified redistribution must retain the notice; Apple's name may not be used to endorse derived products; no patent rights are granted. [Apple Sample Code License (PDF)](https://developer.apple.com/support/downloads/terms/apple-sample-code/Apple-Sample-Code-License.pdf)
- MONOCLE itself is MIT licensed. [Local: LICENSE](../../../../LICENSE)

### Inferences

- Object Capture is the strongest photogrammetry engine MONOCLE can run on this machine today with no third-party binaries: it is already on the OS, uses the Neural Engine, writes UV-textured OBJ with normal and AO maps, and needs only a small Swift helper. That alone answers "would photogrammetry beat DA3 fusion for objects" for textured objects (section 4 has the numbers).
- Helper design for macOS 12: write it from scratch (do not depend on the macOS 13 sample). Input either a frame folder (simplest, most tested path per Apple DTS) or a JSON manifest that the helper turns into a lazy `PhotogrammetrySample` sequence with masks and gravity. Emit progress and `invalidSample`/`skippedSample`/`automaticDownsampling` events as JSON lines on stdout for the sidecar to relay. Request `.modelFile(dir, .medium)` and, if wanted, `.modelFile(x.usdz, .medium)` in one `process` call. Gate at runtime by catching the initializer error, since `isSupported` does not exist on macOS 12.
- Mask format: the docs do not state the required pixel format for `objectMask`. Matching the image's size and orientation and using a one-channel 8-bit buffer is the likely contract, but this needs a small test with the folder path as the control. Treat sample input as riskier than folder input.
- Scale and frame: depth only sets scale and no poses come back on macOS 12, so the model arrives in Object Capture's own frame. For the Ciclop, align it to MONOCLE's metric turntable frame by registering against the silhouette-carved hull (scaled ICP or a similarity fit). Gravity from the calibrated turntable axis can be passed per sample so the model comes out upright. For webcam walk-around, DA3 metric depth could be passed as `depthDataMap` purely for scale, untested.
- Memory: on 16 GB, prefer `.medium` (4096 px textures) for interactive use and keep `.full` and `.raw` as explicit options. Run it as the only heavy job, consistent with the earlier MPS crash note; Electron and the sidecar share the same 16 GB.
- Distribution: the helper is a separate signed and notarized Mach-O inside the Electron bundle. Using a system framework from an MIT app raises no copyleft issue. Not legal advice.
- Webcam resolution is the main quality risk. Apple tunes for 12 MP phone and DSLR photos. A 720p or 1080p webcam gives far fewer landmarks per view, so expect more images, `featureSensitivity = .high`, and a lower ceiling on texture sharpness. This is an inference; no source measured Object Capture on webcam frames.

### Gaps

- No measured Object Capture runtime or peak memory on an M1 16 GB running macOS 12 specifically; the PLoS timings are on macOS 14 and the 9to5Mac and Fabbaloo figures omit detail level and RAM.
- No source tested Object Capture on low-resolution webcam frames or gave a minimum resolution.
- Whether `objectMask` requires a specific pixel format, and whether automatic masking works on a fixed-camera turntable sequence on macOS 12, were not documented.
- Whether macOS 12's reconstruction quality differs from macOS 14 or 15 for the same images (Apple may have improved the engine) was not found.
- The full text of the Xcode and Apple SDKs Agreement was not read; the statement that a public system API can be used from a distributed app rests on general practice and the existence of shipped third-party wrappers.

## 2. COLMAP and pycolmap 3.11.1 on macOS (stages, dense MVS, GLOMAP, runtimes)

### Takeaway

Every sparse stage runs on CPU on macOS: SIFT extraction, exhaustive, sequential, spatial and vocabulary-tree matching, incremental mapping, known-pose triangulation and bundle adjustment. Dense patch-match stereo needs CUDA and is not in the installed wheel. GLOMAP's global mapper is in COLMAP 4.x only, whose wheels and Homebrew bottles need macOS 14 or 15, so on macOS 12 MONOCLE is limited to pycolmap 3.11.1's incremental mapper unless it builds COLMAP 4 or standalone GLOMAP from source. No measured M1 runtimes were found.

### Cited Findings

- Local check of the sidecar wheel: `pycolmap.__version__` 3.11.1, `COLMAP_build` "Commit 682ea9a on 2024-12-06 without CUDA", `has_cuda` False, extension built with `minos 11.0`. Exposed: `extract_features`, `match_exhaustive`, `match_sequential`, `match_spatial`, `match_vocabtree`, `incremental_mapping`, `triangulate_points` ("Triangulate 3D points from known camera poses"), `bundle_adjustment`, `undistort_images`, `stereo_fusion`, `poisson_meshing`, `PosePrior`, `create_pose_prior_bundle_adjuster`. Not exposed: `patch_match_stereo`, `delaunay_meshing`, `global_mapping`. `Device` has `auto`, `cpu`, `cuda`. [Local: sidecar/.venv pycolmap 3.11.1]
- pycolmap docs: patch_match_stereo "requires a version of PyCOLMAP compiled with CUDA support"; PyPI wheels are not built with CUDA. [pycolmap 3.11.1 on PyPI](https://pypi.org/project/pycolmap/3.11.1/)
- COLMAP FAQ: without CUDA you "can use all COLMAP functionality except the dense reconstruction part"; CPU-only extraction "might result in a significant slow-down" and can use a lot of RAM on large images (lower `max_image_size`, set `first_octave 0`, limit threads). Known poses: write `cameras.txt`, `images.txt` (with empty point lines) and an empty `points3D.txt`, extract, match, then run `point_triangulator`. Known calibration can be passed through ImageReader options and parameter groups can be held fixed. Per-image masks: "no features will be extracted in regions, where the mask image is black". Dense from known poses needs a manual depth range (`PatchMatchStereo.depth_min` and `depth_max`). [COLMAP FAQ](https://colmap.github.io/faq.html)
- Latest pycolmap is 4.2.1 (2026-09-29); its macOS wheels are tagged `macosx_14_0_arm64` only. CUDA wheels (`pycolmap-cuda12`) are Linux only. CGAL features (Delaunay meshing) need a source build. [pycolmap on PyPI](https://pypi.org/project/pycolmap/#files)
- Homebrew `colmap` 4.2.1 (BSD-3-Clause) has Apple Silicon bottles only for Golden Gate, Tahoe and Sequoia. [Homebrew: colmap](https://formulae.brew.sh/formula/colmap). Homebrew 4.4.0 deprecated Monterey and the support tiers page puts macOS 12 in Tier 3, where "bottles will rarely be built or published". [Homebrew 4.4.0](https://brew.sh/2024/10/01/homebrew-4.4.0/); [Homebrew Support Tiers](https://docs.brew.sh/Support-Tiers)
- GLOMAP became COLMAP's `global_mapper` in 4.0; 4.2.0 returns every disconnected component as a separate model. The standalone glomap repository still reads a COLMAP database and writes a COLMAP sparse model. [Radiance Fields: COLMAP 4.0](https://radiancefields.com/colmap-4.0-introduces-major-performance-and-infrastructure-updates); [Radiance Fields: COLMAP 4.2.0](https://radiancefields.com/colmap-4.2.0-adds-multi-component-global-mapping-and-loma-learned-matching); [colmap/glomap](https://github.com/colmap/glomap). The earlier note quotes the GLOMAP README's "1-2 orders of magnitude faster" claim and lists COLMAP 4's ALIKED, LightGlue, LoMa and CoreML additions. [webcam_photogrammetry_and_splats.md, section 1](../Scan%20quality%20upgrades%20and%20DA3%20tools/webcam_photogrammetry_and_splats.md)
- Runtime evidence is indirect: one UAV study measured COLMAP CPU matching at 258.4 min against 3.4 min on GPU for its first dataset, blaming multi-core ANN matching. [arXiv 2505.22089](https://arxiv.org/pdf/2505.22089). Sequential matching "can significantly speed up the feature matching step" for video. [arXiv 2211.10284](https://arxiv.org/pdf/2211.10284)
- MONOCLE's own code notes that pycolmap ships its own libomp; loading it in the same process as cv2 and Open3D can abort (OMP #15) or segfault Open3D (OMP #179) unless imports are ordered and `KMP_DUPLICATE_LIB_OK` is set. [Local: da3_runtime.py](../../../../sidecar/monocle_sidecar/models/depth/da3_runtime.py)

### Inferences

- For 30 to 100 webcam frames (about 1 to 2 MP), CPU SIFT plus sequential matching with a small loop window plus incremental mapping should land in the low minutes on an M1. That is an estimate from problem size, not a measurement. Exhaustive matching grows as n squared (4,950 pairs at 100 images) and is the step to avoid.
- On the Ciclop, skip mapping: write motor poses into a COLMAP model and call `triangulate_points`, then a pose-prior or fixed-pose bundle adjustment. This is already possible with 3.11.1 and needs no CUDA.
- Dense output with pycolmap 3.11.1 alone is not possible because the depth maps come from `patch_match_stereo`. `stereo_fusion` and `poisson_meshing` exist, so depth maps from another source (OpenMVS, a plane sweep, DA3 at known poses) could be written into COLMAP's dense workspace and fused, but that is an integration project.
- Run COLMAP work in a child process to sidestep the OpenMP clash noted in da3_runtime.py.

### Gaps

- No published or community M1 timing for COLMAP extraction, matching or mapping at 30 to 100 images.
- Whether COLMAP 4.2 or standalone GLOMAP builds with a macOS 12 deployment target is untested (the earlier note lists the routes).
- No source on whether COLMAP's CPU SIFT uses Apple's Accelerate or NEON paths efficiently on M1.

## 3. Dense reconstruction alternatives without CUDA on macOS, and their licences

### Takeaway

OpenMVS (AGPL-3.0) is the only maintained classical dense, mesh, refine and texture pipeline that runs on CPU on a Mac; its prebuilt macOS arm64 binaries are linked for macOS 15 but started on this machine in an earlier check, and Homebrew has no formula. Meshroom/AliceVision needs CUDA for depth maps and has no macOS release. MVE (mostly BSD-3) and mvs-texturing (BSD-3 with a research-only option) are old but buildable. Mac Gaussian splat trainers exist (OpenSplat AGPL, MetalSplat MIT, msplat macOS 14+), but none exports a mesh, and the best splat surface methods (2DGS, GOF, PGSR) are CUDA-only and non-commercial in their reference code. Apple's only dense option is Object Capture itself.

### Cited Findings

- OpenMVS: AGPL-3.0; CI covers Windows, Ubuntu and "MacOS x64"; stages are densification, meshing, refinement and texturing, with Python pipeline scripts (MvgMvsPipeline.py, MvsScalablePipeline.py). [cdcseacave/openMVS](https://github.com/cdcseacave/openMVS)
- Homebrew has no `openmvs` formula (HTTP 404). [formulae.brew.sh/formula/openmvs](https://formulae.brew.sh/formula/openmvs)
- Earlier local check: OpenMVS v2.4.0's `OpenMVS_macOS_arm64.zip` contains DensifyPointCloud, ReconstructMesh, RefineMesh, TextureMesh, InterfaceCOLMAP and others, statically linked, `minos 15.0`; `DensifyPointCloud` printed its help text on this M1 with macOS 12.7 (no reconstruction run). The same note says COLMAP's `patch_match_stereo` needs CUDA, or HIP since 4.2. [webcam_photogrammetry_and_splats.md, section 2](../Scan%20quality%20upgrades%20and%20DA3%20tools/webcam_photogrammetry_and_splats.md)
- AliceVision on macOS: "Any CUDA-related functionality is disabled and unavailable on macOS"; arm64 builds target apple-m1. Meshroom needs an NVIDIA CUDA GPU for the MVS part; without one only "Draft Meshing" works; there is no official macOS release. A SYCL backend was merged into AliceVision, with no evidence it works on macOS. [AliceVision INSTALL_macOS](https://github.zerozr99.workers.dev/alicevision/AliceVision/blob/develop/INSTALL_macOS.md); [Meshroom requirements](https://meshroom-manual.readthedocs.io/en/bibtex1/install/requirements/requirements.html); [Meshroom releases](https://GitHub.com/alicevision/Meshroom/releases); [AliceVision group: SYCL](https://groups.google.com/g/alicevision/c/z-ICK-THNZI)
- MVE: mostly BSD-3-Clause with some GPL-3 parts; an OS X build wiki page last edited May 2024 (Homebrew dependencies, optional removal of the OpenMP flag). mvs-texturing (texrecon): BSD-3-Clause, with a `RESEARCH=ON` CMake option documented as research only. [simonfuhrmann/mve](https://github.com/simonfuhrmann/mve/); [MVE OS X build instructions](https://www.github.com/simonfuhrmann/mve/wiki/Build-Instructions-for-OS-X); [nmoehrle/mvs-texturing](https://github.com/nmoehrle/mvs-texturing) (licence details via [search summary of mirrors](https://github.com/dthul/mvs-texturing))
- OpenSplat: AGPLv3 (splatfacto-derived code Apache-2.0); on macOS `GPU_RUNTIME` defaults to MPS and falls back to CPU if the Metal compiler is missing; reads COLMAP, OpenSfM, ODX, OpenMVG and nerfstudio; needs sparse points; writes .ply, .splat, .spz, .rad; about 2 GB per million Gaussians; CPU about 100x slower; no mesh export mentioned. [pierotofy/OpenSplat](https://github.com/pierotofy/OpenSplat)
- MetalSplat v0.3.0: MIT, hand-written Metal kernels on PyTorch MPS, 2DGS pipeline since 0.2.0, COLMAP via pycolmap (PINHOLE and SIMPLE_PINHOLE only), "does not yet extract meshes". [Radiance Fields: MetalSplat v0.3.0](https://radiancefields.com/metalsplat-v0.3.0-trains-3dgs-and-2dgs-on-apple-silicon); [tchauffi/metalsplat](https://github.com/tchauffi/metalsplat). msplat requires macOS 14 or later. [rayanht/msplat](https://github.com/rayanht/msplat)
- PGSR's package requires PyTorch with CUDA; MLX3D offers a Metal surfel mode with Poisson surface extraction (search summary). [pgsr on PyPI](https://pypi.org/project/pgsr/); [MLX3D Gaussian splatting tutorial](https://amirhossein-razlighi.github.io/mlx3D/tutorials/gaussian_splatting/). The earlier note found MLX trainers need macOS 14 or 15 and that 2DGS, GOF, RaDe-GS, SuGaR use the non-commercial Inria licence and PGSR its own non-commercial licence. [webcam_photogrammetry_and_splats.md, section 3](../Scan%20quality%20upgrades%20and%20DA3%20tools/webcam_photogrammetry_and_splats.md)
- 2DGS on DTU (mesh from TSDF fusion of rendered depth, Open3D voxel 0.004, truncation 0.02): Chamfer 0.80 in 10.9 min (GPU), against 3DGS 1.96, SuGaR 1.33, NeuS 0.84. [2DGS paper](https://arxiv.org/html/2403.17888v3)
- COLMAP's classical MVS on DTU (point cloud protocol): accuracy 0.400 mm, completeness 0.664 mm, overall 0.532 mm, as tabulated in learned-MVS papers. [CT-MVSNet](https://arxiv.org/pdf/2312.08594); [TransMVSNet](https://arxiv.org/pdf/2111.14600)

### Inferences

- The practical non-Apple stack on this machine is pycolmap 3.11.1 (poses or known poses) plus OpenMVS binaries (InterfaceCOLMAP, DensifyPointCloud, ReconstructMesh, RefineMesh, TextureMesh) as an AGPL subprocess. It also gives MONOCLE something Object Capture cannot: it accepts the Ciclop's known poses directly.
- TextureMesh (OpenMVS) or texrecon (mvs-texturing, without the research option) can texture any mesh from images at known poses. That is a cheap upgrade for the existing silhouette-carved and TSDF meshes even without dense stereo, and it directly addresses "untextured-looking" results.
- Splatting adds a radiance-field look but no mesh on macOS 12 without new code; it is not the first thing to build for object meshes.
- Licence summary for defaults: COLMAP/pycolmap BSD-3, OpenMVS AGPL-3.0, OpenSplat AGPL-3.0, MetalSplat MIT, MVE BSD-3 with GPL-3 parts, mvs-texturing BSD-3 (research option excluded), Object Capture an Apple system API. Reference 2DGS/GOF/PGSR code cannot be a default.

### Gaps

- No M1 runtime for OpenMVS densify, mesh, refine or texture; no confirmation that a full OpenMVS run completes on macOS 12.7 with the macOS 15 binaries.
- Theia SfM was not researched (no source found in this pass).
- AliceVision and Meshroom licence (believed MPL-2.0) was not confirmed from a primary source in this pass.
- Whether OpenSplat's MPS backend works on macOS 12 is unknown.

## 4. Learned feed-forward reconstruction on MPS versus Depth Anything 3 multi-view

### Takeaway

No feed-forward model found runs on macOS 12 MPS and outputs a textured mesh. DA3, VGGT, π³ and MapAnything output depth, point maps and cameras; meshing and texturing are left to the user. On DTU, classical MVS (COLMAP about 0.53 mm) and splat surfaces (2DGS 0.80 mm) are several times more accurate than DA3-BASE (2.36 to 2.87 mm Chamfer) or VGGT (1.44 to 2.05 mm), so on textured objects photogrammetry should clearly beat MONOCLE's DA3 fusion. DA3's value is robustness and speed on frames photogrammetry cannot align, and as a pose or scale initializer.

### Cited Findings

- DA3 DTU Chamfer: DA3-BASE 2.87 mm unposed, 2.36 mm posed; VGGT 2.05 mm with its own poses, 1.44 mm with ground-truth poses; DA3-Large posed 1.23 mm. [feedforward_models_and_depth_anchoring.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/feedforward_models_and_depth_anchoring.md) and [webcam_photogrammetry_and_splats.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/webcam_photogrammetry_and_splats.md), both citing the [DA3 paper](https://arxiv.org/abs/2511.10647)
- DTU point-map accuracy (π³ protocol, after alignment): π³ 1.198 mm, VGGT 1.338 mm, WorldMirror 1.017 mm (0.735 with all priors). [feedforward_models_and_depth_anchoring.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/feedforward_models_and_depth_anchoring.md)
- Meshing is not part of DA3; a user asking how to mesh DA3 output got no answer; the Gaussian head (Giant and Nested models only) is CC BY-NC. [da3_full_capability.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/da3_full_capability.md)
- MONOCLE's own measurement: DA3-BASE on TUM teddy, 16 views, about 20 s per pass on MPS: 20.9 mm median depth error unposed (one global scale), 14.6 mm given true poses with no fit. [Scan quality upgrades and DA3 tools.md](../../Scan%20quality%20upgrades%20and%20DA3%20tools.md)
- VGGT-1B-Commercial is a separate gated checkpoint licensed for commercial use except military; original VGGT weights are non-commercial; the community vggt-mps port uses the non-commercial weights and exports PLY, OBJ and GLB. [Hugging Face: VGGT-1B-Commercial](https://huggingface.co/facebook/VGGT-1B-Commercial); [vggt-mps](https://gh.r-mj.com/jmanhype/vggt-mps). The earlier note lists vggt-mps as macOS 13+ and MLX ports as macOS 14+. [feedforward_models_and_depth_anchoring.md](../Scan%20quality%20upgrades%20and%20DA3%20tools/feedforward_models_and_depth_anchoring.md)
- Object Capture accuracy in the PLoS study: handaxe dimensions within 0.23 mm (length) and 0.47 mm (width) of calipers when scaled by total length. [Hurst et al., PLoS One 2024](https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0314560)

### Inferences

- DTU numbers come from 1600x1200 images and differ in protocol, so treat the ratios, not the millimetres, as the signal: classical photogrammetry is roughly 3 to 5 times more accurate than DA3-BASE on well-textured objects, and it produces real UV textures rather than vertex colours.
- On plain, shiny or symmetric objects, photogrammetry fails to align or leaves holes, while DA3 still returns a plausible shape. A practical MONOCLE design keeps DA3 as the fallback and as an initializer (scale, rough poses for pair selection), and uses photogrammetry as the quality path when alignment succeeds.
- A "feed-forward textured mesh" can be assembled from parts already in reach: DA3 depth at DA3 or motor poses, TSDF mesh, then OpenMVS TextureMesh or texrecon from the original frames. That fixes the untextured look but not DA3's geometric waviness.

### Gaps

- No head-to-head of DA3 multi-view against Object Capture or COLMAP+OpenMVS on the same object captures was found.
- No feed-forward model producing UV-textured meshes on MPS under macOS 12 was found.

## 5. Turntable photogrammetry: background, known angles, stops, lighting, fixed poses

### Takeaway

On a turntable the background is static while the object turns, so background features must be removed (masks or a featureless backdrop) or SfM will lock onto a static camera. Object Capture supports turntables with masks and a plain, well-lit background but cannot take the motor angles. COLMAP can, through `triangulate_points` with fixed poses, and OpenMVS consumes COLMAP models. Flip the object for a second pass. Apple's guidance is 20 to 200 images with at least 70% overlap and diffuse light.

### Cited Findings

- Meshroom turntable tutorial: "On a turntable, the subject is moving but the background is not. This confuses it"; without masking the object can come out blurry or partial. [Meshroom manual: turntable](https://meshroom-manual.readthedocs.io/en/v19.01.45/tutorials/turntable/turntable.html)
- Agisoft: masks from a single background photo are "essential when the camera position is fixed, the background is static, and either the object is rotating". [Agisoft knowledge base](https://agisoft.freshdesk.com/support/solutions/articles/31000162414); [Sketchfab: background suppression from single mask](https://sketchfab.com/blogs/community/background-suppression-from-single-mask-in-agisoft-photoscan)
- Apple: turntable plus "well-lit, solid color background" and a tripod; flip the object for full coverage; masking the background removes data that confuses reconstruction; 70% overlap, under 50% may fail. [Apple: Capturing photographs](https://developer.apple.com/documentation/realitykit/capturing-photographs-for-realitykit-object-capture.md). WWDC21 recommends a turntable, lighting panels and a light tent for "uniform lighting and avoid any hard shadows". [WWDC21 session 10076](https://developer.apple.com/videos/play/wwdc2021/10076/)
- Apple DTS: masking removes the background features Object Capture uses for camera pose, so masks must leave enough texture on the object. [Apple forums thread 827311](https://developer.apple.com/forums/thread/827311)
- Object Capture has no pose input on any macOS version. [Apple forums thread 840946](https://developer.apple.com/forums/thread/840946)
- COLMAP with known poses: `point_triangulator` from a hand-written model, masks via `mask_path`, intrinsics fixed. [COLMAP FAQ](https://colmap.github.io/faq.html). A 2026 CVPR workshop paper (Kosaka et al.) constrains COLMAP poses to a turntable axis estimated from COLMAP rotations; RoboCloth aligns COLMAP's similarity-ambiguous output to a metric turntable frame with Umeyama on camera centres (search summaries; the Kosaka PDF returned 403). [Kosaka et al., CVPRW 2026 supplemental](https://openaccess.thecvf.com/content/CVPR2026W/IMW/supplemental/Kosaka_Turntable-Constrained_Camera_Pose_CVPRW_2026_supplemental.pdf); [RoboCloth, arXiv 2610.21090](https://arxiv.org/pdf/2610.21090)
- RealityCapture/RealityScan users report turntables work with a neutral, shadow-free background or a black backdrop well behind the object. [Unreal forums](https://forums.unrealengine.com/t/Turntable-shooting-scenario); [Unreal forums: RealityCapture and turntable](https://forums.unrealengine.com/t/realitycapture-doesnt-support-pictures-taken-by-turntable/1136812)
- A close-range SfM benchmark (Nikolov and Madsen, EuroMed 2016, six commercial packages against a high-resolution reference scan) reports that a moving camera with uniform lighting gave higher accuracy than a turntable setup, and that some programs trade detail for less noise (search summary). [AAU: Benchmarking close-range SfM software](https://vbn.aau.dk/ws/files/330333618/Benchmarking_Close_range_Structure_from_Motion_3D_Reconstruction_Software_under_Varying_Capturing_Conditions.pdf); [dataset](https://data.mendeley.com/datasets/bzxk2n78s9)

### Inferences

- MONOCLE already computes per-frame silhouettes for carving on the calibrated Ciclop. Those masks can go straight into Object Capture (`objectMask`) and COLMAP (`mask_path`) and OpenMVS, which removes the static-background problem without new segmentation work.
- Known angles change the engine choice for the Ciclop: Object Capture must re-estimate the poses (and can fail on plain objects), while COLMAP `triangulate_points` plus OpenMVS uses the motor poses and only needs features for triangulation and dense matching, not for pose. For plain objects on the Ciclop, the known-pose route is the one that can still work; a projected or printed texture on the turntable surface does not help once masked.
- Stops: a 10 degree step (36 stops per ring) gives well above 70% overlap for an object filling most of the frame; Apple's 20 to 200 range suggests one ring of 36 plus a flipped ring of 36, about 72 images. This is an engineering estimate from the overlap rule, not a sourced number.
- Lighting: the Ciclop's fixed lighting plus a turning object moves shadows and highlights across the surface between stops, which hurts both engines. A diffuse tent or two soft lights fixed to the camera side is the low-cost fix.

### Gaps

- No source quantified the number of turntable stops against accuracy for small objects.
- The Kosaka paper's numbers were not read (403).
- No source tested Object Capture with fixed-camera turntable frames plus user masks on macOS 12.

## 6. Published or community quality comparisons (Object Capture, RealityScan, Metashape, Meshroom, COLMAP+OpenMVS)

### Takeaway

No controlled study compares all of these on small objects against a reference scan. The evidence that exists says Object Capture produces near-millimetre accurate small-object models quickly and with fewer polygons than Metashape; Metashape tends to give the smoothest, most complete results; COLMAP keeps the most high-frequency detail but also the most noise; Meshroom sits between.

### Cited Findings

- Object Capture vs calipers and Metashape (PLoS One 2024): within about 1 mm; Metashape meshes had more polygons (mean difference above one million); thin projectile points aligned in Object Capture but failed in Metashape. [Hurst et al., PLoS One 2024](https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0314560)
- A 2026 HRTF head-mesh study found Object Capture gave the most accurate and visually consistent results in an informal comparison, but missed fine pinna detail. [arXiv 2603.24104](https://arxiv.org/pdf/2603.24104)
- Low-cost insect scanner: Metashape best; Meshroom and COLMAP gave the noisiest clouds (search summary). [ScienceDirect: low-cost digital 3D insect scanner](https://www.sciencedirect.com/science/article/pii/S2214317323000471)
- Road surface roughness (arXiv, May 2026): COLMAP most sensitive to micro-texture, Meshroom balanced, Metashape smoothest, 3DGS noisier and sparser. [arXiv 2605.29452](https://arxiv.org/abs/2605.29452)
- Construction progress study: Meshroom and COLMAP had the lowest SD and volumetric error among open-source tools (search summary). [ISPRS Archives 2022](https://isprs-archives.copernicus.org/articles/XLIII-B2-2022/141/2022/isprs-archives-XLIII-B2-2022-141-2022.pdf)
- A Sept 2025 student test of RealityScan, Meshroom and Metashape on 95 photos found RealityScan more sensitive to hardware limits (informal). [Coda: test scans 3](https://coda.io/@hsiao-pei-kao/3d-scanning-keynote/test-scans-3)

### Inferences

- For MONOCLE's purpose (textured small objects, M1, macOS 12), Object Capture is likely the best quality per minute available, and COLMAP+OpenMVS the best when poses are known or when the user wants raw control. Metashape and RealityScan are separate commercial applications, not engines MONOCLE can bundle, so they matter only as quality references.

### Gaps

- No controlled comparison including Object Capture and COLMAP+OpenMVS on the same small-object image sets with a structured-light reference was found.
- No comparison on webcam-resolution input was found for any of these tools.
- RealityScan desktop platform support (whether any macOS build exists in December 2026) was not checked in this pass.
