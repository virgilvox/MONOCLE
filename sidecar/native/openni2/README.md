# OpenNI2 for depth sensors

`build.sh` builds OpenNI2 for macOS on Apple Silicon with the PS1080 driver,
patched to open the Orbbec Astra (`2bc5:0401`) and Astra Pro (`2bc5:0403`).
The result goes to `dist/` (git-ignored), where
`monocle_sidecar/sensors/openni2.py` finds it. `MONOCLE_OPENNI2_DIR` points
the sidecar at another build.

```
sidecar/native/openni2/build.sh            # JOBS=4 to build faster
MONOCLE_HW_DEPTH=1 .venv/bin/python -m pytest tests/test_sensors_hardware.py
```

Measured on an Astra Pro (firmware 5.8.22) through two USB hubs on an M1 with
macOS 12: no root, no kext; 640x480 depth at 30 fps; ConstShift 200, so the
Orbbec shift branch in the patch is not used on this unit. Color is the
separate UVC camera, read like any webcam. The firmware mirrors depth unless
told not to, and the sensor re-enumerates on USB for about a second after a
program releases it.

What the patch changes, and where each piece came from, is in `NOTICE`. Not
done yet: Linux and Windows builds, and signing these libraries into the
packaged app.
