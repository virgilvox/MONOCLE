"""Failures the app can tell apart.

Each class carries a ``kind`` that travels to the app in the JSON-RPC error's
``data``, so the UI picks its guidance from the kind instead of matching words
in the message. All are RuntimeErrors, so existing ``except RuntimeError`` code
and tests keep working. Mirrored by ``ErrorKind`` in @monoclejs/protocol.
"""

from __future__ import annotations


class ScanError(RuntimeError):
    """A failure with a known cause. Subclasses set ``kind``."""

    kind = "internal"


class InvalidParams(ScanError):
    """The request is malformed or asks for something the method cannot do."""

    kind = "invalid-params"


class NoFrames(ScanError):
    """The capture folder has no frames."""

    kind = "no-frames"


class TooFewFrames(ScanError):
    """There are frames, but not enough for the method."""

    kind = "too-few-frames"


class EmptyResult(ScanError):
    """The method ran but produced no geometry: frames did not track or overlap."""

    kind = "empty-result"


class MissingComponent(ScanError):
    """An optional Python package this method needs is not installed."""

    kind = "missing-component"


class MissingModel(ScanError):
    """Model weights are not available locally and could not be fetched."""

    kind = "missing-model"


class BadMedia(ScanError):
    """An imported video or image folder cannot be read."""

    kind = "bad-media"


class OutOfMemory(ScanError):
    """A model needed more GPU (or system) memory than it may use."""

    kind = "out-of-memory"


class DeviceUnavailable(ScanError):
    """A scanner device (a depth sensor) could not be opened or stopped
    streaming. The message says what to check, so the app shows it as is."""

    kind = "device"


class NoPoses(ScanError):
    """A depth recording carries no camera poses and markerless tracking,
    the only way to estimate them, is switched off."""

    kind = "no-poses"


KINDS = (
    "internal",
    "invalid-params",
    "no-frames",
    "too-few-frames",
    "empty-result",
    "missing-component",
    "missing-model",
    "bad-media",
    "out-of-memory",
    "device",
    "no-poses",
    "cancelled",
)


def error_kind(error: BaseException) -> str:
    """The kind to report for ``error``; ``internal`` for anything unexpected."""
    return getattr(error, "kind", "internal") if isinstance(error, ScanError) else "internal"
