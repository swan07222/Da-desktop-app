"""Run inside Blender by test_fixes.py: -- PRACTICE FOLDER [CARDS.json]
Without cards: writes one file per fault into FOLDER. With cards {case: {id, frame, frames, part}}: fixes each file the way the buttons do, writes
<case>-fixed.blend, and prints how far anything moved outside the frames the preview names, and after the preview was thrown away."""

import json
from pathlib import Path
import sys

import bpy
from mathutils import Vector
import numpy as np

from model3d_studio import fixes, model, pose_tools as P

practice, folder, *given = sys.argv[sys.argv.index('--') + 1 :]
folder = Path(folder)


def scene():
    return bpy.context.scene


def load(path):
    bpy.ops.wm.open_mainfile(filepath=str(path), use_scripts=False)
    model.now = model.Model()
    model.now.people = [model.Person('人物_A')]
    root = bpy.data.objects['人物_A']
    return root, next(o for o in root.children if o.type == 'ARMATURE')


def save(name):
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / f'{name}.blend'), copy=True)


def change(rig, bone, frames):
    """{frame: (x, y, z)} added to a bone's place on these frames; just outside nothing changes"""
    ends = {min(frames) - 1: (0, 0, 0), max(frames) + 1: (0, 0, 0)}
    was = {f: P._all_at(rig, f)[bone, 'location'] for f in {**ends, **frames}}
    P.write(
        rig,
        {
            f: {(bone, 'location'): was[f] + type(was[f])(v)}
            for f, v in {**ends, **frames}.items()
            if f <= scene().frame_end
        },
        'LINEAR',
    )


def camera_keys(change_at):
    c = scene().camera
    place, lens = c.location.copy(), c.data.lens
    for f, (by, zoom) in change_at.items():
        c.location = [a + b for a, b in zip(place, by)]
        c.keyframe_insert('location', frame=f)
        c.data.lens = lens * zoom
        c.data.keyframe_insert('lens', frame=f)
    for o in (c, c.data):
        fixes._straight(o, set(change_at))


FAULTS = {
    'floating': lambda root, rig: None,  # as the practice shot is
    'sunk': lambda root, rig: change(rig, 'master', {f: _down(rig, 0.12) for f in range(8, 20)}),
    'jump': lambda root, rig: change(rig, 'master', {20: (0.9, 0, 0)}),
    'moved': lambda root, rig: change(rig, 'master', {f: (0.9, 0, 0) for f in range(20, 49)}),
    'snap': lambda root, rig: change(rig, 'hand_ik.L', {20: (-0.1, -0.5, 0.6)}),
    'slide': lambda root, rig: (
        change(rig, 'foot_ik.L', {f: _bone(rig, 'foot_ik.L', (0, 0, 0.03)) for f in range(1, 28)}),
        change(
            rig,
            'foot_ik.R',
            {f: _bone(rig, 'foot_ik.R', (-0.012 * min(f - 4, 14, 32 - f), 0, 0)) for f in range(5, 32)},
        ),
    ),
    'camera': lambda root, rig: camera_keys(
        {1: ((0, 0, 0), 1), 19: ((0, 0, 0), 1), 20: ((0.8, 0, 0), 1), 21: ((0, 0, 0), 1), 48: ((0, 0, 0), 1)}
    ),
    'zoom': lambda root, rig: camera_keys(
        {1: ((0, 0, 0), 1), 19: ((0, 0, 0), 1), 20: ((0, 0, 0), 1.5), 48: ((0, 0, 0), 1.5)}
    ),
    'nofloor': lambda root, rig: bpy.data.objects.remove(bpy.data.objects['floor']),
}


def _bone(rig, bone, step):
    """A step in the bone's own axes"""
    return tuple(rig.data.bones[bone].matrix_local.to_3x3().inverted() @ Vector(step))


def _down(rig, by):
    return _bone(rig, 'master', (0, 0, -by))


def places(rig):
    """Where everything is on every frame"""
    out = {}
    for f in range(scene().frame_start, scene().frame_end + 1):
        scene().frame_set(f)
        out[f] = np.concatenate(
            [np.array(rig.matrix_world @ b.matrix).ravel() for b in rig.pose.bones]
            + [np.array(scene().camera.matrix_world).ravel(), [scene().camera.data.lens / 50]]
        )
    return out


def off(a, b, frames):
    return float(max((np.abs(a[f] - b[f]).max() for f in frames), default=0))


def mend(root, rig, card):
    camera = scene().camera
    kind = card['fix']
    owners, work = {
        'feet_on_floor': ([rig], lambda: fixes.feet_on_floor(root, rig)),
        'smooth': ([rig], lambda: fixes.smooth(rig, card['frame'], card['part'])),
        'pin_foot': (
            [rig],
            lambda: fixes.keep_still(
                rig,
                'foot_ik.R' if card['part'].startswith('右') else 'foot_ik.L',
                card['frames'][0],
                card['frames'][-1],
            ),
        ),
        'smooth_camera': ([camera, camera.data], lambda: fixes.smooth_camera(camera, card['frame'])),
        'add_floor': ([], lambda: fixes.add_floor(root)),
    }[kind]
    p = fixes.Preview(kind, owners, work())
    from model3d_studio import guard

    for _ in guard.run(p):
        pass
    return p


if not given:
    from model3d_studio import work

    root, rig = load(practice)
    from model3d_studio import guard
    from model3d_studio import editing as E, scene_tools as S

    s = scene()

    s.frame_set(33)

    def apply(*args):
        p = fixes.Preview(*args)
        try:
            list(guard.run(p))
            print('preview', p.key, p.facts.get('frames', [])[:4])
            return p
        except Exception:
            p.finish(False)
            raise

    for side in ('L', 'R'):
        bone = 'hand_ik.' + side
        start = E.point(rig, bone)
        p = apply('contact', [rig], E.offset_work(rig, bone, 32, 36, 'offset', None, Vector((0, 0, 0.02))))
        print('hand Z movement', E.point(rig, bone).z - start.z)
        assert abs(E.point(rig, bone).z - start.z - 0.02) < 0.001
        p.finish(False)
        assert (E.point(rig, bone) - start).length < 0.001
    camera = s.camera
    points = [(-1, 1, 0), (1, 1, 0), (1, 0, 1), (0, 0, 2), (1, -1, 0)]
    pairs = [(p, S.to_picture(s, camera, Vector(p))) for p in points]
    start = camera.matrix_world.translation.copy()
    lens = camera.data.lens
    camera.location.x += 0.2
    camera.data.lens += 5
    bpy.context.view_layer.update()
    from model3d_studio import review_tools as review

    wrong = pairs + [((0, 1, 1), (0.01, 0.99))]
    assert E.suspect_point(camera, wrong) == 5
    assert E.suspect_point(camera, pairs) is None
    assert E.solve(camera, wrong) is not True
    assert abs(camera.data.lens - lens - 5) < 0.001
    print('solved', E.solve(camera, pairs))
    bpy.context.view_layer.update()
    print('fit error', (camera.matrix_world.translation - start).length, abs(camera.data.lens - lens))
    assert (camera.matrix_world.translation - start).length < 0.001 and abs(camera.data.lens - lens) < 0.001
    bpy.ops.mesh.primitive_cube_add(size=2)
    cube = bpy.context.object
    cube.location.x = 3
    cube.rotation_euler.z = 1.3
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    obj = cube.evaluated_get(deps)
    assert review.inside_target(obj, Vector((0, 0, 0)))
    assert not review.inside_target(obj, Vector((1.04, 0, 0)))
    low = Vector((0.1, 0.3, 1))
    foot = obj.matrix_world @ low
    bounds = list(P.surface_bounds([cube], deps))
    z, support = P.surface_hit(bounds, foot)
    assert support.name == obj.name and abs(z - 1) < 0.0001
    assert review.drift(foot, support, (cube.name, low)) < 0.001
    assert abs(review.drift(foot + Vector((0.05, 0, 0)), support, (cube.name, low)) - 5) < 0.001
    assert review.drift(foot, support, ('other', low)) is None
    root, rig = load(practice)
    model.now.local['protected'] = [38]
    protected = fixes.Preview('feet_on_floor', [rig], fixes.feet_on_floor(root, rig))
    try:
        list(guard.run(protected))
        raise AssertionError('Protected frame changed')
    except fixes.Stuck as exc:
        assert str(exc) == 'protected_motion'
    finally:
        protected.finish(False)
    root, rig = load(practice)
    rig.animation_data_clear()
    root.animation_data_clear()
    master = rig.pose.bones['master']
    for owner, channel in ((rig, master), (None, root)):
        channel.location = _bone(rig, 'master', (0, 0, 0.1)) if owner else (0, 0, 0.1)
        original = channel.location.copy()
        fixes._raise(root, owner, {f: -0.1 for f in range(2, 11)})
        for f in range(1, 12):
            scene().frame_set(f)
            expected = original if f in (1, 11) else Vector((0, 0, 0))
            assert (channel.location - expected).length < 0.0001, (f, channel.location, expected)
    for f in range(1, 21):
        root.keyframe_insert('location', frame=f)
    assert set(range(1, 21)).issubset(work.look_frames())

    # shaking is flattened, a pose is held, a person walks: only in the frames named, and thrown away it is all as it was
    def shown(key, make, size=0):
        p = fixes.Preview(key, [rig], make, size)
        try:
            list(guard.run(p))
        except Exception:
            p.finish(False)  # as work.preview does when a fix cannot be made
            raise
        return p

    def master_x():
        out = []
        for f in range(8, 31):
            scene().frame_set(f)
            out.append((rig.matrix_world @ rig.pose.bones['master'].head).x)
        return out

    def rough(v):
        return sum(abs(v[i - 1] - 2 * v[i] + v[i + 1]) for i in range(1, len(v) - 1))

    root, rig = load(practice)
    for f in range(7, 32):
        key = ('master', 'location')
        P.write(
            rig, {f: {key: P._all_at(rig, f)[key] + Vector((0 if f in (7, 31) else 0.03 * (-1) ** f, 0, 0))}}, 'LINEAR'
        )
    shaky, was = rough(master_x()), places(rig)
    p = shown('jitter', fixes.smooth_jitter(rig, 6, 32))
    assert p.facts['frames'] == list(range(7, 32)) and p.size == fixes.JITTER, (p.facts['frames'], p.size)
    assert rough(master_x()) < shaky * 0.35, (rough(master_x()), shaky)
    assert off(was, places(rig), [f for f in was if f < 7 or f > 31]) < 3e-3
    p.finish(False)
    assert off(was, places(rig), was) < 1e-5
    p = shown('jitter', fixes.smooth_jitter(rig, 6, 32), 4)
    assert rough(master_x()) < shaky * 0.2 and p.size == 4
    p.finish(False)
    try:
        shown('jitter', fixes.smooth_jitter(rig, 10, 11))
        raise AssertionError('Two frames cannot be smoothed')
    except fixes.Stuck as exc:
        assert str(exc) == 'range_short'
    root, rig = load(practice)
    was = places(rig)
    p = shown('hold', fixes.hold(rig, 12, 10, 20))
    after = places(rig)
    assert p.facts['frames'] == list(range(10, 21)) and all(
        off({0: was[12]}, {0: after[f]}, [0]) < 1e-4 for f in range(10, 21)
    )
    assert off(was, after, [f for f in was if f < 10 or f > 20]) < 3e-3
    p.finish(False)
    assert off(was, places(rig), was) < 1e-5
    target = Vector((-1.3, -0.4, 0))
    p = shown('walk', fixes.walk(rig, 5, 40, target, S.people_names()))
    scene().frame_set(40)
    assert (rig.matrix_world @ rig.pose.bones['pelvis'].head).xy.length > 0 and (
        (rig.matrix_world @ rig.pose.bones['pelvis'].head).xy - target.xy
    ).length < 0.05
    assert p.facts['shown'] == list(range(5, 41)) and p.facts['frames'] == list(range(5, scene().frame_end + 1))
    p.finish(False)
    assert off(was, places(rig), was) < 1e-5
    try:
        shown('walk', fixes.walk(rig, 5, 7, target, S.people_names()))
        raise AssertionError('Too few frames to walk')
    except fixes.Stuck as exc:
        assert str(exc) == 'walk_short'
    model.now.local['protected'] = [44]
    try:
        shown('walk', fixes.walk(rig, 5, 40, target, S.people_names()))
        raise AssertionError('A protected pose later in the shot moved with the walk')
    except fixes.Stuck as exc:
        assert str(exc) == 'protected_motion'
    assert off(was, places(rig), was) < 1e-5
    model.now.local['protected'] = []
    for name, fault in FAULTS.items():
        fault(*load(practice))
        save(name)
else:
    for name, card in json.loads(Path(given[0]).read_text('utf-8')).items():
        root, rig = load(folder / f'{name}.blend')
        was, objects, actions = places(rig), len(scene().objects), len(bpy.data.actions)
        p = mend(root, rig, card)
        after = places(rig)
        rest = [f for f in was if f not in p.facts['frames']]
        p.swap()
        swapped = off(was, places(rig), was)
        p.finish(False)
        dropped = (
            off(was, places(rig), was) + abs(len(scene().objects) - objects) + abs(len(bpy.data.actions) - actions)
        )
        p = mend(root, rig, card)
        p.finish(True)
        kept = off(after, places(rig), was) + abs(len(bpy.data.actions) - actions)
        save(f'{name}-fixed')
        print(
            'CASE',
            json.dumps(
                {
                    'case': name,
                    'frames': p.facts['frames'],
                    'outside': off(was, after, rest),
                    'before': swapped,
                    'dropped': dropped,
                    'kept': kept,
                    'size': p.size,
                }
            ),
        )
