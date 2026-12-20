"""Make help file: a small ZIP a tasker sends to the coordinator when something does not work. It holds versions, the start-up
test, settings, the shot's facts, state, check results and logs. In those texts, names that could tell who the person is (the tool
folder, the home folder, the Windows user and the computer's name, also as short 8.3 paths and as file:// addresses) are replaced.
The original video and the work .blend go in only when the tasker ticks them, and they go in as they are."""

from __future__ import annotations

import contextlib
import datetime
import getpass
import json
import os
import platform
import re
import shutil
import urllib.parse
import zipfile
from pathlib import Path

from . import fsutil
from .jobs import read_json

LOG_LIMIT = 1024 * 1024  # the end of each log is kept
LOGS_KEPT = 40
TEXT = ('.log', '.json', '.txt', '.crash.txt')


def short_path(path):
    """Windows' short (8.3) form of a path, as some programs write it in their logs (C:\\Users\\ZHANGS~1); '' when there is none"""
    if os.name != 'nt':
        return ''
    try:
        import ctypes

        buffer = ctypes.create_unicode_buffer(1024)
        size = ctypes.windll.kernel32.GetShortPathNameW(str(path), buffer, 1024)
        return buffer.value if 0 < size < 1024 else ''
    except (OSError, AttributeError, ValueError):
        return ''


def _forms(path):
    """The ways a folder's name is written in logs and JSON: with \\ or /, \\\\ escaped, and %-encoded as in file:// addresses"""
    slash = path.replace('\\', '/')
    return {
        path,
        slash,
        path.replace('\\', '\\\\'),
        slash.replace(' ', '%20'),
        urllib.parse.quote(slash, safe=':/'),
        urllib.parse.quote(slash, safe='/'),
    }


def _word(name):
    """A pattern for a name standing alone. Only ASCII letters and digits count as joined to it: Chinese text runs on without spaces,
    so 张三的文件 still shows 张三"""
    return re.compile(r'(?<![A-Za-z0-9_])' + re.escape(name) + r'(?![A-Za-z0-9_])', re.I)


class Scrub:
    """Replace the folder and computer names that could tell who the tasker is"""

    def __init__(self, bundle):
        pairs = [(str(bundle.root), '<tool folder>')]
        home = os.environ.get('USERPROFILE') or str(Path.home())
        pairs.append((home, '<home>'))
        pairs += [(short_path(old), new) for old, new in list(pairs)]
        try:
            user = getpass.getuser()
        except Exception:  # noqa: BLE001 - any trouble: there is no name to hide
            user = ''
        self.pairs = []
        for old, new in pairs:
            if old and len(old) > 3:
                for form in _forms(old):
                    self.pairs.append((re.compile(re.escape(form), re.I), new))
        self.pairs.sort(key=lambda pair: -len(pair[0].pattern))  # the tool folder before the home folder it may be in
        names = [(user, '<user>')]
        names += [(n, '<computer>') for n in {os.environ.get('COMPUTERNAME', ''), platform.node()}]
        for name, new in names:
            # two letters of a Latin name match too much; two characters are a whole Chinese name
            if (
                name
                and len(name) > (2 if name.isascii() else 1)
                and name.casefold() not in ('user', 'admin', 'administrator', 'localhost')
            ):
                self.pairs.append((_word(name), new))
                quoted = urllib.parse.quote(name)
                if quoted != name:
                    self.pairs.append((_word(quoted), new))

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
    return {
        'windows': platform.platform(),
        'machine': platform.machine(),
        'processors': os.cpu_count(),
        'python': platform.python_version(),
        'free_bytes': free,
    }


def _mtime(path):
    """When a file was last written; None when it is gone (or not a file)"""
    try:
        return path.stat().st_mtime if path.is_file() else None
    except OSError:
        return None


def latest_results(checks, count=5):
    """The result.json of the last few checks, by when each check started (its folder names had no year before 0.8.2, so December's
    sorted after January's), then by when the file was written"""
    found = []
    for result in checks.glob('*/result.json'):
        when = _mtime(result)
        if when is None:
            continue
        started = (read_json(result, {}) or {}).get('started')
        found.append((str(started) if started else '', when, result))
    return [result for *_, result in sorted(found)][-count:]


def contents(bundle, job=None, extra=None):
    """What goes in, as {name in the ZIP: Path or text}; the video and the .blend are not in it (see make)"""
    out = {}
    version = {k: v for k, v in bundle.version.items() if k not in ('sha256', 'sizes')}
    out['versions.json'] = json.dumps(
        {'tool': version, 'system': _system(), 'made': datetime.datetime.now().isoformat(timespec='seconds')},
        ensure_ascii=False,
        indent=2,
    )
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
            for result in latest_results(checks):
                out[f'shot/checks/{result.parent.name}/result.json'] = result
            logs += list(checks.glob('*/logs/*.log'))
        reports = sorted(folder.glob('work/**/report*.json'))
        for report in reports[-3:]:
            out[f'shot/{report.relative_to(folder).as_posix()}'] = report
    if bundle.temp.is_dir():
        # a check running now may delete its files while they are listed: what is gone is left out
        with contextlib.suppress(OSError):
            logs += [p for p in bundle.temp.rglob('*') if p.name.endswith(('.log', '.crash.txt'))]
    timed = [(when, p) for p in set(logs) if (when := _mtime(p)) is not None]
    logs = [p for _, p in sorted(timed)][-LOGS_KEPT:]
    for index, log in enumerate(logs):
        suffix = (
            'blender.crash.txt'
            if log.name.endswith('.crash.txt')
            else 'render.log'
            if log.name == 'render.log'
            else 'diagnostic.log'
        )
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
                    text = (
                        value
                        if isinstance(value, str)
                        else (
                            _tail(value)
                            if value.suffix == '.log' or value.name.endswith('.crash.txt')
                            else value.read_text('utf-8', 'replace')
                        )
                    )
                except OSError:
                    left_out.append(name)
                    continue
                if name.endswith('.json'):
                    # paths in JSON are escaped (\\, \uXXXX): written out plainly first, so the names can be found
                    with contextlib.suppress(ValueError):
                        text = json.dumps(json.loads(text), ensure_ascii=False, indent=2)
                z.writestr(name, scrub(text))
            for wanted, path, name in (
                (video, job.video if job is not None else None, 'shot/target/original'),
                (
                    blend,
                    job.blend if job is not None else None,
                    f'shot/work/{Path(job.folder).name if job is not None else ""}',
                ),
            ):
                if wanted and path is not None and Path(path).is_file():
                    try:
                        z.write(path, name + Path(path).suffix.lower())
                    except OSError:
                        left_out.append(name + Path(path).suffix.lower())
            z.writestr(
                'READ-ME.txt',
                'Ybtianke Studio 求助文件。文字文件（日志、设置、检查结果）里可能说明你是谁的名字已换成 <tool folder>、<home>、<user> 和 <computer>。\n'
                + '附带的原片和 .blend 文件没有改动，里面可能还有电脑上的文件夹名。\n'
                + 'Ybtianke Studio help file. In the text files (logs, settings, check results), names that could tell who you are were replaced with '
                + '<tool folder>, <home>, <user> and <computer>.\n'
                + 'An attached original video or .blend file is unchanged and can still hold folder names of this computer.\n'
                + f"Original video included: {'yes' if video else 'no'}. Work .blend included: {'yes' if blend else 'no'}.\n"
                + (f"Could not be read: {', '.join(left_out)}\n" if left_out else ''),
            )
        fsutil.replace(part, file)
    finally:
        part.unlink(missing_ok=True)
    return file
