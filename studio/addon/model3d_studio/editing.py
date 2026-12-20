"""Precision, contact, timeline and framing tools for the simple editor: what the buttons do. The drawers that show them are in
editing_ui.py (its functions are also reached from here, as before)."""

from __future__ import annotations

import math
import shutil
import bpy
from mathutils import Matrix, Vector
import numpy as np

from . import (
    contact_fixes as CF,
    flow,
    fixes,
    frames as F,
    look,
    model,
    models,
    pose_tools as P,
    scene_tools as S,
    work,
)
from .geometry import inverse
from .people import rig_of
from .desk import local
from .editing_ui import (
    advanced as advanced,
    contacts as contacts,
    framing as framing,
    issue_link as issue_link,
    options as options,
    precision as precision,
    speed_controls as speed_controls,
    target_field as target_field,
    timing as timing,
    tools as tools,
    trail_info as trail_info,
)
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
        'forearm': ('肘', 'elbow'),
        'shin': ('膝', 'knee'),
    }
    part, _, side = key.partition('.')
    return (pick(('左', 'Left ')) if side == 'L' else pick(('右', 'Right ')) if side else '') + pick(
        names.get(part, (key, key))
    )


def error(zh, en):
    raise Stop(zh, en)


def check_span(a, b):
    if a > b or F.conflict(a, b):
        error('请避开切镜和受保护的姿势。', 'Choose frames within one cut, away from protected poses.')


def point(rig, bone):
    return rig.matrix_world @ rig.pose.bones[bone].head


def place(rig, bone, target):
    pb = rig.pose.bones[bone]
    matrix = pb.matrix.copy()
    matrix.translation = inverse(rig.matrix_world) @ target
    pb.matrix = matrix


def keep_pins(rig, before):
    for key, pos in getattr(model.now, 'pins', {}).get(rig.name, {}).items():
        bpy.context.view_layer.update()
        upper, lower, _ = next(t for t in P.CHAINS if t[-1] == key)
        u, lower_bone = (rig.pose.bones[P.LIMBS[k]] for k in (upper, lower))
        if (inverse(rig.matrix_world) @ pos - u.head).length > u.length + lower_bone.length + 0.003:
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


def foot_meshes(meshes, side):
    name = '左' if side == 'L' else '右'
    return [o for o in meshes if o.name.endswith((name + '小腿', name + '脚'))]


def foot_low(rig, side, meshes, deps):
    low = P._low(meshes, deps) if meshes else None
    return low if low is not None else point(rig, 'foot_ik.' + side)


def support_gap(root, rig, side, support):
    scene = bpy.context.scene
    deps = bpy.context.evaluated_depsgraph_get()
    low = foot_low(rig, side, foot_meshes(P.body_meshes(root), side), deps)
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
            home = rig.pose.bones['master'].matrix @ inverse(P._rest(rig, 'master')) @ P._rest(rig, bone)
            table[f] = {(bone, 'location'): inverse(home) @ (inverse(rig.matrix_world) @ at)}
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
            label=', '.join(f'{f}→{f + by}' for f in keys[:8])
            + f' · {len(keys)} '
            + pick(('个关键姿势', 'key poses'))
            + f'  {by:+d}',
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
            error(
                '目标帧已占用，请改变偏移量或勾选跳过。',
                'A pose occupies the target. Change the offset or enable Skip collisions.',
            )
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
            result.append((f, p, inverse(obj.matrix_world) @ p if obj else p))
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
    low, high = F.bounds(min(b, max(a, work.frame())))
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
    inv = inverse(target.matrix_world)
    corners = [inv @ o.matrix_world @ Vector(c) for c in o.bound_box]
    lo, hi = S.box_of(target)
    delta = min(
        (abs(d), i, d) for i in (0, 1) for d in (hi[i] - min(c[i] for c in corners), lo[i] - max(c[i] for c in corners))
    )
    o.location += target.matrix_world.col[delta[1]].xyz * delta[2]
    work.step('Align to neighbor')


ON_TOP = 0.035  # metres: a thing whose foot is this close to the top of another stands on it (and a foot on a support)
ON_TOP_EDGE = 0.01  # metres: and may stand out this far over its edge


def dependents(o, people=None):
    """The things standing on o. people: scene_tools.people_names(), when the caller has it"""
    inv = inverse(o.matrix_world)
    lo, hi = S.box_of(o)
    people = S.people_names() if people is None else people
    out = []
    for other in bpy.context.scene.objects:
        if other == o or not S.movable(other, people):
            continue
        p = inv @ Vector((*other.matrix_world.translation.xy, S.bottom(other)))
        if abs(p.z - hi.z) < ON_TOP and all(lo[i] - ON_TOP_EDGE <= p[i] <= hi[i] + ON_TOP_EDGE for i in (0, 1)):
            out.append(other)
    return out


def move_support(o, carry, amount):
    s = bpy.context.scene
    props = [o, *(dependents(o) if carry else [])]
    if any(t.parent or t.animation_data or t.constraints for t in props):
        error('请选择静止的独立物体。', 'Choose a static surface with independent static props.')
    frames = list(range(s.frame_start, s.frame_end + 1))
    actors = []
    if carry:
        for person in model.now.people:
            root = s.objects.get(person.object)
            rig = rig_of(root)
            if rig and P.is_standard(rig):
                actors.append((root, rig))

    def change(p):
        contact_frames = {rig: {} for _, rig in actors}
        for i, f in enumerate(frames):
            s.frame_set(f)
            for root, rig in actors:
                for side in 'LR':
                    gap = support_gap(root, rig, side, o.name)
                    if gap is not None and abs(gap) <= ON_TOP:
                        contact_frames[rig][f] = amount
                        break
            yield i + 1, len(frames)
        names = [x.name for x in props]
        for root, rig in actors:
            if contact_frames[rig]:
                # the person rises with the support where they stand on it, and comes and goes smoothly around those frames: a rise in
                # one frame would be a jump for the checker
                eased = CF._eased(
                    CF._runs(contact_frames[rig]),
                    0,
                    CF._ease_for(abs(amount)),
                    s.frame_start,
                    s.frame_end,
                    CF._bounds(),
                )
                fixes._raise(root, rig, {f: amount * w for f, w in eased.items()})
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


def landmark_fit(camera, pairs):
    """Fit camera-local translation and focal length to manually matched world points."""
    if len(pairs) < 4 or camera.data.type != 'PERSP':
        return 'need_landmarks'
    s = bpy.context.scene
    f, aspect = S.rays(s, camera)
    xyz = np.array([tuple(inverse(camera.matrix_world.normalized()) @ Vector(p)) for p, _ in pairs])
    uv = np.array([tuple(q) for _, q in pairs]) - S.optical_center(camera, aspect)
    uv[:, 1] *= aspect
    if not (np.isfinite(xyz).all() and np.isfinite(uv).all()):
        return 'landmarks_disagree'
    a, b = [], []
    for (x, y, z), (u, v) in zip(xyz, uv):
        a.extend([[x, -1, 0, -u], [y, 0, -1, -v]])
        b.extend([-u * z, -v * z])
    try:
        sol, _, rank, singular = np.linalg.lstsq(a, b, rcond=None)
    except np.linalg.LinAlgError:
        return 'need_landmarks'
    scale, tx, ty, tz = sol
    if rank < 4 or singular[-1] < 1e-5 or scale <= 0 or not 8 <= camera.data.lens * scale / f <= 300:
        return 'need_landmarks'
    delta = Vector((float(tx / scale), float(ty / scale), float(tz)))
    depth = tz - xyz[:, 2]
    if min(depth) < 0.05 or np.max(np.abs((xyz[:, :2] - np.array(delta[:2])) * scale / depth[:, None] - uv)) > 0.018:
        return 'landmarks_disagree'
    return delta, scale / f


def suspect_point(camera, pairs):
    """Suggest a point only when removing exactly one makes the remaining fit consistent."""
    if not camera or not 5 <= len(pairs) <= 32 or not isinstance(landmark_fit(camera, pairs), str):
        return None
    suspects = [i for i in range(len(pairs)) if not isinstance(landmark_fit(camera, pairs[:i] + pairs[i + 1 :]), str)]
    return suspects[0] if len(suspects) == 1 else None


def solve(camera, pairs):
    result = landmark_fit(camera, pairs)
    if isinstance(result, str):
        return result
    delta, ratio = result
    camera.matrix_world.translation += camera.matrix_world.to_3x3().normalized() @ delta
    camera.data.lens *= ratio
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
        view.view_rotation = (
            Matrix.Rotation(math.pi / 2, 4, 'Z').to_quaternion() @ Matrix.Rotation(math.pi / 2, 4, 'X').to_quaternion()
        )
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
        if arg == 'lines' and m.looking == 'lines':
            # through look.change, so that Blender's own colour comes back when Studio closes (work.looking puts it back on
            # leaving the lines view)
            look.change(
                bpy.context.preferences.themes[0].view_3d, 'wire', (wm.studio_contrast, 1 - wm.studio_contrast, 1)
            )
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
        point_pair = (tuple(wm.studio_world), tuple(wm.studio_uv))
        if point_pair not in m.landmarks:
            m.landmarks.append(point_pair)
    elif action == 'remove_point':
        if 0 <= int(arg) < len(m.landmarks):
            m.landmarks.pop(int(arg))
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
        m.anchor = (target.name, inverse(target.matrix_world) @ (Vector(wm.studio_world) if arg else point(rig, bone)))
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
