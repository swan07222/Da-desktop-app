"""The shared helpers around the pack and check skills: the watchdog, the rebuild script's hash, work folder names, the video probe"""

import sys
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock
import zipfile

from model3d_studio import packcheck, setup_scene
from model3d_studio.packcheck import Stop


class Helpers(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        self.dir = Path(holder.name)
        self.tools = SimpleNamespace(env=None, cancelled=None, ffprobe='ffprobe')

    def test_a_program_that_says_nothing_is_stopped(self):
        with mock.patch.object(packcheck, 'LOOK_EVERY', 0.1), self.assertRaises(Stop) as stop:
            packcheck.run(
                self.tools, [sys.executable, '-c', 'import time; time.sleep(60)'], self.dir / 'a.log', quiet=1
            )
        self.assertIn('no progress', stop.exception.en)

    def test_a_program_that_takes_too_long_is_stopped(self):
        with self.assertRaises(Stop) as stop:
            packcheck.run(
                self.tools,
                [sys.executable, '-c', 'import time\nwhile True: print(1, flush=True); time.sleep(0.05)'],
                self.dir / 'b.log',
                ceiling=1,
            )
        self.assertIn('too long', stop.exception.en)

    def test_stdout_alone_in_out(self):
        code, said = packcheck.run(
            self.tools,
            [sys.executable, '-c', 'import sys; print("{}"); print("warning", file=sys.stderr)'],
            self.dir / 'c.log',
            out=self.dir / 'c.json',
        )
        self.assertEqual(code, 0)
        self.assertEqual((self.dir / 'c.json').read_text().strip(), '{}')
        self.assertIn('warning', said)

    def test_package_without_rebuild_script(self):
        made = self.dir / 'p.zip'
        with zipfile.ZipFile(made, 'w') as z:
            z.writestr('x/readme.txt', 'x')
        with self.assertRaises(Stop):
            packcheck.rebuild_hash(made)

    def test_work_folder_names_carry_the_year(self):
        folder = packcheck.new_folder(self.dir)
        self.assertEqual(len(folder.name), 12)
        self.assertNotEqual(packcheck.new_folder(self.dir), folder)

    def test_probe_reads_stdout_only_and_checks_the_answer(self):
        def fake_run(answer):
            def run(tools, args, log, out=None, **kwargs):
                Path(out).write_text(answer)
                return 0, 'decoder warning on stderr'

            return run

        good = '{"streams": [{"width": 1920, "height": 1080, "r_frame_rate": "24000/1001", "nb_read_frames": "48"}]}'
        with mock.patch.object(setup_scene, 'run', fake_run(good)):
            facts = setup_scene.probe_video(self.tools, 'v.mp4', self.dir / 'probe.log')
        self.assertEqual((facts['width'], facts['frames']), (1920, 48))
        for bad in ('', '{"streams": []}', good.replace('"48"', '"0"'), good.replace('24000/1001', '0/0')):
            with (
                self.subTest(bad=bad[:40]),
                mock.patch.object(setup_scene, 'run', fake_run(bad)),
                self.assertRaises(Stop),
            ):
                setup_scene.probe_video(self.tools, 'v.mp4', self.dir / 'probe.log')


if __name__ == '__main__':
    unittest.main()
