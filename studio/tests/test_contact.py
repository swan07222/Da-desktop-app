"""The fixes for clipping, floating and a person in the wrong place (contact_fixes.py), on shots with that very fault: the client's own geometry
module must name the fault before and not after, and no new jump, teleport or limb finding may come with the fix"""

import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from test_fixes import ADDON, BUNDLE, HERE, look

# case -> (shot with the fault, the findings it must give, the findings that must be gone after)
CASES = {
    'clip_person': ('clip', {'penetration'}, {'penetration', 'penetration_implausible'}),
    'clip_thing': ('clip', {'penetration'}, {'penetration', 'penetration_implausible'}),
    'step': ('step', {'floating', 'floating_severe', 'contact'}, {'floating', 'floating_severe'}),
    'air': ('air', {'object_floating'}, {'object_floating'}),
    'place_whole': ('place', set(), set()),
    'place_from': ('place', set(), set()),
}
MOVING = {'person_jump', 'teleport', 'limb_snap', 'limb_turn', 'scale_jump', 'joint_gap'}


def blender(*args):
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
            HERE / 'contact_in_blender.py',
            '--',
            *args,
        ],
        capture_output=True,
        timeout=600,
    )
    said = (done.stdout + done.stderr).decode('utf-8', 'replace')
    assert done.returncode == 0, said[-3000:]
    return {c['case']: c for c in (json.loads(x[5:]) for x in said.splitlines() if x.startswith('CASE '))}


class Contact(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.folder.cleanup)
        folder = Path(cls.folder.name)
        cls.case = blender(BUNDLE.app / 'sample/start.blend', folder)
        cls.before = {name: [c.id for c in look(folder / f'{name}.blend')] for name in {x[0] for x in CASES.values()}}
        cls.after = {
            case: look(
                folder / f"{case.replace('_', '-')}-fixed.blend"
                if case.startswith('clip')
                else folder / f'{case}-fixed.blend'
            )
            for case in cls.case
        }

    def test_every_case_ran(self):
        self.assertEqual(set(self.case), set(CASES))

    def test_the_checker_names_each_fault(self):
        for case, (shot, want, _) in CASES.items():
            with self.subTest(case):
                if want:
                    self.assertTrue(want & set(self.before[shot]), self.before[shot])

    def test_the_fault_is_gone(self):
        for case, (shot, _, gone) in CASES.items():
            with self.subTest(case):
                after = [c for c in self.after[case] if c.id in gone]
                self.assertFalse(after, [c.message for c in after])

    def test_no_jump_teleport_or_limb_finding_comes(self):
        for case, (shot, _, _) in CASES.items():
            with self.subTest(case):
                new = {c.id for c in self.after[case]} - set(self.before[shot])
                self.assertFalse(new & MOVING, [c.message for c in self.after[case] if c.id in new])

    def test_the_clipping_fix_is_measured_and_undone_when_thrown_away(self):
        c = self.case['clip_person']
        self.assertGreater(c['depth'], 10)  # cm, at the worst frame the page shows
        self.assertIn(c['worst'], c['found'])
        self.assertEqual(c['left'], 0)
        self.assertLess(c['dropped'], 1e-5)
        self.assertEqual(self.case['clip_thing']['left'], 0)

    def test_things_and_people_land_where_they_should(self):
        self.assertLess(abs(self.case['air']['bottom']), 0.5)  # cm above the floor
        self.assertLess(abs(self.case['step']['gap']), 2)
        whole, later = self.case['place_whole']['moved'], self.case['place_from']['moved']
        self.assertTrue(all(abs(v - 89.4) < 1 for v in whole.values()), whole)
        self.assertAlmostEqual(later['24'], 67.1, delta=1)
        self.assertAlmostEqual(later['48'], 67.1, delta=1)
        self.assertLess(later['1'], later['12'])  # it comes smoothly before the frame


if __name__ == '__main__':
    unittest.main()
