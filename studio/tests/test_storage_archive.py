"""Archived ZIPs are pruned to the one the last check made and the newest few"""

import os
import tempfile
import unittest

from model3d_studio import jobs, storage
from model3d_studio.bundle import Bundle


class Archive(unittest.TestCase):
    def test_prune_keeps_the_last_checks_zip_and_the_newest(self):
        with tempfile.TemporaryDirectory(prefix='Studio 离线 ') as holder:
            b = Bundle(holder)
            folder = b.jobs / 'p00000001_t001-1'
            (folder / 'target').mkdir(parents=True)
            (folder / 'start.blend').write_bytes(b'blend')
            (folder / 'target/original.mp4').write_bytes(b'video')
            j = jobs.Job(folder)
            j.open_copy()
            archive = j.work_dir / 'archive'
            archive.mkdir()
            names = [f'{i:064x}' for i in range(6)]
            for age, name in enumerate(names):
                p = archive / f'{name}.zip'
                p.write_bytes(b'z')
                os.utime(p, (1_700_000_000 + age, 1_700_000_000 + age))
            (archive / 'waiting.zip').write_bytes(b'not yet named')
            j.save_state(last={'zip_sha256': names[0]})
            storage.prune_archive(j, kept=2)
            self.assertEqual(
                sorted(p.stem for p in archive.iterdir()), sorted([names[0], names[4], names[5], 'waiting'])
            )


if __name__ == '__main__':
    unittest.main()
