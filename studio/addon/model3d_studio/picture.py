"""What is drawn over the 3D view and the timeline: body handles, hints, the height above the floor, problem frames."""
from __future__ import annotations

import math
import time
import traceback

import blf
import bpy
from bpy_extras.view3d_utils import location_3d_to_region_2d, region_2d_to_origin_3d, region_2d_to_vector_3d
import gpu
from bpy.props import BoolProperty
from gpu_extras.batch import batch_for_shader
from mathutils import Matrix, Vector
from mathutils.geometry import intersect_line_plane

from . import look, model, pose_tools, scene_tools
from . import cards
from .texts import pick, t

# the seven handles (hands and feet in pairs): bone of the standard rig -> radius in px at 100%
HANDLES = {'master': 20, 'pelvis': 16, 'chest': 14, 'head': 14, 'hand_ik.L': 14, 'hand_ik.R': 14, 'foot_ik.L': 14, 'foot_ik.R': 14}
AT_HEAD = ('master', 'hand_ik.L', 'hand_ik.R', 'foot_ik.L', 'foot_ik.R')
_handlers = []


def _fill(points, colour):
    shader = gpu.shader.from_builtin('UNIFORM_COLOR')
    shader.uniform_float('color', colour)
    batch_for_shader(shader, 'TRI_FAN', {'pos': [(*p, 0) for p in points]}).draw(shader)


def _line(points, colour, width, closed=False):
    shader = gpu.shader.from_builtin('POLYLINE_UNIFORM_COLOR')
    shader.uniform_float('viewportSize', gpu.state.viewport_get()[2:])
    shader.uniform_float('lineWidth', width)
    shader.uniform_float('color', colour)
    pts = [(*p, 0) for p in points]
    batch_for_shader(shader, 'LINE_STRIP', {'pos': pts + pts[:1] if closed else pts}).draw(shader)


def _circle(x, y, r, n=40):
    return [(x + r * math.cos(i * math.tau / n), y + r * math.sin(i * math.tau / n)) for i in range(n)]


def _text(x, y, text, size, colour, back):
    """Text on a dark plate; x, y is the lower left corner of the plate"""
    blf.size(0, look.px(size))
    w, _ = blf.dimensions(0, text)
    pad = look.px(10)
    h = look.px(size) + pad * 1.6
    gpu.state.blend_set('ALPHA')
    _fill([(x, y), (x + w + 2 * pad, y), (x + w + 2 * pad, y + h), (x, y + h)], back)
    blf.position(0, x + pad, y + pad, 0)
    blf.color(0, *colour)
    blf.draw(0, text)


def _width(text, size):
    blf.size(0, look.px(size))
    return blf.dimensions(0, text)[0]


def _label(x, y, text, size, colour, back=(.07, .075, .08, .82), pad=4):
    """Small text on a plate; x, y is the lower left corner; gives the width of the plate"""
    blf.size(0, look.px(size))
    w, _ = blf.dimensions(0, text)
    p = look.px(pad)
    h = look.px(size) + 2 * p
    _fill([(x, y), (x + w + 2 * p, y), (x + w + 2 * p, y + h), (x, y + h)], back)
    blf.position(0, x + p, y + p, 0)
    blf.color(0, *colour)
    blf.draw(0, text)
    return w + 2 * p


def _tris(points, colour):
    """Many small shapes in one go; points are triangles, three after three"""
    if points:
        shader = gpu.shader.from_builtin('UNIFORM_COLOR')
        shader.uniform_float('color', colour)
        batch_for_shader(shader, 'TRIS', {'pos': [(*p, 0) for p in points]}).draw(shader)


def _segments(points, colour, width):
    """Many lines in one go; points are the two ends of each line, one after the other"""
    if points:
        shader = gpu.shader.from_builtin('POLYLINE_UNIFORM_COLOR')
        shader.uniform_float('viewportSize', gpu.state.viewport_get()[2:])
        shader.uniform_float('lineWidth', width)
        shader.uniform_float('color', colour)
        batch_for_shader(shader, 'LINES', {'pos': [(*p, 0) for p in points]}).draw(shader)


def _rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y0), (x1, y1), (x0, y1)]


def _sign(shape, x, y, r):
    """Triangles of a small sign. Each kind of problem has its own shape as well as its own colour, so colour is never the only difference"""
    if shape == 'bar':
        return _rect(x - r * 1.3, y - r * .45, x + r * 1.3, y + r * .45)
    if shape == 'triangle':
        return [(x - r, y - r * .8), (x + r, y - r * .8), (x, y + r)]
    if shape == 'disc':
        ring = _circle(x, y, r, 10)
        return [q for i in range(10) for q in ((x, y), ring[i], ring[(i + 1) % 10])]
    if shape == 'cross':
        return _rect(x - r, y - r * .3, x + r, y + r * .3) + _rect(x - r * .3, y - r, x + r * .3, y + r)
    return _rect(x - r * .8, y - r * .8, x + r * .8, y + r * .8)


# what kind of problem a card is about: (shape, colour); the timeline draws them in the problem row and beside the title of the open one
SIGNS = {'floor': ('bar', (.96, .4, .32, 1)), 'motion': ('triangle', (.99, .62, .2, 1)), 'camera': ('disc', (.45, .7, 1, 1)),
         'clip': ('cross', (.78, .58, 1, 1)), 'other': ('box', (.75, .78, .8, 1))}
FLOOR = ('contact', 'no_ground', 'floating', 'floating_severe', 'floating_static_offset', 'floating_unverifiable', 'foot_slide', 'object_floating')
CROP = ('footage_cropped', 'footage_stretched', 'logo_crop_scale', 'logo_crop_camera', 'declared_vs_pixel', 'shift_without_logo_crop',
        'letterbox', 'letterbox_uncertain', 'letterbox_mismatch')


def kind_of(card):
    """floor, motion, camera, clip or other"""
    if card.fix == 'smooth_camera' or card.id.startswith('camera'):
        return 'camera'
    if card.fix == 'smooth' or card.id in ('scale_jump', 'mid_clip_visibility'):
        return 'motion'
    if card.id in ('penetration', 'penetration_implausible', 'joint_gap'):
        return 'clip'
    return 'floor' if card.id in FLOOR or card.fix in ('feet_on_floor', 'pin_foot', 'add_floor', 'object_down') else 'other'


def runs_of(frames):
    """[[first, last]] of the frames that follow each other"""
    runs = []
    for f in sorted(set(frames)):
        if runs and f == runs[-1][1] + 1:
            runs[-1][1] = f
        else:
            runs.append([f, f])
    return runs


def rig_of(root):
    return next((o for o in root.children_recursive if o.type == 'ARMATURE'), None) if root else None


def person():
    """(root object, its armature) of the person being worked on"""
    m = model.now
    card = m.open_card if m.showing_cards else None
    name = card.who if card and card.who else m.people[min(m.asked, len(m.people) - 1)].object if m.people else None
    root = bpy.data.objects.get(name) if name else None
    return root, rig_of(root)


class M3DS_GT_handle(bpy.types.Gizmo):
    """A handle that grows under the mouse: round ones move a person or thing, square ones pull a face or the end of a line"""
    bl_idname = 'M3DS_GT_handle'
    __slots__ = ('bone', 'radius', 'problem', 'square', 'held', 'origin')

    def _place(self):
        return self.matrix_basis.translation.xy, look.px(self.radius) * (1.3 if self.is_highlight else 1)

    def _arrow(self):
        """(start, tip, colour) of an X, Y or Z arrow on screen"""
        (x, y), _ = self._place()
        return Vector(self.origin), Vector((x, y)), AXIS_COLOURS[self.bone[-1]]

    def draw(self, context):
        if self.bone.startswith('arrow:'):
            start, tip, colour = self._arrow()
            gpu.state.blend_set('ALPHA')
            hot = self.is_highlight or self.held
            way = (tip - start).normalized()
            side = Vector((-way.y, way.x)) * look.px(7 if hot else 6)
            back = tip - way * look.px(16 if hot else 14)
            _line([start, back], (*colour, 1), look.px(4 if hot else 3))
            _fill([tip, back + side, back - side], (*colour, 1))
            _text(tip.x + way.x * look.px(8) - look.px(4), tip.y + way.y * look.px(8) - look.px(6), self.bone[-1].upper(), 13, (1, 1, 1, 1), (*[c * .5 for c in colour], .9))
            gpu.state.blend_set('NONE')
            return
        (x, y), r = self._place()
        gpu.state.blend_set('ALPHA')
        wm = context.window_manager
        if self.bone in HANDLES:
            if getattr(self,'origin',None) is not None:
                _line([self.origin, (x,y)], (.9,.95,1,.85), look.px(2))
            if self.is_highlight or self.held:
                from .editing import handle_name
                label = handle_name(self.bone) + ' · ' + t('reach_' + wm.m3ds_reach)
                _text(max(4,min(context.region.width-look.px(205), x+look.px(20))), y+look.px(14),label,14,(1,1,1,1),(.03,.08,.16,.9))
        points = [(x - r, y - r), (x + r, y - r), (x + r, y + r), (x - r, y + r)] if self.square else _circle(x, y, r)
        _fill(points, (.02, .025, .03, .55))
        active = self.bone == wm.studio_handle
        _line(points, (*(look.BAD if self.problem else look.ACCENT if active else look.RING), 1 if active or self.is_highlight else .76), look.px(4 if self.is_highlight else 3), closed=True)
        if self.problem:                              # a cross in a red circle and a dot in a yellow one: the ring colour is never the only sign
            k = r * .45
            _segments([(x - k, y - k), (x + k, y + k), (x - k, y + k), (x + k, y - k)], (*look.BAD, 1), look.px(3))
        elif active:
            _fill(_circle(x, y, r * .3, 16), (*look.ACCENT, 1))
        gpu.state.blend_set('NONE')

    def test_select(self, context, location):
        if self.bone.startswith('arrow:'):          # the whole arrow, as in Blender
            start, tip, _ = self._arrow()
            p, d = Vector(location), tip - start
            k = max(0, min(1, (p - start).dot(d) / max(d.length_squared, 1e-6)))
            return 0 if (start + d * k - p).length <= look.px(8) and k > .15 else -1
        (x, y), r = self._place()
        return 0 if math.hypot(location[0] - x, location[1] - y) <= r + look.px(4) else -1

    def _start(self, context, xy, event=None):
        region, view = context.region, context.region_data
        if self.bone.startswith('arrow:'):
            from . import work
            o = work.picked()
            return AxisDrag(o, self.bone[-1], region, view, xy) if o else None
        if self.bone.startswith('line'):
            return LineDrag(self.bone, region, view, xy)
        if self.bone.startswith('thing'):
            return ThingDrag(self.bone[6:], region, view, xy)
        root, rig = person()
        context.window_manager.studio_handle = self.bone
        # how the part moves is told by the keys held as the drag starts (no row of buttons): Ctrl turns, Alt up/down, both depth
        ctrl, alt = bool(event and event.ctrl), bool(event and event.alt)
        how = 'depth' if ctrl and alt else 'turn' if ctrl else 'height' if alt else 'move'
        return PoseDrag(rig, self.bone, how, region, view, xy) if pose_tools.is_standard(rig) else None

    def invoke(self, context, event):
        if context.screen.is_animation_playing:
            bpy.ops.screen.animation_cancel(restore_frame=False)
        self.held = self._start(context, (event.mouse_region_x, event.mouse_region_y), event)
        if self.held is None:
            model.now.said = ('cannot_pose', {})
            return {'FINISHED'}
        model.now.holding, model.now.said = True, None
        return {'RUNNING_MODAL'}

    def modal(self, context, event, tweak):
        self.held.move((event.mouse_region_x, event.mouse_region_y), 'PRECISE' in tweak)
        for area in context.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()
        return {'RUNNING_MODAL'}

    def exit(self, context, cancel):
        held, self.held, model.now.holding = getattr(self, 'held', None), None, False
        if held:
            if cancel:
                held.cancel()
            else:
                held.done()


class PoseDrag(pose_tools.Drag):
    def done(self):
        from . import work
        if max((abs(x - y) for k, v in pose_tools.values(self.rig).items() for x, y in zip(v, self.before.get(k, v))), default=0) < 1e-6:
            return                       # not moved (or nothing to compare): no step for Ctrl+Z
        frame = bpy.context.scene.frame_current
        from . import editing, guard
        if guard.conflict(frame,frame) or not editing.keep_pins(self.rig,self.before):
            self.cancel()
            return work.tell('protected_motion')
        pose_tools.commit(self.rig, frame, self.before, bpy.context.window_manager.m3ds_reach)
        work.step('Move ' + self.bone)
        work.tell('pose_saved', n=frame)


class ThingDrag:
    """A thing of the room: put somewhere else, or one face pulled"""

    def __init__(self, what, region, view, xy):
        from . import work
        self.what, self.region, self.view, self.xy = what, region, view, Vector(xy)
        self.o = work.chosen()
        self.before, self.turn, self.scale = self.o.matrix_world.copy(), self.o.rotation_euler.z, self.o.scale.copy()
        self.size = scene_tools.size_of(self.o)
        self.foot = scene_tools.bottom(self.o)
        self.centre = self._centre()
        self.start = self._floor(xy, self.foot)
        if what[0] in '+-':
            self.axis, self.side = 'xyz'.index(what[1]), 1 if what[0] == '+' else -1
            self.way = self.before.col[self.axis].to_3d().normalized() * self.side
            self.grip = self._along(xy)
        self.moved = False

    def _centre(self):
        lo, hi = scene_tools.box_of(self.o)
        return self.o.matrix_world @ Vector(((lo.x + hi.x) / 2, (lo.y + hi.y) / 2, lo.z))

    def _ray(self, xy):
        return region_2d_to_origin_3d(self.region, self.view, xy), region_2d_to_vector_3d(self.region, self.view, xy)

    def _floor(self, xy, z):
        eye, way = self._ray(xy)
        p = intersect_line_plane(eye, eye + way, Vector((0, 0, z)), Vector((0, 0, 1)))
        return p if p is not None and (p - eye).dot(way) > 0 and (p - eye).length < 100 else None

    def _along(self, xy):
        """How far along the face's direction the mouse is"""
        eye, way = self._ray(xy)
        n = way.cross(self.way).cross(way)
        return (eye - self.centre).dot(n) / self.way.dot(n) if abs(self.way.dot(n)) > 1e-4 else 0

    def move(self, xy, fine=False):
        o = self.o
        self.moved = True
        if self.what == 'turn':
            deg = math.degrees((xy[0] - self.xy.x) * .01)
            deg = deg if fine else round(deg / 5) * 5
            o.rotation_euler.z = self.turn + math.radians(deg)
        elif self.what == 'scale':
            # bigger to the right, smaller to the left; it keeps standing where it stood
            f = 2 ** ((xy[0] - self.xy.x) * .005)
            f = f if fine else max(.05, round(f * 20) / 20)
            o.scale = self.scale * f
            bpy.context.view_layer.update()
            o.location += self.centre - self._centre()
        elif self.what == 'move':
            # it stands on the level surface under the mouse, so that nothing hangs in the air
            eye, way = self._ray(xy)
            lies = o.get(scene_tools.KIND) in scene_tools.FLAT
            now = None if lies else scene_tools.under_ray(bpy.context.scene, bpy.context.evaluated_depsgraph_get(), eye, way, {o.name} | scene_tools.people_names())[0]
            now = now or self._floor(xy, self.foot)
            if now is None or self.start is None:
                return
            by = now - self.start
            if not fine:
                by = Vector((round(by.x / .05) * .05, round(by.y / .05) * .05, by.z))
            o.matrix_world = Matrix.Translation(by) @ self.before
        else:
            size = self.size[self.axis] + self._along(xy) - self.grip
            size = size if fine else round(size / scene_tools.GRID) * scene_tools.GRID
            scene_tools.stretch(o, self.axis, self.side, size)
        bpy.context.view_layer.update()

    def cancel(self):
        if self.what[0] in '+-':
            scene_tools.stretch(self.o, self.axis, self.side, self.size[self.axis])
        self.o.matrix_world = self.before

    def done(self):
        from . import work
        if self.moved:
            work.step('Change thing')


AXIS_COLOURS = {'x': (.93, .25, .32), 'y': (.48, .8, .16), 'z': (.2, .52, .96)}     # Blender's own colours for X, Y and Z


def middle_of(o):
    """The middle of a thing in the room, where its arrows start"""
    if o.type == 'MESH':
        lo, hi = scene_tools.box_of(o)
        return o.matrix_world @ ((lo + hi) / 2)
    return o.matrix_world.translation.copy()


class AxisDrag:
    """Blender's X, Y and Z arrows: the thing slides along one axis of the room. A thing that moves by itself (the camera, a bag) has its
    whole path moved ("Whole shot", the default), or only this frame and the ones next to it ("Near frames")"""

    def __init__(self, o, axis, region, view, xy):
        self.o, self.index, self.region, self.view = o, 'xyz'.index(axis), region, view
        self.way = Vector([1.0 if i == self.index else 0.0 for i in range(3)])
        self.centre = middle_of(o)
        self.grip = self._along(xy)
        self.by, self.moved = 0.0, False
        scene = bpy.context.scene
        self.frame = scene.frame_current
        self.whole = bpy.context.window_manager.m3ds_span == 'whole'
        self.keyed = [c for c in scene_tools.curves(o) if c.data_path == 'location' and c.array_index == self.index]
        # how the keys were: every move is worked out from them again, so that cancelling (and dragging back) is exact
        self.snap = [[(k.co.x, k.co.y, k.handle_left.x, k.handle_left.y, k.handle_right.x, k.handle_right.y) for k in c.keyframe_points] for c in self.keyed]
        self.base = o.location[self.index]
        self.added = []
        self.shown_at = 0.0             # when the frame was last worked out again (at most 30 times a second while dragging)

    def _along(self, xy):
        eye, way = region_2d_to_origin_3d(self.region, self.view, xy), region_2d_to_vector_3d(self.region, self.view, xy)
        n = way.cross(self.way).cross(way)
        return (eye - self.centre).dot(n) / self.way.dot(n) if abs(self.way.dot(n)) > 1e-4 else 0.0

    def _restore(self):
        for c in self.added:                              # the key put in at this frame
            for k in list(c.keyframe_points):
                if abs(k.co.x - self.frame) < 1e-6:
                    c.keyframe_points.remove(k)
                    break
        self.added = []
        for c, keys in zip(self.keyed, self.snap):
            for k, (x, y, lx, ly, rx, ry) in zip(c.keyframe_points, keys):
                k.co.x, k.co.y, k.handle_left.x, k.handle_left.y, k.handle_right.x, k.handle_right.y = x, y, lx, ly, rx, ry

    def _shift(self, metres):
        """The thing is `metres` from where it was: its whole path moved, or (Near frames) only this frame, the keys within 12 frames of it by less and less"""
        if not self.keyed:
            self.o.location[self.index] = self.base + metres
        else:
            self._restore()
            for c, keys in zip(self.keyed, self.snap):
                here = c.evaluate(self.frame)
                has = False
                for k in c.keyframe_points:
                    w = 1.0 if self.whole or abs(k.co.x - self.frame) < 1e-6 else 0.0      # this frame only, unless Whole shot
                    has = has or abs(k.co.x - self.frame) < 1e-6
                    k.co.y += metres * w
                    k.handle_left.y += metres * w
                    k.handle_right.y += metres * w
                if not self.whole and not has and metres:
                    c.keyframe_points.insert(self.frame, here + metres, options={'FAST'})
                    self.added.append(c)
                c.update()
        self._show(force=metres == 0.0)

    def _show(self, force=False):
        """A moved path shows at once; a thing without keys has moved already. Worked out again at most 30 times a second while the
        mouse moves, and always when the drag ends"""
        if not self.keyed:
            return
        if force or time.monotonic() - self.shown_at > 1 / 30:
            self.shown_at = time.monotonic()
            scene = bpy.context.scene
            scene.frame_set(scene.frame_current)

    def move(self, xy, fine=False):
        by = self._along(xy) - self.grip
        by = by if fine else round(by / scene_tools.GRID) * scene_tools.GRID
        if by != self.by:
            self._shift(by)
            self.by, self.moved = by, True

    def cancel(self):
        self._shift(0.0)
        self.by = 0.0

    def done(self):
        from . import guard, work
        self._show(force=True)                        # the last move may not be shown yet
        if not (self.moved and self.by):
            return
        # keys that moved: never on a protected pose, and (Near frames) never across a cut
        if self.keyed:
            frames = [k.co.x for c in self.keyed for k in c.keyframe_points] + [self.frame]
            first, last = (min(frames), max(frames)) if self.whole else (self.frame, self.frame)
            if guard.conflict(int(first), int(last), cross=not self.whole):
                self.cancel()
                return work.tell('protected_motion')
        work.step('Move ' + self.o.name + ' along ' + 'XYZ'[self.index])


class LineDrag:
    """The end of a line, or a dot, that the camera is matched with"""

    def __init__(self, what, region, view, xy):
        _, kind, i, *end = what.split(':')
        held = model.now.lines
        self.list, self.i = (held['dots'], int(i)) if kind == 'dot' else (held['lines'][int(i)], int(end[0]))
        self.was, self.region, self.view, self.xy = self.list[self.i].copy(), region, view, Vector(xy)

    def move(self, xy, fine=False):
        frame = camera_frame(self.region, self.view)
        if frame:
            (x0, y0), (x1, y1) = frame
            by = (Vector(xy) - self.xy) * (.2 if fine else 1)
            p = self.was + Vector((by.x / (x1 - x0), by.y / (y1 - y0)))
            self.list[self.i] = Vector((min(1, max(0, p.x)), min(1, max(0, p.y))))

    def cancel(self):
        self.list[self.i] = self.was

    def done(self):
        pass


def camera_frame(region, view):
    """(lower left, upper right) of the camera's picture on screen, or None when not looking through it"""
    scene = bpy.context.scene
    camera = scene.camera
    if camera is None or view.view_perspective != 'CAMERA':
        return None
    spots = [location_3d_to_region_2d(region, view, camera.matrix_world @ p) for p in camera.data.view_frame(scene=scene)]
    if any(p is None for p in spots):
        return None
    return (min(p.x for p in spots), min(p.y for p in spots)), (max(p.x for p in spots), max(p.y for p in spots))


def _free_hands():
    """May anything be changed by hand now"""
    m = model.now
    return look.is_simple() and m.progress is None and m.preview is None and m.compare is None and m.step == 3 and not m.issues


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
        return _free_hands() and context.window_manager.m3ds_tab == 'people' and pose_tools.is_standard(person()[1])

    def setup(self, context):
        self.handles = []
        for bone, radius in HANDLES.items():
            self.add(bone, radius)

    def draw_prepare(self, context):
        _, rig = person()
        wrong = _gap(context) is not None
        placed = []
        for g in self.handles:
            bone = rig.pose.bones.get(g.bone) if rig else None
            at = None
            if bone:
                middle = bone.head if g.bone in AT_HEAD else (bone.head + bone.tail) / 2
                at = location_3d_to_region_2d(context.region, context.region_data, rig.matrix_world @ middle)
            g.hide = at is None
            if at is not None:
                if g.bone == 'master':
                    at = at - Vector((0, look.px(34)))     # below the feet, so that it does not cover them
                origin = at.copy()
                g.origin = None
                for i in range(8):
                    if not any((at-other).length < look.px(18) for other in placed):
                        break
                    g.origin = origin
                    at = origin + Vector((look.px(34)*(-1 if g.bone.endswith('.L') else 1),look.px(32)*i))
                placed.append(at)
                g.matrix_basis = Matrix.Translation((*at, 0))
                g.problem = g.bone.startswith('foot') and wrong


class M3DS_GGT_thing(_Handles, bpy.types.GizmoGroup):
    bl_idname = 'M3DS_GGT_thing'
    bl_label = 'Handles of a thing'

    @classmethod
    def poll(cls, context):
        from . import work
        return _free_hands() and model.now.step == 3 and context.window_manager.m3ds_tab == 'room' and work.chosen() is not None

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
        spots = {'move': Vector((mid.x, mid.y, lo.z)), 'turn': None, 'scale': Vector((hi.x, hi.y, hi.z)), '+x': Vector((hi.x, mid.y, mid.z)), '-x': Vector((lo.x, mid.y, mid.z)), '+y': Vector((mid.x, hi.y, mid.z)),
                 '-y': Vector((mid.x, lo.y, mid.z)), '+z': Vector((mid.x, mid.y, hi.z))}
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
        centre = middle_of(o) if o else None
        start = location_3d_to_region_2d(region, view, centre) if centre is not None else None
        for g in self.handles:
            g.hide = True
            if start is None:
                continue
            ahead = location_3d_to_region_2d(region, view, centre + Vector([.1 if 'xyz'[i] == g.bone[-1] else 0 for i in range(3)]))
            if ahead is None or (ahead - start).length < 1:
                continue                                # this axis points at the eye: no arrow to hold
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


_changes = [0]          # depsgraph updates seen: what is drawn from the scene is worked out again only after one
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
    root, rig = person()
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
        _line([a, b], (1,.15,.15,1) if i == model.now.invalid_line else (.95, .7, .25, 1) if i < 2 else (.45, .8, 1, 1), look.px(3))
        _tag(a.lerp(b, .5), t('line_deep' if i < 2 else 'line_side'))
    for p, key in zip(held['dots'], ('dot_feet', 'dot_head')):
        _tag(_on_frame(frame, p) + Vector((look.px(16), -look.px(8))), t(key))


def _tag(at, text):
    _text(at.x, at.y, text, 13, (1, 1, 1, 1), (.1, .105, .11, .8))


def sample_neighbors():
    """Evaluate just the selected part, outside the draw callback. Always restore the playhead."""
    from . import flow
    m, wm = model.now, bpy.context.window_manager
    root, rig = person()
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
                result[-1].append([Vector(p) for p in points[::max(1, len(points)//256)]])
    finally:
        scene.frame_set(now)
    m.neighbors = key, result
    flow.redraw()


def _draw_ghosts(region, view):
    """The saved poses before (dashed) and after this frame"""
    from mathutils.geometry import convex_hull_2d
    root, rig = person()
    if not pose_tools.is_standard(rig):
        return
    sampled = model.now.neighbors
    key = root.name, bpy.context.scene.frame_current, bpy.context.window_manager.studio_handle
    if sampled and sampled[0] == key and any(sampled[1]):
        for pieces, color in zip(sampled[1], ((1, .75, .35), (.4, .9, .75))):
            for points in pieces:
                projected = [q for p in points if (q := location_3d_to_region_2d(region, view, p)) is not None]
                if len(projected) < 3:
                    continue
                hull = [projected[i] for i in convex_hull_2d(projected)]
                if len(hull) >= 3:
                    _fill(hull, (*color, .16))
                    _line(hull, (*color, .85), look.px(1.5), closed=True)
        return
    for colour, dashed, sticks in _ghost_sticks(rig, key):
        handle = bpy.context.window_manager.studio_handle
        indices = {ik: [3+i*2, 4+i*2] for i,(_,_,ik) in enumerate(pose_tools.CHAINS)}
        for index,(p,q) in enumerate(sticks):
            if handle in indices and index not in indices[handle]:
                continue
            a, b = location_3d_to_region_2d(region, view, p), location_3d_to_region_2d(region, view, q)
            if a and b:
                n = max(1, round((a - b).length / look.px(12))) if dashed else 1
                for k in range(n):
                    _line([a.lerp(b, k / n), a.lerp(b, (k + (.55 if dashed else 1)) / n)], colour, look.px(2.5))


_ghosts = [None, ()]


def _ghost_sticks(rig, key):
    """The sticks of the saved poses before and after this frame: worked out once per frame and change of the scene, not on every redraw"""
    key = (key, rig.name, _changes[0])
    if _ghosts[0] != key:
        now, frames = bpy.context.scene.frame_current, pose_tools.pose_frames(rig)
        out = []
        for f, colour, dashed in ((max((f for f in frames if f < now), default=None), (1, .75, .35, .9), True),
                                  (min((f for f in frames if f > now), default=None), (.4, .9, .75, .9), False)):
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
    return [parent @ Vector([loc[i].evaluate(f) if i in loc else camera.location[i] for i in range(3)]) for f in range(scene.frame_start, scene.frame_end + 1, step)]


def _draw_camera(region, view):
    """In Free view: the camera as a pyramid pointing where it looks, its path through the shot, and an arrow at the edge
    when it is out of sight. Blender's own camera drawing is switched off with the other extras, so that the view stays clean"""
    scene = bpy.context.scene
    camera = scene.camera
    if not camera or view.view_perspective == 'CAMERA':
        return
    path = [location_3d_to_region_2d(region, view, p) for p in camera_path(camera, scene)]
    path = [p for p in path if p]
    for a, b in zip(path[::2], path[1::2]):                      # dashed: where it goes during the shot
        _line([a, b], (*CAMERA_COLOUR[:3], .6), look.px(2))
    m = camera.matrix_world.normalized()
    size = max(.4, (m.translation - view.view_location).length * .08)
    corners = [m @ (c * size / max(.001, abs(c.z))) for c in camera.data.view_frame(scene=scene)]
    apex = location_3d_to_region_2d(region, view, m.translation)
    ends = [location_3d_to_region_2d(region, view, c) for c in corners]
    w, h = region.width, region.height
    if apex and all(ends) and 0 <= apex.x <= w and 0 <= apex.y <= h:
        for e in ends:
            _line([apex, e], CAMERA_COLOUR, look.px(2.5))
        _line(ends, CAMERA_COLOUR, look.px(2.5), closed=True)
        top = location_3d_to_region_2d(region, view, (corners[0] + corners[3]) / 2 + m.to_3x3() @ Vector((0, size * .45, 0)))
        if top:                                                  # the triangle marks the top of the picture
            _fill([ends[0], ends[3], top], (*CAMERA_COLOUR[:3], .85))
        _tag(apex + Vector((look.px(14), look.px(8))), t('camera_here'))
        return
    # out of sight: an arrow on the edge of the view, towards the camera
    centre = Vector((w / 2, h / 2))
    target = apex if apex else centre + (centre - location_3d_to_region_2d(region, view, 2 * view.view_location - m.translation, default=centre))
    d = target - centre
    if d.length < 1:
        return
    d.normalize()
    k = min((w / 2 - look.px(40)) / max(abs(d.x), 1e-6), (h / 2 - look.px(40)) / max(abs(d.y), 1e-6))
    tip = centre + d * k
    side = Vector((-d.y, d.x)) * look.px(12)
    _fill([tip, tip - d * look.px(26) + side, tip - d * look.px(26) - side], CAMERA_COLOUR)
    label = tip - d * look.px(34)
    _tag(Vector((min(max(label.x - look.px(60), look.px(8)), w - look.px(170)), min(max(label.y - look.px(12), look.px(60)), h - look.px(40)))), t('camera_way'))


def _draw_tools(region,view,m,wm):
    frame = camera_frame(region,view) if view.view_perspective=='CAMERA' else None
    if frame and m.wipe and bpy.context.scene.frame_current==m.wipe_frame and m.wipe_image:
        (x,y),(u,v) = frame
        ratio = wm.studio_wipe
        d = x+(u-x)*ratio
        shader = gpu.shader.from_builtin('IMAGE')
        shader.bind()
        shader.uniform_sampler('image', gpu.texture.from_image(m.wipe_image))
        batch_for_shader(shader,'TRI_FAN',{'pos':[(x,y),(d,y),(d,v),(x,v)],'texCoord':[(0,0),(ratio,0),(ratio,1),(0,1)]}).draw(shader)
        _line([(d,y),(d,v)],(.95,.95,1,1),2)
    if frame and m.drawer=='framing' and wm.m3ds_advanced:      # the points are drawn while their drawer is on screen
        for p,q in m.landmarks:
            a = location_3d_to_region_2d(region,view,Vector(p))
            b = _on_frame(frame,Vector(q))
            if a is not None:
                _line([a,b],(1,.65,.2,1),2)
                _line(_circle(*b,6),(.2,.95,1,1),2,True)
    trail = m.trail
    if trail and not m.preview:
        points = [location_3d_to_region_2d(region,view,p) for _,p,_ in trail]
        for i,(p,q) in enumerate(zip(points,points[1:])):
            if p and q:
                _line([p,q],(.2,.91,1,.9),look.px(2))
        for p, row in zip(points[::max(1,len(points)-1)],trail[::max(1,len(points)-1)]):
            if p:
                _tag(p,str(row[0]))
    if m.placing=='thing':
        o = bpy.data.objects.get(m.footprint)
        if o:
            lo,hi = scene_tools.box_of(o)
            pts = [location_3d_to_region_2d(region,view,o.matrix_world @ Vector((x,y,lo.z)))
                   for x,y in [(lo.x,lo.y),(hi.x,lo.y),(hi.x,hi.y),(lo.x,hi.y)]]
            if all(pts):
                _line(pts,(.35,1,.7,1),2,True)
                _tag(pts[0],m.placing_on)


# ---------- Keys, buttons and cards over the picture ----------

_legend = None          # is the keys card shown; what the tasker chose is kept in studio.json
_corner = 'left'        # the corner of the picture the hint stands in
_loop = None            # while a problem is played again and again: {'a', 'b', 'pos', 't', 'fps', 'slow', 'start', 'frame', 'here'}
_heavy = 0              # the faces of the scene when it is big, else 0
_marks = None           # lines over the picture for the open card: {'key', 'paths', 'label'}
_seen = None
_beat = 0.0
_last_overlay = 40
_others = (0.0, frozenset(), '')
HEAVY = 800_000         # faces from which a PC may draw slowly (a guess to be adjusted by trying on a weak PC)


def legend_on():
    global _legend
    if _legend is None:
        try:
            from . import flow
            _legend = not flow.settings().get('keys_hidden', False)
        except (OSError, AttributeError):
            _legend = True
    return _legend


def toggle_legend():
    global _legend
    _legend = not legend_on()
    try:
        from . import flow
        flow.keep(keys_hidden=not _legend)
        flow.redraw()
    except AttributeError:
        pass


def back_to_camera():
    from . import ui
    wm = bpy.context.window_manager
    if wm.m3ds_view != 'camera':
        wm.m3ds_view = 'camera'                      # its update goes through the camera
    else:
        ui.through_camera(True)                      # the tab says "camera" already but the view was turned by hand
    for area in look.main_window().screen.areas if look.main_window() else ():
        area.tag_redraw()


def _frame_text(scene):
    fps = scene.render.fps / scene.render.fps_base
    sec = (scene.frame_current - scene.frame_start) / fps if fps else 0
    return t('frame_big', n=scene.frame_current, of=scene.frame_end, sec=f'{sec:.2f}')


def _top_right(region, scene):
    """The frame plate and the Keys button below it: text, (x, y, w, h) of the plate, (x, y, w, h) of the button; y is the lower edge"""
    text = _frame_text(scene)
    w, h = _width(text, 20) + look.px(20), look.px(20) + look.px(16)
    plate = (region.width - look.px(14) - w, region.height - look.px(14) - h, w, h)
    kw, kh = _width(t('keys_button'), 13) + look.px(24), look.px(13) + look.px(14)
    return text, plate, (region.width - look.px(14) - kw, plate[1] - look.px(8) - kh, kw, kh)


class M3DS_GT_button(bpy.types.Gizmo):
    """A button with words, drawn over the picture"""
    bl_idname = 'M3DS_GT_button'
    __slots__ = ('words', 'box', 'pt', 'act', 'main')

    def draw(self, context):
        x, y = self.matrix_basis.translation.xy
        w, h = self.box
        hot = self.is_highlight
        gpu.state.blend_set('ALPHA')
        rect = [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]
        _fill(rect, ((.2, .5, .83, 1) if hot else (.157, .439, .745, 1)) if self.main else ((.22, .24, .27, .97) if hot else (.1, .105, .11, .9)))
        _line(rect, (.55, .77, 1, 1) if self.main else (.45, .48, .52, 1), look.px(1.5), closed=True)
        blf.size(0, look.px(self.pt))
        tw, _ = blf.dimensions(0, self.words)
        blf.position(0, x + (w - tw) / 2, y + h / 2 - look.px(self.pt) * .35, 0)
        blf.color(0, 1, 1, 1, 1)
        blf.draw(0, self.words)
        gpu.state.blend_set('NONE')

    def test_select(self, context, location):
        x, y = self.matrix_basis.translation.xy
        w, h = self.box
        return 0 if x <= location[0] <= x + w and y <= location[1] <= y + h else -1

    def invoke(self, context, event):
        self.act()
        return {'FINISHED'}

    def exit(self, context, cancel):
        pass


class M3DS_GGT_view(bpy.types.GizmoGroup):
    bl_idname = 'M3DS_GGT_view'
    bl_label = 'Buttons over the picture'
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'WINDOW'
    bl_options = {'PERSISTENT'}

    @classmethod
    def poll(cls, context):
        return _shown()

    def _new(self, main, pt, act):
        g = self.gizmos.new('M3DS_GT_button')
        g.words, g.box, g.pt, g.act, g.main = '', (0, 0), pt, act, main
        return g

    def setup(self, context):
        self.back = self._new(True, 15, back_to_camera)
        self.keys = self._new(False, 13, toggle_legend)

    def draw_prepare(self, context):
        region, view = context.region, context.region_data
        _, _, (x, y, w, h) = _top_right(region, context.scene)
        self.keys.words, self.keys.box = t('keys_button'), (w, h)
        self.keys.matrix_basis = Matrix.Translation((x, y, 0))
        away = view.view_perspective != 'CAMERA'          # looking from somewhere else: the way back is one click
        self.back.hide = not away
        if away:
            words = t('back_to_camera')
            bw, bh = _width(words, 15) + look.px(28), look.px(15) + look.px(16)
            self.back.words, self.back.box = words, (bw, bh)
            self.back.matrix_basis = Matrix.Translation((look.px(14), region.height - look.px(14) - bh, 0))


def _shown():
    """Do the frame, the keys and the buttons belong over the picture now"""
    m = model.now
    return look.is_simple() and m.step >= 2 and m.progress is None


class _Told:
    tip = ''

    @classmethod
    def description(cls, context, properties):
        return t(cls.tip) if cls.tip else ' '


class M3DS_OT_overlay(_Told, bpy.types.Operator):
    """The video over the camera view, on or off (V)"""
    bl_idname, bl_label, bl_options = 'm3ds.overlay', 'Video overlay', {'INTERNAL'}
    tip = 'tip_overlay'

    @classmethod
    def poll(cls, context):
        return _shown() and context.scene.camera is not None and hasattr(context.window_manager, 'm3ds_video')

    def execute(self, context):
        global _last_overlay
        wm = context.window_manager
        if wm.m3ds_view != 'camera':                  # from the free view: back to the camera, with the video over it
            wm.m3ds_view = 'camera'
            wm.m3ds_video = wm.m3ds_video or _last_overlay
        elif wm.m3ds_video > 0:
            _last_overlay, wm.m3ds_video = wm.m3ds_video, 0
        else:
            wm.m3ds_video = _last_overlay or 40
        return {'FINISHED'}


def listed():
    """The numbers of the problem cards the arrows go through, as ui.card_list lists them"""
    from . import ui
    m = model.now
    inside = ui.related(m.cards)
    folded = {j for js in inside.values() for j in js}
    part = {s: [i for i, c in enumerate(m.cards) if i not in folded and cards.section(c) == s] for s in cards.SECTIONS}
    opened = bool(m.show_others) or (not m.quick and (m.result or {}).get('outcome') == 'unfinished')
    return part['fix'] + part['look'] + (part['other'] if opened else [])


class M3DS_OT_problem(_Told, bpy.types.Operator):
    """Next problem (N) or the one before (Shift+N)"""
    bl_idname, bl_label, bl_options = 'm3ds.problem', 'Next problem', {'INTERNAL'}
    back: BoolProperty()
    tip = 'tip_problem'

    @classmethod
    def poll(cls, context):
        m = model.now
        return look.is_simple() and m.showing_cards and len(m.cards) > 1 and m.progress is None and not m.preview and not m.holding and m.compare is None

    def execute(self, context):
        m, shown = model.now, listed()
        if len(shown) < 2 or m.card not in shown:
            return {'CANCELLED'}
        at = shown.index(m.card)
        bpy.ops.m3ds.card(n=shown[(at - 1 if self.back else at + 1) % len(shown)], open='')
        return {'FINISHED'}


def _range():
    """The frames to play again and again: the red stretch the playhead is in (else the open card's first one), at least 12 frames; the whole shot without a card"""
    m, scene = model.now, bpy.context.scene
    card = m.open_card if m.showing_cards and not m.preview else None
    runs = runs_of(card.frames) if card else []
    if not runs:
        return scene.frame_start, scene.frame_end
    here = scene.frame_current if card.frame is None or scene.frame_current in card.frames else card.frame
    a, b = next((r for r in runs if r[0] <= here <= r[1]), runs[0])
    if b - a < 11:
        extra = (12 - (b - a)) // 2 + 1
        a, b = a - extra, b + extra
    return max(scene.frame_start, a), min(scene.frame_end, b)


def toggle_loop(slow):
    """P plays the red frames again and again, L the same slowly; the key again stops it (or changes the speed when the other one was running)"""
    global _loop
    if _loop:
        if _loop['slow'] != slow:
            _loop['slow'] = slow
        else:
            stop_loop(True)
        return
    m, scene = model.now, bpy.context.scene
    wm = bpy.context.window_manager
    if look.main_window() is not None and look.main_window().screen.is_animation_playing:
        bpy.ops.screen.animation_cancel(restore_frame=False)
    a, b = _range()
    _loop = {'a': a, 'b': b, 'pos': 0.0, 't': time.monotonic(), 'fps': scene.render.fps / scene.render.fps_base, 'slow': slow, 'start': scene.frame_current,
             'frame': a, 'here': (m.card if m.showing_cards else None, m.step)}
    scene.frame_set(a)
    if not bpy.app.timers.is_registered(_loop_tick):
        bpy.app.timers.register(_loop_tick, first_interval=.02, persistent=True)


def stop_loop(back=False):
    """Stop playing again and again; with back=True the playhead goes where it was"""
    global _loop
    now, _loop = _loop, None
    if bpy.app.timers.is_registered(_loop_tick):
        bpy.app.timers.unregister(_loop_tick)
    scene = bpy.context.scene
    if now and back and scene.frame_current == now['frame']:
        scene.frame_set(now['start'])
    if bpy.context.window_manager.windows:
        from . import flow
        flow.redraw()


def _loop_tick():
    """Step the playhead through the frames; anything else that moves the playhead, or a change of card or step, ends it"""
    now = _loop
    if now is None:
        return None
    m, scene, wm = model.now, bpy.context.scene, bpy.context.window_manager
    playing = look.main_window() is not None and look.main_window().screen.is_animation_playing
    if (scene.frame_current != now['frame'] or playing or m.holding or m.progress is not None or not look.is_simple()
            or now['here'] != (m.card if m.showing_cards else None, m.step)):
        stop_loop(False)
        return None
    clock = time.monotonic()
    count = now['b'] - now['a'] + 1
    now['pos'] = (now['pos'] + (clock - now['t']) * now['fps'] * (.25 if now['slow'] else 1)) % count
    now['t'] = clock
    frame = now['a'] + int(now['pos'])
    if frame != now['frame']:
        scene.frame_set(frame)
        now['frame'] = frame
    return .02


def looping():
    return _loop is not None and bpy.app.timers.is_registered(_loop_tick)


class M3DS_OT_loop(_Told, bpy.types.Operator):
    """Play the red frames again and again (P), slowly (L)"""
    bl_idname, bl_label, bl_options = 'm3ds.loop', 'Play the problem', {'INTERNAL'}
    slow: BoolProperty()

    @classmethod
    def description(cls, context, properties):
        return t('tip_slow' if properties.slow else 'tip_loop')

    @classmethod
    def poll(cls, context):
        return _shown() and not model.now.holding and context.scene.frame_end > context.scene.frame_start

    def execute(self, context):
        toggle_loop(self.slow)
        return {'FINISHED'}


class M3DS_OT_loop_stop(_Told, bpy.types.Operator):
    """Stop playing again and again (Esc)"""
    bl_idname, bl_label, bl_options = 'm3ds.loop_stop', 'Stop', {'INTERNAL'}
    tip = 'tip_loop_stop'

    @classmethod
    def poll(cls, context):
        return looping()

    def execute(self, context):
        stop_loop(True)
        return {'FINISHED'}


class M3DS_OT_light(_Told, bpy.types.Operator):
    """Light mode on or off (Shift+L)"""
    bl_idname, bl_label, bl_options = 'm3ds.light', 'Light mode', {'INTERNAL'}
    tip = 'tip_light'

    @classmethod
    def poll(cls, context):
        return look.is_simple()

    def execute(self, context):
        look.set_light(not look.is_light())
        return {'FINISHED'}


class M3DS_OT_keys(_Told, bpy.types.Operator):
    """Show or put away the card with the keys (H)"""
    bl_idname, bl_label, bl_options = 'm3ds.keys', 'Keys', {'INTERNAL'}
    tip = 'tip_keys'

    @classmethod
    def poll(cls, context):
        return _shown()

    def execute(self, context):
        toggle_legend()
        return {'FINISHED'}


class M3DS_OT_range(_Told, bpy.types.Operator):
    """A click on a red stretch of the timeline opens its card, or goes to that frame when it is the open one"""
    bl_idname, bl_label, bl_options = 'm3ds.range', 'Open the problem', {'INTERNAL'}

    @classmethod
    def poll(cls, context):
        m = model.now
        return look.is_simple() and context.area is not None and context.area.type == 'DOPESHEET_EDITOR' and m.showing_cards and m.progress is None and not m.preview and not m.holding

    def invoke(self, context, event):
        m, region = model.now, context.region
        if event.mouse_region_y > region.height - look.px(30):       # the ruler on top is Blender's own: it sets the frame
            return {'PASS_THROUGH'}
        view = region.view2d
        f = view.region_to_view(event.mouse_region_x, event.mouse_region_y)[0]
        per = max(1e-6, view.view_to_region(1, 0, clip=False)[0] - view.view_to_region(0, 0, clip=False)[0])
        slack = max(1.5, look.px(10) / per)
        near = [(min(abs(f - x) for x in m.cards[i].frames), i) for i in listed() if m.cards[i].frames]
        near = [(d, i) for d, i in near if d <= slack]
        if not near:
            return {'PASS_THROUGH'}
        i = min(near)[1]
        if i == m.card:
            context.scene.frame_set(max(context.scene.frame_start, min(context.scene.frame_end, round(f))))
        else:
            bpy.ops.m3ds.card(n=i, open='')
        return {'FINISHED'}


# ---------- Watching the open card: the timeline's zoom, lines over the picture, a big scene ----------

def _camera_at(camera, f):
    from .people import curves
    loc = {c.array_index: c for c in curves(camera) if c.data_path == 'location'}
    parent = camera.parent.matrix_world if camera.parent else Matrix()
    return parent @ Vector([loc[i].evaluate(f) if i in loc else camera.location[i] for i in range(3)])


def _card_key(card):
    return card.id, card.who, card.frame


def _make_marks(card):
    """The lines for the open card, worked out here and not while drawing: {'key', 'paths': [[world points]], 'label'}"""
    scene = bpy.context.scene
    _, rig = person()
    paths, label = [], ''
    if card.id == 'foot_slide' and card.frames and pose_tools.is_standard(rig):
        frames = sorted(card.frames)
        frames = frames[::max(1, len(frames) // 90)] + ([frames[-1]] if len(frames) > 90 else [])
        part = card.part or ''
        low = part.lower()
        left = '左' in part or 'left' in low or low.endswith(('.l', '_l'))
        right = '右' in part or 'right' in low or low.endswith(('.r', '_r'))
        walk = [pose_tools.sticks(rig, f) for f in frames]
        for index, wanted in ((6, left or not right), (10, right or not left)):       # the ends of the two leg chains
            if wanted and all(len(lines) > index for lines in walk):
                paths.append([lines[index][1] for lines in walk])
        if len(paths) == 1 and len(paths[0]) > 1:
            cm = (paths[0][-1] - paths[0][0]).to_2d().length * 100
            label = t('slid', n=f'{cm:.0f}') if cm >= 1 else ''
    elif card.id == 'person_jump' and card.frame is not None and pose_tools.is_standard(rig):
        paths = [[pose_tools.sticks(rig, f)[0][0] for f in (card.frame - 1, card.frame)]]
        label = t('jump_between', a=card.frame - 1, b=card.frame)
    elif card.id == 'camera_jump' and card.frame is not None and scene.camera and scene.camera.type == 'CAMERA':
        paths = [[_camera_at(scene.camera, f) for f in (card.frame - 1, card.frame)]]
        label = t('jump_between', a=card.frame - 1, b=card.frame)
    return {'key': _card_key(card), 'paths': paths, 'label': label}


def _open_card():
    m = model.now
    return m.open_card if m.showing_cards and not m.preview else None


_errors = set()         # the errors of the drawing and the watch already printed: each once, not on every redraw


def _once(where):
    text = traceback.format_exc()
    if (where, text) not in _errors:
        if len(_errors) > 50:
            _errors.clear()
        _errors.add((where, text))
        print(f'Studio ({where}):')
        print(text, end='')


def _watch():
    """Every half second: when another card is opened, show its frames in the timeline and work out its lines; and look at the size
    of the scene. It must never raise: Blender would drop the timer for the rest of the session"""
    try:
        return _watch_once()
    except Exception:                       # noqa: BLE001 - printed once; the timer goes on
        _once('watch')
        return .5


def _watch_once():
    global _seen, _marks, _heavy, _beat, _loop
    if not look.is_simple() or look.building():
        _seen = None
        return .5
    m = model.now
    if _loop and not bpy.app.timers.is_registered(_loop_tick):
        _loop = None
    card = _open_card()
    key = (m.step, id(m.cards), card.id if card else None, card.frame if card else None, m.progress is None, bool(m.preview))
    if key != _seen:
        _seen = key
        if not m.preview and m.progress is None:
            if card and card.frames:
                look.show_frames(min(card.frames), max(card.frames))
            elif m.step >= 2:
                look.show_all_frames()
        try:
            _marks = _make_marks(card) if card else None
        except (KeyError, AttributeError, RuntimeError, ReferenceError, IndexError, TypeError):
            _marks = None
    if time.monotonic() - _beat > 3:
        _beat = time.monotonic()
        scene = bpy.context.scene
        _heavy = sum(len(o.data.polygons) for o in scene.objects if o.type == 'MESH' and o.visible_get())
        _heavy = _heavy if _heavy > HEAVY else 0
    return .4


# ---------- Drawing ----------

def _person_box(region, view, rig):
    """The person on the screen as a box (x0, y0, x1, y1), with room round it"""
    spots = []
    for name in HANDLES:
        bone = rig.pose.bones.get(name) if rig else None
        p = location_3d_to_region_2d(region, view, rig.matrix_world @ bone.head) if bone else None
        if p is not None:
            spots.append(p)
    if not spots:
        return None
    pad = look.px(44)
    return min(p.x for p in spots) - pad, min(p.y for p in spots) - pad, max(p.x for p in spots) + pad, max(p.y for p in spots) + pad


def _quiet_corner(region, view, text):
    """The hint stands bottom left, and moves to bottom right when the person is there; it stays while a handle is held"""
    global _corner
    if model.now.holding:
        return _corner
    box = _person_box(region, view, person()[1])
    if box:
        w, h, edge = _width(text, 14) + look.px(20), look.px(14) + look.px(16), look.px(14)
        left, right = (edge, edge, edge + w, edge + h), (region.width - edge - w, edge, region.width - edge, edge + h)
        hit = lambda r: r[0] < box[2] and box[0] < r[2] and r[1] < box[3] and box[1] < r[3]
        _corner = 'right' if hit(left) and not hit(right) else 'left'
    else:
        _corner = 'left'
    return _corner


def _draw_legend(region, side, rings, avoid=None):
    """The keys and (while handles are shown) what the colours of the circles mean; above the hint when the two would meet.
    avoid is (left, right, top) of the hint"""
    rows = [('ring_drag', 0), ('ring_chosen', 1), ('ring_bad', 2)] if rings else []
    rows += [(k, None) for k in ('key_frame', 'key_pose', 'key_problem', 'key_loop', 'key_video', 'key_space', 'key_slow', 'key_undo', 'key_light', 'key_hide')]
    line, size, pad = look.px(19), 12, look.px(10)
    texts = [t(k) for k, _ in rows]
    title = t('keys_title')
    wide = max(_width(x, size) for x in texts + [title]) + look.px(26 if rings else 0) + pad * 2
    if wide > region.width * .3:      # a narrow view (Side by side): the card would cover the picture and the measurement; the keys are in Help
        return
    x = look.px(14) if side == 'left' else region.width - look.px(14) - wide
    y = look.px(14)
    if avoid and x < avoid[1] + look.px(8) and avoid[0] - look.px(8) < x + wide:
        y = avoid[2] + look.px(8)
    while len(rows) > 3 and y + pad * 2 + look.px(22) + line * len(rows) > region.height * .6:
        rows.pop()
        texts.pop()
    high = pad * 2 + look.px(22) + line * len(rows)
    rect = [(x, y), (x + wide, y), (x + wide, y + high), (x, y + high)]
    _fill(rect, (.1, .105, .11, .93))
    _line(rect, (.33, .36, .4, 1), look.px(1), closed=True)
    blf.size(0, look.px(13))
    blf.color(0, 1, 1, 1, 1)
    blf.position(0, x + pad, y + high - pad - look.px(13), 0)
    blf.draw(0, title)
    for i, (text, (_, sign)) in enumerate(zip(texts, rows)):
        base = y + high - pad - look.px(22) - line * (i + 1) + look.px(5)
        left = x + pad
        if sign is not None:
            cx, cy, r = x + pad + look.px(8), base + look.px(5), look.px(6)
            colour = (*look.RING, 1) if sign == 0 else (*look.ACCENT, 1) if sign == 1 else (*look.BAD, 1)
            _line(_circle(cx, cy, r, 20), colour, look.px(2), closed=True)
            if sign == 1:
                _fill(_circle(cx, cy, r * .35, 10), colour)
            elif sign == 2:
                _segments([(cx - r * .45, cy - r * .45), (cx + r * .45, cy + r * .45), (cx - r * .45, cy + r * .45), (cx + r * .45, cy - r * .45)], colour, look.px(1.5))
            left += look.px(26)
        elif rings:
            left += look.px(26)
        blf.size(0, look.px(size))
        blf.color(0, .9, .92, .94, 1)
        blf.position(0, left, base, 0)
        blf.draw(0, text)


def _draw_corners(context, region, view, m, wm, hint_side, hint=None):
    """The frame and time in big letters, what is running, the keys card"""
    text, (px_, py_, pw, ph), _ = _top_right(region, context.scene)
    _text(px_, py_, text, 20, (1, 1, 1, 1), (.1, .105, .11, .9))
    top = region.height - look.px(14)
    if looping():
        words = t('looping_slow' if _loop['slow'] else 'looping', a=_loop['a'], b=_loop['b'])
        w = _width(words, 15) + look.px(20)
        _text((region.width - w) / 2, top - look.px(31), words, 15, (1, 1, 1, 1), (.55, .16, .12, .95))
        w = _width(t('loop_stops'), 12) + look.px(20)
        _text((region.width - w) / 2, top - look.px(31) - look.px(30), t('loop_stops'), 12, (1, 1, 1, 1), (.1, .105, .11, .9))
    chip = t('light_on') if look.is_light() else t('heavy_scene', n=f'{_heavy:,}') if _heavy else ''
    if chip:
        _text(look.px(14), region.height - look.px(44) - look.px(40), chip, 12, (1, .93, .7, 1), (.1, .105, .11, .9))
    if legend_on():
        _draw_legend(region, 'right' if hint_side == 'left' else 'left', _free_hands() and wm.m3ds_tab == 'people', hint)


def _draw_safe(frame):
    """For a card about the crop: the edge of the picture and the usual safe areas, as lines (what was cropped is not told by the check, so only these are drawn)"""
    (x0, y0), (x1, y1) = frame
    cx, cy, w, h = (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0
    for scale, key in ((1, 'safe_edge'), (.9, 'safe_area'), (.8, 'safe_title')):
        a, b, c, d = cx - w * scale / 2, cx + w * scale / 2, cy - h * scale / 2, cy + h * scale / 2
        _line([(a, c), (b, c), (b, d), (a, d)], (1, 1, 1, .9 if scale == 1 else .6), look.px(2.5 if scale == 1 else 1.5), closed=True)
        if scale == .9 or h * .05 >= look.px(24):
            _label(a + look.px(6), d - look.px(24), t(key), 11, (1, 1, 1, 1))


def _draw_marks(region, view, m):
    """For the open card: where a foot slides, where a person or the camera jumps, the safe areas of a crop card"""
    card = _open_card()
    if card is None:
        return
    if card.id in CROP:
        frame = camera_frame(region, view)
        if frame:
            _draw_safe(frame)
    mark = _marks if _marks and _marks['key'] == _card_key(card) else None
    if not mark or (card.id == 'camera_jump' and view.view_perspective == 'CAMERA'):
        return
    red = (*look.BAD, 1)
    for path in mark['paths']:
        spots = [location_3d_to_region_2d(region, view, p) for p in path]
        spots = [p for p in spots if p is not None]
        if len(spots) < 2:
            continue
        _line(spots, red, look.px(3))
        _tris(_sign('disc', spots[0].x, spots[0].y, look.px(5)), red)
        _tris(_sign('disc', spots[-1].x, spots[-1].y, look.px(5)), red)
        if mark['label'] and path is mark['paths'][-1]:
            _label(spots[-1].x + look.px(10), spots[-1].y + look.px(8), mark['label'], 13, (1, 1, 1, 1), (.45, .12, .1, .9))


def _draw_view():
    context, m = bpy.context, model.now
    region, view = context.region, context.region_data
    gpu.state.blend_set('ALPHA')
    gap = _gap(context)
    if gap and gap[0] > .005:
        a, b = (location_3d_to_region_2d(region, view, p) for p in gap[1:])
        if a and b:
            x, red = max(a.x, b.x) + look.px(34), (*look.BAD, 1)
            for y in (a.y, b.y):
                _line([(x - look.px(14), y), (x + look.px(14), y)], red, look.px(3))
            _line([(x, a.y), (x, b.y)], red, look.px(3))
            _text(x + look.px(20), (a.y + b.y) / 2 - look.px(17), t('cm', n=f'{gap[0] * 100:.1f}'), 18, (1, 1, 1, 1), (.1, .105, .11, .85))
    wm = context.window_manager
    if m.step >= 2 and m.progress is None:
        _draw_camera(region, view)
        _draw_tools(region, view, m, wm)
        _draw_marks(region, view, m)
    if m.flash:
        at = location_3d_to_region_2d(region, view, m.flash[0])
        age = time.monotonic() - m.flash[1]
        if at and age < 1.6:
            for k in (0, .5):
                grow = ((age * 1.6 + k) % 1)
                _line(_circle(at.x, at.y, look.px(18 + 70 * grow)), (1, .85, .2, 1 - grow), look.px(4), closed=True)
    if look.is_side_by_side() and view.view_perspective == 'CAMERA':
        _text(look.px(14), region.height - look.px(44), f"{t('camera_side')} · {t('frame', n=context.scene.frame_current)}", 15, (1, 1, 1, 1), (.1, .105, .11, .85))
    if _free_hands() and wm.m3ds_ghosts and wm.m3ds_tab == 'people' and not look.is_light():
        _draw_ghosts(region, view)
    if m.lines and m.step == 3:
        _draw_lines(region, view)
    side, spot = 'left', None
    if m.progress is None and (m.step == 2 and m.people or m.step == 3 and not m.issues or m.preview or m.compare):
        key = 'hint_compare' if m.compare else 'hint_preview' if m.preview else f'hint_place_{m.placing}' if m.placing else 'hint_lines' if m.lines else \
            'hint_thing' if m.step == 3 and wm.m3ds_tab == 'room' and m.thing in bpy.data.objects else \
            f'hint_{wm.m3ds_tab}' if m.step == 3 and wm.m3ds_tab != 'people' else f'hint_{m.step}'
        words = t(key)
        side = _quiet_corner(region, view, words)           # not where the person is
        wide = _width(words, 14) + look.px(20)
        x = look.px(14) if side == 'left' else region.width - look.px(14) - wide
        _text(x, look.px(14), words, 14, (.94, .95, .955, 1), (.1, .105, .11, .9))
        spot = x, x + wide, look.px(14) + look.px(14) + look.px(16)
    if _shown():
        _draw_corners(context, region, view, m, wm, side, spot)
    gpu.state.blend_set('NONE')


def _draw_video_side():
    """The name of each half, so that the tasker knows which is the video, and the frame both show"""
    context = bpy.context
    if not look.is_simple() or context.area.type != 'IMAGE_EDITOR':
        return
    gpu.state.blend_set('ALPHA')
    region = context.region
    _text(look.px(14), region.height - look.px(44), f"{t('video_side')} · {t('frame', n=context.scene.frame_current)}", 15, (1, 1, 1, 1), (.1, .105, .11, .85))
    gpu.state.blend_set('NONE')


def _draw_now():
    """The line 'what to do now' at the top of the side strip, bigger than the rest; the panel leaves room for it"""
    from . import ui
    context = bpy.context
    if not look.is_simple() or look.areas().get('side') != context.area:
        return
    lines = ui.now_lines(context)
    if not lines:
        return
    region = context.region
    size = look.px(ui.NOW_SIZE)
    top = region.view2d.view_to_region(0, 0, clip=False)[1] - look.px(8)
    height = len(lines) * size * 1.45 + look.px(14)
    left, right = look.px(10), region.width - look.px(10)
    gpu.state.blend_set('ALPHA')
    _fill([(left, top - height), (right, top - height), (right, top), (left, top)], (.13, .32, .55, 1))
    blf.size(0, size)
    blf.color(0, 1, 1, 1, 1)
    for i, line in enumerate(lines):
        blf.position(0, left + look.px(12), top - look.px(9) - size * (1.45 * i + 1.05), 0)
        blf.draw(0, line)
    gpu.state.blend_set('NONE')


def _other_frames(rig):
    """Frames with a pose of the other people (looked up once a second at most)"""
    global _others
    now, key = time.monotonic(), rig.name if rig else ''
    if _others[2] != key or now - _others[0] > 1:
        found = set()
        for p in model.now.people:
            other = rig_of(bpy.data.objects.get(p.object))
            if other is not None and other != rig:
                found.update(pose_tools.pose_frames(other))
        _others = (now, frozenset(found), key)
    return _others[1]


def _seconds(scene, region, at):
    """Ticks and numbers for the seconds, low in the strip, beside Blender's own frame numbers above"""
    fps = scene.render.fps / scene.render.fps_base
    if fps <= 0:
        return
    zero = at(scene.frame_start)
    per = at(scene.frame_start + fps) - zero
    if per < 1:
        return
    step = next((s for s in (1, 2, 5, 10, 15, 30, 60, 120, 300, 600) if per * s >= look.px(46)), 1200)
    ticks, words = [], []
    for s in range(0, int((scene.frame_end - scene.frame_start) / fps) + 1, step):
        x = zero + s * per
        if -look.px(40) <= x <= region.width:
            ticks += [(x, 0), (x, look.px(8))]
            words.append((x, t('sec_label', n=s)))
    _segments(ticks, (.72, .77, .82, .8), look.px(1.5))
    blf.size(0, look.px(11))
    blf.color(0, .78, .82, .86, .9)
    for x, text in words:
        blf.position(0, x + look.px(3), look.px(18), 0)
        blf.draw(0, text)


def _draw_time():
    """Seconds; poses (the person asked about as diamonds, the others small and dim); problems by kind; notes; the open card as a band with its name"""
    from .ui import pose_frames
    context, m = bpy.context, model.now
    region, scene = context.region, context.scene
    if not look.is_simple() or m.step == 1:
        return
    gpu.state.blend_set('ALPHA')
    view = region.view2d
    at = lambda f: view.view_to_region(f, 0, clip=False)[0]
    _seconds(scene, region, at)
    y, r = region.height * .4, look.px(8)
    mine = pose_frames()
    small, dim = look.px(5), []
    for f in _other_frames(person()[1]) - mine:
        x = at(f)
        dim += [(x - small, y), (x, y - small), (x + small, y), (x - small, y), (x + small, y), (x, y + small)]
    _tris(dim, (.62, .67, .72, .5))
    for f in mine:
        x = at(f)
        points = [(x - r, y), (x, y - r), (x + r, y), (x, y + r)]
        _fill(points, (.9, .915, .925, 1))
        _line(points, (.05, .055, .06, 1), look.px(1.5), closed=True)
    notes = [item['frame'] for item in m.local.get('bookmarks', []) if not item.get('done')]
    notes.extend(f for item in m.local.get('notes', {}).values() for f in item.get('range', []))
    for row, values, colour in [(.69, notes, (1, .73, .28, 1)), (.87, m.local.get('protected', []), (.29, .93, .76, 1))]:
        h, half = row * region.height, look.px(2.5)
        _tris([p for f in set(values) for p in _rect(at(f) - 3, h - half, at(f) + 3, h + half)], colour)
    kinds = {}
    for c in m.cards:
        kinds.setdefault(kind_of(c), set()).update(c.frames)
    for kind, values in kinds.items():
        shape, colour = SIGNS[kind]
        _tris([p for f in values for p in _sign(shape, at(f), region.height * .13, look.px(5))], colour)
    card = m.open_card if not m.preview and m.step >= 3 else None
    frames = m.preview.facts.get('frames', []) if m.preview else card.frames if card else []
    if m.progress is not None or not frames:
        return
    title = pick(card.title) if card else ''
    shape, colour = SIGNS[kind_of(card)] if card else SIGNS['other']
    ly, last = region.height * .52, 0
    for a, b in runs_of(frames):
        x0, x1 = (at(v) for v in (a - .5, b + .5))
        _fill([(x0, 0), (x1, 0), (x1, region.height), (x0, region.height)], (.9, .42, .36, .28))
        for x in (x0, x1):
            _line([(x, 0), (x, region.height)], (*look.BAD, 1), look.px(2))
        _line([(x0, look.px(3)), (x1, look.px(3))], (*look.BAD, 1), look.px(5))
        lx = max(look.px(4), x0 + look.px(5))
        if title and x1 > 0 and x0 < region.width and lx >= last:      # the name of the problem, with its sign, at the start of each stretch
            box = look.px(12) + look.px(8)
            _fill([(lx, ly), (lx + look.px(18), ly), (lx + look.px(18), ly + box), (lx, ly + box)], (.07, .075, .08, .82))
            _tris(_sign(shape, lx + look.px(9), ly + box / 2, look.px(5)), colour)
            last = lx + look.px(18) + _label(lx + look.px(18), ly, title, 12, (1, 1, 1, 1)) + look.px(8)
    gpu.state.blend_set('NONE')


classes = (M3DS_GT_handle, M3DS_GT_button, M3DS_GGT_handles, M3DS_GGT_thing, M3DS_GGT_arrows, M3DS_GGT_lines, M3DS_GGT_view, M3DS_OT_overlay, M3DS_OT_problem, M3DS_OT_loop,
           M3DS_OT_loop_stop, M3DS_OT_light, M3DS_OT_keys, M3DS_OT_range)
_keymaps = []


def _keys():
    """V video, N and Shift+N the next and the earlier problem, P and L play it again and again (L slowly), Esc stops that, Shift+L Light mode,
    H the keys card; a click on a red stretch of the timeline opens its card. They work only in the simple window"""
    config = bpy.context.window_manager.keyconfigs.addon
    for name, space in (('3D View', 'VIEW_3D'), ('Dopesheet', 'DOPESHEET_EDITOR')) if config else ():
        keymap = config.keymaps.new(name=name, space_type=space)
        for key, idname, shift, props in (('V', 'm3ds.overlay', False, {}), ('N', 'm3ds.problem', False, {'back': False}), ('N', 'm3ds.problem', True, {'back': True}),
                                          ('P', 'm3ds.loop', False, {'slow': False}), ('L', 'm3ds.loop', False, {'slow': True}), ('ESC', 'm3ds.loop_stop', False, {}),
                                          ('L', 'm3ds.light', True, {}), ('H', 'm3ds.keys', False, {})):
            item = keymap.keymap_items.new(idname, key, 'PRESS', shift=shift)
            for k, v in props.items():
                setattr(item.properties, k, v)
            _keymaps.append((keymap, item))
        if space == 'DOPESHEET_EDITOR':
            _keymaps.append((keymap, keymap.keymap_items.new('m3ds.range', 'LEFTMOUSE', 'PRESS')))


def _safe(draw):
    """A draw callback that never leaves the blend state set (the rest of Blender's drawing would be see-through) and prints an
    error once, not on every redraw"""
    def safe():
        try:
            draw()
        except Exception:                   # noqa: BLE001 - one wrong drawing must not stop the others
            _once(draw.__name__)
        finally:
            gpu.state.blend_set('NONE')
    safe.__name__ = draw.__name__
    return safe


def register():
    for c in classes:
        bpy.utils.register_class(c)
    for space, draw in ((bpy.types.SpaceView3D, _draw_view), (bpy.types.SpaceDopeSheetEditor, _draw_time), (bpy.types.SpaceImageEditor, _draw_video_side), (bpy.types.SpaceProperties, _draw_now)):
        _handlers.append((space, space.draw_handler_add(_safe(draw), (), 'WINDOW', 'POST_PIXEL')))
    _keys()
    if _changed not in bpy.app.handlers.depsgraph_update_post:
        bpy.app.handlers.depsgraph_update_post.append(_changed)
    bpy.app.timers.register(_watch, first_interval=1, persistent=True)


def unregister():
    global _loop
    for timer in (_watch, _loop_tick):
        if bpy.app.timers.is_registered(timer):
            bpy.app.timers.unregister(timer)
    _loop = None
    if _changed in bpy.app.handlers.depsgraph_update_post:
        bpy.app.handlers.depsgraph_update_post.remove(_changed)
    while _keymaps:
        keymap, item = _keymaps.pop()
        keymap.keymap_items.remove(item)
    while _handlers:
        space, handler = _handlers.pop()
        space.draw_handler_remove(handler, 'WINDOW')
    for c in reversed(classes):
        bpy.utils.unregister_class(c)
