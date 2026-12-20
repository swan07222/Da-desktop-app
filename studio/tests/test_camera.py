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

    def test_shifted_camera_agrees_with_blender(self):
        self.assertLess(self.case['shifted']['error'], 1e-5)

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

    def test_camera_back_to_the_shot_file(self):
        # T006: the whole camera path was turned 8.8 degrees; it can go back to the shot file's camera, on one frame or on all
        c = self.case['camera_back']
        self.assertLess(c['here'], 1e-4)
        self.assertGreater(c['other'], .1)                # 'this frame' leaves the other frames as they were
        self.assertLess(c['every'], 1e-4)
        self.assertEqual(c['told'], ['camera_back_frame', 'camera_back_done'])
        self.assertEqual(c['left'], 1)                    # the camera read from the file is not left in the scene


if __name__ == '__main__':
    unittest.main()
