"""The Work step: its three tabs, a page for every tool, the preview of a change and the look at every pose. Draws model.now; work.py does."""

from __future__ import annotations

import time

from . import editing, desk, cards, flow, model, models, pose_tools, scene_tools, versions, work
from .camera_numbers import CAMERA
from .texts import pick, t
from .ui import BIG, _cached, button, do, folded, heading, paragraph, people_row
from .work_buttons import ready_icon

# a button that opens a page -> the page
PAGE_OF = {
    'feet_on_floor': 'feet',
    'pin_foot': 'pin',
    'ready_poses': 'ready',
    'copy_pose': 'copy',
    'match_lines': 'lines',
    'clip_fix': 'clip',
    'move_on_floor': 'place',
}


def act(layout, key, what, arg='', **options):
    button(layout, key, 'm3ds.work', what=what, arg=str(arg), **options)


def grid(layout):
    return layout.grid_flow(row_major=True, columns=2, even_columns=True, even_rows=True, align=False)


def pages(layout, keys):
    for key in keys:
        act(layout, key, 'page', PAGE_OF.get(key, key))


def choice(layout, wm, key):
    row = layout.row(align=True)
    row.scale_y = BIG
    row.prop(wm, key, expand=True, translate=False)


def tick(layout, wm, key, text):
    row = layout.row()
    row.scale_y = BIG
    row.prop(wm, key, text=t(text), translate=False)


def between(layout, wm):
    """From frame, to frame"""
    row = layout.row(align=True)
    row.scale_y = BIG
    row.prop(wm, 'm3ds_from', text=t('from_frame'), translate=False)
    row.prop(wm, 'm3ds_to', text=t('to_frame'), translate=False)


def radio(layout, options):
    """[(text, chosen, what, arg)]"""
    row = layout.row(align=True)
    row.scale_y = BIG
    for text, chosen, what, arg in options:
        op = row.operator('m3ds.work', text=text, icon='RADIOBUT_ON' if chosen else 'RADIOBUT_OFF', translate=False)
        op.what, op.arg = '' if chosen else what, arg


def said(layout, context):
    """The answer to the last press"""
    if model.now.said:
        key, values = model.now.said
        paragraph(layout.box(), context, t(key, **values), inset=20)
        if flow.job and key in ('nothing_under', 'no_seat'):
            desk.op(layout, 'tools', 'pick_support', arg='room')
        elif flow.job and key in ('nothing_off', 'protected_motion', 'cannot_pose', 'range_short'):
            desk.op(layout, 'tools', 'adjust_by_hand', arg='people')
        elif flow.job and key in ('camera_still', 'camera_locked', 'need_landmarks', 'landmarks_disagree'):
            desk.op(layout, 'tools', 'inspect_camera', arg='camera')


def tell_or(layout, context, key):
    """The answer to the last press, or else what to do here"""
    if model.now.said:
        said(layout, context)
    else:
        paragraph(layout, context, t(key))


# ---------- Instead of the step ----------


def deciding(layout, context, m):
    """A change is shown: keep it or not"""
    p = m.preview
    facts = p.facts
    heading(layout, t('preview'))
    box = layout.box()
    if facts.get('per_actor'):
        for rig, frames in facts['per_actor'].items():
            paragraph(box, context, f'{rig} · {cards.frames_text(sorted(frames))}', inset=20)
    elif p.card and p.card.who:
        box.label(text=m.names().get(p.card.who, p.card.who), icon='USER', translate=False)
    paragraph(
        box,
        context,
        t(
            'did_' + p.key,
            frames=cards.frames_text(facts.get('shown') or facts.get('frames') or []),
            cm=f"{facts.get('cm', 0):.1f}",
            wide=f"{facts.get('wide', 0):.1f}",
            deep=f"{facts.get('deep', 0):.1f}",
        ),
        inset=20,
    )
    if facts.get('label'):
        paragraph(box, context, facts['label'], inset=20)
    if facts.get('limb'):
        paragraph(box, context, editing.handle_name(facts['limb']), inset=20)
    paragraph(box, context, t('only_this'), inset=20)
    targets = work.preview_frames(p)
    if len(set(targets.values())) > 1:
        row = layout.row(align=True)
        for key, frame in targets.items():
            act(row, '', 'preview_frame', key, text=f"{t('preview_' + key)} {frame}")
    radio(
        layout,
        [
            (t('shown_before'), p.shown == 'before', 'preview_swap', ''),
            (t('shown_after'), p.shown == 'after', 'preview_swap', ''),
        ],
    )
    if p.size:
        act(layout, 'wider', 'preview_wider')
    if p.shown == 'after':
        act(layout, 'keep', 'preview_keep', main=True, text=t('keep_recheck' if p.card else 'keep'))
    else:
        act(layout, 'show_after', 'preview_swap', main=True)
    act(layout, 'drop', 'preview_drop')
    editing.speed_controls(layout)
    if p.key in ('feet_on_floor', 'smooth', 'pin_foot', 'jitter'):
        between(layout, context.window_manager)
        desk.op(layout, 'range', *desk.pair('redo_range'))
    if p.key == 'contact':
        desk.op(layout, 'side', *desk.pair('side_view'))


def comparing(layout, context, m):
    """The poses one by one over the video"""
    c = m.compare
    heading(layout, t('compare'))
    paragraph(layout, context, t('compare_n', n=c['i'] + 1, of=len(c['frames']), frame=c['frames'][c['i']]))
    box = layout.box()
    for key in ('look_place', 'look_pose', 'look_camera'):
        paragraph(box, context, '•  ' + t(key), inset=20)
    radio(layout, [(t('view_' + how), m.looking == how, 'looking', how) for how in ('over', 'beside', 'lines')])
    act(layout, 'matches', 'compare_next', main=True)
    act(layout, 'matches_not', 'compare_fix')
    desk.prop(layout, 'note', *desk.pair('note'))
    desk.op(layout, 'unclear', 'cannot_tell')
    if len(c['frames']) > 10:
        layout.label(text=t('compare_set', n=c['i'] // 10 + 1, of=(len(c['frames']) + 9) // 10), translate=False)
    if c['i']:
        act(layout, 'one_back', 'compare_back')


# ---------- The step ----------


def step(layout, context, m):
    wm = context.window_manager
    if m.page:
        if m.open_card:
            editing.issue_link(layout, m.open_card)
        name = next((k for k, v in PAGE_OF.items() if v == m.page), m.page)
        heading(layout, t('hold_shift' if name == 'more_poses' else name))
        PAGES[m.page](layout, context, m, wm)
        said(layout, context)
        layout.separator()
        act(layout, 'back', 'page', m.page, icon='BACK')
        return
    top = layout.row()
    top.label(text=t('work'), translate=False)
    if m.quick:
        label = t('to_problems', n=len(m.to_fix)) if m.to_fix else t('quick_title')
        top.operator('m3ds.do', text=label, icon='ERROR' if m.to_fix else 'INFO', translate=False).what = 'issues'
    elif m.to_fix:
        top.operator('m3ds.step', text=t('to_problems', n=len(m.to_fix)), icon='ERROR', translate=False).n = 4
    tabs = layout.row(align=True)
    tabs.scale_y = BIG
    tabs.prop(wm, 'm3ds_tab', expand=True, translate=False)
    editing.tools(layout, context, m)
    {'people': tab_people, 'room': tab_room, 'camera': tab_camera}[wm.m3ds_tab](layout, context, m, wm)
    layout.separator()
    check_button(layout, m)
    advanced(layout, context, m, wm)


# ---------- One check button ----------


def quick_first(m):
    """Find problems comes first while the work changed since it was last checked; else the final check. The practice guide's
    button always wins"""
    from .ui import coach_target

    return coach_target() != 'check_work' and flow.changed()


def check_button(layout, m, main=True):
    """The one check button of a screen, with the other check and the last full result in the small menu beside it"""
    row = layout.row(align=True)
    left = row.column(align=True)
    if quick_first(m):
        act(left, 'quick_check', 'quick_check', main=main)
    else:
        do(left, 'check_work', 'check', main=main and not m.to_fix)
    arrow = row.column(align=True)
    arrow.scale_y = 1.4 if main else 1.0
    arrow.menu('M3DS_MT_check', text='', icon='DOWNARROW_HLT')


def check_menu(layout, context):
    m = model.now
    if quick_first(m):
        layout.operator('m3ds.do', text=t('check_work'), translate=False).what = 'check'
    else:
        op = layout.operator('m3ds.work', text=t('quick_check'), translate=False)
        op.what, op.arg = 'quick_check', ''
    if m.quick and m.result:
        op = layout.operator('m3ds.work', text=t('full_result'), translate=False)
        op.what, op.arg = 'full_result', ''


def advanced(layout, context, m, wm):
    """Advanced tools, folded until opened (it stays open or closed while Blender runs): the drawers of the tab, the notes on
    the picture, the poses before and after, adding or removing a person and the earlier saves. The simple view has what a shot needs"""
    box = folded(layout, wm, 'm3ds_advanced', t('adv'))
    if box is None:
        return
    paragraph(box, context, t('adv_about'), inset=20)
    editing.advanced(box, context, m)
    if wm.m3ds_tab == 'people':
        from . import review_tools

        review_tools.draw_motion(box, context, m)
        tick(box, wm, 'm3ds_ghosts', 'ghosts')
        pages(box, ('add_remove',))
    act(box, 'earlier_short', 'page', 'earlier')


def tab_people(layout, context, m, wm):
    if len(m.people) > 1:
        people_row(layout, m, lambda i, p: p.name)
    elif m.people:
        heading(layout, m.people[0].name)
    else:
        tell_or(layout, context, 'nobody')
    rig = work.who()[1] if m.people else None
    if m.people:
        tell_or(layout, context, 'drag')
        if rig is None:  # the tools stay on screen, switched off, and the reason is there before anything is pressed
            paragraph(layout.box(), context, t('cannot_pose'), inset=20)
        else:  # what a tool can change: only this person
            row = layout.row()
            row.label(text='', icon='LOCKED')
            paragraph(row, context, t('only_one', who=m.people[min(m.asked, len(m.people) - 1)].name), inset=30)
    body = layout.column()
    body.enabled = rig is not None
    paragraph(body, context, t('drag_keys'))  # in place of the Move / Up-down / Depth / Turn buttons
    act(body, 'save_pose', 'save_pose', icon='KEYFRAME_HLT')
    g = grid(body)
    for key in shown_tools(m):  # the tools for the problems left; with none left, the four most used. The menu has all
        act(g, key, 'mirror_pose') if key == 'mirror_pose' else pages(g, (key,))
    more = body.row()
    more.scale_y = BIG
    more.menu('M3DS_MT_more_tools', text=t('more_tools'), icon='TRIA_DOWN', translate=False)


# the menu of all tools of a person: by the problem they solve
TOOL_GROUPS = (
    ('grp_floor', ('feet_on_floor',)),
    ('grp_slide', ('pin_foot', 'smooth', 'walk')),
    ('grp_clip', ('clip_fix',)),
    ('grp_place', ('move_on_floor',)),
    ('grp_poses', ('copy_pose', 'mirror_pose', 'ready_poses', 'more_poses')),
)


def more_tools(layout, context):
    """The menu More tools. A tool that cannot be used now stays in it, switched off, and the reason is on top"""
    m = model.now
    rig = work.who()[1] if m.people else None
    if rig is None:
        layout.label(text=t('why_menu'), translate=False)
        layout.label(text=t('cannot_pose' if m.people else 'nobody'), translate=False)
    for i, (title, keys) in enumerate(TOOL_GROUPS):
        if i:
            layout.separator()
        layout.label(text=t(title), translate=False)
        col = layout.column()
        col.enabled = rig is not None
        for key in keys:
            op = col.operator('m3ds.work', text=t('hold_shift' if key == 'more_poses' else key), translate=False)
            op.what, op.arg = ('mirror_pose', '') if key == 'mirror_pose' else ('page', PAGE_OF.get(key, key))


# what each problem is fixed with, by hand
TOOL_FOR = {
    'feet_on_floor': 'feet_on_floor',
    'add_floor': 'feet_on_floor',
    'pin_foot': 'pin_foot',
    'smooth': 'smooth',
    'clip': 'clip_fix',
    'place': 'move_on_floor',
}
TOOL_FOR_ID = {
    'foot_slide': 'pin_foot',
    'contact': 'feet_on_floor',
    'floating': 'feet_on_floor',
    'floating_severe': 'feet_on_floor',
    'no_ground': 'feet_on_floor',
    'limb_snap': 'smooth',
    'limb_turn': 'smooth',
    'person_jump': 'smooth',
    'teleport': 'smooth',
    'alignment_iou': 'move_on_floor',
    'penetration': 'clip_fix',
    'penetration_implausible': 'clip_fix',
}


def shown_tools(m):
    """The tiles over More tools: only the tools that solve the problems still to fix (two at most), or the four most used"""
    solving = [k for k in fitting_tools(m) if k in _solving(m)]
    return solving[:2] if solving else fitting_tools(m)[:4]


def _solving(m):
    return {TOOL_FOR.get(c.fix) or TOOL_FOR_ID.get(c.id) for c in m.to_fix}


def fitting_tools(m):
    found = []
    for c in m.to_fix or m.cards:
        key = TOOL_FOR.get(c.fix) or TOOL_FOR_ID.get(c.id)
        if key and key not in found:
            found.append(key)
    return found + [k for k in ('copy_pose', 'mirror_pose', 'ready_poses', 'feet_on_floor') if k not in found]


def tab_room(layout, context, m, wm):
    o = work.chosen()
    gone = work.removable() if not o else None
    if gone:  # a thing that is not moved by these tools (a model of parts, one that moves): it can still go
        box = layout.box()
        heading(box, gone.name)
        act(box, 'drop_thing', 'drop_thing', icon='TRASH')
        tell_or(layout, context, 'thing_about')
        return
    if o:
        box = layout.box()
        kind, named = o.get(scene_tools.KIND), models.name_of(flow.bundle, o) if o.get(models.MODEL) else None
        heading(box, pick(named) if named else t(kind) if kind else o.name)
        size = scene_tools.size_of(o)
        paragraph(box, context, t('thing_size', w=f'{size[0]:.2f}', d=f'{size[1]:.2f}', h=f'{size[2]:.2f}'), inset=20)
        g = grid(box)  # the everyday four; copy, place at the video and clip fix are in More
        act(g, 'turn_left', 'turn_thing', 15)
        act(g, 'turn_right', 'turn_thing', -15)
        act(g, 'thing_down', 'thing_down', icon='TRIA_DOWN_BAR')
        act(g, 'drop_thing', 'drop_thing', icon='TRASH')
        row = box.row()
        row.scale_y = BIG
        row.menu('M3DS_MT_thing', text=t('more'), icon='TRIA_DOWN', translate=False)
        tell_or(layout, context, 'thing_about')
        act(layout, 'next_thing', 'next_thing')
        return
    tell_or(layout, context, 'room_about')
    act(
        layout,
        'ready_models',
        'page',
        'models',
        icon='ASSET_MANAGER',
        main=not any(o.get(models.MODEL) for o in context.scene.objects),
    )
    act(layout, 'make_room', 'page', 'make_room', icon='HOME')
    row = layout.row()
    row.scale_y = BIG
    row.menu('M3DS_MT_add_object', text=t('add_object'), icon='ADD', translate=False)


PLACE_KINDS = ('floor', 'wall', 'box', 'stairs', 'table', 'chair', 'bed')


def add_object_menu(layout, context):
    for kind in PLACE_KINDS:
        layout.operator('m3ds.place', text=t(kind), translate=False).kind = kind
    layout.separator()
    op = layout.operator('m3ds.work', text=t('more'), translate=False)
    op.what, op.arg = 'page', 'more'


def thing_menu(layout, context):
    op = layout.operator('m3ds.work', text=t('copy_thing'), translate=False)
    op.what, op.arg = 'copy_thing', ''
    layout.operator('m3ds.place', text=t('thing_at_video'), translate=False).kind = 'spot:thing'
    op = layout.operator('m3ds.work', text=t('clip_fix'), translate=False)
    op.what, op.arg = 'page', PAGE_OF['clip_fix']
    op = layout.operator('m3ds.work', text=t('ready_models'), translate=False)
    op.what, op.arg = 'page', 'models'


def tab_camera(layout, context, m, wm):
    tell_or(layout, context, 'camera_about')
    none = context.scene.camera is None
    locked = not none and bool(wm.studio_lock)
    if none:
        act(layout, 'cameras', 'page', 'cameras', main=True)
    if none or locked:  # the tools stay on screen, switched off, with the reason
        paragraph(layout.box(), context, t('why_camera_none' if none else 'why_camera_locked'), inset=20)
    tools = layout.column()
    tools.enabled = not (none or locked)
    pages(tools, ('match_lines',))
    pages(grid(tools), ('move_camera',) if none else ('move_camera', 'cameras'))
    act(tools, 'save_camera', 'save_camera')


# ---------- The pages ----------


def page_copy(layout, context, m, wm):
    act(layout, 'copy_now', 'copy_pose', main=not m.copied)
    if m.copied:
        paragraph(layout, context, t('copied_from', n=m.copied[1]))
        act(layout, 'paste_pose', 'paste_pose', main=True)


def page_feet(layout, context, m, wm):
    paragraph(layout, context, t('feet_about'))
    act(layout, 'this_frame', 'feet_here', main=True)
    act(layout, 'sit_on', 'sit_here')
    layout.separator()
    between(layout, wm)
    act(layout, 'these_frames', 'feet_range')


def page_pin(layout, context, m, wm):
    paragraph(layout, context, t('pin_about'))
    between(layout, wm)
    g = grid(layout)
    for key, bone in (
        ('foot_left', 'foot_ik.L'),
        ('foot_right', 'foot_ik.R'),
        ('hand_left', 'hand_ik.L'),
        ('hand_right', 'hand_ik.R'),
    ):
        act(g, key, 'pin', bone)


def page_ready(layout, context, m, wm):
    paragraph(layout, context, t('ready_about'))
    g = layout.grid_flow(
        row_major=True, columns=3, even_columns=True, even_rows=True, align=False
    )  # a picture over each name
    for name in pose_tools.READY:
        cell = g.column(align=True)
        if icon := ready_icon(name):
            cell.template_icon(icon_value=icon, scale=3.6)
        act(cell, 'pose_' + name, 'ready_pose', name)


def page_walk(layout, context, m, wm):
    paragraph(layout, context, t('walk_about'))
    between(layout, wm)
    button(layout, 'walk_to', 'm3ds.place', main=True, kind='walk')


def page_smooth(layout, context, m, wm):
    paragraph(layout, context, t('jitter_about'))
    between(layout, wm)
    act(layout, 'jitter', 'smooth_jitter', main=True)
    layout.separator()
    paragraph(layout, context, t('smooth_about'))
    act(layout, 'smooth_even', 'smooth_range')


def page_more_poses(layout, context, m, wm):
    pages(layout, ('hold',))
    paragraph(layout, context, t('shift_about'))
    g = grid(layout)
    desk.op(g, 'single', 'frame_earlier', arg=-1)
    desk.op(g, 'single', 'frame_later', arg=1)
    act(layout, 'drop_pose', 'drop_pose')
    layout.separator()
    paragraph(layout, context, t('reach_about'))
    choice(layout, wm, 'm3ds_reach')
    tick(layout, wm, 'm3ds_ghosts', 'ghosts')


def page_hold(layout, context, m, wm):
    paragraph(layout, context, t('hold_about', n=context.scene.frame_current))
    between(layout, wm)
    act(layout, 'hold', 'hold_pose', main=True)


def page_add_remove(layout, context, m, wm):
    paragraph(layout, context, t('add_about'))
    button(layout, 'add_person', 'm3ds.place', main=True, kind='person')
    if m.people:
        layout.separator()
        name = m.people[min(m.asked, len(m.people) - 1)].name
        paragraph(layout, context, t('remove_about', who=name))
        act(layout, 'remove_person', 'remove_person', text=t('remove_person', who=name))


def page_make_room(layout, context, m, wm):
    paragraph(layout, context, t('make_room_about'))
    col = layout.column(align=True)
    col.scale_y = BIG
    for i, key in enumerate(('room_width', 'room_depth', 'room_height')):
        col.prop(wm, 'm3ds_room', index=i, text=t(key), translate=False)
    tick(layout, wm, 'm3ds_door', 'door')
    tick(layout, wm, 'm3ds_window', 'window')
    act(layout, 'make_room', 'make_room', main=True)


def page_models(layout, context, m, wm):
    """Ready-made models with their pictures: a press, then a click on the floor puts one there"""
    paragraph(layout, context, t('models_about'))
    shelves = layout.grid_flow(
        row_major=True, columns=3, even_columns=True, align=True
    )  # six shelves: two rows of three
    shelves.scale_y = BIG
    shelves.prop(wm, 'm3ds_models', expand=True, translate=False)
    group = wm.m3ds_models
    from .desk import op, pair, prop, words

    prop(layout, 'model_search', *pair('model_search'))
    row = layout.row(align=True)
    for key in ('all', 'favorites', 'recent'):
        op(row, 'catalog', 'catalog_' + key, arg=key, main=wm.studio_sort == key)
    ids = tuple(getattr(m, wm.studio_sort, ())) if wm.studio_sort != 'all' else ()
    query = wm.studio_model_search.strip().casefold()
    every = models.found(flow.bundle)
    # filtered once per change of the choices, not on every redraw
    found = (
        _cached(
            'models',
            (id(every), len(every), group, wm.studio_sort, ids, query),
            lambda: _models(every, group, wm.studio_sort, ids, query),
        )
        or []
    )
    if group == 'own':
        row = layout.row(align=True)
        for unit in ('m', 'cm', 'mm'):
            op(row, 'unit', unit, unit, unit, main=wm.studio_unit == unit)
    if m.staged:
        dims = ' × '.join(f'{n:.3g}' for n in m.staged[1]['size']) + ' m'
        words(layout, dims, dims)
        row = layout.row(align=True)
        op(row, 'approve_model', 'accept_scale', main=True)
        op(row, 'discard_model', 'discard_model')
    if found and group != 'own':
        paragraph(layout, context, t('models_count', n=len(found)))
    g = layout.grid_flow(row_major=True, columns=3, even_columns=True, even_rows=True, align=False)
    for x in found:
        cell = g.column(align=True)
        if x['thumb']:
            cell.template_icon(icon_value=models.icon(x), scale=4.2)
        row = cell.row(align=True)
        row.operator('m3ds.place', text=pick(x['name']), translate=False).kind = 'model:' + x['id']
        if x.get('size'):
            cell.label(text='×'.join(f'{v:.1f}' for v in x['size']) + ' m', translate=False)  # width × depth × height
        sub = cell.row(align=True)
        op(sub, 'favorite', '', '', x['id'], 'SOLO_ON' if x['id'] in m.favorites else 'SOLO_OFF')
        if work.chosen():
            op(sub, 'replace', 'replace_model', arg=x['id'])
        if x['where'] == 'own':
            row.operator('m3ds.remove_model', text='', icon='X', translate=False).id = x['id']
    if group == 'own':
        if not found:
            paragraph(layout, context, t('no_own_models'))
        layout.operator('m3ds.add_model', text=t('add_model'), icon='IMPORT', translate=False)
        paragraph(layout, context, t('add_model_about'))


def _models(every, group, sort, ids, query):
    """The models of the page: of the shelf (all, favourites or recent), then those whose name has the words looked for"""
    if sort != 'all':
        found = sorted((x for x in every if x['id'] in ids), key=lambda x: ids.index(x['id']))
    else:
        found = [
            x for x in every if (x['where'] == 'own') == (group == 'own') and (group == 'own' or x['group'] == group)
        ]
    return [x for x in found if query in ' '.join([x['id'], *x['name']]).casefold()]


def page_clip(layout, context, m, wm):
    """A body inside a thing (or inside another person): how deep, on which frames, and the ways out"""
    from .editing import handle_name

    info = m.clip
    if not info:
        paragraph(layout, context, t('clip_none'))
        act(layout, 'clip_again', 'clip_measure', icon='VIEWZOOM')
        return
    names = m.names()
    who = names.get(info['mover']) or info['mover']
    other = (names.get(info['other']) or info['other']) if info['other'] else None
    box = layout.box()
    if not info['frames']:
        paragraph(box, context, t('clip_clear', who=who, thing=other or info['thing']), inset=20)
    else:
        paragraph(
            box,
            context,
            t(
                'clip_found',
                who=who,
                thing=other or info['thing'],
                frames=cards.frames_text(info['frames']),
                worst=info['worst'],
                cm=f"{info['cm']:.1f}",
            ),
            inset=20,
        )
        act(box, '', 'goto', info['worst'], text=t('clip_worst', n=info['worst']), icon='VIEWZOOM')
    if info['frames']:
        if info['other']:
            act(layout, '', 'clip_person', 'other', main=True, text=t('clip_person', who=other))
            act(layout, '', 'clip_person', 'mover', text=t('clip_person', who=who))
        else:
            if info['still']:
                act(layout, 'clip_thing', 'clip_thing', main=True)
            act(layout, '', 'clip_person', 'mover', main=not info['still'], text=t('clip_person', who=who))
            if info['limb']:
                act(layout, '', 'clip_person', 'limb', text=t('clip_limb', limb=handle_name(info['limb'])))
        paragraph(layout, context, t('clip_about'))
    act(layout, 'clip_again', 'clip_measure', icon='FILE_REFRESH')


def page_place(layout, context, m, wm):
    """A person in another place than in the video: drag, arrows, or a click on the feet in the video"""
    paragraph(layout, context, t('place_about'))
    if m.looking != 'over' or wm.m3ds_view != 'camera':
        act(layout, 'view_over', 'looking', 'over', icon='IMAGE_BACKGROUND')
    card = m.open_card if m.open_card and m.open_card.id in ('alignment_iou', 'alignment_unverified') else None
    # the key poses are looked for in every person's keys: once a second at most, not on every redraw
    frames = (
        card.frames
        if card and card.frames
        else _cached('look_frames', (str(flow.job and flow.job.folder), int(time.monotonic())), work.look_frames) or []
    )[:12]
    if frames:
        paragraph(layout, context, t('place_frames'))
        g = layout.grid_flow(row_major=True, columns=6, even_columns=True, align=True)
        for f in frames:
            act(g, '', 'goto', f, text=('● ' if f == context.scene.frame_current else '') + str(f))
    choice(layout, wm, 'm3ds_place')
    button(layout, 'place_click', 'm3ds.place', main=True, kind='spot:person', icon='RESTRICT_SELECT_OFF')
    g = grid(layout)
    for way, icon in (('left', 'TRIA_LEFT'), ('right', 'TRIA_RIGHT'), ('near', 'TRIA_DOWN'), ('far', 'TRIA_UP')):
        act(g, 'nudge_' + way, 'nudge_person', way, icon=icon)
    paragraph(layout, context, t('turn_about'))
    g = grid(layout)
    for way, icon in (('left', 'LOOP_BACK'), ('right', 'LOOP_FORWARDS')):
        act(g, 'person_' + way, 'turn_person', way, icon=icon)
    layout.separator()
    paragraph(layout, context, t('place_drag'))
    g = grid(layout)
    pages(g, ('copy_pose',))
    act(g, 'fix_compare', 'fix', 'compare')


def page_more(layout, context, m, wm):
    g = grid(layout)
    for kind in ('ground', 'ramp', 'sofa', 'counter', 'car', 'tree'):
        button(g, kind, 'm3ds.place', kind=kind)


def _span(layout, context, wm):
    """A moving camera: is the whole shot corrected, or only what is near"""
    camera = context.scene.camera
    if camera and scene_tools.is_moving(camera):
        choice(layout, wm, 'm3ds_span')


def page_lines(layout, context, m, wm):
    for key in ('lines_1', 'lines_2', 'lines_3'):
        paragraph(layout, context, t(key))
    _span(layout, context, wm)
    desk.op(layout, 'match', 'preview_match', main=True)
    act(layout, 'lines_again', 'start_lines')
    _camera_back(layout, context)


def page_move_camera(layout, context, m, wm):
    paragraph(layout, context, t('move_about'))
    _span(layout, context, wm)
    col = layout.column(align=True)
    col.scale_y = BIG
    for key in CAMERA:
        col.prop(wm, 'm3ds_cam_' + key, text=t('cam_' + key), translate=False)
    _camera_back(layout, context)


def _camera_back(layout, context):
    """The camera of the shot file, on this frame or on all of them"""
    layout.separator()
    paragraph(layout, context, t('camera_back_about'))
    g = grid(layout)
    act(g, 'camera_back_here', 'camera_back', 'here', icon='LOOP_BACK')
    act(g, 'camera_back_all', 'camera_back', 'all', icon='FILE_REFRESH')


def page_cameras(layout, context, m, wm):
    paragraph(layout, context, t('cameras_about'))
    for o in context.scene.objects:
        if o.type == 'CAMERA':
            act(
                layout,
                'cameras',
                'use_camera',
                o.name,
                text=o.name,
                icon='RADIOBUT_ON' if o == context.scene.camera else 'RADIOBUT_OFF',
            )
    act(layout, 'add_camera', 'add_camera')


def page_earlier(layout, context, m, wm):
    paragraph(layout, context, t('earlier_about'))
    desk.op(layout, 'snapshot', *desk.pair('backup_now'))
    # the folder of versions is listed every two seconds at most (a version is made beside the window after a save)
    found = (
        _cached(
            'earlier',
            (str(flow.job and flow.job.folder), m.saved, int(time.monotonic() / 2)),
            lambda: [(p.name, versions.title(flow.job, p)) for p in versions.all_of(flow.job)] if flow.job else [],
        )
        or []
    )
    if not found:
        paragraph(layout, context, t('earlier_none'))
    for name, title in found:
        act(layout, 'earlier', 'go_back', name, text=title)


PAGES = {
    'copy': page_copy,
    'feet': page_feet,
    'pin': page_pin,
    'ready': page_ready,
    'walk': page_walk,
    'smooth': page_smooth,
    'more_poses': page_more_poses,
    'hold': page_hold,
    'add_remove': page_add_remove,
    'make_room': page_make_room,
    'more': page_more,
    'models': page_models,
    'lines': page_lines,
    'move_camera': page_move_camera,
    'cameras': page_cameras,
    'earlier': page_earlier,
    'clip': page_clip,
    'place': page_place,
}


# ---------- The quick check in Fix ----------


def quick(layout, context, m, card_list, status_row, sign):
    """What the quick check found; after a fix, the problem before and after"""
    q, n = m.quick, len(m.to_fix)
    heading(layout, t('quick_title'))
    if q.get('saved'):
        paragraph(layout, context, t('quick_as_of', time=q['saved']))
    stale = flow.changed()
    if stale:
        paragraph(layout, context, t('stale'))
    if q.get('card'):
        box, left = layout.box(), q['left']

        def level(c):
            return 'bad' if c.level == 'fail' else 'warn'

        heading(box, t('before') + pick(q['card'].title), sign(level(q['card'])))
        paragraph(box, context, pick(q['card'].text), inset=20)
        heading(box, t('after') + (pick(left.title) if left else t('gone')), sign(level(left) if left else 'good'))
        if left:
            paragraph(box, context, pick(left.text), inset=20)
        if q.get('added'):
            heading(box, t('new_findings', n=len(q['added'])), sign('warn'))
            for finding in q['added']:
                paragraph(box, context, pick(finding.title), inset=20)
        if m.restore_fix and m.restore_fix[1] == m.quick_stamp and not stale:  # a link in the box it undoes
            row = box.row()
            row.alignment = 'LEFT'
            desk.op(row, 'undo_fix', *desk.pair('undo_fix'), icon='LOOP_BACK', emboss=False)
    said(layout, context)
    heading(
        layout,
        t('quick_0') if not m.cards else t('count_1') if n == 1 else t('count_n', n=n) if n else t('quick_notes'),
        sign('bad' if n else 'good'),
    )
    card_list(layout, context, m)
    button(layout, 'manual_edit', 'm3ds.step', n=3)
    paragraph(layout, context, t('quick_about'))
    check_button(layout, m, main=stale or not n)
