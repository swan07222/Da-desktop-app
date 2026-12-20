from fractions import Fraction
from pathlib import Path
from built_tool import TOOL as BUILT_TOOL
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

from model3d_studio import checks, jobs, packcheck, selftest, setup_scene
from model3d_studio.bundle import Bundle

TOOL = BUILT_TOOL  # the built programs and skills, whether the add-on comes from source or the build


def answer(machine='passed', findings=(), incomplete=(), compared=True):
    return packcheck.Answer(
        {'machine_status': machine, 'incomplete_reasons': list(incomplete)},
        {
            'findings': [{'level': lv, 'id': i, 'msg': ''} for lv, i in findings],
            'layers': {'manifest': {'rebuild': {'compared': compared}}},
        },
        Path('.'),
    )


class Judge(unittest.TestCase):
    def test_outcomes(self):
        for want, kw in (
            ('passed', {}),
            ('passed', {'findings': [('warn', 'alignment_unverified')]}),
            ('problems', {'machine': 'failed', 'findings': [('fail', 'contact')]}),
            ('unfinished', {'findings': [('warn', 'decode_failed')]}),
            ('unfinished', {'findings': [('warn', 'bones_unprobed')]}),
            ('unfinished', {'compared': False}),
            ('unfinished', {'incomplete': ['repair']}),
            ('unfinished', {'machine': 'incomplete'}),
            ('unfinished', {'machine': None}),
        ):
            self.assertEqual(checks.judge(answer(**kw))[0], want, kw)

    def test_only_a_passed_package_is_delivered(self):
        with self.assertRaises(ValueError):
            packcheck.deliver(Path('x.zip'), answer('failed'), Path('y.zip'))

    def test_every_left_out_id_is_one_the_checker_has(self):
        source = ''.join(
            p.read_text('utf-8') for p in (TOOL / 'app/skills/white-model-script-qc/scripts/vendor/qc').glob('*.py')
        )
        for i in checks.LEFT_OUT:
            self.assertIn(f'"{i}"', source)


class Speed(unittest.TestCase):
    def test_exact(self):
        import struct

        for n, d in (
            (24000, 1001),
            (30000, 1001),
            (60000, 1001),
            (120000, 1001),
            (24, 1),
            (25, 1),
            (30, 1),
            (15, 1),
            (25, 2),
        ):
            fps, base = setup_scene.blender_speed(Fraction(n, d))
            stored = struct.unpack('f', struct.pack('f', base))[0]
            self.assertLessEqual(fps, 32767)
            self.assertEqual(Fraction(fps / stored).limit_denominator(100000), Fraction(n, d))


class Processes(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, True)

    def test_cancel_ends_the_whole_tree(self):
        beat = self.dir / 'beat'
        child = f"import time\nwhile True:\n open({str(beat)!r},'a').write('x'); time.sleep(.05)"
        # a child in a process group of its own, as the checker starts its worker
        parent = f"import subprocess,sys; subprocess.Popen([sys.executable,'-c',{child!r}],creationflags=0x200).wait()"
        stop = threading.Event()
        tools = packcheck.Tools(skills='.', cancelled=stop.is_set)
        threading.Timer(1.5, stop.set).start()
        began = time.monotonic()
        with self.assertRaises(packcheck.Cancelled):
            packcheck.run(tools, [sys.executable, '-c', parent], self.dir / 'log')
        self.assertLess(time.monotonic() - began, 10)
        size = beat.stat().st_size
        self.assertGreater(size, 0)
        time.sleep(0.5)
        self.assertEqual(beat.stat().st_size, size, 'the grandchild still runs')

    def test_rewrite_leaves_nothing_half_made(self):
        import zipfile

        source, target = self.dir / 'a.zip', self.dir / 'out/b.zip'
        with zipfile.ZipFile(source, 'w') as z:
            z.writestr('a/meta/meta.json', '{}')
            z.writestr('a/target/original.mp4', b'v')
        with mock.patch('shutil.copyfileobj', side_effect=OSError(28, 'No space left')), self.assertRaises(OSError):
            packcheck.rewrite(source, target)
        self.assertEqual(list((self.dir / 'out').iterdir()), [])
        packcheck.rewrite(source, target, {'A': 'x'})
        with zipfile.ZipFile(target) as z:
            self.assertEqual(set(z.namelist()), {'meta/meta.json', 'target/original.mp4'})
            self.assertIn('actor_links', z.read('meta/meta.json').decode())


class SelfTest(unittest.TestCase):
    """Damage is put into a stand-in for the folder, never into the built one"""

    def test_damaged_missing_and_long(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root, True)
        b = Bundle(root)
        (b.app / 'x').mkdir(parents=True)
        (b.app / 'x/a').write_bytes(b'1')
        good = {'blender': '5.3.0', 'sha256': {'x/a': jobs.sha256(b.app / 'x/a')}, 'sizes': {}}
        jobs.write_json(b.version_file, good)
        self.assertTrue(selftest.run(b, {'files'})[0]['ok'])
        (b.app / 'x/a').write_bytes(b'2')
        r = selftest.run(b, {'files', 'blender', 'python', 'ffmpeg'})
        self.assertEqual([x['ok'] for x in r], [False] * 4)
        self.assertTrue(all(x['zh'] and x['en'] and x['do_zh'] and x['do_en'] for x in r))
        b.version_file.unlink()
        self.assertFalse(selftest.run(b, {'files'})[0]['ok'])
        b.root = Path('D:/' + 'x' * 120)
        self.assertFalse(selftest.run(b, {'path'})[0]['ok'])
        b.root = root
        with mock.patch('shutil.disk_usage', return_value=mock.Mock(free=10**9)):
            self.assertFalse(selftest.run(b, {'space'})[0]['ok'])
        with mock.patch.object(Path, 'write_bytes', side_effect=PermissionError('read-only')):
            self.assertFalse(selftest.run(b, {'write'})[0]['ok'])

    def test_an_ffmpeg_without_vsync_fails(self):
        with mock.patch.object(selftest, '_run', return_value=(8, "Unrecognized option 'vsync'.")):
            self.assertFalse(selftest.run(Bundle(TOOL), {'ffmpeg'})[0]['ok'])


class Recover(unittest.TestCase):
    def test_cut_off_check(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root, True)
        b = Bundle(root)
        job = b.jobs / 'p1_t001-1'
        (job / 'work').mkdir(parents=True)
        b.finished.mkdir()
        (b.finished / 'p1_t001-1.part').write_bytes(b'half')
        (b.temp / '1212090000').mkdir(parents=True)
        (b.temp / '1212090000/running').write_text('')
        jobs.write_json(job / 'work/state.json', {'running': '1212090000', 'links': {'a': 'b'}})
        with (b.temp / '1212090000/running').open('a'):
            self.assertEqual(checks.recover(b), [], 'a check still running is left alone')
        self.assertTrue((b.temp / '1212090000').exists())
        self.assertEqual(checks.recover(b), ['p1_t001-1'])
        self.assertEqual(jobs.read_json(job / 'work/state.json'), {'links': {'a': 'b'}})
        self.assertFalse((b.temp / '1212090000').exists() or (b.finished / 'p1_t001-1.part').exists())


class History(unittest.TestCase):
    def test_the_scores_of_the_checks_so_far_oldest_first(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root, True)
        job = jobs.Job(root / 'p1_t001-1')
        for name, started, outcome, score in (
            ('a', '2026-12-01T10:00:00', 'problems', 2.0),
            ('b', '2026-12-01T11:00:00', 'problems', 4.0),
            ('c', '2026-12-01T12:00:00', 'cancelled', None),
            ('d', '2026-12-01T13:00:00', 'unfinished', 3.0),
            ('e', '2026-12-02T09:00:00', 'passed', 4.5),
        ):
            jobs.write_json(
                job.work_dir / 'checks' / name / 'result.json', {'started': started, 'outcome': outcome, 'score': score}
            )
        (job.work_dir / 'checks' / 'f').mkdir()
        self.assertEqual(
            checks.history(job), [2.0, 4.0, 4.5], 'cancelled, unfinished and unreadable checks have no score'
        )
        self.assertEqual(checks.history(job, limit=2), [4.0, 4.5])
        self.assertEqual(checks.history(jobs.Job(root / 'another')), [])
