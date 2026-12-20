"""How Studio recognises a person's body parts, by the names of meshes and bones.

This is Studio's own list. It does not import or read the checker: the checker judges the finished package, Studio finds the people
in the file it is working on. The lists are kept equal to the ones the checker reads on purpose (a person Studio finds should be
a person the checker finds), but changing one does not change the other. The functions keep the shape people.py already used."""

TORSO, HEAD = '躯干', '头'
PARTS = (TORSO, HEAD, '左大臂', '左小臂', '右大臂', '右小臂', '左大腿', '左小腿', '右大腿', '右小腿')

# mesh names: what a part's name ends with (the first that matches counts, so Leg_L_1 comes before Leg_L)
PART_ALIASES = {
    TORSO: ('躯干', 'Body', 'Torso'),
    HEAD: ('头', 'Head'),
    '左大臂': ('左大臂', 'Arm_L_1', 'UpperArm_L'),
    '左小臂': ('左小臂', 'Arm_L_2', 'LowerArm_L', 'Forearm_L'),
    '右大臂': ('右大臂', 'Arm_R_1', 'UpperArm_R'),
    '右小臂': ('右小臂', 'Arm_R_2', 'LowerArm_R', 'Forearm_R'),
    '左大腿': ('左大腿', 'Leg_L_1', 'Thigh_L'),
    '左小腿': ('左小腿', 'Leg_L_2', 'Shin_L', 'Calf_L'),
    '右大腿': ('右大腿', 'Leg_R_1', 'Thigh_R'),
    '右小腿': ('右小腿', 'Leg_R_2', 'Shin_R', 'Calf_R'),
}

# bone names: (first bone, last bone) of a part; a Rigify limb is two deform bones, a simple rig has one
BONES = {
    TORSO: (
        ('DEF-spine', 'DEF-spine.003'),
        ('pelvis', 'chest'),
        ('pelvis', 'torso'),
        ('torso', 'torso'),
        ('spine', 'chest'),
    ),
    HEAD: (('DEF-spine.006', 'DEF-spine.006'), ('head', 'head')),
    '左大臂': (('DEF-upper_arm.L', 'DEF-upper_arm.L.001'), ('upper_arm.L', 'upper_arm.L')),
    '左小臂': (('DEF-forearm.L', 'DEF-forearm.L.001'), ('forearm.L', 'forearm.L')),
    '右大臂': (('DEF-upper_arm.R', 'DEF-upper_arm.R.001'), ('upper_arm.R', 'upper_arm.R')),
    '右小臂': (('DEF-forearm.R', 'DEF-forearm.R.001'), ('forearm.R', 'forearm.R')),
    '左大腿': (('DEF-thigh.L', 'DEF-thigh.L.001'), ('thigh.L', 'thigh.L')),
    '左小腿': (('DEF-shin.L', 'DEF-shin.L.001'), ('shin.L', 'shin.L')),
    '右大腿': (('DEF-thigh.R', 'DEF-thigh.R.001'), ('thigh.R', 'thigh.R')),
    '右小腿': (('DEF-shin.R', 'DEF-shin.R.001'), ('shin.R', 'shin.R')),
}

# tried after BONES: one bone per segment (Rigify ORG chains, rigid copies, other common names)
FALLBACKS = {
    TORSO: (
        ('ORG-spine', 'ORG-spine.003'),
        ('DEF-torso', 'DEF-torso'),
        ('body', 'body'),
        ('Torso', 'Torso'),
        ('骨干', '骨干'),
        ('上半身_整体转动', '上半身_整体转动'),
    ),
    HEAD: (
        ('ORG-spine.006', 'ORG-spine.006'),
        ('DEF-head', 'DEF-head'),
        ('Head', 'Head'),
        ('头', '头'),
        ('头部', '头部'),
    ),
}
for _side, _suffix in (('左', 'L'), ('右', 'R')):
    for _part, _base, _short, _english, _chinese, _fk in (
        ('大臂', 'upper_arm', 'upper', 'Upper arm', '大臂', '上臂'),
        ('小臂', 'forearm', 'fore', 'Forearm', '小臂', '前臂'),
        ('大腿', 'thigh', 'thigh', 'Thigh', '大腿骨', '大腿'),
        ('小腿', 'shin', 'shin', 'Shin', '小腿骨', '小腿'),
    ):
        _names = (
            f'ORG-{_base}.{_suffix}',
            f'DEF-{_base}.{_suffix}',
            f'{_short}.{_suffix}',
            f'{_suffix} {_english}',
            f'{_part}_{_suffix}',
            f'{_chinese}.{_suffix}',
            f'{_fk}_正向_{_side}',
        )
        FALLBACKS[_side + _part] = tuple((n, n) for n in _names)


# Rigs of other tools, tried last and only by Studio (the checker never sees them: such a person is rebuilt on Studio's own rig first).
# Names are compared without case and without a prefix ('mixamorig:', 'Character1_', 'Bip001 '): Mixamo, Unreal and MetaHuman, 3ds Max
# Biped, VRoid and VRM, Daz, and plain Left/Right names. (first bone, last bone) of a part, in that order of preference.
def _sides(*names):
    """L and R versions of names written for the left side"""
    swap = (('left', 'right'), ('_l_', '_r_'), ('_l', '_r'), ('.l', '.r'), (' l ', ' r '), ('l_', 'r_'))
    out = {'L': names, 'R': []}
    for n in names:
        r = n
        for a, b in swap:
            if a in r:
                r = r.replace(a, b, 1)
                break
        else:
            r = 'r' + n[1:] if n.startswith('l') else n
        out['R'].append(r)
    out['R'] = tuple(out['R'])
    return out


_UPPER_ARM = _sides(
    'leftarm',
    'leftupperarm',
    'upperarm_l',
    'upper_arm_l',
    'bip l upperarm',
    'j_bip_l_upperarm',
    'lshldrbend',
    'lshldr',
    'l_upperarm',
    'arm_l',
    'left_arm',
    'upperarm.l',
)
_FOREARM = _sides(
    'leftforearm',
    'leftlowerarm',
    'lowerarm_l',
    'forearm_l',
    'bip l forearm',
    'j_bip_l_lowerarm',
    'lforearmbend',
    'lforearm',
    'l_forearm',
    'elbow_l',
    'left_forearm',
    'lowerarm.l',
)
_THIGH = _sides(
    'leftupleg',
    'leftupperleg',
    'thigh_l',
    'upperleg_l',
    'bip l thigh',
    'j_bip_l_upperleg',
    'lthighbend',
    'lthigh',
    'l_thigh',
    'left_thigh',
    'upperleg.l',
)
_SHIN = _sides(
    'leftleg',
    'leftlowerleg',
    'calf_l',
    'lowerleg_l',
    'shin_l',
    'bip l calf',
    'j_bip_l_lowerleg',
    'lshin',
    'l_calf',
    'knee_l',
    'left_shin',
    'lowerleg.l',
)
OTHER_RIGS = {
    TORSO: tuple(
        (first, last)
        for first in ('hips', 'pelvis', 'hip', 'bip pelvis', 'j_bip_c_hips', 'root_hips')
        for last in (
            'spine2',
            'spine_03',
            'spine3',
            'chest',
            'upperchest',
            'chestupper',
            'bip spine2',
            'j_bip_c_upperchest',
            'j_bip_c_chest',
            'spine1',
            'spine_02',
            'spine02',
            'spine01',
            'chestlower',
            'bip spine1',
            'spine',
            'spine_01',
            'abdomenupper',
            'abdomenlower',
            'bip spine',
            'j_bip_c_spine',
        )
    ),
    HEAD: tuple((n, n) for n in ('head', 'bip head', 'j_bip_c_head', 'head_jnt')),
    **{side + '大臂': tuple((n, n) for n in _UPPER_ARM[s]) for side, s in (('左', 'L'), ('右', 'R'))},
    **{side + '小臂': tuple((n, n) for n in _FOREARM[s]) for side, s in (('左', 'L'), ('右', 'R'))},
    **{side + '大腿': tuple((n, n) for n in _THIGH[s]) for side, s in (('左', 'L'), ('右', 'R'))},
    **{side + '小腿': tuple((n, n) for n in _SHIN[s]) for side, s in (('左', 'L'), ('右', 'R'))},
}


def plain(name):
    """A bone name without its rig's prefix and case: 'mixamorig:LeftArm' -> 'leftarm', 'Bip001 L UpperArm' -> 'bip l upperarm'"""
    import re

    n = name.rsplit(':', 1)[-1].rsplit('|', 1)[-1].strip().lower()
    if re.match(r'^bip0*1[ _]', n):  # 3ds Max Biped: 'Bip001 L UpperArm' or 'Bip001_L_UpperArm'
        n = 'bip ' + n[n.index('1') + 2 :].replace('_', ' ')
    return re.sub(r'^(cc_base_|character\d*_|rig_|def_)', '', n)


# short names that end many other words too (龙头 a tap, Hammerhead, CarBody): they count only after a separator, or as the whole name
SHORT_ALIASES = ('头', 'Head', 'Body')
SEPARATORS = ('_', ' ', '-', '.', ':', '|')


def _ends_with(name, alias):
    if not name.endswith(alias):
        return False
    return alias not in SHORT_ALIASES or len(name) == len(alias) or name[-len(alias) - 1] in SEPARATORS


def part_of(name):
    """The part a mesh name belongs to, or None. A copy made in Blender ('人物_A_头.001') belongs to the same part"""
    import re

    name = re.sub(r'\.\d{3,}$', '', name)
    for part, aliases in PART_ALIASES.items():
        if any(_ends_with(name, a) for a in aliases):
            return part
    return None


def resolve_bones(doc, rig):
    """{part: (first bone, last bone)} for the bones a rig really has. `doc` is {'objects': {rig: {'pose': {'bones': [{'name': ...}]}}}}"""
    names = {
        b.get('name')
        for b in ((doc['objects'].get(rig) or {}).get('pose') or {}).get('bones') or []
        if isinstance(b, dict)
    }
    out = {}
    for part, options in BONES.items():
        for first, last in (*options, *FALLBACKS.get(part, ())):
            if first in names and last in names:
                out[part] = (first, last)
                break
    if len(out) < len(PARTS):  # a rig of another tool: its own names, without prefix and case
        found = {}
        for n in sorted(x for x in names if x):
            found.setdefault(plain(n), n)
        for part, options in OTHER_RIGS.items():
            if part in out:
                continue
            for first, last in options:
                if first in found and last in found:
                    out[part] = (found[first], found[last])
                    break
    return out
