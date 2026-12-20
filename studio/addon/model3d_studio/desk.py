"""Local shot browser, review annotations and reference images. Blender data stays on the main thread."""

from __future__ import annotations

import contextlib
from fractions import Fraction
import os
import re
import shutil
import threading
import time

import bpy
from bpy.props import FloatVectorProperty, BoolProperty, FloatProperty, IntProperty, StringProperty
from mathutils import Vector

from . import flow, jobs, model, models, people, storage, work
from .packcheck import Stop
from .texts import TEXTS, pick


def op(layout, action, zh, en=None, arg='', icon='NONE', main=False, emboss=True):
    """A button of the desk. zh, en: the two words, or zh alone: a key of the texts tables"""
    if en is None:
        zh, en = pair(zh)
    if main:  # the one main button of the screen is larger than the rest, as ui.button's
        from .ui import MAIN

        layout = layout.row(align=True)
        layout.scale_y = MAIN
    item = layout.operator('m3ds.desk', text=pick([zh, en]), icon=icon, translate=False, depress=main, emboss=emboss)
    item.action, item.arg = action, str(arg)


def pair(key, **values):
    """(Chinese, English) of a key of the texts tables, for op, words and prop"""
    zh, en = TEXTS[key]
    return (zh.format(**values), en.format(**values)) if values else (zh, en)


def words(layout, zh, en):
    from .ui import paragraph

    paragraph(layout, bpy.context, pick([zh, en]), inset=12)


def prop(layout, key, zh, en):
    layout.prop(bpy.context.window_manager, 'studio_' + key, text=pick([zh, en]), translate=False)


def local(**values):
    flow.job.save_state(**values)
    model.now.local.update(values)


def matches(shot):
    wm = bpy.context.window_manager
    group = wm.studio_filter
    query = jobs.split_name(wm.studio_search.strip().lower())[0]
    return (
        not group
        or (
            shot.fix
            if group == 'returned'
            else shot.status in ('problems', 'broken')
            if group == 'blocked'
            else shot.status == group
        )
    ) and query in shot.name.lower()


def filter_shots(wm, context):
    m = model.now
    key = jobs.split_name(wm.studio_search.strip().lower())[0]
    visible = [i for i, shot in enumerate(m.shots) if matches(shot)]
    if visible:
        m.shot = next((i for i in visible if m.shots[i].name.lower() == key), visible[0])
        m.picked = True


ORDER = {'problems': 0, 'working': 1, 'new': 2, 'ready': 3, 'broken': 4}


def order(shots):
    """The indexes of the shots in the order they are shown: problems, working, new, ready. The list itself keeps its order,
    because a button names its shot by its place in it"""
    return sorted(range(len(shots)), key=lambda i: (ORDER.get(shots[i].status, 5), i))


def continuing(m):
    """The shot that Continue leads to: the one worked on last, while it is not finished"""
    return next((s for s in m.shots if s.name == m.resume and s.status in ('working', 'problems')), None)


def long_list(m):
    """Search and the filters are for a long list (more than eight shots), or while one of them is in use"""
    wm = bpy.context.window_manager
    return len(m.shots) > 8 or bool(wm.studio_filter or wm.studio_search.strip())


def source(shot):
    """Where a shot came from: 'site' when the app put it there from the website (jobs/<shot>/work/site.json), else 'usb'; '' for no shot"""
    if shot is None or not shot.job:
        return ''
    if getattr(shot, 'source', None) is None:
        try:
            site = jobs.read_json(shot.job.work_dir / 'site.json', {})
            shot.source = 'site' if isinstance(site, dict) and isinstance(site.get('taskId'), str) else 'usb'
        except (OSError, ValueError, AttributeError):
            shot.source = 'usb'
    return shot.source


def choose(layout, context, m):
    """Continue and a returned version; the search with its filters is in More (search)"""
    last = continuing(m)
    if last:
        op(layout, 'resume', *pair('continue_shot', shot=last.name), last.name, 'PLAY', True)
    if m.cut or getattr(m, 'backups', False):
        box = layout.box()
        words(box, '恢复工作', 'Recover work')
        for name in m.cut:
            op(box, 'resume', '重新打开 ' + name, 'Reopen ' + name, name)
        if getattr(m, 'backups', False):
            op(box, 'backups', '查看以前的镜头', 'Open previous shot folders')
            selected = [item for item in m.backups if m.current and item[1].name == m.current.name]
            for stamp, path in selected[:3]:
                when = time.strftime('%Y-%m-%d %H:%M', time.localtime(stamp))
                op(
                    box,
                    'restore_revision',
                    f'恢复 {path.name} · {when}',
                    f'Restore {path.name} · {when}',
                    path.parent.name,
                )
    for j in getattr(m, 'incoming', []):
        box = layout.box()
        words(box, *pair('incoming', name=j.package))
        words(box, j.notes, j.notes)
        if not j.problem:
            key = j.folder.parent.name + '/' + j.package
            op(box, 'incoming', *pair('incoming_look'), key)
            if not (flow.bundle.jobs / j.package / 'work' / 'site.json').exists():
                op(box, 'revision', '备份并换用新版本', 'Back up and use this revision', key)


def search(layout, context, m):
    """The search with its six filters, inside Choose's More: for a long list (more than eight shots), or while one is in use"""
    wm = context.window_manager
    if not m.shots or not long_list(m):
        return
    row = layout.row(align=True)
    row.prop(wm, 'studio_search', text='', icon='VIEWZOOM', placeholder=pick(pair('search_shots')), translate=False)
    row.menu('M3DS_MT_filter', text=pick(pair('filter_' + (wm.studio_filter or 'all'))), icon='FILTER', translate=False)
    if not any(matches(s) for s in m.shots):
        words(layout, *pair('no_match'))


def export_list(layout, m):
    """The handoff list of the passed shots (inside Choose's More, below the hand-in)"""
    if any(s.status == 'ready' for s in m.shots):
        op(layout, 'handoff', *pair('handoff_list'), icon='EXPORT')


def selected(layout, context, shot):
    if not shot.job or shot.problem:
        return
    m = model.now
    box = layout.box()
    if getattr(m, 'still', None) and m.still[0] == shot.name:
        _, icon, duration = m.still
        row = box.row()
        row.template_icon(icon_value=icon, scale=4)
        col = row.column()
        col.label(text=shot.name, translate=False)
        col.label(text=f'{duration:.2f} s', translate=False)
    if shot.name in m.cut:
        op(box, 'resume', *pair('restart_save'), shot.name)
    if shot.status == 'working' and (shot.job.state.get('last') or {}).get('outcome') == 'passed':
        words(box, *pair('result_old'))


def read_only_button(layout, shot):
    """Read-only view of the chosen shot: in Choose's More"""
    if shot is not None and shot.job and not shot.problem:
        op(layout, 'peek', *pair('read_only_view'), icon='HIDE_OFF')


def read_only(layout, context):
    words(layout, *pair('read_only_copy', name=model.now.peek))
    op(layout, 'back', 'back_to_shots', icon='BACK', main=True)


LOOK = 'look'  # the folder in temp of the copy open to look at (peek, the original): it stays until the next copy or going back


def look_copy(source, name):
    """A copy of a .blend to look at. Its folder stays while it is open: Blender reads beside the file it opened, and Ctrl+S
    writes there. The copy before it goes now"""
    folder = flow.bundle.temp / LOOK
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True, exist_ok=True)
    file = folder / name
    shutil.copyfile(source, file)
    return file


def drop_look_copy():
    shutil.rmtree(flow.bundle.temp / LOOK, ignore_errors=True)


def absolute_paths(folder):
    """Pictures, sounds and clips the opened copy names relative to its own place ('//textures/a.png'): from the original's folder"""
    for kind in ('images', 'movieclips', 'sounds', 'fonts', 'cache_files', 'volumes'):
        for item in getattr(bpy.data, kind, ()):
            path = getattr(item, 'filepath', '')
            if path.startswith('//') and item.library is None and not getattr(item, 'packed_file', None):
                with contextlib.suppress(Exception):
                    item.filepath = bpy.path.abspath(path, start=str(folder))


def peek(j):
    if not flow.before_switch():
        return
    original = j.blend if j.blend.is_file() else j.start
    file = look_copy(original, 'review.blend')
    flow._load(file)
    absolute_paths(original.parent)
    flow._lease.release()
    flow.job = None
    m = model.now
    m.reset_shot()
    m.step, m.reached, m.peek, m.practice, m.people = 1, 1, j.package, False, []
    m.trouble = m.said = None
    from .ui import through_camera

    through_camera(True)


LIMBS = {'大臂': 'upper arm', '小臂': 'forearm', '大腿': 'thigh', '小腿': 'shin'}


def lacking(found):
    """A person the tool does not know how to read: how many of the ten body parts there are, and which are missing"""
    have = set(found.bones or found.parts) & set(people.PARTS)
    return {'name': found.name, 'found': len(have), 'missing': [p for p in people.PARTS if p not in have]}


def part_words(parts):
    """Body parts in the words of the language (people.PARTS are Chinese)"""
    english = [
        'torso'
        if p == people.TORSO
        else 'head'
        if p == people.HEAD
        else f"{'left' if p[0] == '左' else 'right'} {LIMBS.get(p[1:], p[1:])}"
        for p in parts
    ]
    return pick(['、'.join(parts), ', '.join(english)])


def audit():
    from . import scene_tools

    m, j, s = model.now, flow.job, bpy.context.scene
    if not j:
        return
    found = people.find(people.scenedoc(flow.bundle), s)
    m.unknown_people = [lacking(f) for f in found if f.kind == 'unknown']
    actual = {**flow.facts, 'characters': len(found), 'fps': flow.facts.get('rate')}
    m.inventory = []
    for key in ('fps', 'frames', 'width', 'height', 'characters'):
        if key in j.facts and actual.get(key) is not None and Fraction(str(j.facts[key])) != Fraction(str(actual[key])):
            m.inventory.append(f'{key}   {j.facts[key]} → {actual[key]}')
    m.ready.update(
        camera_there='good' if s.camera else 'bad',
        floor_there='good' if all(flow.floor_below(s, p.objects) for p in found) else 'bad',
        people_there='good' if found and len(found) == len(m.people) else 'warn',
    )
    m.lacks = [k for k in m.lacks if k not in ('no_camera', 'no_floor', 'no_people')]
    m.lacks.extend(
        k
        for k, missing in [
            ('no_camera', not s.camera),
            ('no_floor', m.ready['floor_there'] == 'bad'),
            ('no_people', not found),
        ]
        if missing
    )
    m.unsupported = scene_tools.outside(flow.bundle)


def opened(known):
    m = model.now
    m.resume_at = None
    m.inspecting = False
    m.edit_clock = None
    m.local = flow.job.state
    m.favorites, m.recent = (flow.settings().get(k, []) for k in ('favorites', 'recent'))
    m.actors, m.drawer, m.preview_info, m.restore_fix = known, '', '', None
    m.last_offset, m.anchor, m.invalid_line, m.wipe_image = None, (None, None), None, None
    m.reference, m.mark, m.trail, m.support, m.pins = None, None, [], '', {}
    m.landmarks, m.measure, m.focus = [], {}, None
    m.motion_review = None
    m.last_view, m.play_range, m.wipe = None, None, False
    wm = bpy.context.window_manager
    wm.studio_note, wm.studio_handle, wm.studio_proportion = '', 'hand_ik.L', 'all'
    wm.studio_event = wm.studio_offset = 0
    wm.studio_bend = False
    m.neighbors = None
    wm.studio_support_l = wm.studio_support_r = wm.studio_target = ''
    wm.m3ds_from, wm.m3ds_to = bpy.context.scene.frame_start, bpy.context.scene.frame_end
    audit()


def inventory(layout, context):
    m = model.now
    if m.inventory:  # what the shot declared and what was measured: for those who look
        words(layout, *pair('declared_observed'))
        for msg in m.inventory:
            words(layout, msg, msg)
    for a in getattr(m, 'actors', []):
        text = f'{a["from"]} → {a["object"]} · {a["kind"]}'
        if 'off' in a:
            text += f' · {max(a["off"], a["low"]) * 100:.1f} cm'
        words(layout, text, text)
        if 'peak' in a:
            op(layout, 'jump', *pair('adv_biggest'), a['peak'])
    row = layout.row(align=True)
    op(row, 'tools', *pair('camera'), 'camera')
    op(row, 'tools', *pair('floor'), 'room')
    op(row, 'tools', *pair('people'), 'people')
    op(layout, 'audit', *pair('adv_refresh'))
    if flow.job and (flow.job.work_dir / 'before-preparation.blend').is_file():
        op(layout, 'original', *pair('adv_original'))
        op(layout, 'retain', *pair('adv_restore'))


def identify(layout, context):
    """Identify: the frame pickers and the swap, each in one menu; what the shot declared and what was found is in Advanced tools"""
    m = model.now
    if not flow.job:
        return
    for e in getattr(m, 'unsupported', [])[:3]:
        words(layout, *pair('resolve_first', e=e))
    if m.people:
        row = layout.row(align=True)
        row.menu('M3DS_MT_frames', text=pick(pair('look_frames')), icon='IMAGE_DATA', translate=False)
        if len(m.people) > 1:
            row.menu('M3DS_MT_swap', text=pick(pair('swap_menu')), icon='ARROW_LEFTRIGHT', translate=False)
    reference(layout)


def frames_menu(layout):
    m = model.now
    op(layout, 'other_frame', 'other_frame')
    op(layout, 'crop', 'reference_crop')
    if m.length:
        layout.separator()
        for i, key in enumerate(('sample_start', 'sample_middle', 'sample_end')):
            op(layout, 'sample', key, arg=i)


def swap_menu(layout):
    m = model.now
    for i, p in enumerate(m.people):
        if i != m.asked:
            op(layout, 'swap', *pair('swap_with', n=i + 1, name=p.name), i)


FILTERS = ('', 'returned', 'working', 'new', 'blocked', 'ready')


class M3DS_MT_filter(bpy.types.Menu):
    """The six filters of the shot list in one menu"""

    bl_idname, bl_label = 'M3DS_MT_filter', 'Filter'

    def draw(self, context):
        for key in FILTERS:
            op(
                self.layout,
                'filter',
                'filter_' + (key or 'all'),
                arg=key,
                icon='CHECKMARK' if key == context.window_manager.studio_filter else 'NONE',
            )


class M3DS_MT_frames(bpy.types.Menu):
    bl_idname, bl_label = 'M3DS_MT_frames', 'Frames'

    def draw(self, context):
        frames_menu(self.layout)


class M3DS_MT_swap(bpy.types.Menu):
    bl_idname, bl_label = 'M3DS_MT_swap', 'Swap'

    def draw(self, context):
        swap_menu(self.layout)


def reference(layout):
    m = model.now
    if getattr(m, 'reference', None):
        icon, frame = m.reference
        layout.template_icon(icon_value=icon, scale=10)
        op(layout, 'clear_image', *pair('close_frame', n=frame))


def review_notes(layout, context, shot):
    """The reviewer's marks (pictures) and the one picture open"""
    for i, path in enumerate(shot.job.marks):
        op(layout, 'mark', path.name, path.name, i, 'IMAGE_DATA')
    reference(layout)


def review_status(layout, context, shot):
    """Each of the reviewer's notes: open / done / ask, and the frames it is about (folded in More)"""
    m = model.now
    for i, line in enumerate(x for x in shot.job.notes.splitlines() if x.strip()):
        entry = m.local.get('notes', {}).get(str(i), {})
        from .review_tools import note_range

        words(layout, line, line)
        row = layout.row(align=True)
        zh, en = pair(('note_open', 'note_done', 'note_ask')[entry.get('status', 0)])
        op(row, 'note_status', f'{i + 1} {zh}', f'{i + 1} {en}', i)
        op(row, 'link_note', *pair('note_link'), i)
        frames = entry.get('range') or note_range(line, context.scene.frame_start, context.scene.frame_end)
        if frames:
            a, b = frames
            op(row, 'review_range', f'{a}–{b}', f'{a}–{b}', f'{a},{b}')
    if shot.notes[0]:
        from .ui_work import between

        between(layout, context.window_manager)


def bookmarks(layout):
    m = model.now
    prop(layout, 'note', *pair('bm_note'))
    row = layout.row(align=True)
    op(row, 'bookmark', *pair('bm_flag'))
    op(row, 'intent', *pair('bm_intent'))
    for i, item in enumerate(m.local.get('bookmarks', [])):
        label = f'{item["frame"]} · {item.get("who", "")} · {item["note"]}'
        row = layout.row(align=True)
        op(row, 'bookmark_jump', label, label, i)
        op(row, 'resolve', '', '', i, 'CHECKMARK' if not item.get('done') else 'LOOP_BACK')


def add_note(text, kind='visual'):
    m = model.now
    person = m.people[m.asked] if m.people and m.asked < len(m.people) else None
    item = dict(frame=work.frame(), who=person.object if person else '', note=text or kind, kind=kind, done=False)
    local(bookmarks=[*m.local.get('bookmarks', []), item])


def icon_of(slot, path):
    """The icon of a picture, in the previews under slot ('reference', 'still'); the slot's picture before it is let go"""
    for key in [k for k in _images if k.split('|', 1)[0] == slot]:
        del _images[key]  # frees the preview
    return _images.load(f'{slot}|{time.monotonic_ns()}', str(path), 'IMAGE').icon_id


def image_at(path, frame):
    model.now.reference = icon_of('reference', path), frame


def show_frame(frame, crop=False):
    from .picture import person
    from bpy_extras.object_utils import world_to_camera_view

    j, s = flow.job, bpy.context.scene
    at = (frame - s.frame_start) / float(flow.facts['rate'])
    vf = 'scale=512:-2'
    root, _ = person()
    if crop and s.camera and root:
        pts = [
            world_to_camera_view(s, s.camera, o.matrix_world @ Vector(c))
            for o in root.children_recursive
            if o.type == 'MESH'
            for c in o.bound_box
        ]
        if pts:
            x, y = (max(0, min(0.6, sum(v[k] for v in pts) / len(pts) - 0.2)) for k in range(2))
            vf = f'crop=iw*0.4:ih*0.4:iw*{x}:ih*{0.6 - y},' + vf

    def task(tell, cancelled):
        return extract(j, at, vf)

    flow.begin('frame', task, lambda path: image_at(path, frame))


def extract(j, seconds, vf):
    import hashlib
    import subprocess
    from .packcheck import NO_WINDOW

    b = flow.bundle
    key = hashlib.sha256(str((j.video, j.stamp()['video'], seconds, vf)).encode()).hexdigest()
    dest = b.temp / ('ref-' + key + '.jpg')
    if dest.is_file():
        with contextlib.suppress(OSError):
            os.utime(dest)  # used now: pruned last
    else:
        prune_refs(b.temp)
        tmp = dest.with_suffix(
            f'.{os.getpid()}-{threading.get_ident()}.jpg'
        )  # the still and a frame may be made at once
        try:
            subprocess.run(
                [
                    b.ffmpeg,
                    '-v',
                    'error',
                    '-y',
                    '-ss',
                    str(max(seconds, 0)),
                    '-i',
                    j.video,
                    '-frames:v',
                    '1',
                    '-vf',
                    vf,
                    tmp,
                ],
                creationflags=NO_WINDOW,
                timeout=20,
                capture_output=True,
                check=True,
            )
            tmp.replace(dest)
        finally:
            tmp.unlink(missing_ok=True)
    return dest


REFS_KEPT = 60  # pictures of video frames kept in temp; the oldest go


def prune_refs(folder, keep=REFS_KEPT):
    """Only the newest pictures of frames stay: every shot and every frame looked at made one more"""
    found = []
    for path in folder.glob('ref-*.jpg'):
        with contextlib.suppress(OSError):
            found.append((path.stat().st_mtime, path))
    for _, path in sorted(found, reverse=True)[keep:]:
        with contextlib.suppress(OSError):
            path.unlink()


_still_thread = None
_still_result = None
_images = None


_steady = [None]  # (frame, part) the last tick saw: the poses next to it are looked at once it stays for a tick


def tick():
    global _still_thread, _still_result
    m = model.now
    wm = bpy.context.window_manager
    if m.step == 3 and flow.job and wm.m3ds_ghosts and not (m.preview or m.holding or m.compare or m.issues):
        # it changes the frame twice: never while the tasker plays, drags or moves through the frames (only when they stopped)
        here = bpy.context.scene.frame_current, wm.studio_handle
        if here == _steady[0] and not flow._busy():
            from .picture import sample_neighbors

            sample_neighbors()
        _steady[0] = here
    if m.step != 1 or m.peek or not m.current or not m.current.job or m.current.problem:
        return
    j = m.current.job
    if _still_thread and _still_thread.is_alive():
        return
    if _still_result:
        item, path, seconds = _still_result
        _still_result = None
        if item == j and path:
            with contextlib.suppress(Exception):
                m.still = j.package, icon_of('still', path), seconds
                flow.redraw()
    if m.requested is j:
        return
    m.requested = j

    def read():
        global _still_result
        try:
            with flow._tools(lambda: False) as (tools, folder):
                video = flow.setup_scene.probe_video(tools, j.video, folder / 'probe.log')
            duration = float(video['frames'] / video['rate'])
            _still_result = j, extract(j, duration / 2, 'scale=240:-2'), duration
        except Exception:
            _still_result = j, None, 0

    _still_thread = threading.Thread(target=read, daemon=True)
    _still_thread.start()


def resume(id):
    m = model.now
    index = next((i for i, s in enumerate(m.shots) if s.name == id), None)
    if index is None:  # the shot remembered is not in jobs any more
        m.resume = ''
        flow.look_again()
        raise Stop(*TEXTS['shot_gone'], id)
    m.shot = index
    flow.open_shot()

    def ready():
        if flow.working():
            return 0.25
        if flow.job and flow.job.package == id and m.all_named() and m.step > 1:
            m.resume_at = m.local.get('focus')
            from .ui import begin_work

            begin_work()

    bpy.app.timers.register(ready, first_interval=0.3, persistent=True)


def dispatch(action, arg, context):
    m, wm, s, j = model.now, context.window_manager, context.scene, flow.job
    if action == 'effort':
        m.record_effort = not getattr(m, 'record_effort', False)
        m.edit_clock = None
        if m.record_effort:
            m.effort = jobs.read_json(flow.bundle.settings / 'effort.json', {})
    elif action == 'catalog':
        wm.studio_sort = arg
    elif action == 'unit':
        wm.studio_unit = arg
    elif action == 'favorite':
        m.favorites = [x for x in m.favorites if x != arg] if arg in m.favorites else [*m.favorites, arg]
        flow.keep(favorites=m.favorites)
    elif action == 'approve_model':
        models.accept(flow.bundle, m.staged)
        m.staged = None
    elif action == 'discard_model':
        m.staged[0].cleanup()
        m.staged = None
    elif action == 'retry':
        if flow.save():
            m.trouble = None
    elif action == 'filter':
        wm.studio_filter = arg
    elif action == 'resume':
        resume(arg)
    elif action == 'peek':
        peek(m.current.job)
    elif action == 'backups':
        flow.open_file(flow.bundle.jobs / '.previous')
    elif action in ('revision', 'restore_revision'):
        if flow.job or flow._handing:
            raise Stop('请先关闭镜头并完成交接。', 'Close the shot and finish handoff first.')
        revision = next((item for item in m.incoming if item.folder.parent.name + '/' + item.package == arg), None)
        path = revision.folder if revision else None
        if action == 'restore_revision':
            path = next((p for _, p in m.backups if p.parent.name == arg), None)
        if path:
            root = flow.bundle.jobs

            def replace(tell, cancelled):
                jobs.apply_revision(root, path)
                return jobs.load_all(root)

            flow._begin('list', replace, flow._list)
    elif action == 'incoming':
        peek(next(j for j in m.incoming if j.folder.parent.name + '/' + j.package == arg))
    elif action == 'back':
        flow._load(None)
        m.peek = ''
        drop_look_copy()
    elif action == 'handoff':
        path = storage.handoff(flow.bundle, [shot.job for shot in m.shots if shot.job and shot.status == 'ready'])
        flow.open_file(path.parent)
    elif action in ('issue_step', 'issue_frame'):
        from . import review_tools

        if action == 'issue_step':
            review_tools.jump_issue(context, step=int(arg))
        else:
            review_tools.jump_issue(context, frame=int(arg))
    elif action == 'scan_motion':
        from .review_tools import inspect_motion

        inspect_motion()
    elif action == 'batch_feet':
        work.batch_feet()
    elif action == 'snapshot' and j and flow.can_change():
        from . import versions

        if flow.save(snapshot=False):
            versions.keep_soon(j, always=True)
            m.trouble = None
    elif action == 'shortcuts':
        from . import work_buttons

        work_buttons.issue_keys(arg)
        flow.keep(issue_keys=arg)
    elif action == 'review_range' and j:
        a, b = map(int, arg.split(','))
        if s.frame_start <= a <= b <= s.frame_end:
            wm.m3ds_from, wm.m3ds_to = a, b
            s.frame_set(a)
    elif action == 'jump':
        s.frame_set(int(arg))
    elif action == 'audit':
        audit()
    elif action == 'original':
        view_original()
    elif action == 'return':
        flow._load(j.blend)
        m.inspecting = False
        drop_look_copy()
        flow._opened(j.state['people'])
    elif action == 'retain':
        if not flow.save():
            return
        from . import versions

        versions.keep(j, always=True)
        tmp = j.blend.with_suffix('.restoring')
        shutil.copyfile(j.work_dir / 'before-preparation.blend', tmp)
        tmp.replace(j.blend)
        flow._load(j.blend)
        flow.fit(context.scene, flow.facts)
        actors = [
            # chosen by the tasker: these are not rebuilt when the shot opens again
            dict(
                object=p.name,
                kind='standard' if p.kind == 'standard' else 'kept',
                **{'from': p.name},
                **({} if p.kind == 'standard' else {'retained': True}),
            )
            for p in people.find(people.scenedoc(flow.bundle), context.scene)
        ]
        j.save_state(people=actors)
        flow._opened(actors)
        flow.save()
    elif action == 'tools':
        m.reached = max(3, m.reached)
        work._to_work(arg, '')
    elif action == 'swap':
        a, b = m.people[m.asked], m.people[int(arg)]
        a.name, b.name = b.name, a.name
        wm.m3ds_who = a.name
        local(links=m.names())
        storage.reconcile(flow.bundle, j)
    elif action == 'other_frame':
        p = m.people[m.asked]
        p.frame = flow.seen_best(bpy.data.objects.get(p.object), omit=work.frame())
        s.frame_set(p.frame)
        show_frame(p.frame, True)
    elif action == 'crop':
        show_frame(work.frame(), True)
    elif action == 'sample':
        f = s.frame_start + round(int(arg) * (s.frame_end - s.frame_start) / 2)
        s.frame_set(f)
        show_frame(f)
    elif action == 'clear_image':
        m.reference = None
    elif action in ('note_status', 'link_note'):
        notes = dict(m.local.get('notes', {}))
        entry = dict(notes.get(arg, {}))
        if action == 'link_note':
            entry['range'] = list(work.span())
        else:
            entry['status'] = (entry.get('status', 0) + 1) % 3
        notes[arg] = entry
        local(notes=notes)
    elif action == 'mark':
        path = j.marks[int(arg)]
        pair = m.local.get('notes', {}).get(arg, {}).get('range')
        n = re.search(r'(?:frame|帧)[-_ ]*(\d+)', path.stem, re.I)
        f = int(n[1]) if n else pair[0] if pair else None
        if f is not None and s.frame_start <= f <= s.frame_end:
            s.frame_set(f)
        image_at(path, f if f is not None else path.name)
    elif action in ('bookmark', 'intent'):
        add_note(wm.studio_note, action)
        wm.studio_note = ''
    elif action in ('resolve', 'bookmark_jump'):
        notes = [dict(item) for item in m.local['bookmarks']]
        item = notes[int(arg)]
        if action == 'resolve':
            item['done'] = not item['done']
            local(bookmarks=notes)
        else:
            m.asked = next((i for i, p in enumerate(m.people) if p.object == item['who']), 0)
            work._to_work('people', '')
            s.frame_set(item['frame'])
    elif action == 'inventory':
        m.drawer = '' if m.drawer == action else action
        if m.drawer:
            audit()
    elif action == 'drawer':
        m.drawer = '' if m.drawer == arg else arg
    elif action == 'unclear':
        add_note(wm.studio_note, 'uncertain')
        wm.studio_note = ''
        work.compare_next(False)
    elif action == 'revisit':
        local(looked={})
        work.compare(False)
    elif action == 'issue':
        from .ui import related, show_card

        ids = [i for i in range(len(m.cards)) if i not in {v for group in related(m.cards).values() for v in group}]
        if ids:
            m.card = ids[((ids.index(m.card) if m.card in ids else 0) + int(arg)) % len(ids)]
            m.step, m.issues, m.page = (3 if m.quick else 4), bool(m.quick), ''
            show_card()
    else:
        from . import editing

        editing.dispatch(action, arg, context)


def view_original():
    j, m = flow.job, model.now
    if not flow.save():
        return
    frame = work.frame()
    file = look_copy(j.work_dir / 'before-preparation.blend', 'view.blend')
    flow._load(file)
    absolute_paths(j.work_dir)
    m.inspecting = True
    bpy.context.scene.frame_set(frame)
    flow.show_video()
    flow._look_through()


class M3DS_OT_desk(bpy.types.Operator):
    bl_idname, bl_label, bl_options = 'm3ds.desk', 'Studio', {'INTERNAL'}
    action: StringProperty()
    arg: StringProperty()

    def invoke(self, context, event):
        if self.action in ('retain', 'revision', 'restore_revision'):
            return context.window_manager.invoke_confirm(self, event)
        return self.execute(context)

    def execute(self, context):
        m = model.now
        if flow.working() or (
            m.preview and self.action not in ('range', 'loop', 'speed', 'stop', 'side', 'frame', 'zoom')
        ):
            return {'CANCELLED'}
        if (m.peek and self.action != 'back') or (getattr(m, 'inspecting', False) and self.action != 'return'):
            return {'CANCELLED'}
        try:
            activity()
            dispatch(self.action, self.arg, context)
        except Stop as exc:
            flow.say(exc)
            return {'CANCELLED'}
        except (ValueError, OSError, RuntimeError, KeyError, IndexError, TypeError, AttributeError) as exc:
            flow.say(Stop('操作没有完成，请检查详情。', 'Action could not be completed. See Details.', str(exc)))
            return {'CANCELLED'}
        flow.redraw()
        return {'FINISHED'}


_props = []


def register():
    global _images
    import bpy.utils.previews

    _images = bpy.utils.previews.new()
    for c in (M3DS_OT_desk, M3DS_MT_frames, M3DS_MT_swap, M3DS_MT_filter):
        bpy.utils.register_class(c)
    skip = {'SKIP_SAVE'}
    properties = {
        k: StringProperty(options=skip, default=d)
        for k, d in {
            'note': '',
            'model_search': '',
            'handle': 'hand_ik.L',
            'proportion': 'all',
            'unit': 'm',
            'target': '',
            'support_l': '',
            'support_r': '',
            'anchor': '',
            'axis': 'z',
            'sort': 'all',
        }.items()
    }
    properties.update(
        world=FloatVectorProperty(size=3, options=skip, precision=3),
        uv=FloatVectorProperty(size=2, default=(0.5, 0.5), min=0, max=1, options=skip, precision=4),
        search=StringProperty(options={'SKIP_SAVE', 'TEXTEDIT_UPDATE'}, update=filter_shots),
        filter=StringProperty(options=skip, update=filter_shots),
        cm=FloatProperty(default=1, min=0.01, max=500, options=skip),
        angle=FloatProperty(default=5, min=0.1, max=90, options=skip),
        wipe=FloatProperty(default=0.5, min=0, max=1, options=skip),
        contrast=FloatProperty(default=0.8, min=0.05, max=1, options=skip),
        event=IntProperty(min=0, options=skip),
        offset=IntProperty(options=skip),
        lock=BoolProperty(options=skip),
        loop=BoolProperty(default=True, options=skip),
        bend=BoolProperty(default=False, options=skip),
        skip_keys=BoolProperty(default=False, options=skip),
    )
    for key, p in properties.items():
        setattr(bpy.types.WindowManager, 'studio_' + key, p)
        _props.append('studio_' + key)
    models.refresh(flow.bundle)


def unregister():
    global _images
    import bpy.utils.previews

    if _images is not None:
        bpy.utils.previews.remove(_images)
        _images = None
    while _props:
        delattr(bpy.types.WindowManager, _props.pop())
    for c in (M3DS_MT_filter, M3DS_MT_swap, M3DS_MT_frames, M3DS_OT_desk):
        bpy.utils.unregister_class(c)


def accepted(p):
    m = model.now
    row = dict(
        issue=p.card.id,
        actor=p.card.who or '',
        frame=p.card.frame,
        frames=p.facts.get('frames', []),
        cm=p.facts.get('cm'),
        action=p.key,
    )
    row['result'] = 'pending'
    activity(accepted=True)
    with contextlib.suppress(OSError):
        local(repairs=[*m.local.get('repairs', []), row][-100:])


def outcome(result, added=0):
    rows = model.now.local.get('repairs', [])
    if rows:
        with contextlib.suppress(OSError):
            local(repairs=[*rows[:-1], dict(rows[-1], result=result, added=added)])


def activity(accepted=False):
    """Session opt-in. Count only gaps between consecutive interactions, not asynchronous checks."""
    m = model.now
    if not getattr(m, 'record_effort', False) or m.practice or not flow.job or not m.cards:
        return
    card = m.open_card
    if card is None:
        return
    # Use the same category across people, but count repeats only within this issue.
    key = card.id, card.who, card.frame
    now = time.monotonic()
    old = getattr(m, 'edit_clock', None)
    seconds, count = (old[2], old[3]) if old and old[0] == key else (0, 0)
    if old and old[0] == key and old[1] and now - old[1] <= 30:
        seconds += now - old[1]
    if accepted:
        samples = m.effort.setdefault(card.id, [])
        samples.append([round(seconds, 1), int(count > 0)])
        del samples[:-500]
        count += 1
        seconds = 0
        with contextlib.suppress(OSError):
            jobs.write_json(flow.bundle.settings / 'effort.json', m.effort)
    m.edit_clock = key, now, seconds, count


def effort_panel(layout):
    from statistics import median

    m = model.now
    box = layout.box()
    words(box, *pair('effort_about'))
    if getattr(m, 'record_effort', False):
        op(box, 'effort', 'effort_stop')
        for key, rows in m.effort.items():
            if rows:
                value = f'{key} · {median(x[0] for x in rows):.1f}s · {sum(x[1] for x in rows)}/{len(rows)}'
                words(box, *pair('effort_median', value=value))
    else:
        op(box, 'effort', 'effort_start')
