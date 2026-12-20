"""Stage 1 spike: pack and fully check one .blend using only what the portable folder holds.

Run with the bundled Python:  app/blender/5.3/python/bin/python.exe run_spike.py TOOL BLEND VIDEO NAME OUT
Nothing here decides pass or fail: the client's packer and checker do. The people's names are placeholders, so the ZIP this
makes is a test result and never a delivery.
"""

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time
import zipfile

# absolute: the packer reads a relative path as lying beside the .blend
tool, blend, video, out = (Path(sys.argv[i]).resolve() for i in (1, 2, 3, 5))
name = sys.argv[4]
app = tool / 'app'
blender = app / 'blender/blender.exe'
ff = {'--ffmpeg': app / 'ffmpeg/ffmpeg.exe', '--ffprobe': app / 'ffmpeg/ffprobe.exe'}
PACK = app / 'skills/white-model-reference-pack/scripts/run.py'
CHECK = app / 'skills/white-model-script-qc/scripts/run_qc.py'
SCRIPT = 'model_3d/reconstruction/reconstruct.py'
out.mkdir(parents=True)
report = {'name': name, 'python': sys.version.split()[0], 'steps': []}


def run(label, args):
    args = [sys.executable, '-s', *map(str, args), '--blender', str(blender)]
    for key, value in ff.items():
        args += [key, str(value)]
    began = time.monotonic()
    log = out / f'{label}.log'
    with log.open('wb') as stream:
        code = subprocess.run(
            args, stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT, check=False
        ).returncode
    report['steps'].append({'step': label, 'seconds': round(time.monotonic() - began, 1), 'exit': code})
    return log.read_text('utf-8', 'replace')


def members(path):
    with zipfile.ZipFile(path) as z:
        prefix = next(n for n in z.namelist() if n.endswith('meta/meta.json'))[: -len('meta/meta.json')]
        return prefix, {n[len(prefix) :] for n in z.namelist()}


def flat(source, target, links=None):
    """The five folders at the ZIP's root, as the kit's rewrite() does, with the names added"""
    prefix, _ = members(source)
    with zipfile.ZipFile(source) as old, zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as new:
        for item in old.infolist():
            if item.is_dir():
                continue
            rel, data = item.filename[len(prefix) :], old.read(item)
            if rel == 'meta/meta.json' and links:
                data = json.dumps({**json.loads(data), 'actor_links': links}, ensure_ascii=False, indent=2).encode()
            new.writestr(rel, data)
    return target


def check(package, label, script_hash):
    folder = out / label
    run(
        label,
        [CHECK, package, '--mode', 'machine', '--native', '--out', folder, '--approved-script-sha256', script_hash],
    )
    item = json.loads((folder / 'summary.json').read_text('utf-8'))['items'][0]
    raw_file = Path(item['report_dir']) / 'raw.qc.json'
    raw = json.loads(raw_file.read_text('utf-8')) if raw_file.is_file() else {}
    people = sorted((((raw.get('layers') or {}).get('geometry')) or {}).get('characters') or {})
    report[label] = {
        'machine_status': item.get('machine_status'),
        'status': item.get('status'),
        'score': item.get('score'),
        'incomplete': item.get('incomplete_reasons'),
        'characters': people,
        'corrected': bool(item.get('corrected_package')),
        'rebuild': ((raw.get('layers') or {}).get('manifest') or {}).get('rebuild'),
        'findings': [
            [f.get('level'), f.get('id'), f.get('msg')]
            for f in raw.get('findings', [])
            if f.get('level') in ('fail', 'warn')
        ],
    }
    return people


def main():
    work = out / 'in' / f'{name}.blend'
    work.parent.mkdir()
    shutil.copy2(blend, work)
    began = time.monotonic()
    v = json.loads(
        subprocess.run(
            [
                str(ff['--ffprobe']),
                '-v',
                'error',
                '-select_streams',
                'v:0',
                '-count_frames',
                '-show_entries',
                'stream=width,height,r_frame_rate,nb_read_frames',
                '-of',
                'json',
                str(video),
            ],
            capture_output=True,
            check=True,
        ).stdout
    )['streams'][0]
    report['video'] = v
    done = subprocess.run(
        [
            str(blender),
            '-b',
            '--factory-startup',
            '--disable-autoexec',
            str(work),
            '--python-exit-code',
            '3',
            '--python',
            str(Path(__file__).with_name('set_from_video.py')),
            '--',
            *v['r_frame_rate'].split('/'),
            str(v['width']),
            str(v['height']),
            v['nb_read_frames'],
        ],
        capture_output=True,
        check=False,
    )
    report['prepare'] = [x for x in done.stdout.decode('utf-8', 'replace').splitlines() if x.startswith('SET')]
    report['steps'].append({'step': 'prepare', 'seconds': round(time.monotonic() - began, 1), 'exit': done.returncode})
    said = run('pack', [PACK, 'pack', work, '--source', video, '--id', name, '--out', out / 'packed'])
    answer = next((json.loads(x) for x in reversed(said.splitlines()) if x.startswith('{')), {})
    if not answer.get('package'):
        report['pack_failed'] = answer.get('reasons') or said[-1500:]
        return
    package = flat(Path(answer['package']), out / f'{name}.zip')
    report['zip_bytes'] = package.stat().st_size
    with zipfile.ZipFile(package) as z:
        digest = hashlib.sha256(z.read(SCRIPT)).hexdigest()  # the script the packer wrote a moment ago, nobody else's
    report['script_sha256'] = digest
    people = check(package, 'check-1', digest)
    if people:
        named = out / 'named'
        named.mkdir()
        check(
            flat(package, named / f'{name}.zip', {p: f'spike person {i}' for i, p in enumerate(people, 1)}),
            'check-2',
            digest,
        )


try:
    main()
finally:
    report['total_seconds'] = round(sum(s['seconds'] for s in report['steps']), 1)
    (out / 'spike.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), 'utf-8')
