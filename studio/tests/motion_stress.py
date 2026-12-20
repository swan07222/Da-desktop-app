"""Run with Blender -b --factory-startup --disable-autoexec --python-exit-code 1 --python tests/motion_stress.py.
Uses only the bundled practice scene, in memory. No file is saved.
"""

import json
from pathlib import Path
import sys
from unittest.mock import patch

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'addon'))
from model3d_studio import editing, flow, model, review_tools, work

studio = Path(__file__).resolve().parents[1]
bpy.ops.wm.open_mainfile(filepath=str(studio / 'tests/sample/start.blend'), use_scripts=False)
scene, wm = bpy.context.scene, bpy.context.window_manager
root = bpy.data.objects['人物_A']
rig = next(o for o in root.children if o.type == 'ARMATURE')
model.now.people = [model.Person(root.name)]
for i in (1, 2):
    bpy.ops.object.select_all(action='DESELECT')
    for o in [root, *root.children_recursive]:
        o.select_set(True)
    bpy.context.view_layer.objects.active = root
    bpy.ops.object.duplicate()
    actor = bpy.context.object
    actor.location.x += 3 * i
    model.now.people.append(model.Person(actor.name))
assert len({p.object for p in model.now.people}) == 3
for i in range(48):
    bpy.ops.mesh.primitive_cube_add(size=0.3, location=(5 + i % 8, i // 8, 0.3))
scene.frame_end = 480
scene.frame_set(1)
bpy.ops.mesh.primitive_cube_add(size=0.3, location=editing.point(rig, 'pelvis'))
prop = bpy.context.object
prop.keyframe_insert('location', frame=1)
for f in (2, 3, 4):
    scene.frame_set(f)
    prop.location = editing.point(rig, 'hand_ik.L')
    prop.location.x += 0.155 if f < 4 else 0.55
    prop.keyframe_insert('location', frame=f)
scene.frame_set(13, subframe=0.25)
for key, value in [('studio_target', prop.name), ('studio_support_l', ''), ('studio_support_r', '')]:
    setattr(bpy.types.WindowManager, key, bpy.props.StringProperty(default=value))


def run(_, todo, scan):
    interrupted = scan(None)
    next(interrupted)
    interrupted.close()
    assert scene.frame_current == 13 and scene.frame_subframe == 0.25
    assert model.now.motion_review is None
    for _ in scan(None):
        pass


with (
    patch.object(work, 'who', return_value=(root, rig)),
    patch.object(work, 'span', return_value=(1, 480)),
    patch.object(flow, 'job', object()),
    patch.object(flow, 'begin', run),
):
    review_tools.inspect_motion()
report = model.now.motion_review
assert scene.frame_current == 13 and scene.frame_subframe == 0.25
assert any(kind == 'body' and start == 1 for _, start, _, kind, _ in report['ranges']), report
assert any(kind == 'release' and start == 4 for _, start, _, kind, _ in report['ranges']), report
print(
    json.dumps(
        dict(
            actors=len(model.now.people),
            objects=len(scene.objects),
            frames=480,
            seconds=report['seconds'],
            ranges=report['ranges'],
            peaks=report['peaks'],
        )
    )
)
