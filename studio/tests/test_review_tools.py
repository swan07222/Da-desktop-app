import unittest
from types import SimpleNamespace as Row

from model3d_studio import review_tools as tools


class Review(unittest.TestCase):
    def test_order_bounds_priority_wrap(self):
        cards = [Row(frame=5, frames=[2, 80], level='warn'), Row(frame=2, frames=[-1, 3], level='fail')]
        points = tools.timeline(cards, 1, 10)
        self.assertEqual(points, [(2, 1), (3, 1), (5, 0)])
        self.assertEqual(tools.next_point(points, 5, 1), (2, 1))
        self.assertEqual(tools.next_point(points, 2, -1), (5, 0))
        self.assertIsNone(tools.next_point([], 1, 1))

    def test_review_frames(self):
        self.assertEqual(tools.note_range('Fix frames 4–7', 1, 20), (4, 7))
        self.assertEqual(tools.note_range('第 8 至 10 帧', 1, 20), (8, 10))
        for note in ('12 people', 'frame 21', 'frames 9-1'):
            self.assertIsNone(tools.note_range(note, 1, 20))

    def test_batch_uses_unique_identified_actors(self):
        m = Row(
            people=[Row(object='a'), Row(object='b')],
            cards=[Row(fix='feet_on_floor', who=n) for n in ['a', 'b', 'a', 'c']],
        )
        self.assertEqual(tools.floor_actors(m), ['a', 'b'])

    def test_motion_ranges_break_at_cuts_and_drop_isolated_drift(self):
        runs = tools.MotionRanges()
        for frame in (1, 2, 4, 5, 6):
            runs.observe('slide', 'L', frame, frame)
            if frame == 4:
                runs.boundary()
        runs.observe('sink', 'R', 7, 3)
        runs.boundary()
        self.assertEqual(runs.best, [(6, 5, 6, 'slide', 'L'), (3, 7, 7, 'sink', 'R'), (2, 1, 2, 'slide', 'L')])

    def test_long_scans_bound_the_number_of_ranges(self):
        runs = tools.MotionRanges()
        for f in range(0, 10000, 2):
            runs.observe('sink', 'R', f, f)
        runs.boundary()
        self.assertEqual([v for v, *_ in runs.best], list(range(9998, 9986, -2)))
