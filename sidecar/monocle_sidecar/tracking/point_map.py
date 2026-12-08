"""Map points seen across keyframes, for PnP tracking and bundle adjustment.

A point starts from one keyframe's depth and gains an observation each time a
later keyframe matches it. Those observations are what bundle adjustment needs
to triangulate the point instead of trusting the depth model. Each point keeps
the descriptor from its latest observation, so a turning object stays
matchable as its surfaces foreshorten.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np

from ..geometry.bundle import BundleProblem
from ..geometry.two_view import ratio_matches


@dataclass
class Keyframe:
    """A placed frame: its pose, which points it saw, and where.

    ``frame`` holds what fusion needs (depth, color, mask) until the frame is
    fused, then is dropped. ``scale`` is the depth scale, relative to the
    map's shared affine, the tracker placed it at.
    """

    index: int
    cfw: np.ndarray
    point_ids: np.ndarray
    pixels: np.ndarray
    frame: Any = None
    fused: bool = False
    scale: float = 1.0


@dataclass
class PointMap:
    xyz: np.ndarray = field(default_factory=lambda: np.zeros((0, 3)))
    descriptors: np.ndarray = field(default_factory=lambda: np.zeros((0, 32), dtype=np.uint8))
    # The keyframe (position in ``keyframes``) and depth a point started from.
    prior_keyframe: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=np.int64))
    prior_depth: np.ndarray = field(default_factory=lambda: np.zeros(0))
    keyframes: list[Keyframe] = field(default_factory=list)

    def __len__(self) -> int:
        return len(self.xyz)

    def add_points(self, xyz: np.ndarray, descriptors: np.ndarray, keyframe: int, depth: np.ndarray) -> np.ndarray:
        """Append points first seen by ``keyframe``; returns their ids."""
        start = len(self.xyz)
        self.xyz = np.vstack((self.xyz, np.asarray(xyz, dtype=np.float64).reshape(-1, 3)))
        self.descriptors = np.vstack((self.descriptors, np.asarray(descriptors, dtype=np.uint8).reshape(-1, 32)))
        self.prior_keyframe = np.concatenate((self.prior_keyframe, np.full(len(xyz), keyframe, dtype=np.int64)))
        self.prior_depth = np.concatenate((self.prior_depth, np.asarray(depth, dtype=np.float64).reshape(-1)))
        return np.arange(start, len(self.xyz))

    def observation_counts(self) -> np.ndarray:
        """How many keyframes observe each point."""
        counts = np.zeros(len(self.xyz), dtype=np.int64)
        for keyframe in self.keyframes:
            np.add.at(counts, keyframe.point_ids, 1)
        return counts

    def seen_by(self, keyframes: list[Keyframe]) -> np.ndarray:
        """Ids of every point observed by any of ``keyframes``."""
        if not keyframes:
            return np.zeros(0, dtype=np.int64)
        return np.unique(np.concatenate([kf.point_ids for kf in keyframes]))

    def match(
        self, matcher: Any, descriptors: np.ndarray | None, candidates: np.ndarray, ratio: float
    ) -> tuple[np.ndarray, np.ndarray]:
        """``(frame_idx, point_ids)`` of ratio-tested matches against ``candidates``."""
        empty = (np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64))
        if descriptors is None or len(candidates) < 2:
            return empty
        matched = ratio_matches(matcher, descriptors, self.descriptors[candidates], ratio, 1)
        if matched is None:
            return empty
        frame_idx, cand_idx = matched
        point_ids = candidates[cand_idx]
        # Two keypoints may claim one point; keep the first so each is seen once.
        _, first = np.unique(point_ids, return_index=True)
        return frame_idx[first], point_ids[first]

    def window_problem(
        self, k: np.ndarray, window: list[int], **settings: float
    ) -> tuple[BundleProblem, list[int], np.ndarray] | None:
        """The bundle problem for keyframes ``window`` (positions) and their points.

        Keyframes outside the window that also see those points join as fixed
        poses, which hold the window to the rest of the map. Keyframe 0 is the
        world and is always fixed. Points seen by a single keyframe are left
        out: their three coordinates absorb that one view and its depth prior
        exactly, so they cannot inform any pose. Tracking the whole scene, they
        were most of the problem. :meth:`set_poses` carries them instead.
        If nothing would be fixed, the oldest window
        keyframe is. Returns the problem, the keyframe position of each pose
        slot, and the point ids of each point slot; None if there is nothing to
        solve. ``settings`` pass through to :class:`BundleProblem`
        (``huber_px``, ``depth_sigma_rel``).
        """
        point_ids = self.seen_by([self.keyframes[i] for i in window])
        point_ids = point_ids[self.observation_counts()[point_ids] >= 2]
        if len(point_ids) == 0:
            return None
        local = np.full(len(self.xyz), -1, dtype=np.int64)
        local[point_ids] = np.arange(len(point_ids))
        in_window = set(window)

        slots: list[int] = []
        obs_pose, obs_point, obs_px = [], [], []
        for position, kf in enumerate(self.keyframes):
            seen = local[kf.point_ids] >= 0
            if position not in in_window and not seen.any():
                continue
            slot = len(slots)
            slots.append(position)
            obs_pose.append(np.full(int(seen.sum()), slot))
            obs_point.append(local[kf.point_ids[seen]])
            obs_px.append(kf.pixels[seen])
        fixed = np.array([pos not in in_window or pos == 0 for pos in slots])
        if not fixed.any():
            fixed[int(np.argmin(slots))] = True
        slot_of = {pos: s for s, pos in enumerate(slots)}

        prior_pos = self.prior_keyframe[point_ids]
        has_prior = np.array([pos in slot_of for pos in prior_pos.tolist()], dtype=bool)
        problem = BundleProblem(
            k=k,
            poses=np.stack([self.keyframes[pos].cfw for pos in slots]),
            fixed=fixed,
            points=self.xyz[point_ids],
            obs_pose=np.concatenate(obs_pose),
            obs_point=np.concatenate(obs_point),
            obs_px=np.concatenate(obs_px),
            prior_pose=np.array([slot_of[pos] for pos in prior_pos[has_prior].tolist()], dtype=np.int64),
            prior_point=np.flatnonzero(has_prior),
            prior_depth=self.prior_depth[point_ids][has_prior],
            **settings,
        )
        return problem, slots, point_ids

    def set_poses(self, poses: dict[int, np.ndarray]) -> None:
        """Move keyframes (by position) to new camera-from-world poses,
        carrying the points only they see so those keep their place in view."""
        counts = self.observation_counts()
        for position, cfw in poses.items():
            keyframe = self.keyframes[position]
            own = keyframe.point_ids[counts[keyframe.point_ids] == 1]
            if len(own):
                moved = np.linalg.inv(cfw) @ keyframe.cfw
                self.xyz[own] = self.xyz[own] @ moved[:3, :3].T + moved[:3, 3]
            keyframe.cfw = np.array(cfw, dtype=np.float64)

    def drop_observations(self, slots: list[int], point_ids: np.ndarray, keep: np.ndarray) -> None:
        """Remove observations a bundle solve rejected, in the order
        :meth:`window_problem` emitted them."""
        local = np.full(len(self.xyz), -1, dtype=np.int64)
        local[point_ids] = np.arange(len(point_ids))
        cursor = 0
        for position in slots:
            kf = self.keyframes[position]
            seen = np.flatnonzero(local[kf.point_ids] >= 0)
            verdict = keep[cursor : cursor + len(seen)]
            cursor += len(seen)
            if verdict.all():
                continue
            drop = np.zeros(len(kf.point_ids), dtype=bool)
            drop[seen[~verdict]] = True
            kf.point_ids = kf.point_ids[~drop]
            kf.pixels = kf.pixels[~drop]
