"""Runs inside background Blender on a copy: blender -b COPY --python this -- NUMERATOR DENOMINATOR FPS BASE"""

from fractions import Fraction
import sys

import bpy

num, den, fps, base = sys.argv[sys.argv.index('--') + 1 :]
want = Fraction(int(num), int(den))
changed = False
for scene in bpy.data.scenes:
    now = scene.render.fps / scene.render.fps_base
    # the packer's own comparison; only a rounding difference is put right, never another speed
    if Fraction(now).limit_denominator(100000) != want and abs(now / float(want) - 1) < 1e-5:
        scene.render.fps, scene.render.fps_base = int(fps), float(base)
        changed = True
if changed:
    bpy.ops.wm.save_mainfile()
    print('MODEL3D speed set')
