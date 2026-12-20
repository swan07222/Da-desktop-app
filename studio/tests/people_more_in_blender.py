"""Run inside Blender by test_people_more.py. People made here from scratch, the way other tools leave them: a skinned body on a Mixamo rig
with Subdivision, a person of loose parts with a mirrored arm, a person copied in Blender (.001), a body folded to one point, a shot of
two frames, and a preparation stopped half-way. Prints one CASE line of JSON per case"""

import json

import bmesh
import bpy
from mathutils import Matrix, Vector

from model3d_studio import bodies, people

doc = people.scenedoc()


def tell(case, **values):
    print('CASE ' + json.dumps({'case': case, **values}, ensure_ascii=False), flush=True)


def fresh(frames=20):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.frame_start, s.frame_end = 1, frames
    return s


def box(name, size, at, parent=None):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1, matrix=Matrix.LocRotScale(Vector(at), None, Vector(size)))
    bm.to_mesh(mesh)
    bm.free()
    o = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(o)
    o.parent = parent
    return o


# where the parts of a person 1.7 m tall are: (size, middle)
SHAPE = {
    '躯干': ((0.34, 0.2, 0.6), (0, 0, 1.2)),
    '头': ((0.2, 0.22, 0.24), (0, 0, 1.64)),
    '左大臂': ((0.08, 0.08, 0.3), (0.24, 0, 1.33)),
    '左小臂': ((0.07, 0.07, 0.28), (0.24, 0, 1.04)),
    '右大臂': ((0.08, 0.08, 0.3), (-0.24, 0, 1.33)),
    '右小臂': ((0.07, 0.07, 0.28), (-0.24, 0, 1.04)),
    '左大腿': ((0.12, 0.12, 0.42), (0.1, 0, 0.69)),
    '左小腿': ((0.1, 0.1, 0.44), (0.1, 0, 0.24)),
    '右大腿': ((0.12, 0.12, 0.42), (-0.1, 0, 0.69)),
    '右小腿': ((0.1, 0.1, 0.44), (-0.1, 0, 0.24)),
}


def loose_person(prefix, root=None, mirrored=False):
    made = {}
    for part, (size, at) in SHAPE.items():
        o = box(f'{prefix}_{part}', size, (0, 0, 0), root)
        o.location = at
        if mirrored and part == '左大臂':
            o.scale = (-1, 1, 1)  # a mirrored copy of the other arm: its faces turn inside out in the world
        made[part] = o
    box(f'{prefix}_躯干_朝向', (0.05, 0.05, 0.05), (0, -0.15, 0), made['躯干'])  # the front
    for f, turn in ((1, 0), (10, 0.6), (20, 0)):
        made['左大臂'].rotation_euler = (turn, 0, 0)
        made['左大臂'].keyframe_insert('rotation_euler', frame=f)
    return made


def prepare(scene, stop_after=None):
    work = people.prepare_people(doc, scene)
    n = 0
    while True:
        try:
            next(work)
        except StopIteration as end:
            return end.value
        n += 1
        if stop_after is not None and n >= stop_after:
            work.close()
            return 'stopped'


def volume(o):
    """Signed volume of a mesh in the world: positive when its faces point out"""
    m = o.matrix_world
    total = 0.0
    for p in o.data.polygons:
        pts = [m @ o.data.vertices[i].co for i in p.vertices]
        for a, b in zip(pts[1:], pts[2:]):
            total += pts[0].dot(a.cross(b)) / 6
    return total


# a skinned body on a Mixamo rig, with Subdivision after the Armature modifier: every part must still go with its own bone
s = fresh()
arm = bpy.data.armatures.new('Armature')
rig = bpy.data.objects.new('Armature', arm)
s.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
BONES = {
    'Hips': ((0, 0, 0.9), (0, 0, 1.1), None),
    'Spine': ((0, 0, 1.1), (0, 0, 1.3), 'Hips'),
    'Spine2': ((0, 0, 1.3), (0, 0, 1.5), 'Spine'),
    'Head': ((0, 0, 1.52), (0, 0, 1.76), 'Spine2'),
    'LeftArm': ((0.24, 0, 1.48), (0.24, 0, 1.19), 'Spine2'),
    'LeftForeArm': ((0.24, 0, 1.19), (0.24, 0, 0.9), 'LeftArm'),
    'RightArm': ((-0.24, 0, 1.48), (-0.24, 0, 1.19), 'Spine2'),
    'RightForeArm': ((-0.24, 0, 1.19), (-0.24, 0, 0.9), 'RightArm'),
    'LeftUpLeg': ((0.1, 0, 0.9), (0.1, 0, 0.47), 'Hips'),
    'LeftLeg': ((0.1, 0, 0.47), (0.1, 0, 0.03), 'LeftUpLeg'),
    'RightUpLeg': ((-0.1, 0, 0.9), (-0.1, 0, 0.47), 'Hips'),
    'RightLeg': ((-0.1, 0, 0.47), (-0.1, 0, 0.03), 'RightUpLeg'),
}
for name, (a, b, parent) in BONES.items():
    e = arm.edit_bones.new('mixamorig:' + name)
    e.head, e.tail = a, b
    if parent:
        e.parent = arm.edit_bones['mixamorig:' + parent]
bpy.ops.object.mode_set(mode='OBJECT')
BONE_OF = {
    '躯干': 'Spine',
    '头': 'Head',
    '左大臂': 'LeftArm',
    '左小臂': 'LeftForeArm',
    '右大臂': 'RightArm',
    '右小臂': 'RightForeArm',
    '左大腿': 'LeftUpLeg',
    '左小腿': 'LeftLeg',
    '右大腿': 'RightUpLeg',
    '右小腿': 'RightLeg',
}
bm = bmesh.new()
groups = []
for part, (size, at) in SHAPE.items():
    before = len(bm.verts)
    bmesh.ops.create_cube(bm, size=1, matrix=Matrix.LocRotScale(Vector(at), None, Vector(size)))
    groups.append((BONE_OF[part], range(before, len(bm.verts))))
mesh = bpy.data.meshes.new('Body')
bm.to_mesh(mesh)
bm.free()
body = bpy.data.objects.new('Body', mesh)
s.collection.objects.link(body)
body.parent = rig
for bone, verts in groups:
    body.vertex_groups.new(name='mixamorig:' + bone).add(list(verts), 1, 'REPLACE')
body.modifiers.new('rig', 'ARMATURE').object = rig
body.modifiers.new('smooth', 'SUBSURF').levels = 1
for f, turn in ((1, 0), (10, 0.8), (20, 0)):
    rig.pose.bones['mixamorig:LeftArm'].rotation_mode = 'XYZ'
    rig.pose.bones['mixamorig:LeftArm'].rotation_euler = (turn, 0, 0)
    rig.pose.bones['mixamorig:LeftArm'].keyframe_insert('rotation_euler', frame=f)
found = people.find(doc, s)
made = prepare(s)
copy = bpy.data.objects.get(made[0]['object']) if made else None
parts = {
    o.name.rsplit('_', 1)[-1]: len(o.data.vertices)
    for o in (copy.children_recursive if copy else [])
    if o.type == 'MESH'
}
tell('skinned', kinds=[p.kind for p in found], made=made, parts=parts)

# a person of loose parts, one arm a mirrored copy: the rebuilt arm must face out, as the others do
s = fresh()
loose_person('Bob', mirrored=True)
made = prepare(s)
copy = bpy.data.objects[made[0]['object']]
tell(
    'mirrored',
    made=made,
    volumes={o.name.rsplit('_', 1)[-1]: volume(o) for o in copy.children_recursive if o.type == 'MESH'},
)

# a person copied in Blender: the copy's parts end in .001, and it is a person of its own
s = fresh()
original = loose_person('Ann')
for o in list(original.values()):
    c = o.copy()
    c.data = o.data.copy()
    s.collection.objects.link(c)
    c.location.x += 1.5
tell(
    'copied',
    people=sorted((p.name, p.kind, len(p.parts)) for p in people.find(doc, s)),
    names={
        n: bodies.part_of(n) for n in ('Ann_头.001', '水龙头', 'Hammerhead', 'CarBody', 'Car_Body', '人物_A_头', 'Head')
    },
)

# a body folded to one point on the first frame: nothing to measure it by, so it stays as it is, and nothing breaks
s = fresh()
flat = loose_person('Cid')
for o in flat.values():
    o.location = (0, 0, 1)
    o.scale = (1e-9, 1e-9, 1e-9)
try:
    made = prepare(s)
    tell('folded', made=made, error=None)
except Exception as exc:
    tell('folded', made=None, error=f'{type(exc).__name__}: {exc}')

# a shot of two frames
s = fresh(2)
loose_person('Dan')
try:
    made = prepare(s)
    tell('two_frames', made=made, error=None)
except Exception as exc:
    tell('two_frames', made=None, error=f'{type(exc).__name__}: {exc}')

# stopped half-way (Cancel, or an error) while the copy is being made: the file is as it was, the names too
s = fresh()
root = bpy.data.objects.new('人物_B', None)
s.collection.objects.link(root)
loose_person('人物_B', root)
before = sorted(o.name for o in bpy.data.objects)
meshes = len(bpy.data.meshes)
result = prepare(s, stop_after=s.frame_end - s.frame_start + 3)  # past measuring, while the copy is checked
tell(
    'stopped',
    result=result,
    same=sorted(o.name for o in bpy.data.objects) == before,
    objects=sorted(o.name for o in bpy.data.objects),
    meshes=len(bpy.data.meshes) - meshes,
    armatures=len(bpy.data.armatures),
    mode=bpy.context.object.mode if bpy.context.object else None,
)
