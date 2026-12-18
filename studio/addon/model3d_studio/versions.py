"""The ten latest versions of the work file. Plain copies in work/versions/, so that a beginner can always go back."""
from __future__ import annotations

import contextlib
import datetime
import json
import os
import re
import shutil
import threading

from . import fsutil

KEEP = 10
EVERY = 5 * 60                 # seconds between two versions while working; saving itself is more frequent
NAME = re.compile(r'\d{8}-\d{6}(-\d+)?\.blend')
LABELS = 'labels.json'         # in the versions folder: {file name: key of a text in texts_more.py}, for the saves the tool made for a reason
_lock = threading.RLock()      # one copy at a time, whichever thread makes it
_worker = None                 # the copy keep_soon() is making beside the window


def _folder(job):
    return job.work_dir / 'versions'


def all_of(job):
    """Newest first"""
    folder = _folder(job)
    def order(path):
        return path.name[:15], int(path.stem[16:] or 0)
    return sorted((p for p in folder.iterdir() if NAME.fullmatch(p.name)), key=order, reverse=True) if folder.is_dir() else []


def when(path):
    return datetime.datetime.strptime(path.name[:15], '%Y%m%d-%H%M%S')


def keep(job, always=False, now=None, label=''):
    """Copy the saved work file. always: also when the last version is only minutes old. A version like the last one is not made.
    label: why the tool made it (a key of labels(); the last version, when it is the same, gets it unless it has one already)"""
    if threading.current_thread() is not _worker:
        wait()                                       # the copy beside the window first: versions keep their order
    with _lock:
        return _keep(job, always, now or datetime.datetime.now(), label)


def keep_soon(job, **options):
    """keep(), in a thread: copying a big work file would stop Blender for a moment. Touches no Blender data. Call wait() before the
    work file is written again (on Windows a file being read cannot be replaced)"""
    global _worker
    wait()
    options.setdefault('now', datetime.datetime.now())

    def run():
        with contextlib.suppress(OSError):          # a full disk: the work itself is saved
            keep(job, **options)
    _worker = threading.Thread(target=run, daemon=True)
    _worker.start()


def wait():
    """Until the copy keep_soon() is making is done"""
    worker = _worker
    if worker is not None and worker is not threading.current_thread():
        worker.join()


def _keep(job, always, now, label):
    there = all_of(job)
    info = job.blend.stat()
    if there:
        last = there[0].stat()
        if (last.st_size, last.st_mtime_ns) == (info.st_size, info.st_mtime_ns):
            # Rapid same-size saves can share a filesystem timestamp.
            with there[0].open('rb') as previous, job.blend.open('rb') as current:
                while True:
                    block = previous.read(1024 * 1024)
                    if block != current.read(1024 * 1024):
                        break
                    if not block:
                        _label(job, there[0], label, free=True)
                        return None
        if not always and abs((now - when(there[0])).total_seconds()) < EVERY:
            return None
    folder = _folder(job)
    folder.mkdir(parents=True, exist_ok=True)
    stem = now.strftime('%Y%m%d-%H%M%S')
    same_second = [int(path.stem[16:] or 0) for path in there if path.name.startswith(stem)]
    k = max(same_second, default=-1) + 1
    target = folder / (f'{stem}-{k}.blend' if k else f'{stem}.blend')
    k += 1
    while target.exists():
        target, k = folder / f'{stem}-{k}.blend', k + 1
    part = fsutil.part_name(target)
    try:
        shutil.copy2(job.blend, part)                # its time too: the next keep() compares it with the work file's
        fsutil.replace(part, target)
    finally:
        with contextlib.suppress(OSError):
            part.unlink(missing_ok=True)
    for old in all_of(job)[KEEP:]:
        with contextlib.suppress(OSError):
            old.unlink()
    _label(job, target, label)
    return target


def bring_back(job, version):
    """The work file becomes this version. The present one is kept as a version first"""
    if version not in all_of(job):
        raise FileNotFoundError(version)
    wait()
    part = fsutil.part_name(job.blend)
    with _lock:
        _bring_back(job, version, part)


def _bring_back(job, version, part):
    try:
        shutil.copyfile(version, part)       # before keep(), which may throw the oldest away
        keep(job, always=True, label='going_back')
        os.utime(part)
        fsutil.replace(part, job.blend)
    finally:
        with contextlib.suppress(OSError):
            part.unlink(missing_ok=True)


# ---------- Why a version was made ----------

def labels(job):
    """{file name: key} of the versions the tool made for a reason ('check': before the final check, 'going_back': before an earlier version
    was brought back). The others are plain saves."""
    try:
        data = json.loads((_folder(job) / LABELS).read_text('utf-8'))
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, str)} if isinstance(data, dict) else {}


def _label(job, path, key, free=False):
    """Write the reason beside the versions (never in the .blend). free: only when the version has no reason yet. A failure is not an
    error: the version itself is what counts"""
    if not key:
        return
    with contextlib.suppress(OSError, ValueError):
        found = labels(job)
        if free and path.name in found:
            return
        found[path.name] = key
        found = {name: why for name, why in found.items() if (_folder(job) / name).is_file()}      # the oldest versions are thrown away
        fsutil.write_json(_folder(job) / LABELS, found, indent=1, sync=False)


def _same(a, b):
    if a.stat().st_size != b.stat().st_size:
        return False
    with a.open('rb') as one, b.open('rb') as two:
        while True:
            block = one.read(1024 * 1024)
            if block != two.read(1024 * 1024):
                return False
            if not block:
                return True


def label_newest(job, key):
    """The newest version was kept for this reason, when it holds the saved work as it is now (a check starts from it)"""
    wait()
    with contextlib.suppress(OSError), _lock:
        there = all_of(job)
        if there and _same(there[0], job.blend):
            _label(job, there[0], key, free=True)


def title(job, path):
    """What the list of earlier saves shows: the day and time, and why the tool made it when it did ('Saved before a check')"""
    from . import texts
    key = {'check': 'save_check', 'going_back': 'save_going_back'}.get(labels(job).get(path.name))
    text = when(path).strftime('%Y-%m-%d   %H:%M')
    return f'{text}  ·  {texts.t(key)}' if key and key in texts.TEXTS else text
