# Scanning and photogrammetry tools survey: modes, defaults, projects, exports (as of December 2026)

Scope note: Polycam's help centre (learn.poly.cam), Revopoint's Zendesk, 3Dflow's docs and CG Channel all returned HTTP 403 to direct fetches. Findings for those come from search-result snippets of the named pages. They are marked "(snippet)" where the exact wording could not be read in full. Dates are given where the source states them. Anything from before 2024 is marked as older.

## 1. Capture modes per tool and the reconstruction method each runs by default

### Takeaway

Most tools ask the user what they are scanning (object, space or room, person, area) or which sensor to use, then choose the method for them. Photogrammetry is the default for objects on phones. LiDAR or depth fusion is the default for rooms. Gaussian splatting is now a separate "looks real" mode, with mesh conversion offered afterwards. Hardware-scanner suites (Revo Scan, Creality Scan, EXScan/EXStar, Artec Studio, Skanect) all run depth fusion. They split modes by subject size, turntable versus handheld, and which features are used for alignment (geometry, texture or markers).

### Cited Findings

**Polycam (iOS, Android, web)**

- Current guide lists five capture modes: Space, Object, Floorplan, AI Capture and 360. Older articles still call LiDAR captures "Space" captures, so naming is inconsistent across the help centre (snippet). [Polycam: Which Capture Mode Should I Use?](https://learn.poly.cam/hc/en-us/articles/48565771018772)
- Object mode is photogrammetry (formerly "Photo Mode"). Images are uploaded to Polycam's servers for reconstruction. [Vuforia: Model Targets with Polycam](https://developer.vuforia.com/library/using-3d-scans/model-targets-polycam); [Polycam: How to Use Object Mode](https://learn.poly.cam/photo-mode)
- Space mode on LiDAR devices produces up to three results: a LiDAR mesh, a clean 3D floorplan model, and a 2D floor plan with measurements. Non-LiDAR Space mode offers on-device or cloud processing (snippet). [Polycam: Space Mode (LiDAR)](https://learn.poly.cam/hc/en-us/articles/36655587097620); [Polycam: Space Mode (Non-LiDAR)](https://learn.poly.cam/hc/en-us/articles/43933482446996)
- LiDAR needs Pro or Pro Max iPhones. Photo-based capture works on iPhones and iPads from 2015 or newer. [Polycam App Store listing](https://apps.apple.com/uz/app/id1532482376); [learn.poly.cam/about](https://learn.poly.cam/about)
- There is no in-app way to turn a LiDAR capture into a photogrammetry or splat capture. The workaround is to capture with Developer Mode on, export raw data and reuse the images (snippet). [Polycam: Convert a LiDAR Capture into Photogrammetry or Splat](https://learn.poly.cam/hc/en-us/articles/38332173879700-How-to-Convert-a-LiDAR-Capture-into-a-Photogrammetry-or-Splat-Capture)

**Scaniverse (Niantic Spatial, iOS and Android)**

- New Scan offers Splat, LiDAR mesh and photogrammetry mesh. Splat mode arrived in v3.0.0 (20 March 2024), processed entirely on device ("All processing is done on-device"). [Scaniverse release notes](https://www.nianticspatial.com/capture/scaniverse-release-notes)
- The support guidance says to create a mesh if you want to export to third-party 3D software or game engines, want a standalone model without background, or need precise measurements. Otherwise a splat. [Scaniverse support](https://scaniverse.com/support)
- Mesh processing modes (older, 2022): v1.7.0 (25 January 2022) added "Detail Mode" (photogrammetry, "high-quality scans of people, products, and objects with fine detail"), and renamed the LiDAR modes to "Area mode (formerly Ultra) delivers best LiDAR quality" and "Speed mode (formerly Standard) produces fast results, usually finishing in a few seconds". v1.7.1 "Improves recommendations and guidance on which processing mode to use". [Scaniverse release notes](https://www.nianticspatial.com/capture/scaniverse-release-notes)
- v2.0.0 (September 2022) made the app run on all A12+ iOS devices without LiDAR. v5.2.0 (20 February 2026) added cloud processing for business accounts, producing VPS maps, meshes and splats. Personal accounts are unchanged. [Scaniverse release notes](https://www.nianticspatial.com/capture/scaniverse-release-notes)
- Niantic says the "classic" app stays free and LiDAR and photogrammetry stay supported. [Scaniverse classic FAQ](https://www.nianticspatial.com/faq/scaniverse-classic)

**KIRI Engine (iOS, Android, web)**

- Modes: Photo Scan (cloud photogrammetry), Featureless Object Scan, 3D Gaussian Splatting and LiDAR Scan. [KIRI Export Formats](https://www.kiriengine.app/features/export-formats)
- Featureless Object Scan uses "Neural Surface Reconstruction". The user records a video circling the object at three heights (top, middle, bottom) and a cloud algorithm reconstructs it. [80.lv: KIRI Featureless Object Mode](https://80.lv/articles/kiri-engine-introduces-featureless-object-mode/)
- KIRI's own guidance: use 3DGS for reflective, transparent or featureless surfaces or photoreal scenes. Use Photo Scan when you need an editable mesh for a game engine, rig or 3D printer. [KIRI: How to capture 3D Gaussian splats](https://www.kiriengine.app/blog/how-to-capture-3d-gaussian-splats-kiri-engine)
- 3DGS to Mesh converts a splat into an editable mesh (PLY and OBJ export). [All3DP: KIRI can now export splats as meshes](https://all3dp.com/4/kiri-engine-can-now-export-3d-scans-as-meshes/); [KIRI: Mesh-Inclusive 3DGS](https://www.kiriengine.app/features/mesh-inclusive-3dgs)
- KIRI 4.0 (5 September 2025): Photo Scan up to 5x faster (about 10 min down to about 2 min), better on low-texture objects. Photo limits rose to 150 (Basic) and 500 (Pro). [KIRI 4.0 release](https://www.kiriengine.app/blog/kiri-engine-4.0-release)

**RealityScan Mobile (Epic, iOS and Android)**

- Photogrammetry only, cloud processed. No LiDAR mode found. An App Store reviewer asks Epic to "Unleash the LiDAR scanners on the Pro model phones". [RealityScan App Store](https://apps.apple.com/us/app/id1584832280?l=en-us)
- 1.7 (June 2025) added Camera Control Mode for turntable or in-place rotation, with automatic object masking so the object can be flipped mid-scan. The per-scan image cap rose from 250 to 300. [RealityScan Mobile 1.7 release notes](https://dev.epicgames.com/documentation/realityscan-mobile/realityscan-mobile-1-7-release-notes)

**RealityScan desktop 2.x (formerly RealityCapture)**

- Photogrammetry with LiDAR and laser-scan fusion. 2.0 was released 17 to 18 June 2025 and rebranded RealityCapture. It is free for students, educators and companies under USD 1 million annual revenue. [80.lv: RealityScan 2.0 released](https://80.lv/articles/realityscan-2-0-has-been-released); [Unreal forum: 2.0 release thread](https://forums.unrealengine.com/t/tutorial-realityscan-2-0-release-notes/2562271)
- 2.0 added aerial LiDAR plus image plus terrestrial data fusion. 2.1 brought "automation improvements and interesting updates to the LiDAR import and workflow". 2.1.1 updated COLMAP import and export. 2.2 added AMD GPU support. [80.lv](https://80.lv/articles/realityscan-2-0-has-been-released); [RealityScan release notes index](https://dev.epicgames.com/documentation/en-us/realityscan/release-notes)
- 2.1 coverage mentions remote control through REST or gRPC APIs and a Linux command-line build (snippet). [RealityScan 2.1](https://dev.epicgames.com/documentation/realityscan/realityscan-2-1?lang=en-US)

**Apple Object Capture (RealityKit PhotogrammetrySession, Reality Composer, sample apps)**

- Photogrammetry. Two capture styles: object mode, and area mode (WWDC24) for "uneven terrain outdoors, objects that you can't walk all the way around, or 2.5d surfaces". Area mode skips object detection and goes straight to capturing. [WWDC24: Discover area mode for Object Capture](https://developer.apple.com/videos/play/wwdc2024/10107/)
- On iOS only the `.reduced` detail level is supported ("optimized for generation and viewing entirely on mobile devices"). macOS supports all levels. [Apple: PhotogrammetrySession.Request.Detail](https://developer.apple.com/documentation/realitykit/photogrammetrysession/request/detail.md)
- Areas larger than about 6 feet may lose mesh and texture quality unless processed at a higher detail level on a Mac. Macs with lots of unified memory can process up to 2000 images, with 16k textures (WWDC24). [WWDC24 session 10107](https://developer.apple.com/videos/play/wwdc2024/10107/)

**Luma AI**

- Luma's Flythroughs app was shut down on 1 January 2026. Genie (text to 3D) was sunset the same day. [Radiance Fields: Luma to sunset Flythroughs](https://radiancefields.com/luma-ai-to-sunset-flythroughs-on-january-1-2026); [Luma App Store](https://apps.apple.com/us/app/-/id1615849914)
- Luma's website no longer presents Interactive Scenes (NeRF/3DGS capture) as a product, and old addresses redirect to its generative video pages. The iOS capture app was still listed (v1.3.14, January 2026). The Android app has been removed from Google Play. Status of new capture processing is unclear. [Radiance Fields: Luma AI](https://radiancefields.com/platforms/luma-ai)

**Skanect (Occipital/Structure, desktop, older: 1.9 to 1.11 era, about 2016 to 2021)**

- Depth fusion (KinectFusion-style TSDF). The Prepare tab's "Scene" sets bounding-box presets: Room centres the sensor for a 360 scan, Half room puts it at one end for better resolution. "A larger box lowers resolution." The "Height x 2" aspect ratio is for scanning people. [Structure support: What do all of these settings do?](https://support.structure.io/article/388-what-do-all-of-these-settings-do)
- A user reports the scan volume is capped at 512 x 512 x 512 voxels (unofficial). [Skanect Google Group](https://groups.google.com/g/skanect/c/Q7Bz75jcPic)

**Artec Studio 20 (desktop, Artec scanners plus photogrammetry)**

- Depth fusion from structured-light scanners plus "AI Photogrammetry" from photos or video. AS 20 was released 7 August 2025. The 29 December 2025 build (20.3.0.84) added an AI-based maskless photogrammetry algorithm. A 14 April 2026 build (20.5.1.11) appears to be bug fixes only. [Artec: AS 20 is released](https://support.artec3d.com/hc/en-us/articles/28402042313490-7th-August-Artec-Studio-20-is-released); [Artec: AS 20 Release Notes](https://support.artec3d.com/hc/en-us/articles/28014158748050-Artec-Studio-20-Release-Notes)
- Autopilot is described as "an easy yet comprehensive post processing mode that guides you through all the steps and analyzes your data to build the best possible 3D model" (older, AS 11/12 article). AS 20 extends Autopilot to the Spider II and covers capture through processing. [Artec: Autopilot in AS 11/12](https://support.artec3d.com/hc/en-us/articles/115001706189-Autopilot-in-Artec-Studio-11-12); [3D Printing Industry: AS 20](https://3dprintingindustry.com/news/artec-3d-releases-new-artec-studio-20-244146/)
- Fusion variants: Sharp, Smooth and Smart. A legacy Smooth algorithm can be enabled in Settings (AS 18). [Artec: Leo Fusion in AS 18](https://support.artec3d.com/hc/en-us/articles/15284946488466-Artec-Leo-Fusion-in-AS-18)

**Revo Scan 5 (Revopoint)**

- Depth fusion. The pipeline runs Fusion (point cloud), then Mesh, then Texture. [Revopoint: What are Fusion, Mesh and Texture?](https://support.revopoint3d.com/hc/en-us/articles/22097613001115)

**Creality Scan / CR Studio (Creality scanners)**

- Depth fusion with turntable and handheld modes. On the turntable you centre the object, click Scan, then "Append" and Scan again for each new pose. [CR-Studio 2 manual](https://manuals.plus/m/4aa7e84194e7798f0b007eaa1854d48cc5bbfb0439e177e2756a042d015b71e4)
- Alignment modes include a Texture Mode for objects "with rich surface detail but few geometric features". When a surface lacks both, users add markers. [Creality wiki: CR-Scan Ferret Pro tutorials](https://wiki.creality.com/en/3d-scanner/cr-scan-ferret-pro/tutorials)
- CrealityScan 4 adds Gaussian splatting two ways: "Native Gaussian Reconstruction" from the scanner's own RGB frames, and a Gaussian Rendering option inside AI Re-texturing that uses extra phone or camera photos. Output is .ply. It is Windows only and needs an NVIDIA RTX 2060 or better with 8 GB+ VRAM. No macOS support. [Creality wiki: Gaussian rendering (EN)](https://wiki.creality.com/en/3d-scanner/crealityscan/gaussian-rendering); [Creality wiki (ZH)](https://wiki.creality.com/zh/3d-scanner/crealityscan/gaussian-rendering); [Creality wiki: AI re-texturing](https://wiki.creality.com/en/3d-scanner/crealityscan/AI-re-texturing)
- The CrealityScan 4 Mac release notes cite a GPU-accelerated fusion algorithm, "more than 2x" faster. [CrealityScan 4.2.0 Mac notes](https://wiki.creality.com/en/software/scan-software/4x-release/4-2-0-mac)

**Shining 3D: EXScan Pro / EXStar (EinScan, Einstar)**

- Depth fusion. EinScan Pro's "Fixed scan" mode with turntable is recommended for objects under 150 mm and 5 kg. Alignment can be by turntable codes, by features, by markers, or by texture (Color Pack add-on). [University of Edinburgh: Fixed Scan Mode in EinScan Pro](https://www.ucreatestudio.is.ed.ac.uk/support_docs/scanning_fixed_scan_mode_einscan_pro); [EinScan Pro HD spec sheet](https://cdn.shopify.com/s/files/1/2104/4351/files/EinScan_PRO_HD_SpecSheet.pdf)
- EXStar v1.2 (March 2024) added "align mode combination" (features, texture and markers combined arbitrarily), Portrait Scan and Object Scan modes, and about 38% faster point-cloud generation. [Shining 3D: EXStar v1.2](https://www.shining3d.com/exstar-v1.2-take-you-to-a-more-wonderful-3d-world)

**itSeez3D (iPad plus Structure Sensor)**

- Depth (RGB-D) capture with cloud processing. Landscape orientation gives bust mode, portrait gives full body, plus object scanning. [3Dmag: itSeez3D review](https://www.3dmag.com/?p=2167) (older); [itSeez3D App Store](https://apps.apple.com/us/app/itseez3d/id888490358)
- The latest listing notes "Added iOS26+ support. Fixed some issues with Structure Sensor 3", so it is still maintained. [itSeez3D App Store](https://apps.apple.com/us/app/itseez3d/id888490358)

**Qlone (iOS, Android)**

- Photogrammetry around a printed mat, with an AR dome over the object as the progress indicator. Newer iOS builds add mat-free "AR mode" and "Photo mode". The EDU version needs the mat. [Qlone FAQ (dev.to)](https://dev.to/qlone/qlone-3d-scanner-faq-1lhj); [Qlone FAQ](https://www.qlone.pro/faq); [3Dmag: Qlone review](https://www.3dmag.com/reviews/qlone-smartphone-3d-scanning-app-ios-android-review/) (older)

**Heges (iOS)**

- Depth fusion from the TrueDepth (front) or LiDAR (rear) sensor. The developer says TrueDepth is "roughly an order of magnitude" more accurate than LiDAR and recommends the 0.5 mm precision setting. Higher precision shortens scanning range. [Heges App Store](https://apps.apple.com/us/app/id1382310112?l=en-us)

**Record3D (iOS)**

- Records RGB-D "3D video" from LiDAR or the FaceID camera rather than producing a fused model. LiDAR depth is 256 x 192 versus 640 x 480 for FaceID captures. ARKit confidence has three levels (0, 1, 2). [Record3D GitHub issue #7](https://github.com/marek-simonik/record3d/issues/7); [record3d on PyPI](https://pypi.org/project/record3d/)

**Metashape, Meshroom, 3DF Zephyr (desktop photogrammetry)**

- Metashape: depth-map-based meshing is described as the default meshing path since v1.5 (community manual, unverified). [Metashape expert manual: mesh surface types](https://photogrammetrycommunity.github.io/metashape-expert-manual/workflow/mesh/mesh-surface-types/)
- Meshroom 2025.1 ships "24 predefined node graphs" as templates. Gaussian splatting is via the mrGSplat plugin (developer preview only). It adds Segment Anything mask nodes (ImageDetectionPrompt, ImageSegmentationBox), multiview photometric stereo, and experimental LiDAR input (E57, PLY). [Digital Production: Meshroom 2025.1](https://digitalproduction.com/2025/08/20/meshroom-2025-1-templates-plugins-and-photometric-stereo/)
- 3DF Zephyr picks reconstruction by "category": General (when unsure), Aerial nadir, Vertical Structure, Laser Scan (snippet). A third-party review mentions close-range and aerial presets. [3DF Zephyr docs: 3D model generation](https://3dflow.net/zephyr-doc/en/3DModelGeneration.html); [Flypix: 3DF Zephyr review 2026](https://flypix.ai/?p=183702)

### Inferences

- The common pattern is "choose the job, the app chooses the method". Polycam's Object versus Space, Scaniverse's Speed/Area/Detail with in-app "which mode" guidance, Skanect's Scene presets and Zephyr's categories all hide the algorithm behind a subject or purpose label. MONOCLE's planned modes (webcam object, depth-camera object or room, Ciclop turntable, person) fit this pattern. Each mode can pick its method from the hardware present (laser triangulation for Ciclop, TSDF fusion for Astra, DA3 or photogrammetry for webcam) without asking.
- Turntable is treated as a capture style inside object mode, not a separate product. Creality's "Append" per pose, RealityScan's Camera Control Mode with auto-masking, and EinScan's Fixed Scan all work this way. Each turntable flow includes a way to flip the object and merge passes. This is the feature MONOCLE's Ciclop mode most needs to match.
- Splatting is now standard as an "appearance" output next to mesh in Scaniverse, KIRI, Polycam and CrealityScan. Every vendor still steers users to a mesh mode for printing, measurement or editing. A mesh-first MONOCLE is in line with the market. Splats would be an optional extra, not a default.
- Apple's iOS-only `.reduced` limit and Creality's Windows/NVIDIA-only splatting show that vendors gate heavy methods by hardware. On an M1, MONOCLE can do the same: show heavy methods only when the hardware can run them.

### Gaps

- Polycam's full current mode list and the method behind "AI Capture" could not be read (help centre returned 403). Splat processing settings in Polycam were not found.
- Reality Composer (iOS app) Object Capture specifics for 2025 to 2026 were not researched beyond the WWDC24 area-mode session.
- No current (2024 to 2026) Skanect or itSeez3D documentation beyond app listings. Skanect appears unmaintained, but that is not confirmed.
- Luma's capture processing status in December 2026 is unclear. No official Luma statement was found.
- No primary source found for Heges's full mode and settings list.

## 2. Settings exposed up front versus hidden, defaults, presets versus manual control

### Takeaway

The leading tools offer three to five named presets, labelled by purpose or detail, as the main control. Desktop tools add an "Advanced" layer and sometimes a file-based "Custom" layer. Defaults are concrete and documented where vendors care about first-time users: Apple publishes triangle and texture budgets per level, Zephyr defaults to "General", and RealityScan warns users not to touch advanced values. Hardware-scanner apps (Revo Scan) expose many numeric parameters up front, and users complain about that.

### Cited Findings

**Preset ladders, labelled by purpose**

- Polycam Object mode presets: Optimized ("best for web and game engines", includes ambient occlusion and normal maps), Full (for rendering and VFX, adds a roughness map), Raw (highest detail, no PBR maps; Polycam suggests dropping to Full if processing gets too slow) (snippet). [Polycam: Photogrammetry Processing Types](https://learn.poly.cam/hc/en-us/articles/30299027821716)
- Polycam Space mode has a "Custom" option to "manually refine specific settings", plus a Cloud option that uses high-resolution images. Admins can restrict which processing modes users see (snippet). [Polycam: Space Mode](https://learn.poly.cam/hc/en-us/articles/36655587097620); [Polycam: App Customization Settings](https://learn.poly.cam/hc/en-us/articles/46831534090900-How-to-Manage-App-Customization-Settings)
- Apple Object Capture detail levels with published budgets:
  - preview: under 25k triangles, about 5 MB, 1024 x 1024 textures
  - reduced: under 50k, about 10 MB, 2048 x 2048
  - medium: under 100k, about 30 MB, 4096 x 4096
  - full: under 250k, about 100 MB, 8192 x 8192
  - raw: under 30M triangles, up to 16 diffuse maps of 8192 x 8192, "only use this setting if you plan to export the model to a 3D software package"
  - custom: user-specified mesh and texture parameters

  Preview, reduced and medium produce diffuse, normal and AO maps. Full adds roughness and displacement (five maps). [Apple: Request.Detail](https://developer.apple.com/documentation/realitykit/photogrammetrysession/request/detail.md)

- Apple's WWDC21 guidance: preview is for quick geometry validation before heavier builds. For AR Quick Look, export both reduced and medium. [WWDC21: Create 3D models with Object Capture](https://developer.apple.com/wwdc21/10076/)
- KIRI export lets you choose low, medium, high or ultra poly counts, or a specific target face count on Pro (snippet from KIRI's workflow blog). [KIRI: photo scan game asset workflow](https://www.kiriengine.app/blog/photo-scan-game-asset-workflow)
- KIRI texture resolution: 4K on standard Photo Scan, 8K with Advanced Export. Basic allows up to 150 photos and 2 GB per scan. Quad retopology and PBR generation are Pro features. [KIRI Pricing](https://www.kiriengine.app/Pricing)
- RealityScan Mobile 1.7 replaced separate "Smooth" and "Detailed" buttons with one "Smooth Mesh" toggle, on by default. Turning it off gives a rougher, rawer surface. [RealityScan Mobile 1.7](https://dev.epicgames.com/documentation/realityscan-mobile/realityscan-mobile-1-7-release-notes)
- An older RealityScan Mobile review (about 2022 to 2023) says "there are no parameters to play with, and the processing is entirely automatic". [Fabbaloo: Hands on with RealityScan, part 2](https://www.fabbaloo.com/news/hands-on-with-realityscan-part-2)
- Scaniverse mesh simplification is on by default before texturing (average processing time down nearly 40% in the developer's tests). A setting turns it off for a denser mesh. [Scaniverse community: mesh simplification](https://community.scaniverse.com/t/mesh-simplification-in-scaniverse/70)
- Scaniverse v1.4.0 (May 2021, older) added "a 3mm (1/8 inch) reconstruction resolution at Ultra quality". [Scaniverse release notes](https://www.nianticspatial.com/capture/scaniverse-release-notes)

**Desktop progressive disclosure**

- 3DF Zephyr: dense cloud and mesh generation "can be set using categories and presets, or advanced or custom modes". Advanced exposes each phase's controls. Custom uses XML files to configure any part of the reconstruction (snippet). [3DF Zephyr docs](https://3dflow.net/zephyr-doc/en/3DModelGeneration.html)
- RealityCapture/RealityScan reconstruction: Preview, Normal and High Detail. High Detail "always uses full resolution (value 1)". Image downscale 1 = full, 2 = half per side. Several advanced values carry explicit warnings: Adaptive blending start default 0.45 ("It is not recommended to use a non-default value"), Filter radius and strength ("This setting should not be modified"), Maximal vertex count per part ("We do not recommend changing this value"). GPU acceleration is on by default. [RealityScan help: Reconstruction Settings](https://rshelp.capturingreality.com/en-US/appbasics/modelsettings.htm)
- RealityScan 2.0 shipped "new default settings to improve image alignment", especially on low-feature surfaces. [80.lv](https://80.lv/articles/realityscan-2-0-has-been-released); [RealityScan news](https://www.realityscan.com/news/realityscan-20-new-release-brings-powerful-new-features-to-a-rebranded-realitycapture)
- Metashape depth map Quality: Ultra High (1x), High (1/2), Medium (1/4), Low (1/8), Lowest (1/16 image scale). A community manual marks High as the default, Aggressive filtering as the default for point clouds, and Mild for mesh from depth maps. The page is flagged "Status: unverified". [Metashape expert manual: depth-map quality](https://photogrammetrycommunity.github.io/metashape-expert-manual/workflow/depth-maps/depth-map-quality-and-filter-modes/)
- University guides recommend Medium as the working default and Low only for quick feedback. [MIT lab note](https://cat2.mit.edu/4.562/demos/metashape/_metashape_lab_note.pdf); [University of Melbourne guide](https://ms-kb.msd.unimelb.edu.au/next-lab/3d-scanning/guides/photogrammetry/technical-guides/1.0-from-photos-to-3d-data)

**Depth-fusion scanner suites**

- Revo Scan: Point Distance is "the average distance between the adjacent points in a fused model". "Revo Scan will suggest an optimal point distance for each scan". "Small Point Distance settings generate a more detailed model." Advanced fusion has a higher minimum spacing than Standard but "will produce a more detailed model due to more advanced algorithms". Mesh Quality: higher gives a denser mesh. Hole fill is a ratio of hole diameter to model size. Texture is only available if colour was scanned. [Revopoint: Fusion, Mesh and Texture](https://support.revopoint3d.com/hc/en-us/articles/22097613001115-What-are-Fusion-Mesh-and-Texture-How-do-I-set-up-the-point-distance-and-mesh-quality)
- A Revopoint forum user reports Standard fusion goes down to 0.05 mm and Advanced bottoms out at 0.2 mm. Standard gave a "sandpaper" surface, Advanced was cleaner. Another user advises fusing at 0.08 and meshing at 6, noting "not everything set at highest or maximum settings will always produce you a maximum quality" (snippets; exact thread not confirmed). [Revopoint forum: using standard fusing](https://forum.revopoint3d.com/t/using-standard-fusing-better/35699); [Revopoint forum: losing resolution upon meshing](https://forum.revopoint3d.com/t/losing-resolution-and-data-upon-meshing-in-revoscan/24671)
- Changing mesh quality "reprocess[es] the point cloud to either add more points or remove points". [Revopoint blog: basic post-processing](https://www.revopoint3d.com/blogs/blog/quick-guide-to-basic-post-processing-in-revo-scan)
- Skanect (older) settings, grouped by stage (Prepare, Record, Reconstruct, Process, Share):
  - Prepare: Recording Feedback (None, CPU, GPU), Feedback Quality ("use the highest setting your machine handles without dropping frames"), Offline Recording (All Frames versus Key Frames), Track Loss Detection ("on for walking around an object, off for turntables"), Uplink colour gain, Reset Settings.
  - Record: Delay before start ("useful for turntables") and a 0 to 3 minute auto-stop limit.
  - Process: Watertight (four smoothing levels; more smoothing improves watertightness but loses detail), Simplify, Fill Holes (Watertight, Opened Hull for rooms, Closed Hull, with a size limit), Move and Crop to ground plane, Remove Parts (below a percentage of the largest part), Colorize (resolution, Highest Quality, Prioritize First Frame), Inpaint Colorless, Remove Colorless.

  [Structure support: Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do)

- Skanect "Watertight" is a one-click option combining smoothing, hole filling and colourisation. [3Dmag: Skanect review](https://www.3dmag.com/reviews/skanect-review/) (older)
- Artec Studio manual processing (older, AS 12 era): Sharp and Smooth Fusion both have hole-filling settings ("Watertight" for no holes, "by radius" for partially scanned objects). Set resolution from each scan's Max Error (Eva: 1.0 for most objects, 0.5 to 0.7 if Max Error is 0.4 or lower). Texture has a Preview and an Export setting, and the default 4096 texture works for most printing and rendering (snippet). [Artec support attachment: AS 12 processing guide](https://support.artec3d.com/hc/en-us/article_attachments/360006473714)
- Heges exposes a precision setting (0.5 mm recommended) and a "Texture resolution" setting with an "increased image resolution" option. [Heges App Store](https://apps.apple.com/us/app/id1382310112?l=en-us)

### Inferences

- The best-received presets are named by what the output is for (Polycam: web/game, render/VFX, raw), or carry hard budgets (Apple: triangles, MB, texture size). Bare words like "High" are less helpful. MONOCLE presets could follow suit, for example "Preview", "Web/AR", "Print", "Raw/Archive", each with a stated face count, texture size and watertight on or off.
- A three-layer disclosure (preset, then Advanced panel, then config file) is a proven desktop pattern (Zephyr, Skanect's config file, Apple's `.custom`). RealityScan's "do not change" notes on advanced fields are a cheap way to warn users off fields that rarely need touching.
- Revo Scan's "suggest an optimal point distance for each scan" is the depth-fusion version of a smart default. MONOCLE's TSDF voxel size could be auto-suggested from object bounds and sensor noise, with the number visible and overridable.
- Skanect's Track Loss Detection advice (off for turntables) and record Delay show that turntable and handheld need different tracking defaults. MONOCLE's Ciclop mode should set these for the user instead of asking.

### Gaps

- Metashape's official default Quality is only sourced from an unverified community manual. The official Agisoft manual was not read.
- No source gave Revo Scan's default Mesh Quality level or default fusion mode.
- Polycam Custom (Space) settings list and splat settings were not readable (403).
- Exact 3DF Zephyr preset names within each category (for example Fast, Default, High Details) were not confirmed.

## 3. Project save, contents and re-processing without re-capturing

### Takeaway

Reprocessing depends on keeping raw capture data, and vendors treat that as a deliberate choice with a storage cost. Scaniverse makes raw-data saving an opt-in toggle. Polycam keeps object photos but makes LiDAR raw data a Developer Mode feature that does not apply to earlier captures. Skanect distinguishes "All Frames" (reconstructable later) from "Key Frames" (colour only). Desktop tools keep a project file plus a cache of intermediate results. Meshroom's per-node, hash-keyed cache is the cleanest model for re-running only what changed.

### Cited Findings

**Mobile apps**

- Scaniverse v1.8.5 (13 May 2022, older but still the mechanism): "We've added an option to save the raw data with your scans", which "allows you to reprocess them with different settings at any time". Reprocess is via the (...) menu, then "Reprocess scan". Buffering costs about 100 MB per minute of scanning (v1.4.0). [Scaniverse release notes](https://www.nianticspatial.com/capture/scaniverse-release-notes)
- Polycam Object captures have a "Reprocess" option, and you can add more images before reprocessing. If Reprocess is greyed out, "the original raw photos are likely no longer available" (snippets). [Polycam: How to Use Object Mode](https://learn.poly.cam/photo-mode)
- Polycam: you can duplicate any capture, including its processed data, to experiment without touching the original (snippet). Floorplan captures have their own reprocess flow, and cloud reprocessing needs a connection. [Polycam: Duplicate Captures](https://learn.poly.cam/hc/en-us/articles/50544385104276-How-to-Duplicate-Captures); [Polycam: Reprocess Floorplan Captures](https://learn.poly.cam/hc/en-us/articles/46579618554772)
- Polycam raw data: you must turn on Developer Mode, which "turns on data caching of intermediate artifacts". It does not apply to earlier captures, must be exported on the capturing device, and uses more storage. The zip holds the reconstructed mesh as binary glTF plus camera and depth data (snippets). A community tool, polyform, converts it to other formats such as NeRF training layouts. [Polycam: Extract Raw Data](https://learn.poly.cam/hc/en-us/articles/38276871185044); [Polycam: Developer Mode](https://learn.poly.cam/hc/en-us/articles/34295907278996); [polyform mirror](https://www.gitlink.org.cn/dnrops/polyform)
- RealityScan Mobile 1.7 (June 2025): "Any saved project can be reprocessed with one tap". Before reprocessing you can add images or adjust the reconstruction region on the point cloud. A known issue: "Reprocess project" is disabled for legacy projects. [RealityScan Mobile 1.7](https://dev.epicgames.com/documentation/realityscan-mobile/realityscan-mobile-1-7-release-notes)
- A RealityScan Mobile project folder holds images (HEIF on iOS or JPG), thumbnails, a JSON project file, cropping-box files, point cloud and camera files, AR files, and a `model` subfolder with the model and diffuse and normal textures. Each project is named after its session ID. [RealityScan Mobile: Project Files](https://dev.epicgames.com/documentation/en-us/realityscan-mobile/RealityScan-Project-Files)
- Record3D's "Shareable/Internal format (.r3d)" keeps the RGB-D recording, including depth. People use it to train Instant-NGP and read depth from it. [Instant-NGP fork commit referencing .r3d](https://gitlab.liris.cnrs.fr/tpickles/instant-ngp-tomography/-/commit/d66ee6fc9844c6196f49ce3a07c2d4a77ab6a0af); [Record3D GitHub issue #7](https://github.com/marek-simonik/record3d/issues/7)

**Desktop photogrammetry**

- Meshroom: modifying an attribute "triggers the invalidation of all connected downstream nodes while preserving cached intermediate results". "All of the data is still stored in the cache folder under the previous hash, so no time is lost if the attribute is changed back." Each node's output lives in `MeshroomCache/<NodeType>/<uid>/`. [Meshroom README](https://github.com/alicevision/Meshroom); [Meshroom manual: Start Reconstruction](https://meshroom-manual.readthedocs.io/en/latest/feature-documentation/gui/start.html)
- Meshroom CLI: `--cache` sets a custom cache folder, `--toNode` computes a node and its dependencies, `--forceCompute` recomputes even if cached. [Meshroom manual: compute](https://meshroom-manual.readthedocs.io/en/latest/_sources/feature-documentation/cmd/compute.rst.txt); [Meshroom manual: photogrammetry CLI](https://meshroom-manual.readthedocs.io/en/latest/_sources/feature-documentation/cmd/photogrammetry.rst.txt)
- Meshroom templates (since 2023.2, 24 in 2025.1) can be saved, exported and imported. [Meshroom release notes](https://meshroom.readthedocs.io/en/latest/changes.html); [Digital Production: Meshroom 2025.1](https://digitalproduction.com/2025/08/20/meshroom-2025-1-templates-plugins-and-photometric-stereo/)
- Metashape: the project is an XML `.psx` file. "The entire project archive is stored in a .psz file." Native files "cannot be opened with other software". For archiving, DANS recommends exporting models to PLY. [DANS: Agisoft Metashape file format guidance](https://dans.knaw.nl/en/file-formats/3d/agisoft-metashape/)
- Metashape depth maps are stored in the project's `.files/<chunk>/<frame>/depth_maps/` as float32 EXR in chunk units (community manual, unverified). "Depth maps available in the chunk can be reused for the point cloud generation operation." Quality and filter mode are stored on the depth maps, so changing either means rebuilding them. [Metashape expert manual: exporting depth maps](https://photogrammetrycommunity.github.io/metashape-expert-manual/workflow/depth-maps/exporting-depth-maps-python/); [Metashape expert manual: depth-map quality](https://photogrammetrycommunity.github.io/metashape-expert-manual/workflow/depth-maps/depth-map-quality-and-filter-modes/)
- RealityCapture/RealityScan: re-running alignment moves cameras, so depth maps must be recomputed. Settings that leave alignment alone can reuse cached work. [Unreal forum: Reuse of depth maps](https://forums.unrealengine.com/t/reuse-of-depth-maps/708509)
- RealityScan desktop projects are `.rsproj` and scriptable from the command line. Example: `-load MyProject.rsproj -selectMaximalComponent -calculateNormalModel -simplify 1000000 -save MyProject.rsproj -quit`. An AI-masking command exists, and 2.1.1 can export AI-generated masks. [RealityScan: CLI commands](https://dev.epicgames.com/documentation/en-us/realityscan/all-commands); [RealityScan 2.1.1](https://dev.epicgames.com/documentation/en-us/realityscan/realityscan-2-1-1)

**Depth-fusion suites**

- Skanect: Offline Recording "All Frames" saves everything and allows reconstruction later. "Key Frames" saves only colorizing frames and prevents mesh reconstruction. Saves are `.skn` folders, and Load reopens them for more processing. "Reset" returns the mesh to its original state. External Edit round-trips a fixed-name `edit_me.ply`. [Structure support: Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do); [Skanect group: importing edited PLY](https://groups.google.com/g/skanect/c/HabwjF-eQuI)
- Artec Studio has an option to "Save project before starting algorithms", plus autosave options. New unsaved projects live in a default storage path (AS 11 to 20 docs). [Artec AS 12 settings](https://docs.artec3d.com/as/12/en/settings.html); [Artec AS 20 settings](https://docs.artec3d.com/as/20/en/settings.html); [Artec AS 11 settings](https://docs.artec3d.com/as/11/en/settings.html)
- Revo Scan creates a folder per scan with "cache" and "scan" subfolders. A user complains aborted scans leave folders with no fused output and suggests raw data stay temporary until export. Projects are reached via the "..." icon, then "Open Folder". [Revopoint forum: cache and data per scan](https://forum.revopoint3d.com/t/cache-data-saved-to-new-folder-for-each-scan-use-of-export/18951); [Revopoint support: find the project folder](https://support.revopoint3d.com/hc/en-us/articles/24404343993755)
- Revo Scan fusion, mesh and texture are separate re-runnable stages (mesh quality re-runs on the fused point cloud). A forum user says Revo Scan 5 cannot re-texture custom meshes with custom UVs, only meshes whose position was not changed and that include normals (snippet). [Revopoint blog](https://www.revopoint3d.com/blogs/blog/quick-guide-to-basic-post-processing-in-revo-scan); [Revopoint forum: Revo Scan 5.2.4 concerns](https://forum.revopoint3d.com/t/revoscan-5-2-4-872-concerns/22075)
- Creality: after scanning you click "Process", rename the project and save it, then export from File. [Creality wiki: CR-Scan Lizard manual](https://wiki.creality.com/en/3d-scanner/cr-scan-lizard/manual)

### Inferences

- A MONOCLE project needs, at minimum: raw frames (colour, plus depth for Astra, plus laser frames for Ciclop), per-frame poses or turntable angles, calibration, masks, crop box or region, the settings used for each stage, and stage outputs (TSDF or point cloud, mesh, texture). RealityScan Mobile's folder (images, JSON, crop box, cameras, model subfolder) is a close, small template.
- Stage-keyed caching like Meshroom's (outputs keyed by a hash of inputs and settings, kept when settings change) gives users cheap A/B comparisons and instant "undo" of a settings change. Metashape and RealityScan show the one hard rule: anything that changes poses invalidates everything downstream.
- Saving raw frames is a real storage cost (Scaniverse about 100 MB per minute). Vendors handle it as an explicit toggle or a "keep raw" flag. A lossy "key frames only" option (Skanect) should say clearly that it blocks re-meshing. Polycam's non-retroactive Developer Mode is a trap that users meet only after the scan.
- "Duplicate project, then reprocess" (Polycam) and "add images or adjust region, then reprocess" (RealityScan) are the two reprocess flows users already know.

### Gaps

- Artec Studio's project format (.sproj and data folder) contents were not confirmed from docs.
- Whether Revo Scan keeps all raw depth frames (re-fusion at a new point distance) versus only the fused cloud was not confirmed by a primary source. Forum and support pages imply fusion can be re-run within the project.
- Polycam raw-data folder structure (file names, depth format, confidence) could not be read in full (403).
- No source found on settings-history or version-history features in any of these tools (none appear to keep a history of runs except Meshroom's cache by hash).

## 4. Export formats, colour handling and default export settings

### Takeaway

Everyone exports OBJ, and nearly everyone exports STL, PLY and GLB/glTF. USDZ is standard on Apple-facing apps, and 3MF appears only in Shining 3D. Colour convention: OBJ, GLB, FBX and USDZ carry UV textures, PLY carries vertex colour or texture, and STL carries no colour. Mobile apps often paywall formats other than glTF. Desktop scanner suites offer export-time face count, scale and colour options.

### Cited Findings

- Polycam plans: Free exports glTF meshes only. Basic adds OBJ, FBX, DAE, USDZ, STL and PLY ("12 export formats"). Business and Enterprise add point clouds (LAS, PLY, PTS, XYZ, DXF, geo-referenced LAS) (snippet). [Polycam: What File Types Can Polycam Export?](https://learn.poly.cam/hc/en-us/articles/27756102599572); [Polycam Basic plan](https://poly.cam/pricing/basic-plan)
- Third-party comparisons also describe Polycam free as glTF-only and conflict with each other on tier names and prices. [SkyeBrowse: Polycam vs Scaniverse 2026](https://www.skyebrowse.com/news/posts/polycam-vs-scaniverse)
- Polycam's export-failure fixes: reduce scale or model size, or lower point-cloud density in export settings. Its MeshLab guide suggests "a fifty percent reduction is a safe bet" when decimating photogrammetry. [Polycam: Fixing Export Errors](https://learn.poly.cam/hc/en-us/articles/37272333717140); [Polycam blog: MeshLab cleanup](https://poly.cam/blog/how-to-clean-optimize-3d-scans-in-meshlab-polycam-export-tutorial-polycam)
- Scaniverse: meshes export to FBX, OBJ, GLB, USDZ and STL, point clouds to PLY and LAS. Splats export as PLY or SPZ (Niantic's compressed splat format). MP4 video exports are watermarked since February 2025. [Scaniverse community: export formats](https://community.scaniverse.com/t/which-formats-can-scaniverse-export-to/50); [Scaniverse App Store](https://apps.apple.com/us/app/id1541433223); [Scaniverse release notes](https://www.nianticspatial.com/capture/scaniverse-release-notes)
- Scaniverse (older) changes: LAS export georeferenced when the scan has a location (v1.3.0). GLB and FBX switched from emission to diffuse maps (v1.4.3). OBJ uses separate position and UV indices to ease retopology (v1.8.3). [Scaniverse release notes](https://www.nianticspatial.com/capture/scaniverse-release-notes)
- KIRI: Photo Scan and Featureless exports are OBJ, FBX, STL, GLB, GLTF, USDZ, PLY and XYZ. 3DGS is native PLY, and mesh conversion exports everything except STL. LiDAR Scan exports OBJ and USDZ only. [KIRI Export Formats](https://www.kiriengine.app/features/export-formats)
- KIRI 4.0 made exports unlimited for free users (previously three per week). [KIRI 4.0 release](https://www.kiriengine.app/blog/kiri-engine-4.0-release). An older SourceForge listing still says three per week. [SourceForge: KIRI vs Scaniverse](https://www.sourceforge.net/software/compare/KIRI-Engine-vs-Scaniverse)
- RealityScan Mobile 1.5 (June 2024) saves models on the phone: OBJ on iOS, GLB on Android. Other formats (FBX, USDZ, GLB/glTF) go through Sketchfab. [RealityScan Mobile 1.5](https://dev.epicgames.com/documentation/realityscan-mobile/realityscan-1-5-version); [CG Channel: RealityScan 1.5](https://www.cgchannel.com/2024/06/realityscan-1-5-saves-3d-models-directly-to-your-phone/)
- Apple Object Capture writes USDZ, or OBJ into a folder, or returns an in-memory entity. [WWDC21: Create 3D models with Object Capture](https://developer.apple.com/wwdc21/10076/)
- Skanect (older) exports PLY, OBJ, STL and VRML, with export options for colouring model, face count, scale and colour space. Colour is per-vertex or a generated UV texture map. Skanect support recommends about 20k faces for OBJ (forum). A user reports MeshLab did not display Skanect PLY vertex colour. [Structure support: Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do); [3Dmag: Skanect review](https://www.3dmag.com/reviews/skanect-review/); [Skanect group: resolution and export](https://groups.google.com/g/skanect/c/uk_XAfh-6bE); [Skanect group: scaling exports with colour](https://groups.google.com/g/skanect/c/Jv0IeeITbK0)
- EinStar/EXStar, stated per format: "ASC is no texture, optimized point-cloud; STL is no texture, data type is mesh; PLY include texture; 3MF include texture; OBJ include texture but separated with a separate texture image and material file." [Einstar support FAQ](https://support.einstar.com/support/solutions/articles/60000784107-faq-about-einstar)
- EinScan Pro (EXScan Pro, older) exports OBJ, STL, ASC, PLY, P3 and 3MF, and offers watertight model saving "for 3D printing". [EinScan Pro HD spec sheet](https://cdn.shopify.com/s/files/1/2104/4351/files/EinScan_PRO_HD_SpecSheet.pdf)
- Creality scanner software exports OBJ, STL and PLY. CrealityScan's Gaussian models export as .ply. [Creality wiki: Lizard manual](https://wiki.creality.com/en/3d-scanner/cr-scan-lizard/manual); [Creality wiki: Gaussian rendering](https://wiki.creality.com/en/3d-scanner/crealityscan/gaussian-rendering)
- Heges: PLY, OBJ and USDZ carry colour. STL and GLB export without colour (per its App Store description). Files are shared over a built-in Wi-Fi server. [Heges App Store](https://apps.apple.com/us/app/id1382310112?l=en-us)
- Record3D exports FBX, glTF, a sequence of PLY files, OBJ, Alembic and RGBD MP4. The developer notes there is no standard format for 3D video. [Record3D App Store](https://apps.apple.com/us/app/id1477716895?l=en-us)
- Qlone exports OBJ, STL, FBX, GLB, USDZ (iOS), PLY and X3D, plus an HTML embed and MP4/GIF. An older review says exports needed purchased credits. [Qlone FAQ (dev.to)](https://dev.to/qlone/qlone-3d-scanner-faq-1lhj); [3Dmag: Qlone review](https://www.3dmag.com/reviews/qlone-smartphone-3d-scanning-app-ios-android-review/)
- itSeez3D exports PLY, OBJ or WRL by email, or uploads to Sketchfab. Model export is an in-app purchase (USD 6.99 in the US store). [itSeez3D App Store](https://apps.apple.com/us/app/itseez3d/id888490358)
- Artec Studio's default texture size is 4096 (older AS 12 guide). AS 20 adds export into PolyWorks Inspector workflows (December 2025 build). [Artec support attachment](https://support.artec3d.com/hc/en-us/article_attachments/360006473714); [Artec AS 20 release notes](https://support.artec3d.com/hc/en-us/articles/28014158748050-Artec-Studio-20-Release-Notes)
- Metashape archival advice: export models to PLY for reuse because native project files are proprietary. [DANS](https://dans.knaw.nl/en/file-formats/3d/agisoft-metashape/)

### Inferences

- The minimum set MONOCLE should match: STL (geometry, print), 3MF (print with colour, rare but valued by Shining 3D users and relevant to the owner's printing workflow), PLY (vertex colour, also for point clouds and splats), OBJ+MTL+PNG (textured, widest compatibility), GLB (textured, single file, web) and optionally USDZ (Apple AR Quick Look). FBX is common but low value for a scanning hobbyist tool.
- Users get confused when a format drops colour without warning (Heges' GLB without colour, Skanect PLY vertex colour not showing in MeshLab). The export dialog should say per format whether colour travels as a texture, as vertex colour, or not at all, as the EinStar FAQ does.
- Export-time options that recur: face count or decimation target, texture size, scale and units, watertight on or off, and crop. These belong in the export dialog, not the processing presets. Then one processed mesh can feed several exports.
- Paywalled or credit-gated exports draw complaints across the mobile segment (Polycam free tier glTF only, earlier KIRI limits, Qlone credits, itSeez3D fee). Free, ungated export is a real differentiator for a local desktop app.

### Gaps

- Default export settings (default face count, default texture size) were rarely documented. Only Apple (per detail level), Artec (4096 texture) and Skanect (about 20k OBJ faces, forum) gave numbers.
- Whether Polycam GLB/glTF exports carry vertex colour for LiDAR meshes versus textures was not confirmed.
- Revo Scan's export list and colour handling per format were not retrieved.

## 5. Capture guidance UX

### Takeaway

The strongest guidance is spatial and live. RealityScan shows a live quality point cloud with red/green coverage and photo positions. KIRI 4.0 shows each captured photo as a camera icon in AR. Qlone wraps the object in a dome that fills in. Depth-fusion tools show the fused model growing in real time and use explicit tracking-loss handling. Turntable support shows up as interval timers, record delays, flip-and-append flows and auto-masking.

### Cited Findings

- RealityScan Mobile 1.8 (November 2025): "AR Guidance: Uses Augmented Reality to display a live quality point cloud over your subject, along with real-time visualization of your captured photo positions". It also adds focus peaking and a capture interval timer for turntable or tripod setups. [RealityScan Mobile 1.8](https://dev.epicgames.com/documentation/realityscan-mobile/realityscan-mobile-1-8); [Digital Production: RealityScan Mobile 1.8](https://digitalproduction.com/2025/11/21/realityscan-mobile-1-8-with-tools-for-on-the-go-scanning/)
- RealityScan step-by-step guide: auto-capture is on by default. Low-coverage areas show red during capture. In Review, green areas have enough coverage and red or orange need more photos. [RealityScan Mobile: Step by Step Guide](https://dev.epicgames.com/documentation/realityscan-mobile/realityscan-step-by-step-guide)
- RealityScan Mobile 1.7: with masking on in Camera Control Mode, users can preview the mask per image to find shots to retake. The gallery numbers images and sorts newest first. [RealityScan Mobile 1.7](https://dev.epicgames.com/documentation/realityscan-mobile/realityscan-mobile-1-7-release-notes)
- RealityScan desktop 2.0: Quality Analysis shows heatmaps of "sampling coverage over scanned objects, helping users identify weakly covered areas before proceeding to meshing or texturing". [80.lv](https://80.lv/articles/realityscan-2-0-has-been-released); [RealityScan news](https://www.realityscan.com/news/realityscan-20-new-release-brings-powerful-new-features-to-a-rebranded-realitycapture)
- KIRI 4.0 AR Mode shows each captured photo as a 3D camera icon in space so users can track coverage. [KIRI 4.0 release](https://www.kiriengine.app/blog/kiri-engine-4.0-release)
- Qlone's AR dome over the object "is the progress indicator of the capture process". [3Dmag: Qlone review](https://www.3dmag.com/reviews/qlone-smartphone-3d-scanning-app-ios-android-review/); [80.lv: Qlone](https://80.lv/articles/qlone-a-user-friendly-3d-scanning-app-for-ios-android)
- Apple area mode recommends hiding the object reticle so the mode change is clear. Object mode starts with object detection (bounding box) before capture. [WWDC24 session 10107](https://developer.apple.com/videos/play/wwdc2024/10107/)
- Scaniverse (older): "To get the best resolution when scanning objects, decrease the LiDAR range" (v1.4.0). Autofocus during scanning for sharper close-up textures (v1.3.2). "Improved scanning tips" (December 2024). [Scaniverse release notes](https://www.nianticspatial.com/capture/scaniverse-release-notes)
- Polycam advice: restrict depth range to exclude background from object captures, and turn on Object Masking before processing if the object is moved (snippet). [Polycam: How to Use Object Mode](https://learn.poly.cam/photo-mode)
- Skanect: a live fusion preview with Recording Feedback quality tied to frame rate ("drop to medium or low if below 10 fps"), Track Loss Detection, a record Delay for turntables and an auto-stop timer. [Structure support: Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do)
- Artec Studio 20 adds "Real-time Fusion" for Spider II for "detailed live previews for reliable data capture". [Artec AS 20 release](https://support.artec3d.com/hc/en-us/articles/28402042313490-7th-August-Artec-Studio-20-is-released); [Develop3D: AS 20](https://develop3d.com/3d-scanning/all-new-artec-studio-20-brings-automation-to-3d-scanning/)
- CrealityScan 4 launch features include "3D animated guided calibration" and full-screen scanning. On turntables, the turntable indicator turns red when a pass ends, and the user re-poses and appends. [Creality: CrealityScan 4](https://store.creality.com/uk/blogs/news/creality-scan-4-3d-scanning-software); [CR-Studio 2 manual](https://manuals.plus/m/4aa7e84194e7798f0b007eaa1854d48cc5bbfb0439e177e2756a042d015b71e4)
- KIRI Featureless mode scripts the capture as three orbits (top, middle, bottom) at steady pace. [80.lv: KIRI Featureless Object Mode](https://80.lv/articles/kiri-engine-introduces-featureless-object-mode/)

### Inferences

- For a desktop webcam or depth camera app without AR, the closest equivalents are: a live fused-model or point-cloud preview coloured by observation count or confidence (RealityScan's red/green), a ring or dome of captured view directions around the object (KIRI camera icons, Qlone dome), and a per-frame quality strip (blur or focus, tracking state, mask preview) like RealityScan's gallery.
- Turntable flows across vendors share four elements: a pre-roll delay, a fixed interval or step count, auto-masking of the turntable and background, and an explicit "flip and append" second pass. MONOCLE's Ciclop mode should show all four.
- Scripted capture (KIRI's three orbits) is a cheap, high-value guide for handheld webcam capture where no live reconstruction is available.

### Gaps

- No source detailed Polycam's or Scaniverse's in-capture coverage visualisation for 2025 to 2026.
- No source on how Revo Scan presents live tracking-quality or distance indicators (it has a distance bar on hardware, but this was not confirmed in docs).

## 6. What users praise and complain about (defaults, reprocessing, exports)

### Takeaway

Complaints cluster on four things: too many raw parameters without sensible defaults (Revo Scan), forced step-by-step flows and hidden project locations, default changes that silently degrade results (RealityScan 2.0 alignment), and paywalled or credit-gated exports (mobile apps). Praise goes to one-tap automation and reprocessing (RealityScan Mobile, KIRI 4.0 speed and unlimited exports) and to apps that keep the user's data accessible. Reddit threads themselves could not be retrieved, so this section leans on vendor forums.

### Cited Findings

- Revopoint forum, July to August 2026, "The software needs to be radically improved": "I have to set tens of options. Many of them have no good defaults". A user asks "Why on earth can there not be the simplest of settings for DEFAULT Project Folder?". Projects sit in a deeply nested AppData path with a random folder name. The app "INSISTS you carry out" steps before you can leave a page. The interface is "clunky" and "rank ameteur level" (sic). The user wants the software to do the work instead of making them babysit each step, and says tracking is lost when "anybody so much as sneezes in the next room". Users agree the hardware is good and the software is the weak point. No staff replies. [Revopoint forum thread](https://forum.revopoint3d.com/t/the-software-needs-to-be-radically-improved/43468)
- A Revopoint user wants raw data and cache to be temporary until the user exports, because aborted scans leave orphaned folders. [Revopoint forum: cache and data per scan](https://forum.revopoint3d.com/t/cache-data-saved-to-new-folder-for-each-scan-use-of-export/18951)
- RealityScan 2.0: a forum thread reports mesh quality degradation after updating. The suggested workaround is to set Feature detection quality back to Normal (the old default) and realign. [Unreal forum: Mesh quality degradation after RealityScan 2.0](https://forums.unrealengine.com/t/mesh-quality-degradation-after-update-to-realityscan-2-0/2626085)
- RealityScan 2.0 users also reported a save error ("error during saving to an inaccessible location") and camera-database regressions for some cameras. [Unreal forum: 2.0 release thread](https://forums.unrealengine.com/t/tutorial-realityscan-2-0-release-notes/2562271)
- RealityScan 2.0 AI masking lets users adjust masks in-app without "roundtrip through external editors". Epic recommends GPUs with at least 10 GB VRAM for masking acceleration. [RealityScan news: 2.0](https://www.realityscan.com/news/realityscan-20-new-release-brings-powerful-new-features-to-a-rebranded-realitycapture)
- Creality Raptor Pro review: CrealityScan "eats up a ton of RAM, so a desktop PC is the practical choice". The face-scanning mode "worked fairly well". [Hackster: Creality Raptor Pro review](https://www.hackster.io/news/the-maker-s-toolbox-creality-raptor-pro-3d-scanner-review-b3dfd160afa9)
- Revo Scan forum users report that maximum settings do not give the best result and that defaults need manual tuning (fuse 0.08, mesh 6) (snippet). [Revopoint forum: losing resolution upon meshing](https://forum.revopoint3d.com/t/losing-resolution-and-data-upon-meshing-in-revoscan/24671)
- itSeez3D App Store reviews call the export fee excessive and report that the app "can't scan objects without complaining" (anecdotal). [itSeez3D App Store](https://apps.apple.com/us/app/itseez3d/id888490358)
- Polycam: an App Store reviewer reports paying for Pro while FBX export did not work (snippet). Third-party reviewers frame Polycam as "a fast 3D scanner that hits a ceiling quickly". [Polycam App Store](https://apps.apple.com/lc/app/id1532482376?l=en-gb); [SkyeBrowse: Polycam review](https://www.skyebrowse.com/news/posts/polycam-review.md)
- KIRI 4.0 removed the free export cap and cut processing time, which coverage framed as a major change for free users. [All3DP: KIRI 4.0 unlimited exports](https://all3dp.com/4/kiri-engines-free-4-0-update-gives-you-unlimited-photogrammetry-exports/); [KIRI 4.0 release](https://www.kiriengine.app/blog/kiri-engine-4.0-release)
- An older RealityScan Mobile review noted no processing parameters at all, fully automatic. That is easy for beginners but leaves no recourse. Epic later added one-tap reprocess with added images and region edits (1.7). [Fabbaloo](https://www.fabbaloo.com/news/hands-on-with-realityscan-part-2); [RealityScan Mobile 1.7](https://dev.epicgames.com/documentation/realityscan-mobile/realityscan-mobile-1-7-release-notes)
- Apple developers report PhotogrammetrySession errors (4011/4012) on macOS when reconstructing area-mode captures from the iOS sample app, with no resolution found. [Apple Developer Forums: Object Capture tag](https://developer.apple.com/forums/tags/object-capture)

### Inferences

- Users ask for a default for everything, including where projects are stored. MONOCLE should have a visible, user-chosen project library folder, defaulting to somewhere human-readable such as ~/Documents/MONOCLE. It should never use an opaque app-data path.
- Users praise wizards and Autopilot only when they can leave them. Revo Scan's forced step flow is resented. MONOCLE's guided flow should let users jump straight to export or back to capture at any point.
- When defaults change between versions, users notice regressions (RealityScan 2.0). Storing the settings used inside each project, and reprocessing old projects with their stored settings unless the user opts in, avoids silent changes.
- No paywall applies to MONOCLE, but the lesson is to keep raw data and every export format available with no hidden mode (Polycam Developer Mode) needed.

### Gaps

- Reddit r/3Dscanning and r/photogrammetry threads were not retrievable through search (site-restricted queries returned vendor pages instead). User sentiment here comes from vendor forums, App Store reviews and press, so it may over-represent hardware-scanner owners and under-represent phone-app users.
- No user-sentiment sources found for Meshroom, 3DF Zephyr, Heges, Qlone or Record3D defaults and exports in 2024 to 2026.
- No 2025 to 2026 user discussion of Skanect, consistent with it being a legacy product.
