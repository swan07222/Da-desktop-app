"""now.json for the Model3D app: only the agreed keys, written whole, on a change and as a heartbeat while there is input"""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

# the source file itself (no bpy in it), also before the built folder has it
SOURCE = Path(__file__).resolve().parents[1] / 'addon/model3d_studio/nowfile.py'
spec = importlib.util.spec_from_file_location('m3d_nowfile_test', SOURCE)
nowfile = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nowfile)


class Clock:
    def __init__(self):
        self.t = 1_800_000_000.0

    def __call__(self):
        return self.t


class NowFile(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix='工具 ')
        self.addCleanup(holder.cleanup)
        self.folder = Path(holder.name) / 'app' / 'settings'
        self.clock = Clock()
        self.now = nowfile.Now(self.folder, self.clock)

    def read(self):
        return json.loads((self.folder / 'now.json').read_text('utf-8'))

    def test_only_the_agreed_keys(self):
        self.now.set(package='p1_t001-1', step=2)
        data = self.read()
        self.assertEqual(set(data), {'package', 'step', 'checking', 'check', 'active', 'at'})
        self.assertEqual((data['package'], data['step'], data['checking'], data['check'], data['active']), ('p1_t001-1', 'prepare', False, None, False))
        self.assertEqual(list(self.folder.iterdir()), [self.folder / 'now.json'])      # no part file left behind

    def test_steps_by_number_and_name(self):
        for step, name in ((1, 'choose'), (2, 'prepare'), (3, 'work'), (4, 'check'), ('work', 'work')):
            self.now.set(step=step)
            self.assertEqual(self.read()['step'], name)
        self.now.set(step=9)
        self.assertEqual(self.read()['step'], 'work')

    def test_written_only_on_change(self):
        self.assertIsNotNone(self.now.set(package='p1_t001-1', step=3))
        self.assertIsNone(self.now.set(package='p1_t001-1', step=3))
        self.assertIsNone(self.now.beat())                     # no input: no heartbeat
        self.assertIsNotNone(self.now.set(checking=True))
        self.assertTrue(self.read()['checking'])

    def test_heartbeat_while_active(self):
        self.now.set(package='p1_t001-1', step=3)
        self.now.touch()
        self.assertTrue(self.now.beat()['active'])             # active turned on: a change
        self.clock.t += 30
        self.now.touch()
        self.assertIsNone(self.now.beat())                     # not a minute yet
        self.clock.t += 31
        self.assertIsNotNone(self.now.beat())                  # the minute's heartbeat
        self.clock.t += nowfile.ACTIVE + 1
        self.assertFalse(self.now.beat()['active'])            # two minutes without input
        self.clock.t += 600
        self.assertIsNone(self.now.beat())                     # idle: nothing more

    def test_check_result_and_another_shot(self):
        self.now.set(package='p1_t001-1', step=4, checking=True)
        result = {'outcome': 'passed', 'score': 4.5, 'started': '2026-12-17T10:00:00', 'zip': 'secret.zip', 'details': 'C:\\path',
                  'findings': [{'level': 'warn', 'id': 'x', 'msg': 'a'}, {'level': 'fail', 'id': 'y', 'msg': 'b'}, {'level': 'info', 'id': 'z', 'msg': 'c'}]}
        self.now.set(checking=False, check=nowfile.check_of(result))
        check = self.read()['check']
        self.assertEqual(check, {'outcome': 'passed', 'score': 4.5, 'parts': {'fail': 1, 'warn': 1}, 'at': '2026-12-17T10:00:00'})
        self.now.set(package='p2_t002-1')
        self.assertIsNone(self.read()['check'])                # another shot: not that shot's score

    def test_leave_and_disabled(self):
        self.now.touch()
        self.now.set(package='p1_t001-1')
        self.assertFalse(self.now.leave()['active'])
        quiet = nowfile.Now(self.folder / 'other', self.clock)
        quiet.enabled = False
        self.assertIsNone(quiet.set(package='p1_t001-1'))
        self.assertFalse((self.folder / 'other' / 'now.json').exists())

    def test_tell_without_tracker_does_nothing(self):
        nowfile.tracker = None
        nowfile.tell(checking=True)
        self.assertFalse((self.folder / 'now.json').exists())

    def test_open_request(self):
        self.folder.mkdir(parents=True)
        (self.folder / 'open.json').write_text(json.dumps({'package': 'p1_t001-1', 'at': 1}), 'utf-8')
        self.assertEqual(nowfile.read_open(self.folder), 'p1_t001-1')
        self.assertFalse((self.folder / 'open.json').exists())
        self.assertEqual(nowfile.read_open(self.folder), '')
        (self.folder / 'open.json').write_text('{bad', 'utf-8')
        self.assertEqual(nowfile.read_open(self.folder), '')

    def test_open_at_the_problem(self):
        """The app may add the problem to stand on (a finding id) and a frame; only well-formed values are taken"""
        self.folder.mkdir(parents=True)
        file = self.folder / 'open.json'
        file.write_text(json.dumps({'package': 'p1_t001-1', 'at': 'x', 'card': 'foot_slide', 'frame': 137}), 'utf-8')
        self.assertEqual(nowfile.read_request(self.folder), {'package': 'p1_t001-1', 'card': 'foot_slide', 'frame': 137})
        self.assertFalse(file.exists())
        file.write_text(json.dumps({'package': 'p1_t001-1', 'at': 'x'}), 'utf-8')           # an app that asks for no place
        self.assertEqual(nowfile.read_request(self.folder), {'package': 'p1_t001-1', 'card': None, 'frame': None})
        for bad in ({'card': '../x'}, {'card': 'A B'}, {'card': ''}, {'card': 7}, {'card': 'a' * 61}, {'frame': -1}, {'frame': 1.5}, {'frame': True}, {'frame': '3'}, {'frame': 10 ** 9}):
            file.write_text(json.dumps({'package': 'p1_t001-1', **bad}), 'utf-8')
            self.assertEqual(nowfile.read_request(self.folder), {'package': 'p1_t001-1', 'card': None, 'frame': None}, bad)
        for bad in ('[]', '{}', json.dumps({'package': 5}), json.dumps({'package': ''}), json.dumps({'package': 'x' * 121})):
            file.write_text(bad, 'utf-8')
            self.assertIsNone(nowfile.read_request(self.folder), bad)
            self.assertFalse(file.exists(), 'taken away even when it is not usable')
        file.write_text(json.dumps({'package': 'p1_t001-1', 'card': 'foot_slide'}), 'utf-8')
        self.assertEqual(nowfile.read_open(self.folder), 'p1_t001-1')                      # the old reader still gets the shot


if __name__ == '__main__':
    unittest.main()
