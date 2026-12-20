"""tmp/studio-status.json, Studio's heartbeat for the desktop app: only the agreed keys, written whole, never a failure, and taken
away on closing only by the Studio that wrote it"""

import json
import os
from pathlib import Path
import re
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

from model3d_studio import fsutil, status


def shown(**changes):
    """A stand-in for model.now with what status.value reads"""
    return SimpleNamespace(**{'step': 1, 'progress': None, 'trouble': None, 'unfit': [], **changes})


class Status(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix='工具 ')
        self.addCleanup(holder.cleanup)
        self.folder = Path(holder.name) / 'tmp'

    def read(self):
        return json.loads((self.folder / status.FILE).read_text('utf-8'))

    def test_only_the_agreed_keys_written_whole(self):
        self.assertTrue(status.write(self.folder, {**status.value(shown(), 'p1_t001-1', '0.8.2'), 'other': 1}))
        data = self.read()
        self.assertEqual(list(data), ['pid', 'at', 'version', 'shot', 'step', 'busy', 'progress', 'error'])
        self.assertEqual(
            (data['pid'], data['version'], data['shot'], data['step']), (os.getpid(), '0.8.2', 'p1_t001-1', 'choose')
        )
        self.assertRegex(data['at'], r'^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$')
        self.assertEqual(list(self.folder.iterdir()), [self.folder / status.FILE])  # no part file left behind
        self.assertFalse((self.folder / status.FILE).read_bytes().startswith(b'\xef\xbb\xbf'))  # UTF-8 without a BOM

    def test_at_is_utc(self):
        self.assertEqual(status.stamp(0), '1970-01-01T00:00:00Z')
        self.assertEqual(status.value(shown(), when=1_800_000_000)['at'], '2027-01-15T08:00:00Z')

    def test_nothing_known_is_null(self):
        data = status.value(SimpleNamespace(), pid=7, when=0)
        self.assertEqual(
            data,
            {
                'pid': 7,
                'at': '1970-01-01T00:00:00Z',
                'version': None,
                'shot': None,
                'step': None,
                'busy': None,
                'progress': None,
                'error': None,
            },
        )

    def test_steps(self):
        for step, name in ((1, 'choose'), (2, 'prepare'), (3, 'work'), (4, 'check'), (9, None), (None, None)):
            self.assertEqual(status.value(shown(step=step))['step'], name)

    def test_a_long_task_and_how_far_it_is(self):
        # a check: the third of five stages (render), 30 of 120 frames done
        data = status.value(
            shown(step=4, progress={'kind': 'check', 'stage': 'render', 'n': 3, 'of': 5, 'done': 30, 'total': 120})
        )
        self.assertEqual((data['busy'], data['progress']), ('check', 0.45))
        data = status.value(shown(progress={'kind': 'open', 'stage': 'files', 'n': 1, 'of': 3, 'done': 0, 'total': 0}))
        self.assertEqual((data['busy'], data['progress']), ('open', 0.0))
        for odd in (
            {'kind': 'fix', 'n': 9, 'of': 1, 'done': 5, 'total': 2},
            {'kind': 'fix', 'n': -3, 'of': 2, 'done': -1, 'total': 4},
        ):
            self.assertTrue(0 <= status.value(shown(progress=odd))['progress'] <= 1)
        self.assertEqual(status.value(shown(progress={'kind': 'fix', 'n': 'x'}))['progress'], None)
        self.assertEqual(status.value(shown())['busy'], None)

    def test_copying_to_a_usb_stick(self):
        data = status.value(shown(), handing=(25, 100))
        self.assertEqual((data['busy'], data['progress']), ('hand_in', 0.25))
        self.assertEqual(status.value(shown(), handing=(0, 0))['progress'], None)

    def test_the_last_error_shown(self):
        data = status.value(
            shown(trouble={'text': ['没有保存成功。', 'The work could not be saved.'], 'details': 'disk full'})
        )
        self.assertEqual(data['error'], {'zh': '没有保存成功。', 'en': 'The work could not be saved.'})
        unfit = [{'text': ['工具文件夹不完整。', 'The tool folder is not complete.'], 'do': ['', ''], 'details': ''}]
        self.assertEqual(status.value(shown(unfit=unfit))['error']['en'], 'The tool folder is not complete.')
        self.assertIsNone(status.value(shown(trouble={'text': None}))['error'])
        self.assertEqual(len(status.value(shown(trouble={'text': ['字' * 900, 'x' * 900]}))['error']['zh']), 300)

    def test_a_failed_write_is_let_go(self):
        blocker = self.folder.parent / 'file'
        blocker.write_text('not a folder', 'utf-8')
        self.assertFalse(status.write(blocker / 'tmp', status.value(shown())))  # its folder cannot be made
        with mock.patch.object(fsutil, 'atomic_write', side_effect=OSError('disk full')):
            self.assertFalse(status.write(self.folder, status.value(shown())))
        with mock.patch.object(fsutil, 'atomic_write', side_effect=RuntimeError('anything')):
            self.assertFalse(status.write(self.folder, status.value(shown())))

    def test_written_again_over_the_last(self):
        status.write(self.folder, status.value(shown(step=1)))
        status.write(self.folder, status.value(shown(step=3)))
        self.assertEqual(self.read()['step'], 'work')
        self.assertEqual(len(list(self.folder.iterdir())), 1)

    def test_removed_only_by_the_studio_that_wrote_it(self):
        status.write(self.folder, status.value(shown(), pid=os.getpid() + 1))  # a Studio started again has written it
        self.assertFalse(status.remove(self.folder))
        self.assertTrue((self.folder / status.FILE).exists())
        status.write(self.folder, status.value(shown()))
        self.assertTrue(status.remove(self.folder))
        self.assertFalse((self.folder / status.FILE).exists())
        self.assertFalse(status.remove(self.folder))  # nothing there: no error
        (self.folder / status.FILE).write_text('{"pid": ', 'utf-8')  # half a file is nobody's
        self.assertTrue(status.remove(self.folder))

    def test_pure_python(self):
        source = Path(status.__file__).read_text('utf-8')
        self.assertIsNone(re.search(r'^\s*(import|from)\s+(bpy|mathutils|gpu|blf)\b', source, re.M))


if __name__ == '__main__':
    unittest.main()
