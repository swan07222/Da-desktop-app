"""Non-destructive navigation of check findings and reviewer notes."""

import re


def timeline(cards, first, last):
    """Keep every distinct frame, giving failures priority on a shared frame."""
    points = {}
    for index, card in enumerate(cards):
        for frame in [card.frame, *(card.frames or ())]:
            if isinstance(frame, int) and first <= frame <= last:
                if frame not in points or (card.level == 'fail' and cards[points[frame]].level != 'fail'):
                    points[frame] = index
    return sorted(points.items())


def next_point(points, current, step):
    if not points:
        return None
    if step > 0:
        return next((p for p in points if p[0] > current), points[0])
    return next((p for p in reversed(points) if p[0] < current), points[-1])


def note_range(line, first, last):
    match = re.search(r'(?:\bframes?\s*[:#]?\s*|第\s*|帧\s*)(\d+)(?:\s*[-–—至~]\s*(\d+))?', line, re.I)
    if match:
        a, b = int(match[1]), int(match[2] or match[1])
        if first <= a <= b <= last:
            return a, b


def jump_issue(context, frame=None, step=1):
    from . import flow, model, ui

    m, scene = model.now, context.scene
    if not flow.job or not m.showing_cards or not flow.can_change() or m.help:
        return False
    points = timeline(m.cards, scene.frame_start, scene.frame_end)
    point = (
        next_point(points, scene.frame_current, step)
        if frame is None
        else next((p for p in points if p[0] == frame), None)
    )
    if not point:
        return False
    target, m.card = point
    m.open, m.shown, m.show_others = '', False, True
    if m.zoomed:
        ui.through_camera(True)
    ui.show_card()
    scene.frame_set(target)
    flow.redraw()
    return True


def draw_timeline(layout, context, m):
    from . import desk, flow
    from .texts import t

    scene = context.scene
    from .ui_check import _cached

    points = _cached(
        'timeline',
        (m.cards, scene.frame_start, scene.frame_end),
        lambda: timeline(m.cards, scene.frame_start, scene.frame_end),
    )
    if not points:
        return
    box = layout.box()
    row = box.row(align=True)
    desk.op(row, 'issue_step', '‹', '‹', -1)
    row.label(text=t('qc_frames', n=len(points)), translate=False)
    desk.op(row, 'issue_step', '›', '›', 1)
    center = next((i for i, (f, _) in enumerate(points) if f >= scene.frame_current), len(points))
    start = max(0, min(len(points) - 8, center - 3))
    grid = box.grid_flow(row_major=True, columns=4, even_columns=True, align=True)
    for f, index in points[start : start + 8]:
        label = ('! ' if m.cards[index].level == 'fail' else '') + str(f)
        button = grid.operator('m3ds.desk', text=label, depress=f == scene.frame_current, translate=False)
        button.action, button.arg = 'issue_frame', str(f)
    actors = floor_actors(m)
    if len(actors) > 1 and not flow.changed():
        desk.op(box, 'batch_feet', *desk.pair('batch_feet', n=len(actors)))


def floor_actors(m):
    known = {p.object for p in m.people}
    return list(dict.fromkeys(c.who for c in m.cards if c.fix == 'feet_on_floor' and c.who in known))


class MotionRanges:
    """Collect contiguous observations in constant space for the most pronounced intervals."""

    def __init__(self):
        self.pending = {}
        self.best = []

    def observe(self, kind, side, frame, cm):
        key = kind, side
        if key in self.pending and self.pending[key][1] != frame - 1:
            self.finish(key)
        first, _, peak = self.pending.get(key, (frame, frame, 0))
        self.pending[key] = first, frame, max(cm, peak)

    def finish(self, key):
        a, b, peak = self.pending.pop(key)
        if a == b and key[0] == 'slide':
            return
        self.best.append((peak, a, b, *key))
        self.best.sort(reverse=True)
        del self.best[6:]

    def boundary(self):
        for key in list(self.pending):
            self.finish(key)


def drift(foot, support, previous):
    """Measure relative to the surface even on a rotating or translating platform."""
    if previous is None or previous[0] != support.name:
        return None
    return (foot - support.matrix_world @ previous[1]).xy.length * 100


def inside_target(obj, point):
    """A conservative hint for solid props. Require outward-facing exits in six directions."""
    from mathutils import Vector

    for axis in range(3):
        for sign in (-1, 1):
            direction = Vector((0, 0, 0))
            direction[axis] = sign
            hit, _, normal, _ = obj.ray_cast(point, direction)
            if not hit or normal.dot(direction) <= 0:
                return False
    return True


def inspect_motion():
    """Read the selected person's motion without modifying the scene or its QC report."""
    import bpy
    import time
    from . import editing, flow, frames, model, pose_tools as pose, scene_tools, work

    m, scene, wm = model.now, bpy.context.scene, bpy.context.window_manager
    root, rig = work.who()
    if not flow.can_change() or not flow.job or not root or not rig:
        return
    first, last = work.span()
    if first > last:
        return
    target = scene.objects.get(wm.studio_target)
    if target and target.type != 'MESH':
        target = None
    fps = scene.render.fps / scene.render.fps_base
    cuts = frames.cuts()
    who = m.names().get(root.name, root.name)

    def scan(_):
        here, subframe = scene.frame_current, scene.frame_subframe
        started_scan = time.perf_counter()
        worst, prior, velocity = {}, {}, {}
        ranges = MotionRanges()
        selected = {side: getattr(wm, 'studio_support_' + side.lower()) for side in 'LR'}
        people = scene_tools.people_names()
        meshes = pose.body_meshes(root)
        feet = {side: editing.foot_meshes(meshes, side) for side in 'LR'}
        objects = [
            o
            for o in scene.objects
            if o.type == 'MESH' and (o.name in selected.values() or ('' in selected.values() and o.name not in people))
        ]
        contacts = {}
        missing = set()
        slow = (0, first)

        def peak(name, amount, frame):
            if amount > worst.get(name, (0, 0))[0]:
                worst[name] = (amount, frame)

        try:
            for f in range(first, last + 1):
                if f in cuts:
                    prior.clear()
                    velocity.clear()
                    contacts.clear()
                    ranges.boundary()
                started = time.perf_counter()
                scene.frame_set(f)
                slow = max(slow, ((time.perf_counter() - started) * 1000, f))
                deps = bpy.context.evaluated_depsgraph_get()
                bounds = list(pose.surface_bounds(objects, deps))
                obj = target.evaluated_get(deps) if target else None
                if obj:
                    matrix = obj.matrix_world.copy()
                    back = matrix.inverted_safe()
                    for bone in ('pelvis', 'chest'):
                        local = back @ editing.point(rig, bone)
                        if inside_target(obj, local):
                            hit, nearest, _, _ = obj.closest_point_on_mesh(local)
                            if hit:
                                ranges.observe('body', bone, f, (matrix @ nearest - matrix @ local).length * 100)
                for side in 'LR':
                    key = 'foot_ik.' + side
                    foot = editing.point(rig, key)
                    low = editing.foot_low(rig, side, feet[side], deps)
                    chosen = selected[side]
                    suitable = (
                        row for row in bounds if (row[0].name == chosen if chosen else row[0].name not in people)
                    )
                    z, support = pose.surface_hit(suitable, low, 1.0)
                    gap = low.z - z if z is not None else None
                    if gap is not None:
                        peak('gap', gap * 100, f)
                        peak('sink', -gap * 100, f)
                        if gap < -0.01:
                            ranges.observe('sink', side, f, -gap * 100)
                    elif chosen:
                        missing.add(side)
                    if gap is not None and abs(gap) <= 0.02:
                        cm = drift(foot, support, prior.get(key))
                        if cm is not None:
                            peak('slide', cm, f)
                            if cm > 1:
                                ranges.observe('slide', side, f, cm)
                        prior[key] = support.name, support.matrix_world.inverted_safe() @ foot
                    else:
                        prior.pop(key, None)
                    if obj:
                        hand = editing.point(rig, 'hand_ik.' + side)
                        local = back @ hand
                        hit, nearest, normal, _ = obj.closest_point_on_mesh(local)
                        if hit:
                            cm = (matrix @ nearest - hand).length * 100
                            peak('hand_' + side, cm, f)
                            if (local - nearest).dot(normal) < 0 and inside_target(obj, local):
                                ranges.observe('inside', side, f, cm)
                            elif cm > 5 and contacts.get(side, 0) >= 2:
                                ranges.observe('release', side, f, cm)
                            contacts[side] = contacts.get(side, 0) + 1 if cm <= 2 else 0
                        else:
                            contacts.pop(side, None)
                for key in ('master', 'hand_ik.L', 'hand_ik.R'):
                    pos = editing.point(rig, key)
                    if key in prior:
                        speed = (pos - prior[key]) * fps
                        if key in velocity:
                            peak(
                                'acceleration' if key == 'master' else 'wrist',
                                (speed - velocity[key]).length * fps,
                                f - 1,
                            )
                        velocity[key] = speed
                    prior[key] = pos
                flow.tell_progress(f - first + 1, last - first + 1, 'look')
                yield
        finally:
            scene.frame_set(here, subframe=subframe)
        worst['slow'] = slow
        ranges.boundary()
        m.motion_review = dict(
            who=who,
            actor=root.name,
            first=first,
            last=last,
            target=target.name if target else '',
            peaks=worst,
            ranges=sorted(ranges.best, key=lambda row: row[1]),
            missing=missing,
            seconds=time.perf_counter() - started_scan,
        )

    flow.begin('look', lambda tell, cancelled: None, scan)


def draw_motion(layout, context, m):
    from . import desk, work
    from .texts import t

    if not m.people or not work.who()[1]:
        return
    box = layout.box()
    a, b = work.span()
    desk.op(box, 'scan_motion', *desk.pair('scan_motion', a=a, b=b))
    report = m.motion_review
    if not report or report['actor'] != work.who()[0].name:
        return
    desk.words(box, *desk.pair('scan_last', name=report['who'], a=report['first'], b=report['last']))
    if report['target']:
        box.label(text=report['target'], translate=False)
    box.label(text=t('scan_elapsed', seconds=f"{report['seconds']:.2f}"), translate=False)
    if report['missing']:
        desk.words(box, *desk.pair('scan_support_missing'))
    if report['ranges']:
        desk.words(box, *desk.pair('scan_hint'))
        for cm, start, end, kind, side in report['ranges']:
            part = t('scan_' + side)
            label = t('scan_' + kind, part=part, cm=f'{cm:.1f}')
            span = str(start) if start == end else f'{start}–{end}'
            text = f'{span}  ·  {label}'
            desk.op(box, 'review_range', text, text, f'{start},{end}')
    for key, (value, frame) in report['peaks'].items():
        label = t('peak_' + key, value=f'{value:.2f}')
        desk.op(box, 'jump', f'{frame}  ·  {label}', f'{frame}  ·  {label}', frame)
