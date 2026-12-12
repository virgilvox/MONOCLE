"""One fragment of a markerless RGB-D scan: a short run of frames placed by
odometry between neighbours, tied together by loop pairs between its
keyframes, then optimised as one pose graph.

This is the first stage of Choi, Zhou and Koltun's robust reconstruction
(CVPR 2015) as Open3D's reconstruction system runs it (``make_fragments``):
100 frames, a keyframe every 5, loop edges marked uncertain so the
optimiser can prune the wrong ones. Unlike Open3D, only keyframes some gaps
apart are paired (:data:`LOOP_GAPS`), and odometry runs at the engine's
tracking resolution. Within a fragment drift stays small, and
the loop pairs remove most of what there is.

Poses here are fragment-from-camera: the fragment's frame is its first
camera's.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from .pair_registration import DEPTH_DIFF_MAX_M, Features, PairResult, feature_start, register_distant, within

# Open3D's pose graph settings for a fragment.
EDGE_PRUNE = 0.25
LOOP_PREFERENCE = 0.1
# Keyframe gaps that get a loop pair. Open3D pairs every two keyframes (190
# pairs in a fragment of 20). On the first 100 TUM teddy frames these gaps
# gave 7.6 mm of path error against 7.3 mm for all pairs and 56 mm for none,
# with under half the odometry runs.
LOOP_GAPS = frozenset({2, 3, 4, 6, 8, 12, 16})
# A loop pair inside a fragment may correct the odometry chain by this much
# and no more. Over 100 frames the chain drifts by millimetres to a few
# centimetres; ORB-started odometry on thin depth can return a pair far off
# that the optimiser does not always prune (on TUM teddy, fragments of
# well-tracked frames came out 85 to 160 mm wrong without this).
MAX_LOOP_CORRECTION_DEG = 10.0
MAX_LOOP_CORRECTION_M = 0.1


@dataclass
class Keyframe:
    local: int  # index within the fragment
    image: Any  # Open3D RGBDImage (intensity)
    depth: np.ndarray  # metres, the tracked depth
    features: Features


@dataclass
class Fragment:
    """A closed fragment: which frames, where each is, and its surface."""

    positions: list[int]
    poses: list[np.ndarray]  # fragment-from-camera
    cloud: Any  # Open3D PointCloud in the fragment's frame
    # This fragment's first camera from the previous fragment's last camera
    # (the odometry step between them), None for the first fragment.
    entry: np.ndarray | None
    loop_edges: int = 0
    failed_steps: int = 0


@dataclass
class FragmentBuilder:
    o3d: Any
    intrinsic: Any
    k: np.ndarray
    option: Any
    keyframe_every: int
    rng: np.random.Generator
    entry: np.ndarray | None = None
    positions: list[int] = field(default_factory=list)
    keyframes: list[Keyframe] = field(default_factory=list)
    failed_steps: int = 0

    def __post_init__(self) -> None:
        reg = self.o3d.pipelines.registration
        self._graph = reg.PoseGraph()
        self._pose = np.eye(4)  # fragment-from-camera of the latest frame

    def __len__(self) -> int:
        return len(self.positions)

    def add(
        self,
        position: int,
        image: Any,
        depth: np.ndarray,
        gray: np.ndarray,
        step: PairResult | None,
        features: Callable[[np.ndarray], Features],
    ) -> None:
        """Add the next frame. ``step`` is its odometry from the frame before
        (this-from-previous); None for the fragment's first frame."""
        reg = self.o3d.pipelines.registration
        local = len(self.positions)
        if local > 0:
            assert step is not None
            if not step.success:
                self.failed_steps += 1
            self._pose = self._pose @ np.linalg.inv(step.transform)
            self._graph.edges.append(reg.PoseGraphEdge(local - 1, local, step.transform, step.information, uncertain=False))
        self._graph.nodes.append(reg.PoseGraphNode(self._pose.copy()))
        self.positions.append(position)
        if local % self.keyframe_every == 0:
            self.keyframes.append(Keyframe(local, image, depth, features(gray)))

    def close(self, integrate: Callable[[list[int], list[np.ndarray]], Any]) -> Fragment:
        """Add the loop pairs, optimise, and fuse the fragment's surface."""
        loops = self._add_loop_edges()
        if len(self.positions) > 1:
            self._optimise()
        poses = [np.asarray(node.pose, dtype=np.float64) for node in self._graph.nodes]
        cloud = integrate(self.positions, poses)
        return Fragment(list(self.positions), poses, cloud, self.entry, loops, self.failed_steps)

    def _add_loop_edges(self) -> int:
        reg = self.o3d.pipelines.registration
        added = 0
        for i, a in enumerate(self.keyframes):
            for gap in sorted(LOOP_GAPS):
                if i + gap >= len(self.keyframes):
                    break
                b = self.keyframes[i + gap]
                start = feature_start(a.features, b.features, a.depth, b.depth, self.k, self.rng)
                pair = register_distant(self.o3d, a.image, b.image, self.intrinsic, self.option, start)
                # target-from-source as the odometry chain has it
                predicted = np.linalg.inv(self._graph.nodes[b.local].pose) @ self._graph.nodes[a.local].pose
                if pair.success and within(pair.transform, predicted, MAX_LOOP_CORRECTION_DEG, MAX_LOOP_CORRECTION_M):
                    self._graph.edges.append(
                        reg.PoseGraphEdge(a.local, b.local, pair.transform, pair.information, uncertain=True)
                    )
                    added += 1
        return added

    def _optimise(self) -> None:
        reg = self.o3d.pipelines.registration
        option = reg.GlobalOptimizationOption(
            max_correspondence_distance=DEPTH_DIFF_MAX_M,
            edge_prune_threshold=EDGE_PRUNE,
            preference_loop_closure=LOOP_PREFERENCE,
            reference_node=0,
        )
        reg.global_optimization(
            self._graph,
            reg.GlobalOptimizationLevenbergMarquardt(),
            reg.GlobalOptimizationConvergenceCriteria(),
            option,
        )

