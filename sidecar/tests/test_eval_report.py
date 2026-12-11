"""The baseline report files the evaluation harness writes."""

from __future__ import annotations

import json
from pathlib import Path

from monocle_eval.metrics import pose_metrics
from monocle_eval.report import write_reports


def _record(output_dir: str) -> dict:
    return {
        "fixture": "orbit-box",
        "object": "box",
        "mode": "orbit",
        "engine": "object",
        "depth": "gt",
        "seconds": 1.0,
        "error": None,
        "output_dir": output_dir,
        "pose": pose_metrics({}, {}, 3)[0],
        "health": None,
        "surface": None,
    }


def test_the_json_report_keeps_run_folders_relative(tmp_path, monkeypatch) -> None:
    monkeypatch.chdir(tmp_path)
    run = tmp_path / ".eval" / "runs" / "orbit-box--object--gt"
    json_path = tmp_path / "out" / "baseline.json"

    write_reports([_record(str(run))], json_path, tmp_path / "out" / "baseline.md")

    written = json.loads(json_path.read_text(encoding="utf-8"))
    assert written[0]["output_dir"] == str(Path(".eval") / "runs" / "orbit-box--object--gt")
    assert str(tmp_path) not in json_path.read_text(encoding="utf-8")


def test_a_record_without_a_run_folder_is_written_as_is(tmp_path) -> None:
    json_path = tmp_path / "baseline.json"
    record = _record("")

    write_reports([record], json_path, tmp_path / "baseline.md")

    assert json.loads(json_path.read_text(encoding="utf-8"))[0]["output_dir"] == ""
