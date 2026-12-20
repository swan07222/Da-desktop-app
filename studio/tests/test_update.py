"""Offline updates: the signature against RFC 8032's own examples, and the cases test_support does not cover (a key rotation, an
update gone back from, a malformed or mismatched update.json, a clean-up that fails after the swap, recover.py run alone)"""

import contextlib
import io
import json
from pathlib import Path
import shutil
import unittest
from unittest import mock
import zipfile

from model3d_studio import recovery, signature, update
from model3d_studio.jobs import sha256

import test_support

KEY = test_support.KEY
OTHER = bytes(range(32, 64))

# RFC 8032 section 7.1, tests 1 to 3: secret key, public key, message, signature
VECTORS = (
    (
        '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
        'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
        '',
        'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    ),
    (
        '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
        '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
        '72',
        '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
    ),
    (
        'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7',
        'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
        'af82',
        '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
    ),
)


class Signature(unittest.TestCase):
    def test_rfc8032_examples(self):
        for secret, public, message, signed in VECTORS:
            secret, public, message, signed = (bytes.fromhex(x) for x in (secret, public, message, signed))
            with self.subTest(public=public.hex()[:8]):
                self.assertEqual(signature.public_key(secret), public)
                self.assertEqual(signature.sign(secret, message), signed)
                self.assertTrue(signature.verify(public, message, signed))

    def test_changed_signature_message_or_key_fails(self):
        _, public, message, signed = (bytes.fromhex(x) for x in VECTORS[2])
        for i in (0, 31, 32, 63):
            bad = bytearray(signed)
            bad[i] ^= 1
            self.assertFalse(signature.verify(public, message, bytes(bad)), i)
        self.assertFalse(signature.verify(public, message + b'\0', signed))
        self.assertFalse(signature.verify(bytes.fromhex(VECTORS[0][1]), message, signed))
        # s at or past the group order is refused (else a second valid signature could be made from each one)
        s = int.from_bytes(signed[32:], 'little') + signature.L
        self.assertFalse(signature.verify(public, message, signed[:32] + s.to_bytes(32, 'little')))
        self.assertFalse(signature.verify(public, message, signed[:63]))


class More(unittest.TestCase):
    setUp, write, read, make = (
        test_support.Updates.setUp,
        test_support.Updates.write,
        test_support.Updates.read,
        test_support.Updates.make,
    )

    def problem(self, file):
        found = [f for f in update.look(self.bundle) if f.file == file]
        self.assertEqual(len(found), 1)
        self.assertIsNone(update.offered(self.bundle))
        return found[0].problem

    def signed_zip(self, listed, files, name='studio-update-0.5.0.zip', key=KEY):
        """An update with this exact update.json (bytes) and these app/ files"""
        file = self.root / name
        with zipfile.ZipFile(file, 'w') as z:
            z.writestr('update.json', listed)
            z.writestr('update.sig', signature.sign(key, listed).hex())
            for rel, data in files.items():
                z.writestr(f'app/{rel}', data)
        return file

    def test_a_second_trusted_key_is_accepted_and_an_unlisted_one_is_not(self):
        with mock.patch.dict(update.TRUSTED, {'next': signature.public_key(OTHER)}):
            self.make(key=OTHER)
            self.assertEqual(update.offered(self.bundle).version, '0.5.0')
        self.assertIn('not signed', self.problem(self.root / 'studio-update-0.5.0.zip').en)

    def test_malformed_update_json_is_refused_not_a_crash(self):
        for listed in (
            b'[1, 2]',
            b'"text"',
            b'{"schema": 1, "version": "0.5.0", "files": []}',
            json.dumps(
                {
                    'schema': 1,
                    'version': '../0.5',
                    'blender': '5.3.0',
                    'ffmpeg': '8.1.2',
                    'files': {'studio.py': '0' * 64},
                }
            ).encode(),
        ):
            with self.subTest(listed=listed[:30]):
                file = self.signed_zip(listed, {'studio.py': 's'})
                self.assertIn('not complete', self.problem(file).en)
                file.unlink()

    def test_an_update_without_a_part_it_replaces_is_refused(self):
        file = self.make(
            files={
                'version.json': json.dumps({'tool': '0.5.0', 'blender': '5.3.0', 'ffmpeg': '8.1.2'}),
                'addon/model3d_studio/a.py': 'new a',
                'skills/qc/rules.py': 'r',
                'studio.py': 's',
                'SOURCES.txt': 'x',
            }
        )
        problem = self.problem(file)
        self.assertIn('not complete', problem.en)
        self.assertIn('scripts', problem.details)

    def test_version_json_must_say_what_update_json_says(self):
        for shipped in (
            {'tool': '0.6.0', 'blender': '5.3.0', 'ffmpeg': '8.1.2'},
            {'tool': '0.5.0', 'blender': '5.3.0', 'ffmpeg': '9.0'},
        ):
            with self.subTest(shipped=shipped):
                file = self.make(files={**self.files(), 'version.json': json.dumps(shipped)})
                self.assertIn('does not match', self.problem(file).details)
                file.unlink()

    def files(self):
        return {
            'version.json': json.dumps({'tool': '0.5.0', 'blender': '5.3.0', 'ffmpeg': '8.1.2'}),
            'addon/model3d_studio/a.py': 'new a',
            'skills/qc/rules.py': 'new rules',
            'scripts/startup/x.py': 'x',
            'sample/p.txt': 'p',
            'guide/guide-en.html': 'g',
            'studio.py': 's',
            'SOURCES.txt': 'src',
        }

    def test_gone_back_from_is_not_offered_again_unless_asked_or_copied_anew(self):
        file = self.make()
        update.install(self.bundle, update.offered(self.bundle))
        self.assertEqual(update.go_back(self.bundle), '0.4.0')
        self.assertIsNone(update.offered(self.bundle), 'no loop: install, go back, install')
        found = [f for f in update.look(self.bundle) if f.file == file][0]
        self.assertTrue(found.declined)
        self.assertIn('went back from 0.5.0', found.problem.en)
        self.assertEqual(
            update.offered(self.bundle, declined_too=True).version, '0.5.0', 'studio.bat update asks for it'
        )
        # copied in again (a new file): offered again
        data = file.read_bytes()
        file.unlink()
        file.write_bytes(data)
        with mock.patch.object(update, '_identity', lambda f: [f.name, f.stat().st_size, 'copied again']):
            self.assertEqual(update.offered(self.bundle).version, '0.5.0')
        # a newer one is offered at once
        self.make(
            version='0.6.0',
            files={
                **self.files(),
                'version.json': json.dumps({'tool': '0.6.0', 'blender': '5.3.0', 'ffmpeg': '8.1.2'}),
            },
        )
        self.assertEqual(update.offered(self.bundle).version, '0.6.0')

    def test_a_failed_clean_up_after_the_swap_still_counts_as_installed(self):
        self.make()
        real = shutil.rmtree

        def busy(path, ignore_errors=False, **kwargs):
            if Path(path).name == recovery.SPARE:  # Windows holds a file in it: nothing is deleted
                if ignore_errors:
                    return None
                raise PermissionError(32, 'in use')
            return real(path, ignore_errors=ignore_errors, **kwargs)

        update.install(self.bundle, update.offered(self.bundle))  # a previous/ to make a spare of
        self.make(
            version='0.6.0',
            files={
                **self.files(),
                'version.json': json.dumps({'tool': '0.6.0', 'blender': '5.3.0', 'ffmpeg': '8.1.2'}),
            },
        )
        with mock.patch.object(shutil, 'rmtree', busy), mock.patch.object(Path, 'rename', self._rename_except_spare()):
            self.assertEqual(update.install(self.bundle, update.offered(self.bundle)), '0.6.0')
        self.assertEqual(self.bundle.version['tool'], '0.6.0')
        self.assertFalse((self.bundle.app / recovery.JOURNAL).exists(), 'the swap is finished')
        self.assertTrue((self.bundle.app / recovery.SPARE).exists(), 'held by Windows: left for later')
        # the next start, or the next swap, drops what was left
        recovery.recover(self.bundle.app)
        self.assertFalse(any(p.name.startswith('.update-') for p in self.bundle.app.iterdir()))

    def _rename_except_spare(self):
        real = Path.rename

        def rename(path, target):
            if path.name == recovery.SPARE:
                raise PermissionError(32, 'in use')
            return real(path, target)

        return rename

    def test_recover_alone_tells_and_logs_when_it_cannot(self):
        app = self.bundle.app
        (app / recovery.JOURNAL).write_text('not json', 'utf-8')
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(recovery.main(app), 1)
        self.assertIn('The last update did not finish', out.getvalue())
        self.assertIn('JSONDecodeError', (app / 'settings' / recovery.LOG).read_text('utf-8'))
        (app / recovery.JOURNAL).write_text('[1]', 'utf-8')
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(recovery.main(app), 1, 'a journal of the wrong form')
        (app / recovery.JOURNAL).unlink()
        self.assertEqual(recovery.main(app), 0)

    def test_update_json_records_the_key(self):
        listed = json.dumps(
            {
                'schema': 1,
                'version': '0.5.0',
                'blender': '5.3.0',
                'ffmpeg': '8.1.2',
                'key': 'test',
                'files': {rel: sha256(self._scratch(rel, text)) for rel, text in self.files().items()},
            }
        ).encode()
        file = self.signed_zip(listed, self.files())
        self.assertEqual(update.read(self.bundle, file)[0], '0.5.0')
        self.assertEqual(update.signer(listed, signature.sign(KEY, listed)), 'test')

    def _scratch(self, rel, text):
        p = self.root / 'scratch2' / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, 'utf-8')
        return p


if __name__ == '__main__':
    unittest.main()
