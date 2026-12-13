"""Depth from an OpenNI2 sensor (Orbbec Astra, Astra Pro, PrimeSense) via ctypes.

Binds the handful of OpenNI2 C API calls MONOCLE needs instead of a third-party
wrapper. The library is the one ``sidecar/native/openni2/build.sh`` produces:
``libOpenNI2.dylib`` loads its drivers from ``OpenNI2/Drivers`` next to it.

Facts this relies on, measured on an Astra Pro (2bc5:0403, firmware 5.8.22):

- Depth only. The Astra Pro's color is a separate UVC webcam; OpenNI2 has no
  color stream for it.
- The firmware mirrors depth by default, so mirroring is switched off to match
  the color camera.
- The default mode is 320x240; 640x480 at 30 fps in millimetres is asked for.
- OpenNI2 changes the process's working directory while it loads drivers, so
  ``initialize`` puts it back.
- macOS has no hot-plug in OpenNI2: a sensor plugged in later needs a fresh
  :class:`OpenNI2` (shutdown, then initialize).
"""

from __future__ import annotations

import ctypes
import os
import time
from pathlib import Path
from typing import Any

import numpy as np

from .frames import DepthFrame, pinhole_from_fov

LIB_ENV = "MONOCLE_OPENNI2_DIR"
# The dev build's output, relative to the sidecar package.
DEV_DIST = Path(__file__).resolve().parents[2] / "native" / "openni2" / "dist"

API_VERSION = 2 * 1000 + 2  # ONI_CREATE_API_VERSION(2, 2)
STATUS_OK = 0
STATUS_TIME_OUT = 102
SENSOR_DEPTH = 3
PIXEL_FORMAT_DEPTH_1_MM = 100
STREAM_HFOV = 1
STREAM_VFOV = 2
STREAM_VIDEO_MODE = 3
STREAM_MIRRORING = 7
DEVICE_IMAGE_REGISTRATION = 5
REGISTRATION_DEPTH_TO_COLOR = 1
MAX_STR = 256

# Known depth sensors by USB id, for naming them in the UI.
KNOWN_SENSORS = {
    (0x2BC5, 0x0401): "Orbbec Astra",
    (0x2BC5, 0x0403): "Orbbec Astra Pro",
    (0x1D27, 0x0600): "PrimeSense Carmine",
    (0x1D27, 0x0601): "PrimeSense Carmine",
    (0x1D27, 0x0609): "PrimeSense Carmine",
}


class SensorError(RuntimeError):
    """The driver refused a call; the message carries OpenNI2's own reason."""


class _VideoMode(ctypes.Structure):
    _fields_ = [
        ("pixelFormat", ctypes.c_int),
        ("resolutionX", ctypes.c_int),
        ("resolutionY", ctypes.c_int),
        ("fps", ctypes.c_int),
    ]


class _DeviceInfo(ctypes.Structure):
    _fields_ = [
        ("uri", ctypes.c_char * MAX_STR),
        ("vendor", ctypes.c_char * MAX_STR),
        ("name", ctypes.c_char * MAX_STR),
        ("usbVendorId", ctypes.c_uint16),
        ("usbProductId", ctypes.c_uint16),
    ]


class _Frame(ctypes.Structure):
    _fields_ = [
        ("dataSize", ctypes.c_int),
        ("data", ctypes.c_void_p),
        ("sensorType", ctypes.c_int),
        ("timestamp", ctypes.c_uint64),
        ("frameIndex", ctypes.c_int),
        ("width", ctypes.c_int),
        ("height", ctypes.c_int),
        ("videoMode", _VideoMode),
        ("croppingEnabled", ctypes.c_int),
        ("cropOriginX", ctypes.c_int),
        ("cropOriginY", ctypes.c_int),
        ("stride", ctypes.c_int),
    ]


def library_dir(env: dict[str, str] | None = None) -> Path:
    """Where ``libOpenNI2`` lives: ``MONOCLE_OPENNI2_DIR``, else the dev build."""
    env = os.environ if env is None else env
    override = env.get(LIB_ENV)
    return Path(override) if override else DEV_DIST


def library_file(folder: Path) -> Path:
    names = {"darwin": "libOpenNI2.dylib", "win32": "OpenNI2.dll"}
    import sys

    return folder / names.get(sys.platform, "libOpenNI2.so")


def sensor_label(vendor_id: int, product_id: int, fallback: str) -> str:
    return KNOWN_SENSORS.get((vendor_id, product_id), fallback)


class OpenNI2:
    """The loaded OpenNI2 runtime. One per process; close it to rescan."""

    def __init__(self, folder: Path | None = None) -> None:
        folder = library_dir() if folder is None else Path(folder)
        path = library_file(folder)
        if not path.exists():
            raise FileNotFoundError(
                f"OpenNI2 is not available at {folder}: the Mac app for Apple Silicon ships it; "
                f"a developer checkout builds it with sidecar/native/openni2/build.sh or sets {LIB_ENV}."
            )
        self._lib = ctypes.CDLL(str(path))
        self._declare()
        self._open = False
        self._initialize()

    def find_devices(self, timeout_s: float = 4.0, poll_s: float = 0.5) -> list[dict[str, Any]]:
        """Connected sensors, waiting up to ``timeout_s`` for one to appear.

        OpenNI2 lists devices once, at initialize, and an Astra re-enumerates
        on USB for about a second after another program releases it. So an
        empty list is retried with a fresh initialize."""
        deadline = time.monotonic() + timeout_s
        while True:
            found = self.devices()
            if found or time.monotonic() >= deadline:
                return found
            time.sleep(poll_s)
            self._lib.oniShutdown()
            self._open = False
            self._initialize()

    def devices(self) -> list[dict[str, Any]]:
        """Connected sensors: uri, name, and USB ids."""
        array = ctypes.POINTER(_DeviceInfo)()
        count = ctypes.c_int(0)
        self._check(self._lib.oniGetDeviceList(ctypes.byref(array), ctypes.byref(count)), "list devices")
        try:
            found = []
            for i in range(count.value):
                info = array[i]
                vendor, product = int(info.usbVendorId), int(info.usbProductId)
                fallback = f"{info.vendor.decode(errors='replace')} {info.name.decode(errors='replace')}".strip()
                found.append(
                    {
                        "uri": info.uri.decode(errors="replace"),
                        "name": sensor_label(vendor, product, fallback),
                        "usbVendorId": vendor,
                        "usbProductId": product,
                    }
                )
            return found
        finally:
            self._lib.oniReleaseDeviceList(array)

    def open_depth(self, uri: str | None = None, width: int = 640, height: int = 480, fps: int = 30) -> DepthStream:
        """Open a sensor's depth stream, unmirrored, in millimetres."""
        if uri is None:
            listed = self.find_devices()
            if not listed:
                raise SensorError("No depth sensor is connected.")
            uri = listed[0]["uri"]
        return DepthStream(self, uri, width, height, fps)

    def close(self) -> None:
        if self._open:
            self._lib.oniShutdown()
            self._open = False

    def __enter__(self) -> OpenNI2:
        return self

    def __exit__(self, *_exc: Any) -> None:
        self.close()

    def _initialize(self) -> None:
        # OpenNI2 changes the working directory while it loads its drivers.
        cwd = os.getcwd()
        try:
            self._check(self._lib.oniInitialize(API_VERSION), "initialize")
        finally:
            os.chdir(cwd)
        self._open = True

    def _check(self, status: int, what: str) -> None:
        if status != STATUS_OK:
            reason = self._lib.oniGetExtendedError()
            text = reason.decode(errors="replace").strip() if reason else ""
            raise SensorError(f"OpenNI2 could not {what} (status {status}){': ' + text if text else ''}")

    def _declare(self) -> None:
        lib = self._lib
        handle = ctypes.c_void_p
        lib.oniInitialize.argtypes = [ctypes.c_int]
        lib.oniGetExtendedError.restype = ctypes.c_char_p
        lib.oniGetDeviceList.argtypes = [ctypes.POINTER(ctypes.POINTER(_DeviceInfo)), ctypes.POINTER(ctypes.c_int)]
        lib.oniReleaseDeviceList.argtypes = [ctypes.POINTER(_DeviceInfo)]
        lib.oniDeviceOpen.argtypes = [ctypes.c_char_p, ctypes.POINTER(handle)]
        lib.oniDeviceClose.argtypes = [handle]
        lib.oniDeviceCreateStream.argtypes = [handle, ctypes.c_int, ctypes.POINTER(handle)]
        lib.oniDeviceSetProperty.argtypes = [handle, ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
        lib.oniDeviceIsImageRegistrationModeSupported.argtypes = [handle, ctypes.c_int]
        lib.oniStreamDestroy.argtypes = [handle]
        lib.oniStreamStart.argtypes = [handle]
        lib.oniStreamStop.argtypes = [handle]
        lib.oniStreamSetProperty.argtypes = [handle, ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
        lib.oniStreamGetProperty.argtypes = [handle, ctypes.c_int, ctypes.c_void_p, ctypes.POINTER(ctypes.c_int)]
        lib.oniWaitForAnyStream.argtypes = [ctypes.POINTER(handle), ctypes.c_int, ctypes.POINTER(ctypes.c_int), ctypes.c_int]
        lib.oniStreamReadFrame.argtypes = [handle, ctypes.POINTER(ctypes.POINTER(_Frame))]
        lib.oniFrameRelease.argtypes = [ctypes.POINTER(_Frame)]


class DepthStream:
    """A running depth stream on one opened sensor."""

    def __init__(self, runtime: OpenNI2, uri: str, width: int, height: int, fps: int) -> None:
        self._runtime = runtime
        lib = runtime._lib
        self._lib = lib
        self._device = ctypes.c_void_p()
        runtime._check(lib.oniDeviceOpen(uri.encode(), ctypes.byref(self._device)), "open the sensor")
        self._stream = ctypes.c_void_p()
        try:
            runtime._check(
                lib.oniDeviceCreateStream(self._device, SENSOR_DEPTH, ctypes.byref(self._stream)), "create a depth stream"
            )
            mode = _VideoMode(PIXEL_FORMAT_DEPTH_1_MM, width, height, fps)
            runtime._check(
                lib.oniStreamSetProperty(self._stream, STREAM_VIDEO_MODE, ctypes.byref(mode), ctypes.sizeof(mode)),
                f"set depth to {width}x{height} at {fps} fps",
            )
            off = ctypes.c_int(0)
            runtime._check(
                lib.oniStreamSetProperty(self._stream, STREAM_MIRRORING, ctypes.byref(off), ctypes.sizeof(off)),
                "turn off mirroring",
            )
            self.width, self.height = width, height
            self.k = pinhole_from_fov(width, height, self._float(STREAM_HFOV), self._float(STREAM_VFOV))
            runtime._check(lib.oniStreamStart(self._stream), "start the depth stream")
        except Exception:
            self._release()
            raise
        self.uri = uri

    def set_registration(self, on: bool) -> bool:
        """Ask the sensor to warp depth onto its color camera's view. Returns
        whether the sensor accepted."""
        if on and not self._lib.oniDeviceIsImageRegistrationModeSupported(self._device, REGISTRATION_DEPTH_TO_COLOR):
            return False
        mode = ctypes.c_int(REGISTRATION_DEPTH_TO_COLOR if on else 0)
        status = self._lib.oniDeviceSetProperty(
            self._device, DEVICE_IMAGE_REGISTRATION, ctypes.byref(mode), ctypes.sizeof(mode)
        )
        return status == STATUS_OK

    def read(self, timeout_ms: int = 2000) -> DepthFrame:
        """The next depth frame. Raises :class:`SensorError` on a timeout."""
        streams = (ctypes.c_void_p * 1)(self._stream)
        which = ctypes.c_int(0)
        status = self._lib.oniWaitForAnyStream(streams, 1, ctypes.byref(which), timeout_ms)
        if status == STATUS_TIME_OUT:
            raise SensorError(f"No depth frame within {timeout_ms} ms. Check the cable and the USB hub.")
        self._runtime._check(status, "wait for a depth frame")
        frame_ptr = ctypes.POINTER(_Frame)()
        self._runtime._check(self._lib.oniStreamReadFrame(self._stream, ctypes.byref(frame_ptr)), "read a depth frame")
        host_time = time.time()
        try:
            frame = frame_ptr.contents
            rows, cols = frame.height, frame.width
            stride = frame.stride or cols * 2
            raw = ctypes.string_at(frame.data, frame.dataSize)
            pixels = np.frombuffer(raw, dtype=np.uint16)
            depth = pixels.reshape(rows, stride // 2)[:, :cols].copy()
            return DepthFrame(depth, int(frame.timestamp), host_time, int(frame.frameIndex))
        finally:
            self._lib.oniFrameRelease(frame_ptr)

    def close(self) -> None:
        self._release()

    def __enter__(self) -> DepthStream:
        return self

    def __exit__(self, *_exc: Any) -> None:
        self.close()

    def _float(self, prop: int) -> float:
        value = ctypes.c_float(0.0)
        size = ctypes.c_int(ctypes.sizeof(value))
        self._runtime._check(
            self._lib.oniStreamGetProperty(self._stream, prop, ctypes.byref(value), ctypes.byref(size)),
            "read the field of view",
        )
        return float(value.value)

    def _release(self) -> None:
        if self._stream:
            self._lib.oniStreamStop(self._stream)
            self._lib.oniStreamDestroy(self._stream)
            self._stream = ctypes.c_void_p()
        if self._device:
            self._lib.oniDeviceClose(self._device)
            self._device = ctypes.c_void_p()
