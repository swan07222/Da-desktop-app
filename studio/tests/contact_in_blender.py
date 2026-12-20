"""Run inside Blender by test_contact.py: -- PRACTICE FOLDER
Makes one shot per fault from the practice shot (a body inside a cabinet, a person floating over a step, a box in the air, a person in another
place than in the video), saves it as <case>.blend, fixes it the way the buttons do (a preview, guarded like in the tool, then kept) and saves
<case>-fixed.blend. Prints one line 'CASE {json}' per case."""

import json
from pathlib import Path
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector
import numpy as np

from model3d_studio import contact_fixes as CF, fixes, guard, model, pose_tools as P

practice, folder = sys.argv[sys.argv.index('--') + 1 :][:2]
folder = Path(folder)


def scene():
    return bpy.context.scene


def load(path):
    bpy.ops.wm.open_mainfile(filepath=str(path), use_scripts=False)
    model.now = model.Model()
    model.now.people = [model.Person('人物_A')]
    root = bpy.data.objects['人物_A']
    return root, next(o for o in root.children_recursive if o.type == 'ARMATURE')


def save(name):
    bpy.ops.wm.save_as_mainfile(filepath=str(folder / f'{name}.blend'), copy=True)


def block(name, lo, hi):
    """A closed box standing in the room"""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    size = Vector(hi) - Vector(lo)
    bmesh.ops.create_cube(bm, size=1, matrix=Matrix.LocRotScale((Vector(lo) + Vector(hi)) / 2, None, size))
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    scene().collection.objects.link(o)
    bpy.context.view_layer.update()
    return o


def move(rig, frames):
    """{frame: (x, y, z) in the world} added to where the whole person is; just outside nothing changes"""
    master = rig.data.bones['master'].matrix_local.to_3x3().inverted()
    ends = {f: (0, 0, 0) for f in (min(frames) - 1, max(frames) + 1) if scene().frame_start <= f <= scene().frame_end}
    was = {f: P._all_at(rig, f)['master', 'location'] for f in {**ends, **frames}}
    P.write(
        rig, {f: {('master', 'location'): was[f] + master @ Vector(v)} for f, v in {**ends, **frames}.items()}, 'LINEAR'
    )


def eased(by, a, b, ease):
    """by on frames a..b, coming and going over ease frames"""
    out = {}
    for f in range(a - ease, b + ease + 1):
        w = 1.0 if a <= f <= b else 1 - (a - f) / (ease + 1) if f < a else 1 - (f - b) / (ease + 1)
        w = w * w * (3 - 2 * w)
        out[f] = tuple(x * w for x in by)
    return out


def feet(rig):
    return CF.feet_at(rig)


def run(key, owners, work):
    p = fixes.Preview(key, owners, work)
    try:
        list(guard.run(p))
    except Exception:
        p.finish(False)
        raise
    return p


def places(objects):
    out = []
    for f in range(scene().frame_start, scene().frame_end + 1):
        scene().frame_set(f)
        for o in objects:
            out.append(np.array(o.matrix_world).ravel())
            if o.type == 'ARMATURE':
                out += [np.array(b.matrix).ravel() for b in o.pose.bones]
    return np.concatenate(out)


def report(case, p, **more):
    print(
        'CASE '
        + json.dumps(
            {
                'case': case,
                'frames': [min(p.facts['frames']), max(p.facts['frames'])],
                'cm': round(p.facts.get('cm', 0), 1),
                'issue': p.facts.get('issue'),
                **more,
            }
        )
    )


# ---------- Faults ----------


def into_cabinet():
    root, rig = load(practice)
    block('cabinet', (0.45, -0.3, 0), (1.05, 0.3, 0.9))
    move(rig, eased((0.6, 0, 0), 18, 30, 6))
    return root, rig


def over_step():
    root, rig = load(practice)
    block('step', (-1.2, -1.2, 0), (1.2, 1.2, 0.25))
    move(rig, {f: (0, 0, 0.37) for f in range(scene().frame_start, scene().frame_end + 1)})
    return root, rig


def box_in_air():
    root, rig = load(practice)
    block('crate', (-2.0, 0.6, 0.4), (-1.5, 1.1, 0.9))
    return root, rig


def elsewhere():
    return load(practice)


def build():
    for name, make in (('clip', into_cabinet), ('step', over_step), ('air', box_in_air), ('place', elsewhere)):
        make()
        save(name)


# ---------- Fixes, the way the buttons do them ----------


def fix_all():
    # a body inside a cabinet: the person moves out on those frames only
    root, rig = load(folder / 'clip.blend')
    cabinet = bpy.data.objects['cabinet']
    info = CF.describe(root, cabinet)
    before = places([rig, cabinet])
    p = run('clip_person', [rig], CF.person_out(root, rig, [cabinet]))
    p.finish(False)  # thrown away: as it was
    dropped = float(np.abs(places([rig, cabinet]) - before).max())
    p = run('clip_person', [rig], CF.person_out(root, rig, [cabinet]))
    p.finish(True)
    left = CF.measure(P.body_meshes(root), [cabinet])
    save('clip-person-fixed')
    report(
        'clip_person',
        p,
        worst=info['worst'],
        depth=round(info['cm'], 1),
        found=info['frames'],
        left=len(left),
        dropped=dropped,
    )

    # the same, but the cabinet moves out of the way
    root, rig = load(folder / 'clip.blend')
    cabinet = bpy.data.objects['cabinet']
    was = cabinet.location.copy()
    p = run('clip_thing', CF.thing_group(cabinet), CF.thing_out(cabinet, [root]))
    p.finish(True)
    left = CF.measure(P.body_meshes(root), [cabinet])
    save('clip-thing-fixed')
    report('clip_thing', p, moved=round((cabinet.location - was).length * 100, 1), left=len(left))

    # floating over a step: feet on the surface under them
    root, rig = load(folder / 'step.blend')
    p = run('feet_on_floor', [rig], fixes.feet_on_floor(root, rig))
    p.finish(True)
    scene().frame_set(1)
    save('step-fixed')
    report('step', p, gap=round((P.gap(scene(), root, set()) or 0) * 100, 1))

    # a box in the air: down onto the floor
    root, rig = load(folder / 'air.blend')
    crate = bpy.data.objects['crate']
    p = run('thing_down', [crate], CF.thing_down(crate))
    p.finish(True)
    save('air-fixed')
    report('air', p, bottom=round(min((crate.matrix_world @ v.co).z for v in crate.data.vertices) * 100, 1))

    # a person in another place: the whole shot, then from a frame on
    for case, by, start in (('place_whole', Vector((0.8, 0.4, 0)), None), ('place_from', Vector((0.6, -0.3, 0)), 24)):
        root, rig = load(folder / 'place.blend')
        at = {f: (scene().frame_set(f), feet(rig))[1] for f in (1, 12, 24, 48)}
        p = run('place_person', [rig], CF.person_to(root, rig, by, start))
        p.finish(True)
        now = {f: (scene().frame_set(f), feet(rig))[1] for f in at}
        save(case + '-fixed')
        report(case, p, moved={f: round((now[f] - at[f]).length * 100, 1) for f in at})


build()
fix_all()
