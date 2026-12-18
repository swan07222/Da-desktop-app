"""Files written whole or not at all, and the one way of comparing version numbers. Pure Python (no bpy): Studio, studio.py, the
desktop app's helper, build.py and the tests all use it.

atomic_write() writes beside the target (a .part name no other writer shares), flushes it to the disk, then renames it over the
target. Windows refuses that rename for a moment while another process (the desktop app's helper, a virus scanner, Explorer's
preview) has the target open, so the rename is tried again for a few seconds before it counts as a failure.
recovery.py keeps a small copy of this for the one case where it runs alone (app/recover.py, before the add-on can be imported)."""
from __future__ import annotations

import contextlib
import json
import os
from pathlib import Path
import re
import shutil
import threading
import time
import uuid

# seconds to wait before each new try of a rename Windows refused because the target was open: about 3 s in all
RETRY = (0.02, 0.05, 0.1, 0.2, 0.4, 0.8, 1.5)
BUSY = {5, 32, 33}                 # ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION


def busy(exc):
    """A Windows error that passes when the other program lets the file go"""
    return isinstance(exc, PermissionError) or getattr(exc, 'winerror', None) in BUSY


def replace(source, target, delays=RETRY):
    """os.replace, tried again while Windows says the target is in use"""
    for delay in (*delays, None):
        try:
            os.replace(source, target)
            return
        except OSError as exc:
            if delay is None or not busy(exc):
                raise
            time.sleep(delay)


def part_name(path):
    """A .part file beside path that no other writer (thread or process) uses"""
    path = Path(path)
    return path.with_name(f'{path.name}.{os.getpid()}-{threading.get_ident()}-{uuid.uuid4().hex[:8]}.part')


def _sync_folder(folder):
    """The rename itself on the disk too (POSIX only; NTFS logs it with the file)"""
    if os.name == 'nt':
        return
    with contextlib.suppress(OSError):
        fd = os.open(folder, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


def atomic_write(path, data, encoding='utf-8', sync=True):
    """Write data (bytes, or text in encoding) to path whole or not at all, also when the power goes"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(data, str):
        data = data.encode(encoding)
    part = part_name(path)
    try:
        with part.open('wb') as stream:
            stream.write(data)
            stream.flush()
            if sync:
                os.fsync(stream.fileno())
        replace(part, path)
        if sync:
            _sync_folder(path.parent)
    finally:
        with contextlib.suppress(OSError):
            part.unlink(missing_ok=True)
    return path


def write_json(path, value, indent=2, sync=True):
    return atomic_write(path, json.dumps(value, ensure_ascii=False, indent=indent), sync=sync)


def atomic_copy(source, target, sync=True):
    """Copy source to target whole or not at all: the copy is checked for its size before it takes target's place"""
    target = Path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    part = part_name(target)
    try:
        with Path(source).open('rb') as src, part.open('wb') as dst:
            shutil.copyfileobj(src, dst, 1 << 20)
            dst.flush()
            if sync:
                os.fsync(dst.fileno())
        if part.stat().st_size != Path(source).stat().st_size:
            raise OSError(f'the copy of {Path(source).name} is not whole')
        os.utime(part)
        replace(part, target)
    finally:
        with contextlib.suppress(OSError):
            part.unlink(missing_ok=True)
    return target


@contextlib.contextmanager
def lock(file):
    """Hold a lock file across processes (released by the system when the process ends). OSError at once when another holds it"""
    file = Path(file)
    file.parent.mkdir(parents=True, exist_ok=True)
    with file.open('a+b') as f:
        f.seek(0)
        if os.name == 'nt':
            import msvcrt
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


# ---------- Version numbers ----------

def version_key(text):
    """'0.8.10' -> (0, 8, 10): the numbers in a version, for comparing. '' or None -> ()"""
    return tuple(int(x) for x in re.findall(r'\d+', str(text or '')))


def newer(a, b):
    """a is a later version than b"""
    return version_key(a) > version_key(b)
