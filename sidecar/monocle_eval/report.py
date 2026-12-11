"""Turn run records into the baseline dashboard (Markdown) and raw JSON."""

from __future__ import annotations

import json
import os
import platform
from collections import defaultdict
from datetime import date
from pathlib import Path
from typing import Any

from .fixtures import GENERATOR_VERSION
from .scoring import TAU_M


def _num(value: Any, fmt: str = "{:.2f}") -> str:
    if value is None:
        return "n/a"
    return fmt.format(value)


def _pct(value: Any) -> str:
    return "n/a" if value is None else f"{value * 100:.0f}%"


def _row(record: dict[str, Any]) -> list[str]:
    pose = record["pose"]
    health = record.get("health") or {}
    surface = record.get("surface") or {}
    tracked = surface.get("tracked") or {}
    refined = surface.get("refined") or {}
    return [
        record["fixture"],
        record.get("engine", "walk"),
        record["depth"],
        f"{pose['placed']}/{pose['total']}",
        _num(pose["rel_rot_err_median_deg"]),
        _num(pose["ate_rmse_mm"], "{:.1f}"),
        _num(tracked.get("fscore")),
        _num(refined.get("fscore")),
        _num(tracked.get("chamfer_mm"), "{:.1f}"),
        _pct(surface.get("outside_fraction")),
        str(health.get("components", "n/a")),
        _num(record["seconds"], "{:.0f}"),
        "fail" if record.get("error") else "ok",
    ]


_HEADER = [
    "fixture",
    "engine",
    "depth",
    "placed",
    "rot err (deg)",
    "ATE (mm)",
    "F tracked",
    "F shape",
    "chamfer (mm)",
    "off-object",
    "parts",
    "time (s)",
    "result",
]


def _table(header: list[str], rows: list[list[str]]) -> list[str]:
    lines = ["| " + " | ".join(header) + " |", "|" + "|".join("---" for _ in header) + "|"]
    lines += ["| " + " | ".join(row) + " |" for row in rows]
    return lines


def _mean(values: list[float]) -> float | None:
    values = [v for v in values if v is not None]
    return sum(values) / len(values) if values else None


def summary_by_mode(records: list[dict[str, Any]]) -> list[list[str]]:
    groups: dict[tuple[str, str, str], list[dict]] = defaultdict(list)
    for record in records:
        groups[(record["mode"], record.get("engine", "walk"), record["depth"])].append(record)
    rows = []
    for (mode, engine, depth), group in sorted(groups.items()):
        tracked = [
            ((r.get("surface") or {}).get("tracked") or {}).get("fscore", 0.0) if not r.get("error") else 0.0
            for r in group
        ]
        rows.append(
            [
                mode,
                engine,
                depth,
                str(len(group)),
                str(sum(1 for r in group if not r.get("error"))),
                _pct(_mean([r["pose"]["placed_ratio"] for r in group])),
                _num(_mean(tracked)),
            ]
        )
    return rows


def render_markdown(records: list[dict[str, Any]], title: str = "Reconstruction baseline") -> str:
    lines = [f"# {title}", ""]
    lines += [
        f"Generated {date.today().isoformat()} on {platform.system()} {platform.machine()}, "
        f"fixture generator v{GENERATOR_VERSION}. Regenerate with "
        "`python -m monocle_eval baseline` from `sidecar/`.",
        "",
        "## By capture mode",
        "",
        "Mean F tracked counts a failed run as 0.",
        "",
    ]
    lines += _table(
        ["mode", "engine", "depth", "runs", "meshes", "frames placed", "mean F tracked"],
        summary_by_mode(records),
    )
    lines += ["", "## Every run", ""]
    lines += _table(_HEADER, [_row(r) for r in records])
    drift = [r for r in records if r.get("depth_drift", {}).get("frames")]
    if drift:
        lines += [
            "",
            "## Depth Anything V2 scale drift",
            "",
            "Median relative depth error on object pixels. Frozen: one inverse-depth "
            "affine fit on the first frame and reused, as the live engine does. "
            "Refit: a fresh affine every frame (the best a per-frame scale could do).",
            "",
        ]
        rows = [
            [
                r["fixture"],
                _pct(r["depth_drift"]["frozen_median"]),
                _pct(r["depth_drift"]["frozen_max"]),
                _pct(r["depth_drift"]["refit_median"]),
                _pct(r["depth_drift"]["refit_max"]),
            ]
            for r in drift
        ]
        lines += _table(["fixture", "frozen median", "frozen worst", "refit median", "refit worst"], rows)
    lines += [
        "",
        "## Columns",
        "",
        "- placed: frames the tracker located and fused, of all frames.",
        "- rot err: median rotation error between consecutive placed frames.",
        "- ATE: camera position error after similarity alignment to truth.",
        f"- F tracked: F-score at {TAU_M * 1000:.0f} mm on the object, aligned only by the "
        "estimated camera track. This is what a user gets.",
        "- F shape: the same after a rigid ICP touch-up, so it scores shape alone.",
        "- chamfer: symmetric mean surface distance, tracked alignment.",
        "- off-object: share of the mesh outside the object (table, wall, smear).",
        "- parts: connected components in the exported mesh.",
        "",
    ]
    return "\n".join(lines)


def write_reports(records: list[dict[str, Any]], json_path: Path, markdown_path: Path) -> None:
    json_path.parent.mkdir(parents=True, exist_ok=True)
    markdown_path.parent.mkdir(parents=True, exist_ok=True)
    portable = [_portable(record) for record in records]
    json_path.write_text(json.dumps(portable, indent=1), encoding="utf-8")
    markdown_path.write_text(render_markdown(records), encoding="utf-8")


def _portable(record: dict[str, Any]) -> dict[str, Any]:
    """The record with its run folder relative to the working directory.

    Baseline reports are committed; an absolute path would publish the folder
    layout of whoever ran them and mean nothing on another machine.
    """
    folder = record.get("output_dir")
    if not folder:
        return record
    try:
        relative = os.path.relpath(folder)
    except ValueError:  # another drive on Windows
        relative = Path(folder).name
    return {**record, "output_dir": relative}
