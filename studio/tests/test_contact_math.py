"""The clipping measures of contact_fixes, worked out for all points at once, give what the ray casts one by one gave before
(contact_math_in_blender.py keeps that old way): which points are inside, how deep, and how far a body must move out."""

import json
import subprocess
import unittest

from test_fixes import ADDON, BUNDLE, HERE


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
            HERE / 'contact_math_in_blender.py',
        ],
        capture_output=True,
        timeout=900,
    )
    said = done.stdout.decode('utf-8', 'replace') + done.stderr.decode('utf-8', 'replace')
    assert done.returncode == 0, said[-3000:]
    return {c['case']: c for c in (json.loads(x[5:]) for x in said.splitlines() if x.startswith('CASE '))}


class ContactMath(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.case = blender()

    def test_the_same_closed_pieces(self):
        c = self.case['pieces']
        self.assertEqual(c['old'], c['new'])
        self.assertEqual(c['new'], 5)  # the plane is open: no inside
        self.assertLess(c['boxes'], 1e-5)

    def test_the_same_points_are_inside(self):
        c = self.case['inside']
        self.assertGreater(c['inside'], 300)
        self.assertLessEqual(
            c['differ'], c['points'] // 2000, c
        )  # at most a point on an edge, where a ray meets two faces

    def test_the_same_depth(self):
        c = self.case['depth']
        self.assertAlmostEqual(c['old'][0], c['new'][0], places=6)
        self.assertEqual(c['old'][1], c['new'][1])

    def test_the_same_way_out(self):
        for n in ('need0', 'need1', 'need2', 'need3', 'need_fine', 'need_ring', 'need_table', 'need_hole'):
            c = self.case[n]
            if n[-1].isdigit():
                self.assertTrue(c['old'], c)  # the heavy cases may need nothing: then both must say so
            self.assertEqual(set(c['old']), set(c['new']), c)
            for k, v in c['old'].items():
                self.assertLess(
                    abs(v - c['new'][k]), 0.004, (n, k, v, c['new'][k])
                )  # within the 5 cm steps halved five times


if __name__ == '__main__':
    unittest.main()
