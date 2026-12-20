"""picture.py's handle groups over the picture, and what they show: the gap to the floor, lines, other frames' poses, the
camera's path and the tools' marks."""

from __future__ import annotations

import bpy
from bpy_extras.view3d_utils import location_3d_to_region_2d
import gpu
from gpu_extras.batch import batch_for_shader
from mathutils import Matrix, Vector

from . import look, model, pose_tools, scene_tools
from .texts import t
from . import picture


def camera_frame(region, view):
    """(lower left, upper right) of the camera's picture on screen, or None when not looking through it"""
    scene = bpy.context.scene
    camera = scene.camera
    if camera is None or view.view_perspective != 'CAMERA':
        return None
    spots = [
        location_3d_to_region_2d(region, view, camera.matrix_world @ p) for p in camera.data.view_frame(scene=scene)
    ]
    if any(p is None for p in spots):
        return None
    return (min(p.x for p in spots), min(p.y for p in spots)), (max(p.x for p in spots), max(p.y for p in spots))


def _free_hands():
    """May anything be changed by hand now"""
    m = model.now
    return (
        look.is_simple()
        and m.progress is None
        and m.preview is None
        and m.compare is None
        and m.step == 3
        and not m.issues
    )


class _Handles:
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'WINDOW'
    bl_options = {'PERSISTENT', 'SHOW_MODAL_ALL'}

    def add(self, bone, radius, square=False):
        g = self.gizmos.new('M3DS_GT_handle')
        g.bone, g.radius, g.problem, g.square, g.held = bone, radius, False, square, None
        g.use_draw_modal = True
        self.handles.append(g)


class M3DS_GGT_handles(_Handles, bpy.types.GizmoGroup):
    bl_idname = 'M3DS_GGT_handles'
    bl_label = 'Body handles'

    @classmethod
    def poll(cls, context):
        # only the standard rig: another rig has bones with the same names that are not at the body, so circles there mislead
        return (
            _free_hands()
            and context.window_manager.m3ds_tab == 'people'
            and pose_tools.is_standard(picture.person()[1])
        )

    def setup(self, context):
        self.handles = []
        for bone, radius in picture.HANDLES.items():
            self.add(bone, radius)

    def draw_prepare(self, context):
        _, rig = picture.person()
        wrong = _gap(context) is not None
        placed = []
        for g in self.handles:
            bone = rig.pose.bones.get(g.bone) if rig else None
            at = None
            if bone:
                middle = bone.head if g.bone in picture.AT_HEAD else (bone.head + bone.tail) / 2
                if g.bone == 'master':  # under the hips: the master bone itself may lie anywhere on the floor
                    hips = rig.pose.bones['pelvis'].head
                    middle = Vector((hips.x, hips.y, bone.head.z))
                at = location_3d_to_region_2d(context.region, context.region_data, rig.matrix_world @ middle)
            g.hide = at is None
            if at is not None:
                if g.bone == 'master':
                    at = at - Vector((0, look.px(34)))  # below the feet, so that it does not cover them
                origin = at.copy()
                g.origin = None
                for i in range(8):
                    if not any((at - other).length < look.px(18) for other in placed):
                        break
                    g.origin = origin
                    at = origin + Vector((look.px(34) * (-1 if g.bone.endswith('.L') else 1), look.px(32) * i))
                placed.append(at)
                g.matrix_basis = Matrix.Translation((*at, 0))
                g.problem = g.bone.startswith('foot') and wrong


class M3DS_GGT_thing(_Handles, bpy.types.GizmoGroup):
    bl_idname = 'M3DS_GGT_thing'
    bl_label = 'Handles of a thing'

    @classmethod
    def poll(cls, context):
        from . import work

        return (
            _free_hands()
            and model.now.step == 3
            and context.window_manager.m3ds_tab == 'room'
            and work.chosen() is not None
        )

    def setup(self, context):
        self.handles = []
        self.add('thing:move', 18)
        self.add('thing:turn', 12)
        self.add('thing:scale', 12)
        for face in ('+x', '-x', '+y', '-y', '+z'):
            self.add('thing:' + face, 9, True)

    def draw_prepare(self, context):
        from . import work

        o = work.chosen()
        lo, hi = scene_tools.box_of(o)
        mid = (lo + hi) / 2
        spots = {
            'move': Vector((mid.x, mid.y, lo.z)),
            'turn': None,
            'scale': Vector((hi.x, hi.y, hi.z)),
            '+x': Vector((hi.x, mid.y, mid.z)),
            '-x': Vector((lo.x, mid.y, mid.z)),
            '+y': Vector((mid.x, hi.y, mid.z)),
            '-y': Vector((mid.x, lo.y, mid.z)),
            '+z': Vector((mid.x, mid.y, hi.z)),
        }
        for g in self.handles:
            key = g.bone[6:]
            p = spots[key] or spots['move']
            at = location_3d_to_region_2d(context.region, context.region_data, o.matrix_world @ p)
            g.hide = at is None
            if at is not None:
                if key == 'turn':
                    at = at + Vector((look.px(48), 0))
                g.matrix_basis = Matrix.Translation((*at, 0))


class M3DS_GGT_arrows(_Handles, bpy.types.GizmoGroup):
    bl_idname = 'M3DS_GGT_arrows'
    bl_label = 'X, Y and Z arrows'

    @classmethod
    def poll(cls, context):
        from . import work

        return _free_hands() and context.window_manager.m3ds_tab in ('room', 'camera') and work.picked() is not None

    def setup(self, context):
        self.handles = []
        for axis in 'xyz':
            self.add('arrow:' + axis, 8)

    def draw_prepare(self, context):
        from . import work

        o = work.picked()
        region, view = context.region, context.region_data
        centre = picture.middle_of(o) if o else None
        start = location_3d_to_region_2d(region, view, centre) if centre is not None else None
        for g in self.handles:
            g.hide = True
            if start is None:
                continue
            ahead = location_3d_to_region_2d(
                region, view, centre + Vector([0.1 if 'xyz'[i] == g.bone[-1] else 0 for i in range(3)])
            )
            if ahead is None or (ahead - start).length < 1:
                continue  # this axis points at the eye: no arrow to hold
            g.origin = start
            g.matrix_basis = Matrix.Translation((*(start + (ahead - start).normalized() * look.px(80)), 0))
            g.hide = False


class M3DS_GGT_lines(_Handles, bpy.types.GizmoGroup):
    bl_idname = 'M3DS_GGT_lines'
    bl_label = 'Lines to match the camera'

    @classmethod
    def poll(cls, context):
        return _free_hands() and model.now.lines is not None and context.region_data.view_perspective == 'CAMERA'

    def setup(self, context):
        self.handles = []
        for i in range(4):
            for end in (0, 1):
                self.add(f'line:end:{i}:{end}', 9, True)
        for i in (0, 1):
            self.add(f'line:dot:{i}', 12)

    def draw_prepare(self, context):
        frame, held = camera_frame(context.region, context.region_data), model.now.lines
        for g in self.handles:
            g.hide = frame is None or held is None
            if not g.hide:
                _, kind, i, *end = g.bone.split(':')
                p = held['dots'][int(i)] if kind == 'dot' else held['lines'][int(i)][int(end[0])]
                g.matrix_basis = Matrix.Translation((*_on_frame(frame, p), 0))


def _on_frame(frame, p):
    (x0, y0), (x1, y1) = frame
    return Vector((x0 + (x1 - x0) * p.x, y0 + (y1 - y0) * p.y))


_changes = [0]  # depsgraph updates seen: what is drawn from the scene is worked out again only after one
_gap_seen = [None, None]


@bpy.app.handlers.persistent
def _changed(*_):
    _changes[0] += 1


def _gap(context):
    """(height in metres, point on the body, point on the floor) when the open card is about the floor and this is one of its frames.
    Measured once per frame and change of the scene: the handles and the drawing of the view both ask on every redraw"""
    m = model.now
    card = m.open_card if m.showing_cards and m.progress is None and not m.preview else None
    key = (_changes[0], context.scene.frame_current, id(card), m.asked, len(m.people))
    if _gap_seen[0] != key:
        _gap_seen[:] = [key, _measure_gap(context, card)]
    return _gap_seen[1]


def _measure_gap(context, card):
    root, rig = picture.person()
    if not (card and rig and card.id in ('contact', 'floating') and context.scene.frame_current in card.frames):
        return None
    depsgraph = context.evaluated_depsgraph_get()
    low = pose_tools._low(pose_tools.body_meshes(root), depsgraph)
    if low is None:
        return None
    z = pose_tools.surface(context.scene, depsgraph, low, {o.name for o in root.children_recursive}, 2)
    return None if z is None else (low.z - z, low, Vector((low.x, low.y, z)))


def _draw_lines(region, view):
    frame, held = camera_frame(region, view), model.now.lines
    if not (frame and held):
        return
    for i, (p, q) in enumerate(held['lines']):
        a, b = _on_frame(frame, p), _on_frame(frame, q)
        picture._line(
            [a, b],
            (1, 0.15, 0.15, 1) if i == model.now.invalid_line else (0.95, 0.7, 0.25, 1) if i < 2 else (0.45, 0.8, 1, 1),
            look.px(3),
        )
        _tag(a.lerp(b, 0.5), t('line_deep' if i < 2 else 'line_side'))
    for p, key in zip(held['dots'], ('dot_feet', 'dot_head')):
        _tag(_on_frame(frame, p) + Vector((look.px(16), -look.px(8))), t(key))


def _tag(at, text):
    picture._text(at.x, at.y, text, 13, (1, 1, 1, 1), (0.1, 0.105, 0.11, 0.8))


def sample_neighbors():
    """Evaluate just the selected part, outside the draw callback. Always restore the playhead."""
    from . import flow

    m, wm = model.now, bpy.context.window_manager
    root, rig = picture.person()
    if not pose_tools.is_standard(rig) or look.main_window() is None or look.main_window().screen.is_animation_playing:
        return
    scene = bpy.context.scene
    now, part = scene.frame_current, wm.studio_handle
    key = root.name, now, part
    if m.neighbors and m.neighbors[0] == key:
        return
    names = {ik: (upper, lower) for upper, lower, ik in pose_tools.CHAINS}
    names.update(head=('头',), master=('躯干', '骨盆'), pelvis=('骨盆',))
    pieces = [o for o in pose_tools.body_meshes(root) if o.name.rsplit('_', 1)[-1] in names.get(part, ())]
    frames = pose_tools.pose_frames(rig)
    result = []
    try:
        for f in (max((x for x in frames if x < now), default=None), min((x for x in frames if x > now), default=None)):
            result.append([])
            if f is None:
                continue
            scene.frame_set(f)
            deps = bpy.context.evaluated_depsgraph_get()
            for o in pieces:
                points = pose_tools._points(o, deps)
                result[-1].append([Vector(p) for p in points[:: max(1, len(points) // 256)]])
    finally:
        scene.frame_set(now)
    m.neighbors = key, result
    flow.redraw()


def _draw_ghosts(region, view):
    """The saved poses before (dashed) and after this frame"""
    from mathutils.geometry import convex_hull_2d

    root, rig = picture.person()
    if not pose_tools.is_standard(rig):
        return
    sampled = model.now.neighbors
    key = root.name, bpy.context.scene.frame_current, bpy.context.window_manager.studio_handle
    if sampled and sampled[0] == key and any(sampled[1]):
        for pieces, color in zip(sampled[1], ((1, 0.75, 0.35), (0.4, 0.9, 0.75))):
            for points in pieces:
                projected = [q for p in points if (q := location_3d_to_region_2d(region, view, p)) is not None]
                if len(projected) < 3:
                    continue
                hull = [projected[i] for i in convex_hull_2d(projected)]
                if len(hull) >= 3:
                    picture._fill(hull, (*color, 0.16))
                    picture._line(hull, (*color, 0.85), look.px(1.5), closed=True)
        return
    for colour, dashed, sticks in _ghost_sticks(rig, key):
        handle = bpy.context.window_manager.studio_handle
        indices = {ik: [3 + i * 2, 4 + i * 2] for i, (_, _, ik) in enumerate(pose_tools.CHAINS)}
        for index, (p, q) in enumerate(sticks):
            if handle in indices and index not in indices[handle]:
                continue
            a, b = location_3d_to_region_2d(region, view, p), location_3d_to_region_2d(region, view, q)
            if a and b:
                n = max(1, round((a - b).length / look.px(12))) if dashed else 1
                for k in range(n):
                    picture._line(
                        [a.lerp(b, k / n), a.lerp(b, (k + (0.55 if dashed else 1)) / n)], colour, look.px(2.5)
                    )


_ghosts = [None, ()]


def _ghost_sticks(rig, key):
    """The sticks of the saved poses before and after this frame: worked out once per frame and change of the scene, not on every redraw"""
    key = (key, rig.name, _changes[0])
    if _ghosts[0] != key:
        now, frames = bpy.context.scene.frame_current, pose_tools.pose_frames(rig)
        out = []
        for f, colour, dashed in (
            (max((f for f in frames if f < now), default=None), (1, 0.75, 0.35, 0.9), True),
            (min((f for f in frames if f > now), default=None), (0.4, 0.9, 0.75, 0.9), False),
        ):
            out.append((colour, dashed, list(pose_tools.sticks(rig, f)) if f is not None else []))
        _ghosts[:] = [key, out]
    return _ghosts[1]


CAMERA_COLOUR = (*look.ACCENT, 1)


def camera_path(camera, scene):
    """Where the camera is on each frame, from its own keys (a camera without keys stands still)"""
    from .people import curves

    loc = {c.array_index: c for c in curves(camera) if c.data_path == 'location'}
    if not loc:
        return []
    parent = camera.parent.matrix_world if camera.parent else Matrix()
    step = max(1, (scene.frame_end - scene.frame_start) // 120)
    return [
        parent @ Vector([loc[i].evaluate(f) if i in loc else camera.location[i] for i in range(3)])
        for f in range(scene.frame_start, scene.frame_end + 1, step)
    ]


def _draw_camera(region, view):
    """In Free view: the camera as a pyramid pointing where it looks, its path through the shot, and an arrow at the edge
    when it is out of sight. Blender's own camera drawing is switched off with the other extras, so that the view stays clean"""
    scene = bpy.context.scene
    camera = scene.camera
    if not camera or view.view_perspective == 'CAMERA':
        return
    path = [location_3d_to_region_2d(region, view, p) for p in camera_path(camera, scene)]
    path = [p for p in path if p]
    for a, b in zip(path[::2], path[1::2]):  # dashed: where it goes during the shot
        picture._line([a, b], (*CAMERA_COLOUR[:3], 0.6), look.px(2))
    m = camera.matrix_world.normalized()
    size = max(0.4, (m.translation - view.view_location).length * 0.08)
    corners = [m @ (c * size / max(0.001, abs(c.z))) for c in camera.data.view_frame(scene=scene)]
    apex = location_3d_to_region_2d(region, view, m.translation)
    ends = [location_3d_to_region_2d(region, view, c) for c in corners]
    w, h = region.width, region.height
    if apex and all(ends) and 0 <= apex.x <= w and 0 <= apex.y <= h:
        for e in ends:
            picture._line([apex, e], CAMERA_COLOUR, look.px(2.5))
        picture._line(ends, CAMERA_COLOUR, look.px(2.5), closed=True)
        top = location_3d_to_region_2d(
            region, view, (corners[0] + corners[3]) / 2 + m.to_3x3() @ Vector((0, size * 0.45, 0))
        )
        if top:  # the triangle marks the top of the picture
            picture._fill([ends[0], ends[3], top], (*CAMERA_COLOUR[:3], 0.85))
        _tag(apex + Vector((look.px(14), look.px(8))), t('camera_here'))
        return
    # out of sight: an arrow on the edge of the view, towards the camera
    centre = Vector((w / 2, h / 2))
    target = (
        apex
        if apex
        else centre
        + (centre - location_3d_to_region_2d(region, view, 2 * view.view_location - m.translation, default=centre))
    )
    d = target - centre
    if d.length < 1:
        return
    d.normalize()
    k = min((w / 2 - look.px(40)) / max(abs(d.x), 1e-6), (h / 2 - look.px(40)) / max(abs(d.y), 1e-6))
    tip = centre + d * k
    side = Vector((-d.y, d.x)) * look.px(12)
    picture._fill([tip, tip - d * look.px(26) + side, tip - d * look.px(26) - side], CAMERA_COLOUR)
    label = tip - d * look.px(34)
    _tag(
        Vector(
            (
                min(max(label.x - look.px(60), look.px(8)), w - look.px(170)),
                min(max(label.y - look.px(12), look.px(60)), h - look.px(40)),
            )
        ),
        t('camera_way'),
    )


def _draw_tools(region, view, m, wm):
    frame = camera_frame(region, view) if view.view_perspective == 'CAMERA' else None
    if frame and m.wipe and bpy.context.scene.frame_current == m.wipe_frame and m.wipe_image:
        (x, y), (u, v) = frame
        ratio = wm.studio_wipe
        d = x + (u - x) * ratio
        shader = gpu.shader.from_builtin('IMAGE')
        shader.bind()
        shader.uniform_sampler('image', gpu.texture.from_image(m.wipe_image))
        batch_for_shader(
            shader,
            'TRI_FAN',
            {'pos': [(x, y), (d, y), (d, v), (x, v)], 'texCoord': [(0, 0), (ratio, 0), (ratio, 1), (0, 1)]},
        ).draw(shader)
        picture._line([(d, y), (d, v)], (0.95, 0.95, 1, 1), 2)
    if frame and m.drawer == 'framing' and wm.m3ds_advanced:  # the points are drawn while their drawer is on screen
        for p, q in m.landmarks:
            a = location_3d_to_region_2d(region, view, Vector(p))
            b = _on_frame(frame, Vector(q))
            if a is not None:
                picture._line([a, b], (1, 0.65, 0.2, 1), 2)
                picture._line(picture._circle(*b, 6), (0.2, 0.95, 1, 1), 2, True)
    trail = m.trail
    if trail and not m.preview:
        points = [location_3d_to_region_2d(region, view, p) for _, p, _ in trail]
        for i, (p, q) in enumerate(zip(points, points[1:])):
            if p and q:
                picture._line([p, q], (0.2, 0.91, 1, 0.9), look.px(2))
        for p, row in zip(points[:: max(1, len(points) - 1)], trail[:: max(1, len(points) - 1)]):
            if p:
                _tag(p, str(row[0]))
    if m.placing == 'thing':
        o = bpy.data.objects.get(m.footprint)
        if o:
            lo, hi = scene_tools.box_of(o)
            pts = [
                location_3d_to_region_2d(region, view, o.matrix_world @ Vector((x, y, lo.z)))
                for x, y in [(lo.x, lo.y), (hi.x, lo.y), (hi.x, hi.y), (lo.x, hi.y)]
            ]
            if all(pts):
                picture._line(pts, (0.35, 1, 0.7, 1), 2, True)
                _tag(pts[0], m.placing_on)
