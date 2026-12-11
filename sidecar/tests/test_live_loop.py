"""The live scan loop in server._run_live, with the engine faked."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from monocle_sidecar import depth_runner, server
from monocle_sidecar.tracking import object_fusion
from monocle_sidecar.outputs import mesh_export


class _FakeFusion:
    def __init__(self, **_kwargs) -> None:
        self.seen: list[str] = []
        self.frame_count = 0
        _FakeFusion.last = self

    def add_frame(self, path: Path):
        self.seen.append(path.name)
        self.frame_count += 1
        return SimpleNamespace(vertices=[0, 1, 2], triangles=[0])


class _Notes:
    def __init__(self) -> None:
        self.sent: list[tuple[str, dict]] = []

    def notify(self, method: str, params: dict) -> None:
        self.sent.append((method, params))


def _stage(frames: Path, index: int) -> None:
    (frames / f"frame_{index:05d}.png").write_bytes(b"png")


def test_frames_landing_out_of_order_are_all_fused(monkeypatch, tmp_path):
    monkeypatch.setattr(object_fusion, "ObjectScanFusion", _FakeFusion)
    monkeypatch.setattr(depth_runner, "DepthRunner", lambda **_kwargs: None)
    monkeypatch.setattr(mesh_export, "write_preview", lambda mesh, path: path.write_text("ply"))
    monkeypatch.setattr(server.time, "sleep", lambda _s: None)
    frames = tmp_path / "frames"
    frames.mkdir()
    _stage(frames, 0)
    _stage(frames, 2)  # frame 1's write finishes after frame 2's

    polls = iter(range(100))

    def should_cancel() -> bool:
        n = next(polls)
        if n == 3:
            _stage(frames, 1)
        return n >= 8

    notes = _Notes()
    params = {"framesDir": str(frames), "outputDir": str(tmp_path / "out"), "jobId": "live-7"}
    result = server._run_live(params, notes, should_cancel)

    assert sorted(_FakeFusion.last.seen) == ["frame_00000.png", "frame_00001.png", "frame_00002.png"]
    assert len(_FakeFusion.last.seen) == 3  # none fused twice
    assert result == {"cancelled": True, "frameCount": 3}
    updates = [p for m, p in notes.sent if m == "meshUpdate"]
    assert updates and all(p["jobId"] == "live-7" for p in updates)


def test_a_partial_staging_file_is_not_a_frame(monkeypatch, tmp_path):
    monkeypatch.setattr(object_fusion, "ObjectScanFusion", _FakeFusion)
    monkeypatch.setattr(depth_runner, "DepthRunner", lambda **_kwargs: None)
    monkeypatch.setattr(mesh_export, "write_preview", lambda mesh, path: path.write_text("ply"))
    monkeypatch.setattr(server.time, "sleep", lambda _s: None)
    frames = tmp_path / "frames"
    frames.mkdir()
    (frames / ".frame_00000.png.part").write_bytes(b"half")
    _FakeFusion.last = None
    polls = iter(range(10))
    result = server._run_live(
        {"framesDir": str(frames), "outputDir": str(tmp_path / "out")}, _Notes(), lambda: next(polls) >= 3
    )
    # No frame arrived, so no engine was even built.
    assert _FakeFusion.last is None
    assert result == {"cancelled": True, "frameCount": 0}


def test_the_live_preview_runs_depth_at_the_smaller_input(monkeypatch, tmp_path):
    from monocle_sidecar.models.depth.da2_onnx import INPUT_SIZE, LIVE_INPUT_SIZE

    asked: list[dict] = []
    monkeypatch.setattr(object_fusion, "ObjectScanFusion", _FakeFusion)
    monkeypatch.setattr(depth_runner, "DepthRunner", lambda **kwargs: asked.append(kwargs))
    monkeypatch.setattr(mesh_export, "write_preview", lambda mesh, path: path.write_text("ply"))
    monkeypatch.setattr(server.time, "sleep", lambda _s: None)
    frames = tmp_path / "frames"
    frames.mkdir()
    _stage(frames, 0)
    polls = iter(range(100))
    params = {"framesDir": str(frames), "outputDir": str(tmp_path / "out"), "jobId": "live-8"}
    server._run_live(params, _Notes(), lambda: next(polls) >= 3)

    assert asked and asked[0]["input_size"] == LIVE_INPUT_SIZE < INPUT_SIZE
