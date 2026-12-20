"""Posing people on the standard rig: dragging a handle, saved poses, copy, mirror, ready poses, feet on the floor, pinned feet, walking.

Every change is saved as a whole pose of that person on the frame it was made on, so that a later change elsewhere cannot alter it. Nothing
here is drawn or asked; ui.py and picture.py do that."""

from __future__ import annotations

import math

import bpy
from bpy_extras.view3d_utils import region_2d_to_location_3d, region_2d_to_origin_3d, region_2d_to_vector_3d
from mathutils import Matrix, Quaternion, Vector
from mathutils.geometry import intersect_line_plane
import numpy as np

from . import frames as F
from .geometry import inverse, lowest_point, transform, two_bone, world_points
from .people import BONES, CHAINS, LIMBS, _frame, curves, is_leg, limb_of_side

ENDS = tuple(ik for *_, ik in CHAINS)
PLACED = ('master', 'pelvis', *ENDS)  # these have a place of their own
TURNED = ('master', 'pelvis', 'chest', 'head', *LIMBS.values())
CHANNELS = [(b, 'location') for b in PLACED] + [(b, 'rotation_quaternion') for b in TURNED]
REACH = {'one': 0, 'near': 6, 'far': 15, 'all': 1e9}  # frames before and after that follow a change, less and less
UP, FRONT = Vector((0, 0, 1)), Vector((0, -1, 0))
MIRROR = Matrix.Diagonal((-1, 1, 1))
FLAT = 0.3  # a surface carries when the up part of its normal is more than this (about 73 degrees from level at most)
SEAT = 0.25  # metres: hips this close above a surface sit on it
DRAG_FAR = 15  # metres: the body is not dragged further than this from where it was in one move
BENT = 0.04  # metres: an elbow or knee this far off the straight line or nearer counts as a straight limb
FOLLOW = (
    0.05  # metres: an elbow or knee dragged further from where it can be with the hand or foot kept takes them along
)
LANDS = 0.4  # metres: after a walk, a step this close to the surface under it is put on it


def is_standard(rig):
    return bool(rig) and rig.type == 'ARMATURE' and all(b in rig.pose.bones for b in BONES)


# ---------- Values and keys ----------

SHIFTED = (
    'head',
    'upper_arm.L',
    'upper_arm.R',
)  # a rebuilt person may move these on their parent too: a head about its middle, a shrug
BENDS = tuple(
    LIMBS[lower] for _, lower, _ in CHAINS
)  # the forearms and shins: their handle is the elbow or knee, where the two blocks of a limb meet


def channels(rig):
    """What a pose of this person is made of. A head or a shoulder that also has a place of its own (older people) keeps it"""
    own = {c.data_path for c in curves(rig)}
    return CHANNELS + [(b, 'location') for b in SHIFTED if f'pose.bones["{b}"].location' in own]


def _about(pivot, axis, angle):
    """A turn by angle about the line through pivot along axis, as a matrix"""
    return Matrix.Translation(pivot) @ Quaternion(axis, angle).to_matrix().to_4x4() @ Matrix.Translation(-pivot)


def turn_person(rig, angle, first=None, ease=6):
    """Turn the whole person about the upright line through their hips of now, by angle (radians, to the left seen from above). The whole
    shot (first None), or from first on, coming smoothly over the ease frames before it. Only the body control (master) changes, so the
    pose itself stays as it is, and nothing else in the room (the camera) is touched. Returns the frames that changed"""
    scene = bpy.context.scene
    up = (inverse(rig.matrix_world.to_3x3()) @ UP).normalized()
    pivot = rig.pose.bones['pelvis'].head.copy()
    rest = _rest(rig, 'master')
    found, now = _curve(rig), values(rig)
    frames = set(pose_frames(rig)) | {scene.frame_current}
    if first is not None:
        frames = {f for f in frames if f >= first - ease} | {first}
        if first - ease - 1 >= scene.frame_start:
            frames.add(first - ease - 1)  # the frame before the turn begins keeps the place it has
    table = {}
    for f in sorted(frames):
        w = 1.0 if first is None or f >= first else max(0.0, 1 - (first - f) / (ease + 1))
        w = w * w * (3 - 2 * w)
        loc, rot = _at(found, ('master', 'location'), f, now), _at(found, ('master', 'rotation_quaternion'), f, now)
        m = _about(pivot, up, angle * w) @ rest @ Matrix.LocRotScale(loc, rot, None)
        basis = rest.inverted() @ m
        table[f] = {('master', 'location'): basis.translation, ('master', 'rotation_quaternion'): basis.to_quaternion()}
    write(rig, table)
    return sorted(table)


def values(rig):
    return {(b, p): getattr(rig.pose.bones[b], p).copy() for b, p in channels(rig)}


def put(rig, held):
    for (b, p), v in held.items():
        setattr(rig.pose.bones[b], p, v)


def _curve(rig, found=None):
    """{(bone, path): [curve of x, y, z or of w, x, y, z]}"""
    out = {}
    for c in curves(rig):
        out.setdefault(c.data_path, {})[c.array_index] = c
    return {(b, p): out.get(f'pose.bones["{b}"].{p}') for b, p in channels(rig)}


def _at(found, key, frame, now):
    """The saved value of a channel on a frame; what it is now when nothing is saved"""
    mine = found.get(key)
    if not mine:
        return now[key].copy()
    v = now[key].copy()
    for i, c in mine.items():
        v[i] = c.evaluate(frame)
    if key[1] == 'rotation_quaternion':
        v.normalize()
    return v


def pose_frames(rig):
    return sorted({round(k.co.x) for c in curves(rig) for k in c.keyframe_points}) if rig else []


def _style(rig):
    """How this person moves between poses: evenly (rebuilt people) or softly"""
    kinds = [k.interpolation for c in curves(rig)[:12] for k in c.keyframe_points]
    return max(set(kinds), key=kinds.count) if kinds else 'BEZIER'


def write(rig, table, style=None):
    """Save {frame: {channel: value}}; the rig's present values stay. An empty table saves nothing"""
    if not table:
        return
    style = style or _style(rig)
    present = values(rig)
    was = _all_at(rig, min(table)), _all_at(rig, max(table))
    last = {}
    for frame in sorted(table):
        for (bone, path), v in table[frame].items():
            pb = rig.pose.bones[bone]
            if path == 'rotation_quaternion' and pb.rotation_mode != 'QUATERNION':
                pb.rotation_mode = 'QUATERNION'
            if path == 'rotation_quaternion' and last.get((bone, path), was[0].get((bone, path), v)).dot(v) < 0:
                v = -v
            last[bone, path] = v
            setattr(pb, path, v)
            pb.keyframe_insert(path, frame=frame, group=bone)
    put(rig, present)
    # a turn can be written in two ways, v and -v; going from one to the other would spin the part around
    for (bone, path), v in last.items():
        if path == 'rotation_quaternion' and (bone, path) in was[1] and was[1][bone, path].dot(v) < 0:
            _other_way(rig, f'pose.bones["{bone}"].{path}', max(table))
    frames = set(table)
    for c in curves(rig):
        for k in c.keyframe_points:
            if round(k.co.x) in frames:
                k.interpolation = style
        c.update()


def _other_way(rig, path, after):
    for c in curves(rig):
        if c.data_path == path:
            for k in c.keyframe_points:
                if k.co.x > after + 0.4:
                    for p in ('co', 'handle_left', 'handle_right'):
                        x, y = getattr(k, p)
                        setattr(k, p, (x, -y))
            c.update()


def clear(rig, first, last):
    """Take the saved poses from first to last away"""
    for c in curves(rig):
        for k in reversed([k for k in c.keyframe_points if first - 0.4 <= k.co.x <= last + 0.4]):
            c.keyframe_points.remove(k, fast=True)
        c.update()


def _turned(a, b, w):
    """w of the way from no turn to the turn that leads from a to b"""
    d = b @ a.inverted()
    if d.w < 0:
        d = -d
    return Quaternion().slerp(d, w)


def commit(rig, frame, before, reach='one', first=None, last=None):
    """Save what the person looks like now on this frame. Saved poses near it follow, less and less, as far as reach says.
    before: the values when the change began"""
    now = values(rig)
    poses = pose_frames(rig)
    if not poses:
        write(rig, {frame: now})  # the first pose holds for the whole shot
        return
    far = REACH[reach]
    found = _curve(rig)
    moved = [k for k in now if max(abs(x - y) for x, y in zip(now[k], before.get(k, now[k]))) > 1e-6]
    frames = sorted({*poses, *([first, last] if first is not None else [])} - {frame})
    table = {frame: now}
    cuts = F.cuts()
    blocked = {
        f for f in frames if F.conflict(min(f, frame), max(f, frame), known=cuts)
    }  # across a cut or a protected pose
    for key in moved:
        own = {round(k.co.x) for c in (found.get(key) or {}).values() for k in c.keyframe_points}
        for f in frames:
            d = abs(f - frame)
            w = 1 if far > 1e6 else (math.cos(math.pi * d / (far + 1)) + 1) / 2 if d <= far else 0
            if f in blocked:
                w = 0
            if not w and f in own:
                continue
            v = _at(found, key, f, before)
            if w:
                v = v + (now[key] - before[key]) * w if key[1] == 'location' else _turned(before[key], now[key], w) @ v
            table.setdefault(f, {})[key] = v
    write(rig, table)
    put(rig, now)


def remove_pose(rig, frame):
    """False when it is the only one"""
    if len(pose_frames(rig)) < 2:
        return False
    clear(rig, frame, frame)
    return True


def shift_pose(rig, frame, by):
    """Move the pose of this frame in time. False when another pose is in the way"""
    if frame + by in pose_frames(rig) or frame not in pose_frames(rig):
        return False
    held = _all_at(rig, frame)
    clear(rig, frame, frame)
    write(rig, {frame + by: held})
    return True


def _all_at(rig, frame):
    found, now = _curve(rig), values(rig)
    return {k: _at(found, k, frame, now) for k in now}


def hold(rig, frame, first, last):
    """The pose of this frame, unchanged from first to last. Just outside, everything stays as it was"""
    _fence(rig, first, last)
    held = _all_at(rig, frame)
    clear(rig, first, last)
    write(rig, {first: held, last: held})


def _fence(rig, first, last):
    """Save the poses just outside a range, so that a change inside does not reach further"""
    scene = bpy.context.scene
    outside = {f: _all_at(rig, f) for f in (first - 1, last + 1) if scene.frame_start <= f <= scene.frame_end}
    if outside:  # a range over the whole shot has nothing outside it
        write(rig, outside)


# ---------- A pose by itself ----------


def _rest(rig, bone):
    return rig.data.bones[bone].matrix_local


def _heading(turn):
    """The direction a turned body faces, as an angle about the vertical"""
    d = turn @ FRONT
    if Vector((d.x, d.y)).length < 0.3:  # lying: where the head points tells more
        d = -(turn @ UP) if d.z > 0 else turn @ UP
    return math.atan2(d.x, -d.y)


def capture(rig):
    """The pose of now, without the place and the direction it has in the room"""
    turn = {b: (rig.pose.bones[b].matrix @ _rest(rig, b).inverted()).to_quaternion() for b in TURNED if b != 'master'}
    angle = _heading(turn['pelvis'])
    back = Quaternion(UP, -angle)
    hips = rig.pose.bones['pelvis'].head
    at = Vector((hips.x, hips.y, 0))
    return {
        'turn': {b: back @ q for b, q in turn.items()},
        'place': {b: back @ (rig.pose.bones[b].head - at) for b in PLACED if b != 'master'},
        'angle': angle,
        'at': at,
    }


def mirrored(pose):
    def other(b):
        return b[:-1] + {'L': 'R', 'R': 'L'}[b[-1]] if b.endswith(('.L', '.R')) else b

    def flip(q):
        return (MIRROR @ q.to_matrix() @ MIRROR).to_quaternion()

    return {
        **pose,
        'turn': {other(b): flip(q) for b, q in pose['turn'].items()},
        'place': {other(b): Vector((-p.x, p.y, p.z)) for b, p in pose['place'].items()},
    }


class _Body:
    """Works the rig's bones out from the hips to the limbs, without asking Blender in between"""

    def __init__(self, rig):
        self.rig, self.m = rig, {'master': rig.pose.bones['master'].matrix.copy()}

    def _home(self, bone):
        """Where a bone is when only its parent moved"""
        parent = self.rig.data.bones[bone].parent.name
        return self.m[parent] @ _rest(self.rig, parent).inverted() @ _rest(self.rig, bone)

    def set(self, bone, turn=None, at=None):
        home = self._home(bone)
        pb = self.rig.pose.bones[bone]
        rot = turn @ _rest(self.rig, bone).to_quaternion() if turn is not None else home.to_quaternion()
        place = at if at is not None else home @ (pb.location if bone in SHIFTED else Vector())
        self.m[bone] = Matrix.LocRotScale(place, rot, None)
        basis = home.inverted() @ self.m[bone]
        if bone in PLACED:
            pb.location = basis.translation
        if bone in TURNED:
            pb.rotation_quaternion = basis.to_quaternion()

    def limb(self, upper, lower, end, at, forward):
        """Bend a limb so that its end is at a point; forward: the front of the limb, so the side it does not fold to"""
        u, lower_bone = LIMBS[upper], LIMBS[lower]
        start = self._home(u) @ (self.rig.pose.bones[u].location if u in SHIFTED else Vector())  # a shrugged shoulder
        a = (_rest(self.rig, lower_bone).translation - _rest(self.rig, u).translation).length
        b = self.rig.data.bones[lower_bone].length
        way = at - start
        d, x, h = two_bone(a, b, way.length)
        way = way.normalized() if way.length > 1e-6 else -UP
        side = forward - way * forward.dot(way)
        side = side.normalized() if side.length > 1e-4 else way.orthogonal().normalized()
        knee = start + way * x + side * (h * (1 if is_leg(upper) else -1))
        tip = start + way * d
        for bone, p, q in ((u, start, knee), (lower_bone, knee, tip)):
            rest = _rest(self.rig, bone).to_3x3().col[1]
            self.set(bone, (_frame(q - p, side) @ _frame(rest, FRONT).transposed()).to_quaternion())
        self.set(end, None, at)


def apply(rig, pose, angle=None, at=None):
    """Put a captured pose on, at the place and in the direction the person has now unless told otherwise"""
    if angle is None:
        now = capture(rig)
        angle, at = now['angle'], now['at']
    turn = Quaternion(UP, angle)
    body = _Body(rig)
    body.set('pelvis', turn @ pose['turn']['pelvis'], at + turn @ pose['place']['pelvis'])
    for b in ('chest', 'head', *LIMBS.values()):
        body.set(b, turn @ pose['turn'][b])
    for b in ENDS:
        body.set(b, None, at + turn @ pose['place'][b])


def _tilt(deg, axis='X'):
    return Quaternion({'X': (1, 0, 0), 'Y': (0, 1, 0), 'Z': (0, 0, 1)}[axis], math.radians(deg))


# Ready poses. hips: height in leg lengths, tilt forward in degrees. chest and head: tilt forward against the upright. feet and hands:
# (outward, forward, up) from the point on the floor under the hips; feet in leg lengths, hands from the shoulder in arm lengths.
READY = {
    'stand': {
        'hips': (1, 0),
        'chest': 0,
        'head': 0,
        'feet': ((0, 0, 0), (0, 0, 0)),
        'hands': ((0.05, 0.06, -0.97), (0.05, 0.06, -0.97)),
    },
    'sit': {
        'hips': (0.52, 0),
        'chest': 4,
        'head': 0,
        'feet': ((0.02, 0.5, 0), (0.02, 0.5, 0)),
        'hands': ((0, 0.72, -0.62), (0, 0.72, -0.62)),
    },
    'kneel': {
        'hips': (0.56, 0),
        'chest': 3,
        'head': 6,
        'feet': ((0, -0.47, 0.06), (0, -0.47, 0.06)),
        'hands': ((0.05, 0.3, -0.9), (0.05, 0.3, -0.9)),
    },
    'lie': {
        'hips': (0.14, -90),
        'chest': -90,
        'head': -88,
        'feet': ((0.03, 0.99, 0.06), (0.03, 0.99, 0.06)),
        'hands': ((0.12, 0.95, -0.05), (0.12, 0.95, -0.05)),
    },
    'walking': {
        'hips': (0.97, 2),
        'chest': 4,
        'head': 0,
        'feet': ((0, 0.33, 0.01), (0, -0.33, 0.09)),
        'hands': ((0.06, -0.35, -0.86), (0.06, 0.42, -0.82)),
    },
    'run': {
        'hips': (0.9, 8),
        'chest': 16,
        'head': 4,
        'feet': ((0, 0.42, 0.22), (0, -0.62, 0.34)),
        'hands': ((0.1, -0.45, -0.45), (0.05, 0.6, -0.25)),
    },
    'reach': {
        'hips': (0.98, 4),
        'chest': 12,
        'head': 0,
        'feet': ((0.02, 0.12, 0), (0.02, -0.14, 0.02)),
        'hands': ((0.08, 0.05, -0.95), (0, 0.95, 0.12)),
    },
    'hold': {
        'hips': (0.99, 0),
        'chest': 2,
        'head': 8,
        'feet': ((0.02, 0.03, 0), (0.02, 0, 0)),
        'hands': ((-0.15, 0.62, -0.45), (-0.15, 0.62, -0.45)),
    },
    'fall': {
        'hips': (0.55, -35),
        'chest': -42,
        'head': -15,
        'feet': ((0.1, 0.62, 0.12), (0.14, 0.45, 0.3)),
        'hands': ((0.5, 0.45, 0.1), (0.55, -0.2, -0.5)),
    },
}


def ready(rig, name):
    """Put a ready pose on, sized for this person, where and which way the person stands"""
    pose, now = READY[name], capture(rig)
    turn, at = Quaternion(UP, now['angle']), now['at']

    def rest(b):
        return _rest(rig, b).translation

    def length(a, b, ik):
        return (rest(LIMBS[b]) - rest(LIMBS[a])).length + rig.data.bones[LIMBS[b]].length

    legs, arms = CHAINS[1::2], CHAINS[0::2]
    leg = length(*legs[0])
    ankle = min(rest(ik).z for *_, ik in legs)
    floor = rig.pose.bones['master'].matrix.translation.z
    body = _Body(rig)
    height, lean = pose['hips']
    below = (
        rest(LIMBS[limb_of_side('L', 'thigh')]).z - rest('pelvis').z
    )  # the leg joints may lie under the hips' own point
    body.set('pelvis', turn @ _tilt(lean), at + Vector((0, 0, floor + ankle + leg * height - below)))
    body.set('chest', turn @ _tilt(pose['chest']))
    body.set('head', turn @ _tilt(pose['head']))
    for chains, spots, size in ((legs, pose['feet'], leg), (arms, pose['hands'], length(*arms[0]))):
        for (upper, lower, ik), (out, ahead, up) in zip(chains, spots):
            joint = body._home(LIMBS[upper]).translation
            sign = 1 if ik.endswith('L') else -1
            base = Vector((joint.x, joint.y, floor + ankle if chains is legs else joint.z))
            # lying down the limbs go along the body, away from the head
            spot = base + turn @ Vector((sign * out, -ahead, up)) * size
            front = turn @ (UP if name == 'lie' else FRONT)
            body.limb(upper, lower, ik, spot, front)


def _bend(start, end, a, b, front, sign):
    """The same two-bone bend as _Body.limb, on a flat picture: the middle joint of a limb with bones a and b that reaches from start to end;
    front: the way a knee points. Returns (middle, end)"""
    way = end - start
    long = float(np.hypot(*way))
    d, x, h = two_bone(a, b, long)
    way = way / long if long > 1e-6 else np.array((0.0, -1.0))
    side = front - way * float(front @ way)
    side = side / np.hypot(*side) if np.hypot(*side) > 1e-4 else np.array((-way[1], way[0]))
    return start + way * x + side * (h * sign), start + way * d


def ready_picture(name, size=64):
    """A ready pose seen from the side, for the picture on its button: size x size pixels of red, green, blue, opacity (the colours already
    times the opacity, the bottom row first), as Blender wants a preview. Worked out from the READY table, in leg lengths; the person looks right"""
    pose = READY[name]
    height, _ = pose['hips']
    leg, arm = 0.5, 0.41  # two bones of a leg make 1, two of an arm about .82

    def way(deg):
        return np.array((math.sin(math.radians(deg)), math.cos(math.radians(deg))))

    hips = np.array((0.0, height))
    shoulder = hips + way(pose['chest']) * 0.68
    head = shoulder + way(pose['head']) * 0.3
    front = np.array((0.0, 1.0)) if name == 'lie' else np.array((1.0, 0.0))
    legs, arms = [], []  # (start, middle, end) of the far limb, then of the near one
    for k in (1, 0):
        out, ahead, rise = pose['feet'][k]
        legs.append((hips, *_bend(hips, np.array((ahead, rise)), leg, leg, front, 1)))
        out, ahead, rise = pose['hands'][k]
        arms.append((shoulder, *_bend(shoulder, shoulder + np.array((ahead, rise)) * arm * 2, arm, arm, front, -1)))
    points = np.array(
        [p for limb in (*legs, *arms) for p in limb] + [shoulder, head + (0.13, 0.13), head - (0.13, 0.13), (0, 0)]
    )
    low, high = points.min(axis=0), points.max(axis=0)
    scale = size * 0.8 / max(high[0] - low[0], high[1] - low[1], 1e-6)

    def to_pixels(p):
        return (np.asarray(p) - (low + high) / 2) * scale + size / 2

    y, x = np.mgrid[0:size, 0:size] + 0.5
    out = np.zeros((size, size, 4))

    def paint(cover, colour, opacity=1.0):
        a = np.clip(cover, 0, 1) * opacity
        out[..., :3] = out[..., :3] * (1 - a[..., None]) + np.array(colour) * a[..., None]
        out[..., 3] = out[..., 3] * (1 - a) + a

    def line(p, q, width):
        p, q = to_pixels(p), to_pixels(q)
        d = q - p
        along = np.clip(((x - p[0]) * d[0] + (y - p[1]) * d[1]) / max(float(d @ d), 1e-6), 0, 1)
        return width / 2 + 0.5 - np.hypot(x - (p[0] + along * d[0]), y - (p[1] + along * d[1]))

    def limb(joints, colour):
        for a, b in zip(joints, joints[1:]):
            paint(line(a, b, thick), colour)

    corner = size * 0.14
    inside = (
        np.hypot(
            np.maximum(np.abs(x - size / 2) - (size / 2 - corner), 0),
            np.maximum(np.abs(y - size / 2) - (size / 2 - corner), 0),
        )
        - corner
    )
    paint(0.5 - inside, (0.1, 0.11, 0.14), 0.7)  # a dark tile, so that it shows on any panel
    thick = max(2.0, scale * 0.075)
    paint(line((low[0] - 0.2, 0), (high[0] + 0.2, 0), max(1.5, scale * 0.03)), (0.45, 0.5, 0.58))  # the floor
    far, near = (0.55, 0.62, 0.72), (0.88, 0.92, 0.97)
    limb(legs[0], far)  # the limbs of the far side first, then the body, then the near limbs
    limb(arms[0], far)
    paint(line(hips, shoulder, thick * 1.6), near)
    paint(line(shoulder, head, thick * 0.7), near)
    centre = to_pixels(head)
    paint(scale * 0.13 + 0.5 - np.hypot(x - centre[0], y - centre[1]), near)
    limb(legs[1], near)
    limb(arms[1], near)
    return out.reshape(-1).tolist()


# ---------- The floor under a person ----------


def body_meshes(root):
    return [o for o in root.children_recursive if o.type == 'MESH' and not o.hide_render]


def _points(o, depsgraph):
    return world_points(o, depsgraph)


def _low(meshes, depsgraph):
    """The lowest point of some meshes"""
    return lowest_point(meshes, depsgraph)


def surface(scene, depsgraph, at, skip, above=0.5):
    """Height of the surface nearest to a point, looking straight down from a little above it. None when there is nothing"""
    return surface_hit(surface_bounds(scene.objects, depsgraph, skip), at, above)[0]


def surface_bounds(objects, depsgraph, skip=()):
    """Evaluate visible supports once per frame. Never retain evaluated objects across frame_set."""
    for o in objects:
        if o.type != 'MESH' or o.name in skip or o.hide_render or not o.visible_get():
            continue
        e = o.evaluated_get(depsgraph)
        corners = transform(np.array([tuple(c) for c in e.bound_box]), e.matrix_world)
        lo, hi = corners.min(axis=0) - 1e-4, corners.max(axis=0) + 1e-4
        yield e, lo, hi


def surface_hit(bounds, at, above=0.5):
    best, support = None, None
    top = at.z + above
    for e, lo, hi in bounds:
        if not (lo[0] <= at.x <= hi[0] and lo[1] <= at.y <= hi[1] and lo[2] <= top):
            continue  # the line straight down from the point misses its box: nothing to meet
        back = e.matrix_world.inverted_safe()
        start, way = back @ (at + Vector((0, 0, above))), back.to_3x3() @ Vector((0, 0, -1))
        for _ in range(40):
            hit, p, normal, _ = e.ray_cast(start, way)
            if not hit:
                break
            z = (e.matrix_world @ p).z
            flat = abs((back.transposed().to_3x3() @ normal).normalized().z) > FLAT
            if flat and (best is None or abs(z - at.z) < abs(best - at.z)):
                best, support = z, e
            if z < at.z:
                break
            start = p + way * 0.0005
    return best, support


def gap(scene, root, skip):
    """How far the person is above what carries them, on the frame of now: negative inside it, None over nothing. Sitting, the seat counts"""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    meshes = body_meshes(root)
    low = _low(meshes, depsgraph)
    if low is None:
        return None
    under = surface(scene, depsgraph, low, skip)
    best = low.z - under if under is not None else None
    seat = _low([o for o in meshes if o.name.endswith(('躯干', '骨盆'))], depsgraph)
    if seat is not None:
        on = surface(scene, depsgraph, seat, skip, 0.2)
        if on is not None and seat.z - on < SEAT and (best is None or abs(seat.z - on) < abs(best)):
            best = seat.z - on
    return best


def lift(root, rig, by):
    """Move the whole person up or down, on the frame of now"""
    if is_standard(rig):
        pb = rig.pose.bones['master']
        m = rig.matrix_world.to_3x3() @ _rest(rig, 'master').to_3x3()
        pb.location = pb.location + inverse(m) @ Vector((0, 0, by))
    else:
        m = root.matrix_world.copy()
        m.translation.z += by
        root.matrix_world = m


def sit(scene, root, rig, skip):
    """Let the hips down, or up, onto the surface under them; hands and feet stay"""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    seat = _low([o for o in body_meshes(root) if o.name.endswith(('躯干', '骨盆'))], depsgraph)
    on = surface(scene, depsgraph, seat, skip, 0.3) if seat is not None else None
    if on is None:
        return False
    pb = rig.pose.bones['pelvis']
    m = pb.matrix.copy()
    m.translation += inverse(rig.matrix_world.to_3x3()) @ Vector((0, 0, on - seat.z))
    pb.matrix = m
    return True


# ---------- Over several frames ----------


def pin(rig, ik, first, last, ease=4):
    """Keep a foot or hand on one spot from first to last; a foot moves up and down as before. Around it the limb comes and goes in a few frames.
    Returns the frames that change"""
    scene = bpy.context.scene
    a, b = max(scene.frame_start, first - ease), min(scene.frame_end, last + ease)
    place = {}
    for f in range(a, b + 1):
        scene.frame_set(f)
        place[f] = rig.matrix_world @ rig.pose.bones[ik].matrix.translation
        place[f, 'm'] = rig.pose.bones['master'].matrix.copy()
    middle = [place[f] for f in range(first, last + 1)]
    spot = Vector([sorted(p[i] for p in middle)[len(middle) // 2] for i in (0, 1, 2)])
    table = {}
    for f in range(a, b + 1):
        w = 1 if first <= f <= last else (f - a) / max(1, first - a) if f < first else (b - f) / max(1, b - last)
        w = w * w * (3 - 2 * w)
        p = Vector(
            (
                place[f].x + (spot.x - place[f].x) * w,
                place[f].y + (spot.y - place[f].y) * w,
                place[f].z if ik.startswith('foot') else place[f].z + (spot.z - place[f].z) * w,
            )
        )
        local = inverse(rig.matrix_world) @ p
        home = place[f, 'm'] @ _rest(rig, 'master').inverted() @ _rest(rig, ik)
        table[f] = {(ik, 'location'): inverse(home) @ local}
    write(rig, table, 'LINEAR')
    return a, b


def walk(rig, first, last, to, skip=()):
    """Walk from where the person is on first to a point on the floor on last: whole steps, the standing foot does not slide. What comes
    later goes on from the new place"""
    scene = bpy.context.scene
    to_rig = inverse(rig.matrix_world)
    scene.frame_set(first)
    start = capture(rig)['at']
    floor = rig.pose.bones['master'].matrix.translation.z
    goal = to_rig @ to
    goal.z = 0
    way = goal - start
    if way.length < 0.2 or last - first < 4:
        return False
    scene.frame_set(last)
    was = capture(rig)['at']
    later = {f: _all_at(rig, f) for f in pose_frames(rig) if f > last}
    move = goal - was
    if first > scene.frame_start:
        write(rig, {first - 1: _all_at(rig, first - 1)})
    angle = math.atan2(way.x, -way.y)
    legs = CHAINS[1::2]

    def rest(b):
        return _rest(rig, b).translation

    thigh, shin = LIMBS[limb_of_side('L', 'thigh')], LIMBS[limb_of_side('L', 'shin')]
    leg = (rest(shin) - rest(thigh)).length + rig.data.bones[shin].length
    tall = rest('foot_ik.L').z + leg + rest('pelvis').z - rest(thigh).z  # the hips with straight legs
    steps = max(1, round(way.length / (leg * 0.65)))
    steps = max(1, min(steps, (last - first) // 2 - 1))
    each = way / steps
    turn = Quaternion(UP, angle)
    home = {
        ik: turn @ Vector((rest(ik).x - rest('pelvis').x, rest(ik).y - rest('pelvis').y, rest(ik).z)) for *_, ik in legs
    }
    table, feet = {}, {ik: start + home[ik] for ik in home}
    master = rig.pose.bones['master']
    rest_master = _rest(rig, 'master')

    def stand(frame, at, feet, swing, low):
        """One pose: the hips over at, the feet where they are told, the arms swinging against the legs"""
        m = Matrix.LocRotScale(
            at + turn @ rest('master') + Vector((0, 0, floor)), turn @ rest_master.to_quaternion(), None
        )
        basis = rest_master.inverted() @ m
        master.location, master.rotation_quaternion = basis.translation, basis.to_quaternion()
        body = _Body(rig)
        body.m['master'] = m
        body.set('pelvis', turn @ _tilt(2), at + Vector((0, 0, floor + tall - low)))
        body.set('chest', turn @ _tilt(4))
        body.set('head', turn)
        for upper, lower, ik in legs:
            body.limb(upper, lower, ik, feet[ik] + Vector((0, 0, floor)), turn @ FRONT)
        for upper, lower, ik in CHAINS[0::2]:
            sign = 1 if ik.endswith('L') else -1
            joint = body._home(LIMBS[upper]).translation
            arm = (rest(LIMBS[lower]) - rest(LIMBS[upper])).length + rig.data.bones[LIMBS[lower]].length
            body.limb(
                upper, lower, ik, joint + turn @ Vector((sign * 0.06, sign * swing * 0.35, -0.9)) * arm, turn @ FRONT
            )
        table[frame] = values(rig)

    def sink(apart):
        return (
            leg * 0.015 + leg - math.sqrt(max(0, leg * leg - apart * apart / 4))
        )  # how far the hips go down between two feet

    spots = [0, 0]
    stand(first, start, feet, 0, sink(0))
    for n in range(steps + 1):  # the last one brings the feet together
        ik = legs[n % 2][2]
        f0, f1 = (first + round((last - first) * k / (steps + 1)) for k in (n, n + 1))
        old = sum(spots) / 2
        spots[n % 2] = min(n + 1, steps)
        new = sum(spots) / 2
        target = start + each * spots[n % 2] + home[ik]
        half = dict(feet)
        half[ik] = (feet[ik] + target) / 2 + Vector((0, 0, leg * 0.12))
        if f1 - f0 > 1:
            stand((f0 + f1) // 2, start + each * (old + new) / 2, half, 0, sink(each.length * 0.4))
        feet[ik] = target
        stand(
            f1,
            start + each * new,
            feet,
            0 if n == steps else 1 if n % 2 else -1,
            sink(each.length * abs(spots[0] - spots[1])),
        )
    clear(rig, first, scene.frame_end)
    write(rig, table, 'LINEAR')
    for f, held in later.items():
        held['master', 'location'] = held['master', 'location'] + rest_master.to_3x3().inverted() @ Vector(
            (move.x, move.y, 0)
        )
    if later:  # nothing saved after the walk when it ends on the last pose
        write(rig, later)
    for f in sorted(table):  # on the real surface, whatever the feet look like
        scene.frame_set(f)
        off = gap(scene, rig.parent, skip)
        if off is not None and abs(off) < LANDS:
            lift(rig.parent, rig, -off)
            rig.pose.bones['master'].keyframe_insert('location', frame=f, group='master')
    for c in curves(rig):
        if c.data_path == 'pose.bones["master"].location':
            for k in c.keyframe_points:
                if round(k.co.x) in table:
                    k.interpolation = 'LINEAR'
    scene.frame_set(first)
    return True


# ---------- Dragging ----------


class Drag:
    """A handle held by the mouse. mode: move, height, turn"""

    def __init__(self, rig, bone, mode, region, view, xy):
        self.rig, self.bone, self.mode, self.region, self.view, self.xy = rig, bone, mode, region, view, Vector(xy)
        self.before = values(rig)
        pb = rig.pose.bones[bone]
        self.start = {b: rig.pose.bones[b].matrix.copy() for b in BONES}
        hips = rig.pose.bones['pelvis'].head
        # the chest leans (or turns) the whole upper body about the hips: the torso is one box, and turning only its top half tore it
        self.turned = 'pelvis' if bone == 'chest' else bone
        self.pivot = rig.matrix_world @ (hips if bone == 'chest' else pb.head)
        self.point = self.pivot if bone in PLACED or bone in BENDS else rig.matrix_world @ ((pb.head + pb.tail) / 2)
        if bone == 'master':  # its handle is under the hips (the bone itself may lie anywhere on the floor)
            self.point = rig.matrix_world @ Vector((hips.x, hips.y, pb.head.z))
        self.held = self._under(self.xy)

    def _under(self, xy):
        """The place under the mouse, on the plane the handle moves on"""
        if self.bone == 'master' and self.mode == 'move':
            eye, way = (
                region_2d_to_origin_3d(self.region, self.view, xy),
                region_2d_to_vector_3d(self.region, self.view, xy),
            )
            p = intersect_line_plane(eye, eye + way, self.point, UP)
            if p is not None and (p - eye).dot(way) > 0 and (p - self.point).length < DRAG_FAR:
                return p
            return getattr(self, 'last', self.point)
        return region_2d_to_location_3d(self.region, self.view, xy, self.point)

    def move(self, xy, fine=False):
        rig, pb = self.rig, self.rig.pose.bones[self.bone]
        xy = Vector(xy)
        if fine:
            xy = self.xy + (xy - self.xy) * 0.2
        put(rig, self.before)
        to_rig = rig.matrix_world.inverted()
        if self.mode == 'turn':
            angle = (xy.x - self.xy.x) * 0.012
            if self.bone in ENDS or self.bone in BENDS:
                return self._swivel(angle)
            if self.bone == 'master':
                # the whole person turns where they stand: about the upright line through the hips, not about the far end of the master bone
                up = (to_rig.to_3x3() @ UP).normalized()
                pb.matrix = _about(self.start['pelvis'].translation, up, angle) @ self.start['master']
                return
            axis = (
                Vector((0, 0, 1)) if self.bone == 'pelvis' else (self.start[self.turned].to_3x3().col[1]).normalized()
            )
            turn = Quaternion(axis, angle)
        elif self.bone in BENDS:
            return self._bend(to_rig @ (self.point + self._under(xy) - self.held))
        elif self.bone in PLACED:
            self.last = now = self._under(xy)
            by = now - self.held
            if self.mode == 'height':
                by = Vector((0, 0, by.z))
            if self.mode == 'depth':
                distance = (
                    (xy.y - self.xy.y)
                    * max(0.01, (self.point - self.view.view_matrix.inverted().translation).length)
                    / max(1, self.region.height)
                )
                by = -self.view.view_matrix.inverted().col[2].xyz.normalized() * distance
            m = self.start[self.bone].copy()
            m.translation += to_rig.to_3x3() @ by
            pb.matrix = m
            return
        else:
            a, b = self.point - self.pivot, self._under(xy) - self.held + self.point - self.pivot
            turn = a.rotation_difference(b) if b.length > 0.02 else Quaternion()
            turn = (to_rig.to_quaternion() @ turn) @ to_rig.to_quaternion().inverted()
        pb = rig.pose.bones[self.turned]
        m = self.start[self.turned]
        loc = pb.location.copy()
        pb.matrix = Matrix.LocRotScale(m.translation, turn @ m.to_quaternion(), None)
        if self.turned != 'pelvis':
            pb.location = loc

    def _swivel(self, angle):
        """Turn an elbow or a knee about the line from the shoulder or hip to the hand or foot"""
        upper, lower, _ = next(c for c in CHAINS if self.bone in (c[2], LIMBS[c[1]]))
        u, lower_bone = LIMBS[upper], LIMBS[lower]
        a, tip = (
            self.start[u].translation,
            self.start[lower_bone] @ Vector((0, self.rig.data.bones[lower_bone].length, 0)),
        )
        if (tip - a).length < 1e-4:
            return
        turn = Quaternion((tip - a).normalized(), angle)
        body = _Body(self.rig)
        body.m.update(self.start)
        for b in (u, lower_bone):
            body.set(b, turn @ (self.start[b] @ _rest(self.rig, b).inverted()).to_quaternion())

    def _bend(self, want):
        """The elbow or knee towards a point (in the rig's space); the shoulder or hip stays. With the hand or foot kept (a plain drag), the
        limb turns about the line from the shoulder or hip to the hand or foot, as far as its two fixed lengths let the joint come
        nearest the point. When that leaves the joint more than FOLLOW from the point (a straight limb, or a place the joint cannot reach
        with the hand or foot where it is), and with Alt+drag (mode height), the upper block points at the point and the lower block and
        the hand or foot come along; once so, it stays so for the rest of the drag, so the limb does not jump back and forth"""
        upper, lower, ik = next(c for c in CHAINS if self.bone == LIMBS[c[1]])
        u, lower_bone = LIMBS[upper], LIMBS[lower]
        a, joint = self.start[u].translation, self.start[lower_bone].translation
        tip = self.start[lower_bone] @ Vector((0, self.rig.data.bones[lower_bone].length, 0))
        axis = (tip - a).normalized() if (tip - a).length > 1e-4 else Vector()
        was = (joint - a) - axis * (joint - a).dot(axis)
        if self.mode != 'height' and not getattr(self, 'free', False) and was.length > BENT:
            now = (want - a) - axis * (want - a).dot(axis)
            angle = math.atan2(was.cross(now).dot(axis), was.dot(now)) if now.length > 1e-4 else 0.0
            if (a + Quaternion(axis, angle) @ (joint - a) - want).length <= FOLLOW:
                return self._swivel(angle)
        self.free = True
        if (want - a).length < 1e-4 or (joint - a).length < 1e-4:
            return
        whole = _about(a, *((joint - a).rotation_difference(want - a).to_axis_angle()))
        body = _Body(self.rig)
        body.m.update(self.start)
        for b in (u, lower_bone):
            body.set(b, ((whole @ self.start[b]).to_quaternion() @ _rest(self.rig, b).to_quaternion().inverted()))
        body.set(ik, None, whole @ self.start[ik].translation)

    def cancel(self):
        put(self.rig, self.before)


# ---------- The poses before and after, as thin figures ----------


def sticks(rig, frame):
    """Lines of the body on another frame, worked out from the saved values, without moving the scene: [(world point, world point)]"""
    v = _all_at(rig, frame)
    m = {}

    def bone(name):
        parent = rig.data.bones[name].parent
        home = m[parent.name] @ _rest(rig, parent.name).inverted() @ _rest(rig, name) if parent else _rest(rig, name)
        m[name] = home @ Matrix.LocRotScale(
            v.get((name, 'location'), Vector()), v.get((name, 'rotation_quaternion'), Quaternion()), None
        )
        return m[name]

    for name in ('master', 'pelvis', 'chest', 'head', *ENDS):
        bone(name)

    def tip(name):
        return m[name] @ Vector((0, rig.data.bones[name].length, 0))

    lines = [
        (m['pelvis'].translation, tip('pelvis')),
        (m['chest'].translation, tip('chest')),
        (m['head'].translation, tip('head')),
    ]
    for upper, lower, ik in CHAINS:
        u, lower_bone = LIMBS[upper], LIMBS[lower]
        a, led = bone(u).translation, bone(lower_bone).translation
        end = m[ik].translation
        long = [(led - a).length, rig.data.bones[lower_bone].length]
        way = end - a
        d, x, h = two_bone(long[0], long[1], way.length)
        way = way.normalized() if way.length > 1e-6 else -UP
        side = (led - a) - way * (led - a).dot(way)
        side = side.normalized() if side.length > 1e-5 else Vector()
        knee = a + way * x + side * h
        lines += [(a, knee), (knee, a + way * d)]
    lines += [(lines[3][0], lines[7][0]), (lines[5][0], lines[9][0])] if len(lines) >= 11 else []
    return [(rig.matrix_world @ p, rig.matrix_world @ q) for p, q in lines]
