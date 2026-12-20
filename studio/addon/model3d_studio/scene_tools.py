"""The room and the camera: simple closed things in metres that stand on what is under them, and the camera matched with lines.

Everything is made from plain boxes and prisms, because the client's packer can rebuild those. Linked files, instances, physics and
scripted drivers cannot be rebuilt: outside() finds what came in through the Advanced view."""

from __future__ import annotations

import importlib
import math
import sys

import bpy
from mathutils import Matrix, Vector
import numpy as np

from . import geometry
from .people import curves

KIND, SIZE = 'm3ds_kind', 'm3ds_size'
MIN, GRID = 0.05, 0.05  # metres
SIZES = {
    'floor': (4, 4, 0.1),
    'ground': (30, 30, 0.1),
    'wall': (3, 0.1, 2.6),
    'box': (0.6, 0.6, 0.6),
    'stairs': (1, 1.5, 0.9),
    'ramp': (1.2, 2, 0.5),
    'table': (1.4, 0.8, 0.74),
    'chair': (0.45, 0.5, 0.9),
    'sofa': (1.9, 0.85, 0.8),
    'bed': (1.6, 2.05, 0.95),
    'counter': (2, 0.6, 0.9),
    'car': (1.8, 4.4, 1.45),
    'tree': (2.2, 2.2, 4),
}
NAMES = {
    'floor': '地面',
    'ground': '室外地面',
    'wall': '墙',
    'box': '方块',
    'stairs': '楼梯',
    'ramp': '坡道',
    'table': '桌子',
    'chair': '椅子',
    'sofa': '沙发',
    'bed': '床',
    'counter': '柜台',
    'car': '汽车',
    'tree': '树',
}
FLAT = ('floor', 'ground')  # these lie with their top at the height clicked


# ---------- Things ----------


class _Solid:
    def __init__(self):
        self.verts, self.faces = [], []

    def prism(self, outline, axis, a, b):
        """An outline (pairs of numbers) drawn out along an axis from a to b: always closed"""
        n, first = len(outline), len(self.verts)
        for at in (a, b):
            for p, q in outline:
                self.verts.append({'x': (at, p, q), 'y': (p, at, q), 'z': (p, q, at)}[axis])
        # seen from the far end the outline must run the same way round for every axis
        area = sum(p0 * q1 - p1 * q0 for (p0, q0), (p1, q1) in zip(outline, outline[1:] + outline[:1]))
        out = (area > 0) == (axis != 'y')
        turn = (lambda f: f) if out else (lambda f: f[::-1])
        self.faces.append(turn([first + i for i in range(n)][::-1]))
        self.faces.append(turn([first + n + i for i in range(n)]))
        for i in range(n):
            j = (i + 1) % n
            self.faces.append(turn([first + i, first + j, first + n + j, first + n + i]))

    def box(self, x0, x1, y0, y1, z0, z1):
        self.prism([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], 'z', z0, z1)


def _shape(kind, w, d, h):
    """The solid of a thing: its middle on 0, 0, standing on 0"""
    s, x, y = _Solid(), w / 2, d / 2
    if kind == 'stairs':
        n = max(2, round(h / 0.17))
        line = [(y, 0)]
        for i in range(n):
            line += [(-y + d * i / n, h * i / n), (-y + d * i / n, h * (i + 1) / n)]
        line.append((y, h))
        line = [p for i, p in enumerate(line) if p != line[i - 1]]
        s.prism(line, 'x', -x, x)
    elif kind == 'ramp':
        s.prism([(-y, 0), (y, 0), (y, h)], 'x', -x, x)
    elif kind == 'table':
        top, leg = min(0.05, h / 3), min(0.06, w / 4, d / 4)
        s.box(-x, x, -y, y, h - top, h)
        for a in (-x, x - leg):
            for b in (-y, y - leg):
                s.box(a, a + leg, b, b + leg, 0, h - top)
    elif kind == 'chair':
        seat, leg = h * 0.5, min(0.05, w / 4)
        s.box(-x, x, -y, y, seat - 0.05, seat)
        s.box(-x, x, y - 0.05, y, seat, h)
        for a in (-x, x - leg):
            for b in (-y, y - leg):
                s.box(a, a + leg, b, b + leg, 0, seat - 0.05)
    elif kind == 'sofa':
        seat, arm = h * 0.53, min(0.18, w / 5)
        s.box(-x + arm, x - arm, -y, y - 0.22, 0, seat)
        s.box(-x + arm, x - arm, y - 0.22, y, 0, h)
        for a in (-x, x - arm):
            s.box(a, a + arm, -y, y, 0, h * 0.75)
    elif kind == 'bed':
        s.box(-x, x, -y, y - 0.06, 0, h * 0.5)
        s.box(-x, x, y - 0.06, y, 0, h)
        s.box(-x * 0.75, x * 0.75, y - 0.45, y - 0.1, h * 0.5, h * 0.5 + 0.1)
    elif kind == 'counter':
        s.box(-x + 0.03, x - 0.03, -y + 0.05, y - 0.02, 0, h - 0.04)
        s.box(-x, x, -y, y, h - 0.04, h)
    elif kind == 'car':
        s.prism(
            [
                (-y, h * 0.2),
                (y, h * 0.2),
                (y, h * 0.58),
                (y * 0.62, h * 0.62),
                (y * 0.3, h),
                (-y * 0.55, h),
                (-y * 0.88, h * 0.62),
                (-y, h * 0.6),
            ],
            'x',
            -x,
            x,
        )
        r = h * 0.22
        for at in (-y * 0.62, y * 0.62):
            ring = [(at + r * math.cos(i * math.tau / 12), r + r * math.sin(i * math.tau / 12)) for i in range(12)]
            for a, b in ((-x - 0.001, -x + 0.2), (x - 0.2, x + 0.001)):
                s.prism(ring, 'x', a, b)
    elif kind == 'tree':

        def ring(r):
            return [(r * math.cos(i * math.tau / 8), r * math.sin(i * math.tau / 8)) for i in range(8)]

        s.prism(ring(min(w, d) * 0.07), 'z', 0, h * 0.4)
        s.prism([(p * w, q * d) for p, q in ring(0.5)], 'z', h * 0.4, h * 0.75)
        s.prism([(p * w, q * d) for p, q in ring(0.32)], 'z', h * 0.75, h)
    else:
        s.box(-x, x, -y, y, 0, h)
    return s


def wall_mesh(w, t, h, holes=()):
    """One closed wall with openings (left, right, bottom, top), measured from its middle and the floor"""
    s = _Solid()
    xs = sorted({-w / 2, w / 2, *(v for hole in holes for v in hole[:2])})
    zs = sorted({0, h, *(v for hole in holes for v in hole[2:])})

    def open_(i, k):
        return (
            i < 0
            or k < 0
            or i >= len(xs) - 1
            or k >= len(zs) - 1
            or any(a <= xs[i] and xs[i + 1] <= b and c <= zs[k] and zs[k + 1] <= e for a, b, c, e in holes)
        )

    at = {}

    def v(i, side, k):
        if (i, side, k) not in at:
            at[i, side, k] = len(s.verts)
            s.verts.append((xs[i], t / 2 if side else -t / 2, zs[k]))
        return at[i, side, k]

    for i in range(len(xs) - 1):
        for k in range(len(zs) - 1):
            if open_(i, k):
                continue
            s.faces.append([v(i, 0, k), v(i + 1, 0, k), v(i + 1, 0, k + 1), v(i, 0, k + 1)])
            s.faces.append([v(i, 1, k), v(i, 1, k + 1), v(i + 1, 1, k + 1), v(i + 1, 1, k)])
            if open_(i - 1, k):
                s.faces.append([v(i, 0, k), v(i, 0, k + 1), v(i, 1, k + 1), v(i, 1, k)])
            if open_(i + 1, k):
                s.faces.append([v(i + 1, 0, k), v(i + 1, 1, k), v(i + 1, 1, k + 1), v(i + 1, 0, k + 1)])
            if open_(i, k - 1):
                s.faces.append([v(i, 0, k), v(i, 1, k), v(i + 1, 1, k), v(i + 1, 0, k)])
            if open_(i, k + 1):
                s.faces.append([v(i, 0, k + 1), v(i + 1, 0, k + 1), v(i + 1, 1, k + 1), v(i, 1, k + 1)])
    return s


def _grey():
    m = bpy.data.materials.get('道具灰')
    if m is None:
        m = bpy.data.materials.new('道具灰')
        m.diffuse_color = (0.45, 0.47, 0.49, 1)
        node = m.node_tree and next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
        if node:
            node.inputs['Base Color'].default_value = (0.45, 0.47, 0.49, 1)
    return m


def _add(name, solid, at, turn=0):
    k = 1
    while f'{name}_{k}' in bpy.data.objects:
        k += 1
    mesh = bpy.data.meshes.new(f'{name}_{k}')
    mesh.from_pydata(solid.verts, [], solid.faces)
    mesh.materials.append(_grey())
    o = bpy.data.objects.new(f'{name}_{k}', mesh)
    o.location, o.rotation_euler = at, (0, 0, turn)
    bpy.context.scene.collection.objects.link(o)
    bpy.context.view_layer.update()
    return o


def make(kind, size=None, at=(0, 0, 0), turn=0):
    size = tuple(max(MIN, v) for v in size or SIZES[kind])
    o = _add(NAMES[kind], _shape(kind, *size), at, turn)
    o[KIND], o[SIZE] = kind, size
    return o


def remove(o):
    mesh = o.data
    bpy.data.objects.remove(o)
    if isinstance(mesh, bpy.types.Mesh) and not mesh.users:
        bpy.data.meshes.remove(mesh)


def people_names():
    """The objects of all people, which are never a floor or a thing"""
    from . import model

    return {
        x.name
        for p in model.now.people
        for o in [bpy.data.objects.get(p.object)]
        if o
        for x in (o, *o.children_recursive)
    }


def movable(o, people=None):
    """A part of the room that may be moved by hand. people: people_names(), when the caller already has it (it is asked for many
    objects in a row, also while drawing)"""
    return (
        o.type == 'MESH'
        and not curves(o)
        and o.parent is None
        and o.library is None
        and o.name not in (people_names() if people is None else people)
    )


def draggable(o, people=None):
    """What the X, Y and Z arrows may move: anything of the room that is not part of a person, also the camera, a light, and things that
    move by themselves (then their whole path moves). Every wall, door and piece of furniture of the starter file is one. people: as for movable"""
    if (
        o is None
        or o.library is not None
        or o.parent is not None
        or o.type not in ('MESH', 'CAMERA', 'LIGHT', 'EMPTY', 'CURVE')
    ):
        return False
    if not o.visible_get() or o.name.startswith('WGT'):  # a rig's hidden handle shapes are not things
        return False
    return o.name not in (people_names() if people is None else people)


box_of = geometry.box_of


def size_of(o):
    lo, hi = box_of(o)
    return [(hi[i] - lo[i]) * o.matrix_world.col[i].to_3d().length for i in range(3)]


def stretch(o, axis, side, metres):
    """Give a thing another size along one of its axes; the opposite face stays"""
    metres = max(MIN, metres)
    lo, hi = box_of(o)
    long = o.matrix_world.col[axis].to_3d().length
    old = hi[axis] - lo[axis]
    if o.get(KIND):
        size = list(o[SIZE])
        size[axis] = metres / long
        mesh = o.data
        s = _shape(o[KIND], *size)
        new = bpy.data.meshes.new(mesh.name)
        new.from_pydata(s.verts, [], s.faces)
        for m in mesh.materials:
            new.materials.append(m)
        o.data, name = new, mesh.name
        if not mesh.users:
            bpy.data.meshes.remove(mesh)
            new.name = name
        o[SIZE] = size
        if axis < 2:
            o.location += o.matrix_world.to_3x3().col[axis] * (size[axis] - old) / 2 * side
    elif old > 1e-6:
        if o.data.users > 1:
            o.data = o.data.copy()
        by, hold = metres / long / old, lo[axis] if side > 0 else hi[axis]
        co = np.empty(len(o.data.vertices) * 3, np.float32)
        o.data.vertices.foreach_get('co', co)
        co[axis::3] = hold + (co[axis::3] - hold) * by
        o.data.vertices.foreach_set('co', co)
        o.data.update()
    bpy.context.view_layer.update()


def bottom(o, depsgraph=None):
    """Height of the lowest point of a thing: of its mesh, so that a tilted thing stands on its lowest corner (geometry.bottom)"""
    return geometry.bottom(o, depsgraph)


def under_ray(scene, depsgraph, eye, way, skip):
    """(place, object) of the first level surface a ray meets, people and skip left out"""
    start = eye.copy()
    for _ in range(80):
        hit, p, normal, _, o, _ = scene.ray_cast(depsgraph, start, way)
        if not hit:
            return None, None
        if o.name not in skip and o.visible_get():
            return (p, o) if normal.z > 0.7 else (None, o)
        start = p + way * 0.0005
    return None, None


# ---------- A whole room ----------


def make_room(scene, width, depth, height, door, window, points, floor=0.0):
    """Floor and walls around the people's way (points), turned towards the camera. A wall the camera looks through is left out.
    Returns the new objects"""
    camera = scene.camera
    turn = camera.matrix_world.to_euler('XYZ').z if camera else 0
    to_room = Matrix.Rotation(-turn, 3, 'Z')
    flat = [to_room @ p for p in points] or [Vector()]
    middle = Vector(
        (
            (min(p.x for p in flat) + max(p.x for p in flat)) / 2,
            (min(p.y for p in flat) + max(p.y for p in flat)) / 2,
            0,
        )
    )
    back = to_room.inverted()

    def place(x, y, z=0):
        return back @ (middle + Vector((x, y, 0))) + Vector((0, 0, floor + z))

    made = [make('floor', (width, depth, 0.1), place(0, 0, -0.1), turn)]
    eye = to_room @ camera.matrix_world.translation - middle if camera else Vector((0, -1e3, 0))
    holes = []
    if door:
        holes.append((-width / 2 + 0.4, -width / 2 + 1.3, 0, min(2.05, height - 0.2)))
    if window and width > 3:
        holes.append((width / 2 - 1.7, width / 2 - 0.5, min(0.9, height / 3), min(2.0, height - 0.2)))
    t = 0.1
    sides = [
        (0, depth / 2 + t / 2, width + 2 * t, 0, holes, eye.y < depth / 2),
        (-width / 2 - t / 2, 0, depth, math.pi / 2, (), eye.x > -width / 2),
        (width / 2 + t / 2, 0, depth, -math.pi / 2, (), eye.x < width / 2),
    ]
    for x, y, long, more, gaps, wanted in sides:
        if wanted:
            o = _add(
                NAMES['wall'],
                wall_mesh(long, t, height, gaps) if gaps else _shape('wall', long, t, height),
                place(x, y),
                turn + more,
            )
            if not gaps:
                o[KIND], o[SIZE] = 'wall', (long, t, height)
            made.append(o)
    return made


# ---------- What the packer cannot rebuild ----------


def outside(bundle):
    """The exporter's own list of what it cannot carry; an empty list is good"""
    folder = str(bundle.skills / 'white-model-reference-pack/scripts')
    if folder not in sys.path:
        sys.path.append(folder)
    return list(importlib.import_module('codec_bundle').runtime_codec().audit())


# ---------- Camera ----------


def new_camera(view=None):
    """A camera where the view is looking from"""
    data = bpy.data.cameras.new('相机')
    o = bpy.data.objects.new('相机', data)
    bpy.context.scene.collection.objects.link(o)
    o.matrix_world = (
        view if view is not None else Matrix.Translation((0, -5, 1.6)) @ Matrix.Rotation(math.radians(88), 4, 'X')
    )
    bpy.context.view_layer.update()
    return o


def is_moving(camera):
    return bool(curves(camera) or curves(camera.data))


def free_camera(camera):
    """Take the camera off a parent or constraint, its movement kept"""
    if not camera.parent and not camera.constraints:
        return
    scene = bpy.context.scene
    was = scene.frame_current
    here = min(max(was, scene.frame_start), scene.frame_end)  # the playhead may stand outside the shot
    where = {}
    for f in range(scene.frame_start, max(scene.frame_start, scene.frame_end) + 1):
        scene.frame_set(f)
        where[f] = camera.matrix_world.copy()
    here = here if here in where else scene.frame_start
    # everything is sampled before anything is taken away
    camera.parent = None
    while camera.constraints:
        camera.constraints.remove(camera.constraints[0])
    if camera.animation_data:
        camera.animation_data.action = None
    still = all(
        (m.translation - where[here].translation).length < 1e-4
        and m.to_quaternion().rotation_difference(where[here].to_quaternion()).angle < 1e-4
        for m in where.values()
    )
    camera.matrix_world = where[here]
    if not still:
        _camera_keys(camera, where, {})
    scene.frame_set(was)


def _camera_keys(camera, places, lenses):
    """Save the camera at {frame: world matrix} and {frame: focal length}"""
    turned = camera.rotation_mode
    if turned in ('QUATERNION', 'AXIS_ANGLE') and not any('rotation' in c.data_path for c in curves(camera)):
        camera.rotation_mode = turned = 'XYZ'
    last = None
    for f in sorted(places):
        m = places[f]
        camera.location = m.translation
        camera.keyframe_insert('location', frame=f)
        if turned == 'QUATERNION':
            q = m.to_quaternion()
            if last and last.dot(q) < 0:
                q = -q
            camera.rotation_quaternion = last = q
            camera.keyframe_insert('rotation_quaternion', frame=f)
        else:
            e = m.to_euler(turned, last) if last else m.to_euler(turned, camera.rotation_euler)
            camera.rotation_euler = last = e
            camera.keyframe_insert('rotation_euler', frame=f)
    for f in sorted(lenses):
        camera.data.lens = lenses[f]
        camera.data.keyframe_insert('lens', frame=f)
    for o in (camera, camera.data):
        for c in curves(o):
            for k in c.keyframe_points:
                if round(k.co.x) in places or round(k.co.x) in lenses:
                    k.interpolation = 'LINEAR'


def clear_camera_keys(camera):
    """Take the saved places, turns and focal lengths of the camera away (its other keys stay)"""
    for o, paths in (
        (camera, ('location', 'rotation_euler', 'rotation_quaternion', 'rotation_axis_angle')),
        (camera.data, ('lens',)),
    ):
        for c in curves(o):
            if c.data_path in paths:
                for k in reversed(list(c.keyframe_points)):
                    c.keyframe_points.remove(k, fast=True)
                c.update()


def camera_frames(camera):
    return sorted({round(k.co.x) for o in (camera, camera.data) for c in curves(o) for k in c.keyframe_points})


def move_camera(camera, before, lens_before, frame, whole):
    """The camera was moved by hand from before to where it is now. A still camera just stays there. A moving one is corrected in the whole
    shot by the same step, or (the default) at this frame only"""
    if not is_moving(camera):
        return
    scene = bpy.context.scene
    now, lens = camera.matrix_world.copy(), camera.data.lens
    frames = camera_frames(camera)
    places, lenses = {}, {}
    step, zoom = now @ before.inverted(), lens / lens_before
    for f in frames:
        scene.frame_set(f)
        w = 1 if whole or f == frame else 0  # this frame only, unless the whole shot was chosen
        m = camera.matrix_world.copy()
        if w < 1:
            place = m.translation.lerp((step @ m).translation, w)
            m = Matrix.LocRotScale(place, m.to_quaternion().slerp((step @ m).to_quaternion(), w), None)
        else:
            m = step @ m
        places[f], lenses[f] = m, camera.data.lens * zoom**w
    places[frame], lenses[frame] = now, lens
    if not curves(camera.data) and abs(zoom - 1) < 1e-6:
        lenses = {}
    if lenses and not curves(camera.data) and whole:
        lenses = {}
        camera.data.lens = lens
    _camera_keys(camera, places, lenses)
    scene.frame_set(frame)


def rays(scene, camera):
    """(focal length in picture widths, height of the picture in widths)"""
    r = scene.render
    aspect = r.resolution_y * r.pixel_aspect_y / (r.resolution_x * r.pixel_aspect_x)
    d = camera.data
    fit = d.sensor_fit if d.sensor_fit != 'AUTO' else 'HORIZONTAL' if aspect <= 1 else 'VERTICAL'
    f = (
        d.lens / d.sensor_width
        if fit == 'HORIZONTAL'
        else d.lens / (d.sensor_height if d.sensor_fit == 'VERTICAL' else d.sensor_width) * aspect
    )
    return f, aspect


def optical_center(camera, aspect):
    """Principal point in normalized picture coordinates, including Blender lens shift."""
    data = camera.data
    vertical = data.sensor_fit == 'VERTICAL' or (data.sensor_fit == 'AUTO' and aspect > 1)
    factor = aspect if vertical else 1
    return 0.5 - data.shift_x * factor, 0.5 - data.shift_y * factor / aspect


def to_picture(scene, camera, p):
    """Place in the picture, 0 to 1 from the lower left corner, or None behind the camera"""
    f, aspect = rays(scene, camera)
    q = camera.matrix_world.normalized().inverted() @ p
    if q.z > -0.05:
        return None
    cx, cy = optical_center(camera, aspect)
    if camera.data.type == 'ORTHO':
        from bpy_extras.object_utils import world_to_camera_view

        return world_to_camera_view(scene, camera, p).xy
    return Vector((cx + f * q.x / -q.z, cy + f * q.y / -q.z / aspect))


def start_lines(scene, camera, around, floor):
    """First places of the lines: two along the room and two across it, on the floor, as the camera of now sees them"""
    turn = round(camera.matrix_world.to_euler('XYZ').z / (math.pi / 2)) * math.pi / 2
    side, deep = Matrix.Rotation(turn, 3, 'Z') @ Vector((1, 0, 0)), Matrix.Rotation(turn, 3, 'Z') @ Vector((0, 1, 0))
    c = Vector((around.x, around.y, floor))
    want = [
        (c - side * 0.8 - deep * 0.6, c - side * 0.8 + deep * 1.5),
        (c + side * 0.8 - deep * 0.6, c + side * 0.8 + deep * 1.5),
        (c - side * 0.9 - deep * 0.5, c + side * 0.9 - deep * 0.5),
        (c - side * 1.2 + deep * 1.4, c + side * 1.2 + deep * 1.4),
    ]
    rest = [
        ((0.3, 0.15), (0.42, 0.45)),
        ((0.7, 0.15), (0.58, 0.45)),
        ((0.2, 0.2), (0.8, 0.2)),
        ((0.3, 0.42), (0.7, 0.42)),
    ]
    out = []
    for pair, spare in zip(want, rest):
        seen = [to_picture(scene, camera, p) for p in pair]
        ok = all(p and -0.05 < p.x < 1.05 and -0.05 < p.y < 1.05 for p in seen) and (seen[0] - seen[1]).length > 0.05
        out.append([Vector((min(0.97, max(0.03, p[0])), min(0.97, max(0.03, p[1])))) for p in (seen if ok else spare)])
    return out


def match(scene, camera, lines, feet, head, feet_at, head_at):
    """Place the camera so that the lines run along and across the room and a person's feet and head are where the dots are.
    lines: two pairs of two picture points. Returns True, or the key of a text that says what is wrong"""
    if any(math.dist(a, b) < 0.025 for a, b in lines) or math.dist(feet, head) < 0.025:
        return 'lines_short'
    f, aspect = rays(scene, camera)
    cx, cy = optical_center(camera, aspect)

    def flat(p):
        return np.array([p[0] - cx, (p[1] - cy) * aspect])

    def cross(a, b):
        return np.cross(np.r_[flat(a), 1], np.r_[flat(b), 1])

    vanish = []
    for one, two in (lines[:2], lines[2:]):
        a, b = cross(*one), cross(*two)
        vanish.append(np.cross(a / np.linalg.norm(a), b / np.linalg.norm(b)))
    far = [
        abs(v[2]) < 1e-9 or np.linalg.norm(v[:2] / v[2]) > 25 for v in vanish
    ]  # parallel in the picture: seen straight on
    if all(far):
        return 'lines_flat'
    if not any(far):
        a, b = (v[:2] / v[2] for v in vanish)
        square = -float(a @ b)
        if square <= 0.04 or square > 400:
            return 'lines_wrong'
        f = math.sqrt(square)
    ways = []
    for v, parallel in zip(vanish, far):
        if parallel:
            ways.append(None)
        else:
            p = v[:2] / v[2]
            d = np.array([p[0], p[1], -f])
            ways.append(d / np.linalg.norm(d))
    if ways[0] is None or ways[1] is None:
        known = 0 if ways[1] is None else 1
        d = ways[known]
        if abs(d[2]) < 1e-3:
            return 'lines_wrong'
        # no tilt to the side: the camera's own right is level
        up = np.array([0, -d[2], d[1]])
        ways[1 - known] = np.cross(up / np.linalg.norm(up), d)
    deep, side = ways
    up = np.cross(side, deep)
    if up[1] < 0:
        up = -up
    up = up / np.linalg.norm(up)
    deep = deep - up * (deep @ up)
    deep = deep / np.linalg.norm(deep)
    old = np.array(camera.matrix_world.to_3x3().normalized())
    best = None
    for k in range(4):
        # the world's axes as the camera sees them
        y = deep if k == 0 else -deep if k == 1 else np.cross(up, deep) if k == 2 else -np.cross(up, deep)
        to_world = np.array([np.cross(y, up), y, up])
        near = np.trace(to_world @ old.T)
        if best is None or near > best[0]:
            best = (near, to_world)
    turn = best[1]
    if np.linalg.det(turn) < 0:
        return 'lines_wrong'
    # the place: the feet and the head lie on their rays
    rows, want = [], []
    for spot, p in ((feet, feet_at), (head, head_at)):
        q = flat(spot)
        d = turn @ np.array([q[0], q[1], -f])
        d = d / np.linalg.norm(d)
        away = np.eye(3) - np.outer(d, d)
        rows.append(away)
        want.append(away @ np.array(p))
    a, b = np.vstack(rows), np.concatenate(want)
    place, _, rank, _ = np.linalg.lstsq(a, b, rcond=None)
    ahead = [(turn.T @ (np.array(p) - place))[2] < -0.3 for p in (feet_at, head_at)]
    if rank < 3 or not all(ahead):
        return 'dots_wrong'
    d = camera.data
    d.type = 'PERSP'
    fit = d.sensor_fit if d.sensor_fit != 'AUTO' else 'HORIZONTAL' if aspect <= 1 else 'VERTICAL'
    d.lens = (
        f * d.sensor_width
        if fit == 'HORIZONTAL'
        else f / aspect * (d.sensor_height if d.sensor_fit == 'VERTICAL' else d.sensor_width)
    )
    camera.matrix_world = Matrix.LocRotScale(Vector(place), Matrix(turn.tolist()).to_quaternion(), None)
    bpy.context.view_layer.update()
    return True
