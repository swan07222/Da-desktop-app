"""The four screens. One panel per strip of the window; only the current step is shown. No rules here: everything comes from model.now."""

from __future__ import annotations

import time

import blf
import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, StringProperty

from . import flow, look, model, texts as texts  # texts: also reached as ui.texts
from .flow import redraw
from .icons import sign
from .texts import t

BIG, MAIN = 1.7, 1.4  # rows of 24 px: 41 px; the one main button of a step 34 px, the other buttons one row (24 px)
STATUS_SIGN = {'new': 'none', 'working': 'none', 'problems': 'bad', 'ready': 'good', 'broken': 'bad'}


# ---------- Text that fits ----------

_wrapped = {}  # (text, width, size in px) -> lines: the same words are measured once, not on every redraw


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

    def wide(s):
        return blf.dimensions(0, s)[0]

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
        if ch == '“':  # an opening mark stays with the word after it: a line never ends on a lone “
            if word:
                yield word
            word = ch
        elif ord(ch) > 0x2E7F or ch == '”':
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
    col.scale_y = 0.85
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
        row.active = (
            False  # in the guided practice every other button is dimmed (still pressable): the one to press stands out
        )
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
        big = (
            look.px(1) > 1.2
        )  # large text: the bar is too narrow for every word, so only the step you are on keeps its name
        steps = row.row(align=True)
        steps.enabled = not (m.progress or m.preview or m.peek or m.inspecting)
        for n in (1, 2, 3, 4):
            part = steps.row(align=True)
            part.enabled = n <= m.reached
            words = f"{n} {t(f'step_{n}')}" if n == m.step or not big else str(n)
            part.operator(
                'm3ds.step',
                text=words,
                icon_value=sign('good') if n < m.step else 0,
                emboss=n == m.step,
                translate=False,
            ).n = n
        row.separator()
        if m.step > 1 and m.progress is None:
            tools = row.row(align=True)
            tools.prop(wm, 'm3ds_view', expand=True, translate=False)
            slider = row.row()
            slider.scale_x = 1.0 if big else 1.6  # the words "Video overlay" and the number both fit
            slider.enabled = wm.m3ds_view == 'camera'
            slider.prop(wm, 'm3ds_video', text=t('video'), slider=True, translate=False)
            row.prop(wm, 'm3ds_side', text=t('side_by_side'), toggle=True, translate=False)
        else:
            row.label(text='')
        row.separator()
        end = row.row()
        if m.step > 1 and m.progress is None and not big:  # with large text there is no room; Ctrl+Z still works
            history = end.row(
                align=True
            )  # the same undo and redo as Ctrl+Z and Ctrl+Shift+Z, where a new person can see them
            history.enabled = not (m.preview or m.peek or m.inspecting)
            history.operator('ed.undo', text='', icon='LOOP_BACK')
            history.operator('ed.redo', text='', icon='LOOP_FORWARDS')
        end.operator(
            'm3ds.language', text='', icon='WORLD', translate=False
        )  # a sign only: the tip says what a press does; also in Help, Settings
        end.operator('m3ds.do', text=t('help'), icon='QUESTION', depress=m.help, translate=False).what = (
            'close_help' if m.help else 'help'
        )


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
        if m.restart:  # an update is in place: nothing else until Studio starts again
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


# Parts kept in modules of their own; their names are also reached here (other modules and the tests use them)
from .ui_ops import (  # noqa: E402, F401
    DO,
    FLASH,
    M3DS_OT_advanced,
    M3DS_OT_ask,
    M3DS_OT_blocked,
    M3DS_OT_card,
    M3DS_OT_do,
    M3DS_OT_hand_in,
    M3DS_OT_language,
    M3DS_OT_play,
    M3DS_OT_pose,
    M3DS_OT_shot,
    M3DS_OT_show,
    M3DS_OT_simple,
    M3DS_OT_size,
    M3DS_OT_step,
    M3DS_OT_upload,
    M3DS_OT_whole,
    Told,
    _flashing,
    begin_work,
    mark,
    mark_person,
    needs_eyes,
    open_at,
    pose_frames,
    problem_point,
    save_work,
    set_video,
    show_card,
    show_issues,
    side_changed,
    step_tip,
    through_camera,
    unblock_text,
    use_language,
    zoom_to,
)
from .ui_now import (  # noqa: E402, F401
    COACH_STEPS,
    NOW_SIZE,
    _coaching,
    coach_done,
    coach_step,
    coach_target,
    details,
    do,
    end_practice,
    now_lines,
    now_text,
    people_row,
    room_for_now,
    status_row,
)
from .ui_choose import (  # noqa: E402, F401
    about_studio,
    choose,
    choose_more,
    copying_line,
    default_shot,
    handed_in,
    m_active,
    notes_box,
    people_tools,
    ready_box,
    remove_here,
    shot_detail,
    shot_rows,
    uploads_box,
    usb_buttons,
)
from .ui_check import (  # noqa: E402, F401
    LABEL,
    _cached,
    _history_line,
    _seen,
    card_list,
    check,
    checking,
    coordinator_text,
    draw_card,
    finish_details,
    hand_in_buttons,
    help_page,
    marks,
    passed_block,
    prepare,
    related,
    restart_box,
    trouble_box,
)


class M3DS_PT_buttons(Strip, bpy.types.Panel):
    bl_idname, role = 'M3DS_PT_buttons', 'buttons'

    def draw(self, context):
        layout = self.layout
        row = layout.row(align=True)
        row.scale_y = BIG
        row.enabled = model.now.progress is None and flow.job is not None
        row.operator('m3ds.pose', text=t('prev_pose'), icon='PREV_KEYFRAME', translate=False).next = False
        playing = context.screen.is_animation_playing
        row.operator(
            'm3ds.play', text=t('stop' if playing else 'play'), icon='PAUSE' if playing else 'PLAY', translate=False
        )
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
        name = (
            t('practice_shot')
            if m.practice
            else flow.job.package
            if flow.job
            else f"{m.peek} ({t('read_only_tag')})"
            if m.peek
            else ''
        )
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
        return t('saved', time=m.saved) if m.saved and m.step > 1 else ''  # sample screens: only the time
    if bpy.data.is_dirty and not (m.peek or m.inspecting):
        return t('unsaved_changes')
    try:
        written = job.blend.stat().st_mtime
    except OSError:
        return ''
    minutes = int((time.time() - written) // 60)
    if minutes < 1:
        return t('saved_now')
    return (
        t('saved_ago', n=minutes)
        if minutes < 60
        else t('saved', time=m.saved or time.strftime('%H:%M', time.localtime(written)))
    )


_label = ['']


def _clock():
    """Every few seconds: the top bar only redraws on its own when something happens in it, so a changed saved note is pushed out"""
    try:
        text = (model.now.unsaved, saved_text())
        if text != _label[0]:
            _label[0] = text
            redraw()
    except Exception:  # noqa: BLE001 - a timer that raises is dropped by Blender, and the note would stand still
        pass
    return 5.0


_blender_top = None
_items = {}  # Blender needs the strings of a changing list to stay alive


def view_items(self, context):
    _items['view'] = [('camera', t('camera_view'), '', 0), ('free', t('free_view'), '', 1)]
    return _items['view']


def tab_items(self, context):
    _items['tab'] = [(k, t(k), '', i) for i, k in enumerate(('people', 'room', 'camera'))]
    return _items['tab']


def named(self, context):
    flow.name_typed(self.m3ds_who.strip())


classes = (
    M3DS_OT_step,
    M3DS_OT_language,
    M3DS_OT_size,
    M3DS_OT_whole,
    M3DS_OT_upload,
    M3DS_OT_hand_in,
    M3DS_OT_advanced,
    M3DS_OT_simple,
    M3DS_OT_shot,
    M3DS_OT_card,
    M3DS_OT_show,
    M3DS_OT_do,
    M3DS_OT_ask,
    M3DS_OT_pose,
    M3DS_OT_play,
    M3DS_OT_blocked,
    M3DS_PT_bar,
    M3DS_PT_side,
    M3DS_PT_buttons,
)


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


FOLDS = (
    'm3ds_marks',
    'm3ds_fold_helpfile',
    'm3ds_fold_settings',
    'm3ds_fold_updates',
    'm3ds_fold_about',
)  # closed until opened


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
    wm.m3ds_view = EnumProperty(
        items=view_items, options={'SKIP_SAVE'}, update=lambda self, context: through_camera(self.m3ds_view == 'camera')
    )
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
    wm.m3ds_video = FloatProperty(
        default=40, min=0, max=100, precision=0, subtype='PERCENTAGE', options={'SKIP_SAVE'}, update=set_video
    )
    _keys()
    if bpy.types.TOPBAR_HT_upper_bar.draw is not draw_top:  # registered twice: draw_top must not end up calling itself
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
    for key in (
        'm3ds_who',
        'm3ds_tab',
        'm3ds_view',
        'm3ds_video',
        'm3ds_side',
        'm3ds_all_tools',
        'm3ds_help_video',
        'm3ds_help_blend',
        'm3ds_advanced',
        'm3ds_id_advanced',
        'm3ds_more',
        'm3ds_notes_more',
        *FOLDS,
    ):
        delattr(bpy.types.WindowManager, key)
    for c in reversed(classes):
        bpy.utils.unregister_class(c)
