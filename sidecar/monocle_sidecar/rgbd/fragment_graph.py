"""Placing fragments against each other: the second and third stages of the
robust reconstruction pipeline (Open3D's ``register_fragments`` and
``refine_registration``).

Neighbouring fragments are joined by the dense RGB-D odometry step between
the last frame of one and the first of the next. Open3D re-registers them
with ICP because it does not keep that step; ICP on downsampled fragment
clouds is coarser than odometry on full frames (on the rendered orbit it
turned 0.5 mm of error into 8 mm), so the step is used as it is. Every other
pair whose surfaces the chain puts near each other is a loop candidate
(:func:`could_overlap`; on the TUM teddy loop, trying all 253 pairs of 24
fragments took over two hours). Unlike Open3D, which matches every pair globally,
a candidate starts from where the odometry chain puts it, since drift over a
scan is small next to a fragment: ICP from that prediction, and global
matching (FPFH features, RANSAC) only when ICP finds too little overlap. A
loop edge is kept when the surfaces overlap enough and it corrects the
prediction by no more than drift could. The second test matters: on the
rendered orbit, global matching flipped a fragment 180 degrees onto the
table and wall and overlapped more than the true pose does. Kept edges are
marked uncertain so the pose graph can still prune them. One optimisation
places every fragment; the surviving loop edges are then refined from the
optimised poses and the graph optimised once more.

Node poses are world-from-fragment; the world is the first fragment's frame.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import numpy as np

from .fragment import Fragment

# Open3D's settings for fragment registration, as multiples of the voxel.
FEATURE_RADIUS = 5.0
NORMAL_RADIUS = 2.0
MATCH_DISTANCE = 1.4
# A loop pair must explain this share of the smaller cloud.
MIN_OVERLAP = 0.3
EDGE_PRUNE = 0.25
LOOP_PREFERENCE = 5.0
RANSAC_ITERATIONS = 100_000
RANSAC_CONFIDENCE = 0.999
# The most a loop edge may correct the odometry chain's prediction. Drift
# between fragments of a working scan is a few degrees and centimetres; a
# match past this is a symmetric surface matched the wrong way round.
MAX_CORRECTION_DEG = 20.0
MAX_CORRECTION_M = 0.2
# How near the predicted placement must bring a loop pair for it to be tried:
# the largest allowed shift plus what a 10 degree turn moves a point 1.5 m out.
CANDIDATE_REACH_M = 0.45
# Multiscale ICP: voxel multiples and iterations per scale, coarse to fine
# (Open3D's refine_registration).
ICP_SCALES = (1.0, 0.5, 0.25)
ICP_ITERATIONS = (50, 30, 14)


@dataclass
class Prepared:
    cloud: Any  # the fragment's surface, for ICP at every scale
    down: Any  # PointCloud with normals at the registration voxel
    fpfh: Any


@dataclass
class Edge:
    source: int
    target: int
    transform: np.ndarray  # target-from-source
    information: np.ndarray
    uncertain: bool


def prepare(o3d: Any, cloud: Any, voxel: float) -> Prepared:
    reg = o3d.pipelines.registration
    down = cloud.voxel_down_sample(voxel)
    down.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=voxel * NORMAL_RADIUS, max_nn=30))
    fpfh = reg.compute_fpfh_feature(down, o3d.geometry.KDTreeSearchParamHybrid(radius=voxel * FEATURE_RADIUS, max_nn=100))
    return Prepared(cloud, down, fpfh)


def _at_scale(o3d: Any, cloud: Any, voxel: float) -> Any:
    down = cloud.voxel_down_sample(voxel)
    down.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=voxel * NORMAL_RADIUS, max_nn=30))
    return down


def icp(o3d: Any, source: Prepared, target: Prepared, voxel: float, start: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Multiscale point-to-plane ICP, each scale on clouds thinned to it;
    returns the transform and its information matrix at the coarsest scale
    (the one :func:`overlaps` is judged at)."""
    reg = o3d.pipelines.registration
    transform = np.asarray(start, dtype=np.float64)
    for scale, iterations in zip(ICP_SCALES, ICP_ITERATIONS):
        size = voxel * scale
        src = source.down if scale == 1.0 else _at_scale(o3d, source.cloud, size)
        tgt = target.down if scale == 1.0 else _at_scale(o3d, target.cloud, size)
        result = reg.registration_icp(
            src,
            tgt,
            size * MATCH_DISTANCE,
            transform,
            reg.TransformationEstimationPointToPlane(),
            reg.ICPConvergenceCriteria(max_iteration=iterations),
        )
        transform = np.asarray(result.transformation)
    return transform, information(o3d, source, target, voxel, transform)


def information(o3d: Any, source: Prepared, target: Prepared, voxel: float, transform: np.ndarray) -> np.ndarray:
    """The edge's information matrix from the surfaces it joins, so odometry
    and loop edges between fragments are weighed on one scale."""
    reg = o3d.pipelines.registration
    return np.asarray(reg.get_information_matrix_from_point_clouds(source.down, target.down, voxel * MATCH_DISTANCE, transform))


def global_match(o3d: Any, source: Prepared, target: Prepared, voxel: float) -> np.ndarray | None:
    reg = o3d.pipelines.registration
    distance = voxel * MATCH_DISTANCE
    result = reg.registration_ransac_based_on_feature_matching(
        source.down,
        target.down,
        source.fpfh,
        target.fpfh,
        False,
        distance,
        reg.TransformationEstimationPointToPoint(False),
        4,
        [
            reg.CorrespondenceCheckerBasedOnEdgeLength(0.9),
            reg.CorrespondenceCheckerBasedOnDistance(distance),
        ],
        reg.RANSACConvergenceCriteria(RANSAC_ITERATIONS, RANSAC_CONFIDENCE),
    )
    if len(result.correspondence_set) == 0:
        return None
    return np.asarray(result.transformation)


def overlaps(information: np.ndarray, source: Prepared, target: Prepared) -> bool:
    """Open3D's test: the information's translation term counts matched
    points; a loop pair must match a fair share of the smaller cloud."""
    smaller = min(len(source.down.points), len(target.down.points))
    return smaller > 0 and information[5, 5] / smaller >= MIN_OVERLAP


def plausible(transform: np.ndarray, predicted: np.ndarray) -> bool:
    """Whether ``transform`` corrects ``predicted`` by no more than drift could."""
    delta = np.linalg.inv(predicted) @ transform
    angle = np.degrees(np.arccos(np.clip((np.trace(delta[:3, :3]) - 1) / 2, -1.0, 1.0)))
    return angle <= MAX_CORRECTION_DEG and float(np.linalg.norm(delta[:3, 3])) <= MAX_CORRECTION_M


def chain(steps: list[np.ndarray]) -> list[np.ndarray]:
    """World-from-fragment along neighbour steps (each current-from-previous)."""
    world_from = [np.eye(4)]
    for step in steps:
        world_from.append(world_from[-1] @ np.linalg.inv(step))
    return world_from


def could_overlap(src: Prepared, tgt: Prepared, predicted: np.ndarray) -> bool:
    """A cheap screen before ICP and global matching: a fair share of the
    source, placed where the odometry predicts, lies within
    :data:`CANDIDATE_REACH_M` of the target. A pair that fails it would need a
    correction near the :func:`plausible` limit to overlap. Most pairs around
    a long loop are far apart and fail it with one nearest-neighbour query."""
    if len(src.down.points) == 0 or len(tgt.down.points) == 0:
        return False
    placed = src.down.__class__(src.down)
    placed.transform(predicted)
    distance = np.asarray(placed.compute_point_cloud_distance(tgt.down))
    return float((distance <= CANDIDATE_REACH_M).mean()) >= MIN_OVERLAP


def loop_edge(o3d: Any, src: Prepared, tgt: Prepared, voxel: float, predicted: np.ndarray, s: int, t: int) -> Edge | None:
    """A loop edge between fragments ``s`` and ``t``, or None (see the module
    notes): ICP from the prediction, global matching if that overlaps too
    little, and either kept only within drift of the prediction. Pairs that
    cannot overlap within that drift are skipped first."""
    if not could_overlap(src, tgt, predicted):
        return None
    transform, info = icp(o3d, src, tgt, voxel, predicted)
    if overlaps(info, src, tgt) and plausible(transform, predicted):
        return Edge(s, t, transform, info, uncertain=True)
    start = global_match(o3d, src, tgt, voxel)
    if start is None or not plausible(start, predicted):
        return None
    transform, info = icp(o3d, src, tgt, voxel, start)
    if overlaps(info, src, tgt) and plausible(transform, predicted):
        return Edge(s, t, transform, info, uncertain=True)
    return None


def neighbour_start(previous: Fragment, current: Fragment) -> np.ndarray:
    """current-from-previous: the odometry step from the previous fragment's
    last camera into this one's first, after the previous fragment's own
    placement of that last camera."""
    assert current.entry is not None
    return current.entry @ np.linalg.inv(previous.poses[-1])


def find_edges(
    o3d: Any,
    fragments: list[Fragment],
    prepared: list[Prepared],
    voxel: float,
    check: Callable[[], None],
    report: Callable[[float], None],
) -> list[Edge]:
    n = len(fragments)
    steps = [neighbour_start(a, b) for a, b in zip(fragments, fragments[1:])]
    world_from = chain(steps)
    edges = [
        Edge(s, s + 1, step, information(o3d, prepared[s], prepared[s + 1], voxel, step), uncertain=False)
        for s, step in enumerate(steps)
    ]
    pairs = [(s, t) for s in range(n) for t in range(s + 2, n)]
    for done, (s, t) in enumerate(pairs, start=1):
        check()
        predicted = np.linalg.inv(world_from[t]) @ world_from[s]
        edge = loop_edge(o3d, prepared[s], prepared[t], voxel, predicted, s, t)
        if edge is not None:
            edges.append(edge)
        report(done / len(pairs))
    return edges


def optimise(
    o3d: Any, n: int, edges: list[Edge], voxel: float, start: list[np.ndarray] | None = None
) -> tuple[list[np.ndarray], list[Edge]]:
    """World-from-fragment for every fragment, and the edges the optimiser
    kept (it prunes loop edges that disagree with the rest). Nodes start at
    ``start``, or else along the chain of neighbour edges."""
    reg = o3d.pipelines.registration
    graph = reg.PoseGraph()
    if start is None:
        neighbour = {(e.source, e.target): e.transform for e in edges if not e.uncertain}
        start = chain([neighbour[(i - 1, i)] for i in range(1, n)])
    for pose in start:
        graph.nodes.append(reg.PoseGraphNode(pose))
    for e in edges:
        graph.edges.append(reg.PoseGraphEdge(e.source, e.target, e.transform, e.information, uncertain=e.uncertain))
    option = reg.GlobalOptimizationOption(
        max_correspondence_distance=voxel * MATCH_DISTANCE,
        edge_prune_threshold=EDGE_PRUNE,
        preference_loop_closure=LOOP_PREFERENCE,
        reference_node=0,
    )
    reg.global_optimization(
        graph, reg.GlobalOptimizationLevenbergMarquardt(), reg.GlobalOptimizationConvergenceCriteria(), option
    )
    survivors = {(edge.source_node_id, edge.target_node_id) for edge in graph.edges}
    kept = [e for e in edges if (e.source, e.target) in survivors]
    return [np.asarray(node.pose, dtype=np.float64) for node in graph.nodes], kept


def refine(o3d: Any, edges: list[Edge], prepared: list[Prepared], poses: list[np.ndarray], voxel: float) -> list[Edge]:
    """The loop edges again with ICP, from where the optimised poses put the
    pair; a refit that no longer overlaps keeps the edge it had. Odometry
    edges are left as they are."""
    out = []
    for e in edges:
        if e.uncertain:
            start = np.linalg.inv(poses[e.target]) @ poses[e.source]
            transform, info = icp(o3d, prepared[e.source], prepared[e.target], voxel, start)
            if overlaps(info, prepared[e.source], prepared[e.target]) and plausible(transform, start):
                e = Edge(e.source, e.target, transform, info, True)
        out.append(e)
    return out


def place_fragments(
    o3d: Any,
    fragments: list[Fragment],
    voxel: float,
    check: Callable[[], None] = lambda: None,
    report: Callable[[float], None] = lambda ratio: None,
) -> tuple[list[np.ndarray], int]:
    """World-from-fragment poses, and how many loop edges between fragments
    the optimiser kept."""
    if len(fragments) == 1:
        return [np.eye(4)], 0
    prepared = [prepare(o3d, fragment.cloud, voxel) for fragment in fragments]
    edges = find_edges(o3d, fragments, prepared, voxel, check, lambda r: report(0.8 * r))
    poses, edges = optimise(o3d, len(fragments), edges, voxel)
    if any(e.uncertain for e in edges):
        check()
        edges = refine(o3d, edges, prepared, poses, voxel)
        poses, edges = optimise(o3d, len(fragments), edges, voxel, poses)
    report(1.0)
    return poses, sum(e.uncertain for e in edges)
