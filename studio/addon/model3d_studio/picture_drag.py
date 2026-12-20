"""picture.py's handles: the round and square handle, and what a drag on it moves (a person, a thing, an axis, a line)."""

from __future__ import annotations

import math
import time

import bpy
from bpy_extras.view3d_utils import region_2d_to_origin_3d, region_2d_to_vector_3d
import gpu
from mathutils import Matrix, Vector
from mathutils.geometry import intersect_line_plane

from . import look, model, pose_tools, scene_tools
from .texts import t
from . import picture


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
            picture._line([start, back], (*colour, 1), look.px(4 if hot else 3))
            picture._fill([tip, back + side, back - side], (*colour, 1))
            picture._text(
                tip.x + way.x * look.px(8) - look.px(4),
                tip.y + way.y * look.px(8) - look.px(6),
                self.bone[-1].upper(),
                13,
                (1, 1, 1, 1),
                (*[c * 0.5 for c in colour], 0.9),
            )
            gpu.state.blend_set('NONE')
            return
        (x, y), r = self._place()
        gpu.state.blend_set('ALPHA')
        wm = context.window_manager
        if self.bone in picture.HANDLES:
            if getattr(self, 'origin', None) is not None:
                picture._line([self.origin, (x, y)], (0.9, 0.95, 1, 0.85), look.px(2))
            if self.is_highlight or self.held:
                from .editing import handle_name

                label = handle_name(self.bone) + ' · ' + t('reach_' + wm.m3ds_reach)
                picture._text(
                    max(4, min(context.region.width - look.px(205), x + look.px(20))),
                    y + look.px(14),
                    label,
                    14,
                    (1, 1, 1, 1),
                    (0.03, 0.08, 0.16, 0.9),
                )
        points = (
            [(x - r, y - r), (x + r, y - r), (x + r, y + r), (x - r, y + r)]
            if self.square
            else picture._circle(x, y, r)
        )
        picture._fill(points, (0.02, 0.025, 0.03, 0.55))
        active = self.bone == wm.studio_handle
        picture._line(
            points,
            (
                *(look.BAD if self.problem else look.ACCENT if active else look.RING),
                1 if active or self.is_highlight else 0.76,
            ),
            look.px(4 if self.is_highlight else 3),
            closed=True,
        )
        if self.problem:  # a cross in a red circle and a dot in a yellow one: the ring colour is never the only sign
            k = r * 0.45
            picture._segments(
                [(x - k, y - k), (x + k, y + k), (x - k, y + k), (x + k, y - k)], (*look.BAD, 1), look.px(3)
            )
        elif active:
            picture._fill(picture._circle(x, y, r * 0.3, 16), (*look.ACCENT, 1))
        gpu.state.blend_set('NONE')

    def test_select(self, context, location):
        if self.bone.startswith('arrow:'):  # the whole arrow, as in Blender
            start, tip, _ = self._arrow()
            p, d = Vector(location), tip - start
            k = max(0, min(1, (p - start).dot(d) / max(d.length_squared, 1e-6)))
            return 0 if (start + d * k - p).length <= look.px(8) and k > 0.15 else -1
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
        root, rig = picture.person()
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

        if (
            max(
                (abs(x - y) for k, v in pose_tools.values(self.rig).items() for x, y in zip(v, self.before.get(k, v))),
                default=0,
            )
            < 1e-6
        ):
            return  # not moved (or nothing to compare): no step for Ctrl+Z
        frame = bpy.context.scene.frame_current
        from . import editing, guard

        if guard.conflict(frame, frame) or not editing.keep_pins(self.rig, self.before):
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
            deg = math.degrees((xy[0] - self.xy.x) * 0.01)
            deg = deg if fine else round(deg / 5) * 5
            o.rotation_euler.z = self.turn + math.radians(deg)
        elif self.what == 'scale':
            # bigger to the right, smaller to the left; it keeps standing where it stood
            f = 2 ** ((xy[0] - self.xy.x) * 0.005)
            f = f if fine else max(0.05, round(f * 20) / 20)
            o.scale = self.scale * f
            bpy.context.view_layer.update()
            o.location += self.centre - self._centre()
        elif self.what == 'move':
            # it stands on the level surface under the mouse, so that nothing hangs in the air
            eye, way = self._ray(xy)
            lies = o.get(scene_tools.KIND) in scene_tools.FLAT
            now = (
                None
                if lies
                else scene_tools.under_ray(
                    bpy.context.scene,
                    bpy.context.evaluated_depsgraph_get(),
                    eye,
                    way,
                    {o.name} | scene_tools.people_names(),
                )[0]
            )
            now = now or self._floor(xy, self.foot)
            if now is None or self.start is None:
                return
            by = now - self.start
            if not fine:
                by = Vector((round(by.x / 0.05) * 0.05, round(by.y / 0.05) * 0.05, by.z))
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


AXIS_COLOURS = {
    'x': (0.93, 0.25, 0.32),
    'y': (0.48, 0.8, 0.16),
    'z': (0.2, 0.52, 0.96),
}  # Blender's own colours for X, Y and Z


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
        self.snap = [
            [
                (k.co.x, k.co.y, k.handle_left.x, k.handle_left.y, k.handle_right.x, k.handle_right.y)
                for k in c.keyframe_points
            ]
            for c in self.keyed
        ]
        self.base = o.location[self.index]
        self.added = []
        self.shown_at = 0.0  # when the frame was last worked out again (at most 30 times a second while dragging)

    def _along(self, xy):
        eye, way = (
            region_2d_to_origin_3d(self.region, self.view, xy),
            region_2d_to_vector_3d(self.region, self.view, xy),
        )
        n = way.cross(self.way).cross(way)
        return (eye - self.centre).dot(n) / self.way.dot(n) if abs(self.way.dot(n)) > 1e-4 else 0.0

    def _restore(self):
        for c in self.added:  # the key put in at this frame
            for k in list(c.keyframe_points):
                if abs(k.co.x - self.frame) < 1e-6:
                    c.keyframe_points.remove(k)
                    break
        self.added = []
        for c, keys in zip(self.keyed, self.snap):
            for k, (x, y, lx, ly, rx, ry) in zip(c.keyframe_points, keys):
                k.co.x, k.co.y, k.handle_left.x, k.handle_left.y, k.handle_right.x, k.handle_right.y = (
                    x,
                    y,
                    lx,
                    ly,
                    rx,
                    ry,
                )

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
                    w = (
                        1.0 if self.whole or abs(k.co.x - self.frame) < 1e-6 else 0.0
                    )  # this frame only, unless Whole shot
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
            if force:
                bpy.context.view_layer.update()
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

        self._show(force=True)  # the last move may not be shown yet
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
        frame = picture.camera_frame(self.region, self.view)
        if frame:
            (x0, y0), (x1, y1) = frame
            by = (Vector(xy) - self.xy) * (0.2 if fine else 1)
            p = self.was + Vector((by.x / (x1 - x0), by.y / (y1 - y0)))
            self.list[self.i] = Vector((min(1, max(0, p.x)), min(1, max(0, p.y))))

    def cancel(self):
        self.list[self.i] = self.was

    def done(self):
        pass
