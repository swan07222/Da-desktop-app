"""A mark the desktop app asked for while Studio held the shot (work/mark-request.json)"""

import json
import unittest

from model3d_studio import upload

import test_upload


class Request(unittest.TestCase):
    setUp, passed = test_upload.Upload.setUp, test_upload.Upload.passed

    def ask(self, z, **changes):
        value = {'zip': z.name, 'stamp': upload._stamp(z), 'at': '2026-12-18 10:00', 'to': 'website', **changes}
        (self.job.work_dir / upload.MARK_REQUEST).write_text(json.dumps(value), 'utf-8')

    def test_shown_at_once_and_written_when_taken(self):
        z = self.passed()
        self.ask(z)
        self.assertEqual(upload.uploaded(self.bundle, self.job), '2026-12-18 10:00')
        self.assertIsNone(self.job.state.get('uploaded'), 'reading changes nothing')
        self.assertTrue(upload.take_mark_request(self.bundle, self.job))
        self.assertEqual(self.job.state['uploaded']['at'], '2026-12-18 10:00')
        self.assertEqual(self.job.state['uploaded']['to'], 'website')
        self.assertFalse((self.job.work_dir / upload.MARK_REQUEST).exists())

    def test_different_digest_with_same_stamp_is_dropped(self):
        z = self.passed()
        self.ask(z, sha256='0' * 64)
        self.assertIsNone(upload.uploaded(self.bundle, self.job))
        self.assertFalse(upload.take_mark_request(self.bundle, self.job))

    def test_a_request_for_another_zip_is_dropped(self):
        z = self.passed()
        self.ask(z, stamp=[1, 2])
        self.assertIsNone(upload.uploaded(self.bundle, self.job))
        self.assertFalse(upload.take_mark_request(self.bundle, self.job))
        self.assertIsNone(self.job.state.get('uploaded'))
        self.assertFalse((self.job.work_dir / upload.MARK_REQUEST).exists())

    def test_unmarking_in_studio_drops_the_request(self):
        z = self.passed()
        self.ask(z)
        upload.mark(self.bundle, self.job, False)
        self.assertIsNone(upload.uploaded(self.bundle, self.job))


if __name__ == '__main__':
    unittest.main()
