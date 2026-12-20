"""open.json is claimed before it is read; the heartbeat follows the monotonic clock, not the wall clock"""

import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest import mock

from model3d_studio import nowfile


class More(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix='工具 ')
        self.addCleanup(holder.cleanup)
        self.folder = Path(holder.name)

    def test_request_is_taken_once_and_nothing_left(self):
        (self.folder / nowfile.OPEN).write_text(json.dumps({'package': 'p1_t001-1', 'frame': 5}))
        self.assertEqual(nowfile.read_request(self.folder)['package'], 'p1_t001-1')
        self.assertIsNone(nowfile.read_request(self.folder))
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_a_request_written_while_one_is_read_is_kept(self):
        (self.folder / nowfile.OPEN).write_text(json.dumps({'package': 'p1_t001-1'}))
        real = Path.read_text

        def and_a_new_one(path, *args, **kwargs):
            text = real(path, *args, **kwargs)
            if path.name.endswith('.taken'):
                (self.folder / nowfile.OPEN).write_text(json.dumps({'package': 'p2_t001-1'}))
            return text

        with mock.patch.object(Path, 'read_text', and_a_new_one):
            self.assertEqual(nowfile.read_request(self.folder)['package'], 'p1_t001-1')
        self.assertEqual(nowfile.read_request(self.folder)['package'], 'p2_t001-1')

    def test_default_clocks(self):
        now = nowfile.Now(self.folder)
        self.assertIs(now.clock, time.monotonic)
        self.assertIs(now.wall, time.time)


if __name__ == '__main__':
    unittest.main()
