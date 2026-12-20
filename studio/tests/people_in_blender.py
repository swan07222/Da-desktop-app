"""Run inside Blender by test_people.py: -- OLD_MODEL PRACTICE SKILLS. Prints one line of JSON per case"""

import json
from pathlib import Path
import sys
from types import SimpleNamespace

import bpy
from mathutils import Matrix

old, practice, skills = sys.argv[sys.argv.index('--') + 1 :]
from model3d_studio import people  # noqa: E402

doc = people.scenedoc(SimpleNamespace(skills=Path(skills)))


def open_file(path):
    bpy.ops.wm.open_mainfile(filepath=path, use_scripts=False)
    return bpy.context.scene


def places(scene, names, frames):
    at = {}
    for f in frames:
        scene.frame_set(f)
        bpy.context.view_layer.update()
        for n in names:
            at[f, n] = bpy.data.objects[n].matrix_world.copy()
    return at


def moved(a, b, rename=lambda n: n):
    return max(
        (max(abs(x - y) for p, q in zip(m, b[f, rename(n)]) for x, y in zip(p, q)) for (f, n), m in a.items()),
        default=0,
    )


def prepare(scene):
    work = people.prepare_people(doc, scene)
    while True:
        try:
            next(work)
        except StopIteration as end:
            return end.value


def tell(case, **values):
    print('CASE ' + json.dumps({'case': case, **values}, ensure_ascii=False))


frames = (1, 40, 129)

scene = open_file(old)
bodies = {o.name for p in people.find(doc, scene) for o in p.objects}
rest = [o.name for o in scene.objects if o.name not in bodies]
before = places(scene, rest, frames)
made = prepare(scene)
tell(
    'old',
    made=made,
    rest_moved=moved(before, places(scene, rest, frames)),
    left=[n for n in bodies if n in bpy.data.objects],
    bones=[len(people._bones(doc, p.rig)) for p in people.find(doc, scene)],
    kinds=[p.kind for p in people.find(doc, scene)],
)
again = prepare(scene)
tell('twice', made=again)

# a cup in the hand must not get lost: that person stays as it is, under a name the checker knows
scene = open_file(old)
cup = bpy.data.objects.new('cup', bpy.data.meshes.new('cup'))
scene.collection.objects.link(cup)
cup.parent, cup.matrix_parent_inverse = bpy.data.objects['物理_left_forearm'], Matrix.Translation((0, 0, 0.1))
mine = [o.name for o in bpy.data.objects if o.name.startswith('物理_') or o.name == 'cup']
before = places(scene, mine, frames)
part = {o.name: people._part(doc, o.name) for o in bpy.data.objects if o.name in mine}
made = prepare(scene)
root = next(m['object'] for m in made if m['from'] == '物理')


def renamed(n):
    return f'{root}_{part[n][1]}' if part.get(n) and not any(x in n for x in ('审阅条', '标记')) else n


tell(
    'cup',
    made=made,
    moved=moved(before, places(scene, [renamed(n) for n in mine], frames), renamed),
    cup=cup.parent.name,
)

# half a person is not rebuilt either
scene = open_file(old)
for name in ('物理_left_shin', '物理_right_shin'):
    bpy.data.objects.remove(bpy.data.objects[name])
tell('half', made=prepare(scene))

# a person whose body meshes are empty (help file 2026-12-18: "min() iterable argument is empty"): kept as it is, not rebuilt
# into bones alone and not lost
scene = open_file(old)
for o in [o for o in scene.objects if o.name.startswith('物理_') and o.type == 'MESH']:
    o.data = bpy.data.meshes.new(o.name + ' empty')
made = prepare(scene)
tell('bodiless', made=made, there=[o.name for o in scene.objects])

scene = open_file(practice)
tell('practice', made=prepare(scene))
