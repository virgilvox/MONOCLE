"""Matching keypoints to map points near where a pose says they appear.

Matching descriptors against a pool of map points by a ratio test fails when
the pool holds look-alikes: the second-best match is as good as the best, and
the true match is thrown out. A checkerboard is the worst case (every corner
looks alike, and it repeats every quarter turn), and the map adds to it, since
a point the tracker failed to match is added again by the next keyframe. On
the turntable board fixtures, matching the window's 11,000 points left about
10 true matches out of 205, while each of the two newest keyframes alone gave
a good pose.

So the tracker seeds a pose from few points, then projects the whole local
map with it and matches each point only against keypoints within a few
pixels of where it lands (ORB-SLAM's "track local map"). Position does the
disambiguation the ratio test cannot.
"""

from __future__ import annotations

import numpy as np

# Search radius around a projected point, in full-resolution pixels. The seed
# pose comes from PnP with a 3 px inlier threshold, so true matches land within
# a few pixels; a wider radius only admits look-alikes.
GUIDE_RADIUS_PX = 6.0
# Most differing bits (of 256) for an ORB match. Looser than an unguided match
# would need, because position already narrows the candidates.
MAX_HAMMING = 64
# Best to second-best distance among the keypoints in the radius.
GUIDE_RATIO = 0.9

_POPCOUNT = np.array([bin(value).count("1") for value in range(256)], dtype=np.uint8)


def project(points: np.ndarray, cfw: np.ndarray, k: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Pixels of world ``points`` in a camera, and which lie in front of it."""
    cam = np.asarray(points, dtype=np.float64).reshape(-1, 3) @ cfw[:3, :3].T + cfw[:3, 3]
    in_front = cam[:, 2] > 1e-6
    z = np.where(in_front, cam[:, 2], 1.0)
    pixels = np.column_stack((k[0, 0] * cam[:, 0] / z + k[0, 2], k[1, 1] * cam[:, 1] / z + k[1, 2]))
    return pixels, in_front


def guided_matches(
    keypoints: np.ndarray,
    descriptors: np.ndarray | None,
    projected: np.ndarray,
    point_descriptors: np.ndarray,
    radius_px: float = GUIDE_RADIUS_PX,
    max_hamming: int = MAX_HAMMING,
    ratio: float = GUIDE_RATIO,
) -> tuple[np.ndarray, np.ndarray]:
    """``(keypoint_idx, point_idx)`` pairs matched by position and descriptor.

    Each projected point takes the closest-descriptor keypoint within
    ``radius_px`` if it is within ``max_hamming`` bits and clearly better than
    the next one there. A keypoint claimed by several points goes to the
    closest descriptor. ``point_idx`` indexes ``projected``.
    """
    empty = (np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64))
    if descriptors is None or len(keypoints) == 0 or len(projected) == 0:
        return empty
    keypoints = np.asarray(keypoints, dtype=np.float64).reshape(-1, 2)
    projected = np.asarray(projected, dtype=np.float64).reshape(-1, 2)
    point_i, key_j = _pairs_within(projected, keypoints, radius_px)
    if len(point_i) == 0:
        return empty
    distance = _POPCOUNT[np.bitwise_xor(point_descriptors[point_i], descriptors[key_j])].sum(axis=1, dtype=np.int64)

    # Best and second-best keypoint per point.
    order = np.lexsort((distance, point_i))
    point_i, key_j, distance = point_i[order], key_j[order], distance[order]
    first = np.ones(len(point_i), dtype=bool)
    first[1:] = point_i[1:] != point_i[:-1]
    starts = np.flatnonzero(first)
    has_second = np.zeros(len(starts), dtype=bool)
    second = np.full(len(starts), np.iinfo(np.int64).max)
    follows = starts + 1 < len(point_i)
    same = np.zeros(len(starts), dtype=bool)
    same[follows] = point_i[starts[follows] + 1] == point_i[starts[follows]]
    has_second[same] = True
    second[same] = distance[starts[same] + 1]
    best = distance[starts]
    keep = (best <= max_hamming) & (~has_second | (best < ratio * second))
    point_i, key_j, best = point_i[starts[keep]], key_j[starts[keep]], best[keep]

    # One point per keypoint: the closest descriptor wins.
    order = np.lexsort((best, key_j))
    key_j, point_i = key_j[order], point_i[order]
    unique = np.ones(len(key_j), dtype=bool)
    unique[1:] = key_j[1:] != key_j[:-1]
    return key_j[unique], point_i[unique]


def _pairs_within(a: np.ndarray, b: np.ndarray, radius: float) -> tuple[np.ndarray, np.ndarray]:
    """Index pairs ``(i, j)`` with ``|a[i] - b[j]| <= radius``, by bucketing
    ``b`` into cells one radius wide and searching each point's 3 x 3 cells."""
    lo = b.min(axis=0) - radius
    hi = b.max(axis=0) + radius
    near = np.all((a >= lo) & (a <= hi), axis=1)
    a_idx = np.flatnonzero(near)
    if len(a_idx) == 0:
        return np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64)
    cell_b = np.floor((b - lo) / radius).astype(np.int64) + 1
    cell_a = np.floor((a[a_idx] - lo) / radius).astype(np.int64) + 1
    rows = int(max(cell_a[:, 1].max(), cell_b[:, 1].max())) + 2
    key_b = cell_b[:, 0] * rows + cell_b[:, 1]
    order = np.argsort(key_b, kind="stable")
    sorted_keys = key_b[order]

    found_i, found_j = [], []
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            query = (cell_a[:, 0] + dx) * rows + (cell_a[:, 1] + dy)
            start = np.searchsorted(sorted_keys, query, side="left")
            stop = np.searchsorted(sorted_keys, query, side="right")
            counts = stop - start
            total = int(counts.sum())
            if total == 0:
                continue
            offsets = np.arange(total) - np.repeat(np.cumsum(counts) - counts, counts)
            found_i.append(np.repeat(a_idx, counts))
            found_j.append(order[np.repeat(start, counts) + offsets])
    if not found_i:
        return np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64)
    i = np.concatenate(found_i)
    j = np.concatenate(found_j)
    close = np.sum((a[i] - b[j]) ** 2, axis=1) <= radius * radius
    return i[close], j[close]
