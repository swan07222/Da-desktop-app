"""Verify the portable candidate against source and the unpacked desktop build, without installing either."""

import argparse
import hashlib
import json
from pathlib import Path
import zipfile

STUDIO = Path(__file__).resolve().parents[1]
APP = 'Ybtianke-Offline-Studio/app/'


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify(archive, desktop):
    package = json.loads((STUDIO / 'package.json').read_text('utf-8'))
    with zipfile.ZipFile(archive) as z:
        names = z.namelist()
        require(
            not any(
                part in {'.ruff_cache', '.pytest_cache', '.mypy_cache', '__pycache__'}
                for name in names
                for part in name.split('/')
            ),
            'Development cache in release',
        )
        require(len(names) == len(set(names)), 'Duplicate ZIP entries')
        manifest = z.read(APP + 'version.json')
        require((desktop / 'version.json').read_bytes() == manifest, 'Desktop and portable manifests differ')
        meta = json.loads(manifest)
        require(
            meta['tool'] == package['version'] and meta['bundleRevision'] == package['bundleRevision'],
            'Outdated Studio bundle or revision',
        )
        for source in (STUDIO / 'addon/model3d_studio').glob('*.py'):
            rel = source.relative_to(STUDIO).as_posix()
            if source.name == 'packcheck.py':
                source = STUDIO / 'shared/packcheck.py'
            require(z.read(APP + rel) == source.read_bytes(), f'Stale add-on module {rel}')
        files = set(meta['sha256']) | set(meta['sizes']) | {'recover.py', 'version.json'}
        require({k[len(APP) :] for k in names if k.startswith(APP)} == files, 'Unexpected portable files')
        require(
            {p.relative_to(desktop).as_posix() for p in desktop.rglob('*') if p.is_file()} == files,
            'Unexpected files in the desktop bundle',
        )
        # Stream both copies so Blender and FFmpeg can be checked on a low-memory host.
        for rel in sorted(files):
            checksum = hashlib.sha256()
            with z.open(APP + rel) as portable, (desktop / rel).open('rb') as staged:
                while block := portable.read(1 << 20):
                    require(block == staged.read(len(block)), f'Bundle mismatch in {rel}')
                    checksum.update(block)
                require(not staged.read(1), f'Extra data in {rel}')
            if rel in meta['sha256']:
                require(checksum.hexdigest() == meta['sha256'][rel], f'Wrong hash for {rel}')
            if rel in meta['sizes']:
                require(z.getinfo(APP + rel).file_size == meta['sizes'][rel], f'Wrong size for {rel}')
        for name in names:
            if not name.startswith(APP):
                z.read(name)
        print(
            f"Studio {meta['tool']} revision {meta['bundleRevision']}, {len(files)} identical app files, "
            f"{len(names)} ZIP entries checked"
        )


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument(
        'desktop', type=Path, nargs='?', default=STUDIO.parent / 'dist/candidate/win-unpacked/resources/studio/app'
    )
    args = parser.parse_args()
    verify(args.archive, args.desktop)
