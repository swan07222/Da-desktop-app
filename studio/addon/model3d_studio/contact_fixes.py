"""Fixes where a body meets a thing: a body inside a thing (clipping), a thing in the air, a person in the wrong place.

Each fix is a generator for fixes.Preview, like those in fixes.py. Depth is measured on Blender's evaluated meshes the way the client's
checker measures it: points of every body part (its corners, and more along its edges) inside a closed piece of a thing. Only closed
pieces count, as for the checker. Whether a fix was enough is still for the checker to say."""

from __future__ import annotations

import math

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np

from . import frames as F, pose_tools as P, scene_tools as S
from .fixes import Stuck, _runs, move_person
from .geometry import bottom, box_of, inverse, local_points, transform, world_box
from .people import CHAINS, curves, rig_of as rig_of, root_of  # rig_of, root_of: also asked for here by other modules

MARGIN = 0.03  # metres left free after a fix
TOL = 0.005  # deeper than this counts as inside
EASE_STEP = 0.04  # metres per frame at most while a move comes and goes: far below the checker's jumps (0.3 m)
FAR = 2.0  # the furthest a thing or a person is moved out
LEFT_OVER = 0.02  # metres still inside after a person was moved out: more than this and the fix says it cannot
BIG = 2.5  # metres: a thing longer than this (a floor, a wall) is never moved with another
TOUCH = 0.01  # metres: boxes this close count as joined
GROUP_MOST = 30  # pieces at most in one group of things
SETTLE = 0.3  # metres: a moved thing settles on a surface this close above or below it
EDGE_POINTS_UP_TO = 400  # meshes with fewer edges get points along their edges too (small, coarse body parts)
FOLLOW_FLOOR = (
    0.02,
    0.6,
)  # metres: at the new place a person goes up or down with the floor when it is this much higher or lower
BLOCK = 2_000_000  # point and triangle pairs worked out at once (memory: about 50 bytes each)
VOXEL = 0.001  # metres: the clipping search keeps one point of each cube this size
WAYS = [Vector((math.cos(a), math.sin(a), 0)) for a in (i * math.tau / 16 for i in range(16))]
UP_WAYS = [Vector((0, 0, 1))] + [(w * 0.5 + Vector((0, 0, 0.87))).normalized() for w in WAYS[::2]]
_RAY = Vector((0.0123, 0.0217, 1)).normalized()  # never exactly along an edge of a box


# ---------- Who and what ----------


def thing_group(o, people=None):
    """The thing and what is joined to it (the legs of a table made of several pieces, a lamp on it): moved together.
    Floors, walls, people and moving things are never part of it. people: scene_tools.people_names(), when the caller has it"""
    people = S.people_names() if people is None else people
    scene = bpy.context.scene
    boxes = {}

    def box(x):
        if x.name not in boxes:
            boxes[x.name] = world_box(x)
        return boxes[x.name]

    def big(x):
        lo, hi = box(x)
        return max(hi - lo) > BIG

    candidates = [
        x
        for x in scene.objects
        if x.type == 'MESH' and x.name not in people and not x.hide_render and S.movable(x, people) and not big(x)
    ]
    group, todo = [o], [o]
    while todo and len(group) < GROUP_MOST:
        a = todo.pop()
        alo, ahi = box(a)
        for x in candidates:
            if x in group:
                continue
            lo, hi = box(x)
            if all(min(ahi[i], hi[i]) - max(alo[i], lo[i]) > -TOUCH for i in range(3)):
                group.append(x)
                todo.append(x)
    return group


# ---------- Closed pieces and points ----------


class Piece:
    """A closed piece of a mesh, in the world: its triangles, its box, and (made when first asked) a BVHTree for the nearest surface"""

    __slots__ = ('points', 'polygons', 'triangles', 'lo', 'hi', '_tree')

    def __init__(self, points, polygons, triangles):
        self.points, self.polygons, self.triangles = points, polygons, points[triangles]
        self.lo, self.hi = points.min(axis=0), points.max(axis=0)
        self._tree = None

    @property
    def tree(self):
        if self._tree is None:
            self._tree = BVHTree.FromPolygons(self.points.tolist(), self.polygons)
        return self._tree

    def nearest(self, p):
        return self.tree.find_nearest(Vector(p))[3]


_TOPOLOGY = {}  # the closed islands of a mesh, kept while its points, edges and faces stay the same: only their places change
_TOPOLOGY_KEEP = 64


def _islands(mesh, name):
    """[(points used, their polygons, their triangles)] of the closed islands of a mesh, each numbered within the island"""
    nv, ne, nl, npoly = len(mesh.vertices), len(mesh.edges), len(mesh.loops), len(mesh.polygons)
    loop_vertex = np.empty(nl, np.int64)
    mesh.loops.foreach_get('vertex_index', loop_vertex)
    key = (name, nv, ne, nl, npoly, int(loop_vertex.sum()), int((loop_vertex * np.arange(nl, dtype=np.int64)).sum()))
    if key in _TOPOLOGY:
        return _TOPOLOGY[key]
    loop_edge = np.empty(nl, np.int64)
    mesh.loops.foreach_get('edge_index', loop_edge)
    start, total = np.empty(npoly, np.int64), np.empty(npoly, np.int64)
    mesh.polygons.foreach_get('loop_start', start)
    mesh.polygons.foreach_get('loop_total', total)
    count = np.bincount(loop_edge, minlength=ne) if nl else np.zeros(ne, np.int64)
    parent = list(range(npoly))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    first = {}
    for i in range(npoly):
        for k in loop_edge[start[i] : start[i] + total[i]].tolist():
            if k in first:
                parent[find(i)] = find(first[k])
            else:
                first[k] = i
    islands = {}
    for i in range(npoly):
        islands.setdefault(find(i), []).append(i)
    nt = len(mesh.loop_triangles)
    tri = np.empty(nt * 3, np.int64)
    mesh.loop_triangles.foreach_get('vertices', tri)
    tri_poly = np.empty(nt, np.int64)
    mesh.loop_triangle_polygons.foreach_get('value', tri_poly)
    tri = tri.reshape(-1, 3)
    island_of = np.empty(npoly, np.int64)
    out = []
    for n, faces in enumerate(islands.values()):
        island_of[faces] = n
    for n, faces in enumerate(islands.values()):
        edges = np.concatenate([loop_edge[start[i] : start[i] + total[i]] for i in faces])
        if np.any(count[edges] != 2):
            continue  # open: no inside, as for the checker
        polys = [loop_vertex[start[i] : start[i] + total[i]] for i in faces]
        used = np.unique(np.concatenate(polys))
        at = np.full(nv, -1, np.int64)
        at[used] = np.arange(len(used))
        mine = tri[island_of[tri_poly] == n]
        out.append((used, [at[p].tolist() for p in polys], at[mine]))
    if len(_TOPOLOGY) >= _TOPOLOGY_KEEP:
        _TOPOLOGY.pop(next(iter(_TOPOLOGY)))
    _TOPOLOGY[key] = out
    return out


def _pieces(objects, depsgraph):
    """[Piece] of the closed pieces of some meshes as they are now, in the world"""
    out = []
    for o in objects:
        e = o.evaluated_get(depsgraph)
        mesh = e.to_mesh()
        try:
            islands = _islands(mesh, o.name)
            co = transform(local_points(mesh), e.matrix_world) if islands else None
        finally:
            e.to_mesh_clear()
        for used, polygons, triangles in islands:
            out.append(Piece(co[used], polygons, triangles))
    return out


def _crossings(points, triangles, way):
    """(point index, distance along way) of every place where the line through each point along way crosses a triangle: the whole
    line, behind the point too. Möller-Trumbore for all points and triangles at once; triangles along the line count nowhere"""
    way = np.asarray(way, np.float64)
    v0 = triangles[:, 0]
    e1, e2 = triangles[:, 1] - v0, triangles[:, 2] - v0
    h = np.cross(way, e2)
    a = np.einsum('ij,ij->i', e1, h)
    ok = np.abs(a) > 1e-12
    if not ok.any() or not len(points):
        return np.zeros(0, np.int64), np.zeros(0)
    v0, e1, e2, h, f = v0[ok], e1[ok], e2[ok], h[ok], 1 / a[ok]
    g, n = np.cross(e1, way), np.cross(e1, e2)
    ch, cg, cn = (np.einsum('ij,ij->i', v0, x) for x in (h, g, n))
    # the triangles that can meet a point's line: sorted into a grid across the line, so that each point is only paired with the
    # triangles of its own cell. All pairs are made at once, without a loop over the cells
    side = np.cross(way, (1, 0, 0) if abs(way[0]) < 0.9 else (0, 1, 0))
    side /= np.linalg.norm(side)
    up = np.cross(way, side)
    tri = triangles[ok]
    tri_flat = np.stack((tri @ side, tri @ up), axis=-1)
    tlo, thi = tri_flat.min(axis=1), tri_flat.max(axis=1)
    pts = np.stack((points @ side, points @ up), axis=-1)
    lo, hi = tlo.min(axis=0), thi.max(axis=0)
    cells = max(1, min(64, int(math.sqrt(len(tri) / 8))))
    size = np.maximum((hi - lo) / cells, 1e-9)

    def cell_of(q):
        return np.clip(np.floor((q - lo) / size).astype(np.int64), 0, cells - 1)

    a0, a1 = cell_of(tlo - 1e-7), cell_of(thi + 1e-7)
    wide = a1 - a0 + 1
    count = wide[:, 0] * wide[:, 1]
    tri_of = np.repeat(np.arange(len(tri)), count)
    k = np.arange(len(tri_of)) - np.repeat(np.cumsum(count) - count, count)
    cell = (a0[tri_of, 0] + k // wide[tri_of, 1]) * cells + a0[tri_of, 1] + k % wide[tri_of, 1]
    order = np.argsort(cell, kind='stable')
    tri_sorted = tri_of[order]
    starts = np.searchsorted(cell[order], np.arange(cells * cells + 1))
    inside_grid = np.all((pts >= lo - 1e-7) & (pts <= hi + 1e-7), axis=1)
    mine = np.nonzero(inside_grid)[0]
    pc = cell_of(pts[mine])
    pc = pc[:, 0] * cells + pc[:, 1]
    many = starts[pc + 1] - starts[pc]
    idx_out, t_out = [], []
    total = np.cumsum(many)
    begin = 0
    while begin < len(mine):
        # pairs in blocks of BLOCK at most
        end = int(np.searchsorted(total, (total[begin - 1] if begin else 0) + BLOCK, side='right'))
        end = max(end, begin + 1)
        m = many[begin:end]
        pair_point = np.repeat(mine[begin:end], m)
        offset = np.arange(int(m.sum())) - np.repeat(np.cumsum(m) - m, m)
        pair_tri = tri_sorted[np.repeat(starts[pc[begin:end]], m) + offset]
        p = points[pair_point]
        fk = f[pair_tri]
        u = (np.einsum('ij,ij->i', p, h[pair_tri]) - ch[pair_tri]) * fk
        v = (np.einsum('ij,ij->i', p, g[pair_tri]) - cg[pair_tri]) * fk
        hit = (u >= 0) & (v >= 0) & (u + v <= 1)
        if hit.any():
            pt, tt = pair_point[hit], pair_tri[hit]
            idx_out.append(pt)
            t_out.append((np.einsum('ij,ij->i', points[pt], n[tt]) - cn[tt]) * fk[hit])
        begin = end
    if not idx_out:
        return np.zeros(0, np.int64), np.zeros(0)
    return np.concatenate(idx_out), np.concatenate(t_out)


def _spans(points, piece, way):
    """(point index, from, to): the stretches of the line through each point along way that lie inside a closed piece, as distances
    along way from the point. A point is inside where 0 lies in one of its stretches"""
    way = np.asarray(way, np.float64)
    idx, t = _crossings(points, piece.triangles, way)
    for turn in (1e-4, -2e-4):
        # a line through an edge or a corner meets two triangles there: the count comes out odd, so the line is turned a hair
        odd = np.nonzero(np.bincount(idx, minlength=len(points)) % 2)[0] if len(idx) else []
        if not len(odd):
            break
        other = way + turn * np.cross(way, (0.267, 0.534, 0.802))
        other /= np.linalg.norm(other)
        keep = ~np.isin(idx, odd)
        i2, t2 = _crossings(points[odd], piece.triangles, other)
        idx, t = np.concatenate((idx[keep], odd[i2])), np.concatenate((t[keep], t2 * float(other @ way)))
    if not len(idx):
        return np.zeros(0, np.int64), np.zeros(0), np.zeros(0)
    order = np.lexsort((t, idx))
    idx, t = idx[order], t[order]
    starts = np.r_[0, np.nonzero(np.diff(idx))[0] + 1]
    rank = np.arange(len(idx)) - np.repeat(starts, np.diff(np.r_[starts, len(idx)]))
    count = np.repeat(np.diff(np.r_[starts, len(idx)]), np.diff(np.r_[starts, len(idx)]))
    pair = (rank % 2 == 0) & (rank + 1 < count)  # a crossing still left over (still odd) pairs with nothing
    at = np.nonzero(pair)[0]
    return idx[at], t[at], t[at + 1]


def _inside(points, piece, way=None):
    """Which points (N, 3) lie inside a closed piece"""
    i, a, b = _spans(points, piece, _RAY if way is None else way)
    out = np.zeros(len(points), bool)
    out[i[(a <= 0) & (b >= 0)]] = True
    return out


def depth(points, pieces):
    """(how far the deepest point is inside, its index) of points (N, 3) in some closed pieces; 0 when none is inside"""
    worst, at = 0.0, None
    for piece in pieces:
        near = np.where(np.all((points >= piece.lo - 1e-6) & (points <= piece.hi + 1e-6), axis=1))[0]
        if not len(near):
            continue
        i, a, b = _spans(points[near], piece, _RAY)
        hit = (a <= 0) & (b >= 0)
        # the nearest surface is never further than where the line leaves the piece: points that cannot beat the deepest are not asked
        reach = dict(zip(i[hit].tolist(), np.minimum(-a[hit], b[hit]).tolist()))
        for k in sorted(reach):
            if reach[k] <= worst:
                continue
            d = piece.nearest(points[near[k]])
            if d > worst:
                worst, at = d, int(near[k])
    return worst, at


def body_points(meshes, depsgraph):
    """Points of body parts as they are now, in the world: their corners and points along every edge (of small meshes).
    (points, [mesh name of each point])"""
    out, names = [], []
    for o in meshes:
        e = o.evaluated_get(depsgraph)
        mesh = e.to_mesh()
        try:
            co = local_points(mesh)
            edges = np.empty(len(mesh.edges) * 2, np.int64)
            mesh.edges.foreach_get('vertices', edges)
            edges = edges.reshape(-1, 2)
        finally:
            e.to_mesh_clear()
        if not len(co):
            continue
        parts = [co]
        if len(edges) and len(edges) < EDGE_POINTS_UP_TO:
            a, b = co[edges[:, 0]], co[edges[:, 1]]
            for w in (1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6):
                parts.append(a + (b - a) * w)
        pts = transform(np.concatenate(parts), e.matrix_world)
        out.append(pts)
        names += [o.name] * len(pts)
    return (np.concatenate(out) if out else np.zeros((0, 3))), names


def _fewer(points, size=VOXEL):
    """One point of each small cube of space (size metres): every point left out is within a hair of one kept"""
    if len(points) < 2:
        return points
    keys = np.floor(points / size).astype(np.int64)
    _, first = np.unique(keys, axis=0, return_index=True)
    return points[np.sort(first)]


def _crosses_box(points, way, length, lo, hi):
    """Which points meet the box lo..hi when they move along way by 0..length"""
    tmin, tmax = np.zeros(len(points)), np.full(len(points), float(length))
    for i in range(3):
        if abs(way[i]) < 1e-12:
            out = (points[:, i] < lo[i]) | (points[:, i] > hi[i])
            tmax[out] = -1
        else:
            t1, t2 = (lo[i] - points[:, i]) / way[i], (hi[i] - points[:, i]) / way[i]
            tmin = np.maximum(tmin, np.minimum(t1, t2))
            tmax = np.minimum(tmax, np.maximum(t1, t2))
    return tmin <= tmax


def _need(points, pieces, ways, far=FAR):
    """{way index: smallest distance} the points must move along each way to be out of the pieces (with nothing deeper than TOL).
    Searched as before: steps of 5 cm, then halved five times. Each point's way through each piece is worked out once (_spans); a step
    then only asks which points are inside, and only those that can be deeper than TOL are measured"""
    points = _fewer(points)
    out = {}
    for n, w in enumerate(ways):
        step = np.array(tuple(w), np.float64)
        ready = []
        for piece in pieces:
            lo, hi = piece.lo + TOL, piece.hi - TOL
            if np.any(lo > hi):
                continue  # thinner than twice TOL: nothing can be deeper than TOL in it
            near = np.nonzero(_crosses_box(points, step, far + 0.1, lo, hi))[0]
            if not len(near):
                continue
            i, a, b = _spans(points[near], piece, step)
            deep = b - a > 2 * TOL
            if deep.any():
                ready.append((piece, points[near], i[deep], a[deep], b[deep], lo, hi))

        def inside(s):
            for piece, pts, i, a, b, lo, hi in ready:
                reach = np.minimum(s - a, b - s)
                can = reach > TOL
                if not can.any():
                    continue
                q = pts[i[can]] + step * s
                box = np.all((q >= lo) & (q <= hi), axis=1)
                for k in np.argsort(-reach[can][box], kind='stable'):
                    if piece.nearest(q[box][k]) > TOL:
                        return True
            return False

        s, found = 0.0, None
        while s <= far:
            s += 0.05
            if not inside(s):
                found = s
                break
        if found is None:
            continue
        lo, hi = max(0.0, found - 0.05), found
        for _ in range(5):
            mid = (lo + hi) / 2
            if inside(mid):
                lo = mid
            else:
                hi = mid
        out[n] = hi
    return out


# ---------- Measuring ----------


def _static(objects):
    return all(
        not curves(o) and o.parent is None and not o.constraints and not any(m.type == 'ARMATURE' for m in o.modifiers)
        for o in objects
    )


def measure(movers, colliders, frames=None):
    """{frame: (depth in metres, mesh of the body that is deepest)} of the frames where some of the movers' meshes are inside the
    colliders. movers, colliders: lists of mesh objects"""
    scene = bpy.context.scene
    here = scene.frame_current
    frames = frames or range(scene.frame_start, scene.frame_end + 1)
    still, pieces, out = _static(colliders), None, {}
    try:
        for f in frames:
            scene.frame_set(f)
            depsgraph = bpy.context.evaluated_depsgraph_get()
            if pieces is None or not still:
                pieces = _pieces(colliders, depsgraph)
            pts, names = body_points(movers, depsgraph)
            d, i = depth(pts, pieces)
            if d > TOL:
                out[f] = (d, names[i])
    finally:
        scene.frame_set(here)
    return out


def describe(root, thing, part=None, frame=None):
    """What the clipping page shows: {'mover', 'other', 'thing', 'colliders', 'frames', 'worst', 'cm', 'part', 'limb', 'still'}:
    the person root inside the thing (or inside the other person the thing belongs to)"""
    other = root_of(thing)
    if other == root:
        return None
    colliders = P.body_meshes(other) if other else thing_group(thing)
    found = measure(P.body_meshes(root), colliders)
    worst = max(found, key=lambda f: found[f][0]) if found else frame
    if part is None and found:
        part = found[worst][1].removeprefix(root.name + '_')
    return {
        'mover': root.name,
        'other': other.name if other else None,
        'thing': thing.name,
        'colliders': [o.name for o in colliders],
        'frames': sorted(found),
        'worst': worst,
        'cm': found[worst][0] * 100 if found else 0.0,
        'part': part,
        'limb': limb_of(part),
        'still': _static(colliders),
    }


def limb_of(part):
    """The hand or foot handle that moves a part of an arm or leg, or None"""
    for upper, lower, ik in CHAINS:
        if part in (upper, lower):
            return ik
    return None


# ---------- Moving a person along the floor, frame by frame ----------


def shift(root, rig, change):
    """Move the whole person by change[frame] (world vectors, metres); frames not named stay as they are"""
    move_person(root, rig, dict(change), 0.001)


def _eased(runs, size, ease, first, last, bounds=None):
    """{frame: weight 0..1}: 1 on the runs, coming and going smoothly over ease frames around them"""
    w = {}
    for a, b in runs:
        lo, hi = bounds(a) if bounds else (first, last)
        for f in range(max(lo, a - ease), min(hi, b + ease) + 1):
            if a <= f <= b:
                x = 1.0
            else:
                x = 1 - (a - f) / (ease + 1) if f < a else 1 - (f - b) / (ease + 1)
                x = x * x * (3 - 2 * x)
            w[f] = max(w.get(f, 0.0), x)
    return w


def _ease_for(metres):
    return max(4, math.ceil(metres * 1.6 / EASE_STEP))


def _together(frames, gap=3):
    """Runs of frames, with short gaps closed"""
    out = []
    for a, b in _runs(frames):
        if out and a - out[-1][1] <= gap:
            out[-1][1] = b
        else:
            out.append([a, b])
    return out


def _bounds():
    return F.bounds if F.cuts() else None


# ---------- Clipping: the thing moves ----------


def thing_out(thing, people_roots):
    """The smallest move along the floor of a thing that stands still (and what is joined to it), so that no body is inside it on any
    frame, plus a margin. It stays at its height, or settles on the surface under it"""

    def work(preview):
        scene = bpy.context.scene
        group = preview.owners
        if not _static(group):
            raise Stuck('thing_moves')
        here = scene.frame_current
        # in the world, so that depths and margins are metres also on a scaled thing
        meshes = [o for r in people_roots for o in P.body_meshes(r)]
        frames = range(scene.frame_start, scene.frame_end + 1)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        pieces = _pieces(group, depsgraph)
        if not pieces:
            raise Stuck('no_closed')
        clouds, worst = [], (0.0, None)
        for n, f in enumerate(frames):
            scene.frame_set(f)
            pts, _ = body_points(meshes, bpy.context.evaluated_depsgraph_get())
            d, _ = depth(pts, pieces)
            if d > worst[0]:
                worst = (d, f)
            clouds.append(pts)
            yield n, len(frames) * 2
        scene.frame_set(here)
        if worst[0] <= TOL:
            raise Stuck('nothing_inside')
        cloud = np.concatenate(clouds)
        lo = np.min([p.lo for p in pieces], axis=0) - FAR * 1.5
        hi = np.max([p.hi for p in pieces], axis=0) + FAR * 1.5
        cloud = cloud[np.all((cloud >= lo) & (cloud <= hi), axis=1)]
        # moving the thing by t is moving the points by -t
        need = _need(cloud, pieces, [-w for w in WAYS])
        yield len(frames) * 2 - 1, len(frames) * 2
        if not need:
            raise Stuck('too_deep')
        n = min(need, key=need.get)
        by = WAYS[n] * (need[n] + MARGIN)
        for o in group:
            o.location += by
        bpy.context.view_layer.update()
        _settle_things(group)
        return {
            'frames': list(frames),
            'cm': (need[n] + MARGIN) * 100,
            'issue': worst[1],
            'depth': worst[0] * 100,
            'label': ', '.join(o.name for o in group),
        }

    return work


def _settle_things(group):
    """After a move along the floor: the group stands on the surface under it again"""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    low = min(group, key=lambda o: bottom(o, depsgraph))
    z = bottom(low, depsgraph)
    under = surface_under(low, set(o.name for o in group) | S.people_names(), depsgraph)
    if under is not None and abs(z - under) < SETTLE:
        for o in group:
            o.location.z += under - z
        bpy.context.view_layer.update()


# ---------- Clipping: the person moves ----------


def person_out(root, rig, colliders, frames=None, limb=None):
    """Move the person (or only the hand or foot handle limb) out of the colliders on the frames where they are inside, with the same
    offset over each stretch and smooth easing before and after, so that nothing jumps"""

    def work(preview):
        scene = bpy.context.scene
        here = scene.frame_current
        if not P.is_standard(rig) and limb:
            raise Stuck('cannot_pose')
        movers = P.body_meshes(root)
        if limb:
            upper, lower, _ = next(c for c in CHAINS if c[2] == limb)
            movers = [o for o in movers if o.name.endswith(('_' + upper, '_' + lower))] or movers
        still = _static(colliders)
        first = measure(movers, colliders, frames)
        yield 1, 8
        if not first:
            raise Stuck('nothing_inside')
        worst = max(first, key=lambda f: first[f][0])
        changed, most = set(), 0.0
        for round_ in range(4):
            found = first if round_ == 0 else measure(movers, colliders, sorted(changed | set(first)))
            if not found:
                break
            ways = UP_WAYS + WAYS if limb else WAYS
            moves = {}
            pieces = None
            for a, b in _together(found):
                bad = [f for f in range(a, b + 1) if f in found]
                table = []
                for f in bad:
                    scene.frame_set(f)
                    depsgraph = bpy.context.evaluated_depsgraph_get()
                    if pieces is None or not still:
                        pieces = _pieces(colliders, depsgraph)
                    pts, _ = body_points(movers, depsgraph)
                    keep = np.zeros(len(pts), bool)
                    for piece in pieces:
                        keep |= np.all((pts >= piece.lo - FAR) & (pts <= piece.hi + FAR), axis=1)
                    table.append(_need(pts[keep], pieces, ways))
                common = [n for n in range(len(ways)) if all(n in t for t in table)]
                if not common:
                    raise Stuck('too_deep')
                n = min(
                    common, key=lambda n: max(t[n] for t in table) + (0.02 if ways[n].z else 0)
                )  # along the floor when it is as short
                size = max(t[n] for t in table) + MARGIN
                moves[a, b] = ways[n] * size
                yield 2 + round_, 8
            bounds = _bounds()
            change = {}
            for (a, b), by in moves.items():
                for f, w in _eased(
                    [(a, b)], 0, _ease_for(by.length), scene.frame_start, scene.frame_end, bounds
                ).items():
                    change[f] = change.get(f, Vector()) + by * w
                most = max(most, by.length)
            if limb:
                _move_handle(rig, limb, change)
            else:
                shift(root, rig, change)
            changed |= set(change)
            bpy.context.view_layer.update()
        scene.frame_set(here)
        left = measure(movers, colliders, sorted(changed))
        yield 8, 8
        if left and max(v[0] for v in left.values()) > LEFT_OVER:
            raise Stuck('too_deep')
        return {
            'frames': sorted(changed),
            'cm': most * 100,
            'issue': worst,
            'depth': first[worst][0] * 100,
            'limb': limb,
        }

    return work


def _move_handle(rig, ik, change):
    """Move a hand or foot handle by change[frame] (world vectors); the frames just outside keep their place"""
    scene = bpy.context.scene
    frames = sorted(change)
    for a, b in _runs(frames):
        for f in (a - 1, b + 1):
            if scene.frame_start <= f <= scene.frame_end:
                change.setdefault(f, Vector())
    table = {}
    for f in sorted(change):
        scene.frame_set(f)
        at = rig.matrix_world @ rig.pose.bones[ik].matrix.translation + Vector(change[f])
        home = rig.pose.bones['master'].matrix @ inverse(P._rest(rig, 'master')) @ P._rest(rig, ik)
        table[f] = {(ik, 'location'): inverse(home) @ (inverse(rig.matrix_world) @ at)}
    P.write(rig, table, 'LINEAR')


# ---------- Floating things ----------


def surface_under(o, skip, depsgraph):
    """The height of the highest surface under a thing's footprint, None when there is nothing"""
    scene = bpy.context.scene
    lo, hi = box_of(o)
    z = bottom(o, depsgraph)
    best = None
    for u in (0.1, 0.5, 0.9):
        for v in (0.1, 0.5, 0.9):
            p = o.matrix_world @ Vector((lo.x + (hi.x - lo.x) * u, lo.y + (hi.y - lo.y) * v, lo.z))
            start = Vector((p.x, p.y, z + 0.002))
            for _ in range(40):
                hit, q, normal, _, x, _ = scene.ray_cast(depsgraph, start, Vector((0, 0, -1)))
                if not hit:
                    break
                if x.name not in skip and x.visible_get() and not x.hide_render:
                    best = q.z if best is None else max(best, q.z)
                    break
                start = q - Vector((0, 0, 0.0005))
    return best


def thing_down(thing):
    """Put a thing down on the surface under it, or on the lowest floor when there is nothing under it"""

    def work(preview):
        if curves(thing) or thing.parent:
            raise Stuck('thing_moves')
        scene = bpy.context.scene
        depsgraph = bpy.context.evaluated_depsgraph_get()
        skip = {thing.name} | S.people_names()
        under = surface_under(thing, skip, depsgraph)
        if under is None:
            others = [
                bottom(o, depsgraph)
                for o in scene.objects
                if o.type == 'MESH' and o.name not in skip and not o.hide_render
            ]
            under = min(others) if others else None
        yield 1, 1
        if under is None:
            raise Stuck('nothing_under')
        by = bottom(thing, depsgraph) - under
        if abs(by) < 0.005:
            raise Stuck('nothing_off')
        thing.location.z -= by
        bpy.context.view_layer.update()
        return {'frames': list(range(scene.frame_start, scene.frame_end + 1)), 'cm': by * 100, 'label': thing.name}

    return work


# ---------- A person in the wrong place ----------


def feet_at(rig):
    """The point on the floor between the feet, on the frame of now"""
    if P.is_standard(rig):
        a, b = (rig.matrix_world @ rig.pose.bones[k].matrix.translation for k in ('foot_ik.L', 'foot_ik.R'))
        return (a + b) / 2
    return rig.matrix_world.translation.copy() if rig else None


def person_to(root, rig, by, start=None):
    """Move the person along the floor by a vector: the whole shot (start None), or from the frame start on, coming smoothly over the
    frames before it. When the new place is higher or lower, the person goes with it"""

    def work(preview):
        scene = bpy.context.scene
        here = scene.frame_current
        flat = Vector((by.x, by.y, 0))
        if flat.length < 0.005:
            raise Stuck('nothing_off')
        last = scene.frame_end
        if start is None:
            weights = {f: 1.0 for f in range(scene.frame_start, last + 1)}
        else:
            bounds = _bounds()
            lo, hi = bounds(start) if bounds else (scene.frame_start, last)
            weights = _eased([(start, hi)], 0, _ease_for(flat.length), lo, hi)
        shift(root, rig, {f: flat * w for f, w in weights.items()})
        yield 1, 2
        # the floor at the new place
        scene.frame_set(start if start is not None else here)
        off = P.gap(scene, root, S.people_names())
        if off is not None and FOLLOW_FLOOR[0] < abs(off) < FOLLOW_FLOOR[1]:
            shift(root, rig, {f: Vector((0, 0, -off * w)) for f, w in weights.items()})
        scene.frame_set(here)
        yield 2, 2
        return {'frames': sorted(weights), 'cm': flat.length * 100, 'issue': start}

    return work


def thing_to(thing, at):
    """Put a thing that stands still with the middle of its foot on a point of a surface"""
    lo, hi = box_of(thing)
    foot = thing.matrix_world @ Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z))
    thing.location += Vector((at.x - foot.x, at.y - foot.y, at.z - bottom(thing)))
    bpy.context.view_layer.update()
