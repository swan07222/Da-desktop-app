"""Optional synthetic acceptance tests. Run with a developer Python with NumPy installed."""

import unittest
import numpy as np
import pilots


class Pilots(unittest.TestCase):
    def test_track_cut_and_loss(self):
        a = np.random.default_rng(7).normal(size=(48, 48))
        frames = [a, np.roll(a, 3, axis=1), np.zeros_like(a)]
        self.assertEqual(pilots.track(frames, [20, 20])[-1], [1, 23, 20, 1.0])
        self.assertEqual(len(pilots.track(frames, [20, 20], [1])), 1)
        self.assertEqual(pilots.track([frames[2]], [20, 20]), [])

    def test_masks(self):
        ref = np.ones((3, 10, 10), dtype=bool)
        obs = ref.copy()
        obs[1, :, 5:] = False
        values = pilots.silhouettes(ref, obs, ['clear', 'occluded', 'loose'])
        self.assertEqual(values['occluded']['false_alarms'], 1)
        self.assertEqual(values['clear']['false_alarms'], 0)

    def test_pan_and_zoom(self):
        a = np.array([[10, 20], [300, 50], [80, 300], [128, 300]])
        b = 1.2 * a + [10, -25]
        fit = pilots.pan_zoom(a, b)
        self.assertAlmostEqual(fit['scale'], 1.2)
        np.testing.assert_allclose(fit['offset'], [10, -25])
        b[1] += 30
        self.assertIsNone(pilots.pan_zoom(a, b))

    def test_parity_flags_disagreement(self):
        rows = [
            dict(
                package=str(i),
                local_status='passed',
                local_qc='x',
                local_ids='',
                server_status='problems' if i % 2 else 'passed',
                server_qc='x',
                server_ids='foo' if i % 2 else '',
            )
            for i in range(10)
        ]
        result = pilots.parity(rows)
        self.assertTrue(result['enough'])
        self.assertEqual(len(result['investigate']), 5)

    def test_no_training_leakage_or_extra_undos(self):
        rows = [
            dict(shot='a', arm='training'),
            dict(shot='b', arm='baseline', seconds=50, undos=0, quality=4),
            dict(shot='b', arm='suggested', seconds=30, undos=1, quality=4),
        ]
        self.assertTrue(pilots.effort(rows)['stop'])
        rows[0]['shot'] = 'b'
        with self.assertRaises(ValueError):
            pilots.effort(rows)


if __name__ == '__main__':
    unittest.main()
