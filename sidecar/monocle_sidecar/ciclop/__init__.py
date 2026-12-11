"""The Ciclop laser scanner: its calibration, triangulation, and calibration
fitting. The board is driven by the app; the sidecar receives what the app
measured (laser stripe pixels per turntable angle, chessboard images) and does
the geometry.

Units are millimeters in the camera frame (OpenCV axes: x right, y down, z
forward) and in the platform frame (z up the turntable axis, origin on the
platform surface at the axis). The approach follows the Horus software's
published method (bq, GPL); this is an independent implementation.
"""
