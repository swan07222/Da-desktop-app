"""Render one local review still in a disposable background process."""
import sys
import bpy

s = bpy.context.scene
s.frame_set(int(sys.argv[-2]))
r = s.render
r.engine = 'BLENDER_WORKBENCH'
r.use_compositing = r.use_sequencer = r.use_border = r.use_multiview = False
r.resolution_percentage = max(1, min(100, round(72000 / max(r.resolution_x, r.resolution_y))))
r.image_settings.file_format = 'JPEG'
r.filepath = sys.argv[-1]
bpy.ops.render.render(write_still=True)
