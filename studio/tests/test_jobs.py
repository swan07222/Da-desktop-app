import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile

from model3d_studio import jobs
from model3d_studio.packcheck import Stop

P = 'p0a1b2c3d_t001-1'


class Jobs(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory(prefix='工具 ')
        self.addCleanup(holder.cleanup)
        self.dir = Path(holder.name)

    def make(self, facts=None, package=P):
        f = self.dir / package
        (f / 'target').mkdir(parents=True)
        (f / 'target/original.mp4').write_bytes(b'video')
        (f / 'start.blend').write_bytes(b'blend')
        if facts is not None:
            (f / 'job.json').write_text(json.dumps({'schema': 1, 'package': package, **facts}), 'utf-8')
        return jobs.Job(f)

    def zip(self, names, file='batch-1.zip'):
        with zipfile.ZipFile(self.dir / file, 'w') as z:
            for n, data in names.items():
                z.writestr(n, data)
        return self.dir / file

    def test_good_job_and_status(self):
        job = self.make(
            {'fps': '24000/1001', 'frames': 10, 'width': 1920, 'height': 1080, 'characters': 2, 'fix': False}
        )
        self.assertIsNone(job.problem)
        self.assertEqual(job.status, 'new')
        job.open_copy()
        self.assertEqual(job.status, 'working')
        for outcome, status in (('problems', 'problems'), ('passed', 'ready'), ('unfinished', 'working')):
            job.save_state(last={'outcome': outcome, 'stamp': job.stamp()})
            self.assertEqual(job.status, status)
        job.save_state(last={'outcome': 'passed', 'stamp': job.stamp()})
        job.blend.write_bytes(b'changed since')
        self.assertEqual(job.status, 'working', 'a ZIP of older work is not this work')

    def test_start_is_never_overwritten_nor_work_made_again(self):
        job = self.make({})
        job.open_copy().write_bytes(b'my work')
        self.assertEqual(job.open_copy().read_bytes(), b'my work')
        self.assertEqual((job.folder / 'start.blend').read_bytes(), b'blend')

    def test_bad_facts(self):
        for i, facts in enumerate(
            (
                {'schema': 2},
                {'package': 'p9_t001-1'},
                {'frames': '10'},
                {'frames': True},
                {'fps': '24/0'},
                {'width': -4},
                {'sha256': {'start': 'x'}},
                {'sha256': {'../x': 'a' * 64}},
                {'fix': 'yes'},
            )
        ):
            job = self.make(facts, f'p{i}_t001-1')
            self.assertEqual(job.status, 'broken', facts)
            with self.assertRaises(Stop):
                job.open_copy()

    def test_a_job_for_a_newer_tool_or_another_qc_is_refused(self):
        self.addCleanup(lambda: jobs.OWN.clear())
        jobs.OWN.update({'tool': '0.4.0', 'qc': '0.9.7'})
        cases = {
            'p1_t001-1': ({'min_tool_version': '0.4.0', 'qc_version': '0.9.7'}, None),
            'p2_t001-1': ({'min_tool_version': '0.10.0'}, 'newer'),
            'p3_t001-1': ({'qc_version': '0.9.8'}, 'QC'),
            'p4_t001-1': ({'min_tool_version': '0.3.9', 'qc_version': '0.9.7'}, None),
        }
        for package, (facts, why) in cases.items():
            job = self.make(facts, package)
            if why is None:
                self.assertIsNone(job.problem, package)
            else:
                self.assertEqual(job.status, 'broken', package)
                self.assertIn(why, job.problem.en)

    def test_invalid_check_record_does_not_mark_a_shot_ready(self):
        job = self.make()
        job.open_copy()
        job.save_state(last=['damaged'])
        self.assertEqual(job.status, 'working')

    def test_damaged_start_is_refused(self):
        job = self.make({'sha256': {'start': 'a' * 64}})
        with self.assertRaises(Stop):
            job.open_copy()
        self.assertFalse(job.blend.exists())

    def test_folder_that_leads_outside_is_not_followed(self):
        job = self.make({})
        (job.folder / 'target/original.mp4').unlink()
        (job.folder / 'target').rmdir()
        outside = self.dir / 'outside'
        outside.mkdir()
        (outside / 'original.mp4').write_bytes(b'x')
        if subprocess.run(
            ['cmd', '/c', 'mklink', '/J', str(job.folder / 'target'), str(outside)], capture_output=True
        ).returncode:
            self.skipTest('no junctions here')
        self.assertIsNone(job.video)

    def test_compressed_nested_shots(self):
        batch = self.dir / 'batch-1.zip'
        packages = [P, 'p1_t002-1']
        with zipfile.ZipFile(batch, 'w', compression=zipfile.ZIP_DEFLATED) as outer:
            for package in packages:
                data = io.BytesIO()
                with zipfile.ZipFile(data, 'w') as inner:
                    inner.writestr('start.blend', package)
                    inner.writestr('target/original.mp4', 'video')
                outer.writestr(package + '.zip', data.getvalue())
        self.assertEqual(jobs.import_zip(batch, self.dir), (packages, []))
        self.assertEqual(jobs.import_zip(batch, self.dir), ([], packages))
        for package in packages:
            self.assertEqual((self.dir / package / 'start.blend').read_text(), package)
        self.assertFalse(list(self.dir.glob('.unpack-*')))

    def test_todays_batch_layout(self):
        pack = self.dir / 'inner.zip'
        with zipfile.ZipFile(pack, 'w') as z:
            z.writestr('target/original.mp4', b'v')
            z.writestr('model_3d/x.blend', b'b')
        self.zip(
            {
                '先读我.txt': 'hi',
                f'{P}/target/original.mp4': b'v',
                f'{P}/meta/': '',
                'p1_t002-1/target/original.mp4': b'v',
                'p1_t002-1/model_3d/p1_t002-1.blend': b'b',
                '_review/p1_t002-1/说明.txt': '脚浮空',
                '_review/p1_t002-1/mark-1.jpg': b'j',
                'p1_t003-1.zip': pack.read_bytes(),
            },
            'g-batch-2026-12-12-3.zip',
        )
        pack.unlink()
        found, errors = jobs.load_all(self.dir)
        self.assertEqual(errors, [])
        by = {j.package: j for j in found}
        self.assertEqual(set(by), {P, 'p1_t002-1', 'p1_t003-1'})
        self.assertIn('start.blend', by[P].problem.en)  # a batch of today holds only the video
        self.assertTrue(by['p1_t002-1'].fix)
        self.assertEqual((by['p1_t002-1'].notes, len(by['p1_t002-1'].marks)), ('脚浮空', 1))
        self.assertIsNone(by['p1_t003-1'].problem)
        by['p1_t002-1'].open_copy().write_bytes(b'mine')
        (self.dir / '.unpacked.json').unlink()
        jobs.load_all(self.dir)
        self.assertEqual(by['p1_t002-1'].blend.read_bytes(), b'mine', 'unpacking again leaves work alone')

    def test_nested_repair_with_sibling_notes(self):
        import io

        pack = io.BytesIO()
        with zipfile.ZipFile(pack, 'w') as z:
            z.writestr('target/original.mp4', b'video')
            z.writestr('model_3d/x.blend', b'blend')
            z.writestr('work/state.json', '{"last": "old"}')
        self.zip({f'{P}.zip': pack.getvalue(), f'_review/{P}/notes.txt': 'Fix hand'}, 'batch-1.zip')
        found, errors = jobs.load_all(self.dir)
        self.assertFalse(errors)
        self.assertEqual(len(found), 1)
        self.assertEqual((found[0].status, found[0].notes, found[0].fix), ('new', 'Fix hand', True))
        self.assertFalse(found[0].state)

    def test_conflict_preserves_work_and_can_retry(self):
        job = self.make()
        job.open_copy().write_bytes(b'my work')
        self.zip({f'{P}/start.blend': b'revised', f'{P}/target/original.mp4': b'video'}, 'return.zip')
        for _ in range(2):
            _, errors = jobs.load_all(self.dir)
            self.assertIn('Local work was kept', errors[0][1].en)
            self.assertEqual(job.blend.read_bytes(), b'my work')
        job.folder.rename(self.dir / 'backup')
        found, errors = jobs.load_all(self.dir)
        self.assertFalse(errors)
        self.assertEqual(found[0].start.read_bytes(), b'revised')

    def revision(self):
        data = {'target/original.mp4': b'v', 'model_3d/x.blend': b'b'}
        jobs.import_zip(self.zip(data, P + '-repair.zip'), self.dir)
        jobs.Job(self.dir / P).open_copy().write_bytes(b'local')
        with self.assertRaises(Stop):
            jobs.import_zip(self.zip(data, P + '.zip'), self.dir)
        return next((self.dir / '.incoming').glob('*/' + P))

    def test_normal_after_repair_needs_confirmation_and_preserves_local(self):
        incoming = self.revision()
        previous = jobs.apply_revision(self.dir, incoming)
        self.assertTrue(jobs.Job(previous).fix)
        self.assertEqual(jobs.Job(previous).blend.read_bytes(), b'local')
        self.assertFalse(jobs.Job(self.dir / P).fix)
        replaced = jobs.apply_revision(self.dir, previous)
        self.assertFalse(jobs.Job(replaced).fix)
        self.assertEqual(jobs.Job(self.dir / P).blend.read_bytes(), b'local')

    def test_recover_interrupted_revision(self):
        self.revision()
        token = 'f' * 32
        previous = self.dir / '.previous' / token / P
        previous.parent.mkdir(parents=True)
        jobs.write_json(self.dir / '.revision.json', {'id': token, 'package': P})
        (self.dir / P).rename(previous)
        jobs.recover_revision(self.dir)
        self.assertEqual(jobs.Job(self.dir / P).blend.read_bytes(), b'local')
        self.assertFalse((self.dir / '.revision.json').exists())

    def test_revision_failure_rolls_back(self):
        from unittest.mock import patch

        incoming = self.revision()
        rename = Path.rename

        def fail(path, target):
            if path == incoming:
                raise PermissionError
            return rename(path, target)

        with patch.object(Path, 'rename', fail), self.assertRaises(PermissionError):
            jobs.apply_revision(self.dir, incoming)
        self.assertEqual(jobs.Job(self.dir / P).blend.read_bytes(), b'local')
        self.assertTrue(incoming.exists())

    def test_standalone_repair(self):
        self.zip({'target/original.mp4': b'v', 'model_3d/x.blend': b'b'}, f'{P}-repair.zip')
        self.assertTrue(jobs.load_all(self.dir)[0][0].fix)

    def test_website_named_zip_takes_its_shot_name_from_meta(self):
        # the website names a shot's download '<task code>_<shot>.zip' with the shot's files at the top
        meta = json.dumps({'id': P})
        self.zip({'meta/meta.json': meta, 'target/original.mp4': b'v', 'model_3d/x.blend': b'b'}, f'T006_{P}.zip')
        self.zip({'meta/meta.json': meta.replace(P, P + '9'), 'target/original.mp4': b'v'}, f'T007_{P}9-repair.zip')
        found, errors = jobs.load_all(self.dir)
        self.assertFalse(errors)
        self.assertEqual([(j.package, j.fix) for j in found], [(P, False), (P + '9', True)])
        self.assertTrue((self.dir / P / 'meta' / 'meta.json').is_file())

    def test_review_download_with_website_named_zips_in_a_folder(self):
        # the website's review download: 'Test/T006_<shot>.zip' and 'Test/T007_<shot>-repair.zip' in one ZIP
        def inner(files):
            data = io.BytesIO()
            with zipfile.ZipFile(data, 'w') as z:
                for n, d in files.items():
                    z.writestr(n, d)
            return data.getvalue()

        meta = json.dumps({'id': P})
        self.zip(
            {
                'Test/T006_' + P + '.zip': inner(
                    {'meta/meta.json': meta, 'target/original.mp4': b'v', 'model_3d/x.blend': b'b'}
                ),
                'Test/T007_' + P + '9-repair.zip': inner(
                    {'meta/meta.json': meta.replace(P, P + '9'), 'target/original.mp4': b'v'}
                ),
            },
            'review-approved-2026-12-17.zip',
        )
        found, errors = jobs.load_all(self.dir)
        self.assertFalse(errors)
        self.assertEqual(sorted((j.package, j.fix) for j in found), [(P, False), (P + '9', True)])
        self.assertTrue((self.dir / P / 'model_3d' / 'x.blend').is_file())

    def test_unpacking_says_which_shots_each_zip_made(self):
        # the app links a download to its task by what its own ZIP made, not by which shot looks new
        meta = json.dumps({'id': P})
        self.zip({'meta/meta.json': meta, 'target/original.mp4': b'v', 'model_3d/x.blend': b'b'}, 'download.zip')
        self.zip({'meta/meta.json': meta.replace(P, P + '9'), 'target/original.mp4': b'v'}, 'download (1).zip')
        unpacked = {}
        jobs.load_all(self.dir, unpacked)
        self.assertEqual(unpacked, {'download.zip': [P], 'download (1).zip': [P + '9']})
        again = {}
        jobs.load_all(self.dir, again)
        self.assertEqual(again, {}, 'a ZIP unpacked before is not reported again')

    def test_prefixed_zip_without_meta_still_says_why(self):
        self.zip({'target/original.mp4': b'v'}, f'T006_{P}.zip')
        found, errors = jobs.load_all(self.dir)
        self.assertEqual((found, len(errors)), ([], 1))
        self.assertIn('holds no shot folders', errors[0][1].en)

    def test_unsafe_zips(self):
        for i, name in enumerate(
            (f'{P}/../../evil.txt', '/abs/x', f'{P}\\..\\..\\evil.txt', f'{P}/C:x', f'{P}/NUL.txt', f'{P}/a./b')
        ):
            file = self.zip({f'{P}/ok.txt': 'x', 'zz': 'y'}, f'bad{i}.zip')
            with zipfile.ZipFile(file, 'w') as z:
                info = zipfile.ZipInfo('x')
                info.filename = name
                z.writestr(f'{P}/ok.txt', 'x')
                z.writestr(info, 'x')
            with self.assertRaises(Stop, msg=name):
                jobs.import_zip(file, self.dir)
        self.assertFalse((self.dir / P).exists())
        self.assertFalse((self.dir.parent / 'evil.txt').exists())

    def test_cut_off_zip(self):
        file = self.zip({f'{P}/target/original.mp4': b'v' * 5000})
        file.write_bytes(file.read_bytes()[:2000])
        found, errors = jobs.load_all(self.dir)
        self.assertEqual((found, len(errors)), ([], 1))
