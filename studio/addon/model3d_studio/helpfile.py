"""Make help file: a small ZIP a tasker sends to the coordinator when something does not work. It holds versions, the start-up
test, settings, the shot's facts, state, check results and logs. Folder names that could name the person (the tool folder, the
Windows user) are replaced. The original video and the work .blend go in only when the tasker ticks them."""
from __future__ import annotations

import contextlib
import datetime
import getpass
import json
import os
import platform
import re
import shutil
import zipfile
from pathlib import Path

from .jobs import read_json

LOG_LIMIT = 1024 * 1024          # the end of each log is kept
LOGS_KEPT = 40
TEXT = ('.log', '.json', '.txt', '.crash.txt')


class Scrub:
    """Replace the folder names that could tell who the tasker is"""

    def __init__(self, bundle):
        pairs = [(str(bundle.root), '<tool folder>')]
        home = os.environ.get('USERPROFILE') or str(Path.home())
        pairs.append((home, '<home>'))
        try:
            user = getpass.getuser()
        except Exception:          # noqa: BLE001 - any trouble: there is no name to hide
            user = ''
        self.pairs = []
        for old, new in pairs:
            if old and len(old) > 3:
                for form in {old, old.replace('\\', '/'), old.replace('\\', '\\\\')}:
                    self.pairs.append((re.compile(re.escape(form), re.I), new))
        self.pairs.sort(key=lambda pair: -len(pair[0].pattern))      # the tool folder before the home folder it may be in
        if user and len(user) > 2:
            self.pairs.append((re.compile(r'(?<![\w])' + re.escape(user) + r'(?![\w])', re.I), '<user>'))

    def __call__(self, text):
        for pattern, new in self.pairs:
            text = pattern.sub(new, text)
        return text


def _tail(path, limit=LOG_LIMIT):
    with Path(path).open('rb') as stream:
        size = stream.seek(0, 2)
        stream.seek(max(0, size - limit))
        data = stream.read()
    text = data.decode('utf-8', 'replace')
    return (f'[... the first {size - limit} bytes were left out ...]\n' if size > limit else '') + text


def _system():
    free = None
    try:
        free = shutil.disk_usage(Path.cwd()).free
    except OSError:
        pass
    return {'windows': platform.platform(), 'machine': platform.machine(), 'processors': os.cpu_count(), 'python': platform.python_version(), 'free_bytes': free}


def contents(bundle, job=None, extra=None):
    """What goes in, as {name in the ZIP: Path or text}; the video and the .blend are not in it (see make)"""
    out = {}
    version = {k: v for k, v in bundle.version.items() if k not in ('sha256', 'sizes')}
    out['versions.json'] = json.dumps({'tool': version, 'system': _system(), 'made': datetime.datetime.now().isoformat(timespec='seconds')}, ensure_ascii=False, indent=2)
    if extra:
        out['now.json'] = json.dumps(extra, ensure_ascii=False, indent=2, default=str)
    for name in ('studio.json', 'update.json'):
        if (bundle.settings / name).is_file():
            out[f'settings/{name}'] = bundle.settings / name
    if bundle.jobs.is_dir():
        shots = []
        for p in sorted(bundle.jobs.iterdir()):
            if p.is_dir():
                last = (read_json(p / 'work' / 'state.json', {}) or {}).get('last') or {}
                shots.append({'shot': p.name, 'last': {k: last.get(k) for k in ('outcome', 'score', 'check')}})
        out['shots.json'] = json.dumps(shots, ensure_ascii=False, indent=2)
    logs = []
    if job is not None:
        folder = Path(job.folder)
        for rel in ('job.json', 'work/state.json'):
            if (folder / rel).is_file():
                out[f'shot/{rel}'] = folder / rel
        checks = folder / 'work' / 'checks'
        if checks.is_dir():
            for result in sorted(checks.glob('*/result.json'))[-5:]:
                out[f'shot/checks/{result.parent.name}/result.json'] = result
            logs += sorted(checks.glob('*/logs/*.log'))
        reports = sorted(folder.glob('work/**/report*.json'))
        for report in reports[-3:]:
            out[f'shot/{report.relative_to(folder).as_posix()}'] = report
    if bundle.temp.is_dir():
        logs += [p for p in bundle.temp.rglob('*') if p.is_file() and p.name.endswith(('.log', '.crash.txt'))]
    logs = sorted(set(logs), key=lambda p: p.stat().st_mtime)[-LOGS_KEPT:]
    for index, log in enumerate(logs):
        suffix = 'blender.crash.txt' if log.name.endswith('.crash.txt') else 'render.log' if log.name == 'render.log' else 'diagnostic.log'
        out[f'logs/{index:03}-{suffix}'] = log
    for i, key in enumerate(list(out)):
        if key.startswith('shot/work/'):
            out[f'shot/report-{i}.json'] = out.pop(key)
        elif key.startswith('shot/checks/') and not re.fullmatch(r'shot/checks/[c0-9-]+/result.json', key):
            out[f'shot/checks/{i}/result.json'] = out.pop(key)
    return out


def make(bundle, job=None, video=False, blend=False, extra=None):
    """Write help/model3d-help-<time>.zip in the tool folder and give its path"""
    scrub = Scrub(bundle)
    folder = bundle.root / 'help'
    folder.mkdir(exist_ok=True)
    file = folder / f"model3d-help-{datetime.datetime.now().strftime('%Y%m%d-%H%M%S')}.zip"
    part = file.with_name(file.name + '.part')
    left_out = []
    try:
        with zipfile.ZipFile(part, 'w', zipfile.ZIP_DEFLATED) as z:
            for name, value in contents(bundle, job, extra).items():
                try:
                    text = value if isinstance(value, str) else (_tail(value) if value.suffix == '.log' or value.name.endswith('.crash.txt') else value.read_text('utf-8', 'replace'))
                except OSError:
                    left_out.append(name)
                    continue
                if name.endswith('.json'):
                    # paths in JSON are escaped (\\, \uXXXX): written out plainly first, so the names can be found
                    with contextlib.suppress(ValueError):
                        text = json.dumps(json.loads(text), ensure_ascii=False, indent=2)
                z.writestr(name, scrub(text))
            if job is not None and video and job.video is not None:
                z.write(job.video, f'shot/target/original{Path(job.video).suffix.lower()}')
            if job is not None and blend and Path(job.blend).is_file():
                z.write(job.blend, f'shot/work/{Path(job.folder).name}.blend')
            z.writestr('READ-ME.txt', 'Model3D Offline Studio help file. Folder names that could name the person were replaced with <tool folder>, <home> and <user>.\n'
                       + f"Original video included: {'yes' if video else 'no'}. Work .blend included: {'yes' if blend else 'no'}.\n"
                       + (f"Could not be read: {', '.join(left_out)}\n" if left_out else ''))
        part.replace(file)
    finally:
        part.unlink(missing_ok=True)
    return file
