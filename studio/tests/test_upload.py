"""The upload list on Choose: offline, by hand; what was marked stays marked only for the same ZIP"""

import ctypes
import contextlib
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest import mock

from model3d_studio import jobs, upload
from model3d_studio.packcheck import Stop


class FakeBundle:
    def __init__(self, root):
        self.root = root
        self.finished = root / 'finished'
        self.version = {'tool': '0.6.0'}


class Upload(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix='工具 ')
        self.addCleanup(holder.cleanup)
        root = Path(holder.name)
        self.bundle = FakeBundle(root)
        self.bundle.finished.mkdir()
        f = root / 'jobs' / 'p0a1b2c3d_t001-1'
        (f / 'target').mkdir(parents=True)
        (f / 'target/original.mp4').write_bytes(b'video')
        (f / 'start.blend').write_bytes(b'blend')
        self.job = jobs.Job(f)
        self.job.open_copy()

    def passed(self, data=b'zip'):
        z = self.bundle.finished / 'p0a1b2c3d_t001-1.zip'
        z.write_bytes(data)
        self.job.save_state(
            last={
                'outcome': 'passed',
                'stamp': self.job.stamp(),
                'zip': z.name,
                'zip_sha256': jobs.sha256(z),
                'zip_bytes': z.stat().st_size,
            }
        )
        return z

    def test_only_passed_shots_with_their_zip(self):
        self.assertEqual(upload.waiting(self.bundle, [self.job]), [])
        self.job.save_state(last={'outcome': 'problems', 'stamp': self.job.stamp(), 'zip': None})
        self.assertEqual(upload.waiting(self.bundle, [self.job]), [])
        z = self.passed()
        self.assertEqual(upload.waiting(self.bundle, [self.job]), [{'package': self.job.package, 'zip': z}])
        z.unlink()
        self.assertEqual(upload.waiting(self.bundle, [self.job]), [], 'a ZIP moved away is not offered')

    def test_work_changed_after_the_check(self):
        self.passed()
        self.job.blend.write_bytes(b'changed')
        self.assertEqual(upload.waiting(self.bundle, [self.job]), [], 'not the ZIP of this work any more')

    def test_changed_names_video_and_archive_require_rechecking(self):
        self.job.save_state(links={'A': 'Alice'})
        z = self.passed()
        self.job.save_state(links={'A': 'Bob'})
        self.assertIsNone(upload.finished_zip(self.bundle, self.job))
        self.job.save_state(links={'A': 'Alice'})
        self.assertEqual(upload.finished_zip(self.bundle, self.job), z)
        z.write_bytes(b'bad')
        self.assertIsNone(upload.finished_zip(self.bundle, self.job, verify=True))
        self.assertEqual(upload.waiting(self.bundle, [self.job]), [])
        self.passed()
        self.job.video.write_bytes(b'new video')
        self.assertIsNone(upload.finished_zip(self.bundle, self.job))

    def stick(self):
        holder = tempfile.TemporaryDirectory(prefix='U盘 ')
        self.addCleanup(holder.cleanup)
        return Path(holder.name)

    def test_copy_to_usb_is_checked_marked_and_listed(self):
        z = self.passed(b'the passed zip' * 1000)
        stick = self.stick()
        self.assertEqual(upload.to_usb(self.bundle, [self.job], stick), [(self.job.package, 'copied')])
        copy = stick / upload.HAND_IN / z.name
        self.assertEqual(copy.read_bytes(), z.read_bytes())
        self.assertEqual(
            [p.name for p in (stick / upload.HAND_IN).iterdir()], sorted([z.name, upload.LIST]), 'no .part left'
        )
        self.assertTrue(upload.uploaded(self.bundle, self.job))
        self.assertEqual(upload.waiting(self.bundle, [self.job]), [])
        lines = (stick / upload.HAND_IN / upload.LIST).read_text('utf-8-sig').splitlines()
        self.assertEqual(len(lines), 2)
        self.assertIn(jobs.sha256(z), lines[1])
        # again: nothing copied twice, nothing listed twice
        self.assertEqual(upload.to_usb(self.bundle, [self.job], stick), [(self.job.package, 'already')])
        self.assertEqual(len((stick / upload.HAND_IN / upload.LIST).read_text('utf-8-sig').splitlines()), 2)

    def test_a_stick_with_the_old_hand_in_folder(self):
        """Model3D-hand-in, from before the Ybtianke name: a whole ZIP in it counts as handed in; new copies go to Ybtianke-hand-in"""
        z = self.passed(b'the passed zip' * 100)
        stick = self.stick()
        old = stick / upload.OLD_HAND_IN
        old.mkdir()
        (old / z.name).write_bytes(z.read_bytes())
        self.assertEqual(upload.to_usb(self.bundle, [self.job], stick), [(self.job.package, 'already')])
        self.assertTrue(upload.uploaded(self.bundle, self.job))
        self.assertFalse((stick / upload.HAND_IN / z.name).exists(), 'not copied twice')
        # a different ZIP in the old folder does not count: the new one is copied into the new folder and listed there
        time.sleep(0.05)
        z = self.passed(b'made again')
        self.assertEqual(upload.to_usb(self.bundle, [self.job], stick), [(self.job.package, 'copied')])
        self.assertEqual((stick / upload.HAND_IN / z.name).read_bytes(), b'made again')
        self.assertTrue((stick / upload.HAND_IN / upload.LIST).is_file())
        self.assertEqual(upload.HAND_IN, 'Ybtianke-hand-in')

    def test_a_newer_zip_replaces_the_one_on_the_stick(self):
        self.passed(b'first')
        stick = self.stick()
        upload.to_usb(self.bundle, [self.job], stick)
        time.sleep(0.05)
        z = self.passed(b'second, after another check')
        self.assertIsNone(upload.uploaded(self.bundle, self.job))
        self.assertEqual(upload.to_usb(self.bundle, [self.job], stick), [(self.job.package, 'copied')])
        self.assertEqual((stick / upload.HAND_IN / z.name).read_bytes(), b'second, after another check')

    def test_a_bad_copy_is_not_kept_or_marked(self):
        z = self.passed()
        stick = self.stick()
        # the stick lost part of the write: what is read back from it is not what was sent
        with mock.patch.object(upload, 'read_back', lambda path: '0' * 64):
            with self.assertRaises(Stop):
                upload.to_usb(self.bundle, [self.job], stick)
        self.assertEqual(list((stick / upload.HAND_IN).iterdir()), [], 'no ZIP and no .part on the stick')
        self.assertIsNone(upload.uploaded(self.bundle, self.job))
        self.assertTrue(z.is_file())

    def test_recheck_during_copy_cannot_mark_new_zip(self):
        z = self.passed(b'original')
        stick = self.stick()

        @contextlib.contextmanager
        def change(job):
            self.passed(b'replacement')
            yield

        with self.assertRaises(Stop):
            upload.to_usb(self.bundle, [self.job], stick, hold=change)
        self.assertEqual((stick / upload.HAND_IN / z.name).read_bytes(), b'original')
        self.assertIsNone(upload.uploaded(self.bundle, self.job))

    def test_interruption_preserves_earlier_delivery_and_retry_works(self):
        z = self.passed(b'earlier')
        stick = self.stick()
        upload.to_usb(self.bundle, [self.job], stick)
        self.passed(b'next' * 600000)

        def disconnected(done, total):
            if done:
                raise OSError('drive disconnected')

        with self.assertRaises(Stop):
            upload.to_usb(self.bundle, [self.job], stick, tell=disconnected)
        folder = stick / upload.HAND_IN
        self.assertEqual((folder / z.name).read_bytes(), b'earlier')
        self.assertFalse(list(folder.glob('*.part')))
        self.assertIsNone(upload.uploaded(self.bundle, self.job))
        upload.to_usb(self.bundle, [self.job], stick)
        self.assertEqual(jobs.sha256(folder / z.name), jobs.sha256(z))
        self.assertTrue(upload.uploaded(self.bundle, self.job))

    def test_same_timestamp_change_during_handoff_is_refused(self):
        for change_local in (False, True):
            z = self.passed(b'original')
            stick = self.stick()

            @contextlib.contextmanager
            def change(job):
                file = z if change_local else stick / upload.HAND_IN / z.name
                stamp = file.stat()
                file.write_bytes(b'modified')
                os.utime(file, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
                yield

            with self.assertRaises(Stop):
                upload.to_usb(self.bundle, [self.job], stick, hold=change)
            self.assertFalse(self.job.state.get('uploaded'))
            self.assertFalse((stick / upload.HAND_IN / upload.LIST).exists())

    def test_verified_copy_needs_no_more_space(self):
        self.passed()
        stick = self.stick()
        upload.to_usb(self.bundle, [self.job], stick)
        with mock.patch.object(upload.shutil, 'disk_usage', side_effect=AssertionError):
            self.assertEqual(upload.to_usb(self.bundle, [self.job], stick), [(self.job.package, 'already')])

    def test_full_or_missing_stick(self):
        self.passed()
        stick = self.stick()
        Usage = type('Usage', (), {'free': 1})
        with mock.patch.object(upload.shutil, 'disk_usage', lambda p: Usage()), self.assertRaises(Stop) as said:
            upload.to_usb(self.bundle, [self.job], stick)
        self.assertIn('space', said.exception.en)
        with self.assertRaises(Stop):
            upload.to_usb(self.bundle, [self.job], stick / 'pulled out')
        self.assertIsNone(upload.uploaded(self.bundle, self.job))

    def test_nothing_passed_nothing_copied(self):
        with self.assertRaises(Stop):
            upload.to_usb(self.bundle, [self.job], self.stick())

    def test_mark_and_undo(self):
        self.passed()
        upload.mark(self.bundle, self.job)
        self.assertTrue(upload.uploaded(self.bundle, self.job))
        self.assertEqual(upload.waiting(self.bundle, [self.job]), [])
        upload.mark(self.bundle, self.job, False)
        self.assertIsNone(upload.uploaded(self.bundle, self.job))
        self.assertEqual(len(upload.waiting(self.bundle, [self.job])), 1)

    def test_the_last_hand_in_says_when_and_where(self):
        self.passed()
        self.assertIsNone(upload.handed_record(self.bundle, self.job))
        upload.mark(self.bundle, self.job, to='E:')
        found = upload.handed_record(self.bundle, self.job)
        self.assertEqual(found['to'], 'E:')
        self.assertEqual(found['at'], upload.uploaded(self.bundle, self.job))
        upload.mark(self.bundle, self.job)
        self.assertEqual(upload.handed_record(self.bundle, self.job)['to'], '', 'copied by hand: no stick')
        time.sleep(0.05)
        self.passed(b'a new zip after another check')
        self.assertIsNone(upload.handed_record(self.bundle, self.job), 'a ZIP made again was not handed in')

    def test_a_zip_made_again_is_not_uploaded(self):
        self.passed()
        upload.mark(self.bundle, self.job)
        time.sleep(0.05)
        self.passed(b'a new zip after another check')
        self.assertIsNone(upload.uploaded(self.bundle, self.job))
        self.assertEqual(len(upload.waiting(self.bundle, [self.job])), 1)

    def test_no_path_out_of_finished(self):
        self.job.save_state(last={'outcome': 'passed', 'stamp': self.job.stamp(), 'zip': '../jobs/x.zip'})
        self.assertIsNone(upload.finished_zip(self.bundle, self.job))

    @unittest.skipUnless(sys.platform == 'win32', 'Windows clipboard')
    def test_copy_puts_the_file_on_the_clipboard(self):
        z = self.passed()
        self.assertTrue(upload.copy(z))
        user, shell = ctypes.windll.user32, ctypes.windll.shell32
        user.GetClipboardData.restype = ctypes.c_void_p
        shell.DragQueryFileW.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_wchar_p, ctypes.c_uint]
        self.assertTrue(user.OpenClipboard(None))
        try:
            handle = user.GetClipboardData(15)
            buf = ctypes.create_unicode_buffer(1024)
            self.assertEqual(shell.DragQueryFileW(handle, 0xFFFFFFFF, None, 0), 1)
            shell.DragQueryFileW(handle, 0, buf, 1024)
            self.assertEqual(Path(buf.value), z)
            user.EmptyClipboard()
        finally:
            user.CloseClipboard()


if __name__ == '__main__':
    unittest.main()
