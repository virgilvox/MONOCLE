# MONOCLE UI/UX against the 3D scanning field

Scope: the renderer at `apps/desktop/src/renderer/src/` on main (01c2cd1, v1.1.1), the fresh screenshots in `ux-shots/` (00, 01, 02, 06 viewed), the coordinator's `screenshot_observations.md` (each item checked against code below), and web research on how other scanners structure capture, processing, review and export. `docs/UX-AUDIT.md` covered visual identity, tokens, focus rings, contrast and the sidebar regrouping, and `docs/DESIGN.md` shows those were done. None of that is repeated here. This audit is about flow, information architecture and missing features.

## Does the UI/UX make sense? (the blunt verdict)

### Takeaway

Not as a scanning product. The visual layer looks polished. The flow underneath is an engineering control panel: one long scrolling sidebar of about ten cards in pipeline order, model names on the first screen, the camera control below the fold, and the main action (Reconstruct) at the bottom. Review stops at "look at it". The Object scan preset tells a laptop-webcam user to "walk the camera around an object", and the default engine relies on the scene staying static. Most desktop webcam users will turn the object instead, so the instructions describe a capture style they can't follow, and the style they will use is one the tracker probably can't handle.

### Cited Findings

- First screen: the stepper's first item is "Preset", marked NOW. The preset cards show "Runs: Walk-around (Depth Anything V2)". The camera card sits below the fold even though the empty viewport says "Select a device and start the camera to preview" (screenshot 00-first-launch.png). The code confirms the order: `App.vue:253-328` renders WorkflowStepper, ScanPresetPicker, AdvancedControls, DeviceSelect, CaptureControls, ImportMedia, MachineAdvisor, ReconstructPanel, then a second "Diagnostics" Disclosure (`App.vue:331`).
- The stepper starts on a decision the user doesn't need to make. `useWorkflowSteps.ts:15-23` makes 'preset' the active step until the camera is on, but a default preset is already selected (`presets.ts:63`).
- Copy assumes the camera moves: "Walk the camera around an object" (`presets.ts:33`), and the HUD says "Start moving around the subject" and "Keep circling" (`CaptureHud.vue:40-41`).
- The default engine tracks ORB features on the whole frame with no object mask: `orb.detectAndCompute(image, None)` (`sidecar/monocle_sidecar/pose/visual_odometry.py:163`), followed by an essential matrix fit on those matches (`visual_odometry.py:187-193`).
- Apple's guided capture pauses and shows an arrow when the object leaves the frame, and tells the user to slow down when they move too fast ([WWDC23 Meet Object Capture for iOS](https://developer.apple.com/videos/play/wwdc2023/10191/)). RealityScan's flow is capture, review, crop box, process, then view/edit/export ([RealityScan Step by Step Guide](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide)).

### Inferences

- Someone rotating an object in front of a fixed webcam gives the VO a static background that dominates the feature matches. The recovered camera motion will be near zero while the object's appearance changes, so fusion smears or collapses. This is inferred from the unmasked ORB call. It has not been tested here and needs a real capture to confirm.
- In layout terms, the app is a settings page with a viewport beside it, where it should be a capture flow with optional settings.

### Gaps

- No usability test data or analytics exist for MONOCLE. The verdict comes from code reading, screenshots and comparison with other apps.

## How leading scanners design capture, processing and review

### Takeaway

The successful apps share one skeleton: pick a mode (with object size at most), capture under live guidance with auto-capture, review the coverage, crop to a box, process with a progress state, then edit, scale and export from the model view. They hide model choice, compute device and checkpoints completely. The only processing choice they expose is a plain speed-versus-detail switch, and it comes after capture.

### Cited Findings

**Capture guidance**

- Apple Object Capture: auto-capture picks sharp, well-exposed shots, and a dial shows which angles are covered. Apple suggests filling the dial from all angles. Guidance covers lighting, motion speed, distance and framing. If the object leaves the view, capture pauses and an arrow points back ([WWDC23 session 10191](https://developer.apple.com/videos/play/wwdc2023/10191/)).
- Apple recommends flipping rigid objects and scanning in three orientations, or capturing from three heights when flipping isn't possible. `ObjectCaptureSession` has an API to pause and prompt for a flip pass ([WWDC23](https://developer.apple.com/videos/play/wwdc2023/10191/?time=498); [beginNewScanPassAfterFlip](<https://developer.apple.com/documentation/realitykit/objectcapturesession/beginnewscanpassafterflip().md>)).
- RealityScan: auto-capture is on by default with a manual toggle. A point cloud is drawn over the live camera after about 20 images, with low-coverage areas in red ("the greener, the better"). It tells users to "make circles and arches around the object at multiple heights" with at least half of each image showing the object. Captures are capped at 300 images ([Step by Step Guide](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide); [Capture Screen](https://dev.epicgames.com/documentation/realityscan-mobile/realityscan-camera-view)).
- Scaniverse: New Scan, then pick Small, Medium or Large object. Red stripes over the camera fade as coverage fills in ([Scaniverse support](https://scaniverse.com/support)).
- Revopoint Revo Scan: a distance bar goes green, yellow or red for too close or too far. Tracking loss is mostly blamed on working distance. Recovery advice is to return to the last area that tracked well ([Revopoint blog on tracking loss](https://global.revopoint3d.com/blogs/blog/how-to-avoid-tracking-loss-during-3d-scans); [Revopedia RevoScan 5 functions](https://revopedia.revopoint3d.com/en/Revoscan/Revoscan5metrox/Softwarefunctions)).
- Skanect (desktop, sensor-based) is the closest desktop precedent. Its tabs are Prepare (scene type and bounding box), Record, Reconstruct, Process (cleanup and colorize) and Share (export). All3DP calls a turntable "optional but recommended" because turning the object is easier than moving the sensor ([All3DP: How to 3D scan with Skanect](https://all3dp.com/2/how-to-3d-scan-with-skanect/); [Structure support: Skanect settings](https://support.structure.io/article/388-what-do-all-of-these-settings-do)).

**Review and edit**

- RealityScan: after capture you review the point cloud and can go back to capture more, then a "Reconstruction Region" crop box with corner and edge handles and a rotation slider. Anything outside it isn't reconstructed. Mesh crop is also available after processing and doesn't touch the original ([Step by Step Guide](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide)). Release 1.8 added mesh cleanup tools ([App Store listing](https://apps.apple.com/us/app/realityscan-3d-scanning-app/id1584832280)).
- Polycam: crop with box handles, a Rescale tool that sets real-world size, and measurement tools ([Polycam crop](https://learn.poly.cam/hc/en-us/articles/29647360522516); [Polycam rescale](https://learn.poly.cam/hc/en-us/articles/31430181212948); [Polycam measure](https://learn.poly.cam/hc/en-us/articles/29647317758100)). Engineering.com's review found a tripod object scan "captured more of the office than the object" and said Polycam needs better guidance for isolating the object ([Engineering.com](https://www.engineering.com/?p=46266)).
- Creality Scan: a point cloud editor runs right after scanning to delete unwanted parts, with undo, redo and cancel. Meshing exposes face count, smoothness and an explicit "fill holes / close model" option, plus manual hole fill that shows holes to be filled in green and skipped ones in red. Its docs warn that watertight fill doesn't reconstruct large missing areas accurately ([Creality software manual](https://wiki.creality.com/en/3d-scanner/sermoon-series/software-manual); [Creality mesh repair](https://wiki.creality.com/en/3d-scanner/crealityscan/mesh-repair)). For turntable mode you scan the empty turntable first to initialize it ([Creality Otter tutorial](https://wiki.creality.com/en/3d-scanner/cr-scan-otter/tutorial)).
- KIRI Engine: a mesh editor removes unwanted areas ([KIRI Photo Scan](https://kiriengine.app/features/photo-scan)).

**Processing and projects**

- Scaniverse offers Speed, Area or Detail processing after capture. Raw data can be kept and reprocessed later, and processing is on-device ([Scaniverse support](https://scaniverse.com/support)).
- RealityScan project cards move through Unprocessed, Processing and Processed. You name the project at the process step ([Step by Step Guide](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide)).

**Progressive and staged disclosure**

- NN/g: show only the few most important options at first. Staged disclosure (wizards) fits tasks that split into steps with little interaction between them, and fits badly when steps depend on each other ([NN/g Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/)).

### Inferences

- None of the apps surveyed shows a model name, checkpoint size, license or compute device in the main flow. The only processing knob they expose is a plain speed-versus-detail choice, made after capture.
- Capture to reconstruct to review is close to linear, so it suits staged disclosure. MONOCLE's settings (preset, output, model, checkpoint) depend on each other, so they should be resolved by the app and not split across steps for the user to work out.

### Gaps

- I didn't fetch Luma, Meshroom or Shining3D EinScan docs directly. Luma has moved toward splats and video, and Meshroom is a node-graph pipeline tool, so neither is a strong precedent for a consumer capture flow. EinScan's turntable flow appears to match Creality's (initialize the turntable, auto-rotate, align), but I didn't confirm that from its own docs.
- I didn't confirm Scaniverse's exact definitions of Speed, Area and Detail.

## MONOCLE's actual flow, from the code (with screenshot observations verified)

### Takeaway

At least 3 actions and 4 visible decisions come before the first frame is captured, and Start camera is below the fold. Technical jargon shows up on the first screen. Capture feedback is better than most of the app. After capture the user has to scroll to Reconstruct, and after reconstruction the only actions are view and save. Ten of the coordinator's eleven screenshot observations hold up in code, and three are worse than described. Observation 6 (CoreML) is only partly verifiable from the code.

### Cited Findings

**Path to a first scan (default Object scan)**

1. App opens on the Camera tab with an empty viewport. Engine reads "Starting" in the header pill and also in the footer (screenshot 00; `App.vue:166-170`, `StatusBar.vue:17-19`).
2. Visible decisions before any capture: preset card (2 options, `ScanPresetPicker.vue:69-90`), the "Capture color" checkbox (`:94-97`), the Output select with 4 options (`OutputSelect.vue:65-74`), and the "Live reconstruct (experimental)" checkbox (`CaptureControls.vue:33-41`). Advanced is collapsed and holds 4 more selects plus the DA3 pack (`AdvancedControls.vue:74-115`).
3. Actions: scroll, choose a camera from the dropdown, click Start camera (`DeviceSelect.vue:27-42`), then scroll to Capture and click Start scan (`CaptureControls.vue:46-49`). Then capture, Stop scan, scroll to Reconstruct (`ReconstructPanel.vue:140`), wait, pick a format, Save (`:200-208`).

- Reconstruct never starts on its own after Stop scan. `endScan` only closes the session (`stores/capture.ts:151-155`).

**Count of UI surfaces**

- Stage tabs: 3, Camera, Live depth and 3D Preview (`useStageTabs.ts:14-18`).
- Sidebar cards and disclosures: WorkflowStepper, Scan preset, Advanced, Camera, Capture, Import, Your machine, Reconstruct, Diagnostics, plus the conditional UpdateBanner and EngineAlert (`App.vue:246-339`). That is 9 always-present blocks.
- Form controls in the sidebar with Advanced open: 2 preset cards, 2 checkboxes, 6 selects (Output, Depth model, Model size, Quality, Compute device, Camera, Save as), plus about 10 buttons.
- Engine status appears in 3 places: header pill, the footer's "engine ready", and Diagnostics > EngineStatus (`App.vue:166`, `StatusBar.vue:19`, `App.vue:333`). The coordinator's #11 is confirmed, except that the stepper shows workflow state, not engine state.

**Jargon in the main flow (outside Advanced)**

- "Runs: Walk-around (Depth Anything V2)" and "Depth Anything V2 (single frame)" on the preset cards (`ScanPresetPicker.vue:84`, `scanEngine.ts:35-40`).
- Output options "Point cloud (needs Depth Anything 3)", "Gaussian splat (needs Giant)" and "COLMAP model" (`OutputSelect.vue:51-55`, `outputs.ts:35-54`). Picking one of these needs a 3 GB download plus a checkpoint change in Advanced, so a basic-looking select is gated on two expert actions.
- "Live reconstruct always runs the live walk-around engine, regardless of the depth model selected" (`CaptureControls.vue:42-45`).
- The "Your machine" card sits in the Workflow group, not Diagnostics (`App.vue:314`). It lists DA3 as SLOW and walk-around as OK and says "Faster than DA3" (`capability.ts:80-94`, screenshot 06).
- Advanced shows "Model size: Base (Apache-2.0) / Large (non-commercial, slower) / Giant (non-commercial, slowest)" (`outputs.ts:14-18`) and "Compute device" (`ComputeDeviceSelect.vue:33`).
- Live depth tab has a model picker toggling "Depth Anything V2 / Depth Anything 3" (`LiveDepthView.vue:300-312`, `liveDepthModel.ts:75,88`).

**Capture feedback (the strong part)**

- The keyframe gate scores sharpness (variance of Laplacian) and motion (mean absolute pixel difference), thresholds `minMotion 3.5` and `maxMotion 42` (`useKeyframeGate.ts:38-43`). The HUD maps this to plain text such as "Too blurry, hold the camera still" and "Moving too fast, slow down", shows a frame count against 40, a coverage bar, and a "focus" number (`CaptureHud.vue:21-73`). A manual "Capture this frame" override exists (`CaptureControls.vue:50-53`).
- What it lacks compared with the field: the "coverage" bar is only frames divided by target (`CaptureHud.vue:16-19`) and knows nothing about angles. There is no framing or distance cue and no object-out-of-frame warning. Tracking-lost can't be detected live because pose only runs in the sidecar after capture. The "focus 57" readout is a raw number with no meaning to a user (`CaptureHud.vue:71-73`).

**After reconstruction**

- Progress is good: a bar, the stage name, percent, elapsed time, ETA and Cancel (`ReconstructPanel.vue:150-175`).
- The result shows vertex and triangle counts, a size in mm marked "estimated. Rescale in your slicer if needed." (`ReconstructPanel.vue:183-198`), a Save-as select with up to 8 formats, Save, and Reveal in Finder (`:62-107`, `:200-216`).
- The 3D Preview toolbar has Shaded, Wireframe, Points, a background toggle and Reset view, and nothing else (`ViewerToolbar.vue:21-75`, screenshot 01). Coordinator #9 is confirmed.
- The tab auto-jumps to the preview when the result lands (`useStageTabs.ts:81-86`), but the Save button stays in the sidebar at the very bottom.

**Errors**

- Reconstruct errors are mapped to plain sentences (`lib/errors.ts:33-49`), and the engine failure gets a restart card (`EngineAlert.vue:22-35`). That is good. But some error text sends the user to jargon fixes, for example "Choose it in Advanced" for the giant checkpoint (`errors.ts:42-43`) and "a faster method in Advanced" (`errors.ts:38-39`).
- The disabled-Reconstruct hint says "Capture at least one frame, or pick the synthetic preset" (`ReconstructPanel.vue:145-147`, screenshot 06). Synthetic isn't a pickable card any more (`presets.ts:67`), so the hint points to something that doesn't exist.

**Screenshot observations verified**

- #1, #2: confirmed (`App.vue:253-328`).
- #3: confirmed. The tags duplicate controls (`ScanPresetPicker.vue:85-88` against `:94-97` and `AdvancedControls.vue:99-106`).
- #4: confirmed and worse than stated. `cleanup.py:44` defaults `fill_holes=False`, and no caller in `sidecar/monocle_sidecar` passes `fill_holes=True` (grep returns nothing), so hole filling never runs. "Watertight and printable" (`outputs.ts:35`) is an unbacked promise.
- #5: confirmed and worse. `onRunSynthetic` calls `capture.selectPreset('synthetic')` (`App.vue:138-142`), and `selectPreset` calls `resetOverrides()` (`stores/capture.ts:90-94`). So the diagnostic both switches the preset and silently wipes every Advanced override the user had set. Nothing restores the previous preset. In that state no card is highlighted, the stepper drops to 2 steps both checked while the camera is on (`useWorkflowSteps.ts:29-33`; screenshot 02), and Capture shows "This preset needs no camera capture" (`CaptureControls.vue:60-64`).
- #6: partly verifiable. `describeMachine` reports only `profile.torchDevice` (`capability.ts:149-151`), so "CPU only reconstruction" reflects torch, not the onnxruntime providers the default walk-around actually runs on. The CoreML provider check is the coordinator's and I didn't reproduce it.
- #7: confirmed. The Live depth picker always offers DA3 (`liveDepthModel.ts:88`, separate in-browser ONNX weights), while the DA3 pack says it is unavailable on macOS < 14. These are two different DA3 artifacts with the same label.
- #8: confirmed. Live depth is its own tab (`App.vue:220-226`) and isn't shown during capture.
- #10: confirmed. "Diagnostics" appears inside Advanced (`AdvancedControls.vue:124-131`) and again as a sidebar disclosure (`App.vue:331`).

### Inferences

- Start camera has to be clicked on every launch (`App.vue:82-91` lists devices but doesn't start one). Every comparable app opens the camera as soon as you enter capture.
- The HUD guidance is the one part of the app that already behaves like the field (plain-language motion and blur cues). It needs framing, distance and turn-angle cues, not a redesign.

### Gaps

- I didn't view 03-live-depth.png or 05-advanced-open.png. The Live depth and Advanced findings come from code.
- I didn't measure how a real (non-fake) capture session behaves, for example how often the gate rejects frames on a laptop webcam.

## Does the information architecture match the task or the engineering?

### Takeaway

It follows the engineering. The sidebar is the pipeline config in pipeline order (preset → backend → device → camera → capture → import → machine → reconstruct → save). The stage tabs are the three render surfaces (camera feed, browser depth model, Three.js mesh), not task phases. The field organizes by task: Capture, Review/Crop, Process, Edit/Export, with settings out of sight.

### Cited Findings

- The tabs are named after render surfaces: "Camera / Live depth / 3D Preview" (`useStageTabs.ts:14-18`). Skanect, the closest desktop precedent, names its tabs after task phases: Prepare, Record, Reconstruct, Process, Share ([All3DP Skanect guide](https://all3dp.com/2/how-to-3d-scan-with-skanect/)).
- RealityScan's sequence is Capture, Review, Crop box, Process, View/Edit/Export, each on its own screen with one primary button ("Next step", "Ready to Process", "Process Project") ([Step by Step Guide](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide)).
- MONOCLE's stepper adds a fourth view of state but isn't navigation. It is a passive `<ol>` with no click handlers (`WorkflowStepper.vue:24-33`), and it has no Review or Export step (`useWorkflowSteps.ts:26-33`).
- Import, which is really an alternative capture source, sits as a separate card between Capture and Reconstruct (`App.vue:307-313`) and starts reconstruction on its own (`App.vue:144-150`).

### Inferences

- The view and the controls for each phase are split between the stage and the sidebar. In capture, the camera is on the left and Start scan is two scrolls down on the right. In review, the mesh is on the left and Save is at the bottom right.
- The Live depth tab is a tech demo. It doesn't feed the scan, so as a peer tab it suggests a capture mode that doesn't exist.

### Gaps

- None material.

## Which core features are missing compared with the field?

### Takeaway

Seven are missing that matter: a crop or bounding box, floor or background removal, real hole fill or a watertight option, scale setting, a project or scan history with reprocessing, object-aware capture guidance (framing, distance, angle coverage, flip pass), and a turntable mode. A before/after compare and any mesh editing beyond crop are lower priority.

### Cited Findings

- **Crop / reconstruction region:** RealityScan (before processing), Polycam and KIRI (after), Skanect (bounding box in Prepare) all have one ([RealityScan](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide); [Polycam crop](https://learn.poly.cam/hc/en-us/articles/29647360522516); [KIRI](https://kiriengine.app/features/photo-scan); [All3DP Skanect](https://all3dp.com/2/how-to-3d-scan-with-skanect/)). MONOCLE: none (`ViewerToolbar.vue:21-75`).
- **Background isolation:** KIRI's Auto Object Masking "detects the contours of an object" and also lets the object move during capture ([KIRI FAQ](https://www.kiriengine.app/faq/what-is-auto-object-masking); [KIRI App Store](https://apps.apple.com/us/app/kiri-engine-3d-scanner-lidar/id1577127142)). Apple's masking "reduces the number of landmarks... produces a more accurate 3D model" ([Apple forums](https://developer.apple.com/forums/thread/718215)). MONOCLE: no mask anywhere in capture or pose (`visual_odometry.py:163`).
- **Hole fill / watertight:** Creality exposes it as a checkbox and a manual tool and warns about large gaps ([Creality mesh repair](https://wiki.creality.com/en/3d-scanner/crealityscan/mesh-repair)). MONOCLE: the code exists but is never called (`fusion/cleanup.py:44,89-96`), while the UI promises "Watertight" (`outputs.ts:35`).
- **Scale:** Polycam has a Rescale tool for real-world dimensions ([Polycam rescale](https://learn.poly.cam/hc/en-us/articles/31430181212948)). MONOCLE shows an estimated mm box and sends the user to the slicer (`ReconstructPanel.vue:195-198`). A monocular depth scale is the least trustworthy number in this pipeline, so a "set one known dimension" control matters more here than in LiDAR apps.
- **Project history / reprocess:** Scaniverse keeps raw data for reprocessing, and RealityScan keeps project cards with a processing state ([Scaniverse](https://scaniverse.com/support); [RealityScan](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide)). MONOCLE: `beginScan` clears the previous result and frames (`stores/capture.ts:136-145`). There is no list of past scans, and no way to rerun the same frames on another quality setting from the UI except by hitting Reconstruct again before starting a new scan.
- **Coverage, flip and multi-height guidance:** Apple's dial plus the three-orientation flip ([WWDC23](https://developer.apple.com/videos/play/wwdc2023/10191/?time=498)), RealityScan's red/green point cloud and "circles and arches at multiple heights" ([RealityScan](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide)), Scaniverse's fading stripes ([Scaniverse](https://scaniverse.com/support)). MONOCLE: a frame counter dressed up as a coverage bar (`CaptureHud.vue:16-19,63-68`).

### Inferences

- The cheapest high-value additions are crop-to-box in the viewer (fixes floor and table debris, the most common photogrammetry complaint) and setting one known dimension for scale. Both are client-side mesh operations in `MeshViewer.vue` plus one sidecar re-export call.
- A before/after compare is a nice-to-have. None of the main apps leads with it.

### Gaps

- I didn't benchmark how often MONOCLE outputs actually include floor or table geometry. Screenshot 01 shows only the synthetic sphere.

## Desktop + webcam: move the camera or rotate the object?

### Takeaway

The copy assumes the camera moves around the object ("walk the camera"). On a desktop with a laptop or monitor-mounted webcam the natural and repeatable flow is the reverse: the object turns in front of a fixed camera, by hand or on a lazy Susan. That should be the default instruction. Supporting it needs either an object mask before pose estimation, or a dedicated turntable mode that assumes rotation about one axis. The current static-scene VO will probably fail on it.

### Cited Findings

- MONOCLE copy: "Walk the camera around an object" (`presets.ts:33`). The HUD says "Start moving around the subject" and "Keep circling" (`CaptureHud.vue:40-41`). Machine notes say "Good for a walk-around capture" (`capability.ts:93`).
- The project's own architecture lists a turntable method ("Fixed camera, known step angles for pose, object on a motor") as a separate future path (`docs/architecture.md:41`, `docs/roadmap.md:189`). The pose seam is designed to accept "a turntable's known angles" (`pose/pipeline.py:13-14`). The identity pose estimator is "the correct answer only when the camera never moves (a turntable..." (`pose/identity.py:4`).
- Skanect guidance: a turntable is "optional but recommended" because it is easier than moving the sensor ([All3DP](https://all3dp.com/2/how-to-3d-scan-with-skanect/)).
- KIRI turntable tutorial: use Photo Scan mode with a capture interval timer, at least three full rotations, from different heights and distances, with Auto Object Masking on ([KIRI turntable tutorial](https://www.kiriengine.app/tutorial/how-to-scan-with-a-turntable)).
- Apple: rotating the object is supported in the older PhotogrammetrySession path with masking, and guidance is to use a turntable whose surface contrasts with the object. The newer guided move-around capture does not support turntables ([Apple forums thread 731599](https://developer.apple.com/forums/thread/731599); [thread 718215](https://developer.apple.com/forums/thread/718215)). Apple prompts a flip for a second pass ([beginNewScanPassAfterFlip](<https://developer.apple.com/documentation/realitykit/objectcapturesession/beginnewscanpassafterflip().md>)).
- Creality turntable mode scans the empty turntable first to initialize it, then rotates automatically ([Creality Otter tutorial](https://wiki.creality.com/en/3d-scanner/cr-scan-otter/tutorial)).
- Webcam-specific precedent is thin. Vi3Dim (Windows) captures an object rotating in front of a webcam ([Softpedia listing](https://www.softpedia.com/get/Multimedia/Graphic/Graphic-Capture/vi3dim.shtml)). Qi Pan's ProFORMA research prototype built models from a webcam while the object was rotated by hand ([Core77](https://www.core77.com/posts/15315/unbelievable-software-turns-average-webcam-into-3d-scanner-15315)). Both are dated, so treat them as proof the interaction works, not as current products.

### Inferences

- Default instruction: "Keep the camera still. Place the object on a plain, contrasting surface (a lazy Susan helps). Turn it slowly through a full circle, then tilt or flip it and turn again." Keep "move the camera" as a secondary mode for USB webcams on a cable.
- The keyframe gate measures motion as whole-frame mean pixel change (`useKeyframeGate.ts:73-77,118`). With a fixed camera and a small object, rotation may never reach `minMotion 3.5` because the static background drags the mean down. The user would be stuck on "Move to a new angle". This needs a test. Computing the gate on a centre crop or object mask would fix it either way.
- The cheapest pose fix for turntable mode: segment the object (or use a centre ROI chosen during a framing step), run ORB only inside the mask (`detectAndCompute(image, mask)`), and treat the result as camera orbiting a static object. That is the same trick that makes KIRI and Apple masking work. A stricter variant assumes constant-axis rotation and solves only for the angle.
- The framing step should be the one setup decision the user makes: draw or confirm a box around the object in the live feed. This gives the object mask for pose, the ROI for the gate, and the default reconstruction crop, so one interaction pays off three times.

### Gaps

- I couldn't verify that the walk-around backend fails on rotate-in-place captures without running one. That is the highest-priority test before changing the copy.
- I found no current, maintained webcam-plus-turntable consumer app with public UX docs.

## Proposed redesign: flow, screens, component changes, deletions

### Takeaway

Rebuild around four task screens (Capture, Process, Review, Export), with one primary button each and the viewport always central. Put setup in a first-run sheet, and move model, device and pack controls into a Settings window. Priority order: fix the false promises and state leaks (days), restructure the IA (a week or two), add crop, scale and turntable guidance (larger).

### Cited Findings

- The staged disclosure pattern fits linear tasks with independent steps ([NN/g](https://www.nngroup.com/articles/progressive-disclosure/)). RealityScan and Skanect both use per-phase screens with one forward action ([RealityScan](https://dev.epicgames.com/documentation/realityscan-mobile/RealityScan-Step-by-Step-Guide); [All3DP Skanect](https://all3dp.com/2/how-to-3d-scan-with-skanect/)). Scaniverse asks for object size up front and the processing mode after capture ([Scaniverse](https://scaniverse.com/support)).

### Inferences

**Target flow**

1. Launch → the camera auto-starts on the last-used device. A one-time "How will you scan?" sheet offers "Turn the object (camera stays still)", the default, and "Move the camera". The answer is remembered and can be changed from a small chip on the capture screen.
2. **Capture screen**: full-bleed camera, a framing box to drag around the object, one big Start button over the viewport, the HUD (guidance text, an angle-coverage ring for turntable mode, a distance and framing cue, a flip prompt at about 100%), an auto-capture toggle and a manual shutter. The camera picker moves to a small dropdown in the viewport corner. Import moves here as a secondary "Use a video or photos instead" link.
3. Stop → go straight to **Process**: one choice, "Fast / Detailed", with plain time estimates per the machine profile, a single Process button, and the existing progress, ETA and cancel block (move it out of the sidebar and over the viewport).
4. **Review screen**: the mesh viewport with crop box, "remove floor", "fill holes / make watertight" toggle (wired to `fill_holes`), "set a known dimension" (scale), and a "Rescan / add more frames" button that goes back to Capture with frames kept.
5. **Export**: big buttons by intent: "For 3D printing (STL / 3MF)", "With color (GLB)", "Other formats ▸" (PLY, OBJ, USDZ, splat, COLMAP). The real-size readout comes with them.
6. A **Scans** list (left rail or home) keeps sessions so they can be reprocessed.

**Priority 0: false promises and state bugs (small, do now)**

- `lib/outputs.ts:35`: drop "Watertight" or actually pass `fill_holes=True` in the mesh path. The second is better and makes the claim true.
- `App.vue:138-142`: the synthetic test must not call `capture.selectPreset`. Pass a one-shot backend override to `runReconstruction` and leave preset and overrides alone. Add a store test asserting that preset and overrides survive the synthetic run.
- `ReconstructPanel.vue:145-147`: remove "or pick the synthetic preset".
- `MachineAdvisor`: either report the onnxruntime execution providers the default path uses, or stop saying "CPU only reconstruction" (`capability.ts:149-151`).
- `presets.ts:33` and `CaptureHud.vue:38-41`: write the copy per capture style. Default to "Keep the camera still and turn the object slowly."
- `CaptureHud.vue:71-73`: replace the raw "focus 57" number with a sharp/soft indicator, or drop it.

**Priority 1: information architecture (medium)**

- Replace the stage tabs (`useStageTabs.ts`) with phase-driven screens: `CaptureScreen.vue`, `ProcessScreen.vue`, `ReviewScreen.vue`, `ExportScreen.vue` (new, each composing existing pieces). Keep a slim right panel per screen with only that phase's controls, so App.vue stops being the layout for everything.
- Make `WorkflowStepper.vue` the real navigation: clickable, steps Capture, Process, Review, Export, sitting in the header. Drop the "Preset" step.
- `ScanPresetPicker.vue`: delete the "Runs:" line (`:84`) and the quality and color tags (`:85-88`). Turn the two cards into the capture-style choice (turn object / move camera) plus a "Single photo (quick)" option. Move "Capture color" to Export, since the GLB vs STL choice already implies color. Move `OutputSelect.vue` out of pre-capture entirely: output products belong in Export or Settings.
- `AdvancedControls.vue`, `ComputeDeviceSelect.vue`, `Da3PackPanel.vue`, `MachineAdvisor.vue`, `CapabilityList.vue`, `EngineStatus.vue`: move them all into one Settings window (Engine and models / This machine / Diagnostics). This removes the duplicate Diagnostics. Keep only "Fast / Detailed" in Process, and offer the DA3 download contextually there ("Detailed needs a 3 GB download") when it isn't installed.
- `DeviceSelect.vue`: auto-start the camera on mount with the last device (`App.vue:82-91`), and shrink to an in-viewport dropdown.
- `CaptureControls.vue`: move Start/Stop and the shutter over the viewport. Delete the "Live reconstruct (experimental)" checkbox and its engine note (`:33-45`) from the main flow. If live reconstruct proves out, make it the default preview during capture. If not, put it in Settings.
- `LiveDepthView.vue`: stop making it a peer tab. Either use it as an optional overlay or picture-in-picture on the capture screen (useful as a "the model can see your object" check), or move it to Settings > Diagnostics. Remove the DA2/DA3 picker from the user surface (`:300-312`).
- `ImportMedia.vue`: turn it into a secondary link on the capture screen that leads into Process, not a straight-to-reconstruct card.
- `StatusBar.vue` and the header engine pill (`App.vue:166-170`): keep one. Show engine state only when it blocks the user (EngineAlert already does that).
- `ReconstructPanel.vue` is about 330 lines doing run, progress, result stats and save. Split it into `ProcessProgress.vue` (the existing `:150-175` block) and `ExportPanel.vue` (`:62-216`). Use intent-named buttons instead of the 8-item select.

**Priority 2: features the field treats as table stakes (larger)**

- Framing box in `CameraView.vue`, used as the gate ROI in `useKeyframeGate.ts` and passed to the sidecar as the object mask for `visual_odometry.py:163` and as the default crop.
- Turntable capture mode: angle-coverage ring in `CaptureHud.vue` (needs a light pose estimate in the renderer or sidecar streaming), a "flip the object" prompt at the end of the first pass (the Apple pattern).
- Review tools in `MeshViewer.vue` / `ViewerToolbar.vue`: crop box, "remove ground plane", "fill holes", "set dimension". Re-export through one sidecar call that applies the edits.
- Scan history: persist sessions (frames plus result) and add a `ScanLibrary.vue` list with reprocess and delete.

**Delete outright**

- The "Runs:" line and tag chips on preset cards. The second Diagnostics disclosure, or the one inside Advanced. The pre-capture Output select. The Live depth tab as a peer tab. The DA2/DA3 toggle in the live view. The "Live reconstruct (experimental)" checkbox in the main flow. The `MachineAdvisor` card from the workflow group. The duplicate engine status (footer or header pill). The "pick the synthetic preset" hint.

### Gaps

- Effort estimates are rough and assume the existing store and sidecar contracts stay. The crop, scale and fill-holes re-export needs a new sidecar RPC that I haven't designed.
- The turntable recommendation depends on the untested inference that the current VO fails on a rotating object with a static background. Validate that with a real capture before reworking guidance.
