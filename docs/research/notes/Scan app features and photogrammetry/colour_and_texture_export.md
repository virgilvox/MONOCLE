# Colour and texture export for a 3D scanning app, and texture baking from posed views

Scope: how MONOCLE should carry colour in each export format, which programs read what, what multi-colour printing needs, how to bake a texture atlas from posed camera frames on an M1 Mac (macOS 12, Python 3.12), how commercial scanners export, and whether Gaussian splat export is worth adding. Current as of 2026-12-12.

Local context checked in the repo: `sidecar/monocle_sidecar/outputs/` writes STL, PLY, OBJ (per-vertex `v x y z r g b`), GLB (per-vertex COLOR_0, converted sRGB to linear and stored as unsigned bytes in `export_glb.py`), 3MF (per-vertex colour group through lib3mf in `export_3mf.py`) and USDZ (`primvars:displayColor`, vertex interpolation, in `export_usdz.py`). No format carries UVs or a texture today.

Local measurements in this note were run in a throwaway venv in the session scratchpad on an Apple M1 (8 cores), macOS 12.7.4, Python 3.12.8. The sidecar environment was not touched. Test meshes: `MONOCLE-test-data/results/tum-teddy-gpu-groundtruth.ply` (635,786 faces, no colour, decimated to 100k) and `MONOCLE-test-data/results/dino-app-turntable/scan.ply` (121,397 faces with vertex colour).

## 1. Which export formats carry colour and how, and which programs read which

### Takeaway

Only glTF/GLB, OBJ+MTL, USDZ and 3MF carry a UV-mapped texture in a standard way; PLY carries vertex colour well; OBJ vertex colour is an unofficial extension; STL has no standard colour. The two pitfalls that bite MONOCLE today are that Apple's RealityKit and AR Quick Look ignore USD `displayColor`, so the current USDZ shows no colour on iPhone, and that glTF COLOR_0 must be linear, which at 8 bits throws away dark shades. A baked sRGB texture fixes both.

### Cited Findings

**glTF 2.0 / GLB**

- The COLOR_n vertex attribute may be VEC3 or VEC4 with float32, unorm8 or unorm16 components, described as "RGB or RGBA vertex color" ([glTF 2.0 spec source](https://raw.githubusercontent.com/KhronosGroup/glTF/main/specification/2.0/Specification.adoc)).
- In the metallic-roughness section, the spec says vertex colours under COLOR_0 "are encoded with the linear transfer function" and are "used as an extra multiplier for the base color value"; base colour textures must "be encoded with the piecewise sRGB opto-electronic transfer function" ([glTF 2.0 spec source](https://raw.githubusercontent.com/KhronosGroup/glTF/main/specification/2.0/Specification.adoc); rendered at [Khronos registry](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)).
- Core glTF "supports only image resources stored in PNG and JPEG image formats"; other formats need an extension ([glTF 2.0 spec source](https://raw.githubusercontent.com/KhronosGroup/glTF/main/specification/2.0/Specification.adoc)).
- glTF-Transform ships a `vertexColorSpace` function because files often store COLOR_0 in sRGB by mistake; its source says glTF requires vertex colours "in Linear Rec. 709 D65 color space" ([gltf-transform vertex-color-space.ts](https://unpkg.com/@gltf-transform/functions@4.4.0/src/vertex-color-space.ts)).
- Local check: converting all 256 sRGB byte values to linear and rounding to unorm8 (what `export_glb.py` does) keeps only 183 distinct levels. sRGB codes 0 to 63 collapse to 14 linear levels, with up to 6 sRGB codes of error on the way back. unorm16 keeps all 256. (Computed in the scratchpad with the sRGB formula used by `srgb_to_linear_u8`.)
- Blender's glTF exporter changed in 4.1 to export vertex colour only when it is wired into the material node tree, because glTF treats COLOR_0 as a base colour multiplier; Blender 4.2 added an option to export it anyway ([Blender issue #123925](https://projects.blender.org/blender/blender/issues/123925); [Blender 4.2 I/O notes](https://developer.blender.org/docs/release_notes/4.2/pipeline_assets_io/)).
- three.js GLTFLoader maps COLOR_0 to the `color` attribute, sets `material.vertexColors = true` when present, and loads `baseColorTexture` as `SRGBColorSpace` (r187 source, lines 2338, 3639, 849: [GLTFLoader.js](https://github.com/mrdoob/three.js/blob/dev/examples/jsm/loaders/GLTFLoader.js)).
- Unity glTFast lists vertex colours as supported on import and export, and in material import for URP, HDRP and Built-In; it also imports Draco, meshopt, KTX2/Basis and KHR_materials_unlit ([glTFast 6.8 features](https://docs.unity3d.com/Packages/com.unity.cloud.gltfast@6.8/manual/features.html)).
- Unreal shows vertex colour only through a Vertex Color expression in the material ([Epic: vertex color material](https://dev.epicgames.com/documentation/unreal-engine/setting-up-a-vertex-color-material-for-mesh-painting-in-unreal-engine)). A forum thread from the 5.0 era says the glTF importer lacked vertex colour then and suggests a Power 2.2 node for faded colours ([Unreal forum](https://forums.unrealengine.com/t/are-there-issues-with-importing-vertex-color-from-blender/283092/8)).

**Wavefront OBJ**

- OBJ has no official vertex colour. Blender 3.3's C++ importer reads both the `xyzrgb` and `#MRGB` vertex colour forms and its exporter can optionally write `xyzrgb` ([Blender 3.3 I/O notes](https://developer.blender.org/docs/release_notes/3.3/pipeline_assets_io/)). A 4.0.2 bug report shows colours misaligning when a file references only part of the vertex table or uses `o` groups ([Blender issue #117367](https://projects.blender.org/blender/blender/issues/117367)).
- Textured OBJ needs the `.mtl` file and the image next to it; Sketchfab says OBJ "should almost always come with an MTL" and both must be uploaded together with the textures ([Sketchfab supported formats](https://help.sketchfab.com/en/articles/16152567-supported-3d-file-formats), via search summary).
- three.js OBJLoader reads vertex colours as sRGB and enables `vertexColors` on the material ([OBJLoader.js](https://github.com/mrdoob/three.js/blob/dev/examples/jsm/loaders/OBJLoader.js), lines 593 to 868).

**PLY**

- Blender's built-in PLY importer and exporter have a vertex colour mode of None, sRGB or Linear, defaulting to sRGB ([Blender IO_ply.hh](https://github.com/blender/blender/blob/main/source/blender/io/ply/IO_ply.hh)).
- three.js PLYLoader reads vertex colours and converts them from sRGB ([PLYLoader.js](https://github.com/mrdoob/three.js/blob/dev/examples/jsm/loaders/PLYLoader.js)).
- Polycam recommends PLY for moving a colourised mesh or point cloud into open-source tools ([Polycam format comparison](https://poly.cam/blog/3d-model-file-formats-for-scanning-obj-fbx-glbgltf-usdz-stl-compared), via search summary). Revopoint's guidance is the same: OBJ for image textures, PLY for per-vertex RGB without textures ([Revopoint forum](https://forum.revopoint3d.com/t/uvs-textures-import-to-blender/20571/5), via search summary).

**STL**

- Standard STL carries no colour. VisCAM/SolidView and Materialise Magics each reuse the 2-byte attribute field for 15-bit colour, but with reversed channel order and a different meaning for bit 15, and "a generic STL file reader cannot automatically distinguish between them" ([Wikipedia: STL](<https://en.wikipedia.org/wiki/STL_(file_format)>)).

**3MF**

- Materials and Properties Extension 1.2.1 defines `colorgroup`, `texture2d` (content type image/png or image/jpeg only), `texture2dgroup` with `tex2coord`, `compositematerials` and `multiproperties`. Colour is sRGB; "an sRGB triplet can be assigned to each vertex of a triangle" through the core p1/p2/p3 attributes; vertex and texture interpolation is done in sRGB while multi-property blending is done in linear RGB ([3MF Materials Extension](https://github.com/3MFConsortium/spec_materials/blob/master/3MF%20Materials%20Extension.md)).
- Bambu Studio and OrcaSlicer store their own colour painting as a per-triangle `paint_color` attribute holding encoded subdivision data, not RGB: `4` means filament 1, `8` filament 2, `0C` filament 3, and the filament list lives in `Metadata/project_settings.config` ([What's inside a Bambu/Orca 3MF](https://dev.to/joyfunc/whats-actually-inside-a-bambuorca-3mf-24p0)). Bambu's 3MF reader also defines `m:colorgroup`, `basematerials` and `texture2d` handling, and Orca's carries the same colour group tag ([BambuStudio bbs_3mf.cpp](https://github.com/bambulab/BambuStudio/blob/master/src/libslic3r/Format/bbs_3mf.cpp); [OrcaSlicer bbs_3mf.cpp](https://github.com/OrcaSlicer/OrcaSlicer/blob/main/src/libslic3r/Format/bbs_3mf.cpp)).

**USD / USDZ**

- A usdz package is "a zero compression, unencrypted zip archive", each file's data starts at a multiple of 64 bytes, the first file must be a USD layer, and allowed images are png, jpeg, exr and avif (AVIF added in spec 1.3) ([OpenUSD usdz spec](https://openusd.org/release/spec_usdz.html)).
- Apple: USDZ may only include JPEG, PNG, EXR and AVIF textures; base colour textures should be sRGB; all Apple renderers use the UsdPreviewSurface metallic workflow. In macOS 26, Quick Look renders USDZ with RealityKit and USD/USDA/USDC with Storm; from macOS 27 Preview and Quick Look default to RealityKit for all USD and offer Storm as an alternative ([Apple: Creating USD files for Apple devices](https://developer.apple.com/documentation/usd/creating-usd-files-for-apple-devices)).
- On Apple's developer forums, a reply says displayColor and vertex colours are not supported in RealityKit or AR Quick Look, and prims with displayColor showed pink in AR Quick Look in 2021 ([Apple forum 691674](https://developer.apple.com/forums/thread/691674), via search summary). In June 2024 a USDZ with vertex colours displayed on visionOS and in macOS Preview but showed no colour on iPhone and in the Finder icon; Apple's only reply was to package with Reality Composer Pro or `usdzip` ([Apple forum 757087](https://developer.apple.com/forums/thread/757087)).
- Polycam says vertex colour is not supported for USDZ in AR Quick Look and that its USDZ export bakes texture maps for this reason ([Polycam format comparison](https://poly.cam/blog/3d-model-file-formats-for-scanning-obj-fbx-glbgltf-usdz-stl-compared), via search summary).
- three.js USDZExporter writes `primvars:displayColor` ([USDZExporter.js](https://github.com/mrdoob/three.js/blob/dev/examples/jsm/exporters/USDZExporter.js), line 830); a three.js maintainer noted patched vertex colour output still did not show correctly in macOS Preview ([three.js forum](https://discourse.threejs.org/t/issue-with-exporting-colored-mesh-to-usdz-format-on-r3f/62942), via search summary).

**Viewers**

- macOS Preview's current guide lists USDZ, USD/USDA/USDC, PLY (including Gaussian splats, which "display only in OpenUSD Storm"), STL, Alembic (Ogawa only), glTF/GLB, OBJ, MaterialX and OpenVDB. The page does not state a macOS version and does not mention vertex colour ([Apple: 3D formats in Preview](https://support.apple.com/guide/preview/prvwenxw4tm2/mac)).
- Microsoft deprecated 3D Viewer in February 2026 and removed it from the Microsoft Store on 1 July 2026; existing installs keep working, and Microsoft points users to the web-based Babylon.js Sandbox ([Windows Central](https://www.windowscentral.com/microsoft/windows/microsoft-deprecates-3d-viewer-app); [Microsoft deprecated features](https://learn.microsoft.com/windows/whats-new/deprecated-features-resources)). Sources disagree on 1 versus 2 July ([Windows Report](https://windowsreport.com/microsoft-officially-deprecates-3d-viewer-app-cut-off-date-set-for-july-2/)).
- Sketchfab keeps vertex colours "if you use a format which supports them", says OBJ can carry them in some applications, mixes vertex colour with textures, and has a vertex colour toggle in its 3D settings; textures are JPEG, PNG, TGA ([Sketchfab help](https://help.sketchfab.com/en/articles/16152646), [Sketchfab exporters guidance](https://sketchfab.com/developers/guidelines), via search summary).

### Inferences

- Summary of what each target reads, from the findings above (V = vertex colour, T = texture, "?" = not confirmed):

| Program                    | GLB/glTF                     | OBJ                         | PLY   | USDZ                                 | 3MF                                                      | STL      |
| -------------------------- | ---------------------------- | --------------------------- | ----- | ------------------------------------ | -------------------------------------------------------- | -------- |
| Blender                    | V, T                         | V (3.3+), T                 | V     | T (V ?)                              | add-on only                                              | none     |
| macOS Preview / Quick Look | opens (V ?)                  | opens                       | opens | T; V shown in Preview, not on iPhone | ?                                                        | geometry |
| Windows 3D Viewer          | removed from Store July 2026 |                             |       |                                      |                                                          |          |
| Sketchfab                  | V, T                         | V in some files, T with MTL | V     | ?                                    | ?                                                        | geometry |
| Unity (glTFast)            | V, T                         | ?                           | ?     | ?                                    | ?                                                        | ?        |
| Unreal                     | T; V needs a material node   | ?                           | ?     | ?                                    | ?                                                        | ?        |
| three.js                   | V, T                         | V, T                        | V     | exporter only                        | ?                                                        | geometry |
| Bambu Studio               | T (2.7+)                     | V, MTL (1.9.1+), T (2.7+)   | ?     | ?                                    | V and face colour (2.5+); texture 3MF read as faces only | geometry |
| OrcaSlicer                 | T, V (2.5+)                  | V, MTL, T (2.5+)            | ?     | ?                                    | own paint data                                           | geometry |
| PrusaSlicer / Cura         | geometry                     | geometry                    | ?     | ?                                    | own paint only (Prusa) / none (Cura)                     | geometry |

- MONOCLE's USDZ is the most visibly broken output: on an iPhone or in AR Quick Look the per-vertex `displayColor` will not show. The cheapest fix that needs no new capture work is to bake the existing vertex colours into a texture and write a UsdPreviewSurface with `diffuseColor` from a UsdUVTexture and an `st` primvar (see section 3 for an 8 s bake on M1).
- For GLB, either store COLOR_0 as unorm16 or float (to stop dark banding) or, better, write a baseColorTexture in sRGB and drop COLOR_0. A textured GLB is also what Bambu Studio 2.7+ and OrcaSlicer 2.5+ want (section 2), so one file serves viewing and printing.
- Keep PLY with vertex colour as the "raw" output, keep OBJ vertex colour for older slicers and MeshLab, and add an OBJ+MTL+PNG variant when a texture exists. STL stays colourless; the non-standard attribute-byte schemes are incompatible with each other and not worth writing.

### Gaps

- No primary Apple document states which macOS 12 component renders USDZ in Quick Look or whether macOS 12 Preview honours displayColor; the June 2024 forum report concerns newer systems.
- Blender's glTF importer handling of COLOR_0 (whether it wires it into the material) could not be read: docs.blender.org returned 403.
- I found no current Unreal documentation for a vertex colour option in the glTF Interchange importer, and nothing on Unity importing OBJ or PLY vertex colour.
- Sketchfab's handling of USDZ and 3MF colour was not confirmed.

## 2. What multi-colour 3D printing workflows need from a coloured scan

### Takeaway

As of December 2026 the Bambu and Orca slicers can take a textured GLB/glTF/OBJ, or a vertex-coloured OBJ or 3MF, and quantize its colours to the loaded filaments themselves, so MONOCLE does not need to do filament reduction. PrusaSlicer and Cura do not import colour from scans at all, so for Prusa MMU users the app would need to write PrusaSlicer's own per-triangle paint data or ship per-colour parts.

### Cited Findings

- Bambu Studio 1.9.1 (2024-04-25) added colour import from OBJ vertex colours and from MTL files, noting the mesh must be free of non-manifold edges and that "the PNG color function is currently under development" ([Bambu Studio v01.09.01.58 release](https://github.com/bambulab/BambuStudio/releases/tag/v01.09.01.58)).
- Bambu Studio 2.0 (2025-03-25) let the OBJ import window take up to 32 colours and added a gamma correction option for OBJ imports, off by default ([Bambu Studio v02.00.00.95 release](https://github.com/bambulab/BambuStudio/releases/tag/v02.00.00.95)).
- Bambu Studio 2.5 (2026-01-27) added import of standard 3MF colour: "only face color and vertex color data are supported. For texture-colored 3MF files, only face data will be imported." The same release warns that colour attributes are lost after its Loop subdivision ([Bambu Studio v02.05.00.65 release](https://github.com/bambulab/BambuStudio/releases/tag/v02.05.00.65)).
- Bambu Studio 2.7 (2026-05-14) added Texture-to-Color Painting for OBJ, glTF and GLB textured models, with these limits: single-textured models recommended, one model at a time, Draco-compressed glTF/GLB not supported, limited mesh auto-repair, and possible import errors on macOS and Linux from a third-party library ([Bambu Studio v02.07.00.55 release](https://github.com/bambulab/BambuStudio/releases/tag/v02.07.00.55)). 2.7.1 fixed UV mapping for multi-texture atlases and added a mesh error check and repair step on textured import ([v02.07.01.57](https://github.com/bambulab/BambuStudio/releases/tag/v02.07.01.57)).
- Bambu Studio 2.8.1 (2026-07-14) added automatic Decompose Color for textured models, matching the filament library and mixing CMYW or RYBW combinations of Bambu PLA Basic ([v02.08.01.55](https://github.com/bambulab/BambuStudio/releases/tag/v02.08.01.55)); 2.8.4 beta switched the preview of the source model from texture rendering to "high-precision facet color rendering" so it matches the print ([v02.08.04.57](https://github.com/bambulab/BambuStudio/releases/tag/v02.08.04.57)); 2.9.1 (2026-11-03) made texture import a two-step flow and sped up colour quantization ([v02.09.01.70](https://github.com/bambulab/BambuStudio/releases/tag/v02.09.01.70)).
- OrcaSlicer 2.5 (alpha 2026-10-16, final 2026-11-07) imports glTF, GLB and FBX; when a model carries a texture, vertex colours or OBJ material colours, an Import Model dialog "reduces them to the Color Count you pick, smooths them, and maps each one to a filament", with one-click CMYW/RYBW auto-mix; this replaced the old OBJ colour dialog ([OrcaSlicer v2.5.0-alpha release](https://github.com/OrcaSlicer/OrcaSlicer/releases/tag/v2.5.0-alpha)). The beta fixed JPEG-textured GLB and OBJ losing their textures ([v2.5.0-beta](https://github.com/OrcaSlicer/OrcaSlicer/releases/tag/v2.5.0-beta)).
- Users report Bambu loading a coloured OBJ as single colour when the colour lived only in MTL plus texture, and that baking the texture to vertex colours in Blender made it work ([Bambu forum](https://forum.bambulab.com/t/cant-import-colored-obj-in-bambu-studio/231257), via search summary).
- Creality Print has an OBJ colour mapping window that detects model colours and maps them to loaded filaments ([Creality wiki](https://wiki.creality.com/en/software/6-0/obj), via search summary).
- PrusaSlicer release notes through 3.0.0-alpha15 (2026-11-24) contain no colour import from OBJ, glTF or 3MF colour groups (grep of all 191 GitHub releases; [PrusaSlicer releases](https://github.com/prusa3d/PrusaSlicer/releases)). Prusa's help says multi-material painting "only affects the slicing result" and painted regions cannot be exported as separate parts ([Prusa: multi-material painting](https://help.prusa3d.com/article/multi-material-painting_262620), via search summary). PrusaSlicer's own 3MF import matrix (September 2026) says 3MFs from Bambu Studio, Orca or modelling tools load as "shapes only", meaning their settings are dropped; it does not mention paint data ([PrusaSlicer 3mf-import-matrix.md](https://github.com/prusa3d/PrusaSlicer/blob/master/doc/3mf-import-matrix.md)).
- Cura's 3MF reader plugin contains no colour or material handling (no match for color, colour or material in [ThreeMFReader.py](https://github.com/Ultimaker/Cura/blob/main/plugins/3MFReader/ThreeMFReader.py)); a forum question asking Cura to assign an extruder from face colours went unanswered ([UltiMaker community](https://community.ultimaker.com/topic/23614-3mf-surface-color/)).
- Third-party converters (Mint, PrintPal) take a textured GLB/glTF/OBJ and write a 3MF where each triangle gets exactly one filament, averaging the texture over each triangle via UVs ([PrintPal AMS converter](https://printpal.io/tools/ams-converter), via search summary).

### Inferences

- Slicers paint whole triangles (or their own subdivisions of them). Colour detail finer than a triangle is lost unless the slicer subdivides. A 150k-vertex scan has roughly 300k triangles, which is already fine enough for FDM nozzle widths, so MONOCLE should not decimate the print export as hard as the view export.
- Best outputs for printing, in order: (1) textured GLB without Draco, one atlas page, for Bambu 2.7+ and Orca 2.5+; (2) 3MF with a per-vertex colour group (what MONOCLE already writes) for Bambu 2.5+; (3) OBJ with `v x y z r g b` for older Bambu/Orca and Creality Print. Watertight, manifold geometry matters more than colour format: Bambu's importers warn about non-manifold edges.
- Do not quantize to filaments inside MONOCLE. Bambu and Orca do it with the user's actual filament list and offer mixing. An optional "reduce to N colours" preview could still help users judge a scan.
- For Prusa MMU users, the only path found is PrusaSlicer's native per-triangle paint attribute or one part per colour. I did not verify the attribute name or encoding for PrusaSlicer 2.9/3.0, so this needs a source read before building.
- Bambu's 2.0 "gamma correction option for OBJ imports" suggests OBJ vertex colour space is ambiguous across tools; MONOCLE should write OBJ vertex colours as sRGB (as Blender and three.js assume) and document it in the file header comment.

### Gaps

- The Bambu wiki page on OBJ import returned 402 and the Fabbaloo article returned 403, so the import dialog's clustering method is only known from release notes.
- Whether mainline OrcaSlicer imports standard 3MF colour groups (Bambu 2.5's feature) is unconfirmed; Orca's reader defines the colour group tag but release notes do not mention it.
- PrusaSlicer's handling of Bambu `paint_color` data and its own paint attribute name were not verified.
- I found no published comparison of how well each slicer's quantization preserves scanned photo texture.

## 3. Baking a texture atlas onto a fused mesh from frames at known poses

### Takeaway

The proven open-source method is Waechter et al.'s: per-face view selection with an MRF, a geometric visibility test, photometric outlier removal, then global and local seam leveling; it ships as mvs-texturing (BSD-3, source build) and in OpenMVS TextureMesh (AGPL-3.0, prebuilt macOS arm64). On M1, Open3D's built-in `project_images_to_albedo` does not run at all (x86_64 with Intel IPP only), so the in-process route is Open3D `compute_uvatlas` for UVs plus a small custom projector, or OpenMVS TextureMesh as a helper binary. Open3D colour map optimisation moves camera poses and must stay opt-in.

### Cited Findings

**Method (Waechter, Moehrle, Goesele, ECCV 2014, "Let There Be Color!")**

- View selection is a pairwise MRF solved by graph cuts and alpha expansion. The data term integrates gradient magnitude over the face's projection, so close, sharp views win; a mean-shift photo-consistency check rejects views of occluders; the smoothness term is a Potts model ([Waechter et al. 2014](https://link.springer.com/content/pdf/10.1007/978-3-319-10602-1_54.pdf), as summarised in the earlier MONOCLE note `Real time fusion and depth models/global_consistency_and_finishing.md`).
- Global seam leveling solves per-vertex colour offsets by conjugate gradients (typically under 200 iterations); local Poisson editing runs on a 20-pixel strip per patch border. Castle Ruin (287 views at 5616x3744, 20.3 M faces) textured in under 80 minutes on two 8-core Xeon E5-2650v2 ([Waechter et al. 2014](https://link.springer.com/content/pdf/10.1007/978-3-319-10602-1_54.pdf), same earlier note).

**mvs-texturing (`texrecon`)**

- BSD 3-Clause per its README; needs CMake, libpng, libjpeg, libtiff and TBB, and downloads MVE, Eigen, rayint and mapMAP at build time; macOS is not mentioned ([mvs-texturing README](https://github.com/nmoehrle/mvs-texturing)). Last push 2026-03-11 (GitHub API).
- Usage is `texrecon [options] IN_SCENE IN_MESH OUT_PREFIX`; a scene folder needs a `.cam` file per image whose first line is the world-to-camera translation and rotation, with focal length normalised by the larger image dimension. Options include data term, smoothness term, outlier removal, tone mapping, `skip_geometric_visibility_test` ("based on ray intersection"), `skip_global_seam_leveling`, `skip_local_seam_leveling`, `skip_hole_filling`, `keep_unseen_faces` and `num_threads` ([texrecon arguments.cpp](https://github.com/nmoehrle/mvs-texturing/blob/master/apps/texrecon/arguments.cpp)).

**OpenMVS TextureMesh**

- AGPL-3.0, last push 2026-12-12 (GitHub API). Defaults read from source: export type ply (also obj, glb, gltf); `outlier-threshold` 0.06; `cost-smoothness-ratio` 0.1; global and local seam leveling on; `max-texture-size` 8192, splitting into several textures above that; `export-texture-lossless` on (PNG, else JPG); `vertex-colors` option to write a vertex-coloured PLY instead of an atlas; `remove-unseen-faces` using a z-buffer render into every camera; `resolution-level`, `min-resolution` 640, `sharpness-weight`, `empty-color`, `decimate`, `close-holes` 30 ([TextureMesh.cpp](https://github.com/cdcseacave/openMVS/blob/develop/apps/TextureMesh/TextureMesh.cpp)).
- The earlier MONOCLE note found the v2.4.0 `OpenMVS_macOS_arm64.zip` contains TextureMesh and InterfaceCOLMAP and links only system libraries (`Scan quality upgrades and DA3 tools/webcam_photogrammetry_and_splats.md`; macOS floor still to be checked with otool).

**Open3D (MONOCLE already depends on open3d 0.18 to 0.19)**

- Colour map optimisation implements Zhou and Koltun 2014. Rigid mode "optimizes 6-dimensional pose of every cameras"; non-rigid mode adds "local image warping represented by anchor points"; it takes a mesh, RGBD images and a camera trajectory ([Open3D colour map optimisation](https://www.open3d.org/docs/release/tutorial/pipelines/color_map_optimization.html)). It writes vertex colours, not an atlas (earlier note, citing [Zhou and Koltun 2014](https://www.cs.princeton.edu/courses/archive/fall16/cos526/papers/zhou14.pdf)).
- `project_images_to_albedo(images, intrinsic_matrices, extrinsic_matrices, tex_size=1024, update_material=True)` needs `texture_uvs`, blends overlapping images and advises images "captured with exposure and white balance lock" ([Open3D t.geometry.TriangleMesh](https://www.open3d.org/docs/release/python_api/open3d.t.geometry.TriangleMesh.html)).
- Its source starts with `if (!GetDevice().IsCPU() || !Image::HAVE_IPP) LogError("ProjectImagesToAlbedo is only supported on x86_64 CPU devices.")` in both v0.19.0 and v0.20.0 ([Open3D TriangleMesh.cpp v0.20.0](https://github.com/isl-org/Open3D/blob/v0.20.0/cpp/open3d/t/geometry/TriangleMesh.cpp)). Local check: open3d 0.20.0 (wheel `macosx_11_0_arm64`, installs on macOS 12.7.4) raises that error on the M1.
- The same source shows how it works: per image it casts rays to compute a weight equal to the inverse pixel footprint (|cos| over depth squared), rejects texels whose ray hits the mesh before the surface (a depth test against self-occlusion), remaps the image into texture space, and blends images with a softmax of that weight scaled by 20 times the squared distance to the nearest camera ([Open3D TriangleMesh.cpp](https://github.com/isl-org/Open3D/blob/v0.20.0/cpp/open3d/t/geometry/TriangleMesh.cpp), lines about 1516 to 1700).
- `compute_uvatlas(size=512, gutter=1.0, max_stretch≈0.1667, parallel_partitions=1, nthreads=0)` requires manifold input, runs on CPU only, and parallel partitions "can lead to results with lower quality"; `bake_vertex_attr_textures` bakes float vertex attributes into textures ([Open3D t.geometry.TriangleMesh](https://www.open3d.org/docs/release/python_api/open3d.t.geometry.TriangleMesh.html)).

**UV unwrapping libraries**

- xatlas C++ is MIT, last push 2024-06-16; the Python binding `xatlas` 0.0.11 is MIT, pushed 2025-07-04, with a `cp312 macosx_11_0_arm64` wheel that installs here (GitHub API; pip download in scratchpad). The binding exposes `ChartOptions` (`max_cost`, `max_iterations`, `normal_deviation_weight` and others) and `PackOptions` (`resolution`, `padding`, `blockAlign`, `bruteForce`, `texels_per_unit`).
- PyMeshLab 2025.7.post1 (GPL-3) installs from a `macosx_11_0_arm64` wheel, but 26 of its bundled dylibs (TBB, OpenMP, Boost, libpng, libjpeg, GMP, MPFR, GLib and others) declare minos 15.0 (otool, local). It exposes `compute_texcoord_parametrization_and_texture_from_registered_rasters`, `compute_color_from_active_rasters_projection`, `compute_texmap_from_color`, `transfer_attributes_to_texture_per_vertex` and `compute_texcoord_parametrization_triangle_trivial_per_wedge` (local `dir(pymeshlab.MeshSet)`). The earlier note advised avoiding PyMeshLab on macOS 12 for the minos reason (`Real time fusion and depth models/native_libraries.md`).
- Blender Smart UV Project would need Blender itself: `bpy` has no wheel for this Python and platform (pip download failed, local).

**Local timings on M1, macOS 12.7.4, Python 3.12.8**

| Step                                                                                                       | Mesh                    | Result                                                      |
| ---------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------- |
| xatlas `generate`, defaults, pack 4096, padding 2                                                          | teddy TSDF, 100k faces  | 78.5 s, 9,194 charts, 4324x4324, utilisation 0.86           |
| xatlas, same                                                                                               | teddy, 300k faces       | did not finish within about 110 s                           |
| xatlas `max_cost` 8, blockAlign, pack 2048                                                                 | dino scan, 100k faces   | did not finish within about 75 s                            |
| Open3D 0.20 `compute_uvatlas`, 4 partitions requested (Open3D logged "actual parallel_partitions 8"), 2048 | dino scan, 121k faces   | 10.3 s, 107 charts, max stretch 0.163                       |
| Open3D 0.20 `compute_uvatlas`, 1 partition, 4096                                                           | dino scan, 121k faces   | 72.7 s, 48 charts, max stretch 0.165                        |
| Open3D `bake_vertex_attr_textures`, 4096                                                                   | dino scan after UVAtlas | 8.0 s                                                       |
| PyMeshLab trivial per-triangle UVs plus `compute_texmap_from_color`, 4096, save OBJ+MTL+PNG                | dino scan, 100k faces   | 22.7 s (worked on macOS 12.7.4 despite the minos 15 dylibs) |
| Open3D `project_images_to_albedo`                                                                          | dino scan               | error: x86_64 only                                          |

**Commercial texturing behaviour relevant to settings**

- Metashape Build Texture: mapping modes Generic (default), Orthophoto, Adaptive orthophoto, Spherical, Single camera and Keep UV. Blending Mosaic (default) blends the low-frequency component of overlapping images by weighted average and takes high-frequency detail from a single image that has good resolution and views the surface almost along its normal; other modes are Average, Max Intensity, Min Intensity and Disabled. "Texture size / count" sets the atlas size and number of pages, because a single large file can fail on RAM. Hole filling is on by default; a ghosting filter handles thin or moving things ([Metashape 2.0 Standard manual, pp. 30 to 31](https://www.agisoft.com/pdf/metashape_2_0_en.pdf)).
- Artec Studio cuts the surface into pieces, unfolds and nests them into an atlas up to 16K (16384x16384, needing at least 3 GB GPU memory), with inpainting, "prioritize sharp images", glare reduction and colour sliders, and advises simplifying the mesh first ([Artec Studio 20 data processing](https://docs.artec3d.com/as/20/en/process.html), as cited in the earlier MONOCLE note).

### Inferences

- Recommended pipeline for MONOCLE on macOS 12 arm64, all CPU:
  1. Finish geometry first (cleanup, manifold, decimate to 100k to 300k faces for the textured export).
  2. UVs: Open3D `compute_uvatlas` with parallel partitions (about 10 s per 120k faces) as the default, single partition as a "best" option (about 73 s). It is already a dependency. xatlas is slower on noisy TSDF meshes (over 75 s per 100k faces with thousands of charts) and adds nothing here.
  3. Projection: write a small projector in numpy. For each texel, get its 3D point from the UV map, project into each keyframe at its known pose, reject the frame if Open3D `RaycastingScene` says another surface is closer (the same test Open3D uses), weight by cos over depth squared and by frame sharpness, and either blend with a sharp softmax (Open3D's approach) or pick the best frame per chart (cheaper relative of Waechter's MRF). Add per-frame gain and offset normalisation against overlapping frames when exposure was not locked. That RaycastingScene works on arm64 is likely but I did not run it.
  4. Quality option: hand the posed frames and the mesh to OpenMVS TextureMesh as a helper binary (MRF view selection, z-buffer visibility, global and local seam leveling, glb or obj output). AGPL is within the owner's licence policy. mvs-texturing is the permissive alternative but has no macOS build or binary.
  5. Never run Open3D colour map optimisation by default: it changes camera poses (rigid) and warps images (non-rigid). Offer it as an opt-in "align colour" step, consistent with the owner rule that known poses stay the default.
- Texture size: assume a 20 cm object (surface about 0.13 m²) shot by a 1280x720 webcam with roughly 60 degree horizontal field of view at 40 cm, so one image pixel covers about 0.36 mm. A 2048 atlas at 0.85 utilisation gives about 0.19 mm per texel, finer than the source; 4096 gives about 0.1 mm and only pays off for close-ups or higher-resolution cameras. 150k vertices spread over the same area are about 0.9 mm apart, which explains why vertex colour looks soft next to a texture even before misalignment blur. Default to 2048, offer 4096, cap at 8192 and keep one atlas page (Bambu prefers single-texture models). These figures are estimates from assumed camera geometry, not measurements.
- A fast first deliverable that needs no projector: bake the existing vertex colours into a texture (Open3D UVAtlas plus `bake_vertex_attr_textures`, about 18 s at 4096 for 120k faces). It fixes USDZ on iPhone and lets slicers use the texture path, but it will not be sharper than today's vertex colours.

### Gaps

- No M1 runtime for OpenMVS TextureMesh or texrecon on a 100k to 500k face mesh with tens of webcam frames; running it here would have exceeded the light-job limit.
- No quantitative comparison (PSNR or perceptual) of Open3D-style blending, best-view selection and Waechter's MRF on small object scans was found.
- Whether Open3D's `RaycastingScene` runs on the arm64 macOS 12 wheel was not tested.
- PyMeshLab's raster texturing filters were listed but not run; with 26 minos 15.0 libraries, other filters may fail on macOS 12.
- The PyMeshLab and xatlas runs on the dino mesh were cut off by a 100 to 118 s alarm, so their full times are unknown beyond "longer than that".

## 4. How Polycam, Scaniverse, KIRI, Artec, Revo and Metashape export texture and vertex colour

### Takeaway

Every commercial scanner exports a UV-textured mesh as the main product (OBJ+MTL+image, GLB, USDZ, FBX), keeps PLY for vertex-coloured meshes or point clouds, and bakes textures into USDZ because Apple viewers ignore vertex colour. Professional tools let the user choose atlas size and page count, typically up to 8K or 16K.

### Cited Findings

- Polycam: mesh exports OBJ, DAE, FBX, GLTF/GLB, STL and USDZ; free plan limited to GLTF; OBJ ships with an MTL and textures; USDZ carries textures and PBR materials, with textures baked because AR Quick Look does not show vertex colour; PLY is its choice for colourised meshes or point clouds ([Polycam help: export file types](https://learn.poly.cam/hc/en-us/articles/27756102599572-What-File-Types-Can-Polycam-Export); [Polycam format comparison](https://poly.cam/blog/3d-model-file-formats-for-scanning-obj-fbx-glbgltf-usdz-stl-compared); both via search summary, the blog URL returned 404 when fetched directly).
- Scaniverse: an older community post lists mesh export as FBX, OBJ, GLB, USDZ and STL, and point clouds as PLY and LAS ([Scaniverse community](https://community.scaniverse.com/t/which-formats-can-scaniverse-export-to/50)); a 2026 overview says the App Store listing names SPZ, PLY, GLB and FBX, and Scaniverse Web documents PLY, SPZ, GLB, FBX and USDZ ([3DMag](https://www.3dmag.com/?p=15802)); USDZ export of splats was added on Scaniverse web ([Radiance Fields](https://radiancefields.com/scaniverse-adds-usdz-export-to-splats)). All via search summary.
- KIRI Engine: Photo Scan and Featureless Object Scan export OBJ, FBX, STL, GLB, GLTF, USDZ, PLY and XYZ; 3DGS-to-mesh exports the same minus STL; LiDAR exports OBJ and USDZ; the native Gaussian splat format is PLY ([KIRI export formats](https://www.kiriengine.app/features/export-formats)).
- Artec Studio: atlas up to 16384x16384 with inpainting and sharp-image priority (see section 3, [Artec docs](https://docs.artec3d.com/as/20/en/process.html)).
- Revopoint Revo Scan: with colour enabled, a texture map can be exported in PLY or OBJ but "only the OBJ format supports an image for an actual texture"; the moderator advice is OBJ for textures, PLY for per-vertex RGB; in Revo Scan 5 texturing is tied to the captured frames and generates its own UVs; Revo Scan 6 advertises higher-resolution texture mapping and a Texture Capture mode for some scanners ([Revo Scan 5 manual](https://manualmachine.com/revopoint/revoscan5/24353971-user-manual); [Revopoint forum](https://forum.revopoint3d.com/t/uvs-textures-import-to-blender/20571/5); [Revo Scan 6](https://www.revopoint3d.com/pages/revo-scan-6); via search summary).
- Metashape: a "Calculate vertex colors" option during mesh build; mesh export to OBJ, 3DS, COLLADA, PLY, Alembic, STL, VRML, U3D, FBX, DXF, binary glTF (GLB), X3D, OSGB/OSGT, LandXML and PDF; texture export as JPEG, JPEG 2000, JPEG XL, PNG, TIFF, BMP, OpenEXR and TARGA; multi-page atlases through "Texture size / count" ([Metashape 2.0 Standard manual, pp. 27, 30 to 31, 91 to 92](https://www.agisoft.com/pdf/metashape_2_0_en.pdf)). An MIT course note recommends 8192 textures and OBJ with JPG ([MIT 4.562 Metashape lab note](https://cat2.mit.edu/4.562/demos/metashape/_metashape_lab_note.pdf), via search summary). Rhino users report Metashape OBJ files carrying vertex colours alongside or instead of a texture ([McNeel forum](https://discourse.mcneel.com/t/anyone-use-agisoft-photoscan-or-metashape-as-now-called-to-create-mesh-for-rhino/85119), via search summary).

### Inferences

- MONOCLE's format list already matches the industry set (Polycam, KIRI and Scaniverse export the same six or seven formats). What it lacks is the texture inside OBJ, GLB and USDZ. Following the vendors: OBJ+MTL+PNG/JPG, GLB with an embedded texture, USDZ with a baked texture, PLY with vertex colour, STL plain.
- A size picker of 2048, 4096 and 8192 with one page is enough for webcam scans; multi-page atlases (Metashape, OpenMVS) are only needed above 8192.

### Gaps

- No vendor documentation found for Polycam, Scaniverse or KIRI texture resolutions or atlas page counts.
- Scaniverse's current export list conflicts between sources and could not be checked against an official page.

## 5. Gaussian splat exports as an extra output

### Takeaway

The splat ecosystem has settled: PLY (3DGS layout) for archive, SPZ and SOG for compact delivery, and a ratified glTF extension, with free viewers for web, Unity, Blender and macOS Preview. But MONOCLE does not train splats, and turning its mesh or vertex colours into "splats" adds nothing, so splat export is not worth offering until a splat training path exists.

### Cited Findings

- KHR_gaussian_splatting's README status reads "Complete, Ratified by the Khronos Group"; the extensions registry was updated on 2026-09-03 and the spec edited on 2026-10-13 ([KHR_gaussian_splatting](https://github.com/KhronosGroup/glTF/tree/main/extensions/2.0/Khronos/KHR_gaussian_splatting); commit history via GitHub API). Khronos announced the release candidate on 2026-02-03 ([Digital Production](https://digitalproduction.com/2026/02/04/gltf-learns-to-splat-without-losing-the-plot/), via search summary).
- The base extension defines no compression; SPZ compression comes as a nested extension, reported in draft as `KHR_gaussian_splatting_compression_spz_2` ([Radiance Fields: Khronos](https://radiancefields.com/platforms/the-khronos-group), via search summary). No SPZ compression extension folder exists in the Khronos directory of the main glTF repo (GitHub API, 404).
- SPZ is Niantic's open format, MIT licensed, actively maintained (pushed 2026-12-10) ([nianticlabs/spz](https://github.com/nianticlabs/spz)).
- SuperSplat (PlayCanvas, MIT) exports PLY, SOG, SPZ (version 4 by default, version 3 for older readers), .splat and a viewer app; SOG is a zip of `meta.json` and WebP textures and is the recommended runtime format; only PLY files that contain 3DGS data load ([SuperSplat import and export](https://developer.playcanvas.com/user-manual/supersplat/editor/import-export/); [PlayCanvas splat formats](https://developer.playcanvas.com/user-manual/gaussian-splatting/formats/), via search summary).
- Viewers: Spark for three.js (MIT, active), GaussianSplats3D for three.js (MIT, last push 2025-10-19), UnityGaussianSplatting (MIT, active), KIRI's 3DGS Render Blender add-on (GPL-2.0, active) (GitHub API for [spark](https://github.com/sparkjsdev/spark), [GaussianSplats3D](https://github.com/mkkellogg/GaussianSplats3D), [UnityGaussianSplatting](https://github.com/aras-p/UnityGaussianSplatting), [3dgs-render-blender-addon](https://github.com/Kiri-Innovation/3dgs-render-blender-addon)).
- macOS Preview opens splat PLY but renders splats only in OpenUSD Storm ([Apple Preview formats](https://support.apple.com/guide/preview/prvwenxw4tm2/mac)); macOS 26 converted splat PLY to a preliminary USD schema and macOS 27 converts to the standardised form ([Apple: Creating USD files](https://developer.apple.com/documentation/usd/creating-usd-files-for-apple-devices)).
- The earlier MONOCLE note found Apple Silicon splat trainers: msplat (Apache-2.0, macOS 14+) and OpenSplat (AGPL-3.0, Metal through libtorch MPS), and that the best splat-to-surface methods are CUDA-only and non-commercial (`Scan quality upgrades and DA3 tools/webcam_photogrammetry_and_splats.md`).

### Inferences

- A splat file is only worth exporting if it came from per-scene optimisation against the frames; that is where its view-dependent appearance comes from. MONOCLE has the posed frames, so a future "Splat" capture result is plausible, but msplat's macOS 14 floor rules it out on the owner's macOS 12 machine, leaving OpenSplat.
- If splats are added later: write PLY in the standard 3DGS layout (every viewer and converter reads it), optionally SPZ for size; glTF with KHR_gaussian_splatting can follow once Blender and three.js loaders support it. Conversion between formats can be left to SuperSplat or `splat-transform`.
- Meanwhile a textured mesh gives most of the visual gain users expect from "photo-real" scans and also works in slicers, AR Quick Look and game engines, which splats do not.

### Gaps

- No source found on which major tools (Blender core, three.js core, Unity glTFast) read KHR_gaussian_splatting as of December 2026.
- No measured M1 training time for OpenSplat on a MONOCLE-sized turntable capture.
