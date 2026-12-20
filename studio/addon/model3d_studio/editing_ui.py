"""The drawers of Advanced tools: precision, contact, timing, framing and surface. What their buttons do is in editing.py"""

from __future__ import annotations

import bpy
from mathutils import Vector

from . import flow, model, pose_tools as P, scene_tools as S, work
from .desk import op, pair, prop, words
from .texts import pick


def options(layout, key, items, value):
    """A row of choices: [(arg, text key)]"""
    row = layout.row(align=True)
    for arg, text in items:
        op(row, key, *pair(text), arg, main=arg == value)


def speed_controls(layout):
    row = layout.row(align=True)
    for speed, text in [(0.25, '¼×'), (0.5, '½×'), (1, '1×'), (0, '■')]:
        op(row, 'speed', text, text, speed)
    prop(row, 'loop', *pair('adv_loop'))


def precision(layout, wm, rig):
    from .editing import handle_name

    handle = wm.studio_handle
    op(layout, 'cycle', *pair('adv_next_part'), icon='LOOP_FORWARDS')
    for group in [('hand_ik.L', 'hand_ik.R'), ('foot_ik.L', 'foot_ik.R'), ('master', 'pelvis', 'head')]:
        row = layout.row(align=True)
        for x in group:
            op(row, 'handle', handle_name(x), handle_name(x), x, main=x == handle)
    options(layout, 'axis', [('side', 'adv_side'), ('depth', 'adv_depth'), ('z', 'adv_height')], wm.studio_axis)
    row = layout.row(align=True)
    prop(row, 'cm', *pair('adv_cm'))
    for step in (-1, 1):
        op(row, 'nudge', '−' if step < 0 else '+', '−' if step < 0 else '+', step)
    if handle in P.ENDS:
        row = layout.row(align=True)
        pinned = rig and handle in model.now.pins.get(rig.name, {})
        op(row, 'pin', *pair('adv_release' if pinned else 'adv_pin'), main=bool(pinned))
        prop(row, 'bend', *pair('adv_bend'))
        if wm.studio_bend:
            row = layout.row(align=True)
            prop(row, 'angle', *pair('adv_angle'))
            for n in (-1, 1):
                op(row, 'swivel', *pair('adv_bend_turn'), n, 'TRIA_LEFT' if n < 0 else 'TRIA_RIGHT')
    options(
        layout, 'part', [('all', 'adv_whole'), ('upper', 'adv_upper'), ('lower', 'adv_lower')], wm.studio_proportion
    )
    options(layout, 'part', [('R', 'adv_arm_r'), ('L', 'adv_arm_l')], wm.studio_proportion)
    options(layout, 'part', [('legR', 'adv_leg_r'), ('legL', 'adv_leg_l')], wm.studio_proportion)
    from .ui_work import act

    row = layout.row()
    act(row, 'mirror_pose', 'mirror_pose')
    act(row, 'ready_poses', 'page', 'ready_poses')


def target_field(layout, key='target', text='adv_target'):
    layout.prop_search(
        bpy.context.window_manager,
        'studio_' + key,
        bpy.context.scene,
        'objects',
        text=pick(pair(text)),
        translate=False,
    )


def contacts(layout, wm):
    from .editing import handle_name

    from .ui_work import between

    between(layout, wm)
    for side in 'LR':
        target_field(layout, 'support_' + side.lower(), 'adv_support_' + side.lower())
    op(layout, 'measure', *pair('adv_measure'))
    gaps = getattr(model.now, 'measure', {})
    if gaps:
        gap_text = ' · '.join(k + ' ' + (f'{v * 100:.1f} cm' if v is not None else '—') for k, v in gaps.items())
        words(layout, gap_text, gap_text)
        if all(v is not None for v in gaps.values()) and abs(gaps['L'] - gaps['R']) < 0.015:
            words(layout, *pair('adv_gaps_same'))
            from .ui_work import act

            act(layout, 'feet_on_floor', 'feet_range')
        else:
            words(layout, *pair('adv_gaps_differ'))
    row = layout.row(align=True)
    for key in 'LR':
        op(row, 'foot', *pair('adv_foot_' + key.lower()), key)
    target_field(layout)
    op(layout, 'seat', *pair('adv_seat'))
    prop(layout, 'world', *pair('adv_point'))
    row = layout.row(align=True)
    op(row, 'anchor_point', *pair('adv_use_limb'))
    op(row, 'anchor_point', *pair('adv_use_point'), 'point')
    op(
        layout, 'anchor', *pair('adv_follow', limb=handle_name(wm.studio_handle).lower())
    )  # lower() leaves Chinese as it is
    prop(layout, 'cm', *pair('adv_move_cm'))
    row = layout.row(align=True)
    op(row, 'offset', *pair('adv_down'), -1)
    op(row, 'offset', *pair('adv_up'), 1)
    if getattr(model.now, 'last_offset', None) is not None:
        op(row, 'reuse', *pair('adv_again'))
    op(layout, 'trail', *pair('adv_path_thing'))


def timing(layout, wm, m):
    from .ui_work import between

    between(layout, wm)
    speed_controls(layout)
    f = work.frame()
    row = layout.row(align=True)
    op(row, 'protect', *pair('adv_protect'), main=f in m.local.get('protected', []))
    op(row, 'zoom', *pair('adv_zoom_problem'), 'issue')
    op(row, 'zoom', *pair('adv_zoom_all'), 'all')
    row = layout.row(align=True)
    op(row, 'mark_scene', *pair('adv_event_scene'))
    op(row, 'mark_video', *pair('adv_event_video'))
    prop(layout, 'offset', *pair('adv_offset'))
    prop(layout, 'skip_keys', *pair('adv_skip'))
    op(layout, 'shift', *pair('adv_shift'))
    row = layout.row(align=True)
    op(row, 'trail', *pair('adv_path_part'))
    op(row, 'trail_camera', *pair('adv_path_camera'))
    op(row, 'clear_trail', *pair('adv_path_hide'))
    trail_info(layout, m)


def trail_info(layout, m):
    if len(m.trail) > 1:
        pairs = sorted([((b[2] - a[2]).length, b[0]) for a, b in zip(m.trail, m.trail[1:])], reverse=True)
        for delta, frame in pairs[:3]:
            op(layout, 'jump', *pair('adv_jump', frame=frame, cm=f'{delta * 100:.1f}'), frame)


def framing(layout, wm, m):
    s = bpy.context.scene
    prop(layout, 'lock', *pair('adv_lock'))
    if s.camera:
        layout.label(text=s.camera.name, icon='CAMERA_DATA', translate=False)
    for marker in s.timeline_markers:
        if marker.camera:
            name = f'{marker.frame} · {marker.camera.name}'
            op(layout, 'jump', name, name, marker.frame)
    row = layout.row(align=True)
    op(row, 'video', *pair('adv_video_only'), main=m.last_view is not None)
    op(row, 'wipe', *pair('adv_wipe'), main=m.wipe)
    if m.wipe:
        prop(layout, 'wipe', *pair('adv_divider'))
    prop(layout, 'contrast', *pair('adv_contrast'))
    options(layout, 'view', [('over', 'adv_overlay'), ('beside', 'adv_pair'), ('lines', 'adv_lines')], m.looking)
    words(layout, *pair('adv_points_about'))
    prop(layout, 'world', *pair('adv_point'))
    prop(layout, 'uv', *pair('adv_uv'))
    row = layout.row(align=True)
    op(row, 'landmark', *pair('adv_add_point'))
    op(row, 'reset_points', *pair('adv_clear'))
    suspect = None
    if s.camera and 5 <= len(m.landmarks) <= 32:
        from .editing import suspect_point
        from .ui_check import _cached

        cam = s.camera
        signature = (
            tuple(m.landmarks),
            tuple(map(tuple, cam.matrix_world)),
            cam.data.type,
            cam.data.lens,
            S.rays(s, cam),
            cam.data.shift_x,
            cam.data.shift_y,
        )
        suspect = _cached('landmark_fit', signature, lambda: suspect_point(cam, m.landmarks))
        if suspect is not None:
            words(layout, *pair('adv_suspect_point', n=suspect + 1))
    for i, (pos, uv) in enumerate(m.landmarks):
        q = S.to_picture(s, s.camera, Vector(pos)) if s.camera else None
        row = layout.row(align=True)
        row.alert = i == suspect
        delta = (
            f'Δ {(q.x - uv[0]) * s.render.resolution_x:.1f}, {(q.y - uv[1]) * s.render.resolution_y:.1f} px'
            if q is not None
            else '—'
        )
        row.label(text=f'{i + 1}  {delta}', translate=False)
        op(row, 'remove_point', *pair('adv_remove_point'), i)
    op(layout, 'solve', *pair('adv_solve'))


def issue_link(layout, card):
    from .cards import frames_text

    span = frames_text(card.frames or ([card.frame] if card.frame is not None else []))
    label = (span + ' · ' if span else '') + pick(card.title)
    op(layout, 'issue', label, label, 0, 'BACK')


def tools(layout, context, m):
    """The problem being fixed, over the tools: always on screen"""
    if flow.job and m.cards:
        issue_link(layout, m.cards[m.card])


def advanced(layout, context, m):
    from .editing import dependents

    """Inside Advanced tools (folded): the notes on the picture and the drawers of the tab (fine moves, contact, timing, camera and cuts)"""
    wm = context.window_manager
    if not flow.job:
        return
    if wm.m3ds_tab == 'camera':
        tabs = [('framing', 'adv_framing'), ('time', 'adv_timing')]
    elif wm.m3ds_tab == 'room':
        tabs = [('surface', 'adv_surface'), ('time', 'adv_timing')]
    else:
        tabs = [('precision', 'adv_precision'), ('contact', 'adv_contact'), ('time', 'adv_timing')]
    options(layout, 'drawer', tabs, m.drawer)
    if m.drawer not in {t[0] for t in tabs}:
        return
    box = layout.box()
    if m.drawer == 'precision':
        precision(box, wm, work.who()[1])
    elif m.drawer == 'contact':
        contacts(box, wm)
        trail_info(box, m)
    elif m.drawer == 'time':
        timing(box, wm, m)
    elif m.drawer == 'framing':
        framing(box, wm, m)
    elif m.drawer == 'surface':
        o = work.chosen()
        if o:
            target_field(box)
            op(box, 'align', *pair('adv_align'))
            prop(box, 'cm', *pair('adv_raise_cm'))
            words(box, *pair('adv_on_top', names=', '.join(x.name for x in dependents(o, S.people_names()))))
            row = box.row()
            op(row, 'carry', *pair('adv_only_this'), 'one')
            op(row, 'carry', *pair('adv_carry'), 'all')
        else:
            words(box, *pair('adv_pick_thing'))
