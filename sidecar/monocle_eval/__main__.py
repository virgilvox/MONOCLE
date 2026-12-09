"""Command line for the evaluation harness.

    python -m monocle_eval fixtures            render every baseline fixture
    python -m monocle_eval baseline            run and score engines on every fixture
    python -m monocle_eval score-capture DIR   run the walk recipe on a real capture
    python -m monocle_eval bench               time ONNX models per execution provider

Run from ``sidecar/`` with the walk extra installed. Fixtures and run outputs go
under ``sidecar/.eval/`` (git-ignored) unless told otherwise.
"""

from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
_DEFAULT_ROOT = _HERE.parent / ".eval"


def _fixture_specs(only: list[str] | None):
    from .scenes import BASELINE_FIXTURES

    if not only:
        return BASELINE_FIXTURES
    chosen = [s for s in BASELINE_FIXTURES if any(token in s.name for token in only)]
    if not chosen:
        sys.exit(f"no fixture matches {only}")
    return chosen


def _cmd_fixtures(args: argparse.Namespace) -> None:
    from .fixtures import write_fixture

    for spec in _fixture_specs(args.only):
        path = write_fixture(spec, args.root / "fixtures", overwrite=args.force)
        print(f"{spec.name}: {path}")


def _cmd_baseline(args: argparse.Namespace) -> None:
    from .engines import needs_still_camera
    from .fixtures import load_fixture, write_fixture
    from .report import write_reports
    from .runner import run_fixture

    records = []
    for spec in _fixture_specs(args.only):
        fixture = load_fixture(write_fixture(spec, args.root / "fixtures"))
        for engine, depth in [(e, d) for e in args.engine.split(",") for d in args.depth.split(",")]:
            if needs_still_camera(engine) and fixture.mode != "turntable":
                continue
            cache = args.root / "depth-cache" if args.reuse_depth else None
            record = run_fixture(fixture, depth, args.root / "runs", engine, cache)
            pose = record["pose"]
            tracked = ((record.get("surface") or {}).get("tracked") or {}).get("fscore")
            print(
                f"{spec.name:32s} {engine:6s} {depth:4s} placed {pose['placed']:2d}/{pose['total']} "
                f"F {tracked if tracked is None else round(tracked, 3)} "
                f"{record['seconds']:.0f}s {record['error'] or ''}",
                flush=True,
            )
            records.append(record)
            if not args.keep_runs and record.get("output_dir"):
                shutil.rmtree(record["output_dir"], ignore_errors=True)
    json_path = args.json or args.root / "baseline.json"
    markdown_path = args.markdown or args.root / "baseline.md"
    write_reports(records, json_path, markdown_path)
    print(f"wrote {markdown_path} and {json_path}")


def _cmd_score_capture(args: argparse.Namespace) -> None:
    import json

    from .runner import score_capture

    record = score_capture(args.frames_dir, args.root / "captures")
    print(json.dumps(record, indent=1))


def _cmd_bench(args: argparse.Namespace) -> None:
    from .bench_onnx import main as bench_main

    bench_main(args)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="monocle_eval", description=__doc__.splitlines()[1])
    parser.add_argument("--root", type=Path, default=_DEFAULT_ROOT, help="fixtures and runs folder")
    sub = parser.add_subparsers(dest="command", required=True)

    fixtures = sub.add_parser("fixtures", help="render the baseline fixtures")
    fixtures.add_argument("--only", nargs="*", help="substrings of fixture names")
    fixtures.add_argument("--force", action="store_true", help="re-render even if current")
    fixtures.set_defaults(func=_cmd_fixtures)

    baseline = sub.add_parser("baseline", help="run and score engines on every fixture")
    baseline.add_argument("--only", nargs="*", help="substrings of fixture names")
    baseline.add_argument("--depth", default="gt,da2", help="comma list of gt, da2")
    baseline.add_argument(
        "--reuse-depth",
        action="store_true",
        help="cache Depth Anything output across engines (faster; later runs' times exclude inference)",
    )
    baseline.add_argument(
        "--engine",
        default="walk",
        help="comma list of walk (shipped), object (Phase 3, true masks), object-bg (empty-scene masks), object-isnet (ISNet masks)",
    )
    baseline.add_argument("--json", type=Path, help="default: <root>/baseline.json")
    baseline.add_argument("--markdown", type=Path, help="default: <root>/baseline.md")
    baseline.add_argument(
        "--keep-runs", action="store_true", help="keep each run's meshes (about 25 MB a run)"
    )
    baseline.set_defaults(func=_cmd_baseline)

    capture = sub.add_parser("score-capture", help="run the walk recipe on a real capture")
    capture.add_argument("frames_dir", type=Path, help="a session's frames folder")
    capture.set_defaults(func=_cmd_score_capture)

    bench = sub.add_parser("bench", help="time ONNX models per execution provider")
    bench.add_argument("--models", help="comma list (default: all in bench_onnx.MODELS)")
    bench.add_argument("--configs", help="comma list (default: all in bench_onnx.CONFIGS)")
    bench.add_argument("--runs", type=int, default=20)
    bench.add_argument("--warmup", type=int, default=3)
    bench.add_argument("--markdown", type=Path, default=None)
    bench.set_defaults(func=_cmd_bench)

    args = parser.parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
