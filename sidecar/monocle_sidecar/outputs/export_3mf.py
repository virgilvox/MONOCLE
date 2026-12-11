"""The per-vertex color 3MF for color printing, through lib3mf when installed."""

from __future__ import annotations

import logging
from pathlib import Path

from ..geometry_io import Vec3

_log = logging.getLogger(__name__)


def write_3mf(
    path: Path,
    verts: list[Vec3],
    tris: list[tuple[int, int, int]],
    cols: list[tuple[int, int, int]],
    name: str,
) -> bool:
    """Write a per-vertex color 3MF via lib3mf when installed.

    lib3mf is in the `walk` extra wherever it has a wheel (not arm64 Linux) and
    in `color-print`. When it is absent the 3MF is skipped with a log line and
    the caller keeps the STL/PLY/GLB/OBJ/USDZ outputs, never crashing. The write body
    is also best-effort against lib3mf API drift: any failure returns False.
    """
    try:
        import lib3mf
    except ImportError:
        _log.info(
            "lib3mf not installed; skipping 3MF export for %s "
            "(install the 'walk' or 'color-print' extra to enable colored 3MF)",
            path.name,
        )
        return False
    try:
        wrapper = lib3mf.get_wrapper()
        model = wrapper.CreateModel()
        mesh_object = model.AddMeshObject()
        mesh_object.SetName(name)

        positions = []
        for x, y, z in verts:
            pos = lib3mf.Position()
            pos.Coordinates[0] = float(x)
            pos.Coordinates[1] = float(y)
            pos.Coordinates[2] = float(z)
            positions.append(pos)

        indexed = []
        for a, b, c in tris:
            tri = lib3mf.Triangle()
            tri.Indices[0] = int(a)
            tri.Indices[1] = int(b)
            tri.Indices[2] = int(c)
            indexed.append(tri)

        mesh_object.SetGeometry(positions, indexed)

        color_group = model.AddColorGroup()
        property_ids = [
            color_group.AddColor(wrapper.RGBAToColor(int(r), int(g), int(b), 255))
            for r, g, b in cols
        ]

        group_id = color_group.GetResourceID()
        all_props = []
        for a, b, c in tris:
            props = lib3mf.TriangleProperties()
            props.ResourceID = group_id
            props.PropertyIDs[0] = property_ids[a]
            props.PropertyIDs[1] = property_ids[b]
            props.PropertyIDs[2] = property_ids[c]
            all_props.append(props)
        mesh_object.SetAllTriangleProperties(all_props)
        # The 3MF spec requires an object-level default whenever triangles carry
        # properties; lib3mf 2.5 refuses to write the file without one.
        if property_ids:
            mesh_object.SetObjectLevelProperty(group_id, property_ids[0])

        model.AddBuildItem(mesh_object, wrapper.GetIdentityTransform())
        writer = model.QueryWriter("3mf")
        writer.WriteToFile(str(path))
        return True
    except Exception as error:  # noqa: BLE001 - best-effort writer; the mesh floor stands
        _log.warning("3MF export failed for %s: %s", path, error)
        return False
