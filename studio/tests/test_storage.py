import csv
import os
from built_tool import TOOL as BUILT_TOOL
import shutil
import tempfile
import unittest
from unittest.mock import Mock, patch

from model3d_studio import checks, coordinator, jobs, storage
from model3d_studio.bundle import Bundle
from model3d_studio.packcheck import Stop


class Storage(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix='Studio 离线 ')
        self.addCleanup(tmp.cleanup)
        b = self.b = Bundle(tmp.name)
        b.settings.mkdir(parents=True)
        b.finished.mkdir()
        folder = b.jobs / 'p00000001_t001-1'
        (folder / 'target').mkdir(parents=True)
        (folder / 'start.blend').write_bytes(b'blend')
        (folder / 'target/original.mp4').write_bytes(b'video')
        self.j = jobs.Job(folder)
        self.j.open_copy()
        self.j.save_state(people=[])

    def passed(self):
        j = self.j
        file = self.b.finished / (j.package + '.zip')
        file.write_bytes(b'zip')
        j.save_state(
            last=dict(
                outcome='passed',
                stamp=j.stamp(),
                zip=file.name,
                zip_sha256=jobs.sha256(file),
                zip_bytes=3,
                check='latest',
            )
        )
        return file

    def test_single_writer_and_read_handles(self):
        with storage.writer(self.j):
            with self.assertRaises(Stop), storage.writer(self.j):
                self.fail('second lease')
            if os.name == 'nt':
                for path in (self.j.start, self.j.video):
                    with self.assertRaises(OSError):
                        path.write_bytes(b'change')
        with storage.writer(self.j):
            self.assertTrue(self.j.blend.exists())

    def test_restore_and_archive(self):
        path = self.passed()
        self.j.save_state(links={'a': 'b'})
        checks.recover(self.b)
        self.assertFalse(path.exists())
        self.j.save_state(links={})
        storage.reconcile(self.b, self.j)
        self.assertEqual(path.read_bytes(), b'zip')

    def test_release_interrupted_between_zip_and_state(self):
        self.passed()
        last = self.j.state['last']
        jobs.write_json(self.j.work_dir / 'publishing.json', last)
        self.j.save_state(last=None)
        checks.recover(self.b)
        self.assertEqual(self.j.state['last'], last)
        self.assertEqual(self.j.status, jobs.READY)

    def test_prune_preserves_current_and_scene(self):
        self.passed()
        for key in ('latest', 'old'):
            jobs.write_json(self.j.work_dir / 'checks' / key / 'result.json', {})
        storage.prune(self.j, limit=0)
        self.assertTrue((self.j.work_dir / 'checks/latest/result.json').exists())
        self.assertFalse((self.j.work_dir / 'checks/old/result.json').exists())
        self.assertTrue(self.j.blend.exists())

    def test_imported_state_cannot_claim_approval(self):
        self.passed()
        with patch.dict(jobs.OWN, installation='new'):
            self.j.open_copy()
            self.assertNotIn('last', self.j.state)
            self.assertTrue((self.j.work_dir / 'imported-state.json').exists())

    def test_handoff_rechecks_digest(self):
        z = self.passed()

        def rows():
            with storage.handoff(self.b, [self.j]).open(encoding='utf-8-sig', newline='') as f:
                return list(csv.DictReader(f))

        self.assertEqual(rows()[0]['sha256'], jobs.sha256(z))
        z.write_bytes(b'bad')
        self.assertEqual(rows(), [])

    def test_queue_rejects_same_size_same_timestamp_change(self):
        run = Mock(return_value={'outcome': 'passed'})
        j = self.j
        coordinator.enqueue(self.b, j)
        with storage.writer(j):
            self.assertFalse(coordinator.drain(self.b, [j], run))
        stat = j.blend.stat()
        j.blend.write_bytes(b'other')
        os.utime(j.blend, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        self.assertFalse(coordinator.drain(self.b, [j], run))
        run.assert_not_called()
        coordinator.enqueue(self.b, j)
        self.assertTrue(coordinator.drain(self.b, [j], run))
        self.assertTrue(coordinator.drain(self.b, [j], run))
        run.assert_called_once_with(self.b, j, {}, leased=True, expected=j.stamp())

    def test_offline_review_sheet(self):
        real = Bundle(BUILT_TOOL)
        self.b.blender = real.blender
        for path in (self.j.start, self.j.blend):
            shutil.copyfile(real.app / 'sample/start.blend', path)
        self.j.save_state(bookmarks=[dict(frame=38, note='<new>')])
        text = coordinator.sheet(self.b, self.j).read_text('utf-8')
        self.assertIn('&lt;new&gt;', text)
        self.assertEqual(text.count('data:image/jpeg;base64,'), 2)
        self.assertFalse(any(self.b.finished.iterdir()))
