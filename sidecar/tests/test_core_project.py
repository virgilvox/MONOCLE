"""The capture folder contract: frame order and the camera."""

from __future__ import annotations

import json
import math

import pytest

from monocle_sidecar.core.project import (
    fallback_intrinsics,
    frame_name,
    intrinsics_for,
    list_frames,
    read_intrinsics,
)


def _touch(folder, *names):
    for name in names:
        (folder / name).write_bytes(b"")


def test_frames_are_listed_in_capture_order_and_others_ignored(tmp_path):
    _touch(tmp_path, frame_name(10), frame_name(2), "frame_x.jpg", "poses.json", "intrinsics.json")
    assert [p.name for p in list_frames(tmp_path)] == ["frame_00002.png", "frame_00010.png"]


def test_an_empty_or_missing_folder_has_no_frames(tmp_path):
    assert list_frames(tmp_path) == []
    assert list_frames(tmp_path / "absent") == []


def test_no_intrinsics_file_means_none(tmp_path):
    assert read_intrinsics(tmp_path) is None


def test_fallback_is_a_60_degree_centered_pinhole():
    intr = fallback_intrinsics(640, 480)
    assert math.degrees(2 * math.atan(320 / intr["fx"])) == pytest.approx(60.0)
    assert intr["fx"] == intr["fy"]
    assert (intr["cx"], intr["cy"]) == (320.0, 240.0)


def test_a_portrait_frame_gets_the_same_lens_turned_on_its_side():
    """60 degrees across the long side either way: a portrait video is not a
    92 degree tall view."""
    landscape = fallback_intrinsics(1280, 720)
    portrait = fallback_intrinsics(720, 1280)
    assert portrait["fx"] == pytest.approx(landscape["fx"])
    assert math.degrees(2 * math.atan(640 / portrait["fy"])) == pytest.approx(60.0)
    assert (portrait["cx"], portrait["cy"]) == (360.0, 640.0)


def test_stored_intrinsics_win_over_the_fallback(tmp_path):
    (tmp_path / "intrinsics.json").write_text(json.dumps({"fx": 500, "fy": 501, "cx": 319, "cy": 241}))
    intr = intrinsics_for(tmp_path, 640, 480)
    assert (intr["fx"], intr["fy"], intr["cx"], intr["cy"]) == (500, 501, 319, 241)
    assert (intr["width"], intr["height"]) == (640, 480)


def test_stored_intrinsics_rescale_to_the_frame_size(tmp_path):
    stored = {"fx": 1000, "fy": 1000, "cx": 640, "cy": 360, "width": 1280, "height": 720}
    (tmp_path / "intrinsics.json").write_text(json.dumps(stored))
    intr = intrinsics_for(tmp_path, 640, 360)
    assert (intr["fx"], intr["cx"], intr["cy"]) == (500, 320, 180)


@pytest.mark.parametrize(
    "content",
    ["not json", json.dumps({"fx": 500, "cx": 1, "cy": 1}), json.dumps({"fx": 0, "fy": 1, "cx": 1, "cy": 1})],
)
def test_a_broken_intrinsics_file_is_an_error_not_a_guess(tmp_path, content):
    (tmp_path / "intrinsics.json").write_text(content)
    with pytest.raises(ValueError, match="intrinsics"):
        read_intrinsics(tmp_path)


def test_require_frames_names_the_empty_folder(tmp_path):
    from monocle_sidecar.core.project import require_frames

    with pytest.raises(RuntimeError, match="frame_00000.png"):
        require_frames(tmp_path)
    _touch(tmp_path, frame_name(0))
    assert len(require_frames(tmp_path)) == 1
