"""Use the built tool as a tasker does, in real Blender: python tests/use.py OUT [SHOT or practice] [--stop cancel-open|work|edit|cancel-check]
                                                            python tests/use.py OUT --tools [--stop short]   every tool of Work, with a real mouse
                                                            python tests/use.py OUT --stop first             a new PC: the practice starts by itself

Runs in a disposable copy of the build, with the add-on, the Blender template, the sample and the model library taken from the SOURCE (so a
run never shows stale code). Only a requested shot is copied, never personal settings. --built: use the built folder as it is.
                                                            python tests/use.py OUT --stop open-at            the app's "Open at the problem" (open.json)"""

import argparse
import hashlib
import json
import os
from pathlib import Path
from built_tool import TOOL as BUILT_TOOL
import shutil
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
studio = here.parent
build = BUILT_TOOL


def use_source(app):
    """Replace what build.py copies from the source (add-on, template, sample, library, packcheck.py) by the source itself: Blender, FFmpeg
    and the skills stay the built folder's"""
    packcheck = studio / json.loads((studio / 'pins.json').read_text('utf-8'))['packcheck']['path']
    addon = app / 'addon/model3d_studio'
    for target, source in (
        (addon, studio / 'addon/model3d_studio'),
        (app / 'addon/library', studio / 'library'),
        (app / 'scripts/startup/bl_app_templates_system', studio / 'template'),
        (app / 'sample', here / 'sample'),
    ):
        shutil.rmtree(target, ignore_errors=True)
        shutil.copytree(source, target, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
    shutil.copyfile(packcheck.resolve(), addon / 'packcheck.py')
    # the start-up test compares every file with version.json: tell it what is there now (files the source no longer has are dropped)
    file = app / 'version.json'
    version = json.loads(file.read_text('utf-8'))
    for key in ('sha256', 'sizes'):
        for rel in list(version[key]):
            target = app / rel
            if not rel.startswith(('addon/', 'scripts/', 'sample/')):
                continue  # Blender, FFmpeg, the skills: the built folder's own
            if not target.is_file():
                del version[key][rel]
            elif key == 'sizes':
                version[key][rel] = target.stat().st_size
            else:
                version[key][rel] = hashlib.sha256(target.read_bytes()).hexdigest()
    file.write_text(json.dumps(version, ensure_ascii=False, indent=1), 'utf-8')


def prepare(tool, ns):
    app = tool / 'app'
    source = build / 'app'

    def ignore(path, entries):
        return [
            e for e in entries if Path(path) == source and (e in ('settings', 'previous') or e.startswith('.update-'))
        ]

    shutil.copytree(source, app, ignore=ignore)
    if not getattr(ns, 'built', False):
        use_source(app)
    (app / 'settings').mkdir()
    if ns.stop != 'first':
        (app / 'settings/studio.json').write_text(
            json.dumps({'language': ns.lang, 'practised': True, 'coached': False}), 'utf-8'
        )
    folder = tool / 'jobs/ppractice1_t001-1'
    (folder / 'target').mkdir(parents=True)
    (folder / 'work').mkdir()
    shutil.copyfile(app / 'sample/original.mp4', folder / 'target/original.mp4')
    for dest in (folder / 'start.blend', folder / 'work' / (folder.name + '.blend')):
        shutil.copyfile(app / 'sample/start.blend', dest)
    if ns.shot != 'practice':
        jobs = Path(ns.jobs).resolve() if ns.jobs else (build / 'jobs').resolve()
        shot = (jobs / ns.shot).resolve()
        if not shot.is_dir() or shot.parent != jobs or shot.name != ns.shot:
            raise ValueError('Expected the name of one shot folder')
        if ns.fresh:  # as it came: the starter file and the video, none of the work (a shot never opened)
            (tool / 'jobs' / shot.name).mkdir(parents=True)
            shutil.copyfile(shot / 'start.blend', tool / 'jobs' / shot.name / 'start.blend')
            shutil.copytree(shot / 'target', tool / 'jobs' / shot.name / 'target')
        else:
            shutil.copytree(shot, tool / 'jobs' / shot.name, symlinks=True)


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('out')
    ap.add_argument('shot', nargs='?', default='practice')
    ap.add_argument('--stop', default='')
    ap.add_argument('--tools', action='store_true')
    ap.add_argument('--size', default='1366x768')
    ap.add_argument('--lang', default='en')
    ap.add_argument('--build-dir', type=Path, help='portable build to copy for the test')
    ap.add_argument(
        '--built',
        action='store_true',
        help='use the built folder as it is (the add-on in it may be older than the source)',
    )
    ap.add_argument(
        '--fresh',
        action='store_true',
        help='copy only the starter file and the video of the shot: opened for the first time',
    )
    ap.add_argument(
        '--jobs',
        default='',
        help='the jobs folder to take the shot from (copied, never changed); default: the built folder\'s',
    )
    ns = ap.parse_args()
    if ns.build_dir:
        build = ns.build_dir.resolve()
    out = Path(ns.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='m3ds-') as tmp:
        tool = Path(tmp) / 'Studio'
        prepare(tool, ns)
        env = {
            **os.environ,
            'TEMP': tmp,
            'TMP': tmp,
            'BLENDER_SYSTEM_SCRIPTS': str(tool / 'app/scripts'),
            'BLENDER_USER_RESOURCES': str(tool / 'app/settings/blender'),
            'MODEL3D_SAMPLE': '',
            'USE_OUT': str(out),
            'USE_SHOT': ns.shot,
            'USE_STOP': ns.stop,
            'USE_LANG': ns.lang,
        }
        done = subprocess.run(
            [
                tool / 'app/blender/blender.exe',
                '--app-template',
                'Model3D',
                '--offline-mode',
                '--disable-autoexec',
                *(['--enable-event-simulate'] if ns.tools else []),
                '--window-geometry',
                '0',
                '0',
                *ns.size.split('x'),
                '--python',
                here
                / (
                    'tools_in_blender.py'
                    if ns.tools
                    else 'open_at_in_blender.py'
                    if ns.stop == 'open-at'
                    else 'use_in_blender.py'
                ),
            ],
            env=env,
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=1800,
        )
    said = '\n'.join(
        x for x in (done.stdout + done.stderr).splitlines() if not x.startswith(('Info: Saved', 'Read blend'))
    )
    print(said)
    sys.exit(0 if ' done' in said and 'Traceback' not in said and 'FAIL' not in said else 1)
