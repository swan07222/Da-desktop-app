"""The four screens. One panel per strip of the window; only the current step is shown. No rules here: everything comes from model.now."""
from __future__ import annotations

import contextlib
import math
import time

import blf
import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, IntProperty, StringProperty

from mathutils import Euler, Vector

from . import cards, flow, look, model, pose_tools, texts, upload
from .flow import redraw
from .icons import sign
from .texts import pick, t

BIG, MAIN = 1.7, 1.4                     # rows of 24 px: 41 px; the one main button of a step 34 px, the other buttons one row (24 px)
STATUS_SIGN = {'new': 'none', 'working': 'none', 'problems': 'bad', 'ready': 'good', 'broken': 'bad'}


# ---------- Text that fits ----------

_wrapped = {}           # (text, width, size in px) -> lines: the same words are measured once, not on every redraw


def wrap(text, width, size=None):
    """Lines of text no wider than width px. Chinese may break anywhere but before a closing mark, English between words"""
    px = look.px(size or look.TEXT * look.SCALE)
    key = (text, width, px)
    if key not in _wrapped:
        if len(_wrapped) > 2000:
            _wrapped.clear()
        _wrapped[key] = _wrap(text, width, px)
    return list(_wrapped[key])


def _wrap(text, width, px):
    blf.size(0, px)
    wide = lambda s: blf.dimensions(0, s)[0]
    lines, line = [], ''
    for word in _pieces(text):
        if line and wide((line + word).rstrip()) > width and word not in '，。、：；！？”）,.:;!?)':
            lines.append(line.rstrip())
            line = word.lstrip()
        else:
            line += word
    return lines + [line.rstrip()] if line.strip() else lines


def _pieces(text):
    word = ''
    for ch in text:
        if ch == '“':       # an opening mark stays with the word after it: a line never ends on a lone “
            if word:
                yield word
            word = ch
        elif ord(ch) > 0x2e7f or ch == '”':
            if word:
                yield word
            word = ''
            yield ch
        else:
            word += ch
            if ch == ' ':
                yield word
                word = ''
    if word:
        yield word


def paragraph(layout, context, text, inset=0):
    col = layout.column(align=True)
    col.scale_y = .85
    for line in wrap(text, context.region.width - look.px(40 + inset)):
        col.label(text=line, translate=False)


def heading(layout, text, icon=0):
    layout.label(text=text, icon_value=icon, translate=False)


def button(layout, key, action, *, main=False, text=None, icon='NONE', **props):
    """A button of the tool. main: the one blue button, the next thing to do"""
    row = layout.row(align=True)
    row.scale_y = MAIN if main else 1.0
    target = coach_target()
    if key and key == target:
        main, icon = True, 'HAND'
    elif target:
        row.active = False      # in the guided practice every other button is dimmed (still pressable): the one to press stands out
    op = row.operator(action, text=text or t(key), depress=main, icon=icon, translate=False)
    for k, v in props.items():
        setattr(op, k, v)


def folded(layout, wm, key, text):
    """A section closed until it is opened. Open or closed is a window-manager property, so it stays so while Blender runs.
    The box to draw into, or None while it is closed"""
    box = layout.box()
    row = box.row()
    row.alignment = 'LEFT'
    shown = getattr(wm, key)
    row.prop(wm, key, text=text, icon='TRIA_DOWN' if shown else 'TRIA_RIGHT', emboss=False, translate=False)
    return box if shown else None


def _more_changed(wm, context):
    """Closing Choose's More also clears its search and filter, so no shot stays hidden by a filter that is out of sight"""
    if not wm.m3ds_more and (wm.studio_filter or wm.studio_search):
        m = model.now
        keep, picked = m.shot, m.picked
        wm.studio_filter = ''
        wm.studio_search = ''
        m.shot, m.picked = keep, picked


def _checks_opened(wm, context):
    """Identify's Advanced tools: the shot checks are measured again when it is opened"""
    if wm.m3ds_id_advanced:
        from . import desk
        desk.audit()


def blocked(layout, key):
    """In place of a button that cannot be used yet: why. Plain and readable, as Blender greys the text of a switched-off button"""
    row = layout.row()
    row.scale_y = BIG
    row.operator('m3ds.blocked', text=t(key), icon='INFO', translate=False).why = key


# ---------- Buttons ----------

class Told:
    """Operators whose tooltip is in the tool's language"""
    tip = ''

    @classmethod
    def description(cls, context, properties):
        return t(cls.tip) if cls.tip else ' '


class M3DS_OT_step(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.step', 'Step', {'INTERNAL'}
    n: IntProperty()

    @classmethod
    def description(cls, context, properties):
        """What this step is for, or why it cannot be opened yet (a step ahead is grey; hovering says what comes first)"""
        return step_tip(properties.n)

    def execute(self, context):
        m = model.now
        if not flow.can_change() or not (flow.before_switch() if self.n == 1 else flow.keep_names()):
            return {'CANCELLED'}
        if self.n == 1 and context.window_manager.m3ds_side:
            context.window_manager.m3ds_side = False
        if self.n <= m.reached or self.n == m.step + 1:
            m.step, m.reached, m.open, m.trouble = self.n, max(m.reached, self.n), '', None
            m.issues = False
            m.page, m.said, m.compare, m.lines, m.placing, m.help = '', None, None, None, '', False
            flow.refresh()
        show_card() if m.showing_cards else mark_person(m.step == 2)
        redraw()
        return {'FINISHED'}


class M3DS_OT_language(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.language', 'Language', {'INTERNAL'}
    tip = 'language'
    code: StringProperty()

    @classmethod
    def description(cls, context, properties):
        codes = list(texts.LANGUAGES)
        other = properties.code or codes[(codes.index(texts.language) + 1) % len(codes)]
        return t('language_tip', now=texts.LANGUAGES[texts.language], other=texts.LANGUAGES.get(other, other))

    def execute(self, context):
        codes = list(texts.LANGUAGES)
        texts.choose(self.code or codes[(codes.index(texts.language) + 1) % len(codes)])
        use_language()
        flow.use_language(texts.language)
        redraw()
        return {'FINISHED'}


class M3DS_OT_advanced(Told, bpy.types.Operator):
    """Blender as it is, for those who know it; the button in the top bar leads back"""
    bl_idname, bl_label, bl_options = 'm3ds.advanced', 'Full Blender', {'INTERNAL'}
    tip = 'advanced_about'

    def invoke(self, context, event):
        """A pressed button asks first; a script (bpy.ops.m3ds.advanced()) goes straight to execute"""
        if not flow.can_change():
            return {'CANCELLED'}
        return context.window_manager.invoke_confirm(self, event, title=t('full_title'), message=t('full_warn'), confirm_text=t('full_go'), translate=False)

    def execute(self, context):
        if not flow.can_change():
            return {'CANCELLED'}
        look.full(context.window)
        redraw()
        return {'FINISHED'}


class M3DS_OT_simple(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.simple', 'Simple view', {'INTERNAL'}

    def execute(self, context):
        from . import work
        look.simple()
        work.look_outside()
        if flow.job:
            from . import desk
            desk.audit()
        return {'FINISHED'}


class M3DS_OT_shot(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.shot', 'Shot', {'INTERNAL'}
    n: IntProperty()

    def execute(self, context):
        model.now.shot = self.n
        model.now.peek = ''
        model.now.picked = True         # the list is not put in order again under the person's hand (see choose)
        redraw()
        return {'FINISHED'}


class M3DS_OT_card(Told, bpy.types.Operator):
    """Open a card, or its How to or Details"""
    bl_idname, bl_label, bl_options = 'm3ds.card', 'Card', {'INTERNAL'}
    n: IntProperty()
    open: StringProperty()

    def execute(self, context):
        m = model.now
        if self.open == 'others':                # the list of problems that do not come from the tasker's work: open or closed
            m.show_others = not m.show_others
            if not m.show_others and 0 <= m.card < len(m.cards) and cards.section(m.cards[m.card]) == 'other':
                m.card = next((i for i, c in enumerate(m.cards) if cards.section(c) != 'other'), m.card)
            redraw()
            return {'FINISHED'}
        if self.open == 'copy':                  # the problem in words for the coordinator, on the clipboard
            if 0 <= self.n < len(m.cards):
                also = [m.cards[j] for j in related(m.cards).get(self.n, [])]
                context.window_manager.clipboard = coordinator_text(m, m.cards[self.n], also)
                m.copied_card = m.cards[self.n].id
            redraw()
            return {'FINISHED'}
        changed = self.n != m.card
        if changed:
            m.copied_card = None
        m.open = '' if self.n == m.card and m.open == self.open else self.open
        m.card = self.n
        if changed and m.showing_cards and m.cards:
            m.shown = False
            if m.zoomed:
                through_camera(True)
            show_card()
        redraw()
        return {'FINISHED'}


class M3DS_OT_show(Told, bpy.types.Operator):
    """Go to the worst frame of the open card, look through the camera and outline the body part"""
    bl_idname, bl_label, bl_options = 'm3ds.show', 'Show me', {'INTERNAL'}

    def execute(self, context):
        m = model.now
        show_card()
        context.window_manager.m3ds_view = 'camera'
        through_camera(True)
        point = problem_point()
        if point is not None:
            zoom_to(point)
            m.flash = (point, time.monotonic())
            if not bpy.app.timers.is_registered(_flashing):      # a second press only starts the flash again
                bpy.app.timers.register(_flashing, first_interval=.04)
        m.shown = True
        redraw()
        return {'FINISHED'}


class M3DS_OT_whole(Told, bpy.types.Operator):
    """The whole camera picture again"""
    bl_idname, bl_label, bl_options = 'm3ds.whole', 'Whole picture', {'INTERNAL'}

    def execute(self, context):
        through_camera(True)
        redraw()
        return {'FINISHED'}


FLASH = 1.6     # seconds


def _flashing():
    m = model.now
    view = look.areas().get('view')
    if view:
        view.tag_redraw()
    if not m.flash or time.monotonic() - m.flash[1] > FLASH:
        m.flash = None
        return None
    return .04


def problem_point():
    """Where in the world the open card's problem is: its body part, the gap under the feet, or the middle of the person"""
    from .picture import _gap
    m = model.now
    card = m.open_card if m.showing_cards else None
    if card is None:
        return None
    gap = _gap(bpy.context)
    if gap:
        return gap[1]
    part = bpy.data.objects.get(f'{card.who}_{card.part}') or bpy.data.objects.get(card.object or '')
    root = bpy.data.objects.get(card.who or '')
    meshes = [part] if part and part.type == 'MESH' else [o for o in ((root, *root.children_recursive) if root else ()) if o.type == 'MESH' and not o.hide_render]
    if not meshes:
        return None
    depsgraph = bpy.context.evaluated_depsgraph_get()
    points = [e.matrix_world @ Vector(c) for e in (o.evaluated_get(depsgraph) for o in meshes[:20]) for c in e.bound_box]
    return sum(points, Vector()) / len(points)


def zoom_to(point, times=2.2):
    """In the camera view: about twice as close, with the point in the middle"""
    from bpy_extras.object_utils import world_to_camera_view
    area, scene = look.areas().get('view'), bpy.context.scene
    if not (area and scene.camera):
        return
    view = area.spaces.active.region_3d
    p = world_to_camera_view(scene, scene.camera, point)
    if p.z <= 0:
        return
    z0 = view.view_camera_zoom
    view.view_camera_zoom = min(600, 50 * (math.sqrt(times) * (math.sqrt(2) + z0 / 50) - math.sqrt(2)))
    view.view_camera_offset = ((p.x - .5) / 2.2, (p.y - .5) / 2.2)       # a first guess; _centre puts it right once drawn
    model.now.zoomed = True
    area.tag_redraw()
    tries = [4]

    def centre():
        from bpy_extras.view3d_utils import location_3d_to_region_2d
        region = next((r for r in area.regions if r.type == 'WINDOW'), None)
        at = location_3d_to_region_2d(region, view, point) if region else None
        tries[0] -= 1
        if at is None or not model.now.zoomed:
            return None
        dx, dy = at.x - region.width / 2, at.y - region.height / 2
        if (abs(dx) < 8 and abs(dy) < 8) or tries[0] < 0:
            return None
        zoomfac = (math.sqrt(2) + view.view_camera_zoom / 50) ** 2 / 4        # Blender's own scale of the camera view
        ox, oy = view.view_camera_offset
        view.view_camera_offset = (ox + dx / (zoomfac * region.width), oy + dy / (zoomfac * region.width))
        area.tag_redraw()
        return .05
    bpy.app.timers.register(centre, first_interval=.05)


# button -> what it does; the work is in flow.py
DO = {'look_again': flow.look_again, 'open': flow.open_shot, 'practise': flow.practise, 'skip_practice': flow.skip_practice, 'marks': flow.show_marks,
      'check': flow.check, 'cancel': flow.cancel, 'folder': flow.show_finished,
      'help': flow.open_help, 'close_help': flow.close_help, 'guide': flow.open_guide, 'help_folder': flow.show_help_folder,
      'help_file': lambda: flow.make_help_file(bpy.context.window_manager.m3ds_help_video, bpy.context.window_manager.m3ds_help_blend),
      'begin_work': lambda: begin_work(), 'issues': lambda: show_issues(), 'end_practice': lambda: end_practice(), 'advanced': lambda: bpy.ops.m3ds.advanced('INVOKE_DEFAULT'),
      'install_update': flow.install_update, 'go_back': flow.go_back, 'look_updates': flow.look_for_updates,
      'save': lambda: save_work(), 'open_at': lambda: open_at(), 'help_file_blend': lambda: flow.make_help_file(False, True), 'remove_here': lambda: remove_here(),
      'restart_now': flow.restart_now}


def save_work():
    """The Save button of the top bar: the same save as the one every minute (and Ctrl+S)"""
    if flow.job and flow.can_change():
        flow.save()


def open_at():
    """Open a shot that was begun where its work is, as Continue does: Identify only when a name is still missing"""
    from . import desk
    shot = model.now.current
    if shot and shot.job and not shot.job.problem and flow.goes_on(shot) and not (flow.job and flow.job.folder == shot.job.folder):
        desk.resume(shot.name)
    else:
        flow.open_shot()


def show_issues():
    m = model.now
    m.step, m.issues, m.page, m.open = 3, True, '', ''
    show_card()


def begin_work():
    """From Prepare: the work is mostly done already, so first find what is left to fix. The last full check when it still
    holds, else a quick check (seconds); either way the problems are shown at once. If the quick check fails, Work is open"""
    from . import work
    m = model.now
    bpy.ops.m3ds.step(n=3)
    if m.step != 3:
        return
    if m.result and m.report and not flow.changed():
        m.step, m.reached = 4, 4
        focus = m.resume_at
        if focus:
            m.card = next((i for i, c in enumerate(m.cards) if list(cards.identity(c)) == focus.get('identity')), 0)
            m.resume_at = None
        show_card()
    else:
        work.quick_check()


class M3DS_OT_do(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.do', 'Do', {'INTERNAL'}
    what: StringProperty()
    TIPS = {'help': 'stuck_tip', 'close_help': 'stuck_tip', 'save': 'save_tip'}       # the tips of the buttons that have one

    @classmethod
    def description(cls, context, properties):
        return t(cls.TIPS[properties.what]) if properties.what in cls.TIPS else ' '

    def execute(self, context):
        DO[self.what]()
        redraw()
        return {'FINISHED'}


class M3DS_OT_size(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.size', 'Text size', {'INTERNAL'}
    tip = 'text_size'
    n: IntProperty()

    def execute(self, context):
        look.set_size(self.n)
        flow.keep(text_size=self.n)
        redraw()
        return {'FINISHED'}


class M3DS_OT_upload(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.upload', 'Upload', {'INTERNAL'}
    what: StringProperty()
    package: StringProperty()

    @classmethod
    def description(cls, context, properties):
        return t('upload_tip_' + properties.what)

    def invoke(self, context, event):
        """Not handed in after all: asked first, as it puts the ZIP back in the list to hand in"""
        if self.what == 'undo':
            return context.window_manager.invoke_confirm(self, event, title=t('not_uploaded'), message=t('not_uploaded_ask'),
                                                         confirm_text=t('not_uploaded'), translate=False)
        return self.execute(context)

    def execute(self, context):
        flow.upload_action(self.what, self.package)
        redraw()
        return {'FINISHED'}


class M3DS_OT_hand_in(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.hand_in', 'Copy to USB', {'INTERNAL'}
    root: StringProperty()
    package: StringProperty()

    @classmethod
    def description(cls, context, properties):
        return t('usb_tip')

    @classmethod
    def poll(cls, context):
        return flow.handing() is None              # one copy at a time; the buttons are off while it goes on

    def execute(self, context):
        m = model.now
        m.trouble = None                           # what went wrong the last time does not stay on screen after a new try
        flow.hand_in(self.root, self.package)      # in a thread; flow._handed() shows the result and sets hand_failed ("Try again")
        redraw()
        return {'FINISHED'}


class M3DS_OT_ask(Told, bpy.types.Operator):
    """Turn to this person"""
    bl_idname, bl_label, bl_options = 'm3ds.ask', 'Person', {'INTERNAL'}
    n: IntProperty()

    def execute(self, context):
        flow.ask(self.n)
        redraw()
        return {'FINISHED'}


class M3DS_OT_pose(Told, bpy.types.Operator):
    """Go to the next or previous key pose"""
    bl_idname, bl_label, bl_options = 'm3ds.pose', 'Pose', {'INTERNAL'}
    next: BoolProperty()

    def execute(self, context):
        now, frames = context.scene.frame_current, sorted(pose_frames())
        to = next((f for f in frames if f > now), None) if self.next else next((f for f in reversed(frames) if f < now), None)
        if to is not None:
            context.scene.frame_set(to)
        return {'FINISHED'}


class M3DS_OT_play(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.play', 'Play', {'INTERNAL'}

    def execute(self, context):
        # Play or stop, from whichever strip the button is in: the timeline is the one that plays, and every strip is drawn again so
        # the button's words (Play / Stop) follow at once, also when the playing stops by itself
        window = look.main_window()
        area = look.areas(window).get('time') if window else None
        region = next((r for r in area.regions if r.type == 'WINDOW'), None) if area else None
        try:
            if region:
                with context.temp_override(window=window, area=area, region=region):
                    if window.screen.is_animation_playing:
                        bpy.ops.screen.animation_cancel(restore_frame=False)
                    else:
                        bpy.ops.screen.animation_play()
            elif window.screen.is_animation_playing:
                bpy.ops.screen.animation_cancel(restore_frame=False)
            else:
                bpy.ops.screen.animation_play()
        finally:
            for a in window.screen.areas:
                a.tag_redraw()
        return {'FINISHED'}


def unblock_text(why):
    """For a button that cannot be used now: what is wrong and what makes it work ('blocked_' + key), else the words on the button"""
    return t('blocked_' + why) if 'blocked_' + why in texts.TEXTS else t(why)


class M3DS_OT_blocked(Told, bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.blocked', 'Not now', {'INTERNAL'}
    why: StringProperty()

    @classmethod
    def description(cls, context, properties):
        return unblock_text(properties.why)

    def execute(self, context):
        self.report({'INFO'}, unblock_text(self.why))
        return {'CANCELLED'}


def mark(objects):
    """Outline these objects, by selecting them; nothing stays selected otherwise"""
    for o in bpy.context.view_layer.objects:
        o.select_set(o in objects)
    bpy.context.view_layer.objects.active = None


def mark_person(on):
    from .picture import person
    root, _ = person()
    mark({o for o in (root, *root.children_recursive) if o.type == 'MESH'} if on and root else set())


def show_card():
    """Stand on the open card's worst frame and outline what it is about"""
    m = model.now
    card = m.open_card if m.showing_cards else None
    if card is None:
        return mark(set())
    if flow.job and not m.preview:
        from . import desk
        desk.activity()
        with contextlib.suppress(OSError):
            desk.local(focus={'identity':list(cards.identity(card)), 'frame':card.frame})
        if card.who:
            m.asked = next((i for i,p in enumerate(m.people) if p.object == card.who),m.asked)
    if card.frame is not None:
        bpy.context.scene.frame_set(card.frame)
    wm = bpy.context.window_manager
    if needs_eyes(card) and not wm.m3ds_side and not m.no_auto_side and m.preview is None:
        wm.m3ds_side = True
    part = bpy.data.objects.get(f'{card.who}_{card.part}') or bpy.data.objects.get(card.object or '')
    if part:
        mark({part})
    else:
        mark_person(bool(card.who))


def needs_eyes(card):
    """Problems only a person can judge, against the video: then the video stands beside the camera view"""
    return card.group == 'eyes' or card.fix in ('compare', 'smooth', 'smooth_camera', 'choose_camera', 'place')


def pose_frames():
    from .picture import person
    return set(pose_tools.pose_frames(person()[1]))


def through_camera(on):
    from .picture import person
    area = look.areas().get('view')
    model.now.zoomed = False
    if not area:
        return
    view = area.spaces.active.region_3d
    if on:
        if bpy.context.scene.camera is None:
            return
        view.view_perspective = 'CAMERA'
        region = next(r for r in area.regions if r.type == 'WINDOW')
        with bpy.context.temp_override(window=look.main_window(), area=area, region=region):
            bpy.ops.view3d.view_center_camera()
    elif view.view_perspective == 'CAMERA':
        # start from the side, far enough to see both the person and the camera, so that where the camera stands is plain
        camera, (_, rig) = bpy.context.scene.camera, person()
        turn = Euler((math.radians(65), 0, (camera.matrix_world.to_euler('XYZ').z if camera else 0) + math.radians(70)))
        body = rig.matrix_world @ rig.pose.bones['pelvis'].head if rig and 'pelvis' in rig.pose.bones else Vector((0, 0, 1))
        view.view_perspective = 'PERSP'
        view.view_rotation = turn.to_quaternion()
        if camera:
            apart = (camera.matrix_world.translation - body).length
            view.view_location = body.lerp(camera.matrix_world.translation, .5)
            view.view_distance = max(6, apart * 1.5)
        else:
            view.view_location, view.view_distance = body, 6


def use_language():
    """Blender's own words follow (menus under Advanced, tooltips)"""
    view = bpy.context.preferences.view
    for code in ('zh_HANS', 'zh_CN') if texts.language == 'zh' else ('en_US',):
        try:
            view.language = code
            break
        except TypeError:
            continue
    view.use_translate_interface = view.use_translate_tooltips = True
    view.use_translate_new_dataname = False


def side_changed(self, context):
    look.side_by_side(self.m3ds_side)
    if not self.m3ds_side and model.now.showing_cards:
        model.now.no_auto_side = True


def set_video(self, context):
    camera = context.scene.camera
    if camera:
        camera.data.show_background_images = self.m3ds_video > 0
        for image in camera.data.background_images:
            image.alpha = self.m3ds_video / 100


def step_tip(n):
    """The tip of a step button: what the step is for, or what has to come first when it is still grey"""
    m = model.now
    if n == m.step:
        return t('step_here')
    if m.progress or m.preview or m.peek or m.inspecting:
        return t('step_wait_busy')
    if n > m.reached:
        return t('step_wait_open' if flow.job is None else 'step_wait_names')
    return t(f'step_tip_{n}') if n in (1, 2, 3, 4) else ' '


# ---------- The strips ----------


class Strip:
    bl_space_type, bl_region_type, bl_category, bl_label, bl_options = 'VIEW_3D', 'UI', 'Tool', '', {'HIDE_HEADER'}
    role = ''

    @classmethod
    def poll(cls, context):
        return look.is_simple() and look.role(context.screen, context.area) == cls.role


class M3DS_PT_bar(Strip, bpy.types.Panel):
    bl_idname, role = 'M3DS_PT_bar', 'bar'

    def draw(self, context):
        m, wm = model.now, context.window_manager
        row = self.layout.row()
        row.scale_y = BIG
        big = look.px(1) > 1.2          # large text: the bar is too narrow for every word, so only the step you are on keeps its name
        steps = row.row(align=True)
        steps.enabled = not (m.progress or m.preview or m.peek or m.inspecting)
        for n in (1, 2, 3, 4):
            part = steps.row(align=True)
            part.enabled = n <= m.reached
            words = f"{n} {t(f'step_{n}')}" if n == m.step or not big else str(n)
            part.operator('m3ds.step', text=words, icon_value=sign('good') if n < m.step else 0, emboss=n == m.step, translate=False).n = n
        row.separator()
        if m.step > 1 and m.progress is None:
            tools = row.row(align=True)
            tools.prop(wm, 'm3ds_view', expand=True, translate=False)
            slider = row.row()
            slider.scale_x = 1.0 if big else 1.6       # the words "Video overlay" and the number both fit
            slider.enabled = wm.m3ds_view == 'camera'
            slider.prop(wm, 'm3ds_video', text=t('video'), slider=True, translate=False)
            row.prop(wm, 'm3ds_side', text=t('side_by_side'), toggle=True, translate=False)
        else:
            row.label(text='')
        row.separator()
        end = row.row()
        if m.step > 1 and m.progress is None and not big:      # with large text there is no room; Ctrl+Z still works
            history = end.row(align=True)          # the same undo and redo as Ctrl+Z and Ctrl+Shift+Z, where a new person can see them
            history.enabled = not (m.preview or m.peek or m.inspecting)
            history.operator('ed.undo', text='', icon='LOOP_BACK')
            history.operator('ed.redo', text='', icon='LOOP_FORWARDS')
        end.operator('m3ds.language', text='', icon='WORLD', translate=False)      # a sign only: the tip says what a press does; also in Help, Settings
        end.operator('m3ds.do', text=t('help'), icon='QUESTION', depress=m.help, translate=False).what = 'close_help' if m.help else 'help'


class M3DS_PT_side(Strip, bpy.types.Panel):
    bl_idname, role = 'M3DS_PT_side', 'side'

    def draw(self, context):
        m = model.now
        if m.progress is not None:
            return checking(self.layout, context, m)
        room_for_now(self.layout, context)
        if coach_step():
            row = self.layout.row()
            row.alignment = 'RIGHT'
            row.operator('m3ds.do', text=t('skip_practice'), emboss=False, translate=False).what = 'end_practice'
        if m.trouble:
            trouble_box(self.layout, context, m)
        if m.restart:                                    # an update is in place: nothing else until Studio starts again
            return restart_box(self.layout, context, m)
        if m.help:
            return help_page(self.layout, context, m)
        from . import ui_work
        from . import desk
        if m.inspecting:
            return desk.op(self.layout, 'return', 'return_to_work', main=True)
        if m.peek:
            return desk.read_only(self.layout, context)
        if m.preview:
            return ui_work.deciding(self.layout, context, m)
        if m.compare:
            return ui_work.comparing(self.layout, context, m)
        if m.step == 3 and m.issues:
            return check(self.layout, context, m)
        (choose, prepare, ui_work.step, check)[m.step - 1](self.layout, context, m)


# ---------- What to do now: one line at the top of the side strip, in bigger letters (picture.py draws it) ----------

NOW_SIZE = 17


def now_text():
    """The one next thing to do, in a few words; in the first practice, with the step of the guide"""
    m = model.now
    if m.progress is not None or m.help or m.trouble or m.unfit:
        return ''
    n = len(m.to_fix)
    many = lambda key, **v: t(key + ('_1' if n == 1 else ''), n=n, **v)
    if m.step == 1:
        text = t('now_no_shots') if not m.shots else t('now_upload', n=len(m.uploads)) if m.uploads else t('now_choose')
    elif m.step == 2:
        text = t('now_name') if not m.all_named() else t('now_find', b=t('start_work'))
    elif m.preview:
        text = t('now_before', b=t('show_after')) if m.preview.shown == 'before' else t('now_keep', b=t('keep_recheck' if m.preview.card else 'keep'), c=t('drop'))
    elif m.compare:
        text = t('now_compare')
    elif m.step == 3 and not m.issues:
        text = t('now_tool') if m.page else many('now_fix_n', b=t('check_work')) if n else t('now_work', b=t('check_work'))
    else:
        result = m.result or {}
        if m.quick and m.issues:
            text = t('now_changed', b=t('quick_again')) if flow.changed() else many('now_quick_fix') if n else t('now_final', b=t('check_work'))
        elif m.quick:
            text = t('now_final', b=t('check_work'))
        elif not m.result:
            text = t('now_final', b=t('check_work'))
        elif flow.changed():
            text = t('now_changed', b=t('check_again'))
        elif result.get('outcome') == 'passed':
            text = t('practice_next' if m.practice else 'now_passed')
        else:
            text = many('now_fix_n', b=t('check_again')) if n else t('now_final', b=t('check_again'))
    step = coach_step()
    if step:                       # the guide says exactly which button, the one in red
        target = coach_target()
        label = 'keep_recheck' if target == 'keep' and m.preview.card else target
        text = t('coach_fix', b=t(target)) if target.startswith('fix_') else t('coach_name') if target == 'name' else t('coach_' + target, b=t(label))
        return t('coach', i=step, of=COACH_STEPS) + text
    return text


def now_lines(context):
    return wrap(now_text(), context.region.width - look.px(48), look.px(NOW_SIZE)) if now_text() else []


def room_for_now(layout, context):
    """Space at the top of the strip, as tall as the line will be"""
    lines = now_lines(context)
    if lines:
        col = layout.column()
        col.scale_y = (len(lines) * NOW_SIZE * 1.45 + 18) / 24
        col.label(text='')


# ---------- The guided first practice: the button to press next is red, with a hand ----------

COACH_STEPS = 6


def _coaching():
    m = model.now
    return m.practice and not flow.settings().get('coached')


def coach_target():
    """The key of the button the practice guide points at, or ''"""
    m = model.now
    if not _coaching() or m.progress is not None or m.help:
        return ''
    if m.step == 2:
        return 'start_work' if m.all_named() else 'name'
    if m.preview:
        return 'keep' if m.preview.shown == 'after' else ''
    if m.compare:
        return ''
    if m.issues and m.quick and m.to_fix:
        card = m.open_card
        if card is None:
            return ''
        return 'fix_' + card.fix if m.shown and card.fix else 'show_me'
    if m.step in (3, 4) and not m.to_fix and m.quick:
        return 'check_work'
    return ''


def coach_step():
    target = coach_target()
    return {'name': 1, 'start_work': 2, 'show_me': 3, 'keep': 5, 'check_work': 6}.get(target, 4 if target.startswith('fix_') else 0)


def end_practice():
    """Leave the guided practice for the list of real shots; the guide does not come back by itself"""
    if model.now.preview:
        from . import work
        work.preview_drop()
    if 'FINISHED' in bpy.ops.m3ds.step(n=1):
        coach_done()


def coach_done():
    if _coaching():
        flow.keep(coached=True)


def status_row(layout, text, status, icon):
    """Words on the left, the status with its sign on the right"""
    row = layout.row()
    row.label(text=text, translate=False)
    right = row.row()
    right.alignment = 'RIGHT'
    right.label(text=status, icon_value=sign(icon), translate=False)


def do(layout, key, what, **options):
    button(layout, key, 'm3ds.do', what=what, **options)


def details(layout, context, m, n, text, fold='details'):
    """The technical words, folded away. fold: 'details' for a card's, 'error_details' for an error's, so that opening one does
    not open the other"""
    row = layout.row()
    row.alignment = 'LEFT'
    shown = m.open == fold
    op = row.operator('m3ds.card', text=t('details'), icon='TRIA_DOWN' if shown else 'TRIA_RIGHT', emboss=False, translate=False)
    op.n, op.open = n, fold
    if shown:
        paragraph(layout, context, text[-1200:], inset=20)


def people_row(layout, m, words):
    """One button per person"""
    row = layout.row(align=True)
    row.scale_y = BIG
    for i, p in enumerate(m.people):
        row.operator('m3ds.ask', text=words(i, p), icon='RADIOBUT_ON' if i == m.asked else 'RADIOBUT_OFF', translate=False).n = i


def choose(layout, context, m):
    if m.unfit:
        heading(layout, t('unfit'), sign('bad'))
        for bad in m.unfit:
            box = layout.box()
            paragraph(box, context, pick(bad['text']), inset=20)
            paragraph(box, context, pick(bad['do']), inset=20)
        details(layout, context, m, m.card, '  '.join(b['details'] for b in m.unfit), 'error_details')
        do(layout, 'look_again', 'look_again', main=True)
        do(layout, 'make_help_file', 'help_file')            # what the coordinator needs to see why
        if m.helped:
            paragraph(layout, context, t('help_made', file=m.helped))
        return
    from . import desk
    coached = bool(flow.settings().get('coached'))
    if m.first or (not coached and not m.practice and all(s.status in ('new', 'broken') for s in m.shots)):
        about_studio(layout, context)
    if m.first:
        box = layout.box()
        heading(box, t('first_time'))
        paragraph(box, context, t('first_about'), inset=20)
        do(box, 'practice', 'practise', main=True)
        do(box, 'skip', 'skip_practice')
    ready_box(layout, context, m)
    desk.choose(layout, context, m)         # Continue and a returned version
    heading(layout, t('choose'))
    default_shot(m)
    sent_at = handed_in(m)
    if m.cut:
        paragraph(layout, context, t('cut') + ', '.join(m.cut))
    for bad in m.zips:
        box = layout.box()
        heading(box, t('zip_bad'), sign('bad'))
        paragraph(box, context, f"{bad['name']}: {pick(bad['text'])}", inset=20)
    if not m.shots:
        paragraph(layout, context, t('no_jobs'))
        do(layout, 'look_again', 'look_again', main=not m.first)
    else:
        shot_rows(layout, m, sent_at)
        shot = m.current
        if shot is not None and desk.matches(shot):
            shot_detail(layout, context, m, shot, sent_at.get(m.shot))
        do(layout, 'look_again', 'look_again')
    uploads_box(layout, context, m)             # handing in is the last step of the job: on screen, not under More
    choose_more(layout, context, m, sent_at)
    if not m.first and not coached:             # once it was done, the practice is in Help
        layout.separator()
        do(layout, 'practice', 'practise')
        paragraph(layout, context, t('practice_about'))


def choose_more(layout, context, m, sent_at):
    """Choose's More, folded until opened: the progress line, the search with its filters, read-only view, the hand-in by USB
    and the list of passed shots. Its title says how many ZIPs wait to be handed in"""
    from . import desk
    if not (m.shots or m.uploads or m.handed):
        return
    box = folded(layout, context.window_manager, 'm3ds_more', t('more_fold'))
    if box is None:
        return
    if m.shots:
        ready = sum(1 for s in m.shots if s.status == 'ready') - len(sent_at)
        paragraph(box, context, t('progress', n=len(m.shots), sent=len(sent_at), ready=ready, left=len(m.shots) - len(sent_at) - ready), inset=20)
    desk.search(box, context, m)
    shot = m.current
    if shot is not None and desk.matches(shot):
        desk.read_only_button(box, shot)
    desk.export_list(box, m)


def about_studio(layout, context):
    """What the tool is for, in a line and four pictures: Open, Fix, Check, Hand in"""
    paragraph(layout, context, t('purpose'))
    grid = layout.grid_flow(row_major=True, columns=4 if context.region.width >= look.px(400) else 2, even_columns=True, align=True)
    for icon, key in (('FILE_FOLDER', 'strip_open'), ('TOOL_SETTINGS', 'strip_fix'), ('CHECKMARK', 'strip_check'), ('EXPORT', 'strip_send')):
        grid.label(text=t(key), icon=icon, translate=False)


def ready_box(layout, context, m):
    """After a practice that passed: you are ready, and what is different with a real shot"""
    if m.practice and (m.result or {}).get('outcome') == 'passed':
        box = layout.box()
        heading(box, t('practice_ready_title'), sign('good'))
        paragraph(box, context, t('practice_ready_about'), inset=20)


def handed_in(m):
    """{index: time} of the passed shots whose ZIP was handed in (a job's state is read from the disk, so once per screen)"""
    found = {}
    for i, s in enumerate(m.shots):
        when = m.upload_state.get(s.job.package) if s.job and s.status == 'ready' else None     # read with the list (flow.refresh)
        if when:
            found[i] = when
    return found


def default_shot(m):
    """Until the person has chosen one, the shot to work on is selected: the one worked on last, else the first of the list in order"""
    from . import desk
    if m.picked or m.listed is m.shots or not m.shots:
        return
    m.listed = m.shots
    last = desk.continuing(m)
    shown = [i for i in desk.order(m.shots) if desk.matches(m.shots[i])]
    m.shot = next((i for i, s in enumerate(m.shots) if s is last), shown[0] if shown else m.shot)


def shot_rows(layout, m, sent_at):
    """The shots in the order to work on them (problems, working, new, ready); handed-in shots fold into one group when there are two or more"""
    from . import desk
    shown = [i for i in desk.order(m.shots) if desk.matches(m.shots[i])]
    folded = [i for i in shown if i in sent_at] if len(sent_at) >= 2 else []
    col = layout.column()

    def row(i):
        shot = m.shots[i]
        line = col.row(align=True)
        line.scale_y = BIG
        words = [shot.name, t('uploaded') if i in sent_at else t(shot.status)] + ([t('fix')] if shot.fix else [])
        line.operator('m3ds.shot', text='   '.join(words), icon_value=sign(STATUS_SIGN[shot.status]), translate=False).n = i
        line.label(text='', icon='TRIA_LEFT' if i == m.shot else 'BLANK1')

    for i in shown:
        if i not in folded or i == m.shot:
            row(i)
    if folded:
        open_group = m.drawer == 'handed_shots'
        item = col.operator('m3ds.desk', text=t('handed_group', n=len(folded)), icon='TRIA_DOWN' if open_group else 'TRIA_RIGHT', emboss=False, translate=False)
        item.action, item.arg = 'drawer', 'handed_shots'
        if open_group:
            for i in folded:
                if i != m.shot:
                    row(i)


def shot_detail(layout, context, m, shot, sent):
    """The chosen shot: where it came from, why it was sent back, the one button to open it, then its picture, score and the reviewer's notes"""
    from . import desk
    where = desk.source(shot)
    if where:
        paragraph(layout, context, t('from_site' if where == 'site' else 'from_usb'))
    if shot.fix:
        paragraph(layout, context, t('sent_back_about'))
    if shot.problem:
        paragraph(layout, context, pick(shot.problem))
    else:
        word = 'open_problems' if shot.status == 'problems' or (shot.fix and shot.status == 'new') else 'open_working' if shot.status == 'working' else 'open'
        # the blue Continue at the top is the same shot: one blue button for one thing to do
        do(layout, 'open', 'open_at', main=not m.first and desk.continuing(m) is not shot, text=t(word, shot=shot.name))
    desk.selected(layout, context, shot)
    last = ((shot.job.state.get('last') or {}) if shot.job else {}).get('score')
    if isinstance(last, (int, float)):
        paragraph(layout, context, t('last_score', n=f'{last:g}'))
    if sent:
        col = layout.column(align=True)
        col.label(text=t('uploaded_at', time=sent), icon='CHECKMARK', translate=False)
        op = col.operator('m3ds.upload', text=t('not_uploaded'), translate=False)
        op.what, op.package = 'undo', shot.name
    notes_box(layout, context, shot)


def copying_line(layout):
    """While ZIPs are being copied to a USB stick: how far, in place of the buttons. True when it is drawn"""
    going = flow.handing()
    if going is None:
        return False
    done, total = going
    row = layout.row(align=True)
    row.scale_y = MAIN
    row.enabled = False
    row.operator('m3ds.hand_in', text=t('usb_copying', pct=int(100 * done / total) if total else 0), icon='DISK_DRIVE', translate=False)
    return True


def usb_buttons(layout, context, m, package='', main=True):
    """One button per USB stick plugged in, or how to get one seen"""
    if copying_line(layout):
        return
    if not m.drives:
        paragraph(layout, context, t('usb_none'), inset=20)
        do(layout, 'look_again', 'look_again')
        return
    for i, d in enumerate(m.drives):
        key = 'usb_one' if package or len(m.uploads) == 1 else 'usb_all'
        button(layout, None, 'm3ds.hand_in', main=main and i == 0, icon='DISK_DRIVE',
               text=t(key, drive=d['name'], n=len(m.uploads)), root=d['root'], package=package)


def uploads_box(layout, context, m):
    """Passed shots whose ZIP still has to be handed in: copied onto a USB stick for the team leader"""
    if not m.uploads and not m.handed and flow.handing() is None:
        return
    layout.separator()
    box = layout.box()
    if m.handed:
        heading(box, m.handed, sign('good'))
        paragraph(box, context, t('handed_about'), inset=20)
    if not m.uploads:
        copying_line(box)                          # the last shot was marked as handed in, the copy still finishing
        return
    heading(box, t('to_upload', n=len(m.uploads)), sign('good'))
    paragraph(box, context, t('upload_about'), inset=20)
    usb_buttons(box, context, m)
    for item in m.uploads:                       # one line a ZIP: its name, its folder, and done
        row = box.row(align=True)
        row.label(text=item['zip'].name, icon='FILE_ARCHIVE', translate=False)
        op = row.operator('m3ds.upload', text='', icon='FILE_FOLDER', translate=False)
        op.what, op.package = 'show', item['package']
        op = row.operator('m3ds.upload', text=t('upload_done'), icon='CHECKMARK', translate=False)
        op.what, op.package = 'done', item['package']


def notes_box(layout, context, shot):
    """What the reviewer asked for, when the shot was sent back"""
    if not (shot and shot.fix and (shot.notes[0] or shot.marks)):
        return
    box = layout.box()
    heading(box, t('notes'), sign('warn'))
    for line in pick(shot.notes).splitlines():
        paragraph(box, context, line, inset=20)
    if flow.job and shot.job and flow.job.folder == shot.job.folder and m_active():
        from . import desk
        desk.review_notes(box, context, shot)
        more = folded(box, bpy.context.window_manager, 'm3ds_notes_more', t('more_fold'))       # open / done / ask for each note
        if more is not None:
            desk.review_status(more, context, shot)
    elif shot.marks:
        do(box, 'marks', 'marks')


def m_active():
    return model.now.step > 1


def people_tools(layout, context, m):
    """Add or remove a person, folded away: it belongs to naming the people (the buttons are the same as the ones in Fix)"""
    from . import desk
    shown = m.drawer == 'add_person'
    zh, en = texts.TEXTS['id_add_remove']
    box = layout.box()
    desk.op(box, 'drawer', zh, en, 'add_person', icon='TRIA_DOWN' if shown else 'TRIA_RIGHT')
    if not shown:
        return
    paragraph(box, context, t('id_add_about'), inset=20)
    button(box, None, 'm3ds.place', icon='ADD', text=t('id_add'), kind='person')
    if m.people:
        who = m.people[min(m.asked, len(m.people) - 1)].name or t('id_this_person')
        paragraph(box, context, t('id_remove_about', who=who), inset=20)
        button(box, None, 'm3ds.do', icon='REMOVE', text=t('id_remove', who=who), what='remove_here')


def remove_here():
    """Remove the person asked about, from Identify; the question goes on with the first person that is left"""
    m = model.now
    if m.peek or m.inspecting or m.progress is not None or m.preview or not m.people:
        return
    before = len(m.people)
    bpy.ops.m3ds.work(what='remove_person')        # the same press as in Fix: same guards, same Undo step
    if len(m.people) == before:
        return
    if m.people:
        flow.ask(0)
    else:
        bpy.context.window_manager.m3ds_who = ''


def prepare(layout, context, m):
    wm = context.window_manager
    unnamed = [i for i, p in enumerate(m.people) if not p.name]
    heading(layout, t('prepare'))
    from . import desk
    box = layout.box()
    for key, state in m.ready.items():           # what is wrong; all of them in Advanced tools
        if state == 'good' and not wm.m3ds_id_advanced:
            continue
        status_row(box, t(key), t({'good': 'ok', 'warn': 'look', 'bad': 'missing'}[state]), state)
    if m.people:
        good = m.all_named()
        status_row(box, t('names'), t('ok') if good else t('to_answer', n=len(unnamed)) if unnamed else t('look'), 'good' if good else 'warn')
    for key in m.lacks:
        paragraph(layout, context, t(key, **({'a': m.length[0], 'b': m.length[1]} if key == 'other_length' else {})))
    unknown = m.unknown_people
    for found in unknown:       # what a person needs and what was found, not only that the tool cannot read it
        paragraph(layout, context, t('unknown_person', name=found['name'], n=found['found'], missing=desk.part_words(found['missing'])))
    if unknown or any(key in m.lacks for key in ('kept', 'no_people')):
        do(layout, 'help_for_coordinator', 'help_file_blend', icon='HELP')      # one action when the tool cannot go on by itself
        if m.helped:
            paragraph(layout, context, t('help_made', file=m.helped))
            do(layout, 'show_folder', 'help_folder')
    if m.people:
        layout.separator()
        heading(layout, t('who'))
        if len(m.people) > 1:
            paragraph(layout, context, t('person_n', n=m.asked + 1, of=len(m.people)))
            people_row(layout, m, lambda i, p: str(i + 1))
        paragraph(layout, context, t('describe'))
        row = layout.row()
        row.scale_y = BIG
        row.prop(wm, 'm3ds_who', text='', icon='HAND' if coach_target() == 'name' else 'NONE', translate=False)
    desk.identify(layout, context)
    button(layout, 'play_video', 'm3ds.play', icon='PLAY')
    if not _coaching():         # the first practice shows only what it needs. Side by side is in the top bar
        people_tools(layout, context, m)
        checks = folded(layout, wm, 'm3ds_id_advanced', t('adv'))      # the shot checks: camera, floor, people, the original rigs
        if checks is not None:
            desk.inventory(checks, context)
    layout.separator()
    if m.same_names():
        blocked(layout, 'names_same')
    elif not unnamed:
        do(layout, 'start_work' if m.people else 'open_work', 'begin_work', main=True)
    elif m.people[m.asked].name:
        button(layout, 'next_person', 'm3ds.ask', main=True, n=next((i for i in unnamed if i > m.asked), unnamed[0]))
    else:
        blocked(layout, 'name_first')


_seen = {}


def _cached(name, key, make):
    """What is read from the disk for a screen is read once per change, not once per redraw (a job's state file is read afresh each time)"""
    if _seen.get(name, (object(), None))[0] != key:
        try:
            value = make()
        except OSError:
            value = None
        _seen[name] = (key, value)
    return _seen[name][1]


def _history_line(m):
    """'Your checks: 2 -> 4 -> 4.5 (+0.5)': the scores of this shot's checks so far, from two on"""
    job = flow.job
    if not (job and m.result):
        return ''
    from . import checks
    scores = _cached('history', (str(job.folder), m.result.get('started'), m.result.get('score')), lambda: checks.history(job)) or []
    if len(scores) < 2:
        return ''
    line = ' → '.join(f'{s:g}' for s in scores)
    return t('history', list=line + (f'  ({scores[-1] - scores[-2]:+g})' if scores[-1] != scores[-2] else ''))


def trouble_box(layout, context, m):
    """Why the last thing did not work: what happened and what to do (the words of the message), then one way out, a help file for the
    coordinator; when the USB copy failed, the "Try again" button of Finish is the way out. For the strip's panel to draw in place of its own box"""
    box = layout.box()
    heading(box, t('trouble'), sign('bad'))
    paragraph(box, context, pick(m.trouble['text']), inset=20)
    if not m.hand_failed and not m.help:
        paragraph(box, context, t('trouble_help'), inset=20)
        do(box, 'fix_help_file', 'help')
    if m.trouble['details']:
        details(box, context, m, m.card, m.trouble['details'], 'error_details')


def hand_in_buttons(layout, context, m, package, main):
    """usb_buttons, saying "Try again" when the last copy of this shot did not work"""
    if m.hand_failed not in (package, '*') or not m.drives or flow.handing() is not None:
        return usb_buttons(layout, context, m, package=package, main=main)
    for i, d in enumerate(m.drives):
        button(layout, None, 'm3ds.hand_in', main=main and i == 0, icon='DISK_DRIVE', text=t('usb_retry', drive=d['name']), root=d['root'], package=package)


def passed_block(layout, context, m, result):
    """The check passed and the ZIP is made: what it is, then the one thing to do next"""
    if m.practice:
        heading(layout, t('practice_done'), sign('good'))
        paragraph(layout, context, t('practice_next'))
        button(layout, 'choose_real', 'm3ds.step', main=True, n=1)
        return
    job = flow.job
    heading(layout, t('zip_ready'), sign('good'))
    score = result.get('score')
    line = t('zip_line', zip=result.get('zip') or (job.package + '.zip' if job else ''), size=f"{result.get('zip_bytes', 0) / 1e6:.1f}")
    paragraph(layout, context, line + (f"  ·  {t('score_of', n=f'{score:g}')}" if isinstance(score, (int, float)) else ''), inset=12)
    if not job:
        return
    record = _cached('handed', (str(job.folder), m.handed, len(m.uploads), m.stale, result.get('started')),
                     lambda: upload.handed_record(flow.bundle, job, soon=True))
    if m.handed:
        paragraph(layout, context, m.handed)
        paragraph(layout, context, t('handed_about'))
    elif record:
        heading(layout, t('handed_to', drive=record['to'], time=record['at']) if record['to'] else t('handed_by_hand', time=record['at']), sign('good'))
    else:
        paragraph(layout, context, t('zip_where'))
    done = bool(m.handed or record)
    if done:
        button(layout, 'next_shot', 'm3ds.step', main=True, n=1)
    hand_in_buttons(layout, context, m, job.package, main=not done)
    do(layout, 'show_folder', 'folder', icon='FILE_FOLDER')


def finish_details(layout, context, m, result):
    """The checker's own words about this check and the version of the work that was checked, folded away"""
    from . import storage
    shown = m.open == 'zipdetails'
    row = layout.row()
    row.alignment = 'LEFT'
    op = row.operator('m3ds.card', text=t('details'), icon='TRIA_DOWN' if shown else 'TRIA_RIGHT', emboss=False, translate=False)
    op.n, op.open = m.card, 'zipdetails'
    if shown:
        text = f"{flow.job.package} · {result.get('outcome')} · {storage.revision(m.checked_stamp)}"
        paragraph(layout, context, text, inset=20)


def check(layout, context, m):
    from . import ui_work
    notes_box(layout, context, next((s for s in m.shots if flow.job and s.name == flow.job.package), None))
    if m.quick:
        if m.step == 4:
            heading(layout, t('finish_title'))
            paragraph(layout, context, t('quick_about'))
            if m.to_fix:
                do(layout, 'to_problems', 'issues', text=t('to_problems', n=len(m.to_fix)), main=True)
            ui_work.check_button(layout, m, main=not m.to_fix)
            return
        return ui_work.quick(layout, context, m, card_list, status_row, sign)
    ui_work.said(layout, context)
    n, result = len(m.to_fix), m.result or {}
    outcome, old = result.get('outcome'), flow.changed()
    if flow.job and outcome:
        v = sum(1 for x in m.local.get('bookmarks', []) if not x.get('done') and x.get('kind') != 'intent')
        if v:
            paragraph(layout, context, t('flags_open', n=v), inset=12)
    if m.cancelled:
        paragraph(layout, context, t('was_cancelled'))
    if not outcome:
        heading(layout, t('not_checked'))
        paragraph(layout, context, t('not_checked_about'))
        ui_work.check_button(layout, m)
        return
    if old:
        paragraph(layout, context, t('stale'))
    if outcome == 'unfinished':
        heading(layout, t('unfinished'), sign('bad'))
        paragraph(layout, context, pick([result['zh'], result['en']]) if result.get('zh') else t('left_out'))
        more = result.get('details') or '  '.join(result.get('left_out') or [])
        if more:
            details(layout, context, m, m.card, more, 'error_details')
    elif outcome == 'passed' and not old:
        passed_block(layout, context, m, result)
    if old or outcome == 'unfinished':
        do(layout, 'check_again', 'check', main=True)
    if n or outcome != 'unfinished':
        heading(layout, t('count_0') if not n else t('count_1') if n == 1 else t('count_n', n=n), sign('bad' if n else 'good'))
    card_list(layout, context, m)
    points, total = cards.score(m.report or {})
    if total is not None:
        box = layout.box()
        heading(box, t('score', n=f'{total:g}'))
        history = _history_line(m)
        if history:
            paragraph(box, context, history, inset=20)
        grid = box.grid_flow(row_major=True, columns=2, even_columns=True, align=False)
        for part, got in points:
            if got is not None:
                status_row(grid, t(part), f'{got:g}', 'good' if got >= 5 else 'warn' if got >= 4 else 'bad')
        paragraph(box, context, t('score_legend'), inset=20)
    if outcome == 'passed':
        paragraph(layout, context, t('no_proof'))
    if flow.job:
        marks(layout, context, m)
    if not (old or outcome == 'unfinished'):
        do(layout, 'check_again', 'check')
    if outcome == 'problems':
        paragraph(layout, context, t('zip_blocked'))      # a plain line, not a button: it has nothing to press
    if flow.job and outcome != 'unfinished' and not m.practice:
        finish_details(layout, context, m, result)


def marks(layout, context, m):
    """The tasker's own notes on frames, and looking at every pose again: one fold, closed until opened"""
    from . import desk
    n = sum(1 for x in m.local.get('bookmarks', []) if not x.get('done'))
    box = folded(layout, context.window_manager, 'm3ds_marks', t('marks_fold', n=n) if n else t('marks_fold_0'))
    if box is None:
        return
    desk.bookmarks(box)
    desk.op(box, 'revisit', 'revisit')


def related(cards_):
    """{i of a must-fix card: [j of warnings about the same person with the same fix]}: shown inside it, never left out"""
    found = {}
    for j, c in enumerate(cards_):
        if c.level != 'warn' or not c.fix or not c.who:
            continue
        i = next((i for i, f in enumerate(cards_) if f.level == 'fail' and f.who == c.who and f.fix == c.fix
                  and f.part == c.part and set(f.frames).intersection(c.frames)), None)
        if i is not None:
            found.setdefault(i, []).append(j)
    return found


def coordinator_text(m, card, also=()):
    """One problem in words for the coordinator, in both languages, with the tool's own words: pasted into a message, nothing is typed by hand"""
    v = flow.bundle.version
    lines = [f"Ybtianke Studio {v.get('tool', '')} / checker {v.get('qc', '')}"]
    if flow.job:
        lines.append(f'Shot: {flow.job.package}')
    lines += [f'Problem: {card.id}', f'EN: {card.title[1]} - {card.text[1]}', f'ZH: {card.title[0]} - {card.text[0]}']
    if card.who:
        lines.append(f"Person: {m.names().get(card.who) or card.who}")
    if card.frames:
        lines.append(f'Frames: {cards.frames_text(card.frames)}')
    lines += [f'Checker: {c.id}: {c.message}' for c in (card, *also)]
    return '\n'.join(lines)


def card_list(layout, context, m):
    """The problems in three groups: to fix (everything that stops the ZIP is here), to look at yourself, and what the work did not cause
    (closed: one line, until it is opened). One card is open; the arrows go through the groups that are shown"""
    inside = related(m.cards)
    folded = {j for js in inside.values() for j in js}
    if m.card in folded:
        m.card = next(i for i, js in inside.items() if m.card in js)
    part = {s: [i for i, c in enumerate(m.cards) if i not in folded and cards.section(c) == s] for s in cards.SECTIONS}
    opened = bool(m.show_others) or (not m.quick and (m.result or {}).get('outcome') == 'unfinished')
    visible = part['fix'] + part['look'] + (part['other'] if opened else [])
    if visible and m.card not in visible:
        m.card = visible[0]
    if len(visible) > 1:
        at = visible.index(m.card)
        row = layout.row(align=True)
        row.scale_y = BIG
        row.operator('m3ds.card', text='', icon='TRIA_LEFT').n = visible[at - 1]
        row.label(text=t('finding_n', n=at + 1, of=len(visible)), translate=False)
        row.operator('m3ds.card', text='', icon='TRIA_RIGHT').n = visible[(at + 1) % len(visible)]
    for name in cards.SECTIONS:
        shown = part[name]
        if not shown:
            continue
        if name == 'look':
            layout.label(text=t('group_look', n=len(shown)), icon='HIDE_OFF', translate=False)
        elif name == 'other':
            row = layout.row()
            row.alignment = 'LEFT'
            row.operator('m3ds.card', text=t('group_other', n=len(shown)), icon='TRIA_DOWN' if opened else 'TRIA_RIGHT', emboss=False,
                         translate=False).open = 'others'
            if not opened:
                continue
            paragraph(layout, context, t('group_other_about'), inset=20)
        for i in shown:
            if i == m.card:
                draw_card(layout, context, m, i, m.cards[i])
            else:
                card = m.cards[i]
                row = layout.row()
                row.scale_y = BIG
                look = cards.section(card) == 'look'
                row.operator('m3ds.card', text=pick(card.title), translate=False, **({'icon': 'HIDE_OFF'} if look else {'icon_value': sign('bad' if card.level == 'fail' else 'warn')})).n = i


LABEL = {'you': 'improve', 'tool': 'by_tool', 'eyes': 'by_eye', 'video': 'from_video'}


def draw_card(layout, context, m, i, card):
    box = layout.box()
    must = card.level == 'fail' and card.group in ('you', 'tool')
    if cards.section(card) == 'look':
        box.label(text=pick(card.title), icon='HIDE_OFF', translate=False)
    else:
        heading(box, pick(card.title), sign('bad' if card.level == 'fail' else 'warn'))
    paragraph(box, context, pick(card.text), inset=20)
    cost = ((m.report or {}).get('dimensions') or {}).get(card.score_part) if card.score_part else None
    cost = cost if cost and cost.get('score') is not None and cost['score'] < 5 else None      # nothing is lost at 5: no cost to show
    note = t('must_fix' if must else LABEL[card.group]) + ('。' if texts.language == 'zh' else '. ')
    paragraph(box, context, note + (t('costs', part=t(card.score_part), n=f"{cost['score']:g}") if cost else ''), inset=20)
    # floating, clipping and a person out of place have a fix of one click: it is the blue button even on a warning
    first = (must or card.fix in ('feet_on_floor', 'object_down', 'clip', 'place')) and not flow.changed() and coach_target() != 'show_me'
    if card.fix in ('name_people', 'prepare'):
        button(box, 'fix_' + card.fix, 'm3ds.step', main=first, n=2)
    elif card.fix == 'check_again':
        do(box, 'fix_check_again', 'check', main=first)
    elif card.fix == 'help_file':
        do(box, 'fix_help_file', 'help', main=first)
    elif card.fix:
        button(box, 'fix_' + card.fix, 'm3ds.work', main=first, what='fix', arg=card.fix)
    also = [m.cards[j] for j in related(m.cards).get(i, [])]
    if also:
        box.label(text=t('related_notes', n=len(also)), icon='INFO', translate=False)
    row = box.row()
    if card.frame is not None:              # one button: Show me, or the whole picture again once zoomed in
        if model.now.zoomed and coach_target() != 'show_me':
            button(row, 'whole_picture', 'm3ds.whole')
        else:
            button(row, 'show_me', 'm3ds.show')
    button(row, 'how_to', 'm3ds.card', n=i, open='how')
    if m.open == 'how':
        if card.why != card.text:
            paragraph(box, context, pick(card.why), inset=20)
        for k, step in enumerate(card.do, 1):
            paragraph(box, context, f'{k}. {pick(step)}', inset=20)
        if card.level == 'fail':
            paragraph(box, context, t('cant_fix_about'), inset=20)
            do(box, 'cant_fix', 'help')
    details(box, context, m, i, '\n'.join(f'{c.id}: {c.message}' for c in (card, *also)))
    if m.open == 'details':
        copied = m.copied_card == card.id
        op = box.operator('m3ds.card', text=t('copied_for_coordinator' if copied else 'copy_for_coordinator'), icon='CHECKMARK' if copied else 'COPYDOWN',
                          translate=False)
        op.n, op.open = i, 'copy'


def restart_box(layout, context, m):
    """After an update is installed: the code running is not the code on the disk any more, so the one thing left is to start again"""
    box = layout.box()
    heading(box, t('restart', version=m.restart), sign('good'))
    paragraph(box, context, t('restart_about'), inset=20)
    do(box, 'restart_now', 'restart_now', main=True)


def help_page(layout, context, m):
    """Help: the guide, the practice again, a help file for the coordinator, offline updates, the versions"""
    wm = context.window_manager
    heading(layout, t('help'))
    if m.restart:
        return restart_box(layout, context, m)
    row = layout.row(align=True)
    row.scale_y = BIG
    row.operator('m3ds.do', text=t('open_guide'), icon='HELP', translate=False).what = 'guide'
    if m.preview:
        do(layout, 'back', 'close_help', main=True)
        return
    row.operator('m3ds.do', text=t('practice_again'), icon='PLAY', translate=False).what = 'practise'
    # a help file for the coordinator: the one thing to do when stuck. What goes in it is folded inside
    box = layout.box()
    heading(box, t('help_file'))
    paragraph(box, context, t('help_file_about'), inset=20)
    do(box, 'make_help_file', 'help_file')
    if m.helped:
        paragraph(box, context, t('help_made', file=m.helped), inset=20)
        do(box, 'show_folder', 'help_folder')
    inside = folded(box, wm, 'm3ds_fold_helpfile', t('help_inside'))
    if inside is not None:
        if flow.job:
            inside.prop(wm, 'm3ds_help_video', text=t('help_video'), translate=False)
            inside.prop(wm, 'm3ds_help_blend', text=t('help_blend'), translate=False)
        for item in m.help_contents:
            paragraph(inside, context, item, inset=20)
    # Settings: text size and language, set once
    box = folded(layout, wm, 'm3ds_fold_settings', t('settings'))
    if box is not None:
        box.label(text=t('text_size'), icon='SMALL_CAPS', translate=False)
        row = box.row(align=True)
        for n in look.SIZES:
            row.operator('m3ds.size', text=f'{n}%', depress=round(look.SIZE * 100) == n, translate=False).n = n
        box.label(text=t('language'), icon='WORLD', translate=False)
        row = box.row(align=True)
        for code, name in texts.LANGUAGES.items():
            row.operator('m3ds.language', text=name, depress=code == texts.language, translate=False).code = code
    # Updates: folded, unless one is waiting to be installed
    new = next((u for u in m.updates if u['new']), None)
    if new:
        box = layout.box()
        heading(box, t('updates'))
    else:
        box = folded(layout, wm, 'm3ds_fold_updates', t('updates'))
    if box is not None:
        if new:
            paragraph(box, context, t('update_ready', version=new['version']), inset=20)
            do(box, 'install_update', 'install_update', main=True)
        else:
            paragraph(box, context, t('no_update'), inset=20)
        for u in m.updates:
            if u['text']:
                paragraph(box, context, f"{u['name']}: {pick(u['text'])}", inset=20)
        if m.previous:
            do(box, 'go_back_to', 'go_back', text=t('go_back_to', version=m.previous))
        do(box, 'look_again', 'look_updates')
    # About: versions, keys, why inputs are locked, Full Blender, and the timing tool for the team
    box = folded(layout, wm, 'm3ds_fold_about', t('about_fold'))
    if box is not None:
        v = flow.bundle.version
        paragraph(box, context, t('versions', tool=v.get('tool'), qc=v.get('qc'), blender=v.get('blender'), ffmpeg=v.get('ffmpeg')), inset=20)
        paragraph(box, context, t('keys_about'), inset=20)
        paragraph(box, context, t('locked_inputs'), inset=20)
        box.separator()
        paragraph(box, context, t('advanced_about'), inset=20)
        do(box, 'advanced', 'advanced')
        from . import desk
        desk.effort_panel(box)


def checking(layout, context, m):
    p = m.progress
    heading(layout, t({'help': 'making_help', 'update': 'updating', 'start': 'starting', 'list': 'listing', 'open': 'opening', 'quick': 'quick_running', 'fix': 'fixing', 'frame':'reading_still', 'import':'reading_model', 'look': 'getting_poses'}.get(p['kind'], 'checking')))
    box = layout.box()
    if p['stage']:
        name = t('stage_' + p['stage'], **({'a': p['done'], 'b': p['total']} if p['stage'] == 'render' else {}))
        paragraph(box, context, t('stage', n=p['n'], of=p['of'], name=name), inset=20)
        row = box.row()
        row.scale_y = 1.2
        row.progress(factor=p['done'] / p['total'] if p.get('total') else 0, text='')
    else:
        paragraph(box, context, t('starting_about'), inset=20)
    box.label(text=t('time_passed', time=f"{p['seconds'] // 60}:{p['seconds'] % 60:02d}"), translate=False)
    if p['stage'] == 'render' and p.get('eta'):
        eta = int(p['eta'])
        layout.label(text=t('eta_seconds', n=eta) if eta < 90 else t('eta_minutes', n=round(eta / 60)), translate=False)
    if p['kind'] in ('open', 'check', 'quick', 'fix', 'import', 'frame', 'look'):
        paragraph(layout, context, t('cancel_safe'))
        if flow.cancelling():
            blocked(layout, 'cancelling')
        else:
            do(layout, 'cancel', 'cancel', icon='X')


class M3DS_PT_buttons(Strip, bpy.types.Panel):
    bl_idname, role = 'M3DS_PT_buttons', 'buttons'

    def draw(self, context):
        layout = self.layout
        row = layout.row(align=True)
        row.scale_y = BIG
        row.enabled = model.now.progress is None and flow.job is not None
        row.operator('m3ds.pose', text=t('prev_pose'), icon='PREV_KEYFRAME', translate=False).next = False
        playing = context.screen.is_animation_playing
        row.operator('m3ds.play', text=t('stop' if playing else 'play'), icon='PAUSE' if playing else 'PLAY', translate=False)
        row.operator('m3ds.pose', text=t('next_pose'), icon='NEXT_KEYFRAME', translate=False).next = True
        scene = context.scene
        sec = (scene.frame_current - scene.frame_start) * scene.render.fps_base / scene.render.fps
        layout.label(text=t('frame', n=scene.frame_current) + f' / {scene.frame_end}    {sec:.2f} s', translate=False)


def draw_top(self, context):
    """Blender's top bar: the tool's name, the shot and when it was last saved"""
    layout, m = self.layout, model.now
    right = context.region.alignment == 'RIGHT'
    if not look.is_simple():
        if right:
            layout.operator('m3ds.simple', text=t('simple'), icon='BACK', translate=False)
        _blender_top(self, context)
    elif not right:
        name = t('practice_shot') if m.practice else flow.job.package if flow.job else f"{m.peek} ({t('read_only_tag')})" if m.peek else ''
        layout.label(text='  ' + t('product') + (f'   ·   {name}' if name else ''), translate=False)
    else:
        if m.unsaved:
            layout.label(text=t('unsaved') + '  ', icon_value=sign('bad'), translate=False)
        elif saved_text():
            layout.label(text=saved_text() + '  ', translate=False)
        if flow.job and not (m.peek or m.inspecting):
            save = layout.row()
            save.enabled = flow.can_change()
            save.operator('m3ds.do', text=t('save_now'), icon='FILE_TICK', translate=False).what = 'save'


def saved_text():
    """When the work was saved, in words: "Saved just now", "Saved 5 min ago", the time of day after an hour; "Unsaved changes" when
    something was changed since. Empty when nothing is open to save"""
    m = model.now
    job = flow.job
    if job is None:
        return t('saved', time=m.saved) if m.saved and m.step > 1 else ''      # sample screens: only the time
    if bpy.data.is_dirty and not (m.peek or m.inspecting):
        return t('unsaved_changes')
    try:
        written = job.blend.stat().st_mtime
    except OSError:
        return ''
    minutes = int((time.time() - written) // 60)
    if minutes < 1:
        return t('saved_now')
    return t('saved_ago', n=minutes) if minutes < 60 else t('saved', time=m.saved or time.strftime('%H:%M', time.localtime(written)))


_label = ['']


def _clock():
    """Every few seconds: the top bar only redraws on its own when something happens in it, so a changed saved note is pushed out"""
    try:
        text = (model.now.unsaved, saved_text())
        if text != _label[0]:
            _label[0] = text
            redraw()
    except Exception:      # noqa: BLE001 - a timer that raises is dropped by Blender, and the note would stand still
        pass
    return 5.0


_blender_top = None
_items = {}      # Blender needs the strings of a changing list to stay alive


def view_items(self, context):
    _items['view'] = [('camera', t('camera_view'), '', 0), ('free', t('free_view'), '', 1)]
    return _items['view']


def tab_items(self, context):
    _items['tab'] = [(k, t(k), '', i) for i, k in enumerate(('people', 'room', 'camera'))]
    return _items['tab']


def named(self, context):
    flow.name_typed(self.m3ds_who.strip())


classes = (M3DS_OT_step, M3DS_OT_language, M3DS_OT_size, M3DS_OT_whole, M3DS_OT_upload, M3DS_OT_hand_in, M3DS_OT_advanced, M3DS_OT_simple, M3DS_OT_shot, M3DS_OT_card, M3DS_OT_show, M3DS_OT_do, M3DS_OT_ask, M3DS_OT_pose, M3DS_OT_play,
           M3DS_OT_blocked, M3DS_PT_bar, M3DS_PT_side, M3DS_PT_buttons)


_keymaps = []


def _keys():
    """Up and Down go from pose to pose; Space, Left, Right, Ctrl+Z and Ctrl+S are Blender's own"""
    config = bpy.context.window_manager.keyconfigs.addon
    for name, space in (('3D View', 'VIEW_3D'), ('Dopesheet', 'DOPESHEET_EDITOR')) if config else ():
        keymap = config.keymaps.new(name=name, space_type=space)
        for key, forward in (('UP_ARROW', True), ('DOWN_ARROW', False)):
            item = keymap.keymap_items.new('m3ds.pose', key, 'PRESS', repeat=True)
            item.properties.next = forward
            _keymaps.append((keymap, item))


FOLDS = ('m3ds_marks', 'm3ds_fold_helpfile', 'm3ds_fold_settings', 'm3ds_fold_updates', 'm3ds_fold_about')     # closed until opened


def register():
    global _blender_top
    from . import desk
    desk.register()
    for c in classes:
        bpy.utils.register_class(c)
    wm = bpy.types.WindowManager
    # SKIP_SAVE: what the tasker typed is kept with the job, not in the .blend
    wm.m3ds_who = StringProperty(maxlen=60, options={'SKIP_SAVE', 'TEXTEDIT_UPDATE'}, update=named)
    wm.m3ds_tab = EnumProperty(items=tab_items, options={'SKIP_SAVE'})
    wm.m3ds_view = EnumProperty(items=view_items, options={'SKIP_SAVE'}, update=lambda self, context: through_camera(self.m3ds_view == 'camera'))
    wm.m3ds_help_video = BoolProperty(default=False, options={'SKIP_SAVE'})
    wm.m3ds_help_blend = BoolProperty(default=False, options={'SKIP_SAVE'})
    wm.m3ds_side = BoolProperty(default=False, options={'SKIP_SAVE'}, update=side_changed)
    wm.m3ds_all_tools = BoolProperty(default=False, options={'SKIP_SAVE'})
    # the folded sections: closed at the start, then open or closed as left while Blender runs
    wm.m3ds_advanced = BoolProperty(default=False, options={'SKIP_SAVE'})
    wm.m3ds_id_advanced = BoolProperty(default=False, options={'SKIP_SAVE'}, update=_checks_opened)
    wm.m3ds_more = BoolProperty(default=False, options={'SKIP_SAVE'}, update=_more_changed)
    wm.m3ds_notes_more = BoolProperty(default=False, options={'SKIP_SAVE'})
    for key in FOLDS:
        setattr(wm, key, BoolProperty(default=False, options={'SKIP_SAVE'}))
    wm.m3ds_video = FloatProperty(default=40, min=0, max=100, precision=0, subtype='PERCENTAGE', options={'SKIP_SAVE'}, update=set_video)
    _keys()
    if bpy.types.TOPBAR_HT_upper_bar.draw is not draw_top:      # registered twice: draw_top must not end up calling itself
        _blender_top = bpy.types.TOPBAR_HT_upper_bar.draw
    bpy.types.TOPBAR_HT_upper_bar.draw = draw_top
    if not bpy.app.timers.is_registered(_clock):
        bpy.app.timers.register(_clock, first_interval=5.0, persistent=True)


def unregister():
    from . import desk
    desk.unregister()
    while _keymaps:
        keymap, item = _keymaps.pop()
        keymap.keymap_items.remove(item)
    if bpy.app.timers.is_registered(_clock):
        bpy.app.timers.unregister(_clock)
    if _blender_top is not None:
        bpy.types.TOPBAR_HT_upper_bar.draw = _blender_top
    for key in ('m3ds_who', 'm3ds_tab', 'm3ds_view', 'm3ds_video', 'm3ds_side', 'm3ds_all_tools', 'm3ds_help_video', 'm3ds_help_blend',
                'm3ds_advanced', 'm3ds_id_advanced', 'm3ds_more', 'm3ds_notes_more', *FOLDS):
        delattr(bpy.types.WindowManager, key)
    for c in reversed(classes):
        bpy.utils.unregister_class(c)
