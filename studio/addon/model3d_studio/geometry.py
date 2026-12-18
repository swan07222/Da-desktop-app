"""Shared measures of meshes in the world: their points, their lowest point, their boxes, and matrices that may not be invertible.

Every tool that asks "how low is this", "what box does it fill" or "where are its points" asks here, so that they all give the same answer.
Points come from Blender's evaluated meshes (modifiers, pose and shape keys applied), read in one go with foreach_get."""
from __future__ import annotations

import math

from mathutils import Matrix, Vector
import numpy as np


def inverse(m):
    """The inverse of a matrix; a flattened one (a scale of 0) gives the nearest that exists instead of an error"""
    return m.inverted_safe()


def local_points(mesh):
    """(N, 3) float64 array of a mesh's points in its own space"""
    co = np.empty(len(mesh.vertices) * 3, np.float64)
    mesh.vertices.foreach_get('co', co)
    return co.reshape(-1, 3)


def transform(points, matrix):
    """(N, 3) points through a 4x4 matrix"""
    m = np.array(matrix)
    return points @ m[:3, :3].T + m[:3, 3]


def world_points(o, depsgraph):
    """(N, 3) points of an object's evaluated mesh, in the world"""
    e = o.evaluated_get(depsgraph)
    mesh = e.to_mesh()
    try:
        co = local_points(mesh)
    finally:
        e.to_mesh_clear()
    return transform(co, e.matrix_world)


def box_of(o):
    """(lowest corner, highest corner) of an object's box, in its own axes"""
    c = [Vector(p) for p in o.bound_box]
    return Vector(map(min, zip(*c))), Vector(map(max, zip(*c)))


def world_box(o):
    """(lowest corner, highest corner) of the box in the world that holds an object's box"""
    c = [o.matrix_world @ Vector(p) for p in o.bound_box]
    return Vector(map(min, zip(*c))), Vector(map(max, zip(*c)))


def _box_floor(e):
    """The lowest corner height of an evaluated object's box in the world: never above its lowest point"""
    m = e.matrix_world
    return min((m @ Vector(p)).z for p in e.bound_box)


def lowest_z(o, depsgraph):
    """Height of the lowest point of an object's evaluated mesh; inf when it has none"""
    e = o.evaluated_get(depsgraph)
    mesh = e.to_mesh()
    try:
        co = np.empty(len(mesh.vertices) * 3, np.float32)
        mesh.vertices.foreach_get('co', co)
    finally:
        e.to_mesh_clear()
    if not len(co):
        return math.inf
    row = np.array(e.matrix_world[2])
    return float((co.reshape(-1, 3) @ row[:3] + row[3]).min())


def lowest_of(meshes, depsgraph):
    """The lowest height of some meshes, inf when none has a point. Meshes whose box lies above the best so far are not read"""
    order = sorted(((_box_floor(o.evaluated_get(depsgraph)), n, o) for n, o in enumerate(meshes)), key=lambda x: x[:2])
    best = math.inf
    for floor, _, o in order:
        if floor > best:
            break
        best = min(best, lowest_z(o, depsgraph))
    return best


def lowest_point(meshes, depsgraph):
    """The lowest point (a Vector) of some meshes, None when there is none. When several are as low, the first mesh's counts"""
    best = None
    for o in meshes:
        e = o.evaluated_get(depsgraph)
        if best is not None and _box_floor(e) >= best.z:
            continue                                        # its box lies above the best so far: no point of it can be lower
        e_mesh = e.to_mesh()
        try:
            co = np.empty(len(e_mesh.vertices) * 3, np.float32)
            e_mesh.vertices.foreach_get('co', co)
        finally:
            e.to_mesh_clear()
        if not len(co):
            continue
        p = transform(co.reshape(-1, 3), e.matrix_world)
        q = p[p[:, 2].argmin()]
        if best is None or q[2] < best.z:
            best = Vector(map(float, q))
    return best


def bottom(o, depsgraph=None):
    """Height of the lowest point of a thing. A mesh is measured on its points, so a tilted thing stands on its lowest corner,
    not on the corner of its box; anything else on its box"""
    if o.type == 'MESH':
        import bpy
        z = lowest_z(o, depsgraph or bpy.context.evaluated_depsgraph_get())
        if not math.isinf(z):
            return z
    lo, hi = box_of(o)
    return min((o.matrix_world @ Vector((x, y, z))).z for x in (lo.x, hi.x) for y in (lo.y, hi.y) for z in (lo.z, hi.z))


def two_bone(a, b, reach):
    """A limb of two bones a and b long that reaches reach: (how far it really reaches, how far along that line the middle joint is,
    how far the middle joint is off that line). The reach is kept between folded and straight"""
    d = min(max(reach, abs(a - b) + .001), (a + b) * .999)
    x = (a * a - b * b + d * d) / (2 * d)
    return d, x, math.sqrt(max(0, a * a - x * x))


def frame(along, forward):
    """Rotation whose y runs along a direction and whose z points as near to forward as it can. A direction of no length, or a forward
    along it, still gives a rotation"""
    y = Vector(along)
    y = y.normalized() if y.length > 1e-9 else Vector((0, 1, 0))
    z = Vector(forward) - y * Vector(forward).dot(y)
    if z.length < 1e-6:
        z = y.orthogonal()
    z.normalize()
    return Matrix((y.cross(z), y, z)).transposed()
