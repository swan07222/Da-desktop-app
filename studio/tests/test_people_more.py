"""People as other tools leave them (people_more_in_blender.py): skinned with Subdivision, mirrored parts, copies named .001, a body
folded to a point, a shot of two frames, and a preparation stopped half-way."""

import json
import subprocess
import unittest

from test_fixes import ADDON, BUNDLE, HERE

PARTS = ('躯干', '头', '左大臂', '左小臂', '右大臂', '右小臂', '左大腿', '左小腿', '右大腿', '右小腿')


def blender():
    done = subprocess.run(
        [
            BUNDLE.blender,
            '-b',
            '--factory-startup',
            '--disable-autoexec',
            '--python-exit-code',
            '3',
            '--python-expr',
            f'import sys; sys.path.insert(0, {str(ADDON)!r})',
            '--python',
            HERE / 'people_more_in_blender.py',
        ],
        capture_output=True,
        timeout=900,
    )
    said = done.stdout.decode('utf-8', 'replace') + done.stderr.decode('utf-8', 'replace')
    assert done.returncode == 0, said[-3000:]
    return {c['case']: c for c in (json.loads(x[5:]) for x in said.splitlines() if x.startswith('CASE '))}


class PeopleMore(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.case = blender()

    def test_a_skinned_body_with_subdivision_keeps_its_limbs(self):
        c = self.case['skinned']
        self.assertEqual(c['kinds'], ['skinned'])
        self.assertEqual(c['made'][0]['kind'], 'rebuilt', c)
        self.assertFalse(c['made'][0]['far'], c)
        self.assertEqual(set(c['parts']), set(PARTS), c)  # not the whole body on the torso

    def test_a_mirrored_part_faces_out(self):
        c = self.case['mirrored']
        self.assertEqual(c['made'][0]['kind'], 'rebuilt', c)
        self.assertEqual(set(c['volumes']), set(PARTS))
        for part, v in c['volumes'].items():
            self.assertGreater(v, 0, part)

    def test_a_copy_made_in_blender_is_a_person_of_its_own(self):
        c = self.case['copied']
        self.assertEqual(c['people'], [['Ann', 'parts', 10], ['Ann.001', 'parts', 10]])

    def test_short_names_count_only_after_a_separator(self):
        names = self.case['copied']['names']
        self.assertEqual(names['Ann_头.001'], '头')
        self.assertEqual(names['人物_A_头'], '头')
        self.assertEqual(names['Car_Body'], '躯干')
        self.assertEqual(names['Head'], '头')
        for prop in ('水龙头', 'Hammerhead', 'CarBody'):
            self.assertIsNone(names[prop], prop)

    def test_a_folded_body_stays_as_it_is(self):
        c = self.case['folded']
        self.assertIsNone(c['error'])
        self.assertEqual([m['kind'] for m in c['made']], ['kept'])

    def test_a_shot_of_two_frames(self):
        c = self.case['two_frames']
        self.assertIsNone(c['error'])
        self.assertEqual([m['kind'] for m in c['made']], ['rebuilt'])

    def test_stopped_half_way_leaves_the_file_as_it_was(self):
        c = self.case['stopped']
        self.assertEqual(c['result'], 'stopped')
        self.assertTrue(c['same'], c['objects'])
        self.assertEqual(c['meshes'], 0)
        self.assertEqual(c['armatures'], 0)
        self.assertIn(c['mode'], (None, 'OBJECT'))


if __name__ == '__main__':
    unittest.main()
