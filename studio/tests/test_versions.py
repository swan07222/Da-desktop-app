"""Earlier versions of the work file"""

import datetime
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

from model3d_studio import versions


class Versions(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        work = Path(self.folder.name) / 'work'
        work.mkdir()
        self.job = SimpleNamespace(work_dir=work, blend=work / 'p.blend')
        self.now = datetime.datetime(2026, 1, 1, 12)

    def test_failed_snapshot_is_reported(self):
        from unittest.mock import patch

        with patch.object(versions, 'keep', side_effect=OSError('disk full')):
            versions.keep_soon(self.job)
            versions.wait()
        self.assertEqual(versions.failures.get_nowait(), ('p.blend', 'disk full'))

    def save(self, text, minutes=10, **options):
        self.now += datetime.timedelta(minutes=minutes)
        self.job.blend.write_text(text)
        return versions.keep(self.job, now=self.now, **options)

    def texts(self):
        return [p.read_text() for p in versions.all_of(self.job)]

    def test_ten_latest_newest_first(self):
        for i in range(14):
            self.save(f'work {i}')
        self.assertEqual(self.texts(), [f'work {i}' for i in range(13, 3, -1)])

    def test_equal_time_and_size_still_keep_distinct_versions(self):
        for i in range(16):
            self.job.blend.write_text(f'edit {i:02}')
            os.utime(self.job.blend, (1700000000, 1700000000))
            versions.keep(self.job, now=self.now, always=True)
        self.assertEqual(self.texts(), [f'edit {i:02}' for i in range(15, 5, -1)])

    def test_not_one_for_every_autosave(self):
        self.save('a')
        self.assertIsNone(self.save('b', minutes=1))
        self.assertIsNotNone(self.save('c', minutes=1, always=True))
        self.assertIsNone(versions.keep(self.job, always=True, now=self.now), 'the same work twice')

    def test_going_back_keeps_the_present_work(self):
        self.save('old')
        for i in range(10):
            self.save(f'later {i}')
        oldest = versions.all_of(self.job)[-1]
        text = oldest.read_text()
        self.job.blend.write_text('present')
        versions.bring_back(self.job, oldest)
        self.assertEqual(self.job.blend.read_text(), text)
        self.assertEqual(self.texts()[0], 'present')
        self.assertEqual(len(self.texts()), versions.KEEP)

    def test_damaged_snapshot_does_not_replace_active_work(self):
        chosen = self.save('original')
        self.job.blend.write_text('active')
        chosen.write_text('damaged!')
        with self.assertRaisesRegex(OSError, 'checksum'):
            versions.bring_back(self.job, chosen)
        self.assertEqual(self.job.blend.read_text(), 'active')
        self.assertFalse(list(self.job.work_dir.glob('*.part')))

    def test_legacy_snapshot_and_clock_rollback(self):
        for i in range(10):
            self.save(str(i))
        oldest = versions.all_of(self.job)[-1]
        versions._checksum(oldest).unlink()
        self.save('new', minutes=-120, always=True)
        self.assertEqual(self.texts()[0], 'new')
        self.assertEqual(len(list(oldest.parent.glob('*.sha256'))), 10)
        legacy = versions.all_of(self.job)[-1]
        versions._checksum(legacy).unlink()
        versions.bring_back(self.job, legacy)
        self.assertEqual(self.job.blend.read_text(), '1')

    def test_interrupted_snapshot_preserves_previous_copy(self):
        from unittest.mock import patch

        self.save('first')
        with patch.object(versions.fsutil, 'replace', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                self.save('second')
        self.assertEqual(self.texts(), ['first'])
        self.assertFalse(list((self.job.work_dir / 'versions').glob('*.part')))

    def test_only_its_own_files(self):
        self.save('a')
        other = self.job.work_dir / 'versions/notes.blend'
        other.write_text('x')
        self.assertNotIn(other, versions.all_of(self.job))
        with self.assertRaises(FileNotFoundError):
            versions.bring_back(self.job, other)

    def test_a_save_made_for_a_reason_says_so_in_the_list(self):
        self.save('first')
        self.save('second', always=True, label='check')
        newest, older = versions.all_of(self.job)
        self.assertEqual(versions.labels(self.job), {newest.name: 'check'})
        self.english()
        self.assertIn('Saved before a check', versions.title(self.job, newest))
        self.assertEqual(
            versions.title(self.job, older),
            versions.when(older).strftime('%Y-%m-%d   %H:%M'),
            'a plain save has only the time',
        )
        self.assertEqual(versions.all_of(self.job), [newest, older], 'the labels are not a version')

    def english(self):
        from model3d_studio import texts

        texts.choose('en')
        self.addCleanup(texts.choose, 'zh')

    def test_the_newest_save_is_labelled_when_it_is_the_work_as_it_is_now(self):
        self.save('same', minutes=1)
        versions.label_newest(self.job, 'check')
        newest = versions.all_of(self.job)[0]
        self.assertEqual(versions.labels(self.job), {newest.name: 'check'})
        self.job.blend.write_text('changed since')
        versions.label_newest(self.job, 'going_back')
        self.assertEqual(
            versions.labels(self.job), {newest.name: 'check'}, 'a save that is not the work now is not labelled for it'
        )

    def test_going_back_labels_the_present_work_and_a_label_is_not_replaced(self):
        self.save('old')
        self.save('present', minutes=1, always=True, label='check')
        self.job.blend.write_text('unsaved edit')
        oldest = versions.all_of(self.job)[-1]
        versions.bring_back(self.job, oldest)
        newest = versions.all_of(self.job)[0]
        self.assertEqual(newest.read_text(), 'unsaved edit')
        self.assertEqual(versions.labels(self.job)[newest.name], 'going_back')
        self.job.blend.write_text('unsaved edit')
        versions.keep(self.job, always=True, label='check')
        self.assertEqual(versions.labels(self.job)[newest.name], 'going_back')

    def test_labels_of_saves_thrown_away_go_too_and_a_broken_label_file_is_harmless(self):
        self.save('first', label='check')
        for i in range(12):
            self.save(f'later {i}')
        self.assertEqual(len(versions.all_of(self.job)), versions.KEEP)
        self.save('with a reason', always=True, label='check')
        self.assertEqual(set(versions.labels(self.job)) - {p.name for p in versions.all_of(self.job)}, set())
        (self.job.work_dir / 'versions' / versions.LABELS).write_text('{ not json')
        self.assertEqual(versions.labels(self.job), {})
        self.save('after', always=True)


if __name__ == '__main__':
    unittest.main()
