"""Every fix at the edges of a shot (edges_in_blender.py): over the whole shot, at its first and last frames, on shots of three and two
frames, and with the playhead outside the shot. A fix either works or says why it cannot; nothing outside the frames it names moves, the
numbers stay numbers, and a fix thrown away leaves the shot as it was."""

import json
import subprocess
import unittest

from test_fixes import ADDON, BUNDLE, HERE

FIXES = ('hold', 'pin', 'smooth_range', 'jitter', 'feet', 'walk')


def edges(group):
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
            HERE / 'edges_in_blender.py',
            '--',
            BUNDLE.app / 'sample/start.blend',
            group,
        ],
        capture_output=True,
        timeout=900,
    )
    said = done.stdout.decode('utf-8', 'replace') + done.stderr.decode('utf-8', 'replace')
    assert done.returncode == 0, said[-3000:]
    return {c['case']: c for c in (json.loads(x[5:]) for x in said.splitlines() if x.startswith('CASE '))}


class Batch(unittest.TestCase):
    def test_both_people_move_and_both_restore(self):
        result = edges('batch')['batch']
        self.assertGreater(min(result['moved']), 0.05)
        self.assertLess(max(result['swapped'] + result['dropped']), 1e-4)


class Edges(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.case = edges('fixes')

    def made(self, name):
        c = self.case[name]
        self.assertNotEqual(c['result'], 'error', c.get('where'))
        if c['result'] == 'ok':
            self.assertTrue(c['finite'], name)
            self.assertLess(c['outside'], 2e-3, name)
            self.assertEqual(c['playhead'], c['here'], name)  # the playhead stays where the tasker left it
        self.assertLess(c['dropped'], 1e-4, name)
        return c

    def test_the_whole_shot(self):
        for name in FIXES:
            with self.subTest(name):
                c = self.made(f'whole_{name}')
                self.assertEqual(c['result'], 'ok', c)
                self.assertGreater(c['changed'], 1e-3)

    def test_walking_until_the_last_frame(self):
        c = self.made('walk_to_end')
        self.assertEqual(c['result'], 'ok', c)
        self.assertEqual(c['frames'][-1], 48)

    def test_a_jump_next_to_the_ends(self):
        for name in ('smooth_start', 'smooth_end'):
            with self.subTest(name):
                self.assertEqual(self.made(name)['result'], 'ok')

    def test_short_shots(self):
        for length in (3, 2):
            for name in (*FIXES, 'smooth'):
                with self.subTest(f'{length} frames: {name}'):
                    c = self.made(f'short{length}_{name}')
                    if c['result'] == 'stuck':
                        self.assertIn(c['why'], ('range_short', 'walk_short', 'nothing_off'))
        # a range of two frames has nothing between them to smooth; a walk needs room for steps
        self.assertEqual(self.case['short2_smooth_range']['why'], 'range_short')
        self.assertEqual(self.case['short3_walk']['why'], 'walk_short')
        for name in ('hold', 'pin', 'feet'):
            self.assertEqual(self.case[f'short2_{name}']['result'], 'ok')

    def test_the_playhead_outside_the_shot(self):
        c = self.made('playhead_outside_hold')
        self.assertEqual(c['result'], 'ok', c)


if __name__ == '__main__':
    unittest.main()
