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

from . import model, pose_tools as P, scene_tools as S
from .fixes import Stuck, _drop, _runs, _straight, _thin
from .people import CHAINS, curves

MARGIN = .03            # metres left free after a fix
TOL = .005              # deeper than this counts as inside
EASE_STEP = .04         # metres per frame at most while a move comes and goes: far below the checker's jumps (0.3 m)
FAR = 2.0               # the furthest a thing or a person is moved out
WAYS = [Vector((math.cos(a), math.sin(a), 0)) for a in (i * math.tau / 16 for i in range(16))]
UP_WAYS = [Vector((0, 0, 1))] + [(w * .5 + Vector((0, 0, .87))).normalized() for w in WAYS[::2]]
_RAY = Vector((.0123, .0217, 1)).normalized()    # never exactly along an edge of a box


# ---------- Who and what ----------

def root_of(o):
    """The person an object belongs to, or None"""
    names = {p.object for p in model.now.people}
    while o is not None:
        if o.name in names:
            return o
        o = o.parent
    return None


def rig_of(root):
    return next((o for o in root.children_recursive if o.type == 'ARMATURE'), None) if root else None


def thing_group(o):
    """The thing and what is joined to it (the legs of a table made of several pieces, a lamp on it): moved together.
    Floors, walls, people and moving things are never part of it"""
    people = S.people_names()
    scene = bpy.context.scene

    def box(x):
        c = [x.matrix_world @ Vector(p) for p in x.bound_box]
        return Vector(map(min, zip(*c))), Vector(map(max, zip(*c)))

    def big(x):
        lo, hi = box(x)
        return max(hi - lo) > 2.5
    candidates = [x for x in scene.objects if x.type == 'MESH' and x.name not in people and not x.hide_render and S.movable(x) and not big(x)]
    group, todo = [o], [o]
    while todo and len(group) < 30:
        a = todo.pop()
        alo, ahi = box(a)
        for x in candidates:
            if x in group:
                continue
            lo, hi = box(x)
            if all(min(ahi[i], hi[i]) - max(alo[i], lo[i]) > -.01 for i in range(3)):
                group.append(x)
                todo.append(x)
    return group


# ---------- Closed pieces and points ----------

def _pieces(objects, depsgraph, local=None):
    """[(BVHTree, lowest corner, highest corner)] of the closed pieces of some meshes as they are now, in world space
    (or in the space of the matrix local)"""
    out = []
    for o in objects:
        e = o.evaluated_get(depsgraph)
        mesh = e.to_mesh()
        try:
            m = e.matrix_world if local is None else local @ e.matrix_world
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
                continue                                   # open: no inside, as for the checker
            used = sorted({v for i in faces for v in polys[i]})
            at = {v: n for n, v in enumerate(used)}
            pts = [co[v] for v in used]
            tree = BVHTree.FromPolygons(pts, [[at[v] for v in polys[i]] for i in faces])
            arr = np.array([tuple(p) for p in pts])
            out.append((tree, arr.min(axis=0), arr.max(axis=0)))
    return out


def _inside(tree, p):
    hits, start = 0, p
    for _ in range(64):
        hit, _, _, dist = tree.ray_cast(start, _RAY)
        if hit is None:
            break
        hits += 1
        start = hit + _RAY * 1e-5
    return hits % 2 == 1


def depth(points, pieces):
    """(how far the deepest point is inside, its index) of points (N, 3) in some closed pieces; 0 when none is inside"""
    worst, at = 0.0, None
    for tree, lo, hi in pieces:
        near = np.where(np.all((points >= lo - 1e-6) & (points <= hi + 1e-6), axis=1))[0]
        for i in near:
            p = Vector(points[i])
            if _inside(tree, p):
                d = tree.find_nearest(p)[3]
                if d > worst:
                    worst, at = d, int(i)
    return worst, at


def _any_inside(points, pieces, tol):
    for tree, lo, hi in pieces:
        near = np.where(np.all((points >= lo + tol) & (points <= hi - tol), axis=1))[0]
        for i in near:
            p = Vector(points[i])
            if _inside(tree, p) and tree.find_nearest(p)[3] > tol:
                return True
    return False


def body_points(meshes, depsgraph, local=None):
    """Points of body parts as they are now: their corners and points along every edge. (points, [mesh name of each point])"""
    out, names = [], []
    for o in meshes:
        e = o.evaluated_get(depsgraph)
        mesh = e.to_mesh()
        try:
            co = np.array([tuple(v.co) for v in mesh.vertices]) if len(mesh.vertices) else np.zeros((0, 3))
            edges = np.array([tuple(x.vertices) for x in mesh.edges], int) if len(mesh.edges) else np.zeros((0, 2), int)
        finally:
            e.to_mesh_clear()
        if not len(co):
            continue
        parts = [co]
        if len(edges) and len(edges) < 400:
            a, b = co[edges[:, 0]], co[edges[:, 1]]
            for w in (1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6):
                parts.append(a + (b - a) * w)
        pts = np.concatenate(parts)
        m = np.array(e.matrix_world if local is None else local @ e.matrix_world)
        pts = pts @ m[:3, :3].T + m[:3, 3]
        out.append(pts)
        names += [o.name] * len(pts)
    return (np.concatenate(out) if out else np.zeros((0, 3))), names


def _need(points, pieces, ways, local=None, far=FAR):
    """{way index: smallest distance} the points must move along each way to be out of the pieces (with nothing deeper than TOL)"""
    out = {}
    for n, w in enumerate(ways):
        step = np.array(tuple(local @ w if local is not None else w))
        s, found = 0.0, None
        while s <= far:
            s += .05
            if not _any_inside(points + step * s, pieces, TOL):
                found = s
                break
        if found is None:
            continue
        lo, hi = max(0.0, found - .05), found
        for _ in range(5):
            mid = (lo + hi) / 2
            if _any_inside(points + step * mid, pieces, TOL):
                lo = mid
            else:
                hi = mid
        out[n] = hi
    return out


# ---------- Measuring ----------

def _static(objects):
    return all(not curves(o) and o.parent is None and not o.constraints and not any(m.type == 'ARMATURE' for m in o.modifiers) for o in objects)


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
    return {'mover': root.name, 'other': other.name if other else None, 'thing': thing.name, 'colliders': [o.name for o in colliders],
            'frames': sorted(found), 'worst': worst, 'cm': found[worst][0] * 100 if found else 0.0, 'part': part,
            'limb': limb_of(part), 'still': _static(colliders)}


def limb_of(part):
    """The hand or foot handle that moves a part of an arm or leg, or None"""
    for upper, lower, ik in CHAINS:
        if part in (upper, lower):
            return ik
    return None


# ---------- Moving a person along the floor, frame by frame ----------

def shift(root, rig, change):
    """Move the whole person by change[frame] (world vectors, metres); frames not named stay as they are"""
    scene = bpy.context.scene
    standard = P.is_standard(rig)
    owner = rig if standard else root
    path = 'pose.bones["master"].location' if standard else 'location'
    channel = rig.pose.bones['master'] if standard else root
    change = dict(change)
    for a, b in _runs(change):
        for f in (a - 1, b + 1):
            if scene.frame_start <= f <= scene.frame_end:
                change.setdefault(f, Vector())
    was, want = {}, {}
    for f in sorted(change):
        scene.frame_set(f)
        was[f] = channel.location.copy()
        delta = Vector(change[f])
        if standard:
            delta = (rig.matrix_world.to_3x3() @ channel.bone.matrix_local.to_3x3()).inverted() @ delta
        elif root.parent:
            delta = (root.parent.matrix_world @ root.matrix_parent_inverse).to_3x3().inverted() @ delta
        want[f] = was[f] + delta
    first = not any(c.data_path == path for c in curves(owner))
    need = set()
    for a, b in _runs(change):
        stretch = range(a, b + 1)
        if len(stretch) > 1:
            for i in range(3):
                need |= _thin({f: want[f][i] for f in stretch}, .001)
        need |= {a, b}
    if first and scene.frame_start not in need:
        need.add(scene.frame_start)
        want.setdefault(scene.frame_start, was[min(was)])
    keys = sorted(change)
    _drop(owner, path, keys[0], keys[-1], set(change) - need)
    for f in sorted(need):
        scene.frame_set(f)
        channel.location = want[f]
        if standard:
            rig.pose.bones['master'].keyframe_insert('location', frame=f, group='master')
        else:
            root.keyframe_insert('location', frame=f)
    _straight(owner, need, path)


def _eased(runs, size, ease, first, last, bounds=None):
    """{frame: weight 0..1}: 1 on the runs, coming and going smoothly over ease frames around them"""
    w = {}
    for a, b in runs:
        lo, hi = (bounds(a) if bounds else (first, last))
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
    from . import guard
    return guard.bounds if guard.cuts() else None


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
        inverse = thing.matrix_world.inverted()
        meshes = [o for r in people_roots for o in P.body_meshes(r)]
        frames = range(scene.frame_start, scene.frame_end + 1)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        pieces = _pieces(group, depsgraph, inverse)
        if not pieces:
            raise Stuck('no_closed')
        clouds, worst = [], (0.0, None)
        for n, f in enumerate(frames):
            scene.frame_set(f)
            pts, _ = body_points(meshes, bpy.context.evaluated_depsgraph_get(), inverse)
            d, _ = depth(pts, pieces)
            if d > worst[0]:
                worst = (d, f)
            clouds.append(pts)
            yield n, len(frames) * 2
        scene.frame_set(here)
        if worst[0] <= TOL:
            raise Stuck('nothing_inside')
        cloud = np.concatenate(clouds)
        lo = np.min([p[1] for p in pieces], axis=0) - FAR * 1.5
        hi = np.max([p[2] for p in pieces], axis=0) + FAR * 1.5
        cloud = cloud[np.all((cloud >= lo) & (cloud <= hi), axis=1)]
        # moving the thing by t is moving the points by -t in its own space
        need = _need(cloud, pieces, [-w for w in WAYS], inverse.to_3x3())
        yield len(frames) * 2 - 1, len(frames) * 2
        if not need:
            raise Stuck('too_deep')
        n = min(need, key=need.get)
        by = WAYS[n] * (need[n] + MARGIN)
        for o in group:
            o.location += by
        bpy.context.view_layer.update()
        _settle_things(group)
        return {'frames': list(frames), 'cm': (need[n] + MARGIN) * 100, 'issue': worst[1], 'depth': worst[0] * 100,
                'label': ', '.join(o.name for o in group)}
    return work


def _settle_things(group):
    """After a move along the floor: the group stands on the surface under it again"""
    scene = bpy.context.scene
    depsgraph = bpy.context.evaluated_depsgraph_get()
    low = min(group, key=S.bottom)
    under = surface_under(low, set(o.name for o in group) | S.people_names(), depsgraph)
    if under is not None and abs(S.bottom(low) - under) < .3:
        for o in group:
            o.location.z += under - S.bottom(low)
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
                    for _, lo, hi in pieces:
                        keep |= np.all((pts >= lo - FAR) & (pts <= hi + FAR), axis=1)
                    table.append(_need(pts[keep], pieces, ways))
                common = [n for n in range(len(ways)) if all(n in t for t in table)]
                if not common:
                    raise Stuck('too_deep')
                n = min(common, key=lambda n: max(t[n] for t in table) + (.02 if ways[n].z else 0))   # along the floor when it is as short
                size = max(t[n] for t in table) + MARGIN
                moves[a, b] = ways[n] * size
                yield 2 + round_, 8
            bounds = _bounds()
            change = {}
            for (a, b), by in moves.items():
                for f, w in _eased([(a, b)], 0, _ease_for(by.length), scene.frame_start, scene.frame_end, bounds).items():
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
        if left and max(v[0] for v in left.values()) > .02:
            raise Stuck('too_deep')
        return {'frames': sorted(changed), 'cm': most * 100, 'issue': worst, 'depth': first[worst][0] * 100,
                'limb': limb}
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
        home = rig.pose.bones['master'].matrix @ P._rest(rig, 'master').inverted() @ P._rest(rig, ik)
        table[f] = {(ik, 'location'): home.inverted() @ (rig.matrix_world.inverted() @ at)}
    P.write(rig, table, 'LINEAR')


# ---------- Floating things ----------

def surface_under(o, skip, depsgraph):
    """The height of the highest surface under a thing's footprint, None when there is nothing"""
    scene = bpy.context.scene
    lo, hi = S.box_of(o)
    z = S.bottom(o)
    best = None
    for u in (.1, .5, .9):
        for v in (.1, .5, .9):
            p = o.matrix_world @ Vector((lo.x + (hi.x - lo.x) * u, lo.y + (hi.y - lo.y) * v, lo.z))
            start = Vector((p.x, p.y, z + .002))
            for _ in range(40):
                hit, q, normal, _, x, _ = scene.ray_cast(depsgraph, start, Vector((0, 0, -1)))
                if not hit:
                    break
                if x.name not in skip and x.visible_get() and not x.hide_render:
                    best = q.z if best is None else max(best, q.z)
                    break
                start = q - Vector((0, 0, .0005))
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
            others = [S.bottom(o) for o in scene.objects if o.type == 'MESH' and o.name not in skip and not o.hide_render]
            under = min(others) if others else None
        yield 1, 1
        if under is None:
            raise Stuck('nothing_under')
        by = S.bottom(thing) - under
        if abs(by) < .005:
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
        if flat.length < .005:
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
        if off is not None and .02 < abs(off) < .6:
            shift(root, rig, {f: Vector((0, 0, -off * w)) for f, w in weights.items()})
        scene.frame_set(here)
        yield 2, 2
        return {'frames': sorted(weights), 'cm': flat.length * 100, 'issue': start}
    return work


def thing_to(thing, at):
    """Put a thing that stands still with the middle of its foot on a point of a surface"""
    lo, hi = S.box_of(thing)
    foot = thing.matrix_world @ Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z))
    thing.location += Vector((at.x - foot.x, at.y - foot.y, at.z - S.bottom(thing)))
    bpy.context.view_layer.update()
