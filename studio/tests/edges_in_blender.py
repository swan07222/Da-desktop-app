"""Run inside Blender by test_fixes_edges.py, test_camera.py and test_pose.py: -- PRACTICE GROUP
GROUP fixes: every fix over the whole shot, at its very ends, and on shots of three and two frames.
GROUP camera: a parented camera taken off its parent with the playhead outside the shot; match on a known camera; the camera numbers.
GROUP pose: the ready poses, a mirrored pose, how far a saved change reaches and where a cut stops it; the body, chest, elbow and knee
handles and the Turn buttons (T006, 0.8.3).
GROUP camera also: the camera of the shot file put back on one frame and on all frames.
Prints one CASE line of JSON per case"""

import json
import math
import sys
import traceback

import bpy
from mathutils import Matrix, Vector
import numpy as np

from model3d_studio import fixes, guard, model, pose_tools as P, scene_tools as S

practice, group = sys.argv[sys.argv.index('--') + 1 :]


def scene():
    return bpy.context.scene


def tell(case, **values):
    print('CASE ' + json.dumps({'case': case, **values}, ensure_ascii=False), flush=True)


def load():
    bpy.ops.wm.open_mainfile(filepath=practice, use_scripts=False)
    model.now = model.Model()
    model.now.people = [model.Person('人物_A')]
    root = bpy.data.objects['人物_A']
    return root, next(o for o in root.children if o.type == 'ARMATURE')


def places(rig):
    out = {}
    for f in range(scene().frame_start, scene().frame_end + 1):
        scene().frame_set(f)
        out[f] = np.concatenate([np.array(rig.matrix_world @ b.matrix).ravel() for b in rig.pose.bones])
    return out


def off(a, b, frames=None):
    return float(max((np.abs(a[f] - b[f]).max() for f in (a if frames is None else frames) if f in b), default=0))


def finite(rig):
    return all(math.isfinite(x) for b in rig.pose.bones for row in rig.matrix_world @ b.matrix for x in row)


def short(first, length):
    """The shot cut down to some frames"""
    root, rig = load()
    scene().frame_start, scene().frame_end = first, first + length - 1
    scene().frame_set(first)
    return root, rig


def run(case, root, rig, key, make, size=0):
    """Make a fix the way the buttons do; then throw it away. Says how it went, what moved, and that nothing is left after"""
    s = scene()
    here = s.frame_current
    before = places(rig)
    s.frame_current = here
    p = fixes.Preview(key, [rig], make(root, rig), size)
    out = {'here': here}
    try:
        list(guard.run(p))
        playhead = s.frame_current
        after = places(rig)
        frames = set(p.facts.get('frames', []))
        out.update(
            result='ok',
            frames=sorted(frames),
            changed=off(before, after),
            outside=off(before, after, set(before) - frames),
            finite=finite(rig),
            playhead=playhead,
        )
    except fixes.Stuck as exc:
        out.update(result='stuck', why=str(exc))
    except Exception as exc:
        out.update(result='error', why=f'{type(exc).__name__}: {exc}', where=traceback.format_exc()[-1500:])
    finally:
        p.finish(False)
    out['dropped'] = off(before, places(rig))
    tell(case, **out)


def batch_group():
    root, rig = short(1, 8)
    import tempfile
    import shutil

    with tempfile.TemporaryDirectory() as tmp:
        duplicate = shutil.copyfile(practice, tmp + '/second.blend')
        with bpy.data.libraries.load(duplicate, link=False) as (source, dest):
            dest.objects = [n for n in source.objects if n.startswith('人物_A')]
    for o in dest.objects:
        scene().collection.objects.link(o)
        o.name = o.name.split('.')[0].replace('人物_A', '人物_B')
    other = next(o for o in dest.objects if o.parent is None)
    second = next(o for o in dest.objects if o.type == 'ARMATURE')
    model.now.people.append(model.Person(other.name))
    root.location.z += 0.2
    other.location.x += 0.5
    other.location.z += 0.15
    actors = [(root, rig), (other, second)]
    before = [places(r) for _, r in actors]
    p = fixes.Preview('batch_feet', [rig, second], fixes.floor_batch(actors))
    list(guard.run(p))
    after = [places(r) for _, r in actors]
    p.swap()
    swapped = [places(r) for _, r in actors]
    p.swap()
    p.finish(False)
    tell(
        'batch',
        moved=[off(b, a) for b, a in zip(before, after)],
        swapped=[off(b, a) for b, a in zip(before, swapped)],
        dropped=[off(b, places(r)) for b, (_, r) in zip(before, actors)],
    )


def fixes_group():
    def skip():
        return S.people_names()

    def far_away(rig):
        return rig.matrix_world @ Vector((1.5, 0, 0))

    every = {
        'hold': ('hold', lambda a, b: lambda root, rig: fixes.hold(rig, (a + b) // 2, a, b)),
        'pin': ('pin_foot', lambda a, b: lambda root, rig: fixes.keep_still(rig, 'foot_ik.L', a, b)),
        'smooth_range': ('smooth_range', lambda a, b: lambda root, rig: fixes.smooth_range(rig, a, b)),
        'jitter': ('smooth_jitter', lambda a, b: lambda root, rig: fixes.smooth_jitter(rig, a, b)),
        'feet': ('feet_on_floor', lambda a, b: lambda root, rig: fixes.feet_on_floor(root, rig, a, b)),
        'walk': ('walk', lambda a, b: lambda root, rig: fixes.walk(rig, a, b, far_away(rig), skip())),
    }
    # the whole shot, first frame to last
    root, rig = load()
    a, b = scene().frame_start, scene().frame_end
    for name, (key, make) in every.items():
        root, rig = load()
        scene().frame_set((a + b) // 2)
        run(f'whole_{name}', root, rig, key, make(a, b))
    # walking until the last frame, from the middle
    root, rig = load()
    run('walk_to_end', root, rig, 'walk', every['walk'][1](b - 12, b))
    # a jump near either end: the frames around it are cut at the shot's ends
    for name, frame in (('smooth_start', a + 1), ('smooth_end', b - 1)):
        root, rig = load()
        run(name, root, rig, 'smooth', lambda root, rig, frame=frame: fixes.smooth(rig, frame))
    # shots of three frames and of two
    for length in (3, 2):
        for name, (key, make) in every.items():
            root, rig = short(10, length)
            run(f'short{length}_{name}', root, rig, key, make(10, 10 + length - 1))
        root, rig = short(10, length)
        run(f'short{length}_smooth', root, rig, 'smooth', lambda root, rig: fixes.smooth(rig, 10 + length // 2))
    # the playhead outside the shot
    root, rig = load()
    scene().frame_current = b + 30
    run('playhead_outside_hold', root, rig, 'hold', every['hold'][1](a, a + 5))


def camera_group():
    # a camera on a moving parent, the playhead after the shot: taken off, it stays where it was on every frame
    root, rig = load()
    s = scene()
    camera = s.camera
    holder = bpy.data.objects.new('dolly', None)
    s.collection.objects.link(holder)
    holder.location = (0, 0, 0)
    holder.keyframe_insert('location', frame=s.frame_start)
    holder.location = (2, 1, 0.3)
    holder.keyframe_insert('location', frame=s.frame_end)
    was_world = camera.matrix_world.copy()
    camera.parent = holder
    camera.matrix_parent_inverse = Matrix()
    camera.matrix_world = was_world
    bpy.context.view_layer.update()
    seen = {}
    for f in range(s.frame_start, s.frame_end + 1):
        s.frame_set(f)
        seen[f] = camera.matrix_world.copy()
    s.frame_current = s.frame_end + 25
    S.free_camera(camera)
    playhead = s.frame_current
    worst = 0.0
    for f in seen:
        s.frame_set(f)
        worst = max(worst, max(abs(x - y) for p, q in zip(camera.matrix_world, seen[f]) for x, y in zip(p, q)))
    tell(
        'free_parented',
        parent=camera.parent.name if camera.parent else None,
        moved=worst,
        playhead=playhead,
        want=s.frame_end + 25,
        moving=S.is_moving(camera),
    )

    # the same with a still parent and the playhead before the shot: no keys are needed, the camera stays put
    root, rig = load()
    s = scene()
    camera = s.camera
    holder = bpy.data.objects.new('stand', None)
    s.collection.objects.link(holder)
    was_world = camera.matrix_world.copy()
    camera.parent = holder
    camera.matrix_parent_inverse = holder.matrix_world.inverted()
    s.frame_start += 5
    s.frame_current = s.frame_start - 5
    want = s.frame_current
    S.free_camera(camera)
    bpy.context.view_layer.update()
    tell(
        'free_still',
        parent=camera.parent.name if camera.parent else None,
        playhead=s.frame_current,
        want=want,
        moved=max(abs(x - y) for p, q in zip(camera.matrix_world, was_world) for x, y in zip(p, q)),
        moving=S.is_moving(camera),
    )

    # match: a known camera sees floor lines along y and along x, and a person 1.7 m tall at the middle; the camera is pushed off and found again
    root, rig = load()
    s = scene()
    camera = s.camera
    camera.animation_data_clear()
    camera.data.animation_data_clear()
    camera.parent = None
    camera.constraints.clear()
    camera.matrix_world = (
        Matrix.Translation((1.2, -6, 1.7))
        @ Matrix.Rotation(math.radians(-12), 4, 'Z')
        @ Matrix.Rotation(math.radians(80), 4, 'X')
    )
    camera.data.lens = 35
    bpy.context.view_layer.update()
    known, lens = camera.matrix_world.copy(), camera.data.lens
    from bpy_extras.object_utils import world_to_camera_view

    camera.data.shift_x, camera.data.shift_y = 0.08, -0.05

    def pic(p):
        return tuple(S.to_picture(s, camera, Vector(p)))

    ref = Vector((0, 0, 1.7))
    tell('shifted', error=(S.to_picture(s, camera, ref) - world_to_camera_view(s, camera, ref).xy).length)
    lines = [
        (pic((-1, -1, 0)), pic((-1, 2, 0))),
        (pic((1, -1, 0)), pic((1, 2, 0))),
        (pic((-1, 0, 0)), pic((1, 0, 0))),
        (pic((-1, 1.5, 0)), pic((1, 1.5, 0))),
    ]
    feet, head = pic((0, 0, 0)), pic((0, 0, 1.7))
    camera.matrix_world = (
        Matrix.Translation((0.4, -5, 2.2))
        @ Matrix.Rotation(math.radians(3), 4, 'Z')
        @ Matrix.Rotation(math.radians(70), 4, 'X')
    )
    camera.data.lens = 50
    bpy.context.view_layer.update()
    said = S.match(s, camera, lines, feet, head, (0, 0, 0), (0, 0, 1.7))
    tell(
        'match',
        said=said,
        place=(camera.matrix_world.translation - known.translation).length,
        turn=math.degrees(camera.matrix_world.to_quaternion().rotation_difference(known.to_quaternion()).angle),
        lens=abs(camera.data.lens - lens),
    )
    tell(
        'match_short',
        said=S.match(s, camera, [(lines[0][0], lines[0][0]), *lines[1:]], feet, head, (0, 0, 0), (0, 0, 1.7)),
    )

    # the camera numbers: each one set is read back as set, and the others stay
    from model3d_studio import camera_numbers as N

    bpy.types.WindowManager.studio_lock = bpy.props.BoolProperty()
    model.now = model.Model()
    start = N.numbers()
    round_trip, others = {}, {}
    for key, value in (
        ('turn', start['turn'] + 20),
        ('tilt', 5.0),
        ('lean', 3.0),
        ('side', start['side'] + 0.5),
        ('forward', start['forward'] - 0.4),
        ('height', 1.2),
        ('zoom', 28.0),
    ):
        before = N.numbers()
        N.change(key, value)
        after = N.numbers()
        round_trip[key] = abs(after[key] - value)
        others[key] = max(
            abs(after[k] - before[k]) for k in after if k != key and not (key == 'turn' and k in ('side', 'forward'))
        )
    tell('numbers', round_trip=round_trip, others=others)
    camera_back()


def camera_back():
    """The camera of the shot file again: on one frame, then on all (T006: the whole camera path was turned 8.8 degrees)"""
    from pathlib import Path
    from types import SimpleNamespace
    from model3d_studio import work as W

    bpy.ops.wm.open_mainfile(filepath=practice, use_scripts=False)
    s = scene()
    c = s.camera
    first = {}
    for f in range(s.frame_start, s.frame_end + 1):
        s.frame_set(f)
        first[f] = c.matrix_world.copy()
    import shutil
    import tempfile

    shot = (
        Path(tempfile.mkdtemp()) / 'shot.blend'
    )  # the shot file as it came: a copy, as Blender reads no camera from the open file
    shutil.copy(practice, shot)
    W.flow.job = SimpleNamespace(work_dir=shot.parent / 'no-such-work', start=shot)
    W._camera = None  # no hand change waiting from the cases before
    told = []
    W.tell, W.step = (lambda key, **v: told.append(key)), (lambda name: None)
    middle = (s.frame_start + s.frame_end) // 2
    turned = Matrix.Translation((0.3, -0.2, 0.1)) @ Matrix.Rotation(math.radians(8.8), 4, 'Z')
    S._camera_keys(c, {f: turned @ m for f, m in first.items()}, {})
    s.frame_set(middle)
    W.camera_back('here')

    def away(f):
        return (s.frame_set(f), (c.matrix_world.translation - first[f].translation).length)[1]

    here, other = away(middle), away(s.frame_start)
    s.frame_set(middle)
    W.camera_back('all')
    every = max(away(f) for f in first)
    tell(
        'camera_back',
        here=here,
        other=other,
        every=every,
        told=told,
        left=len([o for o in bpy.data.objects if o.type == 'CAMERA']),
    )


def pose_group():
    root, rig = load()
    s = scene()
    s.frame_set(s.frame_start)
    hips, ok = {}, {}
    for name in P.READY:
        root, rig = load()
        P.ready(rig, name)
        bpy.context.view_layer.update()
        hips[name] = (rig.matrix_world @ rig.pose.bones['pelvis'].head).z
        ok[name] = finite(rig)
    tell('ready', hips=hips, finite=ok)

    root, rig = load()
    scene().frame_set(30)
    pose = P.capture(rig)
    twice = P.mirrored(P.mirrored(pose))
    turn = max(math.degrees(pose['turn'][b].rotation_difference(twice['turn'][b]).angle) for b in pose['turn'])
    place = max((pose['place'][b] - twice['place'][b]).length for b in pose['place'])
    once = P.mirrored(pose)
    swapped = (
        once['place']['foot_ik.L']
        - Vector((-pose['place']['foot_ik.R'].x, pose['place']['foot_ik.R'].y, pose['place']['foot_ik.R'].z))
    ).length
    # a mirrored pose put on and read back is the mirrored pose
    P.apply(rig, once)
    bpy.context.view_layer.update()
    back = P.capture(rig)
    put = max((back['place'][b] - once['place'][b]).length for b in once['place'])
    tell('mirror', turn=turn, place=place, swapped=swapped, put=put, finite=finite(rig))

    # a change saved on a frame: with reach 'near' the poses up to 6 frames away follow less and less, those further away not at all;
    # a camera cut between stops it
    for case, cut in (('reach', None), ('reach_cut', 33)):
        root, rig = load()
        s = scene()
        frame = 30
        P.write(rig, {f: P._all_at(rig, f) for f in range(frame - 10, frame + 11)}, 'LINEAR')
        if cut:
            m = s.timeline_markers.new('cut', frame=cut)
            m.camera = s.camera
        s.frame_set(frame)
        before = P.values(rig)
        was = {f: P._all_at(rig, f)['pelvis', 'location'].copy() for f in range(frame - 10, frame + 11)}
        rig.pose.bones['pelvis'].location += Vector((0, 0.1, 0))
        P.commit(rig, frame, before, 'near')
        moved = {f - frame: (P._all_at(rig, f)['pelvis', 'location'] - was[f]).length for f in was}
        tell(case, moved={str(k): v for k, v in sorted(moved.items())})


class Held(P.Drag):
    """A handle dragged without a window: the mouse is a point in the room, x across and y up in millimetres from where it was pressed"""

    def _under(self, xy):
        return self.point + Vector((xy[0] / 1000, 0, xy[1] / 1000))


def world(rig, bone, end='head'):
    bpy.context.view_layer.update()
    return rig.matrix_world @ getattr(rig.pose.bones[bone], end)


def facing(rig):
    bpy.context.view_layer.update()
    d = rig.matrix_world.to_3x3() @ rig.pose.bones['pelvis'].matrix.to_3x3() @ Vector((0, 0, -1))
    return math.degrees(math.atan2(d.y, d.x))


def edge_lengths(o):
    e = o.evaluated_get(bpy.context.evaluated_depsgraph_get())
    m = e.to_mesh()
    out = np.array([(m.vertices[a].co - m.vertices[b].co).length for a, b in (x.vertices for x in m.edges)])
    e.to_mesh_clear()
    return out


def handles_group():
    """T006: the body turned about the far end of its bone, the chest tore the torso box, elbows and knees had no handle"""
    root, rig = load()
    scene().frame_set(30)
    hips, face, camera = (
        world(rig, 'pelvis').copy(),
        facing(rig),
        scene().camera.matrix_world.copy() if scene().camera else None,
    )
    d = Held(rig, 'master', 'turn', None, None, (0, 0))
    d.move((math.radians(30) / 0.012, 0))
    tell('body_turn', hips=(world(rig, 'pelvis') - hips).length, turned=facing(rig) - face)
    d.cancel()
    P.turn_person(rig, math.radians(15))
    scene().frame_set(31)
    scene().frame_set(30)
    tell(
        'turn_button',
        hips=(world(rig, 'pelvis') - hips).length,
        turned=facing(rig) - face,
        camera=(scene().camera.matrix_world.translation - camera.translation).length if camera else 0.0,
    )
    root, rig = load()
    scene().frame_set(30)
    torso = next((o for o in P.body_meshes(root) if o.name.endswith('躯干')), None)
    rest = edge_lengths(torso) if torso else None
    head = world(rig, 'head').copy()
    d = Held(rig, 'chest', 'move', None, None, (0, 0))
    d.move((0, 0))
    d.move((200, 0))
    torn = float(np.max(np.abs(edge_lengths(torso) - rest) / np.maximum(rest, 1e-6))) if torso else 0.0
    tell('chest', torn=torn, head=(world(rig, 'head') - head).length, has_torso=torso is not None)
    d.cancel()
    for bone in P.BENDS:
        root, rig = load()
        scene().frame_set(30)
        upper = next(P.LIMBS[u] for u, lower, _ in P.CHAINS if P.LIMBS[lower] == bone)
        end, joint, top = world(rig, bone, 'tail').copy(), world(rig, bone).copy(), world(rig, upper).copy()
        out = {}
        for case, how, by in (('small', 'move', (15, 0)), ('far', 'move', (200, 0)), ('along', 'height', (120, 0))):
            d = Held(rig, bone, how, None, None, (0, 0))
            d.move(by)
            out[case] = dict(
                joint=(world(rig, bone) - joint).length,
                end=(world(rig, bone, 'tail') - end).length,
                top=(world(rig, upper) - top).length,
            )
            if case == 'far':
                before = d.before
                P.commit(rig, 30, before)
                scene().frame_set(31)
                scene().frame_set(30)
                out['saved'] = (world(rig, bone) - joint).length
                out['pose'] = 30 in P.pose_frames(rig)
            d.cancel()
            if case == 'far':  # saved: start again from the file
                root, rig = load()
                scene().frame_set(30)
        tell('bend_' + bone, **out)


{'batch': batch_group, 'fixes': fixes_group, 'camera': camera_group, 'pose': lambda: (pose_group(), handles_group())}[
    group
]()
