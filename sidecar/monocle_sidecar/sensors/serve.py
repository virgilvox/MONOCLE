"""The sensor helper: one process that owns a depth sensor and streams it.

    python -m monocle_sidecar.sensors.serve --sensor openni2 [--uri URI]
    python -m monocle_sidecar.sensors.serve --sensor fake [--scene turntable]
    python -m monocle_sidecar.sensors.serve --sensor replay --dir RECORDING
    python -m monocle_sidecar.sensors.serve --list

Frames go to stdout in the format of :mod:`.wire`, written on their own
thread (:mod:`.queued_writer`) so a reader that pauses does not make the
sensor drop frames. The helper stops when its
stdin closes (the sidecar went away or asked it to stop), so it never outlives
the process that started it. ``--list`` prints the connected sensors as JSON
and exits.

Lines on stdin are JSON commands about the frames to come. ``{"degrees": d}``
is the turntable's angle: the simulated turntable turns its object to it, and
a real sensor ignores it.

The sensor runs here and not in the sidecar because OpenNI2 is native code
that can crash, claims the device exclusively, changes the working directory
while loading drivers, and needs a fresh start to see a replugged sensor.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
from typing import Any

from . import wire
from .queued_writer import QueuedWriter

SENSORS = ("openni2", "fake", "replay")
# Once told to stop, the helper has this long to close the sensor. A driver
# that hangs while closing would otherwise hold the device until killed.
EXIT_GRACE_S = 3.0
# After a program stopped uncleanly the Astra took about 6 s to send its first
# frame again; later frames come every 33 ms.
FIRST_FRAME_TIMEOUT_MS = 10_000


def open_stream(
    sensor: str, uri: str | None, scene: str | None = None, folder: str | None = None
) -> tuple[Any, Any, dict[str, Any]]:
    """``(runtime or None, stream, meta)`` for the named sensor. A replay
    plays the recording in ``folder`` (see :mod:`.replay`)."""
    if sensor == "replay":
        from .replay import ReplayDepthStream

        if not folder:
            raise RuntimeError("A replay needs the recording's folder (--dir).")
        stream = ReplayDepthStream(folder)
        return None, stream, _meta(stream.name, stream.uri, stream)
    if sensor == "fake":
        from .fake import FakeDepthStream

        stream = FakeDepthStream(scene=scene or "orbit")
        return None, stream, _meta(stream.name, stream.uri, stream)
    from .openni2 import OpenNI2

    runtime = OpenNI2()
    try:
        devices = runtime.find_devices()
        if not devices:
            raise RuntimeError("No depth sensor is connected.")
        chosen = next((d for d in devices if d["uri"] == uri), devices[0]) if uri else devices[0]
        stream = runtime.open_depth(chosen["uri"])
    except Exception:
        runtime.close()
        raise
    return runtime, stream, _meta(chosen["name"], chosen["uri"], stream)


def stream_frames(stream: Any, writer: QueuedWriter, stop: threading.Event) -> None:
    """Queue frames until ``stop`` is set or the reader goes away."""
    first = True
    while not stop.is_set() and not writer.broken:
        frame = stream.read(FIRST_FRAME_TIMEOUT_MS) if first else stream.read()
        first = False
        writer.put_frame(wire.encode_frame(frame))


def list_sensors() -> list[dict[str, Any]]:
    from .openni2 import OpenNI2

    with OpenNI2() as runtime:
        return runtime.find_devices(timeout_s=1.5)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="monocle_sidecar.sensors.serve")
    parser.add_argument("--sensor", choices=SENSORS, default="openni2")
    parser.add_argument("--uri")
    parser.add_argument("--scene", choices=("turntable",), help="the simulated sensor's scene")
    parser.add_argument("--dir", help="the recording a replay plays")
    parser.add_argument("--list", action="store_true")
    args = parser.parse_args(argv)
    out = sys.stdout.buffer

    if args.list:
        try:
            found = list_sensors()
        except Exception as error:  # noqa: BLE001 - reported to the caller as data
            print(json.dumps({"error": str(error)}))
            return 1
        print(json.dumps({"sensors": found}))
        return 0

    stop = threading.Event()
    commands = Commands()
    threading.Thread(target=_read_commands, args=(stop, commands), daemon=True).start()
    writer = QueuedWriter(out)
    runtime = stream = None
    try:
        runtime, stream, meta = open_stream(args.sensor, args.uri, args.scene, args.dir)
        commands.stream = stream
        writer.put(wire.encode_json(wire.META, meta))
        stream_frames(stream, writer, stop)
        return 0
    except Exception as error:  # noqa: BLE001 - sent to the reader, then exit
        writer.put(wire.encode_json(wire.FAIL, {"message": str(error)}))
        return 1
    finally:
        # Everything goes through the writer, so a failure never lands in the
        # middle of a frame; closing it sends what is still queued.
        writer.close(EXIT_GRACE_S)
        if stream is not None:
            stream.close()
        if runtime is not None:
            runtime.close()


def _meta(name: str, uri: str, stream: Any) -> dict[str, Any]:
    return {"name": name, "uri": uri, "width": stream.width, "height": stream.height, "k": stream.k.tolist()}


class Commands:
    """Applies stdin's JSON lines to the stream, once there is one."""

    def __init__(self) -> None:
        self._degrees: float | None = None
        self._stream: Any = None

    def apply(self, line: bytes) -> None:
        try:
            command = json.loads(line)
        except ValueError:
            return
        degrees = command.get("degrees") if isinstance(command, dict) else None
        if isinstance(degrees, (int, float)) and not isinstance(degrees, bool):
            self._degrees = float(degrees)
        self._push()

    def _push(self) -> None:
        set_angle = getattr(self.stream, "set_angle", None)
        if set_angle is not None and self._degrees is not None:
            set_angle(self._degrees)

    @property
    def stream(self) -> Any:
        return self._stream

    @stream.setter
    def stream(self, value: Any) -> None:
        # An angle told before the sensor opened still applies.
        self._stream = value
        self._push()


def _read_commands(stop: threading.Event, commands: Commands) -> None:
    """Apply each command line; stop when stdin closes."""
    try:
        for line in sys.stdin.buffer:
            commands.apply(line)
    except (OSError, ValueError):
        pass
    stop.set()
    watchdog = threading.Timer(EXIT_GRACE_S, os._exit, args=(0,))
    watchdog.daemon = True
    watchdog.start()


if __name__ == "__main__":
    # Exit without the interpreter's shutdown: when the helper ends with stdin
    # still open (a sensor that failed, a replay that ran out), the stdin
    # reader is blocked in a read, and shutdown aborts on that thread's lock.
    # The writer flushes every message as it goes, so nothing is lost.
    status = main()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(status)
