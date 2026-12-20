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
# Saved by name rather than through render.filepath: Blender reads # in that path as the frame number, so a folder called
# "Shot #2" would have been written somewhere else
bpy.ops.render.render()
bpy.data.images['Render Result'].save_render(filepath=sys.argv[-1], scene=s)
