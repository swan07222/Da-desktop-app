"""In Blender: give a working copy the video's exact speed, size and length. blender -b COPY --python this -- NUM DEN W H FRAMES"""

import bpy
import sys

num, den, w, h, frames = map(int, sys.argv[sys.argv.index('--') + 1 :])
for s in bpy.data.scenes:
    before = (s.render.fps, s.render.fps_base, s.render.resolution_x, s.render.resolution_y, s.frame_start, s.frame_end)
    # fps_base is single precision: 24 / 1.001 is never exactly 24000/1001 and the packer compares exactly; 24000 / 1001 is exact
    s.render.fps, s.render.fps_base = num, den
    s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = w, h, 100
    s.frame_end = s.frame_start + frames - 1
    print('SET', before, '->', (s.render.fps, s.render.fps_base, w, h, s.frame_start, s.frame_end))
bpy.ops.wm.save_mainfile()
