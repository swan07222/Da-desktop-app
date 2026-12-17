"""Make the tool's ready-made models: library/library.blend, a picture of each and library/models.json.
Run in the tool's own Blender:  blender -b --factory-startup --python library-src/make_library.py
Every model is made here from simple solids, so nothing of anyone else is redistributed. Sizes are in metres; each model
has its middle on 0, 0 and stands on 0, its front towards -Y (towards the camera when placed)."""
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / 'library'
sys.path.insert(0, str(HERE.parent / 'addon'))
from model3d_studio import models  # noqa: E402  (the same picture maker as for added models)


class M:
    def __init__(self):
        self.bm = bmesh.new()

    def box(self, x0, x1, y0, y1, z0, z1):
        size = Vector((x1 - x0, y1 - y0, z1 - z0))
        bmesh.ops.create_cube(self.bm, size=1, matrix=Matrix.LocRotScale(Vector(((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)), None, size))
        return self

    def cyl(self, x, y, z0, z1, r, r2=None, seg=20, axis='Z'):
        depth = z1 - z0
        rot = {'Z': None, 'X': Matrix.Rotation(math.pi / 2, 3, 'Y').to_quaternion(), 'Y': Matrix.Rotation(math.pi / 2, 3, 'X').to_quaternion()}[axis]
        centre = {'Z': (x, y, (z0 + z1) / 2), 'X': ((z0 + z1) / 2, x, y), 'Y': (x, (z0 + z1) / 2, y)}[axis]
        bmesh.ops.create_cone(self.bm, cap_ends=True, segments=seg, radius1=r, radius2=r if r2 is None else r2, depth=depth,
                              matrix=Matrix.LocRotScale(Vector(centre), rot, None))
        return self

    def ball(self, x, y, z, r, squash=1.0):
        bmesh.ops.create_uvsphere(self.bm, u_segments=20, v_segments=12, radius=r, matrix=Matrix.LocRotScale(Vector((x, y, z)), None, Vector((1, 1, squash))))
        return self

    def mesh(self, name):
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        return me


def sofa():
    m, w, d, h = M(), 2.0, .9, .85
    m.box(-w / 2, w / 2, -d / 2, d / 2, .1, .42)                              # base
    m.box(-w / 2, w / 2, d / 2 - .2, d / 2, .1, h)                            # back
    for a in (-w / 2, w / 2 - .18):
        m.box(a, a + .18, -d / 2, d / 2, .1, .62)                             # arms
    for i in range(3):                                                        # seat cushions
        x0 = -w / 2 + .18 + i * (w - .36) / 3
        m.box(x0 + .01, x0 + (w - .36) / 3 - .01, -d / 2 + .02, d / 2 - .2, .42, .52)
    for x in (-w / 2 + .06, w / 2 - .06):
        for y in (-d / 2 + .06, d / 2 - .06):
            m.cyl(x, y, 0, .1, .03)
    return m, ('三人沙发', 'Sofa'), 'room'


def armchair():
    m, w, d = M(), .85, .85
    m.box(-w / 2, w / 2, -d / 2, d / 2, .08, .42)
    m.box(-w / 2, w / 2, d / 2 - .18, d / 2, .08, .9)
    for a in (-w / 2, w / 2 - .15):
        m.box(a, a + .15, -d / 2, d / 2, .08, .62)
    m.box(-w / 2 + .16, w / 2 - .16, -d / 2 + .02, d / 2 - .18, .42, .52)
    for x in (-w / 2 + .05, w / 2 - .05):
        for y in (-d / 2 + .05, d / 2 - .05):
            m.cyl(x, y, 0, .08, .025)
    return m, ('单人沙发', 'Armchair'), 'room'


def office_chair():
    m = M()
    for k in range(5):
        a = k * math.tau / 5
        x, y = math.cos(a) * .3, math.sin(a) * .3
        m.box(min(0, x) - .02, max(0, x) + .02, min(0, y) - .02, max(0, y) + .02, .05, .09)
        m.ball(x, y, .03, .03)
    m.cyl(0, 0, .09, .45, .03)
    m.box(-.25, .25, -.25, .22, .45, .53)
    m.box(-.22, .22, .2, .26, .6, 1.1)
    m.box(-.03, .03, .2, .24, .53, .62)
    return m, ('办公椅', 'Office chair'), 'room'


def dining_chair():
    m = M()
    m.box(-.22, .22, -.22, .22, .43, .47)
    m.box(-.22, .22, .19, .22, .47, .95)
    for x in (-.2, .17):
        for y in (-.2, .17):
            m.box(x, x + .03, y, y + .03, 0, .43)
    return m, ('餐椅', 'Dining chair'), 'room'


def desk():
    m, w, d, h = M(), 1.4, .7, .75
    m.box(-w / 2, w / 2, -d / 2, d / 2, h - .04, h)
    m.box(w / 2 - .45, w / 2 - .02, -d / 2 + .02, d / 2 - .02, 0, h - .04)    # drawers
    for z in (.05, .27, .49):
        m.box(w / 2 - .43, w / 2 - .04, -d / 2, -d / 2 + .01, z, z + .2)
        m.box(w / 2 - .27, w / 2 - .2, -d / 2 - .02, -d / 2, z + .14, z + .16)
    for y in (-d / 2 + .02, d / 2 - .06):
        m.box(-w / 2 + .02, -w / 2 + .06, y, y + .04, 0, h - .04)
    return m, ('书桌', 'Desk'), 'room'


def round_table():
    m = M()
    m.cyl(0, 0, .72, .75, .55, seg=40)
    m.cyl(0, 0, .03, .72, .05)
    m.cyl(0, 0, 0, .03, .3, seg=32)
    return m, ('圆桌', 'Round table'), 'room'


def bookshelf():
    m, w, d, h = M(), .9, .32, 1.9
    for x in (-w / 2, w / 2 - .02):
        m.box(x, x + .02, -d / 2, d / 2, 0, h)
    m.box(-w / 2, w / 2, d / 2 - .01, d / 2, 0, h)
    shelves = 5
    for i in range(shelves + 1):
        z = .05 + i * (h - .07) / shelves
        m.box(-w / 2, w / 2, -d / 2, d / 2, z, z + .02)
        if i < shelves:
            x = -w / 2 + .04
            k = 0
            while x < w / 2 - .12:
                bw, bh = .03 + (k * 7 % 4) * .01, .18 + (k * 5 % 6) * .02
                m.box(x, x + bw, -d / 2 + .05, d / 2 - .04, z + .02, z + .02 + bh)
                x += bw + .005
                k += 1
                if k % 9 == 8:
                    x += .12
    return m, ('书架', 'Bookshelf'), 'room'


def wardrobe():
    m, w, d, h = M(), 1.2, .6, 2.0
    m.box(-w / 2, w / 2, -d / 2, d / 2, .05, h)
    m.box(-w / 2 + .02, w / 2 - .02, -d / 2 + .02, d / 2, 0, .05)
    m.box(-.004, .004, -d / 2 - .005, -d / 2, .1, h - .05)                     # gap between the doors
    for x in (-.06, .04):
        m.box(x, x + .02, -d / 2 - .03, -d / 2, 1.0, 1.25)
    return m, ('衣柜', 'Wardrobe'), 'room'


def kitchen():
    m, w, d = M(), 2.4, .6
    m.box(-w / 2 + .04, w / 2 - .04, -d / 2 + .09, d / 2, 0, .1)  # recessed plinth
    m.box(-w / 2, w / 2, -d / 2 + .05, d / 2, .1, .86)
    m.box(-w / 2, w / 2, -d / 2, d / 2, .86, .9)
    m.box(-w / 2 + .3, -w / 2 + .9, -d / 2 + .08, d / 2 - .1, .72, .9)       # sink (a block cut in looks the same in white)
    m.cyl(-w / 2 + .6, d / 2 - .06, .9, 1.15, .015)
    m.box(-w / 2, w / 2, d / 2 - .35, d / 2, 1.45, 2.15)                      # wall cupboards
    for i in range(4):
        x = -w / 2 + i * w / 4
        m.box(x + .005, x + w / 4 - .005, -d / 2 + .04, -d / 2 + .05, .14, .82)
    return m, ('厨房柜台', 'Kitchen'), 'room'


def fridge():
    m = M()
    m.box(-.35, .35, -.33, .35, 0, 1.8)
    m.box(-.35, .35, -.345, -.33, 1.2, 1.79)
    m.box(-.35, .35, -.345, -.33, .02, 1.18)
    for z0, z1 in ((1.3, 1.6), (.7, 1.05)):
        m.box(.26, .29, -.38, -.345, z0, z1)
    return m, ('冰箱', 'Fridge'), 'room'


def tv():
    m = M()
    m.box(-.8, .8, -.2, .2, 0, .5)
    m.box(-.02, .02, -.04, .04, .5, .58)
    m.box(-.2, .2, -.12, .12, .5, .52)
    m.box(-.62, .62, -.03, .02, .58, 1.3)
    return m, ('电视柜', 'TV stand'), 'room'


def double_bed():
    m, w, d = M(), 1.7, 2.1
    m.box(-w / 2, w / 2, -d / 2, d / 2, .1, .3)
    m.box(-w / 2 + .03, w / 2 - .03, -d / 2 + .03, d / 2 - .08, .3, .52)     # mattress
    m.box(-w / 2, w / 2, d / 2 - .08, d / 2, 0, 1.05)                         # headboard
    for x in (-.4, .4):
        m.box(x - .3, x + .3, d / 2 - .55, d / 2 - .15, .52, .64)             # pillows
    m.box(-w / 2 + .02, w / 2 - .02, -d / 2 + .02, d / 2 - .65, .52, .57)     # blanket
    for x in (-w / 2 + .05, w / 2 - .05):
        m.cyl(x, -d / 2 + .05, 0, .1, .03)
    return m, ('双人床', 'Double bed'), 'room'


def door():
    m, w, h = M(), .9, 2.05
    for x in (-w / 2 - .06, w / 2):
        m.box(x, x + .06, -.06, .06, 0, h + .06)
    m.box(-w / 2 - .06, w / 2 + .06, -.06, .06, h, h + .06)
    m.box(-w / 2, w / 2, -.02, .02, 0, h)
    m.cyl(w / 2 - .1, -.04, 1.0, 1.0, .02, seg=12)
    m.box(w / 2 - .18, w / 2 - .06, -.07, -.02, .99, 1.01)
    return m, ('门', 'Door'), 'room'


def window():
    m, w, h, low = M(), 1.2, 1.2, .9
    for x in (-w / 2, w / 2 - .05):
        m.box(x, x + .05, -.05, .05, low, low + h)
    for z in (low, low + h - .05):
        m.box(-w / 2, w / 2, -.05, .05, z, z + .05)
    m.box(-.02, .02, -.03, .03, low, low + h)
    m.box(-w / 2, w / 2, -.03, .03, low + h / 2 - .02, low + h / 2 + .02)
    m.box(-w / 2 - .05, w / 2 + .05, -.12, .05, low - .03, low)                # sill
    return m, ('窗框', 'Window'), 'room'


def staircase():
    m, w, steps, rise, run = M(), 1.0, 12, .17, .27
    for i in range(steps):
        m.box(-w / 2, w / 2, -steps * run / 2 + i * run, steps * run / 2, 0, (i + 1) * rise)
    for x in (-w / 2 + .02, w / 2 - .02):                                      # railing: posts and a rail along the slope
        for i in range(0, steps, 3):
            y = -steps * run / 2 + i * run + run / 2
            m.cyl(x, y, (i + 1) * rise, (i + 1) * rise + .9, .015, seg=10)
        a, b = Vector((x, -steps * run / 2 + run / 2, rise + .9)), Vector((x, steps * run / 2 - run / 2, steps * rise + .9))
        mid, way = (a + b) / 2, b - a
        bmesh.ops.create_cone(m.bm, cap_ends=True, segments=10, radius1=.02, radius2=.02, depth=way.length,
                              matrix=Matrix.LocRotScale(mid, way.to_track_quat('Z', 'Y'), None))
    return m, ('带扶手的楼梯', 'Staircase'), 'room'


def bench():
    m = M()
    for i in range(4):
        y = -.2 + i * .11
        m.box(-.9, .9, y, y + .08, .42, .45)
    for i in range(3):
        z = .55 + i * .12
        m.box(-.9, .9, .2, .23, z, z + .08)
    for x in (-.75, .72):
        m.box(x, x + .04, -.22, .22, 0, .42)
        m.box(x, x + .04, .18, .23, .42, .85)
    return m, ('长椅', 'Bench'), 'outside'


def street_lamp():
    m = M()
    m.cyl(0, 0, 0, .3, .12, .08)
    m.cyl(0, 0, .3, 4.5, .06, .045, seg=16)
    m.box(-.03, .03, -.03, .9, 4.4, 4.46)
    m.box(-.15, .15, .7, 1.1, 4.3, 4.42)
    return m, ('路灯', 'Street lamp'), 'outside'


def cone():
    m = M()
    m.box(-.2, .2, -.2, .2, 0, .03)
    m.cyl(0, 0, .03, .7, .16, .03, seg=24)
    return m, ('路锥', 'Traffic cone'), 'outside'


def fence():
    m, w = M(), 2.0
    for x in (-w / 2, 0, w / 2 - .08):
        m.box(x, x + .08, -.04, .04, 0, 1.1)
    for z in (.3, .85):
        m.box(-w / 2, w / 2, -.025, .025, z, z + .08)
    return m, ('栅栏', 'Fence'), 'outside'


def tree():
    m = M()
    m.cyl(0, 0, 0, 2.0, .16, .11, seg=14)
    for x, y, z, r in ((0, 0, 3.0, 1.2), (.6, .2, 2.5, .8), (-.55, -.2, 2.6, .85), (.1, -.4, 3.6, .75)):
        m.ball(x, y, z, r)
    return m, ('大树', 'Tree'), 'outside'


def bush():
    m = M()
    for x, y, z, r in ((0, 0, .45, .5), (.4, .1, .35, .38), (-.4, -.05, .38, .4), (.05, .3, .4, .35)):
        m.ball(x, y, z, r, .85)
    return m, ('灌木', 'Bush'), 'outside'


def plant():
    m = M()
    m.cyl(0, 0, 0, .35, .14, .19, seg=20)
    m.cyl(0, 0, .35, .7, .02, seg=8)
    for x, y, z, r in ((0, 0, .85, .25), (.15, .08, .72, .17), (-.14, -.06, .74, .18)):
        m.ball(x, y, z, r)
    return m, ('盆栽', 'Potted plant'), 'room'


def car():
    m, w, l = M(), 1.8, 4.5
    profile = [(-l / 2, .35), (l / 2, .35), (l / 2, .75), (l * .3, .85), (l * .12, 1.42), (-l * .26, 1.45), (-l * .4, .95), (-l / 2, .9)]
    first = len(m.bm.verts)
    for x in (-w / 2 + .05, w / 2 - .05):
        for y, z in profile:
            m.bm.verts.new((x, y, z))
    m.bm.verts.ensure_lookup_table()
    v = m.bm.verts[first:]
    n = len(profile)
    m.bm.faces.new(v[:n][::-1])
    m.bm.faces.new(v[n:])
    for i in range(n):
        j = (i + 1) % n
        m.bm.faces.new((v[i], v[j], v[n + j], v[n + i]))
    for y in (-l * .32, l * .3):
        for x in (-w / 2, w / 2 - .22):
            m.cyl(y, .35, x, x + .22, .34, seg=24, axis='X')
    return m, ('轿车', 'Car'), 'outside'


def bicycle():
    m = M()
    for y in (-.52, .52):
        m.cyl(y, .35, -.02, .02, .35, seg=28, axis='X')
    for a, b in (((0, -.52, .35), (0, 0, .4)), ((0, 0, .4), (0, .52, .35)), ((0, 0, .4), (0, -.1, .85)), ((0, -.1, .85), (0, .45, .85)),
                 ((0, .45, .85), (0, .52, .35)), ((0, -.52, .35), (0, -.1, .85))):
        a, b = Vector(a), Vector(b)
        bmesh.ops.create_cone(m.bm, cap_ends=True, segments=8, radius1=.018, radius2=.018, depth=(b - a).length,
                              matrix=Matrix.LocRotScale((a + b) / 2, (b - a).to_track_quat('Z', 'Y'), None))
    m.box(-.1, .1, -.2, .0, .88, .92)
    m.box(-.3, .3, .42, .48, .95, .98)
    return m, ('自行车', 'Bicycle'), 'outside'


def crate():
    m = M()
    m.box(-.3, .3, -.3, .3, 0, .6)
    return m, ('木箱', 'Crate'), 'outside'


def barrel():
    m = M()
    m.cyl(0, 0, 0, .9, .3, seg=28)
    for z in (.15, .75):
        m.cyl(0, 0, z, z + .04, .31, seg=28)
    return m, ('油桶', 'Barrel'), 'outside'


# ---------- More furniture ----------

def _legs(m, w, d, h, t=.04, inset=.02):
    for x in (-w / 2 + inset, w / 2 - inset - t):
        for y in (-d / 2 + inset, d / 2 - inset - t):
            m.box(x, x + t, y, y + t, 0, h)


def stool():
    m = M()
    m.cyl(0, 0, .42, .46, .17, seg=24)
    for k in range(4):
        a = k * math.tau / 4 + math.pi / 4
        m.cyl(math.cos(a) * .12, math.sin(a) * .12, 0, .42, .018, seg=10)
    m.box(-.12, .12, -.01, .01, .15, .17)
    return m, ('凳子', 'Stool'), 'furniture'


def bar_stool():
    m = M()
    m.cyl(0, 0, .72, .76, .19, seg=24)
    m.cyl(0, 0, .03, .72, .03, seg=12)
    m.cyl(0, 0, 0, .03, .22, seg=24)
    m.cyl(0, 0, .28, .3, .17, seg=24)                                         # foot ring (a thin disc looks the same in white)
    return m, ('吧台凳', 'Bar stool'), 'furniture'


def folding_chair():
    m = M()
    m.box(-.22, .22, -.2, .22, .44, .47)
    m.box(-.22, .22, .2, .23, .62, .88)
    for x in (-.22, .2):
        m.box(x, x + .02, -.2, -.18, 0, .47)
        m.box(x, x + .02, .2, .22, 0, .9)
    return m, ('折叠椅', 'Folding chair'), 'furniture'


def coffee_table():
    m, w, d, h = M(), 1.1, .6, .42
    m.box(-w / 2, w / 2, -d / 2, d / 2, h - .04, h)
    m.box(-w / 2 + .05, w / 2 - .05, -d / 2 + .05, d / 2 - .05, .1, .12)        # shelf under the top
    _legs(m, w, d, h - .04, .05, .03)
    return m, ('茶几', 'Coffee table'), 'furniture'


def dining_table():
    m, w, d, h = M(), 1.6, .9, .75
    m.box(-w / 2, w / 2, -d / 2, d / 2, h - .04, h)
    m.box(-w / 2 + .08, w / 2 - .08, -d / 2 + .08, d / 2 - .08, h - .12, h - .04)  # apron
    _legs(m, w, d, h - .04, .06, .08)
    return m, ('餐桌', 'Dining table'), 'furniture'


def office_desk():
    m, w, d, h = M(), 1.6, .8, .75
    m.box(-w / 2, w / 2, -d / 2, d / 2, h - .03, h)
    for x in (-w / 2 + .03, w / 2 - .06):
        m.box(x, x + .03, -d / 2 + .05, d / 2 - .05, 0, h - .03)              # side panels
    m.box(-w / 2 + .06, w / 2 - .06, d / 2 - .06, d / 2 - .04, .3, h - .03)   # modesty panel
    m.box(-.24, .24, -d / 2 + .05, d / 2 - .1, .02, .5)                       # computer under the desk
    m.box(-.3, .3, .1, .14, h, h + .4)                                        # screen
    m.box(-.1, .1, .05, .2, h, h + .02)
    return m, ('办公桌', 'Office desk'), 'furniture'


def single_bed():
    m, w, d = M(), 1.0, 2.0
    m.box(-w / 2, w / 2, -d / 2, d / 2, .15, .32)
    m.box(-w / 2 + .03, w / 2 - .03, -d / 2 + .03, d / 2 - .06, .32, .5)
    m.box(-w / 2, w / 2, d / 2 - .06, d / 2, 0, .9)
    m.box(-.3, .3, d / 2 - .5, d / 2 - .12, .5, .62)
    _legs(m, w, d - .06, .15, .05, .0)
    return m, ('单人床', 'Single bed'), 'furniture'


def bunk_bed():
    m, w, d = M(), 1.0, 2.0
    for z in (.25, 1.35):
        m.box(-w / 2 + .05, w / 2 - .05, -d / 2 + .05, d / 2 - .05, z, z + .08)
        m.box(-w / 2 + .07, w / 2 - .07, -d / 2 + .07, d / 2 - .07, z + .08, z + .26)
    for x in (-w / 2, w / 2 - .05):
        for y in (-d / 2, d / 2 - .05):
            m.box(x, x + .05, y, y + .05, 0, 1.85)
    for z in (1.6, 1.8):                                                      # guard rail of the top bed
        m.box(-w / 2, -w / 2 + .03, -d / 2 + .05, d / 2 - .05, z, z + .04)
    for z in (.55, .8, 1.05):                                                 # ladder
        m.box(w / 2, w / 2 + .03, -d / 2 + .3, -d / 2 + .7, z, z + .03)
    m.box(w / 2, w / 2 + .03, -d / 2 + .3, -d / 2 + .33, .25, 1.4)
    m.box(w / 2, w / 2 + .03, -d / 2 + .67, -d / 2 + .7, .25, 1.4)
    return m, ('上下铺', 'Bunk bed'), 'furniture'


def cabinet():
    m, w, d, h = M(), .8, .45, .9
    m.box(-w / 2, w / 2, -d / 2, d / 2, .08, h)
    m.box(-w / 2 + .03, w / 2 - .03, -d / 2 + .04, d / 2, 0, .08)
    m.box(-.004, .004, -d / 2 - .005, -d / 2, .12, h - .03)
    for x in (-.08, .06):
        m.box(x, x + .02, -d / 2 - .03, -d / 2, .6, .75)
    return m, ('矮柜', 'Cabinet'), 'furniture'


def nightstand():
    m, w, d, h = M(), .45, .4, .55
    m.box(-w / 2, w / 2, -d / 2, d / 2, .06, h)
    _legs(m, w, d, .06, .03, .01)
    for z in (.12, .34):
        m.box(-w / 2 + .02, w / 2 - .02, -d / 2 - .01, -d / 2, z, z + .18)
        m.box(-.05, .05, -d / 2 - .03, -d / 2 - .01, z + .08, z + .1)
    return m, ('床头柜', 'Nightstand'), 'furniture'


def shelf():
    m, w, d, h = M(), 1.0, .35, 1.2
    for x in (-w / 2, w / 2 - .025):
        m.box(x, x + .025, -d / 2, d / 2, 0, h)
    for i in range(4):
        z = .03 + i * (h - .05) / 3
        m.box(-w / 2, w / 2, -d / 2, d / 2, z, z + .025)
    return m, ('置物架', 'Shelf'), 'furniture'


# ---------- Home ----------

def table_lamp():
    m = M()
    m.cyl(0, 0, 0, .03, .1, seg=20)
    m.cyl(0, 0, .03, .35, .012, seg=8)
    m.cyl(0, 0, .3, .5, .17, .11, seg=24)
    return m, ('台灯', 'Table lamp'), 'home'


def floor_lamp():
    m = M()
    m.cyl(0, 0, 0, .04, .16, seg=24)
    m.cyl(0, 0, .04, 1.5, .015, seg=8)
    m.cyl(0, 0, 1.4, 1.7, .22, .14, seg=24)
    return m, ('落地灯', 'Floor lamp'), 'home'


def washing_machine():
    m = M()
    m.box(-.3, .3, -.3, .3, 0, .85)
    m.cyl(0, .45, -.32, -.29, .2, seg=28, axis='Y')                              # round door at the front
    m.box(-.25, .1, -.31, -.3, .74, .8)
    return m, ('洗衣机', 'Washing machine'), 'home'


def bathtub():
    m = M()
    w, d, h, t = 1.7, .75, .55, .07
    m.box(-w / 2, w / 2, -d / 2, d / 2, 0, .12)                               # bottom
    m.box(-w / 2, w / 2, -d / 2, -d / 2 + t, .12, h)
    m.box(-w / 2, w / 2, d / 2 - t, d / 2, .12, h)
    m.box(-w / 2, -w / 2 + t, -d / 2 + t, d / 2 - t, .12, h)
    m.box(w / 2 - t, w / 2, -d / 2 + t, d / 2 - t, .12, h)
    return m, ('浴缸', 'Bathtub'), 'home'


def toilet():
    m = M()
    m.cyl(0, -.05, 0, .38, .2, .17, seg=24)
    m.cyl(0, -.08, .38, .42, .22, seg=24)
    m.box(-.2, .2, .15, .33, .38, .8)                                          # cistern
    return m, ('马桶', 'Toilet'), 'home'


def tv_screen():
    m = M()
    m.box(-.72, .72, -.03, .03, .1, .95)
    m.box(-.03, .03, -.03, .05, 0, .12)
    m.box(-.25, .25, -.12, .12, 0, .02)
    return m, ('电视', 'Television'), 'home'


# ---------- Outdoor ----------

def small_tree():
    m = M()
    m.cyl(0, 0, 0, 1.2, .07, .05, seg=10)
    m.ball(0, 0, 1.6, .55)
    m.ball(.25, .1, 1.35, .35)
    return m, ('小树', 'Small tree'), 'outdoor'


def pine_tree():
    m = M()
    m.cyl(0, 0, 0, .8, .12, .1, seg=12)
    for z0, r in ((.6, 1.1), (1.5, .85), (2.3, .6), (3.0, .38)):
        m.cyl(0, 0, z0, z0 + 1.1, r, .02, seg=16)
    return m, ('松树', 'Pine tree'), 'outdoor'


def rock():
    m = M()
    m.ball(0, 0, .25, .5, .55)
    m.ball(.3, .15, .18, .3, .6)
    return m, ('石头', 'Rock'), 'outdoor'


def picket_fence():
    m, w = M(), 2.0
    n = 12
    for i in range(n):
        x = -w / 2 + i * w / n + .02
        m.box(x, x + .09, -.015, .015, 0, .9)
    for z in (.2, .65):
        m.box(-w / 2, w / 2, .015, .04, z, z + .08)
    return m, ('木栅栏', 'Picket fence'), 'outdoor'


def low_wall():
    m = M()
    m.box(-1.0, 1.0, -.15, .15, 0, .6)
    m.box(-1.04, 1.04, -.19, .19, .6, .66)
    return m, ('矮墙', 'Low wall'), 'outdoor'


def trash_bin():
    m = M()
    m.cyl(0, 0, 0, .95, .28, .3, seg=24)
    m.cyl(0, 0, .95, 1.0, .32, seg=24)
    return m, ('垃圾桶', 'Trash bin'), 'outdoor'


def picnic_table():
    m = M()
    m.box(-.9, .9, -.4, .4, .72, .76)
    for y in (-.75, .45):
        m.box(-.9, .9, y, y + .3, .42, .46)
    for x in (-.7, .64):
        m.box(x, x + .06, -.75, .75, .38, .42)
        m.box(x, x + .06, -.05, .05, 0, .72)
        m.box(x, x + .06, -.6, .6, 0, .05)
    return m, ('野餐桌', 'Picnic table'), 'outdoor'


# ---------- Vehicles ----------

def _body(m, w, profile):
    first = len(m.bm.verts)
    for x in (-w / 2 + .05, w / 2 - .05):
        for y, z in profile:
            m.bm.verts.new((x, y, z))
    m.bm.verts.ensure_lookup_table()
    v = m.bm.verts[first:]
    n = len(profile)
    m.bm.faces.new(v[:n][::-1])
    m.bm.faces.new(v[n:])
    for i in range(n):
        j = (i + 1) % n
        m.bm.faces.new((v[i], v[j], v[n + j], v[n + i]))


def van():
    m, w, l = M(), 1.95, 5.0
    _body(m, w, [(-l / 2, .4), (l / 2, .4), (l / 2, 1.0), (l * .36, 1.25), (l * .28, 2.0), (-l / 2, 2.0)])
    for y in (-l * .32, l * .3):
        for x in (-w / 2, w / 2 - .24):
            m.cyl(y, .37, x, x + .24, .37, seg=24, axis='X')
    return m, ('面包车', 'Van'), 'vehicles'


def motorbike():
    m = M()
    for y in (-.7, .7):
        m.cyl(y, .32, -.05, .05, .32, seg=24, axis='X')
    m.box(-.15, .15, -.45, .35, .4, .75)                                       # engine and tank
    m.box(-.14, .14, -.65, -.1, .75, .85)                                     # seat
    m.box(-.4, .4, .5, .55, 1.0, 1.04)                                         # handlebar
    m.box(-.03, .03, .45, .55, .6, 1.02)
    return m, ('摩托车', 'Motorbike'), 'vehicles'


def bus():
    m, w, l, h = M(), 2.5, 11.0, 3.1
    _body(m, w, [(-l / 2, .35), (l / 2, .35), (l / 2, h - .2), (l / 2 - .3, h), (-l / 2, h)])
    for y in (-l * .3, l * .32):
        for x in (-w / 2, w / 2 - .3):
            m.cyl(y, .5, x, x + .3, .5, seg=24, axis='X')
    return m, ('公交车', 'Bus'), 'vehicles'


# ---------- Building parts ----------

def wall_segment():
    m = M()
    m.box(-1.0, 1.0, -.1, .1, 0, 2.7)
    return m, ('一段墙', 'Wall segment'), 'building'


def door_frame():
    m, w, h = M(), .9, 2.1
    for x in (-w / 2 - .1, w / 2):
        m.box(x, x + .1, -.1, .1, 0, h)
    m.box(-w / 2 - .1, w / 2 + .1, -.1, .1, h, h + .15)
    return m, ('门框', 'Door frame'), 'building'


def steps():
    m, w, rise, run = M(), 1.2, .17, .3
    for i in range(3):
        m.box(-w / 2, w / 2, -1.5 * run + i * run, 1.5 * run, 0, (i + 1) * rise)
    return m, ('三级台阶', 'Steps'), 'building'


def pillar():
    m = M()
    m.box(-.25, .25, -.25, .25, 0, .1)
    m.cyl(0, 0, .1, 2.6, .18, seg=24)
    m.box(-.25, .25, -.25, .25, 2.6, 2.7)
    return m, ('柱子', 'Pillar'), 'building'


def ramp():
    m = M()
    w, l, h = 1.2, 2.4, .3
    v = [m.bm.verts.new(p) for p in ((-w / 2, -l / 2, 0), (w / 2, -l / 2, 0), (w / 2, l / 2, 0), (-w / 2, l / 2, 0), (-w / 2, l / 2, h), (w / 2, l / 2, h))]
    for f in ((0, 3, 2, 1), (0, 1, 5, 4), (1, 2, 5), (0, 4, 3), (2, 3, 4, 5)):
        m.bm.faces.new([v[i] for i in f])
    bmesh.ops.recalc_face_normals(m.bm, faces=m.bm.faces)
    return m, ('坡道', 'Ramp'), 'building'


def railing():
    m, w = M(), 2.0
    for x in (-w / 2, -w / 6, w / 6, w / 2 - .05):
        m.box(x, x + .05, -.025, .025, 0, 1.0)
    m.box(-w / 2, w / 2, -.04, .04, 1.0, 1.05)
    m.box(-w / 2, w / 2, -.015, .015, .5, .53)
    return m, ('栏杆', 'Railing'), 'building'


MAKERS = (sofa, armchair, office_chair, dining_chair, desk, round_table, bookshelf, wardrobe, kitchen, fridge, tv, double_bed, door, window,
          staircase, plant, bench, street_lamp, cone, fence, tree, bush, car, bicycle, crate, barrel,
          stool, bar_stool, folding_chair, coffee_table, dining_table, office_desk, single_bed, bunk_bed, cabinet, nightstand, shelf,
          table_lamp, floor_lamp, washing_machine, bathtub, toilet, tv_screen,
          small_tree, pine_tree, rock, picket_fence, low_wall, trash_bin, picnic_table,
          van, motorbike, bus,
          wall_segment, door_frame, steps, pillar, ramp, railing)
# the shelves of the library (models.json 'group'); the first models were made with 'room' and 'outside'
GROUP = {'kitchen': 'home', 'fridge': 'home', 'tv': 'home', 'plant': 'home', 'door': 'building', 'window': 'building', 'staircase': 'building',
         'car': 'vehicles', 'bicycle': 'vehicles'}
GROUPS = ('furniture', 'home', 'outdoor', 'vehicles', 'building')


def closed(mesh):
    """Every edge has two faces: the client's checker only sees inside closed pieces, and the packer wants solids"""
    count = {}
    for p in mesh.polygons:
        for k in p.edge_keys:
            count[k] = count.get(k, 0) + 1
    return all(n == 2 for n in count.values())


def main():
    OUT.mkdir(exist_ok=True)
    meshes, known = set(), {}
    for make in MAKERS:
        key = make.__name__
        m, name, group = make()
        group = GROUP.get(key) or {'room': 'furniture', 'outside': 'outdoor'}.get(group, group)
        assert group in GROUPS, (key, group)
        mesh = m.mesh(key)
        if not closed(mesh):
            raise SystemExit(f'{key} is not a closed mesh')
        if key != 'window':  # the sill is deliberately above the click point
            low = min(v.co.z for v in mesh.vertices)
            if abs(low) > 1e-6:
                mesh.transform(Matrix.Translation((0, 0, -low)))
        meshes.add(mesh)
        models.thumbnail(mesh, OUT / f'{key}.png')
        known[key] = {'name': list(name), 'file': 'library.blend', 'mesh': key, 'thumb': f'{key}.png', 'size': models._dims(mesh), 'group': group}
    bpy.data.libraries.write(str(OUT / 'library.blend'), meshes, fake_user=True, compress=True)
    (OUT / 'models.json').write_text(json.dumps(known, ensure_ascii=False, indent=1), 'utf-8')
    print(f'LIBRARY {len(known)} models in {OUT}')


main()
