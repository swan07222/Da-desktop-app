"""Safe fixes. Each one is a generator that changes the open scene and returns what it changed, in words of numbers: {'frames', ...}.
Preview holds the state before, so that it can be shown, kept as one undo step, or thrown away. Only the stated frames and the stated
person, limb or camera change; nothing is ever deleted. Whether a fix was enough is for the client's checker to say, not for this file."""

from __future__ import annotations

import contextlib
import weakref
import math
from statistics import median

import bpy
from mathutils import Quaternion, Vector

from . import pose_tools as P, scene_tools
from .geometry import inverse
from .people import CHAINS, LIMBS, curves

# metres. A stretch is put right when it gets further off than WORTH, from where it is further off than OFF_FLOOR; frames the tasker chose,
# down to CLOSE. (Not people_limits.NEAR, which is how close a rebuilt person must stay to the original)
CLOSE, OFF_FLOOR, WORTH = 0.004, 0.02, 0.03
CALM_STEP = (
    0.06  # metres a joint may always move in one frame: a jump is smoothed until no step is bigger than this ...
)
CALM_TIMES = 2.5  # ... or than this many times the usual step around it
FLOOR_REACH = 15  # metres: things further than this from where the person stands do not make the new floor wider
FLOOR_SAME = 0.05  # metres: things that stand this close to the floor's height stand on the same floor
FLOOR_CLOSE = 0.3  # metres: a surface this close under the feet is what the person stands on


class Stuck(Exception):
    """The fix cannot be made; the key of a text says why"""


class _State:
    """Everything of an object or camera that a fix may change"""

    def __init__(self, owner):
        self.owner = owner
        ad = owner.animation_data
        self.action = ad.action if ad else None
        self.slot = ad.action_slot.identifier if self.action and ad.action_slot else None
        self.matrix = owner.matrix_basis.copy() if isinstance(owner, bpy.types.Object) else None
        # every way a bone can be turned is kept, with its scale: a rig may turn its bones by Euler angles
        self.pose = (
            {
                b.name: (
                    b.location.copy(),
                    b.rotation_mode,
                    b.rotation_quaternion.copy(),
                    b.rotation_euler.copy(),
                    tuple(b.rotation_axis_angle),
                    b.scale.copy(),
                )
                for b in owner.pose.bones
            }
            if getattr(owner, 'pose', None)
            else {}
        )
        self.lens = (owner.lens, owner.shift_x, owner.shift_y) if isinstance(owner, bpy.types.Camera) else None

    def put(self):
        o = self.owner
        if self.action is None:
            if o.animation_data:
                o.animation_data.action = None
        else:
            ad = o.animation_data or o.animation_data_create()
            ad.action = self.action
            ad.action_slot = (
                next((s for s in self.action.slots if s.identifier == self.slot), None) or self.action.slots[0]
            )
        if self.matrix is not None:
            o.matrix_basis = self.matrix
        for name, (loc, mode, quaternion, euler, axis_angle, scale) in self.pose.items():
            b = o.pose.bones[name]
            b.location, b.rotation_mode, b.rotation_quaternion, b.rotation_euler, b.scale = (
                loc,
                mode,
                quaternion,
                euler,
                scale,
            )
            b.rotation_axis_angle = axis_angle
        if self.lens:
            o.lens, o.shift_x, o.shift_y = self.lens


class Preview:
    """A change that is shown but not yet decided on"""

    def __init__(self, key, owners, work, size=0):
        self.lock = contextlib.ExitStack()
        self.unlock = weakref.finalize(self, self.lock.close)
        self.key, self.owners, self.work, self.size = key, owners, work, size
        self.facts, self.made, self.shown, self.card = {}, [], 'after', None
        self._hold()

    def _hold(self):
        self.other, copies = [], {}
        for o in self.owners:
            s = _State(o)
            if s.action:
                name = s.action.name
                if name not in copies:  # a camera and its lens may share one
                    copies[name] = s.action.copy()
                s.action = copies[name]  # the fix works on the real one
                s.real = name
            self.other.append(s)

    def run(self):
        """Generator: make the change. The curves as they were are read from the copies _hold keeps, and only where keys changed"""
        self.facts = yield from self.work(self)
        for o, held in zip(self.owners, self.other):
            _as_before(o, _held_curves(held), set(self.facts['frames']))
        bpy.context.scene.frame_set(bpy.context.scene.frame_current)
        bpy.context.view_layer.update()

    def swap(self):
        now = [_State(o) for o in self.owners]
        for s in self.other:
            s.put()
        for s, n in zip(self.other, now):
            n.real = getattr(s, 'real', None)
        self.other = now
        self.shown = 'before' if self.shown == 'after' else 'after'
        for o in self.made:
            o.hide_viewport = self.shown == 'before'
        bpy.context.scene.frame_set(bpy.context.scene.frame_current)

    def finish(self, keep):
        """Keep the change or throw it away, as if it had never been made"""
        self.unlock()
        if (self.shown == 'after') != keep:
            self.swap()
        away = {s.action.name: getattr(s, 'real', None) for s in self.other if s.action}
        now = {
            s.action.name: s.owner.animation_data.action
            for s in self.other
            if s.action and s.owner.animation_data and s.owner.animation_data.action
        }
        for name, real in away.items():
            action = bpy.data.actions[name]
            if action.users > action.use_fake_user:  # something else moves by it too
                continue
            bpy.data.actions.remove(action)
            if real and now.get(name):
                now[name].name = real
        for o in self.made:
            if keep:
                o.hide_viewport = False
            else:
                mesh = o.data
                bpy.data.objects.remove(o)
                if mesh and not mesh.users:
                    bpy.data.meshes.remove(mesh)
        self.other, self.made = [], []
        bpy.context.scene.frame_set(bpy.context.scene.frame_current)


def _held_curves(held):
    """{(path, index): curve} of the copy of an action that a _State holds: the curves as they were before the fix"""
    action = held.action
    if action is None:
        return {}
    slot = next((x for x in action.slots if x.identifier == held.slot), None)
    if slot is None:
        return {}
    return {
        (c.data_path, c.array_index): c
        for layer in action.layers
        for strip in layer.strips
        for bag in getattr(strip, 'channelbags', ())
        if bag.slot_handle == slot.handle
        for c in bag.fcurves
    }


def _key_rows(c):
    return [
        (
            tuple(k.co),
            tuple(k.handle_left),
            tuple(k.handle_right),
            k.interpolation,
            k.easing,
            k.back,
            k.amplitude,
            k.period,
        )
        for k in c.keyframe_points
    ]


def _changed_span(old, new, first, last):
    """(first frame, last frame) where two curves can differ, None where they are the same. A piece of a curve between two keys
    depends only on those two keys, so the span runs from the unchanged key before the first changed one to the one after the last"""
    a, b = _key_rows(old), _key_rows(new)
    if a == b and not len(old.modifiers) and not len(new.modifiers) and old.extrapolation == new.extrapolation:
        return None
    if (
        len(old.modifiers)
        or len(new.modifiers)
        or old.extrapolation != new.extrapolation
        or 'LINEAR' in (old.extrapolation, new.extrapolation)
    ):
        return first, last
    gone, came = set(a) - set(b), set(b) - set(a)
    moved = [row[0][0] for row in gone | came]
    if not moved:
        return None
    kept = [row[0][0] for row in set(a) & set(b)]
    lo = max((x for x in kept if x < min(moved)), default=None)
    hi = min((x for x in kept if x > max(moved)), default=None)
    return (first if lo is None else max(first, math.floor(lo))), (last if hi is None else min(last, math.ceil(hi)))


def _as_before(owner, old, changed):
    """Frames that a fix does not name must look as they did: where new keys bent a curve beyond them, draw that piece as it was.
    old: {(path, index): the curve as it was}. Only frames where the keys of a curve changed are compared (_changed_span)"""
    scene = bpy.context.scene
    first, last = scene.frame_start, scene.frame_end
    was = {}

    def before(key, f):
        if (key, f) not in was:
            was[key, f] = old[key].evaluate(f)
        return was[key, f]

    for _ in range(6):
        bent = False
        mine = curves(owner)
        by_key = {(c.data_path, c.array_index): c for c in mine}
        for c in mine:
            key = (c.data_path, c.array_index)
            if key not in old:
                continue
            span = _changed_span(old[key], c, first, last)
            if span is None:
                continue
            frames = range(span[0], span[1] + 1)
            sign = {}
            if c.data_path.endswith('rotation_quaternion'):  # v and -v are the same turn
                parts = [n for (path, n) in old if path == c.data_path and (path, n) in by_key]
                for f in frames:
                    sign[f] = (
                        1
                        if sum(before((c.data_path, n), f) * by_key[c.data_path, n].evaluate(f) for n in parts) >= 0
                        else -1
                    )

            def value(f):
                return before(key, f) * sign.get(f, 1)

            wrong = {f for f in frames if f not in changed and abs(value(f) - c.evaluate(f)) > 2e-4}
            if not wrong:
                continue
            bent = True
            keys = sorted(round(k.co.x) for k in c.keyframe_points)
            need = set()
            for a, b in _runs(f for f in range(first, last + 1) if f not in changed):
                if not any(a <= f <= b for f in wrong):
                    continue
                inside = [f for f in wrong if a <= f <= b]
                a = max([a] + [k for k in keys if k <= min(inside)])
                b = min([b] + [k for k in keys if k >= max(inside)])
                need |= _thin({f: value(f) for f in range(a, b + 1)}, 1e-4) if b > a else {a}
            for f in need:
                c.keyframe_points.insert(f, value(f), options={'FAST'}).interpolation = 'LINEAR'
            c.update()
        if not bent:
            return


def _runs(frames):
    out = []
    for f in sorted(frames):
        if out and f == out[-1][1] + 1:
            out[-1][1] = f
        else:
            out.append([f, f])
    return out


def _thin(points, off):
    """The frames of a curve {frame: value} that are enough to draw it, no more than off away"""
    frames = sorted(points)
    need, todo = {frames[0], frames[-1]}, [(0, len(frames) - 1)]
    while todo:
        a, b = todo.pop()
        fa, fb = frames[a], frames[b]
        far, at = max(
            (
                (abs(points[frames[i]] - points[fa] - (points[fb] - points[fa]) * (frames[i] - fa) / (fb - fa)), i)
                for i in range(a + 1, b)
            ),
            default=(0, 0),
        )
        if far > off:
            need.add(frames[at])
            todo += [(a, at), (at, b)]
    return need


# ---------- Feet ----------


def floor_batch(actors):
    def work(preview):
        changes, maximum = {}, 0
        for index, (root, rig) in enumerate(actors):
            steps = feet_on_floor(root, rig)(preview)
            while True:
                try:
                    done, total = next(steps)
                except StopIteration as end:
                    facts = end.value
                    break
                yield index * total + done, len(actors) * total
            changes[rig.name] = set(facts['frames'])
            maximum = max(maximum, facts['cm'])
        return {'frames': sorted(set.union(*changes.values())), 'per_actor': changes, 'cm': maximum}

    return work


def feet_on_floor(root, rig, first=None, last=None):
    """Put the person on the surface under them: in the given frames, or wherever they are off it"""

    def work(preview):
        scene = bpy.context.scene
        here = scene.frame_current
        a, b = (first, last) if first is not None else (scene.frame_start, scene.frame_end)
        skip = scene_tools.people_names()
        off = {}
        around = range(max(scene.frame_start, a - 3), min(scene.frame_end, b + 3) + 1)
        for f in around:
            scene.frame_set(f)
            off[f] = P.gap(scene, root, skip)
            yield f - around[0], len(around)
        bad = {
            f
            for f, g in off.items()
            if a <= f <= b and g is not None and abs(g) > (CLOSE if first is not None else OFF_FLOOR)
        }
        runs = [r for r in _runs(bad) if first is not None or max(abs(off[f]) for f in range(r[0], r[1] + 1)) > WORTH]
        if not runs:
            scene.frame_set(here)
            raise Stuck('nothing_under' if all(g is None for g in off.values()) else 'nothing_off')
        change = {}
        for r in runs:
            for f in range(r[0], r[1] + 1):
                change[f] = -off[f]
            for edge, way in (
                (r[0], -1),
                (r[1], 1),
            ):  # a change that ends suddenly would be a jump: the next frames go part of their own way
                for k in (1, 2, 3):
                    f = edge + way * k
                    if (first is None or a <= f <= b) and off.get(f) is not None and f not in bad and f not in change:
                        change[f] = -off[f] * (1 - k / 4)
        _raise(root, rig, change)
        scene.frame_set(here)
        frames = sorted(change)
        return {'frames': frames, 'cm': max(abs(v) for v in change.values()) * 100}

    return work


def _raise(root, rig, change):
    """Move the whole person up or down by change[frame] metres; frames not named stay as they are. The frames just outside each
    stretch are added to change (with 0)"""
    scene = bpy.context.scene
    for a, b in _runs(change):
        for f in (a - 1, b + 1):
            if scene.frame_start <= f <= scene.frame_end:
                change.setdefault(f, 0.0)
    move_person(root, rig, {f: Vector((0, 0, v)) for f, v in change.items()}, 0.002, any_location=True)


def move_person(root, rig, change, off, any_location=False):
    """Move the whole person by change[frame] (world vectors, metres); frames not named stay as they are. The master bone of a standard
    rig carries the move, else the root object. Only as many keys are saved as draw the move no more than off (metres) away.
    any_location: a location curve of any kind (also delta_location) counts as one the owner already has"""
    scene = bpy.context.scene
    standard = P.is_standard(rig)
    owner = rig if standard else root
    path = 'pose.bones["master"].location' if standard else 'location'
    channel = rig.pose.bones['master'] if standard else root
    for a, b in _runs(change):
        for f in (a - 1, b + 1):
            if scene.frame_start <= f <= scene.frame_end:
                change.setdefault(f, Vector())
    was, want = {}, {}
    for f in sorted(change):
        scene.frame_set(f)
        # Frame changes do not reset unkeyed channels. Sample without ever
        # writing into the live pose until every target has been computed.
        was[f] = channel.location.copy()
        delta = Vector(change[f])
        if standard:
            delta = inverse(rig.matrix_world.to_3x3() @ channel.bone.matrix_local.to_3x3()) @ delta
        elif root.parent:
            delta = inverse((root.parent.matrix_world @ root.matrix_parent_inverse).to_3x3()) @ delta
        want[f] = was[f] + delta
    ending = '"master"].location' if standard else 'location'
    first = not any((c.data_path.endswith(ending) if any_location else c.data_path == path) for c in curves(owner))
    need = set()
    for a, b in _runs(change):
        stretch = range(a, b + 1)
        if len(stretch) > 1:
            for i in range(3):
                need |= _thin({f: want[f][i] for f in stretch}, off)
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


def _drop(owner, path, a, b, frames):
    for c in curves(owner):
        if c.data_path == path:
            for k in reversed([k for k in c.keyframe_points if round(k.co.x) in frames]):
                c.keyframe_points.remove(k, fast=True)
            c.update()


def _straight(owner, frames, path=''):
    for c in curves(owner):
        if c.data_path.endswith(path):
            for k in c.keyframe_points:
                if round(k.co.x) in frames:
                    k.interpolation = 'LINEAR'
            c.update()


def keep_still(rig, ik, first, last):
    def work(preview):
        here = bpy.context.scene.frame_current
        a, b = P.pin(rig, ik, first, last)
        bpy.context.scene.frame_set(here)
        yield 1, 1
        return {'frames': list(range(a, b + 1)), 'limb': ik}

    return work


# ---------- Jumps ----------

SIZES = (1, 2, 4, 6, 9, 13, 18)


def _limb(part):
    """The channels of the limb a part of the body belongs to; None for the whole person"""
    for upper, lower, ik in CHAINS:
        if part in (upper, lower):
            return {(LIMBS[upper], 'rotation_quaternion'), (LIMBS[lower], 'rotation_quaternion'), (ik, 'location')}
    return None


def _steps(scene, rig, a, b, part):
    """How far the joints move in each frame"""
    bones = [LIMBS[part]] if part in LIMBS else ['pelvis']
    out, last = {}, None
    here = scene.frame_current
    for f in range(a, b + 1):
        scene.frame_set(f)
        hips = rig.pose.bones['pelvis'].head if part in LIMBS else Vector()
        now = [
            rig.matrix_world @ p - rig.matrix_world @ hips
            for b_ in bones
            for p in (rig.pose.bones[b_].head, rig.pose.bones[b_].tail)
        ]
        if last:
            out[f] = max((p - q).length for p, q in zip(now, last))
        last = now
    scene.frame_set(here)
    return out


def smooth(rig, frame, part=None):
    """Even out a jump between the frames just before and after it. preview.size: how many frames on each side; 0 finds it out"""

    def work(preview):
        scene = bpy.context.scene

        def inside(f):
            return min(max(f, scene.frame_start), scene.frame_end)

        keys = _limb(part) or {k for k in P.channels(rig)}
        sizes = [preview.size] if preview.size else SIZES
        usual = _steps(scene, rig, inside(frame - 22), inside(frame + 22), part)
        far = [v for f, v in usual.items() if abs(f - frame) > 1]
        calm = max(CALM_TIMES * median(far or [0]), CALM_STEP)
        for n in sizes:
            a, b = inside(frame - n), inside(frame + n)
            if b - a < 2:
                raise Stuck('nothing_off')
            ends = {f: {k: v for k, v in P._all_at(rig, f).items() if k in keys} for f in (a, b)}
            held = _state_of(rig, keys, a, b)
            P.write(rig, ends, 'LINEAR')
            _between(rig, keys, a, b)
            scene.frame_set(scene.frame_current)
            yield sizes.index(n) + 1, len(sizes)
            preview.size = n
            if n == sizes[-1] or max(v for f, v in _steps(scene, rig, a, b, part).items()) <= calm:
                break
            _state_back(rig, held)
        return {'frames': list(range(a + 1, b))}

    return work


def _state_of(rig, keys, a, b):
    """The keys of some channels, to put them back"""
    paths = {f'pose.bones["{bone}"].{p}' for bone, p in keys}
    return {
        (c.data_path, c.array_index): [
            (
                k.co.copy(),
                k.handle_left.copy(),
                k.handle_right.copy(),
                k.interpolation,
                k.handle_left_type,
                k.handle_right_type,
            )
            for k in c.keyframe_points
        ]
        for c in curves(rig)
        if c.data_path in paths
    }


def _state_back(rig, held):
    for c in curves(rig):
        old = held.get((c.data_path, c.array_index))
        if old is None:
            continue
        c.keyframe_points.clear()
        c.keyframe_points.add(len(old))
        for k, (co, left, right, how, lt, rt) in zip(c.keyframe_points, old):
            k.co, k.interpolation, k.handle_left_type, k.handle_right_type = co, how, lt, rt
            k.handle_left, k.handle_right = left, right
        c.update()


def _between(rig, keys, a, b):
    """No saved poses of these channels between a and b"""
    paths = {f'pose.bones["{bone}"].{p}' for bone, p in keys}
    for c in curves(rig):
        if c.data_path in paths:
            for k in reversed([k for k in c.keyframe_points if a + 0.4 < k.co.x < b - 0.4]):
                c.keyframe_points.remove(k, fast=True)
            for k in c.keyframe_points:
                if round(k.co.x) == a:
                    k.interpolation = 'LINEAR'
            c.update()


def smooth_range(rig, first, last):
    """Between two frames the tasker chose, the person goes evenly from one pose to the other"""

    def work(preview):
        if last - first < 2:
            raise Stuck('range_short')
        keys = set(P.channels(rig))
        P.write(rig, {f: P._all_at(rig, f) for f in (first, last)}, 'LINEAR')
        _between(rig, keys, first, last)
        yield 1, 1
        return {'frames': list(range(first + 1, last))}

    return work


JITTER = 2  # frames on each side that are averaged first; "Smoother still" takes the next of SIZES


def smooth_jitter(rig, first, last):
    """Small shaking of a person flattened between two frames: every pose becomes the average of its neighbours, and the poses at first and last
    stay as they are. Big movements stay (they are slower than the shaking) but get a little softer. preview.size: frames on each side"""

    def work(preview):
        scene = bpy.context.scene
        if last - first < 2:
            raise Stuck('range_short')
        n = preview.size = preview.size or JITTER
        keys = P.channels(rig)
        wanted = [f for f in range(first - n, last + n + 1) if scene.frame_start <= f <= scene.frame_end]
        was = {}
        for i, f in enumerate(wanted):
            was[f] = P._all_at(rig, f)
            if i % 8 == 0:
                yield i, len(wanted) * 2
        table, worst, turned = {}, 0.0, 0.0
        for f in range(first + 1, last):
            ease = min(1.0, (f - first) / n, (last - f) / n)  # no jump where the change begins and ends
            near = [(g, n + 1 - abs(g - f)) for g in range(f - n, f + n + 1) if g in was]
            total = sum(w for _, w in near)
            pose = {}
            for key in keys:
                here = was[f][key]
                if key[1] == 'location':
                    mean = sum((was[g][key] * w for g, w in near), Vector()) / total
                    pose[key] = here + (mean - here) * ease
                    worst = max(worst, (pose[key] - here).length)
                else:  # v and -v are the same turn: line them up with this frame first
                    mean = Quaternion((0, 0, 0, 0))
                    for g, w in near:
                        q = was[g][key]
                        mean += (q if q.dot(here) >= 0 else -q) * w
                    mean.normalize()
                    pose[key] = here.slerp(mean, ease)
                    turned = max(turned, here.rotation_difference(pose[key]).angle)
            table[f] = pose
            if f % 8 == 0:
                yield len(wanted) + (f - first) * len(wanted) // max(1, last - first), len(wanted) * 2
        if worst < 0.0005 and turned < 0.002:
            raise Stuck('nothing_off')
        points = {f: {} for f in range(first, last + 1)}
        need = {first, last}
        for key in keys:
            for i in range(len(was[first][key])):
                line = {f: (table[f] if f in table else was[f])[key][i] for f in points}
                need |= _thin(line, 1e-4)
        P.write(rig, {f: was[f] for f in (first, last)}, 'LINEAR')
        _between(rig, set(keys), first, last)
        inside = sorted(need - {first, last})
        if inside:
            P.write(rig, {f: table[f] for f in inside}, 'LINEAR')
        scene.frame_set(scene.frame_current)
        yield 1, 1
        return {'frames': list(range(first + 1, last)), 'cm': worst * 100}

    return work


def hold(rig, frame, first, last):
    """The pose of a frame, unchanged from first to last"""

    def work(preview):
        here = bpy.context.scene.frame_current
        P.hold(rig, frame, first, last)
        bpy.context.scene.frame_set(here)
        yield 1, 1
        return {'frames': list(range(first, last + 1))}

    return work


def walk(rig, first, last, place, skip):
    """The person walks from where they are on first to a place on the floor on last. The poses after last go on from there, so every frame
    to the end of the shot can change; 'shown' is the walk itself"""

    def work(preview):
        scene = bpy.context.scene
        here = scene.frame_current
        if not P.walk(rig, first, last, place, skip):
            raise Stuck('walk_short')
        scene.frame_set(here)
        yield 1, 1
        return {'frames': list(range(first, scene.frame_end + 1)), 'shown': list(range(first, last + 1))}

    return work


# ---------- Camera ----------


def smooth_camera(camera, frame):
    """Even out a jump of the camera's place, direction or zoom"""

    def work(preview):
        scene = bpy.context.scene
        n = preview.size = preview.size or 4
        a, b = max(scene.frame_start, frame - n), min(scene.frame_end, frame + n - 1)
        found = [c for o in (camera, camera.data) for c in curves(o)]
        if not found or b - a < 2:
            raise Stuck('camera_still')
        for c in found:
            va, vb = c.evaluate(a), c.evaluate(b)
            if 'rotation_euler' in c.data_path and abs(vb - va) > math.pi:  # the same direction, counted a turn further
                turn = round((vb - va) / math.tau) * math.tau
                for k in c.keyframe_points:
                    if k.co.x > b - 0.4:
                        for p in ('co', 'handle_left', 'handle_right'):
                            v = getattr(k, p)
                            setattr(k, p, (v[0], v[1] - turn))
                vb -= turn
            for k in reversed([k for k in c.keyframe_points if a - 0.4 < k.co.x < b + 0.4]):
                c.keyframe_points.remove(k, fast=True)
            for f, v in ((a, va), (b, vb)):
                c.keyframe_points.insert(f, v, options={'FAST'}).interpolation = 'LINEAR'
            c.update()
        scene.frame_set(scene.frame_current)
        yield 1, 1
        return {'frames': list(range(a + 1, b))}

    return work


# ---------- Floor ----------


def add_floor(root):
    """A floor under everywhere this person goes, at the height they stand on"""

    def work(preview):
        scene = bpy.context.scene
        here = scene.frame_current
        skip = scene_tools.people_names()
        spots, heights = [], []
        frames = range(scene.frame_start, scene.frame_end + 1)
        for f in frames:
            scene.frame_set(f)
            depsgraph = bpy.context.evaluated_depsgraph_get()
            low = P._low(P.body_meshes(root), depsgraph)
            if low is None:
                raise Stuck('nothing_under')
            under = P.surface(scene, depsgraph, low, skip, FLOOR_CLOSE)
            spots.append(low)
            if under is not None and abs(under - low.z) < FLOOR_CLOSE:
                heights.append(under)
            yield f - frames[0], len(frames)
        scene.frame_set(here)
        z = median(heights) - 0.002 if heights else min(p.z for p in spots)
        xs, ys = [p.x for p in spots], [p.y for p in spots]
        for o in scene.objects:  # things that stand at this height stand on the same floor
            if (
                o.type == 'MESH'
                and o.name not in skip
                and o.visible_get()
                and abs(scene_tools.bottom(o) - z) < FLOOR_SAME
            ):
                lo, hi = scene_tools.box_of(o)
                for x in (lo.x, hi.x):
                    for y in (lo.y, hi.y):
                        p = o.matrix_world @ Vector((x, y, lo.z))
                        if math.dist(p.xy, spots[0].xy) < FLOOR_REACH:
                            xs.append(p.x)
                            ys.append(p.y)
        size = (max(xs) - min(xs) + 3, max(ys) - min(ys) + 3, 0.1)
        preview.made.append(
            scene_tools.make('floor', size, ((max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2, z - 0.1))
        )
        return {'frames': list(frames), 'wide': size[0], 'deep': size[1]}

    return work
