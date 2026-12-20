"""Run inside Blender by test_contact_math.py: the clipping measures of contact_fixes (depth, inside, how far out) against the way they
were measured before (one BVHTree ray cast after another, kept here as it was). Prints one CASE line per measure."""

import json
import math
import time

import bpy
from mathutils import Euler, Vector
from mathutils.bvhtree import BVHTree
import numpy as np

from model3d_studio import contact_fixes as CF

_RAY = Vector((0.0123, 0.0217, 1)).normalized()


# ---------- as it was ----------


def old_pieces(objects, depsgraph):
    out = []
    for o in objects:
        e = o.evaluated_get(depsgraph)
        mesh = e.to_mesh()
        try:
            m = e.matrix_world
            co = [m @ v.co for v in mesh.vertices]
            polys = [list(p.vertices) for p in mesh.polygons]
            keys = [p.edge_keys for p in mesh.polygons]
        finally:
            e.to_mesh_clear()
        count, parent = {}, list(range(len(polys)))

        def find(x):
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        first = {}
        for i, ks in enumerate(keys):
            for k in ks:
                count[k] = count.get(k, 0) + 1
                if k in first:
                    parent[find(i)] = find(first[k])
                else:
                    first[k] = i
        islands = {}
        for i in range(len(polys)):
            islands.setdefault(find(i), []).append(i)
        for faces in islands.values():
            if any(count[k] != 2 for i in faces for k in keys[i]):
                continue
            used = sorted({v for i in faces for v in polys[i]})
            at = {v: n for n, v in enumerate(used)}
            pts = [co[v] for v in used]
            tree = BVHTree.FromPolygons(pts, [[at[v] for v in polys[i]] for i in faces])
            arr = np.array([tuple(p) for p in pts])
            out.append((tree, arr.min(axis=0), arr.max(axis=0)))
    return out


def old_inside(tree, p):
    hits, start = 0, p
    for _ in range(64):
        hit, _, _, dist = tree.ray_cast(start, _RAY)
        if hit is None:
            break
        hits += 1
        start = hit + _RAY * 1e-5
    return hits % 2 == 1


def old_depth(points, pieces):
    worst, at = 0.0, None
    for tree, lo, hi in pieces:
        near = np.where(np.all((points >= lo - 1e-6) & (points <= hi + 1e-6), axis=1))[0]
        for i in near:
            p = Vector(points[i])
            if old_inside(tree, p):
                d = tree.find_nearest(p)[3]
                if d > worst:
                    worst, at = d, int(i)
    return worst, at


def old_any_inside(points, pieces, tol):
    for tree, lo, hi in pieces:
        near = np.where(np.all((points >= lo + tol) & (points <= hi - tol), axis=1))[0]
        for i in near:
            p = Vector(points[i])
            if old_inside(tree, p) and tree.find_nearest(p)[3] > tol:
                return True
    return False


def old_need(points, pieces, ways, far=CF.FAR):
    out = {}
    for n, w in enumerate(ways):
        step = np.array(tuple(w))
        s, found = 0.0, None
        while s <= far:
            s += 0.05
            if not old_any_inside(points + step * s, pieces, CF.TOL):
                found = s
                break
        if found is None:
            continue
        lo, hi = max(0.0, found - 0.05), found
        for _ in range(5):
            mid = (lo + hi) / 2
            if old_any_inside(points + step * mid, pieces, CF.TOL):
                lo = mid
            else:
                hi = mid
        out[n] = hi
    return out


# ---------- the scene ----------


def case(**what):
    print('CASE', json.dumps(what), flush=True)


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
made = []
for kind, at, turn, size in (
    ('cube', (0, 0, 0.5), (0, 0, 0.4), (0.6, 0.4, 0.5)),
    ('sphere', (2, 0, 0.6), (0, 0, 0), (0.5, 0.5, 0.5)),
    ('torus', (-2, 0, 0.3), (0.3, 0.2, 0), (1, 1, 1)),
    ('cone', (0, 2, 0.5), (0, 0.2, 0), (0.4, 0.4, 0.5)),
    ('cube', (0, -2, 0.5), (0, 0, 0), (3, 0.2, 0.4)),
    ('plane', (2, 2, 0.5), (0, 0, 0), (1, 1, 1)),
):
    {
        'cube': bpy.ops.mesh.primitive_cube_add,
        'sphere': bpy.ops.mesh.primitive_uv_sphere_add,
        'torus': bpy.ops.mesh.primitive_torus_add,
        'cone': bpy.ops.mesh.primitive_cone_add,
        'plane': bpy.ops.mesh.primitive_plane_add,
    }[kind](location=at)
    o = bpy.context.object
    o.rotation_euler, o.scale = Euler(turn), size  # scaled and turned: measured in the world, in metres
    made.append(o)
bpy.context.view_layer.update()
depsgraph = bpy.context.evaluated_depsgraph_get()
old = old_pieces(made, depsgraph)
new = CF._pieces(made, depsgraph)
case(
    case='pieces',
    old=len(old),
    new=len(new),
    boxes=float(max(np.abs(a[1] - b.lo).max() + np.abs(a[2] - b.hi).max() for a, b in zip(old, new))),
)

rng = np.random.default_rng(7)
cloud = np.concatenate([rng.uniform(np.array(o.location) - 1.2, np.array(o.location) + 1.2, (1500, 3)) for o in made])
inside_old = np.array(
    [
        any(
            lo[0] - 1e-6 <= p[0] <= hi[0] + 1e-6
            and lo[1] - 1e-6 <= p[1] <= hi[1] + 1e-6
            and lo[2] - 1e-6 <= p[2] <= hi[2] + 1e-6
            and old_inside(tree, Vector(p))
            for tree, lo, hi in old
        )
        for p in cloud
    ]
)
inside_new = np.zeros(len(cloud), bool)
for piece in new:
    near = np.all((cloud >= piece.lo - 1e-6) & (cloud <= piece.hi + 1e-6), axis=1)
    inside_new[np.nonzero(near)[0][CF._inside(cloud[near], piece)]] = True
case(case='inside', points=len(cloud), inside=int(inside_old.sum()), differ=int((inside_old != inside_new).sum()))

t = time.perf_counter()
d_old = old_depth(cloud, old)
t_old = time.perf_counter() - t
t = time.perf_counter()
d_new = CF.depth(cloud, new)
t_new = time.perf_counter() - t
case(case='depth', old=d_old, new=d_new, seconds_old=round(t_old, 3), seconds_new=round(t_new, 3))

# bodies partly inside a thing: how far they must move out, along each way
for n, (middle, half) in enumerate(
    (
        ((0.25, 0.1, 0.6), (0.15, 0.1, 0.2)),
        ((1.6, 0, 0.6), (0.12, 0.12, 0.3)),
        ((-2, 0, 0.3), (0.3, 0.3, 0.05)),
        ((0, -2, 0.5), (0.1, 0.3, 0.1)),
    )
):
    body = rng.uniform(np.array(middle) - half, np.array(middle) + half, (250, 3))
    ways = CF.UP_WAYS + CF.WAYS
    t = time.perf_counter()
    need_old = old_need(body, old, ways)
    t_old = time.perf_counter() - t
    t = time.perf_counter()
    need_new = CF._need(body, new, ways)
    t_new = time.perf_counter() - t
    case(
        case=f'need{n}',
        old={str(k): v for k, v in need_old.items()},
        new={str(k): v for k, v in need_new.items()},
        seconds_old=round(t_old, 3),
        seconds_new=round(t_new, 3),
    )

# a finer thing and a whole body of points against it: the case that took minutes before
bpy.ops.mesh.primitive_uv_sphere_add(location=(0, 6, 0.8), segments=64, ring_count=32, radius=0.8)
ball = bpy.context.object
bpy.context.view_layer.update()
depsgraph = bpy.context.evaluated_depsgraph_get()
old, new = old_pieces([ball], depsgraph), CF._pieces([ball], depsgraph)
body = rng.uniform(np.array((0.55, 6, 0.8)) - (0.25, 0.2, 0.6), np.array((0.55, 6, 0.8)) + (0.25, 0.2, 0.6), (3000, 3))
ways = CF.WAYS[:4]
t = time.perf_counter()
need_old = old_need(body, old, ways)
t_old = time.perf_counter() - t
t = time.perf_counter()
need_new = CF._need(body, new, ways)
t_new = time.perf_counter() - t
case(
    case='need_fine',
    old={str(k): v for k, v in need_old.items()},
    new={str(k): v for k, v in need_new.items()},
    seconds_old=round(t_old, 3),
    seconds_new=round(t_new, 3),
)

# a body sitting in a ring (a chair's frame, a tub): most of its points inside the ring's box but outside the ring itself
bpy.ops.mesh.primitive_torus_add(
    location=(6, 0, 0.5), major_radius=1, minor_radius=0.25, major_segments=96, minor_segments=24
)
ring = bpy.context.object
bpy.context.view_layer.update()
depsgraph = bpy.context.evaluated_depsgraph_get()
old, new = old_pieces([ring], depsgraph), CF._pieces([ring], depsgraph)
r, a, z = rng.uniform(0, 0.82, 3000), rng.uniform(0, math.tau, 3000), rng.uniform(0.3, 0.7, 3000)
body = np.stack((6 + r * np.cos(a), r * np.sin(a), z), axis=1)
ways = CF.WAYS[::4]
t = time.perf_counter()
need_old = old_need(body, old, ways)
t_old = time.perf_counter() - t
t = time.perf_counter()
need_new = CF._need(body, new, ways)
t_new = time.perf_counter() - t
case(
    case='need_ring',
    old={str(k): v for k, v in need_old.items()},
    new={str(k): v for k, v in need_new.items()},
    seconds_old=round(t_old, 3),
    seconds_new=round(t_new, 3),
)

# a table, and a person who walks around it for many frames: many points within the table's box but outside its top and legs
pieces_of_table = []
for at, size in (
    ((0, -6, 0.75), (0.8, 0.5, 0.03)),
    ((0.7, -5.6, 0.36), (0.04, 0.04, 0.36)),
    ((-0.7, -5.6, 0.36), (0.04, 0.04, 0.36)),
    ((0.7, -6.4, 0.36), (0.04, 0.04, 0.36)),
    ((-0.7, -6.4, 0.36), (0.04, 0.04, 0.36)),
):
    bpy.ops.mesh.primitive_cube_add(location=at)
    bpy.context.object.scale = size
    pieces_of_table.append(bpy.context.object)
bpy.context.view_layer.update()
depsgraph = bpy.context.evaluated_depsgraph_get()
old, new = old_pieces(pieces_of_table, depsgraph), CF._pieces(pieces_of_table, depsgraph)
under = rng.uniform((-0.75, -6.45, 0), (0.75, -5.55, 0.7), (20000, 3))
under = under[
    ~np.array(
        [any(np.all(np.abs(p - np.array(o.location)) < np.array(o.scale)) for o in pieces_of_table) for p in under]
    )
]
knee = rng.uniform((0.6, -5.7, 0.3), (0.75, -5.5, 0.45), (300, 3))
body = np.concatenate((under, knee))
ways = CF.WAYS[::4]
t = time.perf_counter()
need_old = old_need(body, old, ways)
t_old = time.perf_counter() - t
t = time.perf_counter()
need_new = CF._need(body, new, ways)
t_new = time.perf_counter() - t
case(
    case='need_table',
    old={str(k): v for k, v in need_old.items()},
    new={str(k): v for k, v in need_new.items()},
    seconds_old=round(t_old, 3),
    seconds_new=round(t_new, 3),
)

# a body in the ring's hole, a little of it inside the ring: every step asks about every point in the hole
old, new = old_pieces([ring], depsgraph), CF._pieces([ring], depsgraph)
r, a, z = rng.uniform(0, 0.76, 20000), rng.uniform(0, math.tau, 20000), rng.uniform(0.35, 0.65, 20000)
body = np.stack((6 + r * np.cos(a), r * np.sin(a), z), axis=1)
ways = CF.UP_WAYS
t = time.perf_counter()
need_old = old_need(body, old, ways)
t_old = time.perf_counter() - t
t = time.perf_counter()
need_new = CF._need(body, new, ways)
t_new = time.perf_counter() - t
case(
    case='need_hole',
    old={str(k): v for k, v in need_old.items()},
    new={str(k): v for k, v in need_new.items()},
    seconds_old=round(t_old, 3),
    seconds_new=round(t_new, 3),
)
