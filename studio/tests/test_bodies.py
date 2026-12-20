"""Studio's own body names (bodies.py) recognise what the checker's list recognises. The checker is only read here, never at run time."""

from pathlib import Path
from built_tool import TOOL as BUILT_TOOL
import sys
import unittest

from model3d_studio import bodies

HERE = Path(__file__).resolve().parent
VENDOR = BUILT_TOOL / 'app/skills/white-model-script-qc/scripts/vendor'


@unittest.skipUnless(VENDOR.is_dir(), 'the checker is not in the built folder')
class Bodies(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        sys.path.insert(0, str(VENDOR))
        try:
            import importlib

            cls.qc = importlib.import_module('qc.scenedoc')
        finally:
            sys.path.remove(str(VENDOR))

    def test_mesh_names(self):
        self.assertEqual(bodies.PART_ALIASES, dict(self.qc.PART_ALIASES))
        for names in bodies.PART_ALIASES.values():
            for n in names:
                self.assertEqual(bodies.part_of('人物_A_' + n), self.qc.part_of('人物_A_' + n))
        self.assertIsNone(bodies.part_of('chair'))

    def test_bone_names(self):
        every = {n for opts in (*bodies.BONES.values(), *bodies.FALLBACKS.values()) for pair in opts for n in pair}
        for kind in (
            every,
            {
                'pelvis',
                'chest',
                'head',
                'upper_arm.L',
                'forearm.L',
                'thigh.L',
                'shin.L',
                'upper_arm.R',
                'forearm.R',
                'thigh.R',
                'shin.R',
            },
            {'DEF-spine', 'DEF-spine.003', 'DEF-spine.006'},
            set(),
        ):
            doc = {'objects': {'r': {'pose': {'bones': [{'name': n} for n in sorted(kind)]}}}, 'armatures': {}}
            self.assertEqual(bodies.resolve_bones(doc, 'r'), self.qc.resolve_bones(doc, 'r'), sorted(kind)[:3])


class OtherRigs(unittest.TestCase):
    """Rigs of other tools are found by Studio (and rebuilt on its own rig), whatever their prefix and case"""

    RIGS = {
        'Mixamo': (
            'mixamorig:Hips mixamorig:Spine mixamorig:Spine1 mixamorig:Spine2 mixamorig:Head mixamorig:LeftArm mixamorig:LeftForeArm '
            'mixamorig:RightArm mixamorig:RightForeArm mixamorig:LeftUpLeg mixamorig:LeftLeg mixamorig:RightUpLeg mixamorig:RightLeg'
        ),
        'Unreal': 'pelvis spine_01 spine_02 spine_03 head upperarm_l lowerarm_l upperarm_r lowerarm_r thigh_l calf_l thigh_r calf_r',
        'Biped': (
            'Bip001_Pelvis Bip001_Spine Bip001_Spine1 Bip001_Head Bip001_L_UpperArm Bip001_L_Forearm Bip001_R_UpperArm Bip001_R_Forearm '
            'Bip001_L_Thigh Bip001_L_Calf Bip001_R_Thigh Bip001_R_Calf'
        ),
        'VRoid': (
            'J_Bip_C_Hips J_Bip_C_Spine J_Bip_C_Chest J_Bip_C_UpperChest J_Bip_C_Head J_Bip_L_UpperArm J_Bip_L_LowerArm J_Bip_R_UpperArm '
            'J_Bip_R_LowerArm J_Bip_L_UpperLeg J_Bip_L_LowerLeg J_Bip_R_UpperLeg J_Bip_R_LowerLeg'
        ),
        'VRM': 'Hips Spine Chest Head LeftUpperArm LeftLowerArm RightUpperArm RightLowerArm LeftUpperLeg LeftLowerLeg RightUpperLeg RightLowerLeg',
        'Daz': 'hip pelvis abdomenLower chestUpper head lShldrBend lForearmBend rShldrBend rForearmBend lThighBend lShin rThighBend rShin',
        'Character Creator': (
            'CC_Base_Hip CC_Base_Spine01 CC_Base_Spine02 CC_Base_Head CC_Base_L_Upperarm CC_Base_L_Forearm CC_Base_R_Upperarm '
            'CC_Base_R_Forearm CC_Base_L_Thigh CC_Base_L_Calf CC_Base_R_Thigh CC_Base_R_Calf'
        ),
    }

    def test_every_part_found(self):
        for tool, names in self.RIGS.items():
            doc = {'objects': {'r': {'pose': {'bones': [{'name': n} for n in names.split()]}}}}
            got = bodies.resolve_bones(doc, 'r')
            self.assertEqual(set(got), set(bodies.PARTS), tool)
            self.assertNotEqual(got['左大臂'], got['右大臂'], tool)
            for part in ('大臂', '小臂', '大腿', '小腿'):
                left, right = bodies.plain(got['左' + part][0]), bodies.plain(got['右' + part][0])
                self.assertTrue(
                    ('left' in left or 'l' in left.replace('lower', '').replace('leg', '').replace('lv', ''))
                    and left != right,
                    (tool, left, right),
                )

    def test_a_door_is_not_a_person(self):
        doc = {'objects': {'r': {'pose': {'bones': [{'name': n} for n in ('Hinge', 'Handle', 'Root')]}}}}
        self.assertEqual(bodies.resolve_bones(doc, 'r'), {})


if __name__ == '__main__':
    unittest.main()
