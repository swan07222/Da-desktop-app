"""People of older files on the standard rig, in real Blender. Uses the website's old base model when that project lies beside this one"""

import json
from pathlib import Path
from built_tool import TOOL as BUILT_TOOL
import subprocess
import unittest

from model3d_studio import people_limits
import model3d_studio
from model3d_studio.bundle import Bundle

HERE = Path(__file__).resolve().parent
BUNDLE = Bundle(BUILT_TOOL)
ADDON = (
    Path(model3d_studio.__file__).resolve().parents[1]
)  # Blender runs the add-on these tests import: built, or the source (run.py --source)
OLD = next(
    (
        p / 'website/frontend/public/models/character-base.blend'
        for p in HERE.parents[1:3]
        if (p / 'website/frontend/public/models/character-base.blend').is_file()
    ),
    HERE.parents[1] / 'website/frontend/public/models/character-base.blend',
)


@unittest.skipUnless(OLD.is_file(), 'the old base model is not here')
class People(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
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
                HERE / 'people_in_blender.py',
                '--',
                OLD,
                HERE / 'sample/start.blend',
                BUNDLE.skills,
            ],
            capture_output=True,
            timeout=300,
        )
        said = (done.stdout + done.stderr).decode('utf-8', 'replace')
        assert done.returncode == 0, said[-3000:]
        cls.case = {c['case']: c for c in (json.loads(x[5:]) for x in said.splitlines() if x.startswith('CASE '))}

    def test_old_people_are_rebuilt_close_to_the_original(self):
        c = self.case['old']
        self.assertEqual([m['kind'] for m in c['made']], ['rebuilt', 'rebuilt'])
        for m in c['made']:
            self.assertLessEqual(max(m['off'], m['low']), people_limits.KEEP)
        self.assertEqual((c['kinds'], c['bones'], c['left']), (['standard', 'standard'], [10, 10], []))

    def test_nothing_else_moves(self):
        self.assertLess(self.case['old']['rest_moved'], 1e-5)

    def test_a_second_time_changes_nothing(self):
        self.assertEqual([m['kind'] for m in self.case['twice']['made']], ['standard', 'standard'])

    def test_a_person_holding_something_is_kept_and_named(self):
        c = self.case['cup']
        held = next(m for m in c['made'] if m['from'] == '物理')
        self.assertEqual(held['kind'], 'kept')
        self.assertTrue(held['object'].startswith('人物_') and c['cup'].startswith(held['object']), c)
        self.assertLess(c['moved'], 1e-5)

    def test_half_a_person_is_kept(self):
        self.assertEqual(sorted(m['kind'] for m in self.case['half']['made']), ['kept', 'rebuilt'])

    def test_a_person_without_a_body_is_kept_not_lost(self):
        c = self.case['bodiless']
        self.assertEqual(sorted(m['kind'] for m in c['made']), ['kept', 'rebuilt'])
        kept = next(m for m in c['made'] if m['kind'] == 'kept')
        self.assertIn(kept['object'], c['there'])

    def test_standard_people_are_left_alone(self):
        self.assertEqual([(m['object'], m['kind']) for m in self.case['practice']['made']], [('人物_A', 'standard')])


if __name__ == '__main__':
    unittest.main()
