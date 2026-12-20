"""Test shot, made in background Blender: one person on the decided IK rig, a floor, a box and a camera.
blender -b --factory-startup --python this -- OUT.blend VARIANT FRAMES"""

import math
import sys

import bpy
from mathutils import Vector

out, variant, frames = sys.argv[sys.argv.index('--') + 1 :]
frames = int(frames)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.resolution_x, scene.render.resolution_y = 1280, 720
scene.render.fps, scene.render.fps_base = (25, 1.0) if variant == 'wrong_fps' else (24, 1.001)
scene.eevee.taa_render_samples = 1  # only for speed: Blender's 64 takes 4 s a frame on simple graphics
scene.frame_start, scene.frame_end = 1, frames


def box(name, size, at, parent=None):
    x, y, z = (s / 2 for s in size)
    mesh = bpy.data.meshes.new(name)
    v = [(sx * x, sy * y, sz * z) for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
    mesh.from_pydata(v, [], [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)])
    obj = bpy.data.objects.new(name, mesh)
    obj.location = at
    obj.parent = parent
    scene.collection.objects.link(obj)
    return obj


if variant != 'no_floor':
    box('floor', (10, 10, 0.1), (0, 0, -0.05))
box('wall', (10, 0.1, 3), (0, 4, 1.5))

SEG = {  # bone: head, tail, thickness, part
    'pelvis': ((0, 0, 0.92), (0, 0, 1.08), 0.26, '骨盆'),
    'chest': ((0, 0, 1.08), (0, 0, 1.48), 0.3, '躯干'),
    'head': ((0, 0, 1.5), (0, 0, 1.75), 0.18, '头'),
}
for s, x in (('L', 1), ('R', -1)):
    side = '左' if s == 'L' else '右'
    SEG.update(
        {
            f'upper_arm.{s}': ((x * 0.2, 0, 1.44), (x * 0.24, 0.02, 1.16), 0.09, side + '大臂'),
            f'forearm.{s}': ((x * 0.24, 0.02, 1.16), (x * 0.24, -0.04, 0.9), 0.08, side + '小臂'),
            f'thigh.{s}': ((x * 0.1, 0, 0.92), (x * 0.1, -0.03, 0.48), 0.14, side + '大腿'),
            f'shin.{s}': ((x * 0.1, -0.03, 0.48), (x * 0.1, 0, 0.04), 0.11, side + '小腿'),
        }
    )
PARENT = {
    'chest': 'pelvis',
    'head': 'chest',
    'pelvis': 'master',
    **{f'upper_arm.{s}': 'chest' for s in 'LR'},
    **{f'forearm.{s}': f'upper_arm.{s}' for s in 'LR'},
    **{f'thigh.{s}': 'pelvis' for s in 'LR'},
    **{f'shin.{s}': f'thigh.{s}' for s in 'LR'},
}
arm = bpy.data.armatures.new('rig')
rig = bpy.data.objects.new('rig_A', arm)
scene.collection.objects.link(rig)
root = None
if variant != 'no_root':
    root = bpy.data.objects.new('人物_A', None)
    scene.collection.objects.link(root)
    rig.parent = root
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
for name, (h, t, *_x) in {
    **SEG,
    'master': ((0, 0, 0), (0, 0.3, 0)),
    **{f'hand_ik.{s}': (SEG[f'forearm.{s}'][1], Vector(SEG[f'forearm.{s}'][1]) + Vector((0, -0.1, 0))) for s in 'LR'},
    **{f'foot_ik.{s}': (SEG[f'shin.{s}'][1], Vector(SEG[f'shin.{s}'][1]) + Vector((0, -0.1, 0))) for s in 'LR'},
}.items():
    b = arm.edit_bones.new(name)
    b.head, b.tail = h, t
    b.use_deform = name in SEG
for name in arm.edit_bones.keys():
    if name != 'master':
        arm.edit_bones[name].parent = arm.edit_bones[PARENT.get(name, 'master')]
bpy.ops.object.mode_set(mode='POSE')
for limb, target in (('forearm', 'hand_ik'), ('shin', 'foot_ik')):
    for s in 'LR':
        c = rig.pose.bones[f'{limb}.{s}'].constraints.new('IK')
        c.target, c.subtarget, c.chain_count = rig, f'{target}.{s}', 2
bpy.ops.object.mode_set(mode='OBJECT')
for bone, (h, t, w, part) in SEG.items():
    h, t = Vector(h), Vector(t)
    low = Vector((0, 0, -0.04)) if bone.startswith('shin') else Vector()
    o = box(
        ('人物_A_' if root else 'mesh_') + (part if root else bone.replace('.', '_')),
        (w, w, (t - h).length + (0.04 if low.length else 0)),
        (h + t + low) / 2,
        root,
    )
    o.vertex_groups.new(name=bone).add(range(8), 1, 'REPLACE')
    m = o.modifiers.new('rig', 'ARMATURE')
    m.object = rig
pb = rig.pose.bones
for f in range(1, frames + 1, 8):
    pb['pelvis'].location = (0.03 * math.sin(f / 9), -0.02, 0)
    pb['pelvis'].keyframe_insert('location', frame=f)
    pb['hand_ik.L'].location = (0, 0.1 * math.sin(f / 12), 0.12 * math.sin(f / 10))
    pb['hand_ik.L'].keyframe_insert('location', frame=f)
mover = root or rig
if variant == 'float':
    mover.location.z = 0.3
    mover.keyframe_insert('location', frame=1)
if variant == 'jump':
    for f, x in ((1, 0), (frames // 2, 0), (frames // 2 + 1, 1.2), (frames // 2 + 2, 0), (frames, 0)):
        mover.location.x = x
        mover.keyframe_insert('location', frame=f)
if variant == 'particles':
    scene.objects['wall'].modifiers.new('p', 'PARTICLE_SYSTEM')
if variant == 'no_root':
    # loose parts and nothing that holds them together, like the old base model
    bpy.data.objects.remove(rig)
    for o in scene.objects:
        o.modifiers.clear()
cam = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
cam.location, cam.rotation_euler = (0, -5, 1.3), (math.radians(88), 0, 0)
scene.collection.objects.link(cam)
scene.camera = cam
sun = bpy.data.objects.new('Sun', bpy.data.lights.new('Sun', 'SUN'))
sun.rotation_euler = (0.6, 0.3, 0)
scene.collection.objects.link(sun)
bpy.ops.wm.save_as_mainfile(filepath=out, compress=True)
