"""Whole runs: real Blender, real FFmpeg, the client's packer and checker. One good shot and the same shot broken in one way each."""

import json
import os
from pathlib import Path
from built_tool import TOOL as BUILT_TOOL
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
import zipfile

from model3d_studio import checks, jobs
from model3d_studio.bundle import Bundle

TOOL = BUILT_TOOL  # the built programs and skills, whether the add-on comes from source or the build
FRAMES = 36


class Here(Bundle):
    """The built folder's programs, with jobs, finished and tmp in a test folder with Chinese and a space in its name"""

    def __init__(self, root):
        super().__init__(TOOL)
        self.jobs, self.finished, self.temp = root / 'jobs', root / 'finished', root / 'tmp'


def descendants():
    """Only count processes with this test runner in their ancestry."""
    import ctypes
    from ctypes import wintypes as w

    class Entry(ctypes.Structure):
        _fields_ = [
            ('size', w.DWORD),
            ('usage', w.DWORD),
            ('pid', w.DWORD),
            ('heap', ctypes.c_size_t),
            ('module', w.DWORD),
            ('threads', w.DWORD),
            ('parent', w.DWORD),
            ('priority', w.LONG),
            ('flags', w.DWORD),
            ('exe', w.WCHAR * 260),
        ]

    api = ctypes.WinDLL('kernel32', use_last_error=True)
    api.CreateToolhelp32Snapshot.restype = w.HANDLE
    handle = api.CreateToolhelp32Snapshot(2, 0)
    if handle == w.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    parents = {}
    try:
        entry = Entry()
        entry.size = ctypes.sizeof(entry)
        more = api.Process32FirstW(w.HANDLE(handle), ctypes.byref(entry))
        while more:
            parents[entry.pid] = entry.parent
            more = api.Process32NextW(w.HANDLE(handle), ctypes.byref(entry))
    finally:
        api.CloseHandle(w.HANDLE(handle))
    found = {os.getpid()}
    while new := {pid for pid, parent in parents.items() if parent in found} - found:
        found.update(new)
    return found - {os.getpid()}, set(parents)


class Shots(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(tempfile.mkdtemp(prefix='离线 测试 '))
        cls.addClassCleanup(shutil.rmtree, cls.root, True)
        cls.b = Here(cls.root)
        for d in (cls.b.jobs, cls.b.finished, cls.b.temp):
            d.mkdir()
        cls.video = cls.root / 'original.mp4'
        cls.tool(
            cls.b.ffmpeg,
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            'mandelbrot=s=1280x720:r=24000/1001',
            '-frames:v',
            FRAMES,
            '-c:v',
            'libx264',
            '-crf',
            '12',
            '-pix_fmt',
            'yuv420p',
            cls.video,
        )

    @classmethod
    def tool(cls, *args):
        done = subprocess.run([str(a) for a in args], capture_output=True, env=cls.b.env(), check=False)
        assert done.returncode == 0, (done.stdout + done.stderr).decode('utf-8', 'replace')[-3000:]

    def shot(self, variant, number, **facts):
        package = f'ptest_t{number:03}-1'
        folder = self.b.jobs / package
        (folder / 'target').mkdir(parents=True)
        shutil.copyfile(self.video, folder / 'target/original.mp4')
        self.tool(
            self.b.blender,
            '-b',
            '--factory-startup',
            '--python-exit-code',
            '3',
            '--python',
            Path(__file__).with_name('make_shot.py'),
            '--',
            folder / 'start.blend',
            variant,
            FRAMES,
        )
        jobs.write_json(
            folder / 'job.json',
            {
                'schema': 1,
                'package': package,
                'fps': '24000/1001',
                'frames': FRAMES,
                'sha256': {'start': jobs.sha256(folder / 'start.blend'), 'video': jobs.sha256(self.video)},
                **facts,
            },
        )
        return jobs.Job(folder)

    def check(self, job, **kw):
        before = {p: jobs.sha256(p) for p in (job.start, job.video)}
        r = checks.full_check(self.b, job, **{'ask': lambda who: {w: f'person {i}' for i, w in enumerate(who)}, **kw})
        print(
            f"\n    {job.package}: {r['outcome']} {r['score']} {r['seconds']}s {[(f['level'], f['id']) for f in r['findings']]} {r['left_out']} {r.get('en', '')} {r.get('details', '')[-300:]}"
        )
        self.assertEqual(before, {p: jobs.sha256(p) for p in before}, 'the files that came with the job changed')
        self.assertEqual(list(self.b.temp.iterdir()), [], 'the work folder was left behind')
        return r

    def fails(self, r):
        self.assertNotEqual(r['outcome'], 'passed')
        self.assertNotIn('zip', r)
        self.assertFalse((self.b.finished / f"{r['package']}.zip").exists())
        return {f['id'] for f in r['findings'] if f['level'] == 'fail'}

    def test_good_shot_reaches_finished(self):
        job, stages = self.shot('good', 1), []
        r = self.check(job, progress=lambda s, d, t: stages.append((s, d, t)))
        self.assertEqual(r['outcome'], 'passed')
        self.assertTrue(r['rebuild']['consistent'])
        self.assertEqual(job.status, 'ready')
        with zipfile.ZipFile(self.b.finished / r['zip']) as z:
            self.assertIn('meta/meta.json', z.namelist())
            self.assertEqual(json.loads(z.read('meta/meta.json'))['actor_links'], {'人物_A': 'person 0'})
            self.assertIsNone(z.testzip())
        self.assertEqual(list(dict.fromkeys(s for s, *_ in stages)), ['copy', 'pack', 'render', 'check', 'deliver'])
        self.assertIn(('render', FRAMES, FRAMES), stages)
        # the names are remembered: nobody is asked twice
        again = self.check(job, ask=lambda who: self.fail('asked again'))
        self.assertEqual(again['outcome'], 'passed')

    def test_no_names_given(self):
        r = self.check(self.shot('good', 2), ask=None)
        self.assertEqual((self.fails(r), r['names_needed'], r['characters']), ({'actor_links'}, True, ['人物_A']))

    def test_floating_feet(self):
        self.assertIn('contact', self.fails(self.check(self.shot('float', 3))))

    def test_missing_floor(self):
        self.assertTrue({'no_ground', 'contact'} & self.fails(self.check(self.shot('no_floor', 4))))

    def test_one_frame_jump(self):
        self.assertIn('person_jump', self.fails(self.check(self.shot('jump', 5))))

    def test_no_root(self):
        r = self.check(self.shot('no_root', 6))
        self.assertIn('actor_links', self.fails(r))
        self.assertIn('no_character', {f['id'] for f in r['findings']})

    def test_wrong_speed(self):
        r = self.check(self.shot('wrong_fps', 7))
        self.fails(r)
        self.assertIn('播放速度', r['zh'])

    def test_unsupported_feature(self):
        r = self.check(self.shot('particles', 8))
        self.fails(r)
        self.assertEqual(r['outcome'], 'unfinished')

    def test_wrong_blender_series(self):
        job = self.shot('good', 9)
        real = checks.blend_series
        self.addCleanup(setattr, checks, 'blend_series', real)
        self.assertEqual(real(self.b, job.start), '5.3')
        checks.blend_series = lambda *_: '5.2'
        r = self.check(job)
        self.fails(r)
        self.assertIn('5.2', r['en'])

    def test_changed_video(self):
        job = self.shot('good', 10)
        job.open_copy()
        with job.video.open('ab') as f:
            f.write(b'x')
        r = self.check(job)
        self.fails(r)
        self.assertIn('original.mp4', r['en'])

    def test_cancel_while_rendering(self):
        job, stop = self.shot('good', 11), threading.Event()
        began, first, requested = time.monotonic(), None, None
        children = set()

        def progress(stage, done, total):
            nonlocal first, requested
            if stage == 'render' and done >= 1 and first is None:
                first = time.monotonic()
                children.update(descendants()[0])
            if stage == 'render' and done >= 2 and requested is None:
                requested = time.monotonic()
                stop.set()

        r = self.check(job, cancelled=stop.is_set, progress=progress)
        self.assertEqual(r['outcome'], 'cancelled')
        self.assertIsNotNone(requested)
        elapsed = time.monotonic() - requested
        print(
            f'    first frame observed {first - began:.1f}s, cancellation requested {requested - began:.1f}s, stopped in {elapsed:.1f}s'
        )
        self.assertLess(elapsed, 10)
        self.fails(r)
        self.assertEqual(job.status, 'working')
        remaining = children & descendants()[1]
        print('    Remaining observed children after Cancel:', len(remaining))
        self.assertFalse(remaining)

    def test_cancel_while_checking(self):
        stop = threading.Event()

        def progress(stage, *_):
            if stage == 'check':
                threading.Timer(4, stop.set).start()

        self.assertEqual(
            self.check(self.shot('good', 12), cancelled=stop.is_set, progress=progress)['outcome'], 'cancelled'
        )

    def test_full_disk(self):
        from unittest import mock

        job = self.shot('good', 13)
        with mock.patch.object(checks.shutil, 'disk_usage', return_value=mock.Mock(free=10**6)):
            r = self.check(job)
        self.fails(r)
        self.assertIn('disk', r['en'])
