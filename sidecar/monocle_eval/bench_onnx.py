"""Per-frame inference timing for the ONNX models the pipeline runs or will run.

Answers the plan's Phase 1 compute question (docs/OVERHAUL-PLAN.md section 5):
on this machine, how fast is Depth Anything V2 small, and how fast are the mask
model candidates, on the CPU provider versus Core ML, and does Core ML change the
output?

For every model and provider configuration it records:

* how many graph nodes the provider actually took (Core ML falls back to the
  CPU for anything it cannot run, silently, unless the log is read),
* session creation time (Core ML compiles the model on first load),
* median and 90th percentile per-frame latency after warm-up,
* agreement with the CPU output (correlation and worst relative difference).

The model's free input dimensions are pinned to the size the pipeline feeds, so
Core ML sees static shapes. Results are printed and optionally written as a
Markdown table.
"""

from __future__ import annotations

import os
import re
import statistics
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np


@dataclass(frozen=True)
class ModelSpec:
    repo: str
    file: str
    size: tuple[int, int]  # (height, width) the pipeline feeds
    role: str
    license: str


MODELS: dict[str, ModelSpec] = {
    "da2-small": ModelSpec(
        "onnx-community/depth-anything-v2-small", "onnx/model.onnx", (518, 518), "depth", "Apache-2.0"
    ),
    "da2-small-fp16": ModelSpec(
        "onnx-community/depth-anything-v2-small", "onnx/model_fp16.onnx", (518, 518), "depth", "Apache-2.0"
    ),
    "birefnet-lite": ModelSpec(
        "onnx-community/BiRefNet_lite-ONNX", "onnx/model.onnx", (1024, 1024), "mask", "MIT"
    ),
    "isnet": ModelSpec(
        "onnx-community/ISNet-ONNX",
        "onnx/model.onnx",
        (1024, 1024),
        "mask",
        "upstream Apache-2.0; this conversion's card says AGPL-3.0",
    ),
}

# Provider configurations. onnxruntime 1.19 (pinned for the macOS 11 floor)
# takes Core ML options as a "flags" string; 1.20+ switched to named options.
CONFIGS: dict[str, list[Any]] = {
    "cpu": ["CPUExecutionProvider"],
    "coreml": [("CoreMLExecutionProvider", {}), "CPUExecutionProvider"],
    "coreml-mlprogram": [
        ("CoreMLExecutionProvider", {"flags": "COREML_FLAG_CREATE_MLPROGRAM"}),
        "CPUExecutionProvider",
    ],
    "coreml-gpu": [
        ("CoreMLExecutionProvider", {"flags": "COREML_FLAG_USE_CPU_AND_GPU"}),
        "CPUExecutionProvider",
    ],
}

_SUPPORTED = re.compile(r"number of nodes in the graph: (\d+) number of nodes supported by CoreML: (\d+)")


def model_path(spec: ModelSpec) -> str:
    from huggingface_hub import hf_hub_download

    return hf_hub_download(spec.repo, spec.file)


def _capture_stderr(fn):
    """Run ``fn`` with the process's stderr (fd 2) captured: onnxruntime logs
    provider placement from C++, below Python's sys.stderr."""
    with tempfile.TemporaryFile(mode="w+b") as sink:
        saved = os.dup(2)
        os.dup2(sink.fileno(), 2)
        try:
            result = fn()
        finally:
            os.dup2(saved, 2)
            os.close(saved)
        sink.seek(0)
        return result, sink.read().decode("utf-8", "replace")


def _session(path: str, providers: list[Any], size: tuple[int, int]):
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.log_severity_level = 1
    probe = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    dims = probe.get_inputs()[0].shape
    for dim, value in zip(dims, (1, 3, size[0], size[1])):
        if isinstance(dim, str):
            options.add_free_dimension_override_by_name(dim, value)
    del probe
    started = time.perf_counter()
    session, log = _capture_stderr(lambda: ort.InferenceSession(path, options, providers=providers))
    created = time.perf_counter() - started
    graph = supported = None
    for match in _SUPPORTED.finditer(log):
        graph, supported = int(match.group(1)), int(match.group(2))
    return session, created, graph, supported


def _input(size: tuple[int, int], dtype: Any) -> np.ndarray:
    rng = np.random.default_rng(0)
    # Smooth structure, not white noise, so outputs are meaningful to compare.
    y, x = np.mgrid[0 : size[0], 0 : size[1]] / max(size)
    base = np.stack((np.sin(6 * x), np.cos(5 * y), np.sin(4 * (x + y))), axis=0)
    tensor = base + 0.05 * rng.normal(size=base.shape)
    return tensor[None].astype(dtype)


def _input_dtype(session: Any) -> Any:
    return np.float16 if "float16" in session.get_inputs()[0].type else np.float32


def bench_one(name: str, spec: ModelSpec, config: str, runs: int, warmup: int, reference=None):
    import onnxruntime as ort

    providers = CONFIGS[config]
    if config != "cpu" and "CoreMLExecutionProvider" not in ort.get_available_providers():
        return None
    session, created, graph, supported = _session(model_path(spec), providers, spec.size)
    feed = {session.get_inputs()[0].name: _input(spec.size, _input_dtype(session))}
    output = None
    for _ in range(warmup):
        output = session.run(None, feed)[0]
    times = []
    for _ in range(runs):
        started = time.perf_counter()
        output = session.run(None, feed)[0]
        times.append((time.perf_counter() - started) * 1000.0)
    output = np.asarray(output, dtype=np.float64).ravel()
    agreement = None
    if reference is not None:
        span = float(reference.max() - reference.min()) or 1.0
        agreement = {
            "corr": float(np.corrcoef(output, reference)[0, 1]),
            "max_rel_diff": float(np.abs(output - reference).max() / span),
        }
    return {
        "model": name,
        "config": config,
        "providers": session.get_providers(),
        "graph_nodes": graph,
        "coreml_nodes": supported if config != "cpu" else 0,
        "create_s": created,
        "median_ms": statistics.median(times),
        "p90_ms": float(np.percentile(times, 90)),
        "agreement": agreement,
        "output": output,
    }


def run(models: list[str], configs: list[str], runs: int, warmup: int) -> list[dict[str, Any]]:
    results = []
    for name in models:
        spec = MODELS[name]
        reference = None
        for config in configs:
            try:
                record = bench_one(name, spec, config, runs, warmup, reference)
            except Exception as error:  # noqa: BLE001 - a provider that cannot compile is a result
                message = str(error).splitlines()[0][:160]
                print(f"{name:16s} {config:17s} FAILED: {message}", flush=True)
                results.append({"model": name, "config": config, "error": message})
                continue
            if record is None:
                continue
            if config == "cpu":
                reference = record["output"]
            record.pop("output")
            results.append(record)
            print(_line(record), flush=True)
    return results


def _line(r: dict[str, Any]) -> str:
    nodes = "" if r["config"] == "cpu" else f" coreml nodes {r['coreml_nodes']}/{r['graph_nodes']}"
    agree = ""
    if r["agreement"]:
        agree = f" corr {r['agreement']['corr']:.4f} maxdiff {r['agreement']['max_rel_diff']:.3%}"
    return (
        f"{r['model']:16s} {r['config']:17s} median {r['median_ms']:7.1f} ms p90 {r['p90_ms']:7.1f} ms "
        f"create {r['create_s']:5.1f} s{nodes}{agree}"
    )


def to_markdown(results: list[dict[str, Any]]) -> str:
    import platform

    cpu = {r["model"]: r["median_ms"] for r in results if r["config"] == "cpu" and not r.get("error")}
    lines = [
        "| model | provider | Core ML nodes | first load (s) | median (ms) | p90 (ms) | vs CPU | corr | worst diff |",
        "|---|---|---|---|---|---|---|---|---|",
    ]
    for r in results:
        if r.get("error"):
            lines.append(f"| {r['model']} | {r['config']} | failed: {r['error']} | | | | | | |")
            continue
        base = cpu.get(r["model"])
        speed = f"{base / r['median_ms']:.1f}x" if base else "n/a"
        nodes = "n/a" if r["config"] == "cpu" else f"{r['coreml_nodes']}/{r['graph_nodes']}"
        agree = r["agreement"] or {}
        lines.append(
            f"| {r['model']} | {r['config']} | {nodes} | {r['create_s']:.1f} | {r['median_ms']:.0f} | "
            f"{r['p90_ms']:.0f} | {speed} | "
            + (f"{agree['corr']:.4f} | {agree['max_rel_diff']:.2%} |" if agree else "n/a | n/a |")
        )
    header = (
        f"Measured on {platform.system()} {platform.mac_ver()[0] or platform.release()} "
        f"{platform.machine()}, onnxruntime {_ort_version()}."
    )
    licenses = [f"- {name}: {spec.repo}/{spec.file}, {spec.license}" for name, spec in MODELS.items()]
    return "\n".join([header, "", *lines, "", "Models:", "", *licenses, ""])


def _ort_version() -> str:
    import onnxruntime as ort

    return ort.__version__


def main(args: Any) -> None:
    models = args.models.split(",") if getattr(args, "models", None) else list(MODELS)
    configs = args.configs.split(",") if getattr(args, "configs", None) else list(CONFIGS)
    results = run(models, configs, args.runs, args.warmup)
    if args.markdown:
        Path(args.markdown).parent.mkdir(parents=True, exist_ok=True)
        Path(args.markdown).write_text(to_markdown(results), encoding="utf-8")
        print(f"wrote {args.markdown}")
