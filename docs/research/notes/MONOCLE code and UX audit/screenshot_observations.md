# Observations from fresh screenshots (v1.1.1, built from main 01c2cd1)

Captured with a Playwright harness (fake camera, synthetic run) into
ux-shots/ at 1440x847 CSS px.

1. First launch (00): the first thing in the sidebar is a 4-step stepper (Preset,
   Camera, Capture, Reconstruct) with "Preset" as NOW. The camera controls
   (device select, Start camera) are below the fold at the bottom of the
   sidebar. The main canvas says "Select a device and start the camera" but the
   control to do so is not visible without scrolling.
2. Sidebar order, top to bottom: stepper, Scan preset (2 cards + Capture color +
   Output select), Advanced disclosure (Depth model, Quality, Compute device,
   DA3 pack, Diagnostics with "Run synthetic test"), Camera card, Import card,
   Your machine card, Reconstruct card, a second Diagnostics disclosure. The
   primary action (Reconstruct) is the last card in a long scrolling column.
3. Preset cards leak engineering detail: "Runs: Walk-around (Depth Anything V2)"
   plus BALANCED / COLOR chips that duplicate the Capture color checkbox and
   the Quality select. The Object scan copy says "Walk the camera around an
   object", which a laptop webcam user cannot do; the realistic desktop flow is
   rotating the object in front of a fixed camera, and nothing guides that.
4. Output select says "Mesh: Watertight and printable. Works with any model."
   The pipeline is TSDF + cleanup with no Poisson or hole fill, so watertight is
   not guaranteed. Overclaim.
5. Running the synthetic diagnostic mutates the user's real settings: after it,
   Advanced > Depth model stays "Synthetic sphere (no models)" and Capture color
   is unchecked, and the stepper collapses from 4 steps to 2 (Preset,
   Reconstruct). The Object scan card still reads "Runs: Walk-around (Depth
   Anything V2)", contradicting the Advanced select. State leak from a
   diagnostic into user config.
6. "Your machine" card says "CPU only reconstruction" and lists DA3 as SLOW and
   walk-around as OK. On this same machine onnxruntime 1.19.2 reports
   CoreMLExecutionProvider available (verified), so the advisor's premise is
   wrong; the app just never uses CoreML.
7. DA3 pack row: "Depth Anything 3 needs macOS 14 or newer" (honest) but the
   Live depth tab still offers a Depth Anything 3 toggle, and the machine card
   still lists DA3 (multi-view) as an option. Mixed messages.
8. Tabs Camera / Live depth / 3D Preview: live depth is a separate tab instead
   of an overlay or split on the capture view, so the user cannot see depth
   quality while capturing. 3D Preview is disabled until a result exists.
9. 3D Preview after a result: only Shaded/Wireframe/Points, Light bg, Reset
   view. No crop/bounding box, no floor removal, no scale or units readout in
   view, no export button in the viewer (save lives elsewhere in sidebar).
10. Two "Diagnostics" sections exist (one inside Advanced, one at sidebar bottom).
11. Status shown three times: header pill (Engine Ready), stepper, footer
    ("camera on / engine ready").
