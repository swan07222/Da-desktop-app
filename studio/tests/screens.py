"""Pictures of every screen in real Blender: python tests/screens.py OUT [--size 1366x768] [--scale 1.25] [--only en-4] [--built]
                                           python tests/screens.py OUT --all     the three usual sizes, one folder each:
                                                                                 OUT/1366x768, OUT/1920x1080, OUT/1366x768-x1.5
The add-on, the Blender template and the sample are the SOURCE's (use.py use_source), so a picture never shows stale code; --built uses
the built folder as it is. The built folder is still needed for Blender itself."""

import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from use import prepare

here = Path(__file__).resolve().parent
SIZES = (
    ('1366x768', 1.0),
    ('1920x1080', 1.0),
    ('1366x768', 1.5),
)  # --all: window size and the stand-in for Windows' own scale


def label(size, scale):
    return size if scale == 1 else f'{size}-x{scale:g}'


def render(out, size, scale, only='', built=False):
    """One Blender run: the pictures of every screen (or those whose name has `only` in it) into out. -> (ok, what Blender said)"""
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='m3ds-') as tmp:
        tool = Path(tmp) / 'Studio'
        prepare(tool, argparse.Namespace(lang='en', shot='practice', stop='', built=built))
        env = {
            **os.environ,
            'TEMP': tmp,
            'TMP': tmp,
            'BLENDER_SYSTEM_SCRIPTS': str(tool / 'app/scripts'),
            'BLENDER_USER_RESOURCES': str(tool / 'app/settings/blender'),
            'MODEL3D_SAMPLE': str(here / 'sample'),
            'SCREENS_OUT': str(out),
            'SCREENS_SCALE': str(scale),
            'SCREENS_ONLY': only,
        }
        done = subprocess.run(
            [
                tool / 'app/blender/blender.exe',
                '--app-template',
                'Model3D',
                '--offline-mode',
                '--disable-autoexec',
                '--window-geometry',
                '0',
                '0',
                *size.split('x'),
                '--python',
                here / 'screens_in_blender.py',
            ],
            env=env,
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=300,
        )
    said = (done.stdout + done.stderr).strip()
    return 'SCREENS done' in said and 'Traceback' not in said and 'Error' not in said, said


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('out')
    ap.add_argument('--size', default='1366x768')
    ap.add_argument('--scale', type=float, default=1, help="stands in for Windows' own scale")
    ap.add_argument('--only', default='')
    ap.add_argument(
        '--all',
        action='store_true',
        help='1366x768, 1920x1080 and 1366x768 at scale 1.5, into one folder each (--size and --scale are not used)',
    )
    ap.add_argument(
        '--built',
        action='store_true',
        help='use the built folder as it is (the add-on in it may be older than the source)',
    )
    ns = ap.parse_args()
    out = Path(ns.out).resolve()
    ok = True
    for size, scale in SIZES if ns.all else ((ns.size, ns.scale),):
        folder = out / label(size, scale) if ns.all else out
        if ns.all:
            print(f'== {label(size, scale)} ==')
        done, said = render(folder, size, scale, ns.only, ns.built)
        print(said)
        print(f'{len(list(folder.glob("*.png")))} pictures in {folder}')
        ok = ok and done
    sys.exit(0 if ok else 1)
