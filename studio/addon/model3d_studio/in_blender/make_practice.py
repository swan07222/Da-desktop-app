"""The practice shot, made in background Blender when the tool is built: one person lifts an arm in a small room, and
floats 12 cm above the floor in frames 33 to 38.

    blender -b --factory-startup --python this -- FOLDER

writes FOLDER/start.blend and FOLDER/frames/####.png, the pictures of the same shot done right, from which the build makes the video."""

import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector

out = Path(sys.argv[sys.argv.index('--') + 1])
FRAMES, WRONG = 48, range(33, 39)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
scene.render.fps, scene.render.fps_base = 24, 1
scene.eevee.taa_render_samples = 4
scene.frame_start, scene.frame_end = 1, FRAMES
scene.world = bpy.data.worlds.new('World')


def colour(name, rgb):
    m = bpy.data.materials.new(name)
    m.diffuse_color = (*rgb, 1)
    m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*rgb, 1)
    return m


def box(name, size, at, material, parent=None):
    x, y, z = (s / 2 for s in size)
    mesh = bpy.data.meshes.new(name)
    v = [(sx * x, sy * y, sz * z) for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
    mesh.from_pydata(v, [], [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)])
    mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    obj.location = at
    obj.parent = parent
    scene.collection.objects.link(obj)
    return obj


grey, light, wood, orange = (
    colour('floor', (0.32, 0.34, 0.36)),
    colour('wall', (0.55, 0.57, 0.58)),
    colour('table', (0.42, 0.44, 0.46)),
    colour('person A', (0.8, 0.33, 0.08)),
)
box('floor', (8, 8, 0.1), (0, 0, -0.05), grey)
box('wall_back', (8, 0.1, 2.8), (0, 2.6, 1.4), light)
box('table_top', (1.2, 0.7, 0.06), (1.35, 0.9, 0.72), wood)
for x in (0.82, 1.88):
    for y in (0.62, 1.18):
        box(f'table_leg_{x}_{y}'.replace('.', '_'), (0.06, 0.06, 0.69), (x, y, 0.345), wood)

SEG = {  # bone: head, tail, width, depth, part
    'pelvis': ((0, 0, 0.9), (0, 0, 1.06), 0.3, 0.2, '骨盆'),
    'chest': ((0, 0, 1.08), (0, 0, 1.48), 0.36, 0.22, '躯干'),
    'head': ((0, 0, 1.52), (0, 0, 1.76), 0.2, 0.22, '头'),
}
for s, x in (('L', 1), ('R', -1)):
    side = '左' if s == 'L' else '右'
    SEG.update(
        {
            f'upper_arm.{s}': ((x * 0.23, 0, 1.46), (x * 0.25, 0.02, 1.18), 0.1, 0.1, side + '大臂'),
            f'forearm.{s}': ((x * 0.25, 0.02, 1.17), (x * 0.25, -0.04, 0.9), 0.085, 0.085, side + '小臂'),
            f'thigh.{s}': ((x * 0.09, 0, 0.9), (x * 0.09, -0.03, 0.48), 0.14, 0.15, side + '大腿'),
            f'shin.{s}': ((x * 0.09, -0.03, 0.47), (x * 0.09, 0, 0.04), 0.11, 0.12, side + '小腿'),
        }
    )
PARENT = {
    'chest': 'pelvis',
    'head': 'chest',
    **{f'upper_arm.{s}': 'chest' for s in 'LR'},
    **{f'forearm.{s}': f'upper_arm.{s}' for s in 'LR'},
    **{f'thigh.{s}': 'pelvis' for s in 'LR'},
    **{f'shin.{s}': f'thigh.{s}' for s in 'LR'},
}
root = bpy.data.objects.new('人物_A', None)
scene.collection.objects.link(root)
arm = bpy.data.armatures.new('人物_A_骨架')
rig = bpy.data.objects.new('人物_A_骨架', arm)
rig.parent = root
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
ends = {f'hand_ik.{s}': SEG[f'forearm.{s}'][1] for s in 'LR'} | {f'foot_ik.{s}': SEG[f'shin.{s}'][1] for s in 'LR'}
for name, (h, t) in {
    **{k: v[:2] for k, v in SEG.items()},
    'master': ((0, 0, 0), (0, 0.3, 0)),
    **{k: (v, Vector(v) + Vector((0, -0.1, 0))) for k, v in ends.items()},
}.items():
    b = arm.edit_bones.new(name)
    b.head, b.tail, b.use_deform = h, t, name in SEG
for name in arm.edit_bones.keys():
    if name != 'master':
        arm.edit_bones[name].parent = arm.edit_bones[PARENT.get(name, 'master')]
bpy.ops.object.mode_set(mode='POSE')
for limb, target in (('forearm', 'hand_ik'), ('shin', 'foot_ik')):
    for s in 'LR':
        c = rig.pose.bones[f'{limb}.{s}'].constraints.new('IK')
        c.target, c.subtarget, c.chain_count = rig, f'{target}.{s}', 2
bpy.ops.object.mode_set(mode='OBJECT')
for bone, (h, t, w, d, part) in SEG.items():
    h, t = Vector(h), Vector(t)
    low = Vector((0, 0, -0.04)) if bone.startswith('shin') else Vector()
    o = box(f'人物_A_{part}', (w, d, (t - h).length + low.length), (h + t + low) / 2, orange, root)
    o.vertex_groups.new(name=bone).add(range(8), 1, 'REPLACE')
    m = o.modifiers.new('rig', 'ARMATURE')
    m.object = rig
pb = rig.pose.bones


def key(bone, frame, at):
    pb[bone].location = at
    pb[bone].keyframe_insert('location', frame=frame, group=bone)


for f, hip, hand in (
    (1, 0, (0, 0, 0)),
    (12, 0.02, (0.12, 0.28, 0.18)),
    (24, 0.05, (0.22, 0.42, 0.42)),
    (32, 0.04, (0.3, 0.4, 0.5)),
    (39, 0.01, (0.3, 0.4, 0.5)),
    (48, 0, (0.2, 0.3, 0.3)),
):
    key('pelvis', f, (hip, -0.03, 0))
    key('hand_ik.L', f, (hand[0], hand[1], hand[2]))
    for foot in ('foot_ik.L', 'foot_ik.R'):
        key(foot, f, (0, 0, 0))
cam = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
cam.location, cam.rotation_euler = (0.75, -4.3, 1.45), (math.radians(82), 0, math.radians(5))
cam.data.lens = 34
scene.collection.objects.link(cam)
scene.camera = cam
sun = bpy.data.objects.new('Sun', bpy.data.lights.new('Sun', 'SUN'))
sun.data.energy, sun.rotation_euler = 2.2, (0.7, 0.35, 0)
scene.collection.objects.link(sun)

# the shot done right becomes the "original video"
scene.render.image_settings.file_format = 'PNG'
scene.render.filepath = str(out / 'frames' / '####.png')
bpy.ops.render.render(animation=True)
# the starter file: the same with the whole person off the floor. The checker measures the lowest point of the body, so one raised foot is
# no problem to it
up = pb['master'].bone.matrix_local.to_3x3().inverted() @ Vector((0, 0, 1))
for f in (1, WRONG.start - 1, *WRONG, WRONG.stop, FRAMES):
    key('master', f, up * (0.12 if f in WRONG else 0))
for layer in rig.animation_data.action.layers:
    for strip in layer.strips:
        for bag in strip.channelbags:
            for curve in bag.fcurves:
                if '"master"' in curve.data_path:
                    for k in curve.keyframe_points:
                        k.interpolation = 'LINEAR'
scene.render.filepath = '//'
bpy.ops.wm.save_as_mainfile(filepath=str(out / 'start.blend'), compress=True)
