"""People in a starter file: find them, and rebuild older ones on the standard rig so that the checker can read them and the tasker can pose them.

A rebuild keeps the body's own shapes and colours. The movement is copied at as few poses as describe it, then compared with the original on
every frame; when the difference is too large the original stays. People are recognised by Studio's own names (bodies.py); the checker
is not asked."""

from __future__ import annotations

from dataclasses import dataclass, field
import math
import re

import bpy
from mathutils import Matrix, Vector
import numpy as np

from . import geometry
from .people_limits import KEEP, NEAR

TORSO, HEAD = '躯干', '头'
SIDES = (
    ('左', 'L', 'left'),
    ('右', 'R', 'right'),
)  # a side: its word in part names, its letter in bone names, in English
SEGMENTS = (
    ('大臂', 'upper_arm'),
    ('小臂', 'forearm'),
    ('大腿', 'thigh'),
    ('小腿', 'shin'),
)  # a limb's pieces: part name, bone name
REACHES = (('大臂', '小臂', 'hand_ik'), ('大腿', '小腿', 'foot_ik'))  # upper piece, lower piece, the handle at its end
LIMBS = {f'{zh}{part}': f'{bone}.{s}' for zh, s, _ in SIDES for part, bone in SEGMENTS}
PARTS = (TORSO, HEAD, *LIMBS)
CHAINS = [(f'{zh}{a}', f'{zh}{b}', f'{ik}.{s}') for zh, s, _ in SIDES for a, b, ik in REACHES]
# the part each part hangs on: the head and the upper pieces on the torso, the lower pieces on their upper one
PARENT = {HEAD: TORSO, **{upper: TORSO for upper, _, _ in CHAINS}, **{lower: upper for upper, lower, _ in CHAINS}}
LOWER_OF = {upper: lower for upper, lower, _ in CHAINS}  # the part that hangs on an upper piece of a limb
BONE_OF = {TORSO: 'pelvis', HEAD: 'head', **LIMBS}  # the bone of the standard rig that carries a part
# the bone each bone of the standard rig hangs on ('master' for those not named)
BONE_PARENT = {
    'chest': 'pelvis',
    'head': 'chest',
    **{LIMBS[upper]: 'chest' if upper.endswith('臂') else 'pelvis' for upper, _, _ in CHAINS},
    **{LIMBS[lower]: LIMBS[upper] for upper, lower, _ in CHAINS},
}
BONES = ('pelvis', 'chest', 'head', *LIMBS.values(), 'master', 'hand_ik.L', 'hand_ik.R', 'foot_ik.L', 'foot_ik.R')
KEYED = ('pelvis', 'head', *LIMBS.values())
ENGLISH = {
    'torso': TORSO,
    'head': HEAD,
    **{f'{en}_{bone}': f'{zh}{part}' for zh, _, en in SIDES for part, bone in SEGMENTS},
}
NAME = re.compile(r'^人物_[A-Z]+$')
COPY = re.compile(r'\.\d{3,}$')  # what Blender adds to the name of a copy: '.001'
REFINE = 3  # how many times poses are added where the copy is still off; the limit KEEP does not change


def is_leg(part):
    return part.endswith(('大腿', '小腿'))


def limb_of_side(side, bone):
    """The part name of a piece of a limb: ('L', 'thigh') -> '左大腿'"""
    zh = next(z for z, s, _ in SIDES if s == side)
    return zh + next(p for p, b in SEGMENTS if b == bone)


def rig_of(root):
    """The armature of a person's root object, or None"""
    return next((o for o in root.children_recursive if o.type == 'ARMATURE'), None) if root else None


def root_of(o, names=None):
    """The person (root object) an object belongs to, or None. names: the people's root names; model.now's when not given"""
    if names is None:
        from . import model

        names = {p.object for p in model.now.people}
    while o is not None:
        if o.name in names:
            return o
        o = o.parent
    return None


@dataclass
class Found:
    kind: str  # standard, skinned, parts, unknown
    name: str  # the object that stands for the person, or the common beginning of the parts' names
    root: object = None
    rig: object = None
    bones: dict = field(default_factory=dict)  # part -> (first bone, last bone)
    parts: dict = field(default_factory=dict)  # part -> object, for loose parts
    meshes: list = field(default_factory=list)
    objects: list = field(default_factory=list)  # everything that belongs to the person


def scenedoc(bundle=None):
    """Studio's own list of names (bodies.py). `bundle` is only kept so that the callers stay as they were"""
    from . import bodies

    return bodies


# ---------- Find ----------


def _top(o):
    while o.parent:
        o = o.parent
    return o


def _bound(rig, meshes):
    return [m for m in meshes if any(x.type == 'ARMATURE' and x.object == rig for x in m.modifiers)] + [
        m for m in meshes if m.parent == rig and m.parent_type == 'BONE'
    ]


def _bones(doc, rig):
    names = [b.name for b in rig.pose.bones]
    fake = {'objects': {rig.name: {'pose': {'bones': [{'name': n} for n in names]}}}, 'armatures': {}}
    try:
        got = dict(doc.resolve_bones(fake, rig.name))
    except (KeyError, TypeError, AttributeError):
        got = {}
    if TORSO not in got and 'DEF-spine' in names:
        got[TORSO] = ('DEF-spine', 'DEF-spine')  # the rigid copy in generated files has one bone for the whole torso
    return got


def _part(doc, name):
    """(beginning of the name, part) of a loose part, else None. A copy made in Blender ('..._躯干.001') is a part too; the ending
    goes on its beginning ('..._.001'), so that a copied person is a person of its own"""
    copy = COPY.search(name)
    if copy:
        found = _part(doc, name[: copy.start()])
        return (found[0] + copy.group(), found[1]) if found else None
    for english, part in ENGLISH.items():
        if name.endswith(('_' + english, '__' + english)):
            head = name[: -len(english)]
            if english in ('upper_arm', 'forearm') or not head.endswith(('left_', 'right_')):
                return head, part
    part = doc.part_of(name)
    if not part:
        return None
    alias = next(a for a in doc.PART_ALIASES[part] if doc._ends_with(name, a))
    return name[: -len(alias)], part


def find(doc, scene):
    """Every person in the scene"""
    found, used = [], set()
    meshes = [o for o in scene.objects if o.type == 'MESH']
    trees = {}
    for rig in (o for o in scene.objects if o.type == 'ARMATURE'):
        trees.setdefault(_top(rig), []).append(rig)
    for top, rigs in trees.items():
        best = max(rigs, key=lambda r: (bool(_bound(r, meshes)), len(_bones(doc, r)), -len(r.pose.bones)))
        bones = _bones(doc, best)
        if len(bones) < 6:
            continue  # a door or a prop, not a person
        family = [top, *top.children_recursive]
        if all(b in best.pose.bones for b in BONES) and NAME.match(top.name):
            kind = 'standard'
        else:
            kind = 'skinned' if set(bones) == set(PARTS) and _bound(best, meshes) else 'unknown'
        found.append(Found(kind, top.name, top, best, bones, {}, _bound(best, meshes), family))
        used |= set(family)
    groups = {}
    for o in meshes:
        if o in used:
            continue
        named = _part(doc, o.name)
        if named:
            groups.setdefault((named[0], _top(o) if o.parent else None), {}).setdefault(named[1], o)
    for (prefix, top), parts in groups.items():
        if TORSO not in parts or len(parts) < 6:
            continue
        # a part's own marks are named after it; anything else that hangs on it is held, not body (see holds)
        family = list(
            dict.fromkeys(
                x for o in parts.values() for x in (o, *(c for c in o.children_recursive if c.name.startswith(o.name)))
            )
        )
        root = top if top is not None and NAME.match(top.name) else None
        copy = COPY.search(prefix)
        base, copy = (prefix[: copy.start()], copy.group()) if copy else (prefix, '')
        found.append(
            Found(
                'parts' if set(parts) == set(PARTS) else 'unknown',
                (base.strip('_') or 'person') + copy,
                root,
                None,
                {},
                parts,
                [o for o in family if o.type == 'MESH'],
                ([root] if root else []) + family,
            )
        )
    return sorted(found, key=lambda f: f.name)


# ---------- Measure ----------


def _frame(along, forward):
    """Rotation whose y runs along a body part and whose z points to the person's front (never NaN: geometry.frame)"""
    return geometry.frame(along, forward)


def _unscaled(m):
    loc, rot, _ = m.decompose()
    return Matrix.LocRotScale(loc, rot, None)


class Measure:
    """Where every part of a person is on every frame, as (head, tail, rotation) in the world"""

    def __init__(self, person):
        self.person = person
        self.frames, self.heads, self.tails, self.turns, self.low = [], [], [], [], []
        self.ends = None
        self.broken = (
            False  # the body has no shape to copy on some frame (folded flat, parts on one point): it stays as it is
        )

    def _matrices(self, depsgraph):
        p = self.person
        if p.kind == 'parts':
            return {part: o.evaluated_get(depsgraph).matrix_world.copy() for part, o in p.parts.items()}
        rig = p.rig.evaluated_get(depsgraph)
        return {part: rig.matrix_world @ rig.pose.bones[a].matrix for part, (a, _) in p.bones.items()}

    def _setup(self, depsgraph, m):
        """The two ends and the front of every part in its own coordinates, from the first frame; and the body's shapes"""
        p, world = self.person, {}
        if p.kind == 'parts':
            far = {}
            for part, o in p.parts.items():
                corners = [Vector(c) for c in o.bound_box]
                low, high = (Vector([f(c[i] for c in corners) for i in range(3)]) for f in (min, max))
                size, mid = [(high[i] - low[i]) * o.matrix_world.to_scale()[i] for i in range(3)], (low + high) / 2
                axis = 2 if part == HEAD else size.index(max(size))
                a, b = mid.copy(), mid.copy()
                a[axis], b[axis] = low[axis], high[axis]
                far[part] = (m[part] @ a, m[part] @ b)
            middle = {k: (a + b) / 2 for k, (a, b) in far.items()}
            for part, (a, b) in far.items():
                if part == TORSO:
                    first = (a - middle[HEAD]).length > (b - middle[HEAD]).length
                elif part in LOWER_OF:  # the end away from the next part
                    first = (a - middle[LOWER_OF[part]]).length > (b - middle[LOWER_OF[part]]).length
                else:
                    first = (a - middle[PARENT[part]]).length < (b - middle[PARENT[part]]).length
                world[part] = (a, b) if first else (b, a)
            for upper, lower, _ in CHAINS:  # two parts meet in the middle of their overlap
                joint = (world[upper][1] + world[lower][0]) / 2
                world[upper], world[lower] = (world[upper][0], joint), (joint, world[lower][1])
        else:
            rig = p.rig.evaluated_get(depsgraph)
            for part, (a, b) in p.bones.items():
                world[part] = (rig.matrix_world @ rig.pose.bones[a].head, rig.matrix_world @ rig.pose.bones[b].tail)
            for upper, lower, _ in CHAINS:  # a limb bone may end short of the next one
                world[upper] = (world[upper][0], world[lower][0])
        world[TORSO] = (world[TORSO][0], world[HEAD][0])
        up = world[TORSO][1] - world[TORSO][0]
        side = (world['左大腿'][0] - world['右大腿'][0]) + (world['左大臂'][0] - world['右大臂'][0])
        front = side.cross(up.normalized()) if up.length > 1e-6 else Vector()
        if (
            up.length <= 1e-6
            or front.length <= 1e-6
            or not all(math.isfinite(x) for a, b in world.values() for x in (*a, *b))
        ):
            self._broken()  # no up or no front to measure the body by: nothing would be right
            return
        up, front = up.normalized(), front.normalized()
        marker = next((o for o in p.meshes if '朝向' in o.name and o.parent == p.parts.get(TORSO)), None)
        self.swap = False
        if marker:
            to = (
                sum((marker.evaluated_get(depsgraph).matrix_world @ v.co for v in marker.data.vertices), Vector())
                / max(1, len(marker.data.vertices))
                - (world[TORSO][0] + world[TORSO][1]) / 2
            )
            if to.dot(front) < 0:  # the sides are named as the viewer sees them
                self.swap, front = True, -front
        self.ends = {}
        for part, (a, b) in world.items():
            along = (b - a).normalized()
            ahead = front if abs(along.dot(front)) < 0.85 else (up if along.dot(front) > 0 else -up)
            inverse = geometry.inverse(_unscaled(m[part]))
            self.ends[part] = (inverse @ a, inverse @ b, inverse.to_3x3() @ _frame(along, ahead))
        self._shapes(depsgraph, m)

    def _broken(self):
        self.broken, self.ends, self.swap = True, {}, False
        self.shapes = {part: [] for part in PARTS}

    def _shapes(self, depsgraph, m):
        """The body cut into its parts: {part: [(points, faces, materials, face materials, face smooth)]}, points in the part's own (head, rotation) frame"""
        p = self.person
        self.shapes = {part: [] for part in PARTS}
        owner = {}
        for part, o in p.parts.items():
            for x in (o, *(c for c in o.children_recursive if c in p.objects)):
                owner.setdefault(x, part)
        for o in p.meshes:
            if o.hide_render:
                continue
            e = o.evaluated_get(depsgraph)
            mesh = e.to_mesh()
            points = [e.matrix_world @ v.co for v in mesh.vertices]
            if p.kind == 'parts':
                of = [owner[o]] * len(points)
            else:
                of = self._weights(o, mesh, m)
            # a mirrored object (a negative scale) turns its faces inside out in the world: they are turned back
            turn = (lambda f: f[::-1]) if e.matrix_world.to_3x3().determinant() < 0 else (lambda f: f)
            faces = {}
            for f in mesh.polygons:
                votes = [of[i] for i in f.vertices]
                faces.setdefault(max(set(votes), key=votes.count), []).append(
                    (turn(list(f.vertices)), f.material_index, f.use_smooth)
                )
            for part, mine in faces.items():
                used = sorted({i for f, *_ in mine for i in f})
                new = {i: k for k, i in enumerate(used)}
                a, _, turned = self.ends[part]
                to = geometry.inverse(_unscaled(m[part]) @ Matrix.LocRotScale(a, turned.to_quaternion(), None))
                self.shapes[part].append(
                    (
                        [to @ points[i] for i in used],
                        [[new[i] for i in f] for f, *_ in mine],
                        [s.material for s in o.material_slots],
                        [k for _, k, _ in mine],
                        [x for *_, x in mine],
                    )
                )
            e.to_mesh_clear()

    def _weights(self, o, mesh, m):
        """The part each point of a skinned body moves with. mesh: the evaluated mesh the points come from. With Subdivision or Mirror it
        has other points than the object's own mesh: then its own weights are read (Blender carries them through those modifiers)"""
        count = len(mesh.vertices)
        rig, p = self.person.rig, self.person
        bone_part = {}
        for part, (a, b) in p.bones.items():
            bone_part[a] = bone_part[b] = part
        for bone in rig.data.bones:  # fingers and toes go with the limb they hang on
            at = bone
            while at and at.name not in bone_part:
                at = at.parent
            if at:
                bone_part[bone.name] = bone_part[at.name]
        if o.parent_type == 'BONE' and o.parent == rig:
            return [bone_part.get(o.parent_bone, TORSO)] * count
        groups = {g.index: bone_part.get(g.name) for g in o.vertex_groups if g.name in rig.data.bones}
        source = o.data.vertices if len(o.data.vertices) == count else mesh.vertices
        of, weighed = [], False
        for v in source:
            sums = {}
            for g in v.groups:
                if groups.get(g.group):
                    sums[groups[g.group]] = sums.get(groups[g.group], 0) + g.weight
            weighed = weighed or bool(sums)
            of.append(max(sums, key=sums.get) if sums else TORSO)
        if len(of) != count or (source is mesh.vertices and not weighed and groups):
            print(f'Studio: the weights of {o.name} do not fit its {count} points; all of it goes with the torso')
            return [TORSO] * count
        return of

    def take(self, frame, depsgraph):
        """Read one frame; the scene stands on it"""
        m = self._matrices(depsgraph)
        if self.ends is None:
            self._setup(depsgraph, m)
        heads, tails, turns = {}, {}, {}
        for part, (a, b, turn) in self.ends.items():
            at = _unscaled(m[part])
            heads[part], tails[part] = at @ a, at @ b
            turns[part] = (at.to_3x3() @ turn).to_quaternion()
            if not all(math.isfinite(x) for x in (*heads[part], *tails[part], *turns[part])):
                self._broken()
        low = geometry.lowest_of([o for o in self.person.meshes if not o.hide_render], depsgraph)
        if math.isinf(
            low
        ):  # none of the bound meshes can be measured (hidden in the render, or not bound): use any mesh of the person
            low = geometry.lowest_of([o for o in self.person.objects if o.type == 'MESH'], depsgraph)
        if math.isinf(low):
            low = None  # still nothing: the lowest point is not compared, the joints still are
        self.frames.append(frame)
        self.heads.append(heads)
        self.tails.append(tails)
        self.turns.append(turns)
        self.low.append(low)

    def finish(self):
        """Put left and right the right way round, when the file names them as the viewer sees them"""
        if not self.swap:
            return

        def other(part):
            return {'左': '右', '右': '左'}.get(part[0], part[0]) + part[1:]

        for rows in (self.heads, self.tails, self.turns):
            rows[:] = [{other(k): v for k, v in row.items()} for row in rows]
        self.shapes = {other(k): v for k, v in self.shapes.items()}
        self.swap = False


def lowest(o, depsgraph):
    return geometry.lowest_z(o, depsgraph)


# ---------- Rebuild ----------


def free_name(scene, avoid=()):
    """人物_A, 人物_B, ... whichever is not taken (nor kept for another person)"""
    n = 0
    while True:
        k, letters = n, ''
        while True:
            letters = chr(65 + k % 26) + letters
            k = k // 26 - 1
            if k < 0:
                break
        if f'人物_{letters}' not in bpy.data.objects and f'人物_{letters}' not in avoid:
            return f'人物_{letters}'
        n += 1


def _middle(vectors):
    return Vector(np.median(np.array([tuple(v) for v in vectors]), axis=0))


def build(measure, scene, name):
    """The standard rig with this person's measures, shapes and movement. Returns (root, rig, [meshes], poses)"""
    f, n = measure, len(measure.frames)
    length = {
        part: float(np.median([(f.tails[i][part] - f.heads[i][part]).length for i in range(n)])) for part in PARTS
    }
    # where the limbs and the head begin, seen from the hips: x to the person's left is the side the rig calls L
    offset = {
        part: _middle([f.turns[i][TORSO].inverted() @ (f.heads[i][part] - f.heads[i][TORSO]) for i in range(n)])
        for part in PARTS
        if not part.endswith(('小臂', '小腿'))
    }
    up, front, down = Vector((0, 0, 1)), Vector((0, -1, 0)), Vector((0, 0, -1))
    torso = _frame(up, front)
    bend = 0.035  # elbows and knees a little bent, so that they know which way to fold
    leg = max(length[s + '大腿'] + length[s + '小腿'] for s in '左右')
    sole = max([0, *(p.y - length[s + '小腿'] for s in '左右' for points, *_ in f.shapes[s + '小腿'] for p in points)])
    hips = Vector((0, 0, leg + sole - min(offset['左大腿'].y, offset['右大腿'].y)))
    rest = {TORSO: (hips, up, front), HEAD: (hips + torso @ offset[HEAD], up, front)}
    for upper, lower, _ in CHAINS:
        lean = front * (bend if upper.endswith('腿') else -bend)
        a = hips + torso @ offset[upper]
        d1, d2 = (down + lean).normalized(), (down - lean).normalized()
        rest[upper], rest[lower] = (a, d1, front), (a + d1 * length[upper], d2, front)
    ends = {part: (a, a + d * length[part]) for part, (a, d, _) in rest.items()}

    root = bpy.data.objects.new(name, None)
    root.empty_display_size = 0.2
    arm = bpy.data.armatures.new(name + '_骨架')
    rig = bpy.data.objects.new(name + '_骨架', arm)
    rig.parent = root
    made = [root, rig]
    for o in made:
        scene.collection.objects.link(o)
    layer = bpy.context.view_layer
    for o in layer.objects:
        o.select_set(False)
    layer.objects.active = rig
    with bpy.context.temp_override(
        active_object=rig, object=rig, selected_objects=[rig], selected_editable_objects=[rig]
    ):
        bpy.ops.object.mode_set(mode='EDIT')
        waist = ends[TORSO][0].lerp(ends[TORSO][1], 0.3)
        spans = {
            'pelvis': (ends[TORSO][0], waist),
            'chest': (waist, ends[TORSO][1]),
            'head': ends[HEAD],
            **{bone: ends[part] for part, bone in LIMBS.items()},
            'master': (Vector(), front * 0.3),
            **{ik: (ends[lower][1], ends[lower][1] + front * 0.1) for _, lower, ik in CHAINS},
        }
        for bone, (a, b) in spans.items():
            e = arm.edit_bones.new(bone)
            e.head, e.tail, e.use_deform = a, b, bone in KEYED or bone == 'chest'
            e.align_roll(front if bone in KEYED or bone == 'chest' else up)
        for bone in spans:
            if bone != 'master':
                arm.edit_bones[bone].parent = arm.edit_bones[BONE_PARENT.get(bone, 'master')]
        bpy.ops.object.mode_set(mode='OBJECT')
    for _, lower, ik in CHAINS:
        c = rig.pose.bones[LIMBS[lower]].constraints.new('IK')
        c.target, c.subtarget, c.chain_count = rig, ik, 2
    root.location = Vector((f.heads[0][TORSO].x, f.heads[0][TORSO].y, f.low[0] if f.low[0] is not None else 0.0))
    meshes = _body(f, scene, name, rig, root, rest, ends, length)
    poses = _move(f, rig, root, rest, offset)
    return root, rig, meshes, poses


def _body(f, scene, name, rig, root, rest, ends, length):
    made = []
    for part in PARTS:
        points, faces, materials, slots, smooth = [], [], [], [], []
        for pts, fcs, mats, which, soft in f.shapes[part]:
            start, at = len(points), []
            for m in mats:
                if m not in materials:
                    materials.append(m)
                at.append(materials.index(m))
            points += pts
            faces += [[i + start for i in x] for x in fcs]
            smooth += soft
            slots += [at[k] if k < len(at) else 0 for k in which]
        if not points:
            continue
        a, along, ahead = rest[part]
        place = Matrix.LocRotScale(a, _frame(along, ahead).to_quaternion(), None)
        mesh = bpy.data.meshes.new(f'{name}_{part}')
        mesh.from_pydata([place @ p for p in points], [], faces)
        for m in materials:
            mesh.materials.append(m)
        mesh.polygons.foreach_set('material_index', slots)
        mesh.polygons.foreach_set('use_smooth', smooth)
        o = bpy.data.objects.new(f'{name}_{part}', mesh)
        o.parent = root
        scene.collection.objects.link(o)
        if part == TORSO:
            # the waist bends softly: hips below, chest above
            low, high = o.vertex_groups.new(name='pelvis'), o.vertex_groups.new(name='chest')
            for i, p in enumerate(points):
                w = min(1, max(0, (p.y / length[TORSO] - 0.2) / 0.2))
                if w < 1:
                    low.add([i], 1 - w, 'REPLACE')
                if w > 0:
                    high.add([i], w, 'REPLACE')
        else:
            o.vertex_groups.new(name='head' if part == HEAD else LIMBS[part]).add(range(len(points)), 1, 'REPLACE')
        mod = o.modifiers.new('rig', 'ARMATURE')
        mod.object = rig
        made.append(o)
    return made


def _move(f, rig, root, rest, offset):
    """Copy the movement: what each control holds on every frame, then keys only on the poses that are needed"""
    neck = offset[HEAD]
    n = len(f.frames)
    inverse = root.matrix_basis.inverted()
    turn = inverse.to_quaternion()
    rest_turn = {part: _frame(along, ahead).to_quaternion() for part, (_, along, ahead) in rest.items()}
    local = {b.name: b.matrix_local.copy() for b in rig.data.bones}
    # world turn of a part -> turn of its bone in the rig's space
    bone_turn = {part: [turn @ f.turns[i][part] @ rest_turn[part].inverted() for i in range(n)] for part in PARTS}
    values = {}
    for part in PARTS:
        bone, parent = BONE_OF[part], PARENT.get(part)
        r = local[bone].to_quaternion()
        rows, last = [], None
        for i in range(n):
            q = bone_turn[part][i] if parent is None else bone_turn[parent][i].inverted() @ bone_turn[part][i]
            q = r.inverted() @ q @ r
            if last is not None and q.dot(last) < 0:
                q = -q
            rows.append(tuple(q))
            last = q
        values[bone, 'rotation_quaternion'] = np.array(rows)

    def to_local(bone, points):
        return np.array([tuple(local[bone].inverted() @ (inverse @ p)) for p in points])

    values['pelvis', 'location'] = to_local('pelvis', [f.heads[i][TORSO] for i in range(n)])
    # a head that turns about its middle, not about the neck, also needs its place
    shift = [f.turns[i][TORSO].inverted() @ (f.heads[i][HEAD] - f.heads[i][TORSO]) - neck for i in range(n)]
    if max(d.length for d in shift) > NEAR / 2:
        to = local['head'].to_quaternion().inverted() @ rest_turn[TORSO]
        values['head', 'location'] = np.array([tuple(to @ d) for d in shift])
    # a shoulder that moves on the chest (a shrug, a reach) needs its place too, as the head does
    shrug = {}
    for s in '左右':
        part = s + '大臂'
        d = [f.turns[i][TORSO].inverted() @ (f.heads[i][part] - f.heads[i][TORSO]) - offset[part] for i in range(n)]
        if max(x.length for x in d) > NEAR / 2:
            shrug[part] = d
            to = local[LIMBS[part]].to_quaternion().inverted() @ rest_turn[TORSO]
            values[LIMBS[part], 'location'] = np.array([tuple(to @ x) for x in d])
    # hands and feet aim at where the new rig's own limb ends, so that its fixed lengths never pull a limb straight
    tips = _tips(f, rest, inverse, bone_turn, n, shrug)
    for _, lower, ik in CHAINS:
        values[ik, 'location'] = np.array([tuple(local[ik].inverted() @ p) for p in tips[lower][0]])
    poses = Poses(rig, f.frames, values)
    poses.add(_choose(values))
    return poses


class Poses:
    """The saved poses of a copy; more can be added where it strays from the original"""

    def __init__(self, rig, frames, values):
        self.rig, self.frames, self.values, self.saved = rig, frames, values, set()

    def add(self, rows):
        for (bone, path), all_rows in self.values.items():
            pb = self.rig.pose.bones[bone]
            for k in set(rows) - self.saved:
                setattr(pb, path, all_rows[k])
                pb.keyframe_insert(path, frame=self.frames[k], group=bone)
        self.saved |= set(rows)
        for curve in curves(self.rig):
            for k in curve.keyframe_points:
                k.interpolation = 'LINEAR'
            curve.update()


def _tips(f, rest, inverse, bone_turn, n, shrug=None):
    """{part: ([tail on each frame], )} of the new rig, in its own space"""
    out = {}
    hips = rest[TORSO][0]
    torso = _frame(rest[TORSO][1], rest[TORSO][2])
    for upper, lower, _ in CHAINS:
        rows = []
        moved = (shrug or {}).get(upper)
        for i in range(n):
            base = inverse @ f.heads[i][TORSO]
            a = base + bone_turn[TORSO][i] @ (rest[upper][0] - hips + (torso @ moved[i] if moved else Vector()))
            b = a + bone_turn[upper][i] @ (rest[lower][0] - rest[upper][0])
            size = (f.tails[i][lower] - f.heads[i][lower]).length
            rows.append(b + bone_turn[lower][i] @ (rest[lower][1] * size))
        out[lower] = (rows,)
    return out


def _choose(values):
    """The fewest poses with straight movement between them that stay near the original"""
    keys = sorted({0, len(values['pelvis', 'location']) - 1})
    # How far a change moves the body. The turns of arms and legs only tell elbows and knees which way to fold: the hands and feet lead
    place = {'pelvis': 1, 'foot_ik.L': 1, 'foot_ik.R': 1, 'head': 0.6}
    reach = {
        (b, p): place.get(b, 0.5) if p == 'location' else {'pelvis': 0.5, 'head': 0.25}.get(b, 0.12) for b, p in values
    }
    while True:
        worst = []
        for a, b in zip(keys, keys[1:]):
            if b - a < 2:
                continue
            t = (np.arange(a + 1, b) - a)[:, None] / (b - a)
            off = np.zeros(b - a - 1)
            for key, rows in values.items():
                between = rows[a] * (1 - t) + rows[b] * t
                if key[1] == 'rotation_quaternion':
                    # halfway between a turn and its opposite the straight line passes through nothing: that gap counts as the largest
                    between /= np.maximum(np.linalg.norm(between, axis=1, keepdims=True), 1e-12)
                    gap = 2 * np.arccos(np.clip(np.abs(np.sum(between * rows[a + 1 : b], axis=1)), 0, 1)) * reach[key]
                else:
                    gap = np.linalg.norm(between - rows[a + 1 : b], axis=1)
                off = np.maximum(off, gap)
            if off.max() > NEAR:
                worst.append(a + 1 + int(off.argmax()))
        if not worst:
            return keys
        keys = sorted({*keys, *worst})


def curves(o):
    """The curves that move o; others in a shared action are not its own"""
    ad = o.animation_data
    action = ad.action if ad else None
    return (
        [
            c
            for layer in action.layers
            for strip in layer.strips
            for bag in getattr(strip, 'channelbags', ())
            if bag.slot_handle == ad.action_slot_handle
            for c in bag.fcurves
        ]
        if action
        else []
    )


def difference(measure, i, rig, meshes, depsgraph):
    """(furthest joint, difference of the lowest point) in metres between the copy and the original on a frame"""
    r = rig.evaluated_get(depsgraph)

    def at(bone, end):
        return r.matrix_world @ getattr(r.pose.bones[bone], end)

    pairs = [
        (at('pelvis', 'head'), measure.heads[i][TORSO]),
        (at('head', 'head'), measure.heads[i][HEAD]),
        (at('head', 'tail'), measure.tails[i][HEAD]),
    ]
    for part, bone in LIMBS.items():
        pairs += [(at(bone, 'head'), measure.heads[i][part]), (at(bone, 'tail'), measure.tails[i][part])]
    if (
        measure.low[i] is None or not meshes
    ):  # no lowest point to compare (not measured, or no body): only the joints are compared
        return max((a - b).length for a, b in pairs), 0.0
    return max((a - b).length for a, b in pairs), abs(geometry.lowest_of(meshes, depsgraph) - measure.low[i])


def holds(person, scene):
    """Something that is no part of the body hangs on this person, or follows them: a cup in the hand, a camera. A rebuild would lose it"""
    mine = set(person.objects)
    if person.kind == 'skinned' and any(o.type not in ('EMPTY', 'ARMATURE') and o not in person.meshes for o in mine):
        return True
    return any(
        o not in mine and (o.parent in mine or any(getattr(c, 'target', None) in mine for c in o.constraints))
        for o in scene.objects
    )


def remove(objects):
    """Take objects out of the working copy; start.blend still holds them. Their own meshes, armatures and actions go too when nothing
    else uses them; other data of the file stays (a preview's copy of an action is not theirs)"""
    own = []
    for o in objects:
        ad = o.animation_data
        own += [x for x in (o.data, ad.action if ad else None) if x is not None]
        bpy.data.objects.remove(o, do_unlink=True)
    _drop_unused(own)


def _drop_unused(blocks):
    """Remove the meshes, armatures and actions among blocks that nothing uses any more"""
    for block in dict.fromkeys(blocks):
        try:
            if block.users:
                continue
        except ReferenceError:  # already gone
            continue
        if isinstance(block, bpy.types.Mesh):
            bpy.data.meshes.remove(block)
        elif isinstance(block, bpy.types.Armature):
            bpy.data.armatures.remove(block)
        elif isinstance(block, bpy.types.Action):
            bpy.data.actions.remove(block)


def keep_original(person, scene):
    """A person that stays as it is gets a root and part names the checker knows; nothing moves. Returns the root's name"""
    if NAME.match(person.name):
        return person.name
    tops = list(dict.fromkeys(_top(o) for o in person.objects))
    mine = {*person.objects, *tops}
    if any(
        o not in mine and o.parent in tops and o.parent not in person.objects
        for top in tops
        for o in top.children_recursive
    ):
        return person.name  # it hangs under something that also holds other things
    name = free_name(scene)
    if len(tops) == 1 and tops[0].type == 'EMPTY':
        tops[0].name = name
    else:
        root = bpy.data.objects.new(name, None)  # it stands at zero, so no part moves
        scene.collection.objects.link(root)
        for o in tops:
            o.parent = root
    for part, o in person.parts.items():
        o.name = f'{name}_{part}'
    return name


def _undo(kinds, there, renamed):
    """Remove what was made since `there` was taken, and give renamed objects their names back"""
    try:
        if bpy.context.object and bpy.context.object.mode != 'OBJECT':
            bpy.ops.object.mode_set(mode='OBJECT')
    except RuntimeError:
        pass
    for o in [o for o in bpy.data.objects if o not in there[0]]:
        bpy.data.objects.remove(o, do_unlink=True)
    for kind, was in zip(kinds[1:], there[1:]):
        for block in [b for b in kind if b not in was and not b.users]:
            kind.remove(block)
    for o, name in reversed(renamed):
        o.name = name


def prepare_people(doc, scene, only=None):
    """Generator: yields (done, total) while it works; its value is [{'object', 'kind', 'poses', 'off', 'low', 'from'}].
    only: the names of the people to rebuild (the others are left exactly as they are); None: everyone"""
    people = find(doc, scene)
    frames = list(range(scene.frame_start, scene.frame_end + 1))
    todo, answer = [], []
    for p in people:
        if only is not None and p.name not in only:
            answer.append({'object': p.name, 'kind': 'standard' if p.kind == 'standard' else 'kept', 'from': p.name})
        elif p.kind in ('skinned', 'parts') and not holds(p, scene):
            todo.append(p)
        else:
            standard = p.kind == 'standard'
            answer.append(
                {
                    'object': p.name if standard else keep_original(p, scene),
                    'kind': 'standard' if standard else 'kept',
                    'from': p.name,
                }
            )
    if not todo:
        return answer
    total = len(frames) * 2
    measures = [Measure(p) for p in todo]
    for i, frame in enumerate(frames):
        scene.frame_set(frame)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        for m in measures:
            m.take(frame, depsgraph)
        yield i, total
    # a person whose body gives nothing to copy (its meshes hidden, empty or bound to nothing) would come back as bones alone, and the
    # original is removed: such a person stays as it is
    bodiless = {
        id(m) for m in measures if not any(pts for shapes in getattr(m, 'shapes', {}).values() for pts, *_ in shapes)
    }
    if bodiless:
        for m in measures:
            if id(m) in bodiless:
                answer.append({'object': keep_original(m.person, scene), 'kind': 'kept', 'from': m.person.name})
        measures = [m for m in measures if id(m) not in bodiless]
        todo = [m.person for m in measures]
        if not todo:
            scene.frame_set(frames[0])
            return answer
    # a person kept by an earlier version already has its 人物_X name, which its description is linked to: the copy takes that name,
    # and the original steps aside until it is removed. When the work stops half-way (an error, or Cancel), the names come back and the
    # half-made copies go: the file is as it was
    kinds = (bpy.data.objects, bpy.data.meshes, bpy.data.armatures, bpy.data.actions)
    there = [set(kind) for kind in kinds]
    renamed = []
    try:
        wanted = []
        for p in todo:
            if p.root is not None and NAME.match(p.root.name) and p.root.name == p.name:
                for o in {p.root, *p.objects}:
                    if o.name.startswith(p.name):
                        renamed.append((o, o.name))
                        o.name = o.name + ' (original)'
                wanted.append(p.name)
            else:
                wanted.append(None)
        copies = []
        for m, name in zip(measures, wanted):
            m.finish()
            if name is None:
                name = free_name(scene, avoid={n for n in wanted if n})
            copies.append(build(m, scene, name))
        # how far each copy is off on each frame. A pose added later changes only the frames between the poses on either side of it, so
        # only those are measured again
        gaps = [{} for _ in copies]
        dirty = [set(range(len(frames))) for _ in copies]
        for again in range(REFINE):
            for i, frame in enumerate(frames):
                who = [k for k in range(len(copies)) if i in dirty[k]]
                if who:
                    scene.frame_set(frame)
                    depsgraph = bpy.context.evaluated_depsgraph_get()
                    for k in who:
                        _, rig, meshes, _ = copies[k]
                        gaps[k][i] = difference(measures[k], i, rig, meshes, depsgraph)
                yield len(frames) + i, total
            worst = [max(((max(g[i]), frames[i]) for i in range(len(frames))), default=(0, frames[0])) for g in gaps]
            worst = [max((0, frames[0]), w) for w in worst]
            off = [[max([0, *(g[i][n] for i in range(len(frames)))]) for n in (0, 1)] for g in gaps]
            stray = [{i for i in range(len(frames)) if max(g[i]) > NEAR * 1.5} for g in gaps]
            more = [rows - poses.saved for rows, (_, _, _, poses) in zip(stray, copies)]
            if again == REFINE - 1 or not any(more):
                break
            for k, (rows, (_, _, _, poses)) in enumerate(zip(more, copies)):
                keys = sorted(poses.saved)
                dirty[k] = set()
                for row in rows:
                    before = max((x for x in keys if x < row), default=0)
                    after = min((x for x in keys if x > row), default=len(frames) - 1)
                    dirty[k] |= set(range(before + 1, after))
                poses.add(rows)
    except BaseException:
        _undo(kinds, there, renamed)
        scene.frame_set(frames[0])
        raise
    for p, (root, rig, meshes, poses), (far, low), (_, peak) in zip(todo, copies, off, worst):
        # always the copy, so that every person can be posed; one that strays more than KEEP from the original says so
        # ('far' in the state): the original stays in before-preparation.blend
        entry = {
            'from': p.name,
            'peak': peak,
            'off': round(far, 4),
            'low': round(low, 4),
            'poses': len(poses.saved),
            'object': root.name,
            'kind': 'rebuilt',
            'far': max(far, low) > KEEP,
        }
        remove(p.objects)
        answer.append(entry)
    scene.frame_set(frames[0])
    return answer
