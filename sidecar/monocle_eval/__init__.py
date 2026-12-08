"""Evaluation harness for MONOCLE reconstruction.

Renders synthetic scan fixtures with exact depth, poses, and object masks, runs
the reconstruction engines on them, and scores the results. It exists so
a change to the pipeline is judged by numbers instead of by eye, which is how the
default scan regressed unnoticed twice.

Not part of the shipped sidecar: it is excluded from the wheel and from the
packaged app. Run it with ``python -m monocle_eval --help``.

Modules:
    scenes        objects, room, and capture paths (data only)
    render        CPU ray-cast renderer for a scene and capture
    fixtures      write and read fixture folders on disk
    depth_sources ground-truth and recording depth runners for the live engine
    align         similarity alignment of estimated and true camera tracks
    metrics       pose, surface, mesh-health, and depth-drift scores
    engines       the engines compared (shipped, object, object with
                  background masks) and what each tracks
    runner        run an engine on a fixture end to end
    scoring       the exported mesh against the true object, depth drift
    report        turn run results into the baseline dashboard
    bench_onnx    per-frame ONNX model timing across execution providers
"""
