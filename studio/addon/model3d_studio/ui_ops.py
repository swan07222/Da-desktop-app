"""ui.py's buttons: the operators of the four screens, what they do, the view and the tool's language."""

from __future__ import annotations

import contextlib
import math
import time

import bpy
from bpy.props import BoolProperty, IntProperty, StringProperty

from mathutils import Euler, Vector

from . import cards, flow, look, model, pose_tools, texts
from .flow import redraw
from .texts import t
from . import ui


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
        return context.window_manager.invoke_confirm(
            self, event, title=t('full_title'), message=t('full_warn'), confirm_text=t('full_go'), translate=False
        )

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
        model.now.picked = True  # the list is not put in order again under the person's hand (see choose)
        redraw()
        return {'FINISHED'}


class M3DS_OT_card(Told, bpy.types.Operator):
    """Open a card, or its How to or Details"""

    bl_idname, bl_label, bl_options = 'm3ds.card', 'Card', {'INTERNAL'}
    n: IntProperty()
    open: StringProperty()

    def execute(self, context):
        m = model.now
        if self.open == 'others':  # the list of problems that do not come from the tasker's work: open or closed
            m.show_others = not m.show_others
            if not m.show_others and 0 <= m.card < len(m.cards) and cards.section(m.cards[m.card]) == 'other':
                m.card = next((i for i, c in enumerate(m.cards) if cards.section(c) != 'other'), m.card)
            redraw()
            return {'FINISHED'}
        if self.open == 'copy':  # the problem in words for the coordinator, on the clipboard
            if 0 <= self.n < len(m.cards):
                also = [m.cards[j] for j in ui.related(m.cards).get(self.n, [])]
                context.window_manager.clipboard = ui.coordinator_text(m, m.cards[self.n], also)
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
            if not bpy.app.timers.is_registered(_flashing):  # a second press only starts the flash again
                bpy.app.timers.register(_flashing, first_interval=0.04)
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


FLASH = 1.6  # seconds


def _flashing():
    m = model.now
    view = look.areas().get('view')
    if view:
        view.tag_redraw()
    if not m.flash or time.monotonic() - m.flash[1] > FLASH:
        m.flash = None
        return None
    return 0.04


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
    meshes = (
        [part]
        if part and part.type == 'MESH'
        else [o for o in ((root, *root.children_recursive) if root else ()) if o.type == 'MESH' and not o.hide_render]
    )
    if not meshes:
        return None
    depsgraph = bpy.context.evaluated_depsgraph_get()
    points = [
        e.matrix_world @ Vector(c) for e in (o.evaluated_get(depsgraph) for o in meshes[:20]) for c in e.bound_box
    ]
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
    view.view_camera_offset = ((p.x - 0.5) / 2.2, (p.y - 0.5) / 2.2)  # a first guess; _centre puts it right once drawn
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
        zoomfac = (math.sqrt(2) + view.view_camera_zoom / 50) ** 2 / 4  # Blender's own scale of the camera view
        ox, oy = view.view_camera_offset
        view.view_camera_offset = (ox + dx / (zoomfac * region.width), oy + dy / (zoomfac * region.width))
        area.tag_redraw()
        return 0.05

    bpy.app.timers.register(centre, first_interval=0.05)


# button -> what it does; the work is in flow.py
DO = {
    'look_again': flow.look_again,
    'open': flow.open_shot,
    'practise': flow.practise,
    'skip_practice': flow.skip_practice,
    'marks': flow.show_marks,
    'check': flow.check,
    'cancel': flow.cancel,
    'folder': flow.show_finished,
    'help': flow.open_help,
    'close_help': flow.close_help,
    'guide': flow.open_guide,
    'help_folder': flow.show_help_folder,
    'help_file': lambda: flow.make_help_file(
        bpy.context.window_manager.m3ds_help_video, bpy.context.window_manager.m3ds_help_blend
    ),
    'begin_work': lambda: begin_work(),
    'issues': lambda: show_issues(),
    'end_practice': lambda: ui.end_practice(),
    'advanced': lambda: bpy.ops.m3ds.advanced('INVOKE_DEFAULT'),
    'install_update': flow.install_update,
    'go_back': flow.go_back,
    'look_updates': flow.look_for_updates,
    'save': lambda: save_work(),
    'open_at': lambda: open_at(),
    'help_file_blend': lambda: flow.make_help_file(False, True),
    'remove_here': lambda: ui.remove_here(),
    'restart_now': flow.restart_now,
}


def save_work():
    """The Save button of the top bar: the same save as the one every minute (and Ctrl+S)"""
    if flow.job and flow.can_change():
        flow.save()


def open_at():
    """Open a shot that was begun where its work is, as Continue does: Identify only when a name is still missing"""
    from . import desk

    shot = model.now.current
    if (
        shot
        and shot.job
        and not shot.job.problem
        and flow.goes_on(shot)
        and not (flow.job and flow.job.folder == shot.job.folder)
    ):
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
    TIPS = {'help': 'stuck_tip', 'close_help': 'stuck_tip', 'save': 'save_tip'}  # the tips of the buttons that have one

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
            return context.window_manager.invoke_confirm(
                self,
                event,
                title=t('not_uploaded'),
                message=t('not_uploaded_ask'),
                confirm_text=t('not_uploaded'),
                translate=False,
            )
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
        return flow.handing() is None  # one copy at a time; the buttons are off while it goes on

    def execute(self, context):
        m = model.now
        m.trouble = None  # what went wrong the last time does not stay on screen after a new try
        flow.hand_in(
            self.root, self.package
        )  # in a thread; flow._handed() shows the result and sets hand_failed ("Try again")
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
        to = (
            next((f for f in frames if f > now), None)
            if self.next
            else next((f for f in reversed(frames) if f < now), None)
        )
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
            desk.local(focus={'identity': list(cards.identity(card)), 'frame': card.frame})
        if card.who:
            m.asked = next((i for i, p in enumerate(m.people) if p.object == card.who), m.asked)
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
        body = (
            rig.matrix_world @ rig.pose.bones['pelvis'].head
            if rig and 'pelvis' in rig.pose.bones
            else Vector((0, 0, 1))
        )
        view.view_perspective = 'PERSP'
        view.view_rotation = turn.to_quaternion()
        if camera:
            apart = (camera.matrix_world.translation - body).length
            view.view_location = body.lerp(camera.matrix_world.translation, 0.5)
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
