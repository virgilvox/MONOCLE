"""Small windowed bundle adjustment in plain numpy.

Refines a handful of camera poses and the points they see by minimizing pixel
reprojection error, the step that turns depth-initialized map points into
triangulated ones. Depth Anything V2's depth is good to a few percent, which on
a 5 cm object 30 cm away is a centimeter: enough to put PnP several degrees
off. Triangulation across views 10 to 30 degrees apart pins the same points to
about a millimeter, and adjusting poses and points together keeps the two
consistent.

The solver is Levenberg-Marquardt with the usual Schur complement on the points
(each point's 3x3 block is inverted on its own, so the reduced system is only
6 x free poses square) and Huber weights against bad matches. It is written for
the tracker's window, a few poses and a few thousand points; nothing here is
sparse beyond the point blocks.

Gauge: at least one pose must be fixed. A soft depth prior per point (its depth
from the depth model in one camera, with a relative sigma) holds the scale,
which reprojection alone leaves free.

Poses are camera-from-world 4x4 matrices. The update is a left perturbation,
``T <- exp(xi) T`` with ``xi = (omega, v)``.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

PIXEL_HUBER = 2.0
# After a first solve, observations still off by more than this are treated as
# bad matches and the solve repeats without them (ORB-SLAM does the same).
OUTLIER_PX = 4.0
DEPTH_SIGMA_REL = 0.05
_MIN_Z = 1e-4


@dataclass
class BundleProblem:
    """Inputs to :func:`bundle_adjust`. Arrays are copied on solve, not mutated.

    Attributes:
        k: (3, 3) pinhole intrinsics shared by every camera.
        poses: (P, 4, 4) camera-from-world.
        fixed: (P,) True for poses held still (at least one).
        points: (N, 3) world points.
        obs_pose, obs_point: (M,) indices of each observation's pose and point.
        obs_px: (M, 2) observed pixel of that point in that camera.
        prior_pose, prior_point: (Q,) indices of each depth prior.
        prior_depth: (Q,) the depth model's z for that point in that camera.
    """

    k: np.ndarray
    poses: np.ndarray
    fixed: np.ndarray
    points: np.ndarray
    obs_pose: np.ndarray
    obs_point: np.ndarray
    obs_px: np.ndarray
    prior_pose: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=np.int64))
    prior_point: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=np.int64))
    prior_depth: np.ndarray = field(default_factory=lambda: np.zeros(0))
    huber_px: float = PIXEL_HUBER
    outlier_px: float = OUTLIER_PX
    depth_sigma_rel: float = DEPTH_SIGMA_REL


@dataclass(frozen=True)
class BundleResult:
    """Refined poses and points. ``inliers`` marks the observations kept for the
    final solve; ``residual_px`` is every observation's final error."""

    poses: np.ndarray
    points: np.ndarray
    residual_px: np.ndarray
    inliers: np.ndarray
    initial_cost: float
    final_cost: float


def rotation_from_vector(omega: np.ndarray) -> np.ndarray:
    """Rodrigues: the rotation matrix of axis-angle vector ``omega``."""
    theta = float(np.linalg.norm(omega))
    if theta < 1e-12:
        return np.eye(3)
    axis = omega / theta
    skew = _skew(axis)
    return np.eye(3) + np.sin(theta) * skew + (1.0 - np.cos(theta)) * (skew @ skew)


def bundle_adjust(problem: BundleProblem, iterations: int = 10) -> BundleResult:
    """Refine the free poses and every point. See the module docstring.

    Runs to convergence once, drops observations left beyond ``outlier_px``,
    and runs again on the rest.
    """
    fixed = np.asarray(problem.fixed, dtype=bool)
    if not fixed.any():
        raise ValueError("bundle_adjust needs at least one fixed pose")
    poses = np.array(problem.poses, dtype=np.float64, copy=True)
    points = np.array(problem.points, dtype=np.float64, copy=True)
    k = np.asarray(problem.k, dtype=np.float64)
    free = np.flatnonzero(~fixed)
    slot = np.full(len(poses), -1, dtype=np.int64)
    slot[free] = np.arange(len(free))
    terms = _Terms(problem, slot)
    initial = terms.cost(k, poses, points)

    poses, points, _ = _minimize(terms, k, poses, points, free, iterations)
    inliers = terms.reprojection_error(k, poses, points) <= problem.outlier_px
    if not inliers.all():
        terms.keep(inliers)
        poses, points, _ = _minimize(terms, k, poses, points, free, iterations)
        terms.keep(np.ones_like(inliers))
    final = terms.cost(k, poses, points)
    residual = terms.reprojection_error(k, poses, points)
    return BundleResult(poses, points, residual, inliers, float(initial), float(final))


def _minimize(terms, k, poses, points, free, iterations):
    """Levenberg-Marquardt from the given start; returns poses, points, cost."""
    cost = terms.cost(k, poses, points)
    damping = 1e-3
    for _ in range(iterations):
        system = terms.normal_equations(k, poses, points, len(free), len(points))
        step = _solve(system, damping)
        if step is None:
            damping *= 10.0
            continue
        trial_poses, trial_points = _apply(poses, points, free, *step)
        trial_cost = terms.cost(k, trial_poses, trial_points)
        if trial_cost < cost:
            converged = (cost - trial_cost) < 1e-6 * cost
            poses, points, cost = trial_poses, trial_points, trial_cost
            damping = max(damping / 3.0, 1e-7)
            if converged:
                break
        else:
            damping *= 5.0
            if damping > 1e6:
                break
    return poses, points, cost


class _Terms:
    """The residual blocks: reprojection per observation, depth per prior."""

    def __init__(self, problem: BundleProblem, slot: np.ndarray) -> None:
        self.obs_pose = np.asarray(problem.obs_pose, dtype=np.int64)
        self.obs_point = np.asarray(problem.obs_point, dtype=np.int64)
        self.obs_px = np.asarray(problem.obs_px, dtype=np.float64).reshape(-1, 2)
        self.prior_pose = np.asarray(problem.prior_pose, dtype=np.int64)
        self.prior_point = np.asarray(problem.prior_point, dtype=np.int64)
        self.prior_depth = np.asarray(problem.prior_depth, dtype=np.float64)
        self.huber = float(problem.huber_px)
        self.sigma = float(problem.depth_sigma_rel) * np.maximum(self.prior_depth, _MIN_Z)
        self.slot = slot
        self.active = np.ones(len(self.obs_pose))

    def keep(self, mask: np.ndarray) -> None:
        """Weight observations by ``mask`` (False drops one from the solve)."""
        self.active = np.asarray(mask, dtype=np.float64)

    # Residuals --------------------------------------------------------------

    def _project(self, k, poses, points):
        rot = poses[self.obs_pose, :3, :3]
        cam = np.einsum("mij,mj->mi", rot, points[self.obs_point]) + poses[self.obs_pose, :3, 3]
        z = cam[:, 2]
        ok = z > _MIN_Z
        safe = np.where(ok, z, 1.0)
        u = k[0, 0] * cam[:, 0] / safe + k[0, 2]
        v = k[1, 1] * cam[:, 1] / safe + k[1, 2]
        return cam, ok, np.column_stack((u, v)) - self.obs_px

    def _prior(self, poses, points):
        rot = poses[self.prior_pose, :3, :3]
        cam = np.einsum("mij,mj->mi", rot, points[self.prior_point]) + poses[self.prior_pose, :3, 3]
        return cam, (cam[:, 2] - self.prior_depth) / self.sigma

    def reprojection_error(self, k, poses, points) -> np.ndarray:
        _, ok, r = self._project(k, poses, points)
        return np.where(ok, np.linalg.norm(r, axis=1), np.inf)

    def cost(self, k, poses, points) -> float:
        _, ok, r = self._project(k, poses, points)
        norm = np.linalg.norm(r, axis=1)
        huber = np.where(norm <= self.huber, 0.5 * norm**2, self.huber * (norm - 0.5 * self.huber))
        # A point behind a camera costs as much as a gross outlier.
        total = float((np.where(ok, huber, self.huber * 50.0) * self.active).sum())
        if len(self.prior_point):
            _, rp = self._prior(poses, points)
            total += float(0.5 * (rp**2).sum())
        return total

    # Normal equations -------------------------------------------------------

    def normal_equations(self, k, poses, points, n_free: int, n_points: int):
        """Gauss-Newton blocks: H_pp (6F, 6F), H_pl (6F, N, 3), H_ll (N, 3, 3),
        b_p (6F,), b_l (N, 3), for minimizing the weighted squared residuals."""
        h_pp = np.zeros((6 * n_free, 6 * n_free))
        h_pl = np.zeros((6 * n_free, n_points, 3))
        h_ll = np.zeros((n_points, 3, 3))
        b_p = np.zeros(6 * n_free)
        b_l = np.zeros((n_points, 3))

        cam, ok, r = self._project(k, poses, points)
        norm = np.linalg.norm(r, axis=1)
        weight = np.where(norm <= self.huber, 1.0, self.huber / np.maximum(norm, 1e-12))
        weight = np.where(ok, weight, 0.0) * self.active
        z = np.where(ok, cam[:, 2], 1.0)
        fx, fy = k[0, 0], k[1, 1]
        j_cam = np.zeros((len(cam), 2, 3))
        j_cam[:, 0, 0] = fx / z
        j_cam[:, 0, 2] = -fx * cam[:, 0] / z**2
        j_cam[:, 1, 1] = fy / z
        j_cam[:, 1, 2] = -fy * cam[:, 1] / z**2
        self._accumulate(
            j_cam, cam, r, weight, self.obs_pose, self.obs_point, poses, h_pp, h_pl, h_ll, b_p, b_l
        )

        if len(self.prior_point):
            cam_p, rp = self._prior(poses, points)
            j_z = np.zeros((len(cam_p), 1, 3))
            j_z[:, 0, 2] = 1.0 / self.sigma
            self._accumulate(
                j_z,
                cam_p,
                rp[:, None],
                np.ones(len(cam_p)),
                self.prior_pose,
                self.prior_point,
                poses,
                h_pp,
                h_pl,
                h_ll,
                b_p,
                b_l,
            )
        return h_pp, h_pl, h_ll, b_p, b_l

    def _accumulate(self, j_cam, cam, r, weight, pose_idx, point_idx, poses, h_pp, h_pl, h_ll, b_p, b_l):
        # d(cam)/d(point) = R; d(cam)/d(xi) = [-[cam]x | I] for T <- exp(xi) T.
        j_point = np.einsum("mrc,mcj->mrj", j_cam, poses[pose_idx, :3, :3])
        d_pose = np.zeros((len(cam), 3, 6))
        d_pose[:, :, :3] = -_skew_batch(cam)
        d_pose[:, :, 3:] = np.eye(3)
        j_pose = np.einsum("mrc,mcj->mrj", j_cam, d_pose)

        w = weight[:, None, None]
        point_blocks = np.einsum("mri,mrj->mij", j_point * w, j_point).reshape(-1, 9)
        _scatter_add(h_ll, point_idx[:, None] * 9 + np.arange(9), point_blocks)
        _scatter_add(b_l, point_idx[:, None] * 3 + np.arange(3), -np.einsum("mri,mr->mi", j_point * w, r))

        slot = self.slot[pose_idx]
        moving = slot >= 0
        if not moving.any():
            return
        s = slot[moving]
        jp = j_pose[moving]
        jl = j_point[moving]
        wm = w[moving]
        rm = r[moving]
        pose_blocks = np.einsum("mri,mrj->mij", jp * wm, jp)
        cross = np.einsum("mri,mrj->mij", jp * wm, jl)
        grad = -np.einsum("mri,mr->mi", jp * wm, rm)
        rows = 6 * s[:, None] + np.arange(6)  # (m, 6): each observation's pose rows
        _scatter_add(h_pp, rows[:, :, None] * h_pp.shape[0] + rows[:, None, :], pose_blocks)
        point_rows = rows[:, :, None] * h_ll.shape[0] + point_idx[moving][:, None, None]
        _scatter_add(h_pl, point_rows * 3 + np.arange(3), cross)
        _scatter_add(b_p, rows, grad)


def _scatter_add(target: np.ndarray, flat_index: np.ndarray, values: np.ndarray) -> None:
    """``target.flat[flat_index] += values``, summing repeated indices.

    What ``np.add.at`` does, through ``bincount``: one pass instead of one
    ufunc call per block entry, which made accumulation a sixth of the
    adjustment time on scene-tracked windows."""
    flat = np.bincount(flat_index.ravel(), weights=values.ravel(), minlength=target.size)
    target += flat.reshape(target.shape)


def _solve(system, damping: float):
    """One damped Schur-complement solve; None if the reduced system is singular."""
    h_pp, h_pl, h_ll, b_p, b_l = system
    h_ll = h_ll + damping * np.einsum("nii->ni", h_ll)[:, :, None] * np.eye(3) + 1e-9 * np.eye(3)
    try:
        h_ll_inv = np.linalg.inv(h_ll)
    except np.linalg.LinAlgError:
        return None
    if h_pp.size == 0:
        return np.zeros(0), _per_point(h_ll_inv, b_l)
    h_pp = h_pp + damping * np.diag(np.diag(h_pp)) + 1e-9 * np.eye(len(h_pp))
    # The point blocks flattened to (6F, 3N), so the reduction runs as matrix
    # products (BLAS) rather than einsum loops: on a scene-tracked window with
    # thousands of points this was 20 of 28 seconds.
    rows = len(h_pp)
    coupling = h_pl.reshape(rows, -1)
    # H_pl H_ll^-1, one 3x3 product per point.
    t = np.matmul(h_pl.transpose(1, 0, 2), h_ll_inv).transpose(1, 0, 2).reshape(rows, -1)
    reduced = h_pp - t @ coupling.T
    rhs = b_p - t @ b_l.reshape(-1)
    try:
        d_pose = np.linalg.solve(reduced, rhs)
    except np.linalg.LinAlgError:
        return None
    d_point = _per_point(h_ll_inv, b_l - (d_pose @ coupling).reshape(b_l.shape))
    if not (np.isfinite(d_pose).all() and np.isfinite(d_point).all()):
        return None
    return d_pose, d_point


def _per_point(blocks: np.ndarray, vectors: np.ndarray) -> np.ndarray:
    """(N, 3, 3) times (N, 3), point by point."""
    return np.matmul(blocks, vectors[:, :, None])[:, :, 0]


def _apply(poses, points, free, d_pose, d_point):
    poses = poses.copy()
    for i, index in enumerate(free):
        xi = d_pose[6 * i : 6 * i + 6]
        update = np.eye(4)
        update[:3, :3] = rotation_from_vector(xi[:3])
        update[:3, 3] = xi[3:]
        poses[index] = update @ poses[index]
    return poses, points + d_point


def _skew(v: np.ndarray) -> np.ndarray:
    return np.array([[0.0, -v[2], v[1]], [v[2], 0.0, -v[0]], [-v[1], v[0], 0.0]])


def _skew_batch(v: np.ndarray) -> np.ndarray:
    out = np.zeros((len(v), 3, 3))
    out[:, 0, 1], out[:, 0, 2] = -v[:, 2], v[:, 1]
    out[:, 1, 0], out[:, 1, 2] = v[:, 2], -v[:, 0]
    out[:, 2, 0], out[:, 2, 1] = -v[:, 1], v[:, 0]
    return out
