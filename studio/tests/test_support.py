"""Offline update (signed, all or nothing, Go back) and the help file (no personal folder names, video and work only when ticked)"""

import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest import mock
import zipfile

from model3d_studio import helpfile, signature, update
from model3d_studio.bundle import Bundle
from model3d_studio.jobs import sha256
from model3d_studio.packcheck import Stop

KEY = bytes(range(32))  # a test key; the tool's real one is not used here


class Updates(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix='工具 ')
        self.addCleanup(holder.cleanup)
        self.root = Path(holder.name)
        self.bundle = Bundle(self.root)
        self.write('version.json', json.dumps({'tool': '0.4.0', 'blender': '5.3.0', 'ffmpeg': '8.1.2'}))
        self.write('addon/model3d_studio/a.py', 'old a')
        self.write('addon/model3d_studio/gone.py', 'only in the old one')
        self.write('skills/qc/rules.py', 'old rules')
        self.write('blender/blender.exe', 'blender')
        self.write('settings/studio.json', '{}')
        patch = mock.patch.dict(update.TRUSTED, {'test': signature.public_key(KEY)}, clear=True)
        patch.start()
        self.addCleanup(patch.stop)

    def write(self, rel, text):
        p = self.root / 'app' / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, 'utf-8')

    def read(self, rel):
        return (self.root / 'app' / rel).read_text('utf-8')

    def make(self, version='0.5.0', files=None, blender='5.3.0', key=KEY, extra=None, listed_extra=None, tamper=None):
        files = files or {
            'version.json': json.dumps({'tool': version, 'blender': blender, 'ffmpeg': '8.1.2'}),
            'addon/model3d_studio/a.py': 'new a',
            'skills/qc/rules.py': 'new rules',
            'scripts/startup/x.py': 'x',
            'sample/p.txt': 'p',
            'guide/guide-en.html': 'g',
            'studio.py': 's',
            'SOURCES.txt': 'src',
        }
        hashes = {}
        for rel, text in {**files, **(listed_extra or {})}.items():
            p = self.root / 'scratch' / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text, 'utf-8')
            hashes[rel] = sha256(p)
        listed = json.dumps(
            {'schema': 1, 'version': version, 'blender': blender, 'ffmpeg': '8.1.2', 'files': hashes}
        ).encode()
        file = self.root / f'studio-update-{version}.zip'
        with zipfile.ZipFile(file, 'w') as z:
            z.writestr('update.json', listed)
            z.writestr('update.sig', signature.sign(key, listed).hex())
            for rel, text in files.items():
                z.writestr(f'app/{rel}', tamper if tamper and rel.endswith('a.py') else text)
            for name, text in (extra or {}).items():
                z.writestr(name, text)
        return file

    def test_install_keeps_the_version_before_and_go_back_returns(self):
        self.make()
        found = update.offered(self.bundle)
        self.assertEqual(found.version, '0.5.0')
        update.install(self.bundle, found)
        self.assertEqual(self.read('addon/model3d_studio/a.py'), 'new a')
        self.assertEqual(self.read('skills/qc/rules.py'), 'new rules')
        self.assertFalse((self.root / 'app/addon/model3d_studio/gone.py').exists(), 'the add-on is replaced as a whole')
        self.assertEqual(self.read('blender/blender.exe'), 'blender', 'Blender is never touched')
        self.assertEqual(self.read('settings/studio.json'), '{}', 'settings are kept')
        self.assertEqual(update.previous(self.bundle), '0.4.0')
        self.assertIsNone(update.offered(self.bundle), 'nothing newer to offer')
        self.assertEqual(update.go_back(self.bundle), '0.4.0')
        self.assertEqual(self.read('addon/model3d_studio/a.py'), 'old a')
        self.assertEqual(self.read('addon/model3d_studio/gone.py'), 'only in the old one')
        self.assertEqual(update.previous(self.bundle), '0.5.0', 'and back again the same way')
        self.assertEqual(update.go_back(self.bundle), '0.5.0')
        self.assertEqual(self.read('addon/model3d_studio/a.py'), 'new a')
        self.assertFalse(any(p.name.startswith('.update-') for p in (self.root / 'app').iterdir()))

    def test_failed_rollback_preserves_both_versions(self):
        self.make()
        update.install(self.bundle, update.offered(self.bundle))
        app = self.bundle.app
        rename = Path.rename
        for locked in (app / 'addon', app / 'previous/skills', app / update.UNDO):

            def fail_one(path, target):
                if path == locked:
                    raise PermissionError('in use')
                return rename(path, target)

            with self.subTest(locked=locked), mock.patch.object(Path, 'rename', fail_one), self.assertRaises(Stop):
                update.go_back(self.bundle)
            self.assertEqual(self.read('addon/model3d_studio/a.py'), 'new a')
            self.assertEqual(self.read('previous/addon/model3d_studio/a.py'), 'old a')
            self.assertEqual(update.previous(self.bundle), '0.4.0')
        self.assertEqual(update.go_back(self.bundle), '0.4.0')

    def refused(self, file, words):
        found = [f for f in update.look(self.bundle) if f.file == file]
        self.assertEqual(len(found), 1)
        self.assertIsNotNone(found[0].problem, file.name)
        self.assertIn(words, found[0].problem.en)
        self.assertIsNone(update.offered(self.bundle))
        self.assertEqual(self.read('addon/model3d_studio/a.py'), 'old a', 'nothing changed')

    def test_interrupted_install_and_rollback_replay(self):
        from model3d_studio import recovery

        self.make()
        found = update.offered(self.bundle)
        app = self.bundle.app
        rename = Path.rename

        def interrupt(path, target):
            rename(path, target)
            if target == app / 'addon':
                raise KeyboardInterrupt()

        for old, operation in [
            ('old a', lambda: update.install(self.bundle, found)),
            ('new a', lambda: update.go_back(self.bundle)),
        ]:
            with mock.patch.object(Path, 'rename', interrupt), self.assertRaises(KeyboardInterrupt):
                operation()
            recovery.recover(app)
            recovery.recover(app)
            self.assertEqual(self.read('addon/model3d_studio/a.py'), old)
            operation()
        self.assertEqual(self.read('addon/model3d_studio/a.py'), 'old a')

    def test_wrong_key(self):
        self.refused(self.make(key=bytes(32)), 'not signed')

    def test_changed_file(self):
        file = self.make(tamper='evil a')
        self.assertIsNone(update.look(self.bundle)[0].problem, 'the list itself is signed and good')
        with self.assertRaises(Stop):
            update.install(self.bundle, update.offered(self.bundle))
        self.assertEqual(self.read('addon/model3d_studio/a.py'), 'old a')
        self.assertFalse((self.root / 'app' / update.STAGING).exists())
        file.unlink()

    def test_file_not_in_the_signed_list(self):
        self.refused(self.make(extra={'app/addon/model3d_studio/b.py': 'unsigned'}), 'not signed')

    def test_tools_handed_out_accept_what_an_update_holds(self):
        # 0.5.0 (the first tool that takes updates) accepts only these names; an update with any other is refused there
        self.assertEqual(set(update.FOLDERS), {'addon', 'skills', 'scripts', 'sample', 'guide'})
        self.assertEqual(set(update.FILES), {'studio.py', 'version.json', 'SOURCES.txt'})

    def test_blender_or_ffmpeg_cannot_be_replaced(self):
        files = {'version.json': json.dumps({'tool': '0.5.0', 'blender': '5.3.0'}), 'blender/blender.exe': 'evil'}
        self.refused(self.make(files=files), 'must not change')

    def test_path_out_of_the_folder(self):
        files = {'version.json': '{}', 'addon/../../x.py': 'evil'}
        self.refused(self.make(files=files), 'must not change')

    def test_other_blender(self):
        self.refused(self.make(blender='5.4.0'), 'Blender 5.4.0')

    def test_listed_file_missing(self):
        self.refused(self.make(listed_extra={'addon/model3d_studio/c.py': 'missing'}), 'not complete')

    def test_older_is_not_offered(self):
        self.make(version='0.3.9')
        self.assertIsNone(update.offered(self.bundle))
        self.assertIsNone(update.look(self.bundle)[0].problem)

    def test_real_key_is_the_one_the_build_signs_with(self):
        # the key lives outside the app's repository: Model3D/private/studio-signing (or MODEL3D_UPDATE_KEY)
        secret = Path(
            os.environ.get('MODEL3D_UPDATE_KEY')
            or Path(__file__).resolve().parents[3] / 'private' / 'studio-signing' / 'update-key.secret'
        )
        if not secret.is_file():
            self.skipTest('no signing key on this PC')
        self.assertEqual(
            signature.public_key(bytes.fromhex(secret.read_text().strip())).hex(),
            'c7f9f2ac4818de43b7d7923ddfeb8275c9de44e261486e0a6f8312c30422f171',
        )


class HelpFile(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix='Zhang San 工具 ')
        self.addCleanup(holder.cleanup)
        self.root = Path(holder.name)
        self.bundle = Bundle(self.root)
        (self.root / 'app/settings').mkdir(parents=True)
        (self.root / 'app/version.json').write_text(
            json.dumps({'tool': '0.4.0', 'blender': '5.3.0', 'sha256': {'x': 'y'}, 'sizes': {}})
        )
        (self.root / 'app/settings/studio.json').write_text(
            json.dumps({'language': 'zh', 'last': str(self.root / 'jobs')})
        )
        job = self.root / 'jobs/p1_t001-1'
        (job / 'work/checks/c1/logs').mkdir(parents=True)
        (job / 'target').mkdir()
        (job / 'target/original.mp4').write_bytes(b'video')
        (job / 'work/p1_t001-1.blend').write_bytes(b'blend')
        (job / 'job.json').write_text('{"schema": 1}')
        (job / 'work/checks/c1/result.json').write_text(json.dumps({'outcome': 'problems'}))
        home = os.environ.get('USERPROFILE', 'C:\\Users\\someone')
        (job / 'work/checks/c1/logs/render.log').write_text(
            f'opened {job}\\work\\x.blend\nhome {home}\\Desktop\nalso {str(self.root).replace(chr(92), "/")}/tmp',
            'utf-8',
        )
        (self.root / 'tmp/c2').mkdir(parents=True)
        (self.root / 'tmp/c2/blender.crash.txt').write_text('crash in ' + str(self.root))
        self.job = SimpleNamespace(folder=job, video=job / 'target/original.mp4', blend=job / 'work/p1_t001-1.blend')

    def names_and_text(self, file):
        with zipfile.ZipFile(file) as z:
            return z.namelist(), '\n'.join(z.read(n).decode('utf-8', 'replace') for n in z.namelist())

    def test_no_folder_names_and_no_video_or_work_unless_ticked(self):
        file = helpfile.make(self.bundle, self.job, extra={'step': 4})
        self.assertEqual(file.parent, self.root / 'help')
        names, text = self.names_and_text(file)
        for want in (
            'versions.json',
            'settings/studio.json',
            'shots.json',
            'shot/job.json',
            'shot/checks/c1/result.json',
            'now.json',
            'READ-ME.txt',
        ):
            self.assertIn(want, names)
        self.assertTrue(
            any(n.endswith('render.log') for n in names) and any(n.endswith('blender.crash.txt') for n in names), names
        )
        self.assertNotIn('Zhang San', text)
        self.assertNotIn(str(self.root), text)
        self.assertNotIn(os.environ.get('USERPROFILE', 'C:\\Users\\someone'), text)
        self.assertIn('<tool folder>', text)
        self.assertNotIn('"sha256"', text, 'the long hash lists are left out')
        self.assertFalse(any(n.endswith(('.mp4', '.blend')) for n in names))
        names, _ = self.names_and_text(helpfile.make(self.bundle, self.job, video=True, blend=True))
        self.assertIn('shot/target/original.mp4', names)
        self.assertIn('shot/work/p1_t001-1.blend', names)

    def test_without_a_shot(self):
        names, _ = self.names_and_text(helpfile.make(self.bundle))
        self.assertIn('versions.json', names)
        self.assertFalse(any(n.startswith('shot/') for n in names))


if __name__ == '__main__':
    unittest.main()
