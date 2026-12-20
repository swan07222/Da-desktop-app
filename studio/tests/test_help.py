"""The help file: names that tell who the person is are left out, also in the forms other programs write them; the last checks are
the latest across New Year; files that go while it is made are skipped"""

import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock
import zipfile

from model3d_studio import helpfile
from model3d_studio.bundle import Bundle


class Scrubbing(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix='工具 ')
        self.addCleanup(holder.cleanup)
        self.root = Path(holder.name)
        self.bundle = Bundle(self.root)
        (self.root / 'app/settings').mkdir(parents=True)
        (self.root / 'app/version.json').write_text(json.dumps({'tool': '0.4.0', 'blender': '5.3.0'}))

    def scrub(self, user='zhangsan', computer='DESKTOP-ZS42', short='C:\\TOOLS~1\\WORK~1'):
        with (
            mock.patch.dict(os.environ, {'COMPUTERNAME': computer, 'USERPROFILE': 'C:\\Users\\zhangsan'}),
            mock.patch('getpass.getuser', return_value=user),
            mock.patch('platform.node', return_value=computer),
            mock.patch.object(helpfile, 'short_path', lambda p: short if str(p) == str(self.root) else ''),
        ):
            return helpfile.Scrub(self.bundle)

    def test_computer_name_short_paths_and_file_addresses(self):
        scrub = self.scrub()
        text = scrub(
            f'on DESKTOP-ZS42 opened C:\\TOOLS~1\\WORK~1\\jobs\\a.blend and '
            f'file:///{str(self.root).replace(chr(92), "/").replace(" ", "%20")}/jobs/b.blend'
        )
        self.assertNotIn('DESKTOP-ZS42', text)
        self.assertNotIn('TOOLS~1', text)
        self.assertNotIn('%20', text, text)
        self.assertIn('<computer>', text)
        self.assertEqual(text.count('<tool folder>'), 2, text)

    def test_a_name_inside_chinese_text_is_found(self):
        scrub = self.scrub(user='张三')
        self.assertEqual(scrub('张三的文件在桌面'), '<user>的文件在桌面')
        self.assertEqual(scrub('user zhangsanfeng'), 'user zhangsanfeng', 'a longer Latin name is another name')
        self.assertEqual(self.scrub()('by zhangsan, at C:\\Users\\zhangsan\\x'), 'by <user>, at <home>\\x')

    def test_common_names_are_not_replaced_everywhere(self):
        scrub = self.scrub(user='Administrator', computer='PC')
        self.assertEqual(scrub('Administrator mode on PC'), 'Administrator mode on PC')


class LatestChecks(unittest.TestCase):
    def test_across_new_year(self):
        with tempfile.TemporaryDirectory() as holder:
            checks = Path(holder)
            # folder names before 0.8.2 had no year: December's (1231...) sorted after January's (0101...)
            for name, started in (
                ('1231235900', '2026-12-31T23:59:00'),
                ('0101000100', '2027-01-01T00:01:00'),
                ('0101000200', '2027-01-01T00:02:00'),
                ('270101000300', '2027-01-01T00:03:00'),
            ):
                (checks / name).mkdir()
                (checks / name / 'result.json').write_text(json.dumps({'started': started}))
            self.assertEqual(
                [p.parent.name for p in helpfile.latest_results(checks, 2)], ['0101000200', '270101000300']
            )

    def test_files_that_go_away_are_skipped(self):
        with tempfile.TemporaryDirectory() as holder:
            gone = Path(holder) / 'gone.log'
            self.assertIsNone(helpfile._mtime(gone))


class Contents(unittest.TestCase):
    def test_read_me_says_attachments_are_unchanged(self):
        with tempfile.TemporaryDirectory(prefix='工具 ') as holder:
            root = Path(holder)
            (root / 'app/settings').mkdir(parents=True)
            (root / 'app/version.json').write_text(json.dumps({'tool': '0.4.0'}))
            with zipfile.ZipFile(helpfile.make(Bundle(root))) as z:
                text = z.read('READ-ME.txt').decode('utf-8')
            self.assertIn('unchanged', text)
            self.assertIn('<computer>', text)


if __name__ == '__main__':
    unittest.main()
