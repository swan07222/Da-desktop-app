"""Pack a shot, name its characters and check it with the client's own scripts. 打包、写明角色、自检。

One copy of this logic, used by the command line (make_package.py) and by Ybtianke Offline Studio, whose build copies this file.
It holds no rule of the checker: it starts the two skills as they are, in processes of their own, and reads what they answer.
Standard library only.
"""

from __future__ import annotations

import contextlib
import dataclasses
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time
import zipfile

META = 'meta/meta.json'
REBUILD_SCRIPT = 'model_3d/reconstruction/reconstruct.py'
NAME_RE = re.compile(r'[a-z0-9]+(?:_[a-z0-9]+)*-\d+')
WINDOWS = os.name == 'nt'
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)
# A program that writes nothing to its log and makes no files for this long is taken as hung and ended (seconds)
QUIET = 30 * 60
LOOK_EVERY = 5  # seconds between looks at the log's and the output's size
# The packer and the checker never take longer than this: a base, and some seconds per frame of the shot
CEILING, PER_FRAME = 60 * 60, 30


class Stop(Exception):
    """Something has to be put right first: what happened and what to do, in both languages; details for a log"""

    def __init__(self, zh, en, details=''):
        super().__init__(f'{zh}\n  {en}')
        self.zh, self.en, self.details = zh, en, details


class Cancelled(Exception):
    """The person pressed Cancel; everything started has been ended"""


@dataclasses.dataclass
class Tools:
    """The programs to use; blender, ffmpeg and ffprobe left out are found by the skills themselves"""

    skills: Path
    python: str = sys.executable
    blender: str | None = None
    ffmpeg: str | None = None
    ffprobe: str | None = None
    env: dict | None = None
    cancelled: object = None  # () -> bool, asked several times a second
    progress: object = None  # (stage, done, total) -> None

    def script(self, skill, name):
        return Path(self.skills) / skill / 'scripts' / name

    def options(self, *names):
        return [x for n in names if getattr(self, n) for x in (f'--{n}', str(getattr(self, n)))]

    def tell(self, stage, done=0, total=0):
        if self.progress:
            self.progress(stage, done, total)


def split_name(text):
    """'p1_t001-1-repair.zip' → ('p1_t001-1', True)"""
    base = re.sub(r'(\.zip|\.blend)$', '', Path(text).name, flags=re.I)
    repair = base.endswith('-repair')
    return (base[:-7] if repair else base), repair


# ---------- Processes ----------


class _Job:
    """A Windows job object: closing it ends every process inside, also when this program itself is killed"""

    def __init__(self, proc):
        import ctypes
        from ctypes import wintypes

        k = ctypes.WinDLL('kernel32', use_last_error=True)
        k.CreateJobObjectW.restype = wintypes.HANDLE
        k.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        k.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        k.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        k.CloseHandle.argtypes = [wintypes.HANDLE]

        class Basic(ctypes.Structure):
            _fields_ = [
                ('a', ctypes.c_int64),
                ('b', ctypes.c_int64),
                ('flags', wintypes.DWORD),
                ('c', ctypes.c_size_t),
                ('d', ctypes.c_size_t),
                ('e', wintypes.DWORD),
                ('f', ctypes.c_size_t),
                ('g', wintypes.DWORD),
                ('h', wintypes.DWORD),
            ]

        class Extended(ctypes.Structure):
            _fields_ = [('basic', Basic), ('io', ctypes.c_uint64 * 6), ('m', ctypes.c_size_t * 4)]

        self.kernel, self.handle = k, k.CreateJobObjectW(None, None)
        info = Extended()
        info.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if self.handle:
            if not k.SetInformationJobObject(
                self.handle, 9, ctypes.byref(info), ctypes.sizeof(info)
            ) or not k.AssignProcessToJobObject(self.handle, int(proc._handle)):
                self.close()

    def close(self):
        if self.handle:
            self.kernel.CloseHandle(self.handle)
            self.handle = None


def _end_tree(proc):
    if WINDOWS:
        subprocess.run(
            ['taskkill', '/PID', str(proc.pid), '/T', '/F'],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=NO_WINDOW,
            check=False,
        )
    else:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)
    with contextlib.suppress(subprocess.TimeoutExpired):
        proc.wait(timeout=20)


def _grown(log, grows):
    """How much the program has written so far: its log and the files in the folders it makes"""
    total = 0
    for path in (log, *grows):
        with contextlib.suppress(OSError):
            path = Path(path)
            if path.is_dir():
                total += sum(p.stat().st_size for p in path.rglob('*') if p.is_file())
            elif path.exists():
                total += path.stat().st_size
    return total


def run(tools, args, log, watch=None, *, out=None, quiet=QUIET, ceiling=None, grows=()):
    """Run a command to its end with its output in log: (exit code, output). Cancel ends its whole process tree.
    out: a file for the program's standard output alone (its messages, stderr, still go to log), for programs whose answer is on stdout.
    quiet: seconds without any growth of the log, out or the grows folders after which the program counts as hung; ceiling: seconds
    it may take at most. Either one ends the process tree and raises Stop"""
    env = {**(tools.env or os.environ), 'PYTHONIOENCODING': 'utf-8', 'PYTHONUTF8': '1', 'PYTHONDONTWRITEBYTECODE': '1'}
    log.parent.mkdir(parents=True, exist_ok=True)
    how = {'creationflags': NO_WINDOW} if WINDOWS else {'start_new_session': True}
    with contextlib.ExitStack() as files:
        stream = files.enter_context(log.open('wb'))
        answer = files.enter_context(Path(out).open('wb')) if out else None
        # stdin closed: Blender and ffmpeg would otherwise eat the start of the next answer typed
        proc = subprocess.Popen(
            [str(a) for a in args],
            stdin=subprocess.DEVNULL,
            stdout=answer or stream,
            stderr=stream if answer else subprocess.STDOUT,
            env=env,
            **how,
        )
        job = _Job(proc) if WINDOWS else None
        began = last = time.monotonic()
        seen, look = None, began
        try:
            while True:
                try:
                    proc.wait(timeout=0.25)
                    break
                except subprocess.TimeoutExpired:
                    if tools.cancelled and tools.cancelled():
                        raise Cancelled from None
                    if watch:
                        watch()
                    now = time.monotonic()
                    if ceiling and now - began > ceiling:
                        raise Stop(
                            f'这一步用的时间太长（超过 {ceiling // 60:.0f} 分钟），已经停止。请再试一次；仍然这样，请在“帮助”里生成求助文件。',
                            f'This step took too long (over {ceiling // 60:.0f} minutes) and was stopped. Try again; if it happens again, make a help file under Help.',
                            f'{args}',
                        ) from None
                    if quiet and now >= look:
                        look = now + LOOK_EVERY
                        size = _grown(log, (*grows, *([out] if out else [])))
                        if size != seen:
                            seen, last = size, now
                        elif now - last > quiet:
                            raise Stop(
                                f'这一步已经 {quiet // 60:.0f} 分钟没有任何进展，已经停止。请再试一次；仍然这样，请在“帮助”里生成求助文件。',
                                f'This step made no progress for {quiet // 60:.0f} minutes and was stopped. Try again; if it happens again, make a help file under Help.',
                                f'{args}',
                            ) from None
        finally:
            # Close our kill-on-close job first. taskkill may not be available on
            # restricted desktops, and waiting for it used to delay Cancel by 20s.
            if job and job.handle:
                job.close()
                with contextlib.suppress(subprocess.TimeoutExpired):
                    proc.wait(timeout=2)
            if proc.poll() is None:
                _end_tree(proc)
    return proc.returncode, log.read_text('utf-8', 'replace')


# ---------- Packing ----------


def pack(tools, work, name, out, options=None, frames=0):
    """Run the pack skill; the ZIP it made"""
    args = [
        tools.python,
        tools.script('white-model-reference-pack', 'run.py'),
        'pack',
        work,
        '--id',
        name,
        '--out',
        out,
        *tools.options('blender', 'ffmpeg', 'ffprobe'),
    ]
    for key, value in (options or {}).items():
        if value:
            args += [f'--{key}', value]

    def watch():
        done = sum(1 for _ in out.glob('run-*/rendered/frame-*.png'))
        tools.tell('render' if done else 'pack', done, frames)

    tools.tell('pack')
    code, said = run(
        tools, args, out.parent / f'{out.name}.log', watch, grows=(out,), ceiling=CEILING + PER_FRAME * max(0, frames)
    )
    result = {}
    for line in reversed(said.splitlines()):
        if line.startswith('{'):
            with contextlib.suppress(ValueError):
                result = json.loads(line)
                break
    if code or not result.get('package'):
        why = [str(x) for x in result.get('reasons') or said.strip().splitlines()[-3:]]
        lines = ''.join(f'\n  - {x}' for x in why)
        raise Stop(f'打包没有成功：{lines}', 'Packing did not work (the reasons are listed above).', said[-4000:])
    return Path(result['package'])


def rewrite(source, target, links=None):
    """Copy a package with its five folders at the ZIP's root (the pack skill puts them in one folder), adding links to meta.json.
    target only appears once it is whole."""
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_suffix('.part')
    try:
        with zipfile.ZipFile(source) as old, zipfile.ZipFile(part, 'w', zipfile.ZIP_DEFLATED, allowZip64=True) as new:
            meta = next((n for n in old.namelist() if n == META or n.endswith('/' + META)), None)
            if meta is None:
                raise Stop('包里没有 meta/meta.json。', 'The package has no meta/meta.json.')
            prefix = meta[: -len(META)]
            for item in old.infolist():
                if item.is_dir() or not item.filename.startswith(prefix):
                    continue
                name = item.filename[len(prefix) :]
                if name == META and links:
                    data = json.loads(old.read(item).decode('utf-8-sig'))
                    data['actor_links'] = links
                    # the entry keeps the time of the one it replaces: the same package and names give the same bytes
                    info = zipfile.ZipInfo(name, item.date_time)
                    info.compress_type = zipfile.ZIP_DEFLATED
                    new.writestr(info, json.dumps(data, ensure_ascii=False, indent=2))
                    continue
                info = zipfile.ZipInfo(name, item.date_time)
                info.compress_type = zipfile.ZIP_DEFLATED  # a ZipInfo does not take the archive's own setting
                with old.open(item) as src, new.open(info, 'w', force_zip64=True) as dst:
                    shutil.copyfileobj(src, dst, 1024 * 1024)
        with part.open('rb+') as stream:
            os.fsync(stream.fileno())
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)
    return target


def rebuild_hash(made):
    """SHA-256 of the rebuild script in a package the pack skill made a moment ago. Never call it on a package from elsewhere:
    the hash is what allows the checker to run that script."""
    with zipfile.ZipFile(made) as archive:
        name = next((n for n in archive.namelist() if n == REBUILD_SCRIPT or n.endswith('/' + REBUILD_SCRIPT)), None)
        if name is None:
            raise Stop(
                '打包结果里没有重建脚本，无法检查。请再检查一次；仍然这样，请在“帮助”里生成求助文件。',
                'The package has no rebuild script, so it cannot be checked. Check again; if it happens again, make a help file under Help.',
                f'{REBUILD_SCRIPT} not in {Path(made).name}',
            )
        return hashlib.sha256(archive.read(name)).hexdigest()


# ---------- Checking ----------


@dataclasses.dataclass
class Answer:
    """What the QC skill said of one package"""

    item: dict
    raw: dict
    report_dir: Path

    @property
    def passed(self):
        """The site's rule (modules/qc checkUpload): every machine rule passed"""
        return self.item.get('machine_status') == 'passed'

    @property
    def findings(self):
        return [f for f in self.raw.get('findings', []) if f.get('level') in ('fail', 'warn')]

    @property
    def fails(self):
        return [f for f in self.findings if f['level'] == 'fail']

    @property
    def characters(self):
        return sorted((((self.raw.get('layers') or {}).get('geometry')) or {}).get('characters') or {})

    @property
    def rebuild(self):
        return ((self.raw.get('layers') or {}).get('manifest') or {}).get('rebuild') or {}

    @property
    def needs_names(self):
        return bool(self.characters) and any(f['id'] == 'actor_links' for f in self.fails)

    @property
    def mended(self):
        """The checker may mend a package (missing declarations, repeated frames) in a copy: what it judged is that copy"""
        path = (self.item.get('corrected_package') or {}).get('path')
        return Path(path) if path else None


def check(tools, package, out, script_sha256=None, frames=0):
    """Run the QC skill on a package"""
    args = [
        tools.python,
        tools.script('white-model-script-qc', 'run_qc.py'),
        package,
        '--mode',
        'machine',
        '--native',
        '--out',
        out,
        *tools.options('blender', 'ffmpeg', 'ffprobe'),
    ]
    if script_sha256:
        args += ['--approved-script-sha256', script_sha256]
    tools.tell('check')
    code, said = run(
        tools, args, out.parent / f'{out.name}.log', grows=(out,), ceiling=CEILING + PER_FRAME * max(0, frames)
    )
    try:
        items = json.loads((out / 'summary.json').read_text(encoding='utf-8'))['items']
        if not isinstance(items, list) or len(items) != 1 or not isinstance(items[0], dict):
            raise ValueError('Expected one report')
        item = items[0]
        report = Path(item['report_dir'])
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        raise Stop('自检没有跑完，请重试。', 'The check did not finish. Please try again.', said[-4000:]) from None
    try:
        raw = json.loads((report / 'raw.qc.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        raw = {}
    if (
        not isinstance(raw, dict)
        or not isinstance(raw.get('findings'), list)
        or not all(isinstance(f, dict) and 'id' in f and 'level' in f for f in raw['findings'])
    ):
        raise Stop('检查报告不完整，请重试。', 'Incomplete checker report. Retry.', said[-4000:])
    if code and item.get('machine_status') == 'passed':
        raise Stop('检查没有正常结束，请重试。', 'The checker stopped unexpectedly. Check again.', said[-4000:])
    return Answer(item, raw, report)


def pack_and_check(tools, work, name, temp, *, options=None, links=None, ask=None, frames=0):
    """Pack, then check with the rebuild test. links: {character: person in the video} when already known; ask(characters) gives
    them otherwise (None: stop there). Returns (package, Answer) of the last check."""
    made = pack(tools, work, name, temp / 'pack', options, frames)
    approved = rebuild_hash(made)
    package = rewrite(made, temp / f'{name}.zip', links)
    answer = check(tools, package, temp / 'check-1', approved, frames)
    if answer.needs_names and ask:
        links = ask(answer.characters)
        if links:
            package = rewrite(package, temp / 'named' / f'{name}.zip', links)
            answer = check(tools, package, temp / 'check-2', approved, frames)
    return package, answer


def deliver(package, answer, target):
    """Put a passed package at target; refuses any other"""
    if not answer.passed:
        raise ValueError('only a package that passed is delivered')
    return rewrite(answer.mended or package, target)


def new_folder(parent):
    """A fresh work folder with a short name: the tools add about 110 characters to it and Windows stops at 260. The name begins with
    the year (two digits: within selftest.LONGEST_ROOT's budget), so names sort by time across New Year"""
    stamp = f'{datetime.datetime.now():%y%m%d%H%M%S}'
    for n in range(100):
        folder = Path(parent) / f'{stamp}{n or ""}'
        with contextlib.suppress(FileExistsError):
            folder.mkdir(parents=True)
            return folder
    raise Stop('无法新建工作文件夹。', 'Could not make a work folder.')


def remove_folder(folder):
    """Delete a work folder; a file still held for a moment by an ended program is tried again"""
    for wait in (0, 0.3, 1, 2):
        time.sleep(wait)
        shutil.rmtree(folder, ignore_errors=True)
        if not Path(folder).exists():
            return True
    return False
