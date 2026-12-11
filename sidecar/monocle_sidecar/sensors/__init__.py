"""Live depth sensors: measured depth read straight from a device.

Each sensor module talks to one driver stack and hands out
:class:`~monocle_sidecar.sensors.frames.DepthFrame` values. Nothing here
writes sessions or fuses; capture and fusion read these frames.
"""
