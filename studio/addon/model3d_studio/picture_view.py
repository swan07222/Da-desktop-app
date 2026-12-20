"""picture.py's keys, buttons and cards over the picture, playing a problem again and again, and the watch on the open card."""

from __future__ import annotations

import time
import traceback

import blf
import bpy
import gpu
from bpy.props import BoolProperty
from mathutils import Matrix, Vector

from . import look, model, pose_tools
from . import cards
from .texts import t
from . import picture


def legend_on():
    if picture._legend is None:
        try:
            from . import flow

            picture._legend = not flow.settings().get('keys_hidden', False)
        except (OSError, AttributeError):
            picture._legend = True
    return picture._legend


def toggle_legend():
    picture._legend = not legend_on()
    try:
        from . import flow

        flow.keep(keys_hidden=not picture._legend)
        flow.redraw()
    except AttributeError:
        pass


def back_to_camera():
    from . import ui

    wm = bpy.context.window_manager
    if wm.m3ds_view != 'camera':
        wm.m3ds_view = 'camera'  # its update goes through the camera
    else:
        ui.through_camera(True)  # the tab says "camera" already but the view was turned by hand
    for area in look.main_window().screen.areas if look.main_window() else ():
        area.tag_redraw()


def _frame_text(scene):
    fps = scene.render.fps / scene.render.fps_base
    sec = (scene.frame_current - scene.frame_start) / fps if fps else 0
    return t('frame_big', n=scene.frame_current, of=scene.frame_end, sec=f'{sec:.2f}')


def _top_right(region, scene):
    """The frame plate and the Keys button below it: text, (x, y, w, h) of the plate, (x, y, w, h) of the button; y is the lower edge"""
    text = _frame_text(scene)
    w, h = picture._width(text, 20) + look.px(20), look.px(20) + look.px(16)
    plate = (region.width - look.px(14) - w, region.height - look.px(14) - h, w, h)
    kw, kh = picture._width(t('keys_button'), 13) + look.px(24), look.px(13) + look.px(14)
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
        picture._fill(
            rect,
            ((0.2, 0.5, 0.83, 1) if hot else (0.157, 0.439, 0.745, 1))
            if self.main
            else ((0.22, 0.24, 0.27, 0.97) if hot else (0.1, 0.105, 0.11, 0.9)),
        )
        picture._line(rect, (0.55, 0.77, 1, 1) if self.main else (0.45, 0.48, 0.52, 1), look.px(1.5), closed=True)
        blf.size(0, look.px(self.pt))
        tw, _ = blf.dimensions(0, self.words)
        blf.position(0, x + (w - tw) / 2, y + h / 2 - look.px(self.pt) * 0.35, 0)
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
        away = view.view_perspective != 'CAMERA'  # looking from somewhere else: the way back is one click
        self.back.hide = not away
        if away:
            words = t('back_to_camera')
            bw, bh = picture._width(words, 15) + look.px(28), look.px(15) + look.px(16)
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
        wm = context.window_manager
        if wm.m3ds_view != 'camera':  # from the free view: back to the camera, with the video over it
            wm.m3ds_view = 'camera'
            wm.m3ds_video = wm.m3ds_video or picture._last_overlay
        elif wm.m3ds_video > 0:
            picture._last_overlay, wm.m3ds_video = wm.m3ds_video, 0
        else:
            wm.m3ds_video = picture._last_overlay or 40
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
        return (
            look.is_simple()
            and m.showing_cards
            and len(m.cards) > 1
            and m.progress is None
            and not m.preview
            and not m.holding
            and m.compare is None
        )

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
    runs = picture.runs_of(card.frames) if card else []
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
    if picture._loop:
        if picture._loop['slow'] != slow:
            picture._loop['slow'] = slow
        else:
            stop_loop(True)
        return
    m, scene = model.now, bpy.context.scene
    if look.main_window() is not None and look.main_window().screen.is_animation_playing:
        bpy.ops.screen.animation_cancel(restore_frame=False)
    a, b = _range()
    picture._loop = {
        'a': a,
        'b': b,
        'pos': 0.0,
        't': time.monotonic(),
        'fps': scene.render.fps / scene.render.fps_base,
        'slow': slow,
        'start': scene.frame_current,
        'frame': a,
        'here': (m.card if m.showing_cards else None, m.step),
    }
    scene.frame_set(a)
    if not bpy.app.timers.is_registered(_loop_tick):
        bpy.app.timers.register(_loop_tick, first_interval=0.02, persistent=True)


def stop_loop(back=False):
    """Stop playing again and again; with back=True the playhead goes where it was"""
    now, picture._loop = picture._loop, None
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
    now = picture._loop
    if now is None:
        return None
    m, scene = model.now, bpy.context.scene
    playing = look.main_window() is not None and look.main_window().screen.is_animation_playing
    if (
        scene.frame_current != now['frame']
        or playing
        or m.holding
        or m.progress is not None
        or not look.is_simple()
        or now['here'] != (m.card if m.showing_cards else None, m.step)
    ):
        stop_loop(False)
        return None
    clock = time.monotonic()
    count = now['b'] - now['a'] + 1
    now['pos'] = (now['pos'] + (clock - now['t']) * now['fps'] * (0.25 if now['slow'] else 1)) % count
    now['t'] = clock
    frame = now['a'] + int(now['pos'])
    if frame != now['frame']:
        scene.frame_set(frame)
        now['frame'] = frame
    return 0.02


def looping():
    return picture._loop is not None and bpy.app.timers.is_registered(_loop_tick)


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
        return (
            look.is_simple()
            and context.area is not None
            and context.area.type == 'DOPESHEET_EDITOR'
            and m.showing_cards
            and m.progress is None
            and not m.preview
            and not m.holding
        )

    def invoke(self, context, event):
        m, region = model.now, context.region
        if event.mouse_region_y > region.height - look.px(30):  # the ruler on top is Blender's own: it sets the frame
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
    _, rig = picture.person()
    paths, label = [], ''
    if card.id == 'foot_slide' and card.frames and pose_tools.is_standard(rig):
        frames = sorted(card.frames)
        frames = frames[:: max(1, len(frames) // 90)] + ([frames[-1]] if len(frames) > 90 else [])
        part = card.part or ''
        low = part.lower()
        left = '左' in part or 'left' in low or low.endswith(('.l', '_l'))
        right = '右' in part or 'right' in low or low.endswith(('.r', '_r'))
        walk = [pose_tools.sticks(rig, f) for f in frames]
        for index, wanted in ((6, left or not right), (10, right or not left)):  # the ends of the two leg chains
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


_errors = set()  # the errors of the drawing and the watch already printed: each once, not on every redraw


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
    except Exception:  # noqa: BLE001 - printed once; the timer goes on
        _once('watch')
        return 0.5


def _watch_once():
    if not look.is_simple() or look.building():
        picture._seen = None
        return 0.5
    m = model.now
    if picture._loop and not bpy.app.timers.is_registered(_loop_tick):
        picture._loop = None
    card = _open_card()
    key = (
        m.step,
        id(m.cards),
        card.id if card else None,
        card.frame if card else None,
        m.progress is None,
        bool(m.preview),
    )
    if key != picture._seen:
        picture._seen = key
        if not m.preview and m.progress is None:
            if card and card.frames:
                look.show_frames(min(card.frames), max(card.frames))
            elif m.step >= 2:
                look.show_all_frames()
        try:
            picture._marks = _make_marks(card) if card else None
        except (KeyError, AttributeError, RuntimeError, ReferenceError, IndexError, TypeError):
            picture._marks = None
    if time.monotonic() - picture._beat > 3:
        picture._beat = time.monotonic()
        scene = bpy.context.scene
        picture._heavy = sum(len(o.data.polygons) for o in scene.objects if o.type == 'MESH' and o.visible_get())
        picture._heavy = picture._heavy if picture._heavy > picture.HEAVY else 0
    return 0.4
