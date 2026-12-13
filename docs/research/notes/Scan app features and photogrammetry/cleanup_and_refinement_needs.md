# Post-scan cleanup and refinement: what users need, how scanning apps provide it, and what MONOCLE can build on

Research date: 2026-12-12. Scope: the editing a scan needs after capture, how leading apps present it, which steps can run on their own, which open libraries cover each step on an M1 Mac (macOS 12, Python 3.12, Electron with three.js 0.169), and how tools merge two partial scans. Sibling notes in `docs/research/notes/Safe mesh repair and DA3 refinement/` cover the repair algorithms and acceptance guardrails in depth; this note covers user needs, product UI and library availability.

Source caveats that apply throughout:

- reddit.com refused automated access (the search tool returned "domains are not accessible"), so no r/3Dscanning, r/photogrammetry or r/3Dprinting threads are quoted. Community evidence comes from vendor forums (Revopoint, Prusa, Autodesk, Unreal Engine/RealityCapture, Hubs, CloudCompare).
- Several vendor help centres (Polycam learn.poly.cam, Revopedia, Creality wiki, All3DP) returned 403 or JavaScript shells to the fetcher. Where a finding rests on a search-result summary of such a page rather than a full read, it is marked "(search summary)".

## 1. What users do to a scan before it is usable, by end use (3D printing, games/AR, measurement, archiving)

### Takeaway

Every end use starts with the same three steps: remove what is not the object (table, turntable, background, floaters), fix orientation, and set real scale. After that the paths split. Printing needs a closed solid with a flat base and sometimes hollowing. Games and AR need a low-poly mesh with baked maps and de-lit colour. Measurement needs true scale and an object-aligned coordinate frame. Archiving needs the raw data kept and every edit recorded.

### Cited Findings

**Common to all uses**

- Creality's course material for its scanners: "Delete obvious noise, table data, hand data, and support geometry before point-cloud fusion"; "Clean input makes the fused result easier to align, mesh, and repair"; for multi-session scans "clean each session before batch fusion"; final export check that "The mesh is oriented and scaled correctly before export" ([UNBC Spark Lab, Creality Raptor Pro: Point-Cloud Fusion and Cleanup](https://sparklab.unbc.ca/?p=955); [UNBC Spark Lab, Alignment, Meshing, Color, and Export](https://sparklab.unbc.ca/?p=956)).
- The same course sets an acceptance standard: no visible drift or doubled walls, important holes and grooves preserved, and noise acceptable for the target (CAD, printing, measurement or visualisation) ([UNBC Spark Lab](https://sparklab.unbc.ca/?p=956)). It also warns "Do not rely on meshing to fix poor alignment or duplicate cloud edges" ([UNBC Spark Lab](https://sparklab.unbc.ca/?p=955)).
- Creality's troubleshooting advice for out-of-memory errors is to delete background and noise from the point cloud before fusion and meshing (search summary of [Creality wiki, out of memory](https://wiki.creality.com/en/3d-scanner/troubleshooting/out-of-memory)).
- Tom's Hardware notes scans often capture surfaces that are not part of the object and points to Meshmixer for removing them before printing ([Tom's Hardware, Meshmixer for 3D printing](https://www.tomshardware.com/3d-printing/how-to-use-meshmixer-to-prepare-files-for-3d-printing)).
- Polycam says captures can come out upside down when the phone was tilted at scan start, fixed with a manual Rotate tool ([Polycam, Why is my capture upside down](https://learn.poly.cam/hc/en-us/articles/31428264077588)).

**3D printing**

- Formlabs describes STL repair as starting with auto-repair that "will attempt to fix all major errors, including holes, separate shells, and intersections", and names Meshmixer Edit > Make Solid and Replace and Fill as ways to get a closed mesh ([Formlabs, best STL repair tools](https://formlabs.com/blog/best-stl-file-repair-software-tools/)).
- A Prusa forum user printing Revo Scan models said the scans "never lay flat"; replies suggested cutting the model flat and using the slicer's "Place on face" ([Prusa forum, printed models lay flat](https://forum.prusa3d.com/forum/english-forum-original-prusa-i3-mk4-general-discussion-announcements-and-releases/printed-models-lay-flat)). A Hubs thread recommends Meshmixer Plane Cut to make a flat surface on scans ([Hubs Talk](https://www.hubs.com/talk/t/how-to-edit-a-33mb-stl-file/2037)). The Revopoint forum has a thread titled "3D Scan Flat surfaces for Print" active January 2026 (title only seen) ([Revopoint forum categories](https://forum.revopoint3d.com/categories)).
- The RepRap cookbook (Packt) describes Meshmixer Plane Cut filling the cut face, with the Delaunay fill option giving a watertight flat base ([3D Printing with RepRap Cookbook excerpt](https://m.novel.qq.com/read/1036704820/35); [Packt, plane alignment with Meshmixer](https://subscription.packtpub.com/book/iot_&_hardware/9781782169888/2/ch02lvl1sec24/plane-alignment-with-meshmixer)).
- A Meshmixer course isolates a scanned object with "four plane cuts" before running Inspector ([LinkedIn Learning/Lynda, Meshmixer Essential Training](https://www.lynda.com/Meshmixer-tutorials/Fixing-difficult-3D-scan-problems-Starting-off/647662/658549-4.html)).
- Meshmixer's Hollow tool "creates internal cavities inside closed solids, with a consistent wall thickness", and can add escape holes for resin or powder ([Autodesk, Meshmixer Hollow Tool](https://help.autodesk.com/cloudhelp/2019/ENU/MSHMXR/files/GUID-4092B330-FF8D-4523-BB43-9453F60BCF4E.htm)). Blender's 3D Print Toolbox has a Hollow operator that builds an OpenVDB offset surface ([Blender manual, 3D Print Toolbox](https://docs.blender.org/manual/en/4.1/addons/mesh/3d_print_toolbox.html)).
- Blender's 3D Print Toolbox checks for non-manifold edges, inconsistent normals, zero-area faces and thin walls, and offers Make Manifold plus "Scale To" Volume or Bounds ([Blender manual, 3D Print Toolbox](https://docs.blender.org/manual/en/4.1/addons/mesh/3d_print_toolbox.html)).
- Scans are often unitless and need scale set before printing (search summary of [Autodesk forum, how to clean up a 3D scan](https://forums.autodesk.com/t5/fusion-design-validate-document/how-to-clean-up-a-3d-scan/td-p/13880751)).

**Games, AR and real-time**

- Embark Studios: "The traditional way to finalize the in-game model would be to decimate the high-poly model to a target triangle count, and then do a manual clean up of the geometry" ([Embark Studios, From photos to in-game assets](https://medium.com/embarkstudios/from-photos-to-in-game-assets-23c2f5e5d08)).
- Unity's photogrammetry guide: photogrammetry "does not help out with other processes which are necessary for game mesh preparation" (retopology, UVs), and baking transfers high-frequency detail from the high-res mesh to the low-res normal map; its de-lighting tool needs base colour, AO, object-space normal and bent normal maps ([Unity Photogrammetry Workflow, 2017](https://images.response.unity3d.com/Web/Unity/%7Be238a943-f1d8-4689-b4ae-ca0df03641fd%7D_Unity-Photogrammetry-Workflow_2017-07_v2.pdf); [Sketchfab, Unity de-lighting workflow](https://sketchfab.com/blogs/community/unity-photogrammetry-de-lighting-workflow)).
- Epic's older guide de-lights by dividing the texture by baked lighting and recommends 16-bit TIFF for the colour data ([Unreal Engine blog, Imperfection for Perfection part 2, 2015](https://www.unrealengine.com/en-US/blog/imperfection-for-perfection-part-2)).
- A 2025 Unreal forum answer gives the current hobbyist path: clean the dense mesh in Blender, make a low-poly version, unwrap UVs, bake textures, then import ([Unreal forum, photogrammetry assets for UE](https://forums.unrealengine.com/t/how-do-i-start-using-photogrammetry-to-create-assets-for-unreal-engine/2511442)).
- Polycam publishes a "How to Optimize Your Captures in Blender" article, a sign that it sends users out of the app for game-ready optimisation (title only; [Polycam help](https://learn.poly.cam/hc/en-us/articles/42497420365716)).

**Measurement and reverse engineering**

- Polycam rescale: pick two reference points, type the real distance, and "Polycam will automatically adjust the scale of the entire capture"; Business and Enterprise plans can scale from a printed AprilTag (search summary of [Polycam, Rescale tool](https://learn.poly.cam/hc/en-us/articles/31430181212948)). Polycam advises cropping tightly before a volume measurement because anything left in the crop region is counted (search summary of [Polycam, Volume Measurement](https://learn.poly.cam/hc/en-us/articles/42736036898196)).
- Metashape scales a model with scale bars: create two markers, make a scale bar, type the distance in the Reference pane, press Update ([Agisoft support, scale bars](https://agisoft.freshdesk.com/support/solutions/articles/31000148855); [University of Melbourne, taking measurements](https://ms-kb.msd.unimelb.edu.au/next-lab/3d-scanning/guides/photogrammetry/technical-guides/taking-measurements-+-visualisation)).
- Meshmixer Units/Dimensions: "Change the numeric values for one of the measures to re-scale the object", or set the size of an individual feature ([Autodesk, Meshmixer Units/Dimensions](https://help.autodesk.com/cloudhelp/2019/ENU/MSHMXR/files/GUID-264CA7DD-C08F-4C1C-BDD2-E7AE193F513C.htm)).
- Reverse-engineering tools treat aligning the mesh to the world coordinate system as a required step, typically 3-2-1 (plane, line, point) ([GoEngineer, Design X XYZ vs 3-2-1 alignment](https://www.goengineer.com/videos/geomagic-design-x-xyz-vs-321-mesh-alignement-methods); [Creaform blog, Geomagic Studio alignment to world](https://creaform3d.com/blog/?p=43)). Shining 3D FreeScan has a "3-2-1 System Alignment" and warns the feature line must not be perpendicular to the plane (search summary of [Shining 3D FreeScan docs](https://docs.shining3d.com/freescan/2.1.1.2/combo/en-us/measure-movement/)).

**Archiving and cultural heritage**

- The Archaeology Data Service distinguishes a master model from a derived one "after hole filling, simplification, smoothing, etc." and lists processing such as hole filling as metadata to record ([ADS, documentation and metadata for 3D models](https://archaeologydataservice.ac.uk/help-guidance/guides-to-good-practice/data-analysis-and-visualisation/3d-models/archiving-3d-data/documentation-and-metadata)).
- An ISPRS 2024 archival framework says incomplete recording of metadata and paradata limits the reuse of survey data ([McAvoy et al., ISPRS Archives 2024, OpenHeritage3D](https://isprs-archives.copernicus.org/articles/XLVIII-2-2024/241/2024/)).
- A 2025 ISPRS Annals paper addresses tracking and visualising "topological modifications resulting from the manual integration of holes" using paradata ([ISPRS Annals X-M-2-2025](https://isprs-annals.copernicus.org/articles/X-M-2-2025/3/2025/isprs-annals-X-M-2-2025-3-2025.pdf)).

### Inferences

- Crop, floater removal, orientation and scale are universal; MONOCLE should treat them as the core of any editor, not as print-only features.
- For archiving and measurement, a fill or smooth that is not recorded is a defect in itself. MONOCLE's rule (local, undoable edits checked against recorded views) lines up with heritage practice if the edit log is also exported as paradata next to the model, with the unedited fused mesh kept as the master.
- Games/AR refinement (retopology, baking, de-lighting) is a separate, heavier pipeline that every source sends to Blender or a DCC tool. It is reasonable for MONOCLE to export a clean, decimated, UV-unwrapped mesh and stop there.

### Gaps

- No Reddit evidence could be gathered (blocked), so there is no frequency count of which complaints come up most in those communities.
- No source quantified how often users need each step; the ranking in section 2 is inferred from how consistently tools ship each operation and how often tutorials name it.

## 2. Which operations come up most, and a prioritised must-have versus nice-to-have list

### Takeaway

Across Artec Studio, Revo Scan, Creality Scan, EXScan/EXStar, Skanect, Polycam, Metashape, RealityCapture, Meshmixer and Blender, the operations that appear in nearly every product are: selection-based delete (lasso, rectangle, brush), crop box or plane cut, base or floor removal, keep largest piece or remove small parts, hole filling with a size limit, smoothing, decimation, rotate/move, and scale from a known length. Merging partial scans, texture tools, hollowing and watertight solidify are common but less universal.

### Cited Findings

**Selection and delete**

- Artec Studio 20 Eraser offers 2D, 3D, Rectangular, Lasso, Cutoff-plane, Base and Object selection; selections can be cleared, inverted or hidden, and nothing is removed until "Click Erase to eliminate the area highlighted in red" ([Artec Studio 20, Data Processing](https://docs.artec3d.com/as/20/en/process.html)).
- Creality Scan's edit tools include "Penetrate Selection" (selects through to the back), undo and redo; newer builds added inverse selection (search summary of [Creality wiki, CrealityScan app](https://wiki.creality.com/en/3d-scanner/crealityscan-app) and [Creality wiki, Raptor software manual](https://wiki.creality.com/en/3d-scanner/cr-scan-raptor/software-manual)).
- EXStar separates "Select Visible" (front faces only) from "Select through" ([Shining 3D EXStar 1.0.4, mesh editing](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing)).
- Metashape has Grow Selection (Page Up), Invert and Reset Selection, and lets Decimate, Smooth and Close Holes apply to the selection only ([Agisoft support, model editing](https://agisoft.freshdesk.com/support/solutions/articles/31000167986)). Ctrl adds and Shift removes from a selection ([MIT 4.562 Metashape lab note, 2021](https://cat2.mit.edu/4.562/demos/metashape/_metashape_lab_note.pdf)).
- RealityCapture users select unwanted triangles (for example "Select large triangles") and remove them with Filter Selection, which "creates a new model with selected triangles left out" ([Unreal forum, How do I avoid box volume](https://forums.unrealengine.com/t/how-do-i-avoid-box-volume/712232); [RealityScan Model Commands](https://dev.epicgames.com/documentation/en-us/realityscan/model-tools)).

**Crop box, plane cut, base and floor removal**

- Polycam's crop box can switch from cube to cylinder and has invert buttons to keep inside or outside; it is supported for AI/object captures but not 360 or Floorplan mode (search summary of [Polycam, How to Crop a Capture](https://learn.poly.cam/hc/en-us/articles/29647360522516)).
- Artec Cutoff-plane: after a 2D-style selection "a plane appears", the software either fits a base plane and selects everything beneath (Base) or creates a cutting plane the user can orient; automatic base removal can also run when the Scan panel closes ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)).
- Skanect Move & Crop: lower the mesh with the Ty slider (plus or minus 0.1 buttons) then "Crop to ground", which removes everything below the bounding box; engraved text can be added on the cut ([Structure support, Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do)).
- EXStar Cutting Plane Tool: "Define a plane by drawing a straight line"; it deletes one side, closes the mesh at the cut and can align the mesh to the coordinate system ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing)).
- Meshmixer Plane Cut can leave open edges where the mesh self-intersects; the accepted fix is running Inspector first ([Autodesk forum, Hollow edge after plane cut](https://forums.autodesk.com/t5/meshmixer-forum/hollow-edge-after-plane-cut/td-p/10635398)).

**Isolate largest piece, remove floaters and outliers**

- Artec small-object filter keeps all "except largest" or removes those "Smaller than specified" by polygon count; outlier removal is statistical with "3D-noise level" and "3D resolution" parameters and is best run before fusion ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)).
- Skanect Remove Parts removes parts smaller than a chosen percentage of the largest part ([Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)). EXStar "Remove small floating parts" runs from 0 to 100 percent ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing)).
- Revo Scan flags disconnected regions by an "isolation rate" and the user deletes them; "Remove Isolated Points" is on by default during fusion (search summary of [Revopoint blog, post-processing your mesh](https://revopoint3d.com/blogs/blog/post-processing-your-mesh-in-revo-scan) and [Revopedia, Revo Track model editing](https://revopedia.revopoint3d.com/en/RevoTrack/UserManual/ModelEditing)).

**Hole filling (small versus large) and watertight**

- Artec fusion offers hole-fill modes "With radius smaller", "By relative radius", "Later, manually", "Manually by relative radius", "None" and "All (watertight)". The Fix holes panel lists holes, offers Flat or Smooth fill, then Fill holes and Apply. Bridges connect two edge fragments with a surface following neighbouring curvature, with width, position and curvature controls and a preview before building ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)).
- Revo Scan auto-fills holes below a size ratio and recommends the manual Fill Holes tool for larger ones, with curved or plane fill (search summary of [Revopedia, Revo Scan 5 model editing](https://revopedia.revopoint3d.com/en/Revoscan/Revoscan5usermanual/Modelediting) and [Revopoint blog](https://revopoint3d.com/blogs/blog/post-processing-your-mesh-in-revo-scan)).
- EXStar and EXScan: Auto Hole Filling fills holes under a perimeter threshold with Flat, Tangent or Curvature methods; Manual Hole Filling shows hole edges green, red once picked, with counts shown ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing); [EXScan HX mesh editing](https://docs.shining3d.com/exscan/1.4.1/hx/en-us/mesh-editing/)).
- Skanect Fill Holes has Watertight, Opened Hull and Closed Hull strategies plus a Limit on hole size; Opened Hull suits rooms and may leave large holes ([Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)).
- RealityCapture Close Holes applies to the whole model or only the selection; Check Topology counts holes first ([RealityCapture help, On Closing Holes](https://rchelp.capturingreality.com/en-US/tools/closeholes.htm)).
- Meshmixer Make Solid converts bad geometry to a watertight solid via accuracy and density sliders, but "can leave tiny holes and/or create non-manifold edges" that Inspector then cleans ([Autodesk, Meshmixer Make Solid](https://help.autodesk.com/cloudhelp/2019/ENU/MSHMXR/files/GUID-F8C64203-AFB7-449C-A395-2C029A80BB6C.htm); [Bucknell digital fabrication blog](https://digitalfabrication.blogs.bucknell.edu/?p=1015)).

**Smoothing, decimation, remeshing**

- Artec: whole-model Mesh smoothing (Steps) and a Smoothing brush that only touches painted areas; Mesh simplification targets a shape deviation in mm, a minimum edge length, or a polygon count, with Keep edges and Keep texture options; Repair fixes triangulation errors; Isotropic remesh keeps the result close to the original ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)).
- EXStar Smooth and Simplification are 0 to 100 sliders; smoothing "might remove some small details or smooth some sharp edges", and a high simplification level "may cause detail loss" ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing)).
- Skanect Simplify takes a target face count on a slider ([Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)). Polycam lists a Remesh tool under Editing Tools (search summary of [Polycam Editing Tools section](https://learn.poly.cam/hc/en-us/sections/27489349760788-Editing-Tools)).

**Scale and orientation**

- Covered in section 1: Polycam Rescale and Rotate, Metashape scale bars, Meshmixer Units/Dimensions, Blender Scale To, 3-2-1 alignment in reverse-engineering tools. Meshmixer Edit > Align is commonly used to put the base point on the ground plane ([Lynda, Meshmixer exact aligning](https://www.lynda.com/Meshmixer-tutorials/exact-Aligning-objects/647662/658506-4.html)).

**Texture and colour**

- Artec Texture adjustment has brightness, saturation, hue, contrast and gamma; texture creation options include Reduce glare, Inpaint missing texture and Prioritize sharp images; a Texture-healing brush inpaints by hand ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)).
- Skanect Color: Colorize, Remove Colors, Inpaint Colorless (propagate neighbour colour) and Remove Colorless (delete faces never seen in colour) ([Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)).
- EXStar Texture adjusts brightness and contrast; after hole filling on a textured scan the user runs Texture remapping; Flip Normal and Mirror make texture remapping unavailable ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing); [EXScan HX](https://docs.shining3d.com/exscan/1.4.1/hx/en-us/mesh-editing/)).

### Inferences

Prioritised list for MONOCLE (rank reflects how universally tools ship it and how often guides name it; MONOCLE's existing automatic `finishing/` pass already does crop, isolate, level, plate cut and support-plane removal, so the "must-have" gap is mostly the user-facing editor and undo around them):

| Priority     | Operation                                                                | Why                                                                  | Typical UI in leading tools                                                       |
| ------------ | ------------------------------------------------------------------------ | -------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Must         | Lasso / rectangle delete, with visible-only versus see-through selection | In every product; the fallback for anything automation misses        | Ctrl/drag lasso, highlight in red, explicit Erase/Delete button, invert selection |
| Must         | Crop box (box and cylinder) with invert                                  | Polycam, Skanect, Artec, Creality; first step for every use          | Draggable box handles, invert toggle                                              |
| Must         | Plane cut / floor removal with a capped flat face                        | Needed for flat print bases and to remove table data                 | Fit plane from a picked area, then draggable plane; fill cut face                 |
| Must         | Keep largest piece / remove parts under N%                               | Universal, usually one slider                                        | Percentage or polygon-count threshold                                             |
| Must         | Fill small holes under a size limit                                      | Universal; size limit is the safety control                          | Size threshold plus hole list; flat versus curved fill                            |
| Must         | Undo/redo with a history list, and Reset to original                     | Every serious tool has it; MeshLab's lack of it is a known complaint | Ctrl+Z, history dropdown, Reset                                                   |
| Must         | Scale from a known length, and set units                                 | Needed for printing and measurement; scans are otherwise unitless    | Pick two points, type distance                                                    |
| Must         | Rotate / level to ground and axes                                        | Captures arrive tilted or upside down                                | Rotate gizmo, "place face on ground", fit floor plane                             |
| Must         | Decimate to a target count or deviation                                  | Every tool; large meshes break viewers and slicers                   | Target count slider or max deviation                                              |
| Should       | Smoothing (global and brush)                                             | Common, but destroys detail; brush form is safer                     | Strength slider, brush radius                                                     |
| Should       | Watertight / make solid for printing                                     | Common for printing, but global and lossy                            | One button with smoothing level                                                   |
| Should       | Manual large-hole fill (bridge, flat/curved)                             | Needed when the floor or underside was never seen                    | Pick hole, choose method, preview, apply                                          |
| Should       | Merge two partial scans (front/back, flipped)                            | Common for objects scanned in two poses                              | Auto try, then pick 3 point pairs, then ICP                                       |
| Should       | Measure distance                                                         | Cheap once scale exists                                              | Two-point ruler                                                                   |
| Nice         | Hollow with wall thickness and drain holes                               | Resin printing only                                                  | Offset distance slider                                                            |
| Nice         | Texture adjust (brightness, contrast, gamma), inpaint unseen colour      | Common in vendor apps, minor for MONOCLE's vertex-colour output      | Sliders, inpaint toggle                                                           |
| Nice         | UV unwrap and re-bake texture after edits                                | Needed only for textured export after geometry edits                 | Automatic step after edit                                                         |
| Nice         | Isotropic remesh                                                         | Helps downstream tools, not visible to most users                    | One button                                                                        |
| Nice         | Mirror, defeature brush, 3-2-1 datum alignment                           | Specialist (reverse engineering)                                     | Plane/line/point picking                                                          |
| Out of scope | Retopology, normal/AO baking, de-lighting                                | Every source hands this to Blender or a DCC tool                     | n/a                                                                               |

### Gaps

- Polycam's mobile editor details (whether it has lasso delete, floor removal or simplify on device) could not be read; the help centre returned 403.
- Revo Scan 5/6 and Creality Scan manuals could not be read in full (JavaScript or 403); their entries rest on search summaries and the vendor blog.
- No source gave usage statistics per tool.

## 3. How leading tools present these tools (one-click versus manual) and how they handle undo, preview and history

### Takeaway

Vendors pair a one-click or wizard path (Artec Autopilot, Mesh Optimization; Revo/EXStar sliders; Skanect Process buttons) with manual selection tools. Undo varies widely: Artec and Meshmixer keep a full command history, Skanect offers Reset to original, Revo Metro keeps originals and writes merges as new files, Metashape's decimation was reported to have no undo (2021), and MeshLab has no undo at all, only an editable filter script. Preview before commit is rare and limited to a few tools (Artec bridges and transforms, selection highlight before Erase).

### Cited Findings

**One-click versus manual**

- Artec Mesh Optimization bundles small-object filter, hole filling and simplification, with each step optional ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)). Artec Autopilot walks the user through steps and, at alignment, branches to "Switch to manual alignment mode" if raw scans need correction or exits if there is not enough data; calculations can be cancelled ([Artec support, Autopilot in Artec Studio 11/12](https://support.artec3d.com/hc/en-us/articles/115001706189-Autopilot-in-Artec-Studio-11-12)).
- Skanect's Process tab is a set of one-shot operations (Watertight, Simplify, Fill Holes, Move & Crop, Remove Parts, Colorize), plus External Edit, which hands an `edit_me.ply` to Blender or MeshLab and reloads it from the same path ([Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)). A Shapeways guide names Fill Holes, Move & Crop, Remove Parts and Colorize as the most common edits ([Shapeways blog, fine tuning your 3D scans](https://shapeways.com/blog/scanning-stories-fine-tuning-your-3d-scans)), and a Lynda course says other processing is typically done in Meshmixer ([Lynda, 3D Scanning a Person: Processing](https://www.lynda.com/Meshmixer-tutorials/Processing-scan/185327/364623-4.html)).
- EXStar puts each tool behind a "+" panel with 0 to 100 sliders; Texture is "Confirm to apply, Cancel to restore" ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing)).
- Meshmixer Inspector shows coloured markers at problem spots; clicking one attempts a fix (a black marker means it failed) and "Auto Repair All" tries all (search summary of [University of Melbourne Meshmixer primer](https://ms-kb.msd.unimelb.edu.au/next-lab/3d-printing/external-resources/software-primers/untitled-3)). Meshmixer has had no release since 3.5 in 2018 ([MeshInspector, mesh repair comparison](https://meshinspector.com/?p=16922)).
- RealityCapture always produces closed meshes, so users remove unwanted filled areas afterwards (for example Select Marginal Triangles then Filter Selection); one user called the Clean Model hole result "not very clean" and recommended an external DCC tool for precise edits ([Unreal forum, Avoiding unwanted filling](https://forums.unrealengine.com/t/avoiding-unwanted-filling-in-3d-building-models/1567219); [Unreal forum, Holes in mesh](https://forums.unrealengine.com/t/holes-in-mesh/2456349)).

**Undo, history and non-destructive behaviour**

- Artec: "Each click of the Erase button generates a command history entry"; undo is via the 3D-window button or Ctrl+Z, and several steps can be undone at once by picking the lowest entry in the undo dropdown ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)). Model tools replace the original data with the result, with Undo as the recovery path ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)). The Texture-healing brush is an exception: "the undo function is unavailable in this tool", so users are told to back up first ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)). Artec Studio Lite applies Editor changes when the user leaves the tool ([Artec Studio Lite, Data Processing](https://docs.artec3d.com/aslite/en/process.html)).
- Artec raw scans stay in the workspace while models are derived from them, and the docs advise doing transformations, nonrigid alignment and large erasures before texturing because later edits conflict with the texture ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)).
- Meshmixer History: "each parameter change inside a Tool becomes a checkpoint in the History"; a coarser undo level skips parameter changes; camera moves have their own stack; undo can need "large amounts of data, sometimes entire copies of the mesh", and saving and reopening a .mix file loses the history ([Autodesk, Meshmixer History](https://help.autodesk.com/cloudhelp/2019/ENU/MSHMXR/files/GUID-8A4B776E-45F4-43FB-B99E-12C94AD4B341.htm)).
- Skanect: Reset "Resets the mesh back to its original state"; the page does not say whether individual operations can be undone ([Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)).
- Creality Scan's app edit tools include undo and redo (search summary of [Creality wiki, CrealityScan app](https://wiki.creality.com/en/3d-scanner/crealityscan-app)).
- Revo Metro: merges create new derived scans and the originals are kept; only two scans merge at a time, so users merge iteratively (Revopoint forum, October 2025, [Best practices for merging multiple scans](https://forum.revopoint3d.com/t/best-practices-for-merging-multiple-scans/40839)).
- Metashape: a 2021 lab note says decimation had no undo and recommends duplicating the model first ([MIT 4.562 lab note](https://cat2.mit.edu/4.562/demos/metashape/_metashape_lab_note.pdf)). I found no current source confirming or refuting this for Metashape 2.x.
- RealityCapture's Filter Selection "creates a new model with selected triangles left out", so the previous model remains in the component ([RealityScan Model Commands](https://dev.epicgames.com/documentation/en-us/realityscan/model-tools)).
- MeshLab has no undo ([Stack Overflow mirror, where is undo function](https://kiwix.lema.org/stackoverflow.com_en_all_2023-11/questions/47222638/where-is-undo-function); [SourceForge feature request](https://sourceforge.net/p/meshlab/feature-requests/74)). Since MeshLab 2023.12 the filter script dialog can remove, reorder and re-parameterise applied filters, so users replay from the original as a substitute (search summary of [MeshLab 2023.12 changelog](https://mac.softpedia.com/progChangelog/MeshLab-Changelog-24094.html)). PyMeshLab records applied filters and saves them with `save_filter_script` ([PyMeshLab, filter script create and save](https://pymeshlab.readthedocs.io/en/2022.2/tutorials/filter_script_create_and_save.html)).
- Blender modifiers "are a series of non-destructive operations", evaluated top to bottom; applying one makes it real and removes it from the stack ([Blender manual 4.5, modifiers](https://docs.blender.org/manual/en/4.5/modeling/modifiers/introduction.html)).

**Preview**

- Artec bridges show a preview before Build bridge, cleared with Clear preview or Delete; the Transformation tool previews and applies on leaving ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)). Artec outlier removal and small-object filter show no preview ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)).
- EXStar manual hole fill shows green unpicked and red picked hole borders before filling ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing)).

### Inferences

- The pattern worth copying is Artec's: selection highlights in a distinct colour, nothing changes until an explicit apply, every apply is a named history entry, and a dropdown jumps back several steps. Meshmixer's note that undo can store whole mesh copies argues for storing edits as compact operations (face masks, plane parameters, transforms) replayed on the fused mesh, which is the same thing as MONOCLE's "local, undoable, checked" rule, and also gives the paradata log heritage users want.
- Blender's modifier stack and MeshLab's editable filter script are the two existing examples of a fully non-destructive history; an ordered, editable list of operations applied to the untouched fused mesh is the model MONOCLE should use, with Reset always available as in Skanect.
- Tools where undo is missing (MeshLab, Artec texture healing, older Metashape decimation) are the ones users are told to back up around. An editor that never overwrites the fused mesh removes that burden.

### Gaps

- Polycam's undo behaviour for crop and rescale could not be read (403).
- Revo Scan and EXStar undo behaviour is not described on the pages that could be read.
- No current statement on Metashape 2.x undo coverage was found.

## 4. What can run automatically and what should stay user-driven

### Takeaway

Steps that only delete clearly separate junk below a threshold (outliers before fusion, tiny islands, small holes under a set size, a fitted support plane) are what vendors run automatically. Anything that invents or removes a lot of surface (watertight solidify, large hole fill, global smoothing, heavy decimation, merging) is either user-triggered with a strength control or has documented failure cases. Even automatic island removal has forum reports of deleting wanted parts.

### Cited Findings

- Automatic by default or on a wizard in vendor tools: Revo Scan "Remove Isolated Points" during fusion (search summary of [Revopedia, Revo Track model editing](https://revopedia.revopoint3d.com/en/RevoTrack/UserManual/ModelEditing)); Artec automatic base removal on closing the Scan panel and statistical outlier removal before fusion ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)); auto hole fill under a perimeter or radius limit in EXStar, Artec and Revo Scan ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing); [Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)).
- Revopoint forum users report that isolation can select a fragment they wanted to keep, and that isolation at several levels did not remove some inverted points, which only a rescan fixed (search summary of [Revopoint forum, deselect areas after isolation](https://forum.revopoint3d.com/t/deselect-areas-after-isolation-or-overlap-selects-areas/33412) and [Revopoint forum, inverted point](https://forum.revopoint3d.com/t/inverted-point-revoscan-5-metrox/33945)).
- Skanect Watertight: higher smoothing gives a better chance of a closed mesh "but loses more detail" ([Structure support](https://support.structure.io/article/388-what-do-all-of-these-settings-do)). Meshmixer Make Solid can leave holes or non-manifold edges ([Autodesk, Make Solid](https://help.autodesk.com/cloudhelp/2019/ENU/MSHMXR/files/GUID-F8C64203-AFB7-449C-A395-2C029A80BB6C.htm)).
- RealityCapture's always-closed output fills areas that were never there and must be cut back by hand ([Unreal forum, Avoiding unwanted filling](https://forums.unrealengine.com/t/avoiding-unwanted-filling-in-3d-building-models/1567219)).
- EXStar warns smoothing "might remove some small details or smooth some sharp edges" and high simplification "may cause detail loss" ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing)). Artec recommends limiting simplification by shape deviation in millimetres rather than by count ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)).
- Artec Defeature brush "will delete the feature, close up the hole and smooth the surface" and removes texture there ([Artec Studio 20](https://docs.artec3d.com/as/20/en/process.html)). EXStar Mirror and Flip Normal disable texture remapping ([EXStar 1.0.4](https://docs.shining3d.com/exstar/1.0.4/en-us/mesh-editing)).
- Artec Autopilot drops to manual alignment when auto-alignment fails rather than forcing a result ([Artec support, Autopilot](https://support.artec3d.com/hc/en-us/articles/115001706189-Autopilot-in-Artec-Studio-11-12)).
- Heritage practice records hole filling and smoothing as interventions and keeps the master separate ([ADS guide](https://archaeologydataservice.ac.uk/help-guidance/guides-to-good-practice/data-analysis-and-visualisation/3d-models/archiving-3d-data/documentation-and-metadata)).

### Inferences

Suggested split for MONOCLE (consistent with the sibling note `correction_guardrails.md`):

- Safe to run automatically, shown as a reversible entry in the history: outlier removal before fusion; dropping islands far below the main body's size and far from it; fitting and removing a support plane when the object sits on one; levelling to that plane; filling holes below a small size; decimation bounded by a deviation in millimetres. Each should be checked against the recorded views and skipped if it removes surface the cameras saw clearly.
- Offer as a one-click suggestion the user confirms with a before/after toggle: keep-largest when the second piece is large; plate cut and flat base; watertight solidify for printing; moderate smoothing; decimation to a target count.
- Keep user-driven: lasso/brush delete; large hole fill and bridging; scale from a known length (the user knows the length); merge/align of partial scans (auto attempt allowed, but the user accepts the result); hollowing; any mirror or defeature.
- Automatic island removal needs a "restore this piece" affordance, since vendor users report it eating wanted fragments.

### Gaps

- No vendor publishes thresholds or measured failure rates for its automatic steps.
- No source compares user satisfaction with automatic versus manual cleanup.

## 5. Open libraries for each operation on M1, macOS 12, Python 3.12, Electron and three.js

### Takeaway

Every must-have operation has a working permissive-licence option on this machine: Open3D and trimesh (MIT), manifold3d (Apache 2.0) for exact plane cuts and solid booleans, fast-simplification and xatlas (MIT) for decimation and UVs, and in the viewer three.js clipping planes, TransformControls, SelectionBox and three-mesh-bvh lasso selection (MIT). The copyleft options (PyMeshLab GPL-3, pymeshfix GPL-3, CGAL bindings GPL-3 or commercial) add stronger hole filling, alpha wrapping and isotropic remeshing, and all install and run here.

### Cited Findings

**Local check (scratch venv on this machine, macOS 12.7.4 arm64, Python 3.12.8, binary wheels only; the sidecar environment was not touched).** All of the following installed from wheels in seconds and ran a small operation:

- manifold3d 4.0.0: sphere minus box (a plane cut with a closed cap), result genus 0. Wheel tags `cp312 macosx_11_0_arm64` and universal2 ([PyPI manifold3d](https://pypi.org/project/manifold3d/), Apache 2.0 classifier).
- pymeshfix 0.18.1: repaired a sphere with 30 faces removed (1056 to 1068 faces). Wheel `cp312-abi3 macosx_11_0_arm64`. Licence conflict: the PyPI classifier says AGPL v3 but the bundled LICENSE file is GPL v3 ([PyPI pymeshfix](https://pypi.org/project/pymeshfix/)).
- fast-simplification 0.2.0: 80 percent quadric reduction (1086 to 216 faces), MIT ([PyPI fast-simplification](https://pypi.org/project/fast-simplification/)).
- xatlas 0.0.11: UV-unwrapped the cut sphere in 0.12 s, MIT ([PyPI xatlas](https://pypi.org/project/xatlas/)).
- pymeshlab 2025.7.post1: `meshing_close_holes` filled the same hole, GPL-3 ([PyPI pymeshlab](https://pypi.org/project/pymeshlab/)).
- cgal 6.0.1 (SWIG bindings, last wheel October 2024): imports; Polygon_mesh_processing exposes `clip`, `keep_largest_connected_components`, `keep_large_connected_components`, `triangulate_refine_and_fair_hole`, `isotropic_remeshing`, `fair`, `stitch_borders`, corefine booleans; modules include `CGAL_Alpha_wrap_3` and `CGAL_Shape_detection`. Licence files: GPL and commercial ([PyPI cgal](https://pypi.org/project/cgal/)).
- trimesh 5.2.5 (pure Python, MIT): has `intersections.slice_mesh_plane` with a `cap` argument, `split`, `fill_holes`, `repair.fix_normals`/`fix_winding`/`stitch`, `smoothing.filter_taubin`/`filter_laplacian`/`filter_humphrey`, `apply_scale` and `simplify_quadric_decimation` ([PyPI trimesh](https://pypi.org/project/trimesh/)).
- From PyPI metadata (not installed here): open3d 0.20.0 has a `cp312 macosx_11_0_arm64` wheel, MIT ([PyPI open3d](https://pypi.org/project/open3d/)); point-cloud-utils 0.34.0 has an arm64 cp312 wheel, MIT ([PyPI point-cloud-utils](https://pypi.org/project/point-cloud-utils/)); meshlib 3.2.0.75 has an arm64 wheel tagged macOS 12 under a non-OSI "LicenseRef-MeshLib" licence ([PyPI meshlib](https://pypi.org/project/meshlib/)).
- MONOCLE's sidecar environment already has open3d 0.19.0 and trimesh 4.12.2 (read from dist-info folder names), and the sidecar code already calls Open3D `cluster_connected_triangles`, `remove_statistical_outlier`, `filter_smooth_taubin`, `simplify_quadric_decimation`, `crop`, `remove_triangles_by_mask`, `compute_fpfh_feature`, `registration_ransac_based_on_feature_matching` and `registration_icp` (in `sidecar/monocle_sidecar/fusion/cleanup.py`, `finishing/`, `rgbd/fragment_graph.py`, `rgbd/scan.py`).

**Viewer side (three.js 0.169 in the app)**

- three.js r169 ships examples `webgl_clipping`, `webgl_clipping_advanced`, `webgl_clipping_intersection`, `webgl_clipping_stencil` (capped cut faces), `misc_controls_transform` (TransformControls gizmo), `misc_boxselection` (SelectionBox), `webgl_modifier_simplifier` (SimplifyModifier) and `webgl_geometry_csg` ([three.js r169 examples list](https://github.com/mrdoob/three.js/blob/r169/examples/files.json)).
- three-mesh-bvh 0.10.1 (MIT, peer `three >= 0.159.0`) has a lasso triangle selection demo, triangle painting, sculpting, clipped edges and shapecast demos ([three-mesh-bvh README](https://github.com/gkjohnson/three-mesh-bvh); [lasso selection demo](https://gkjohnson.github.io/three-mesh-bvh/selection.html); [collect triangles demo](https://gkjohnson.github.io/three-mesh-bvh/collectTriangles.html); [clipped edges demo](https://gkjohnson.github.io/three-mesh-bvh/clippedEdges.html); version and licence from the npm registry). three.js forum threads show the lasso demo adapted to glTF models with a highlight mesh for selected triangles ([three.js forum, lasso on glTF](https://discourse.threejs.org/t/lasso-tool-selection-tool-on-gltf-model/60645)).
- three-bvh-csg 0.0.19 (MIT) and the manifold-3d WASM package 4.0.0 (Apache 2.0) can run booleans in the renderer (npm registry).

### Inferences

Operation to library map (preferred first; licence in brackets):

| Operation                               | Viewer (interaction and preview)                                                         | Sidecar (authoritative edit)                                                                                                              |
| --------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Crop box (box, cylinder, invert)        | Box helper plus TransformControls; preview with clipping planes                          | Open3D `crop` with oriented box (MIT); trimesh face mask                                                                                  |
| Plane cut with flat cap / floor removal | Clipping plane plus stencil cap example for preview; TransformControls to move the plane | manifold3d boolean or trim by plane (Apache); trimesh `slice_mesh_plane(cap=True)` (MIT); Open3D `segment_plane` to fit the floor         |
| Lasso / rectangle / brush delete        | three-mesh-bvh lasso and triangle painting; SelectionBox                                 | Apply the face index mask: Open3D `remove_triangles_by_mask`                                                                              |
| Keep largest / remove small parts       | Show pieces in distinct colours                                                          | Open3D `cluster_connected_triangles`; trimesh `split`                                                                                     |
| Outliers before fusion                  | n/a                                                                                      | Open3D `remove_statistical_outlier`                                                                                                       |
| Small hole fill                         | Highlight hole borders                                                                   | trimesh `fill_holes` (simple fan, small holes only); PyMeshLab `meshing_close_holes` (GPL); CGAL `triangulate_refine_and_fair_hole` (GPL) |
| Large hole fill, bridge                 | Pick hole border, preview patch                                                          | CGAL refine-and-fair (GPL); PyMeshLab; no permissive equivalent found                                                                     |
| Watertight / make solid                 | Before/after toggle                                                                      | manifold3d (needs a manifold input); CGAL Alpha_wrap_3 (GPL); pymeshfix (GPL)                                                             |
| Smoothing                               | Brush via three-mesh-bvh sculpt pattern                                                  | Open3D / trimesh Taubin (MIT)                                                                                                             |
| Decimation                              | Face count readout                                                                       | fast-simplification (MIT); Open3D quadric (MIT)                                                                                           |
| Isotropic remesh                        | n/a                                                                                      | CGAL `isotropic_remeshing` (GPL); PyMeshLab (GPL)                                                                                         |
| Scale from known length, units          | Two-point picker via raycast on the BVH                                                  | Uniform scale: trimesh `apply_scale`                                                                                                      |
| Rotate / level / align to axes          | TransformControls rotate; "pick face to put on ground"                                   | Open3D `segment_plane` normal to Z, PCA for axes                                                                                          |
| Hollow with wall thickness              | n/a                                                                                      | manifold3d offset and difference, or voxel offset with Open3D (not verified here)                                                         |
| UVs and texture re-bake after edits     | n/a                                                                                      | xatlas (MIT)                                                                                                                              |
| Merge two partial scans                 | Side-by-side point picking; TransformControls nudge                                      | Open3D FPFH plus RANSAC, then ICP or coloured ICP (MIT); already in `rgbd/fragment_graph.py`                                              |

- The owner has accepted AGPL for the project, so GPL-3 PyMeshLab, pymeshfix and CGAL are usable; they are worth adding only where the permissive tools fall short (fair hole filling and alpha wrap are the clear cases).
- Doing the edit in the sidecar and only previewing in three.js keeps one authoritative implementation and lets the sidecar run the recorded-view check before the edit is accepted.

### Gaps

- open3d 0.20.0 was not installed in the scratch environment; its macOS 12 behaviour was not tested here (the sidecar's 0.19.0 already runs).
- The CGAL Python bindings have not had a wheel since October 2024; long-term maintenance is unclear.
- The manifold3d trim-by-plane and offset API names, and three-bvh-csg performance on scan-sized meshes, were not tested in this session.
- I found no permissive-licence library with curvature-aware large-hole filling equivalent to CGAL's refine-and-fair.

## 6. Merging two partial scans (front and back, flipped object): methods and UI

### Takeaway

Tools use the same three-stage pattern: try automatic feature-based alignment, fall back to the user picking at least three corresponding point pairs on the two scans, then refine with ICP before fusing. Automatic alignment needs substantial overlap. Users merge two scans at a time and keep the originals.

### Cited Findings

- Revo Scan 5 has Feature and Manual alignment; manual needs at least three reference points placed at matching locations on each model, only two models merge at a time, and scans must be fused before merging (search summary of [Revopedia, Revo Scan 5 model editing](https://revopedia.revopoint3d.com/en/Revoscan/Revoscan5usermanual/Modelediting)).
- Revopoint forum users say feature alignment needs overlap (one estimate 20 to 30 percent; a Revo Scan error message cites a 10 percent minimum), that manual points "dont have to be spot on, just close", and that marker mode is the fallback when auto alignment fails (search summary of [Revopoint forum, manual alignment merging](https://forum.revopoint3d.com/t/manual-alignment-merging/31241), [How do I use the Merge function](https://forum.revopoint3d.com/t/how-do-i-use-the-merge-function-in-revo-scan-5/21039) and [Merging scan data with Revo Scan 5.3.0](https://forum.revopoint3d.com/t/merging-scan-data-with-revoscan-5-3-0-and-pop3-scanner/22143)).
- Revo Metro users merge four scans by repeatedly merging into the latest result, cleaning overlapping points between merges; one compared it unfavourably with Artec, which aligns many scans in one session before fusing (October 2025, [Revopoint forum, Best practices for merging](https://forum.revopoint3d.com/t/best-practices-for-merging-multiple-scans/40839)). A user request asks for arrow-key nudging of scans, and another thread reports "Preview and results not even remotely matching" (titles and search summary, [Revo Metro alignment feature request](https://forum.revopoint3d.com/t/revo-metro-scan-alignment-feature-request/43626)).
- Creality Scan offers auto and manual alignment; auto needs a large shared feature area, manual needs at least three pairs of corresponding points between the fixed and floating models; multi-project splicing has automatic and manual modes (search summary of [Creality wiki, alignment tips](https://wiki.creality.com/en/3d-scanner/tutorials/general/alignment_tips) and [Creality wiki, CR-Scan Otter software manual](https://wiki.creality.com/en/3d-scanner/cr-scan-otter/software-manual)). Creality's course says to clean each point cloud before alignment and check for doubled surfaces after ([UNBC Spark Lab](https://sparklab.unbc.ca/?p=955)).
- Artec offers Auto-alignment, rigid alignment with and without points (renamed "Best Fit Alignment with/without Points" in v19, plus "Datum Alignment"), nonrigid and complex alignment ([Artec Studio 15 index](https://docs.artec3d.com/as/15/en/search.html); [Artec Studio 19 index](https://docs.artec3d.com/as/19/en/search.html)). Users place matching pairs until there are at least three, check the result, add or move pairs if it looks wrong, then apply ([University of Melbourne, Artec manual alignment](https://ms-kb.msd.unimelb.edu.au/next-lab/3d-scanning/guides/artec-eva-3d-scanner/manual-alignment); [UMD, Post-Processing in Artec Studio](https://dozuki.umd.edu/Guide/Post-Processing+in+Artec+Studio/86)). Global registration then puts all scans in one coordinate system ([UMD guide](https://dozuki.umd.edu/Guide/Post-Processing+in+Artec+Studio/86)).
- Geomagic Design X users report manual alignment from picked points "leads to the most reliably successful alignment" of multiple scans ([UMD, Basic Post Processing in Geomagic Design X](https://dozuki.umd.edu/Guide/Basic+Post+Processing+in+Geomagic+Design+X/320)).
- CloudCompare Align (point pairs picking) needs at least three equivalent pairs, reports RMS and per-pair error so the worst pairs can be re-picked, and "can be the only way" to get a good result when clouds differ over large extents; Fine Registration (ICP) is "the only automatic method to very finely register two entities", with one cloud fixed as Model and the other moved as Data ([CloudCompare wiki, Align](https://cloudcompare.org/doc/wiki/index.php/Align); [CloudCompare wiki, ICP](https://www.cloudcompare.org/doc/wiki/index.php?title=ICP); [CloudCompare wiki, Registration](https://cloudcompare.org/doc/wiki/index.php/Registration)). A forum answer notes only the picked pairs are used in pair picking ([CloudCompare forum](https://cloudcompare.org/forum/viewtopic.php?p=5424)).
- Open3D's pipeline: FPFH features on heavily downsampled clouds, RANSAC global registration (rough and slow), then point-to-plane ICP on the full clouds from the RANSAC transform; Fast Global Registration is the faster alternative; coloured ICP exists in the API ([Open3D, Global registration tutorial](https://www.open3d.org/html/tutorial/pipelines/global_registration.html); [Open3D registration API](https://www.open3d.org/docs/latest/python_api/open3d.pipelines.registration.html)).

### Inferences

- A flipped object (scanned upright, then on its side or upside down) has its two halves in unrelated poses with limited overlap; this is where automatic feature alignment fails most and every tool falls back to three point pairs. MONOCLE's merge UI should show both scans side by side, let the user click three or more matching points on each, solve the rigid transform (Kabsch), refine with ICP restricted to the overlap, and report the residual per pair as CloudCompare does.
- Running FPFH plus RANSAC first (already present in `rgbd/fragment_graph.py`) is a reasonable automatic attempt, but its result should be shown as a preview the user accepts, since forum users report previews and results diverging.
- Keeping both source scans and writing the merge as a new derived result (as Revo Metro does) fits MONOCLE's non-destructive rule. Removing the doubled overlap before fusion is the step that most affects quality.
- Cleaning each partial scan (floor, turntable) before alignment is consistently advised; a floor plane left in both halves can pull ICP into aligning the floors instead of the object.

### Gaps

- MeshLab's Align tool (point-based glueing plus ICP) is widely used for this, but no MeshLab documentation was fetched in this session.
- No source measured how much overlap automatic alignment needs on hand-held or webcam-quality scans specifically; the 10 to 30 percent figures are forum reports for Revopoint hardware.
- How Polycam merges captures (if it does) could not be checked.
