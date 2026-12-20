"""Writing files whole, the shot's progress file and its backup, and which reparse points count as links"""

import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock

from model3d_studio import fsutil, jobs
from model3d_studio.packcheck import Stop


class Writing(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        self.dir = Path(holder.name)

    def test_atomic_write_and_no_part_left(self):
        file = self.dir / 'a.json'
        fsutil.write_json(file, {'x': 1})
        fsutil.atomic_write(file, 'new')
        self.assertEqual(file.read_text('utf-8'), 'new')
        self.assertEqual([p.name for p in self.dir.iterdir()], ['a.json'])

    def test_replace_waits_for_a_file_held_a_moment(self):
        source, target = self.dir / 's', self.dir / 't'
        source.write_text('s')
        busy = PermissionError(13, 'in use')
        busy.winerror = 32
        with mock.patch('os.replace', side_effect=[busy, busy, None]) as replace, mock.patch('time.sleep'):
            fsutil.replace(source, target)
        self.assertEqual(replace.call_count, 3)
        denied = PermissionError(13, 'denied')
        with mock.patch('os.replace', side_effect=denied), mock.patch('time.sleep'), self.assertRaises(PermissionError):
            fsutil.replace(source, target)

    def test_failed_write_leaves_the_old_file(self):
        file = self.dir / 'a.txt'
        file.write_text('old')
        with mock.patch.object(fsutil, 'replace', side_effect=OSError('disk full')), self.assertRaises(OSError):
            fsutil.atomic_write(file, 'new')
        self.assertEqual(file.read_text(), 'old')
        self.assertEqual([p.name for p in self.dir.iterdir()], ['a.txt'])

    def test_version_order(self):
        self.assertTrue(fsutil.newer('0.10.0', '0.9.9'))
        self.assertFalse(fsutil.newer('0.8.1', '0.8.1'))


class State(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        folder = Path(holder.name) / 'p1_t001-1'
        (folder / 'target').mkdir(parents=True)
        (folder / 'target/original.mp4').write_bytes(b'video')
        (folder / 'start.blend').write_bytes(b'blend')
        (folder / 'job.json').write_text(json.dumps({'schema': 1, 'package': 'p1_t001-1'}))
        self.folder = folder

    def test_damaged_state_comes_back_from_its_backup(self):
        job = jobs.Job(self.folder)
        job.save_state(a=1)
        job.save_state(a=2)
        self.assertEqual(json.loads(job.backup_file.read_text())['a'], 1)
        job.state_file.write_text('{"a": 2, "cut off')
        job = jobs.Job(self.folder)
        self.assertIsNone(job.problem)
        self.assertEqual(job.state['a'], 1, 'the backup')
        self.assertTrue(
            any(p.name.startswith('state.json.bad-') for p in job.state_file.parent.iterdir()),
            'the damaged one is kept',
        )

    def test_damaged_state_without_backup_stops_and_is_not_overwritten(self):
        job = jobs.Job(self.folder)
        job.state_file.parent.mkdir(parents=True, exist_ok=True)
        job.state_file.write_text('not json')
        job = jobs.Job(self.folder)
        self.assertIsNotNone(job.problem)
        with self.assertRaises(Stop):
            job.write_state({'a': 1})
        self.assertEqual(job.state_file.read_text(), 'not json')


class Links(unittest.TestCase):
    def test_onedrive_placeholder_is_not_a_link_but_a_junction_is(self):
        def info(tag):
            return SimpleNamespace(st_mode=0o100644, st_file_attributes=0x400, st_reparse_tag=tag)

        for tag, link in ((0x9000601A, False), (0x80000013, False), (0xA0000003, True), (0xA000000C, True)):
            with self.subTest(tag=hex(tag)), mock.patch('os.lstat', return_value=info(tag)):
                self.assertEqual(jobs.is_link('x'), link)


if __name__ == '__main__':
    unittest.main()
