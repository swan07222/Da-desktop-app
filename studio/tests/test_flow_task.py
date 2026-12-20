"""flow.py's task machinery, model.reset_shot and a few helpers, outside Blender: bpy and its friends are stand-ins here (see _stand_ins).
Whatever this test puts into sys.modules is taken out again afterwards, so the other tests see the add-on as they always do."""

import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest import mock

_before = {}


def _stand_ins():
    """bpy, mathutils and the GPU modules as mocks; persistent() as Blender's, which gives the function back"""
    names = (
        'bpy',
        'bpy.app',
        'bpy.props',
        'bpy.types',
        'bpy.utils',
        'bpy.utils.previews',
        'bpy_extras',
        'bpy_extras.object_utils',
        'bpy_extras.view3d_utils',
        'mathutils',
        'mathutils.geometry',
        'mathutils.bvhtree',
        'mathutils.kdtree',
        'gpu',
        'gpu_extras',
        'gpu_extras.batch',
        'blf',
        'bmesh',
        'bpy.app.handlers',
    )
    for name in names:
        sys.modules[name] = mock.MagicMock(name=name)
    sys.modules['bpy.app.handlers'].persistent = lambda f: f


def setUpModule():
    global flow, model, look, desk, texts, Stop
    _before.update(sys.modules)
    _stand_ins()
    from model3d_studio import flow, model, look, desk, texts
    from model3d_studio.packcheck import Stop


def tearDownModule():
    for name in [n for n in sys.modules if n not in _before]:
        del sys.modules[name]
    sys.modules.update(_before)


class Fresh(unittest.TestCase):
    def setUp(self):
        model.now = model.Model()
        flow._task = None
        flow.job = None
        self.addCleanup(setattr, flow, '_task', None)


class SavedScene(Fresh):
    def test_rewrite_with_same_timestamp_invalidates_pass(self):
        from model3d_studio import flow_save

        job = mock.Mock()
        stamp = {'scene': ['test.blend', 123, 123]}
        job.state = {'last': {'outcome': 'passed', 'stamp': stamp}}
        job.stamp.return_value = stamp
        with (
            mock.patch.object(flow, 'job', job),
            mock.patch.object(flow_save, '_is_work_file', return_value=True),
            mock.patch.object(flow_save, '_update_stale'),
            mock.patch.object(flow_save, 'show_video'),
            mock.patch.object(flow_save.storage, 'reconcile'),
        ):
            flow_save._after_save()
        job.save_state.assert_called_once_with(last={'outcome': 'passed', 'stamp': None}, uploaded=None)


class Progress(Fresh):
    """Only _tick writes model.now.progress; the thread only tells the task (review 83)"""

    def test_the_thread_does_not_write_the_screen(self):
        task = flow.Task('check', lambda tell, cancelled: None, lambda result: None, start=False)
        shown = dict(model.now.progress)
        worker = threading.Thread(target=task.tell, args=('render', 3, 10))
        worker.start()
        worker.join()
        self.assertEqual(model.now.progress, shown)  # not touched by the thread
        p = task.progress(model.now.progress)
        self.assertEqual((p['stage'], p['n'], p['of'], p['done'], p['total']), ('render', 3, 5, 3, 10))
        self.assertEqual(p['id'], task.ident)
        self.assertNotIn('eta', p)  # not before five frames

    def test_time_left_of_a_render(self):
        task = flow.Task('check', lambda tell, cancelled: None, lambda result: None, start=False)
        task.tell('render', 0, 100)
        task.render_at -= 10  # ten seconds for ten frames
        task.tell('render', 10, 100)
        p = task.progress(model.now.progress)
        self.assertAlmostEqual(p['eta'], 90, delta=2)
        task.tell('check')
        self.assertNotIn('eta', task.progress(p))  # an old time left does not stay on another stage

    def test_tick_takes_the_progress_of_its_own_task_only(self):
        task = flow.Task('quick', lambda tell, cancelled: time.sleep(0.3), lambda result: None)
        flow._task = task
        task.tell('measure', 1, 2)
        model.now.progress = {**model.now.progress, 'id': 'another'}
        flow._tick_once()
        self.assertEqual(model.now.progress['id'], 'another')
        model.now.progress = {**model.now.progress, 'id': task.ident}
        flow._tick_once()
        self.assertEqual(model.now.progress['stage'], 'measure')
        task.thread.join()


class Ending(Fresh):
    def run_to_end(self, task):
        task.thread.join()
        for _ in range(100):
            flow._tick_once()
            if flow._task is None:
                return
        self.fail('the task did not end')

    def test_a_task_ends_and_its_result_is_used(self):
        got = []
        self.assertTrue(flow._begin('list', lambda tell, cancelled: 42, got.append))
        self.run_to_end(flow._task)
        self.assertEqual(got, [42])
        self.assertIsNone(model.now.progress)

    def test_then_as_steps(self):
        steps = []

        def then(result):
            for i in range(3):
                steps.append(i)
                yield

        flow._begin('fix', lambda tell, cancelled: None, then)
        self.run_to_end(flow._task)
        self.assertEqual(steps, [0, 1, 2])

    def test_a_failing_fail_handler_still_shows_the_first_error(self):
        """Review 81"""

        def todo(tell, cancelled):
            raise Stop('出错', 'The first error', 'details')

        def fail(stop):
            raise RuntimeError('the handler itself')

        with mock.patch('sys.stderr', io.StringIO()):
            flow._begin('quick', todo, lambda result: None, fail)
            self.run_to_end(flow._task)
        self.assertEqual(model.now.trouble['text'], ['出错', 'The first error'])

    def test_an_error_in_blender_is_said_in_words(self):
        def then(result):
            raise ValueError('broken')

        with mock.patch('sys.stderr', io.StringIO()):
            flow._begin('list', lambda tell, cancelled: None, then)
            self.run_to_end(flow._task)
        self.assertEqual(model.now.trouble['text'], list(flow.WRONG))
        self.assertIn('ValueError: broken', model.now.trouble['details'])

    def test_a_press_while_busy_is_answered(self):
        """Review 82: not dropped without a word"""
        release = threading.Event()
        self.assertTrue(flow._begin('list', lambda tell, cancelled: release.wait(5), lambda result: None))
        first = flow._task
        self.assertFalse(flow._begin('help', lambda tell, cancelled: None, lambda result: None))
        self.assertIs(flow._task, first)
        self.assertEqual(model.now.trouble['text'], list(texts.TEXTS['busy_wait']))
        release.set()
        self.run_to_end(first)

    def test_a_task_begun_from_the_end_of_another_says_nothing(self):
        """As before: the end of a task (its then) may try another one; that is not the tasker's press"""
        tried = []
        flow._begin(
            'list',
            lambda tell, cancelled: None,
            lambda result: tried.append(flow._begin('help', lambda t, c: None, lambda r: None)),
        )
        self.run_to_end(flow._task)
        self.assertEqual(tried, [False])
        self.assertIsNone(model.now.trouble)

    def test_cancelled_is_not_an_error(self):
        flow._begin('quick', lambda tell, cancelled: time.sleep(0.1), lambda result: None)
        flow.cancel()
        self.run_to_end(flow._task)
        self.assertIsNone(model.now.trouble)


class TickErrors(Fresh):
    def test_the_same_error_is_printed_once(self):
        """Review 178: twice a second the same traceback would fill the log"""
        out = io.StringIO()

        def broken():
            raise KeyError('again')

        # the module's own state and printing are replaced, so that nothing else running in the same process (another test's thread
        # writing to stderr, an error left by an earlier test) can change the count
        with (
            mock.patch.object(flow, '_tick_once', broken),
            mock.patch.object(flow, '_tick_error', ['', 0]),
            mock.patch.object(flow, 'redraw', lambda: None),
            mock.patch.object(flow, '_task', None),
            mock.patch.object(flow.traceback, 'print_exc') as printed,
            mock.patch('sys.stdout', out),
        ):
            for _ in range(12):
                self.assertEqual(flow._tick(), 0.5)
        self.assertEqual(printed.call_count, 1)
        self.assertIn('10 times', out.getvalue())


class Heartbeat(Fresh):
    """tmp/studio-status.json from what Studio shows (status.py writes it): the timer, and its removal on closing"""

    def test_the_timer_writes_what_is_shown_and_closing_takes_it_away(self):
        import json

        with tempfile.TemporaryDirectory() as folder:
            bundle = SimpleNamespace(temp=Path(folder) / 'tmp', version={'tool': '0.8.2'})
            job = SimpleNamespace(package='p1_t001-1')
            model.now.step, model.now.progress = (
                4,
                {'kind': 'check', 'stage': 'pack', 'n': 2, 'of': 5, 'done': 0, 'total': 0},
            )
            model.now.trouble = {'text': ['没有保存成功。', 'The work could not be saved.'], 'details': ''}
            with mock.patch.object(flow, 'bundle', bundle), mock.patch.object(flow, 'job', job):
                self.assertEqual(flow._status_tick(), 3.0)
                data = json.loads((bundle.temp / 'studio-status.json').read_text('utf-8'))
                self.assertEqual(
                    {k: data[k] for k in ('pid', 'version', 'shot', 'step', 'busy', 'progress')},
                    {
                        'pid': os.getpid(),
                        'version': '0.8.2',
                        'shot': 'p1_t001-1',
                        'step': 'check',
                        'busy': 'check',
                        'progress': 0.2,
                    },
                )
                self.assertEqual(data['error'], {'zh': '没有保存成功。', 'en': 'The work could not be saved.'})
                model.now.practice = True  # a practice shot is no shot
                flow._status_tick()
                self.assertIsNone(json.loads((bundle.temp / 'studio-status.json').read_text('utf-8'))['shot'])
                with mock.patch.object(flow, 'job', None):
                    flow.leave()
                self.assertFalse((bundle.temp / 'studio-status.json').exists())

    def test_the_timer_lives_on_whatever_happens(self):
        with mock.patch.object(flow, 'bundle', None):  # nothing to write with
            self.assertEqual(flow._status_tick(), 3.0)


class Restart(Fresh):
    """Help's restart starts the folder's Start ….bat again: Start Ybtianke.bat, or Start Model3D.bat in a folder from before the name"""

    def restart(self, root):
        from model3d_studio import bundle as where, flow_help

        with mock.patch.object(flow, 'bundle', where.Bundle(root)), mock.patch.object(subprocess, 'Popen') as started:
            flow_help.restart_now()
        return [c.args[0] for c in started.call_args_list]

    def test_the_new_name_first_then_the_old_one(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            self.assertEqual(self.restart(root), [], 'nothing to start: Studio only closes')
            (root / 'Start Model3D.bat').write_text('old')
            self.assertIn('Start Model3D.bat', self.restart(root)[0])
            (root / 'Start Ybtianke.bat').write_text('new')
            self.assertIn('Start Ybtianke.bat', self.restart(root)[0])


class Shot(unittest.TestCase):
    """Review 94 and 18"""

    def test_every_field_of_a_shot_is_a_declared_one(self):
        fresh = model.Model()
        for name in model.Model.SHOT:
            self.assertTrue(hasattr(fresh, name), name)

    def test_reset_shot_clears_the_shot_and_keeps_the_session(self):
        m = model.Model()
        m.cards, m.card, m.report, m.people, m.compare, m.resume_at = (
            [1, 2],
            1,
            {'x': 1},
            ['p'],
            {'i': 0},
            {'identity': []},
        )
        m.anchor, m.trail, m.video_identity = ('a', 'b'), [1], 'abc'
        m.favorites, m.recent, m.shots, m.restart, m.first = ['f'], ['r'], ['s'], '1.2', True
        m.reset_shot()
        self.assertEqual((m.cards, m.card, m.report, m.people, m.compare, m.resume_at), ([], 0, None, [], None, None))
        self.assertEqual((m.anchor, m.trail, m.video_identity), ((None, None), [], ''))
        self.assertEqual((m.favorites, m.recent, m.shots, m.restart, m.first), (['f'], ['r'], ['s'], '1.2', True))

    def test_lists_are_not_shared_after_a_reset(self):
        a, b = model.Model(), model.Model()
        a.reset_shot()
        a.trail.append(1)
        self.assertEqual(b.trail, [])

    def test_open_card(self):
        m = model.Model()
        self.assertIsNone(m.open_card)
        m.cards = ['a', 'b']
        m.card = 1
        self.assertEqual(m.open_card, 'b')
        m.card = 2  # the list became shorter
        self.assertIsNone(m.open_card)
        m.card = -1
        self.assertIsNone(m.open_card)


class Helpers(Fresh):
    def test_this_pc_holds_no_name(self):
        """Review 63"""
        with mock.patch.dict(os.environ, {'COMPUTERNAME': 'ALICE-PC'}):
            sign = flow.this_pc()
        self.assertEqual(len(sign), 12)
        self.assertNotIn('ALICE', sign.upper())

    def test_practice_copies_of_ended_studios_go(self):
        """Review 93"""
        ended = subprocess.Popen([sys.executable, '-c', 'pass'])
        ended.wait()
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder / str(os.getpid()) / 'shot').mkdir(parents=True)
            (folder / str(ended.pid) / 'shot').mkdir(parents=True)
            (folder / 'notes').mkdir()
            flow.clear_practice(folder)
            self.assertEqual(sorted(p.name for p in folder.iterdir()), sorted([str(os.getpid()), 'notes']))

    def test_before_preparation_is_copied_whole_once(self):
        """Review 77"""
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            blend = folder / 'work.blend'
            blend.write_bytes(b'x' * 1000)
            j = SimpleNamespace(work_dir=folder, blend=blend, state={})
            flow.keep_before_preparation(j)
            before = folder / 'before-preparation.blend'
            self.assertEqual(before.read_bytes(), b'x' * 1000)
            blend.write_bytes(b'y')
            flow.keep_before_preparation(j)  # there already: the first one stays
            self.assertEqual(before.stat().st_size, 1000)
            self.assertEqual([p.name for p in folder.glob('*.part')], [])
            j.state['people'] = []
            before.unlink()
            flow.keep_before_preparation(j)  # prepared already: nothing to keep
            self.assertFalse(before.exists())

    def test_settings_are_read_again_only_when_changed(self):
        """Review 189"""
        with tempfile.TemporaryDirectory() as folder:
            bundle = SimpleNamespace(settings=Path(folder))
            path = Path(folder) / 'studio.json'
            path.write_text('{"coached": true}', 'utf-8')
            with (
                mock.patch.object(flow, 'bundle', bundle),
                mock.patch.object(flow.jobs, 'read_json', wraps=flow.jobs.read_json) as read,
            ):
                flow._settings[:] = [None, {}]
                self.assertEqual(flow.settings(), {'coached': True})
                flow.settings()['coached'] = False  # a copy: what is kept is not changed by the caller
                self.assertEqual(flow.settings(), {'coached': True})
                self.assertEqual(read.call_count, 1)
                path.write_text('{"coached": false, "x": 1}', 'utf-8')
                os.utime(path, ns=(time.time_ns() + 10**9, time.time_ns() + 10**9))
                self.assertEqual(flow.settings(), {'coached': False, 'x': 1})
                self.assertEqual(read.call_count, 2)

    def test_open_file_says_what_went_wrong(self):
        """Review 180"""
        with mock.patch.object(flow.os, 'startfile', side_effect=OSError('no program'), create=True):
            self.assertFalse(flow.open_file('C:/nothing/here.png'))
        self.assertEqual(model.now.trouble['text'], list(texts.TEXTS['cannot_open_file']))

    def test_frame_pictures_are_pruned(self):
        """Review 134"""
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            for i in range(8):
                p = folder / f'ref-{i}.jpg'
                p.write_bytes(b'j')
                os.utime(p, (1000 + i, 1000 + i))
            (folder / 'other.jpg').write_bytes(b'j')
            desk.prune_refs(folder, keep=3)
            self.assertEqual(
                sorted(p.name for p in folder.iterdir()), ['other.jpg', 'ref-5.jpg', 'ref-6.jpg', 'ref-7.jpg']
            )


class Look(unittest.TestCase):
    """Review 140: what Studio changes in Blender's preferences is put back"""

    def test_restore(self):
        view, theme = SimpleNamespace(ui_scale=1.0, show_splash=True), SimpleNamespace(wire=(0.0, 0.0, 0.0))
        look.change(view, 'ui_scale', 1.2)
        look.change(view, 'ui_scale', 1.5)  # the first value is the one kept
        look.change(theme, 'wire', (0.2, 0.95, 1))
        look.change(view, 'show_splash', False)
        self.assertEqual((view.ui_scale, theme.wire, view.show_splash), (1.5, (0.2, 0.95, 1), False))
        look.restore_look()
        self.assertEqual((view.ui_scale, theme.wire, view.show_splash), (1.0, (0.0, 0.0, 0.0), True))
        look.restore_look()  # twice: nothing more happens
        self.assertEqual(view.ui_scale, 1.0)


if __name__ == '__main__':
    unittest.main()
