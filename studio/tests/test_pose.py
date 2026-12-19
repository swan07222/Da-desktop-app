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

    # T006 (Studio 0.8.3): the handles of a rebuilt person
    def test_the_body_turns_in_place(self):
        c = self.case['body_turn']
        self.assertLess(c['hips'], 1e-3)                  # it turned about the far rig origin before: the hips went 0.9 m away
        self.assertAlmostEqual(abs(c['turned']), 30, delta=1)

    def test_the_turn_buttons_turn_the_person_not_the_camera(self):
        c = self.case['turn_button']
        self.assertLess(c['hips'], 1e-3)
        self.assertAlmostEqual(c['turned'], 15, delta=1)
        self.assertLess(c['camera'], 1e-6)

    def test_a_chest_drag_keeps_the_torso_whole(self):
        c = self.case['chest']
        self.assertTrue(c['has_torso'])
        self.assertLess(c['torn'], 1e-3)                  # the box's edges were up to 28% longer or shorter before
        self.assertGreater(c['head'], .05)                # and the upper body did lean

    def test_elbows_and_knees_have_handles(self):
        for bone in ('forearm.L', 'forearm.R', 'shin.L', 'shin.R'):
            with self.subTest(bone):
                c = self.case['bend_' + bone]
                self.assertLess(c['small']['top'], 1e-4)      # the shoulder or hip stays
                self.assertLess(c['far']['top'], 1e-4)
                self.assertLess(c['along']['top'], 1e-4)
                self.assertLess(c['small']['end'], 1e-3)      # a small drag keeps the hand or foot
                self.assertGreater(c['far']['joint'], .05)    # a long one moves the joint, the hand or foot comes along if it must
                self.assertGreater(c['along']['end'], .01)    # Alt: the hand or foot comes along
                self.assertGreater(c['saved'], .05)           # saved on the frame, kept after going to another
                self.assertTrue(c['pose'])


if __name__ == '__main__':
    unittest.main()
