"""Read-only developer experiment. Usage: python tests/benchmark.py [--range A B] [saved.blend ...]"""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from types import SimpleNamespace

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / 'dist/Ybtianke-Offline-Studio/app/addon'))
from model3d_studio import quick
from model3d_studio.bundle import Bundle


def measure(bundle, path, span):
    job = SimpleNamespace(package='ptest0001_t001-1', blend=path)
    result = quick.quick_check(bundle, job, None, None, experimental_range=span)
    return dict(
        mode='partial' if 'partial' in result else 'whole', **result['timings'], findings=sorted(x['id'] for x in result['findings'])
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('files', nargs='*', type=Path)
    parser.add_argument('--range', nargs=2, type=int, default=[29, 42])
    args = parser.parse_args()
    b = Bundle(root / 'dist/Ybtianke-Offline-Studio')
    if Path(sys.executable).resolve() != b.python:
        raise SystemExit(subprocess.call([b.python, '-s', '-B', __file__, *sys.argv[1:]]))
    with tempfile.TemporaryDirectory() as directory:
        b.temp = Path(directory)
        b.settings = b.temp / 'settings'
        for i, file in enumerate(args.files or [b.app / 'sample/start.blend']):
            copy = b.temp / 'saved.blend'
            shutil.copyfile(file, copy)
            a = measure(b, copy, None)
            part = measure(b, copy, args.range)
            print(json.dumps(dict(index=i, whole=a, experimental=part, same_ids=a['findings'] == part['findings'])))


if __name__ == '__main__':
    main()
