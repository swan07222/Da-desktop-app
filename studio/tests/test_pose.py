"""Poses (edges_in_blender.py, group pose): every ready pose is sound and sits at its height; a pose mirrored twice is itself; a saved change
reaches the poses near it less and less, and not across a camera cut."""
import unittest

from test_fixes_edges import edges


class Pose(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.case = edges('pose')

    def test_ready_poses(self):
        c = self.case['ready']
        for name, ok in c['finite'].items():
            self.assertTrue(ok, name)
        hips = c['hips']
        self.assertGreater(hips['stand'], hips['sit'])
        self.assertGreater(hips['sit'], hips['lie'])
        self.assertGreater(hips['kneel'], hips['lie'])

    def test_mirror(self):
        c = self.case['mirror']
        self.assertLess(c['turn'], 1e-3)
        self.assertLess(c['place'], 1e-6)
        self.assertLess(c['swapped'], 1e-6)
        self.assertLess(c['put'], 1e-3)
        self.assertTrue(c['finite'])

    def test_reach(self):
        moved = {int(k): v for k, v in self.case['reach']['moved'].items()}
        self.assertAlmostEqual(moved[0], .1, 4)
        for d in range(1, 7):
            self.assertGreater(moved[d], 0)
            self.assertLess(moved[d], moved[d - 1])
            self.assertAlmostEqual(moved[d], moved[-d], 6)
        for d in range(7, 11):
            self.assertLess(moved[d], 1e-6)
            self.assertLess(moved[-d], 1e-6)

    def test_a_cut_stops_the_reach(self):
        moved = {int(k): v for k, v in self.case['reach_cut']['moved'].items()}
        free = {int(k): v for k, v in self.case['reach']['moved'].items()}
        for d in range(-10, 3):
            self.assertAlmostEqual(moved[d], free[d], 6)              # before the cut at +3 as without it
        for d in range(3, 11):
            self.assertLess(moved[d], 1e-6)                           # the new shot from +3 on stays as it was


if __name__ == '__main__':
    unittest.main()
