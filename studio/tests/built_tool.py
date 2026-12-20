"""Location shared by tests of the current Studio version."""

import json
from pathlib import Path

STUDIO = Path(__file__).resolve().parents[1]
PACKAGE = json.loads((STUDIO / 'package.json').read_text('utf-8'))
TOOL = STUDIO / 'dist' / PACKAGE['version'] / 'Ybtianke-Offline-Studio'


def check_version():
    manifest = json.loads((TOOL / 'app/version.json').read_text('utf-8'))
    if (manifest['tool'], manifest.get('bundleRevision')) != (PACKAGE['version'], PACKAGE['bundleRevision']):
        raise SystemExit('Incorrect Studio build or revision. Run python studio/build.py first.')
