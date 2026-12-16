"""Synthetic scenes rendered at known poses and fused with the app's legacy TSDF,
then run through MONOCLE's finish steps one at a time."""

from __future__ import annotations

import numpy as np
import open3d as o3d

UP = np.array([0.0, 0.0, 1.0])
W, H, F = 640, 480, 560.0
K = np.array([[F, 0, W / 2], [0, F, H / 2], [0, 0, 1.0]])


def look_at(eye, target):
    forward = (target - eye) / np.linalg.norm(target - eye)
    right = np.cross(forward, UP)
    right /= np.linalg.norm(right)
    down = np.cross(forward, right)
    rot = np.stack([right, down, forward])
    cfw = np.eye(4)
    cfw[:3, :3] = rot
    cfw[:3, 3] = -rot @ eye
    return cfw


def circle(radius=0.35, height=0.25, target=(0, 0, 0.05), count=36):
    t = np.asarray(target, float)
    return [look_at(np.array([radius * np.cos(a), radius * np.sin(a), height]), t)
            for a in np.radians(np.linspace(0, 360, count, endpoint=False))]


def open_cylinder(r, h, z0=0.0, n=96):
    m = o3d.geometry.TriangleMesh.create_cylinder(radius=r, height=h, resolution=n, split=8)
    m.translate((0, 0, z0 + h / 2))
    v = np.asarray(m.vertices)
    tris = np.asarray(m.triangles)
    # drop the caps: triangles whose vertices all sit at one end
    zc = v[tris][:, :, 2]
    cap = (np.ptp(zc, axis=1) < 1e-9)
    m.remove_triangles_by_mask(cap)
    m.remove_unreferenced_vertices()
    return m


def disc(r, z, n=96):
    m = o3d.geometry.TriangleMesh.create_cylinder(radius=r, height=1e-4, resolution=n)
    m.translate((0, 0, z))
    return m


def annulus_ring(r_in, r_out, z):
    m = o3d.geometry.TriangleMesh.create_cylinder(radius=r_out, height=1e-4, resolution=96)
    m.translate((0, 0, z))
    return m  # the inner hole is covered by the inner wall in a raycast anyway


class Scene:
    def __init__(self):
        self.parts = []  # (mesh, rgb, label)

    def add(self, mesh, rgb, label):
        self.parts.append((mesh, np.asarray(rgb, float), label))
        return self

    def raycast(self):
        scene = o3d.t.geometry.RaycastingScene()
        ids = []
        for mesh, _, _ in self.parts:
            ids.append(scene.add_triangles(o3d.t.geometry.TriangleMesh.from_legacy(mesh)))
        return scene, ids

    def render(self, cfw):
        if not hasattr(self, "_rc"):
            self._rc = self.raycast()
        scene, ids = self._rc
        wfc = np.linalg.inv(cfw)
        u, v = np.meshgrid(np.arange(W) + 0.5, np.arange(H) + 0.5)
        dirs_cam = np.stack([(u - K[0, 2]) / F, (v - K[1, 2]) / F, np.ones_like(u)], -1).reshape(-1, 3)
        dirs = dirs_cam @ wfc[:3, :3].T
        origins = np.broadcast_to(wfc[:3, 3], dirs.shape)
        rays = o3d.core.Tensor(np.hstack([origins, dirs]).astype(np.float32))
        out = scene.cast_rays(rays)
        t = out["t_hit"].numpy()
        geom = out["geometry_ids"].numpy()
        depth = np.where(np.isfinite(t), t, 0.0).reshape(H, W).astype(np.float32)  # dirs_cam z == 1, so t is z
        colour = np.zeros((H * W, 3), np.float32)
        lut = {gid: rgb for gid, (_, rgb, _) in zip(ids, self.parts)}
        for gid, rgb in lut.items():
            colour[geom == gid] = rgb
        return depth, colour.reshape(H, W, 3)


def fuse(scene: Scene, cfws, voxel=0.002, trunc_voxels=8):
    vol = o3d.pipelines.integration.ScalableTSDFVolume(
        voxel_length=voxel, sdf_trunc=voxel * trunc_voxels,
        color_type=o3d.pipelines.integration.TSDFVolumeColorType.RGB8)
    intr = o3d.camera.PinholeCameraIntrinsic(W, H, F, F, K[0, 2], K[1, 2])
    for cfw in cfws:
        depth, colour = scene.render(cfw)
        rgbd = o3d.geometry.RGBDImage.create_from_color_and_depth(
            o3d.geometry.Image((colour * 255).astype(np.uint8)), o3d.geometry.Image(depth),
            depth_scale=1.0, depth_trunc=3.0, convert_rgb_to_intensity=False)
        vol.integrate(rgbd, intr, cfw)
    return vol.extract_triangle_mesh()


def red_count(mesh):
    c = np.asarray(mesh.vertex_colors)
    if len(c) == 0:
        return 0
    return int(((c[:, 0] > 0.6) & (c[:, 1] < 0.4)).sum())


def copy(mesh):
    return o3d.geometry.TriangleMesh(mesh)
