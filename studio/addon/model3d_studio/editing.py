"""Precision, contact, timeline and framing tools for the simple editor."""

from __future__ import annotations

import math
import shutil
import bpy
from mathutils import Matrix, Vector
import numpy as np

from . import flow, fixes, guard, look, model, models, pose_tools as P, scene_tools as S, work
from .desk import op, pair, prop, words, local
from .packcheck import Stop
from .texts import pick


def handle_name(key):
    names = {
        'hand_ik': ('手', 'hand'),
        'foot_ik': ('脚', 'foot'),
        'master': ('全身', 'Body'),
        'pelvis': ('胯', 'Hips'),
        'head': ('头', 'Head'),
        'chest': ('胸', 'Chest'),
    }
    part, _, side = key.partition('.')
    return (pick(('左', 'Left ')) if side == 'L' else pick(('右', 'Right ')) if side else '') + pick(names.get(part, (key, key)))


def error(zh, en):
    raise Stop(zh, en)


def check_span(a, b):
    if a > b or guard.conflict(a, b):
        error('请避开切镜和受保护的姿势。', 'Choose frames within one cut, away from protected poses.')


def point(rig, bone):
    return rig.matrix_world @ rig.pose.bones[bone].head


def place(rig, bone, target):
    pb = rig.pose.bones[bone]
    matrix = pb.matrix.copy()
    matrix.translation = rig.matrix_world.inverted() @ target
    pb.matrix = matrix


def keep_pins(rig, before):
    for key, pos in getattr(model.now, 'pins', {}).get(rig.name, {}).items():
        bpy.context.view_layer.update()
        upper, lower, _ = next(t for t in P.CHAINS if t[-1] == key)
        u, l = (rig.pose.bones[P.LIMBS[k]] for k in (upper, lower))
        if (rig.matrix_world.inverted() @ pos - u.head).length > u.length + l.length + 0.003:
            P.put(rig, before)
            return False
        place(rig, key, pos)
    return True


def apply_part(rig, before, mode):
    arms = ('upper_arm', 'forearm', 'hand_ik')
    legs = ('thigh', 'shin', 'foot_ik')
    for (bone, attr), value in before.items():
        keep = (
            mode == 'all'
            or (mode == 'upper' and bone.startswith((*arms, 'chest', 'head')))
            or (mode == 'lower' and bone.startswith((*legs, 'pelvis')))
            or (mode in ('L', 'R') and bone.endswith('.' + mode) and bone.startswith(arms))
            or (mode in ('legL', 'legR') and bone.endswith('.' + mode[-1]) and bone.startswith(legs))
        )
        if not keep:
            setattr(rig.pose.bones[bone], attr, value)
    bpy.context.view_layer.update()


def nudge(rig, bone, step, swivel=False):
    check_span(work.frame(), work.frame())
    wm = bpy.context.window_manager
    before = P.values(rig)
    if swivel and bone in P.ENDS:
        drag = object.__new__(P.Drag)
        drag.rig, drag.bone = rig, bone
        drag.start = {b: rig.pose.bones[b].matrix.copy() for b in P.BONES}
        drag._swivel(math.radians(wm.studio_angle * step))
    elif bone in P.PLACED:
        axis = Vector((0, 0, 1))
        if wm.studio_axis == 'depth':
            axis = -look.areas()['view'].spaces.active.region_3d.view_matrix.inverted().col[2].xyz
        elif wm.studio_axis == 'side':
            axis = look.areas()['view'].spaces.active.region_3d.view_matrix.inverted().col[0].xyz
        place(rig, bone, point(rig, bone) + axis.normalized() * (wm.studio_cm / 100 * step))
    else:
        error('请选择手、脚、胯或全身。', 'Select a hand, foot, hips or body.')
    if not keep_pins(rig, before):
        error('固定点超出手脚可达范围。', 'Pinned limb cannot reach. Reduce the move.')
    work._changed(rig, before, 'Precision move')


def support_gap(root, rig, side, support):
    scene = bpy.context.scene
    deps = bpy.context.evaluated_depsgraph_get()
    name = '左' if side == 'L' else '右'
    meshes = [o for o in P.body_meshes(root) if o.name.endswith((name + '小腿', name + '脚'))]
    low = P._low(meshes, deps) if meshes else None
    if low is None:
        low = point(rig, 'foot_ik.' + side)
    skip = {o.name for o in scene.objects if o.name != support} if support else S.people_names()
    z = P.surface(scene, deps, low, skip, 1.0)
    return low.z - z if z is not None else None


def measure(root, rig, wm):
    gaps = {side: support_gap(root, rig, side, getattr(wm, 'studio_support_' + side.lower())) for side in 'LR'}
    model.now.measure = gaps
    return gaps


def offset_work(rig, bone, a, b, kind, obj=None, target=None):
    """Bake per-frame targets relative to master, with unchanged keys either side."""

    def run(p):
        s = bpy.context.scene
        here, table, points = work.frame(), {}, []
        first, last = max(s.frame_start, a - 1), min(s.frame_end, b + 1)
        for f in range(first, last + 1):
            s.frame_set(f)
            at = point(rig, bone)
            if a <= f <= b:
                if kind == 'anchor':
                    at = obj.matrix_world @ target
                elif kind == 'track':
                    at = target.get(f, at)
                elif kind == 'foot':
                    gap = support_gap(work.who()[0], rig, bone[-1], target)
                    if gap is None:
                        raise fixes.Stuck('nothing_under')
                    at.z -= gap
                else:
                    at += rig.matrix_world.to_quaternion() @ target
                points.append((f, at))
            home = rig.pose.bones['master'].matrix @ P._rest(rig, 'master').inverted() @ P._rest(rig, bone)
            table[f] = {(bone, 'location'): home.inverted() @ (rig.matrix_world.inverted() @ at)}
            yield f - first + 1, last - first + 1
        P.write(rig, table, 'LINEAR')
        s.frame_set(here)
        return {'frames': list(range(a, b + 1)), 'label': handle_name(bone)}

    return run


def shift_work(rig, keys, by):
    def run(p):
        table = {f + by: P._all_at(rig, f) for f in keys}
        for f in keys:
            P.clear(rig, f, f)
        P.write(rig, table)
        yield 1, 1
        s = bpy.context.scene
        outside = set(P.pose_frames(rig)) - {k + by for k in keys}
        first, last = min(keys) + min(0, by), max(keys) + max(0, by)
        low = max((k for k in outside if k < first), default=s.frame_start)
        high = min((k for k in outside if k > last), default=s.frame_end)
        check_span(low, high)
        return dict(
            frames=list(range(low, high + 1)),
            label=', '.join(f'{f}→{f + by}' for f in keys[:8]) + f' · {len(keys)} ' + pick(('个关键姿势', 'key poses')) + f'  {by:+d}',
        )

    return run


def shift_range(rig, keys, by):
    s = bpy.context.scene
    if not by or not keys or min(keys) + by < s.frame_start or max(keys) + by > s.frame_end:
        error('选择关键姿势和有效的移动范围。', 'Select keys and an offset inside this shot.')
    check_span(min(keys) + min(0, by), max(keys) + max(0, by))
    occupied = set(P.pose_frames(rig)) - set(keys)
    while any(f + by in occupied for f in keys):
        if not bpy.context.window_manager.studio_skip_keys:
            error('目标帧已占用，请改变偏移量或勾选跳过。', 'A pose occupies the target. Change the offset or enable Skip collisions.')
        skipped = {f for f in keys if f + by in occupied}
        keys = [f for f in keys if f not in skipped]
        occupied.update(skipped)
        if not keys:
            error('没有空余位置。', 'No free targets. Try another offset.')
    work.preview('timing', [rig], shift_work(rig, keys, by))


def trail(rig, bone, a, b, obj=None):
    s, m = bpy.context.scene, model.now
    here, result = work.frame(), []
    try:
        for f in range(a, b + 1):
            s.frame_set(f)
            p = s.camera.matrix_world.translation.copy() if bone == 'camera' else point(rig, bone)
            result.append((f, p, obj.matrix_world.inverted() @ p if obj else p))
    finally:
        s.frame_set(here)
    if obj:
        result = [(f, obj.matrix_world @ relative, relative) for f, _, relative in result]
    m.trail = result


def run_loop(speed):
    s, m = bpy.context.scene, model.now
    m.play_range = None
    if not speed:
        return
    if bpy.context.screen.is_animation_playing:
        bpy.ops.screen.animation_cancel(restore_frame=False)
    frames = work.preview_frames(m.preview) if m.preview else {}
    a, b = (frames['first'], frames['last']) if frames else work.span()
    low, high = guard.bounds(min(b, max(a, work.frame())))
    a, b = max(low, a - 3), min(high, b + 3)
    if a > b:
        return
    token = object()
    m.play_range = token
    loop = bpy.context.window_manager.studio_loop
    tick = s.render.fps_base / (s.render.fps * speed)
    s.frame_set(a)

    def advance():
        if m.play_range is not token or m.progress or bpy.context.scene != s or m.step < 3:
            return None
        if not loop and s.frame_current >= b:
            m.play_range = None
            return None
        s.frame_set(a if s.frame_current >= b else s.frame_current + 1)
        flow.redraw()
        return tick

    bpy.app.timers.register(advance, first_interval=tick)


def selection(scope):
    s = bpy.context.scene
    if scope == 'all':
        return s.frame_start, s.frame_end
    m = model.now
    frames = m.preview.facts['frames'] if m.preview else m.cards[m.card].frames if m.cards else []
    return (min(frames), max(frames)) if frames else work.span()


def timeline_zoom(scope):
    area = look.areas().get('time')
    if not area:
        return
    a, b = selection(scope)
    region = next(r for r in area.regions if r.type == 'WINDOW')
    with bpy.context.temp_override(window=work.window(), area=area, region=region):
        bpy.ops.action.view_all()
        if scope != 'all':
            x1 = region.view2d.view_to_region(a - 3, 0, clip=False)[0]
            x2 = region.view2d.view_to_region(b + 3, 0, clip=False)[0]
            if x2 > x1:
                bpy.ops.view2d.zoom_border('EXEC_DEFAULT', xmin=x1, xmax=x2, ymin=0, ymax=region.height)


def replace_thing(o, key):
    old_size = S.size_of(o)
    obj = models.make(flow.bundle, key, o.matrix_world.translation.copy(), o.matrix_world.to_euler().z)
    if obj is None:
        return work.tell('model_gone')
    size = S.size_of(obj)
    obj.scale.x = old_size[0] / max(size[0], 0.001)
    obj.scale.y = old_size[1] / max(size[1], 0.001)
    bpy.context.view_layer.update()
    lo, hi = S.box_of(o)
    mid = o.matrix_world @ ((lo + hi) * 0.5)
    obj.location.xy = mid.xy
    obj.location.z += S.bottom(o) - S.bottom(obj)
    S.remove(o)
    work.choose_thing(obj)
    model.now.page = ''
    work.step('Replace prop')


def align(o, target):
    if target is None or target == o or target.type != 'MESH':
        error('选择相邻物体或墙壁。', 'Choose a different wall or neighbor.')
    o.rotation_euler.z = target.matrix_world.to_euler().z
    bpy.context.view_layer.update()
    inv = target.matrix_world.inverted()
    corners = [inv @ o.matrix_world @ Vector(c) for c in o.bound_box]
    lo, hi = S.box_of(target)
    delta = min((abs(d), i, d) for i in (0, 1) for d in (hi[i] - min(c[i] for c in corners), lo[i] - max(c[i] for c in corners)))
    o.location += target.matrix_world.col[delta[1]].xyz * delta[2]
    work.step('Align to neighbor')


def dependents(o):
    inv = o.matrix_world.inverted()
    lo, hi = S.box_of(o)
    out = []
    for other in bpy.context.scene.objects:
        if other == o or not S.movable(other):
            continue
        p = inv @ Vector((*other.matrix_world.translation.xy, S.bottom(other)))
        if abs(p.z - hi.z) < 0.035 and all(lo[i] - 0.01 <= p[i] <= hi[i] + 0.01 for i in (0, 1)):
            out.append(other)
    return out


def move_support(o, carry, amount):
    s = bpy.context.scene
    props = [o, *(dependents(o) if carry else [])]
    if any(t.parent or t.animation_data or t.constraints for t in props):
        error('请选择静止的独立物体。', 'Choose a static surface with independent static props.')
    frames = list(range(s.frame_start, s.frame_end + 1))
    from .picture import rig_of

    actors = []
    if carry:
        for person in model.now.people:
            root = s.objects.get(person.object)
            rig = rig_of(root)
            if rig and P.is_standard(rig):
                actors.append((root, rig))

    def change(p):
        contacts = {rig: {} for _, rig in actors}
        for i, f in enumerate(frames):
            s.frame_set(f)
            for root, rig in actors:
                for side in 'LR':
                    gap = support_gap(root, rig, side, o.name)
                    if gap is not None and abs(gap) <= 0.035:
                        contacts[rig][f] = amount
                        break
            yield i + 1, len(frames)
        names = [x.name for x in props]
        for root, rig in actors:
            if contacts[rig]:
                fixes._raise(root, rig, contacts[rig])
                names.append(root.name)
        for item in props:
            item.location.z += amount
        return dict(frames=frames, label=', '.join(names))

    work.preview('support', props + [rig for _, rig in actors], change)


def camera_work(camera, method):
    def apply(p):
        s, f = bpy.context.scene, work.frame()
        before, lens = camera.matrix_world.copy(), camera.data.lens
        result = method()
        if result is not True:
            raise fixes.Stuck(result)
        bpy.context.view_layer.update()
        S.move_camera(camera, before, lens, f, bpy.context.window_manager.m3ds_span == 'whole')
        yield 1, 1
        return dict(frames=list(range(s.frame_start, s.frame_end + 1)), issue=f)

    if camera.parent or camera.constraints or bpy.context.window_manager.studio_lock:
        error('相机已锁定或受约束。', 'Unlock the camera or resolve camera constraints first.')
    work.preview('framing', [camera, camera.data], apply)


def solve(camera, pairs):
    """Fit camera-local translation and focal length to manually matched world points."""
    if len(pairs) < 4 or camera.data.type != 'PERSP':
        return 'need_landmarks'
    s = bpy.context.scene
    f, aspect = S.rays(s, camera)
    xyz = np.array([tuple(camera.matrix_world.inverted() @ Vector(p)) for p, _ in pairs])
    uv = np.array([tuple(q) for _, q in pairs]) - 0.5
    uv[:, 1] *= aspect
    a, b = [], []
    for (x, y, z), (u, v) in zip(xyz, uv):
        a.extend([[x, -1, 0, -u], [y, 0, -1, -v]])
        b.extend([-u * z, -v * z])
    sol, _, rank, singular = np.linalg.lstsq(a, b, rcond=None)
    scale, tx, ty, tz = sol
    if rank < 4 or singular[-1] < 1e-5 or scale <= 0 or not 8 <= camera.data.lens * scale / f <= 300:
        return 'need_landmarks'
    delta = Vector((float(tx / scale), float(ty / scale), float(tz)))
    depth = tz - xyz[:, 2]
    if min(depth) < 0.05 or np.max(np.abs((xyz[:, :2] - np.array(delta[:2])) * scale / depth[:, None] - uv)) > 0.018:
        return 'landmarks_disagree'
    camera.matrix_world = camera.matrix_world @ Matrix.Translation(delta)
    camera.data.lens *= scale / f
    return True


def dispatch(action, arg, context):
    s, wm, m, j = context.scene, context.window_manager, model.now, flow.job
    root, rig = work.who()
    bone, f, camera, o = wm.studio_handle, work.frame(), s.camera, work.chosen()
    target = s.objects.get(wm.studio_target)
    a, b = work.span()
    if action == 'cycle':
        from .picture import HANDLES

        available = [key for key in HANDLES if rig and key in rig.pose.bones]
        if available:
            i = available.index(bone) if bone in available else -1
            wm.studio_handle = available[(i + 1) % len(available)]
    elif action == 'protect':
        frames = set(m.local.get('protected', []))
        local(protected=sorted(frames ^ {f}))
    elif action == 'zoom':
        timeline_zoom(arg)
    elif action == 'speed':
        run_loop(float(arg))
    elif action == 'side':
        wm.m3ds_view = 'free'
        view = look.areas()['view'].spaces.active.region_3d
        view.view_rotation = Matrix.Rotation(math.pi / 2, 4, 'Z').to_quaternion() @ Matrix.Rotation(math.pi / 2, 4, 'X').to_quaternion()
        if rig:
            view.view_location = point(rig, 'pelvis')
            view.view_distance = 3
    elif action == 'range':
        p = m.preview
        check_span(a, b)
        if not p or p.key not in ('feet_on_floor', 'smooth', 'pin_foot', 'jitter'):
            return
        p.finish(False)
        m.preview, m.play_range = None, None
        if p.key == 'feet_on_floor':
            action_fn = fixes.feet_on_floor(root, rig, a, b)
        elif p.key == 'smooth':
            action_fn = fixes.smooth_range(rig, a, b)
        elif p.key == 'jitter':
            action_fn = fixes.smooth_jitter(rig, a, b)
        else:
            action_fn = fixes.keep_still(rig, p.facts['limb'], a, b)
        work.preview(p.key, p.owners, action_fn, p.card)
    elif action == 'undo_fix':
        path, stamp = m.restore_fix
        if j.stamp() != stamp or flow.changed():
            error('工作已更改，请使用以前的版本。', 'Work changed. Use Earlier versions.')
        from . import versions

        versions.keep(j, always=True)
        temp = j.blend.with_suffix('.restoring')
        shutil.copyfile(path, temp)
        temp.replace(j.blend)
        m.restore_fix = None
        from .desk import outcome

        outcome('undone')
        flow.reopen()
        m.step = 3
        m.issues = False
        work.quick_check()
    elif action == 'replace' and o:
        replace_thing(o, arg)
    elif action == 'align' and o:
        align(o, target)
    elif action == 'carry' and o:
        move_support(o, arg == 'all', wm.studio_cm / 100)
    elif action == 'video':
        if m.last_view is None:
            m.last_view, wm.m3ds_video = wm.m3ds_video, 100
        else:
            wm.m3ds_video, m.last_view = m.last_view, None
    elif action == 'view':
        work.looking(arg)
        if arg == 'lines':
            bpy.context.preferences.themes[0].view_3d.wire = (wm.studio_contrast, 1 - wm.studio_contrast, 1)
    elif action == 'wipe':
        if m.wipe:
            m.wipe = False
            wm.m3ds_video = m.old_opacity
        else:
            from .desk import extract

            path = extract(j, (f - s.frame_start) / float(flow.facts['rate']), 'scale=1280:-2')
            if getattr(m, 'wipe_image', None):
                bpy.data.images.remove(m.wipe_image)
            m.wipe_image = bpy.data.images.load(str(path))
            m.wipe_frame, m.wipe, m.old_opacity = f, True, wm.m3ds_video
            wm.m3ds_video = 0
    elif action == 'landmark':
        m.landmarks.append((tuple(wm.studio_world), tuple(wm.studio_uv)))
    elif action == 'reset_points':
        m.landmarks = []
    elif action == 'solve' and camera:
        camera_work(camera, lambda: solve(camera, m.landmarks))
    elif action == 'match' and camera and m.lines:
        ends = work._person_ends()
        if not ends:
            return work.tell('lines_person')
        lines = m.lines
        invalid = next((i for i, (v, w) in enumerate(lines['lines']) if (v - w).length < 0.025), None)
        m.invalid_line = invalid
        if invalid is not None:
            error(f'请拉长第 {invalid + 1} 条线。', f'Extend line {invalid + 1}. Its endpoints are too close.')
        camera_work(camera, lambda: S.match(s, camera, lines['lines'], *lines['dots'], *ends))
    elif action == 'trail_camera' and camera:
        trail(None, 'camera', a, b)
    elif action == 'clear_trail':
        m.trail = []
    elif action == 'mark_scene':
        wm.studio_event = f
    elif action == 'mark_video':
        if not wm.studio_event:
            error('请先标记场景事件。', 'Mark the scene event first.')
        wm.studio_offset = f - wm.studio_event
    elif action == 'handle':
        wm.studio_handle = arg
    elif action == 'axis':
        wm.studio_axis = arg
    elif action == 'part':
        wm.studio_proportion = arg
    elif not rig:
        return work.tell('cannot_pose')
    elif action == 'nudge':
        nudge(rig, bone, int(arg))
    elif action == 'swivel':
        nudge(rig, bone, int(arg), True)
    elif action == 'pin':
        pins = m.pins.setdefault(rig.name, {})
        if bone in pins:
            del pins[bone]
        else:
            pins[bone] = point(rig, bone)
    elif action == 'measure':
        measure(root, rig, wm)
    elif action == 'seat':
        if target is None:
            error('请先选择座椅。', 'Select a seat first.')

        def seat(p):
            check_span(f, f)
            before = P.values(rig)
            skip = {obj.name for obj in s.objects if obj != target}
            if not P.sit(s, root, rig, skip):
                raise fixes.Stuck('no_seat')
            P.commit(rig, f, before)
            bpy.context.view_layer.update()
            gaps = measure(root, rig, wm)
            label = f'Z {point(rig, "pelvis").z:.2f} m · ' + ' / '.join(
                f'{x * 100:.1f} cm' if x is not None else '?' for x in gaps.values()
            )
            yield 1, 1
            return dict(frames=list(range(s.frame_start, s.frame_end + 1)), label=label)

        work.preview('contact', [rig], seat)
    elif action == 'trail':
        trail(rig, bone, a, b, target)
    elif action == 'shift':
        shift_range(rig, [k for k in P.pose_frames(rig) if a <= k <= b], wm.studio_offset)
    elif action == 'single':
        shift_range(rig, [f] if f in P.pose_frames(rig) else [], int(arg))
    elif action == 'anchor_point' and target:
        m.anchor = (target.name, target.matrix_world.inverted() @ (Vector(wm.studio_world) if arg else point(rig, bone)))
    elif action in ('anchor', 'foot', 'reuse', 'offset'):
        check_span(a, b)
        if action == 'foot':
            bone = 'foot_ik.' + arg
            value = getattr(wm, 'studio_support_' + arg.lower())
        elif action == 'anchor':
            if not target or getattr(m, 'anchor', (None,))[0] != target.name:
                error('先选择物体并记录接触点。', 'Choose a prop and record a contact point first.')
            value = m.anchor[1]
        elif action == 'offset':
            value = Vector((0, 0, wm.studio_cm * int(arg) / 100))
            m.last_offset = value.copy()
        else:
            value = m.last_offset.copy()
        if bone not in P.ENDS:
            error('请选择手或脚。', 'Choose a hand or foot.')
        work.preview('contact', [rig], offset_work(rig, bone, a, b, action, target, value))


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
    options(layout, 'part', [('all', 'adv_whole'), ('upper', 'adv_upper'), ('lower', 'adv_lower')], wm.studio_proportion)
    options(layout, 'part', [('R', 'adv_arm_r'), ('L', 'adv_arm_l')], wm.studio_proportion)
    options(layout, 'part', [('legR', 'adv_leg_r'), ('legL', 'adv_leg_l')], wm.studio_proportion)
    from .ui_work import act

    row = layout.row()
    act(row, 'mirror_pose', 'mirror_pose')
    act(row, 'ready_poses', 'page', 'ready_poses')


def target_field(layout, key='target', text='adv_target'):
    layout.prop_search(bpy.context.window_manager, 'studio_' + key, bpy.context.scene, 'objects', text=pick(pair(text)), translate=False)


def contacts(layout, wm):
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
    op(layout, 'anchor', *pair('adv_follow', limb=handle_name(wm.studio_handle).lower()))      # lower() leaves Chinese as it is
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
    for i, (pos, uv) in enumerate(m.landmarks):
        q = S.to_picture(s, s.camera, Vector(pos)) if s.camera else None
        if q is not None:
            layout.label(text=f'{i + 1}  Δ {(q.x - uv[0]) * s.render.resolution_x:.1f}, {(q.y - uv[1]) * s.render.resolution_y:.1f} px')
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
    """Inside Advanced tools (folded): the notes on the picture and the drawers of the tab (fine moves, contact, timing, camera and cuts)"""
    from . import desk

    wm = context.window_manager
    if not flow.job:
        return
    if not m.cards:
        desk.bookmarks(layout)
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
            words(box, *pair('adv_on_top', names=', '.join(x.name for x in dependents(o))))
            row = box.row()
            op(row, 'carry', *pair('adv_only_this'), 'one')
            op(row, 'carry', *pair('adv_carry'), 'all')
        else:
            words(box, *pair('adv_pick_thing'))
