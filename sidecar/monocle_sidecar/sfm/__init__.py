"""Structure from motion: camera poses from the photos themselves, with COLMAP.

Two jobs use it:

- **refine**: Depth Anything 3 guesses every camera's pose; matching SIFT
  features across the photos and bundle-adjusting those poses tightens them.
  The refined poses then go back into DA3 as known poses for a second pass
  (``tracking/multiview_object.py``). Optional, on by default.
- **map**: no poses at all; COLMAP finds them from scratch. This is the
  photogrammetry engine where Apple's Object Capture is not available
  (``photogrammetry/``).

Both estimate pose from colour features only, never from depth, a TSDF or
ICP, so they sit inside the project's pose rule.

pycolmap ships its own OpenMP runtime, and loading it next to Open3D's or
OpenCV's aborts the process. So COLMAP always runs in a child process:
:mod:`.job` is that process, :mod:`.client` starts it and reads its answer,
and :mod:`.refine` holds the pose maths that runs back in the sidecar.
"""
