"""Photogrammetry: a textured model from ordinary photos, no depth model.

Two engines, chosen by :mod:`.engines`:

- **apple** (:mod:`.object_capture`): Apple's Object Capture, run through
  the app's small Swift helper (``apps/desktop/native/objcap``). macOS 12
  or later on Apple silicon, or an Intel Mac with a 4 GB AMD GPU. It makes
  the best meshes MONOCLE has measured from photos, with a baked texture,
  but takes no camera poses and gives none back.
- **colmap** (:mod:`.colmap_engine`): every platform. COLMAP finds the
  cameras from matched features (``sfm/``); depth comes from Depth
  Anything 3 run at those cameras when the DA3 pack is installed, or from
  Depth Anything V2 fitted to COLMAP's sparse points otherwise; the depth
  is fused like any other scan. Vertex colour, no texture.

Both need a moving camera around a still object with plenty of overlap:
photogrammetry matches the same surface points between photos, so a
turntable in front of a still room confuses it.
"""
