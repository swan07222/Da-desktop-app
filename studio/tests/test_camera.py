"""The camera tools (edges_in_blender.py, group camera): taking a camera off its parent keeps its movement and the playhead; match finds a
known camera again from the lines and dots it would show; the camera numbers read back what was set and leave the others."""
import unittest

from test_fixes_edges import edges


class Camera(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.case = edges('camera')

    def test_off_a_moving_parent(self):
        c = self.case['free_parented']
        self.assertIsNone(c['parent'])
        self.assertTrue(c['moving'])
        self.assertLess(c['moved'], 1e-4)
        self.assertEqual(c['playhead'], c['want'])

    def test_off_a_still_parent(self):
        c = self.case['free_still']
        self.assertIsNone(c['parent'])
        self.assertFalse(c['moving'])
        self.assertLess(c['moved'], 1e-4)
        self.assertEqual(c['playhead'], c['want'])

    def test_match_finds_the_camera_again(self):
        c = self.case['match']
        self.assertIs(c['said'], True)
        self.assertLess(c['place'], 1e-3)
        self.assertLess(c['turn'], .05)
        self.assertLess(c['lens'], .01)
        self.assertEqual(self.case['match_short']['said'], 'lines_short')

    def test_numbers_round_trip(self):
        c = self.case['numbers']
        for key, off in c['round_trip'].items():
            self.assertLess(off, 1e-3, key)
        for key, off in c['others'].items():
            self.assertLess(off, 1e-3, key)


if __name__ == '__main__':
    unittest.main()
