"""One writer per shot, input protection and recoverable delivery."""

from __future__ import annotations

import contextlib
import csv
import datetime
import hashlib
import io
import json
import os
import threading
import time
import uuid

from . import fsutil, jobs
from .packcheck import Stop

ARCHIVE_KEPT = 2  # archived ZIPs of a shot kept besides the one its last check made: the newest ones


def installation(bundle):
    path = bundle.settings / 'installation'
    path.parent.mkdir(exist_ok=True, parents=True)
    if not path.exists():
        tmp = path.with_suffix('.' + uuid.uuid4().hex)
        try:
            tmp.write_text(uuid.uuid4().hex, 'ascii')
            try:
                os.link(tmp, path)
            except FileExistsError:
                pass
            except OSError:
                with contextlib.suppress(FileExistsError):
                    with path.open('x', encoding='ascii') as f:
                        f.write(tmp.read_text('ascii'))
        finally:
            tmp.unlink(missing_ok=True)
    return path.read_text('ascii').strip()


def protect(hold, *paths):
    """Deny native replace, write and delete while an input or preview is in use."""
    if os.name != 'nt':
        return
    import ctypes
    from ctypes import wintypes as w

    api = ctypes.WinDLL('kernel32', use_last_error=True)
    op = api.CreateFileW
    op.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE]
    op.restype = w.HANDLE
    api.CloseHandle.argtypes = [w.HANDLE]
    for path in paths:
        if path:
            handle = op(str(path), 0x80000000, 1, None, 3, 128, None)
            if handle == w.HANDLE(-1).value:
                raise ctypes.WinError(ctypes.get_last_error())
            hold.callback(api.CloseHandle, handle)


class Lease:
    """The OS releases the byte lock and read handles even on process death."""

    def __init__(self):
        self.stack = None

    def acquire(self, j):
        if self.stack:
            return
        j.work_dir.mkdir(parents=True, exist_ok=True)
        with contextlib.ExitStack() as hold:
            f = hold.enter_context((j.work_dir / '.writer').open('a+b'))
            f.seek(0)
            try:
                if os.name == 'nt':
                    import msvcrt

                    msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                raise Stop(
                    '此镜头已打开。可以在“更多”里只读查看。',
                    'This shot is open in another window. Use Read-only view under More.',
                ) from None
            protect(hold, j.start, j.video)
            self.stack = hold.pop_all()

    def release(self):
        if self.stack:
            self.stack.close()
            self.stack = None


@contextlib.contextmanager
def writer(j):
    lease = Lease()
    lease.acquire(j)
    try:
        yield
    finally:
        lease.release()


def revision(stamp):
    return hashlib.sha256(json.dumps(stamp, sort_keys=True).encode()).hexdigest()[:12]


def archive(bundle, job, restore=False, *, synchronous=False):
    """Only ever move this shot's known output. Keep older bytes out of finished."""
    last = job.state.get('last') or {}
    name = last.get('zip')
    if name not in (job.package + '.zip', job.package + '-repair.zip'):
        return
    active = bundle.finished / name
    if jobs.is_link(active):
        return
    folder = job.work_dir / 'archive'
    digest = last.get('zip_sha256', '')
    if restore:
        if digest and len(digest) == 64 and digest.isalnum() and not active.exists():
            old = folder / (digest + '.zip')
            if not old.is_file():
                _name_all(folder)  # it may still be waiting for its name
            if old.is_file() and jobs.sha256(old) == digest:
                bundle.finished.mkdir(exist_ok=True, parents=True)
                old.rename(active)
                from . import upload

                upload.remember(active, digest)
        return
    if active.is_file():
        folder.mkdir(exist_ok=True, parents=True)
        held = folder / f'{uuid.uuid4().hex}{UNNAMED}'
        fsutil.replace(active, held)  # out of finished at once; reading it for its name can take a while
        if synchronous:
            _name_all(folder)
        else:
            threading.Thread(target=_name_all, args=(folder,), daemon=True).start()


UNNAMED = '.unnamed'  # an archived ZIP whose digest is still being read: it gets <sha256>.zip then
_naming = threading.Lock()


def _name_all(folder):
    """Give each archived ZIP still without one its name, <sha256>.zip. Runs beside the window, never touching Blender's data, and
    again in Blender's thread when a ZIP is wanted back before that was done. One at a time"""
    with _naming:
        for held in folder.glob('*' + UNNAMED):
            with contextlib.suppress(OSError):
                fsutil.replace(held, folder / (jobs.sha256(held) + '.zip'))


def reconcile(bundle, job):
    if job.state.get('running') or (job.work_dir / 'publishing.json').exists():
        return
    archive(bundle, job, job.status == jobs.READY)


def publish(job, staged, target, record):
    """Commit intent first. An interrupted rename is reconciled by digest."""
    pending = job.work_dir / 'publishing.json'
    jobs.write_json(pending, record)
    if target.exists():
        folder = job.work_dir / 'archive'
        folder.mkdir(exist_ok=True)
        fsutil.replace(target, folder / (jobs.sha256(target) + '.zip'))
    fsutil.replace(staged, target)
    job.save_state(last=record, uploaded=None)
    pending.unlink(missing_ok=True)


def recover_delivery(job, finished):
    pending = job.work_dir / 'publishing.json'
    rec = jobs.read_json(pending)
    if not rec:
        return
    name = rec.get('zip')
    if name in (job.package + '.zip', job.package + '-repair.zip'):
        file = finished / name
        if file.is_file() and jobs.sha256(file) == rec.get('zip_sha256'):
            job.save_state(last=rec, uploaded=None)
    pending.unlink(missing_ok=True)


def prune_archive(job, kept=ARCHIVE_KEPT):
    """Archived ZIPs (work/archive/<sha256>.zip) grow with every check that is made again: keep the one the shot's last check made
    (it may be put back into finished) and the newest few, delete the others. ZIPs still waiting for their name are left alone"""
    folder = job.work_dir / 'archive'
    if not jobs.inside(job.folder, folder):
        return
    current = (job.state.get('last') or {}).get('zip_sha256')
    found = []
    for p in folder.glob('*.zip'):
        with contextlib.suppress(OSError):
            if p.is_file() and not jobs.is_link(p) and jobs.SHA_RE.fullmatch(p.stem):
                found.append((p.stat().st_mtime_ns, p))
    others = [p for _, p in sorted(found, reverse=True) if p.stem != current]
    for p in others[kept:]:
        with contextlib.suppress(OSError):
            p.unlink()


def prune(job, limit=100 * 1024**2, days=30):
    """Prune generated diagnostics, and archived ZIPs beyond the newest few (prune_archive). Never touch scenes or snapshots."""
    prune_archive(job)
    root = job.work_dir / 'checks'
    latest = (job.state.get('last') or {}).get('check')
    size = 0
    files = [
        p
        for p in root.glob('*/**/*')
        if p.is_file()
        and p.suffix in ('.log', '.json', '.md')
        and p.relative_to(root).parts[0] != latest
        and jobs.inside(root, p)
    ]
    for p in sorted(files, key=lambda p: p.stat().st_mtime, reverse=True):
        info = p.stat()
        if size + info.st_size > limit or time.time() - info.st_mtime > days * 86400:
            p.unlink(missing_ok=True)
        else:
            size += info.st_size


def handoff(bundle, shots):
    from .upload import finished_zip

    folder = bundle.root / 'handoff'
    folder.mkdir(exist_ok=True)
    file = folder / 'verified.csv'
    text = io.StringIO(newline='')
    out = csv.writer(text)
    out.writerow(('package', 'repair', 'revision', 'zip', 'bytes', 'sha256', 'verified_at', 'manual_upload_mark'))
    for j in shots:
        state = j.state
        last = state.get('last') or {}
        if not state.get('running') and finished_zip(bundle, j, verify=True) and last == j.state.get('last'):
            out.writerow(
                (
                    j.package,
                    int(j.fix),
                    revision(last['stamp']),
                    last['zip'],
                    last['zip_bytes'],
                    last['zip_sha256'],
                    datetime.datetime.now().astimezone().isoformat(timespec='seconds'),
                    (state.get('uploaded') or {}).get('at', ''),
                )
            )
    fsutil.atomic_write(file, text.getvalue(), encoding='utf-8-sig')
    return file
