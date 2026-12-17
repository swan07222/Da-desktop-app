"""Finished ZIPs the tasker still has to hand in. Taskers have no internet and no network: a passed ZIP is copied onto a
USB stick, into its Model3D-hand-in folder, for the team leader to upload. The copy is read back and compared with the
ZIP's hash before it counts; then the shot is marked as handed in. The tool makes no network connection.
A ZIP made again after being marked (another size or time) counts as not handed in."""

import contextlib
import csv
import ctypes
import datetime
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading

from . import jobs
from .packcheck import Stop

HAND_IN = 'Model3D-hand-in'          # the folder on the USB stick; the team leader uploads what is in it
LIST = 'hand-in.csv'                  # one line per ZIP copied there, so the leader can see what came and that it is whole


BIG = 32 << 20                        # a ZIP this size or bigger is read beside the window when soon=True

_digests = {}                         # (path, size, time written) -> sha256 of the ZIP as it was then; another write has another key
_reading = set()                      # keys being read in a thread now
_lock = threading.Lock()


def _stamp(path):
    info = path.stat()
    return [info.st_size, info.st_mtime_ns]


def remember(path, digest):
    """The sha256 of a ZIP just written (the check worked it out in its own thread), so that it is not read again"""
    with contextlib.suppress(OSError), _lock:
        _digests[(str(path), *_stamp(path))] = digest


def _read(path, key):
    """Read the ZIP and keep its digest, when it was not written again meanwhile. None when it was"""
    digest = jobs.sha256(path)
    if [*key[1:]] != _stamp(path):
        return None
    with _lock:
        _digests[key] = digest
    return digest


def _digest(path, stamp, soon):
    """The ZIP's sha256 as it is now. soon: a big one not read yet is read in a thread, and '' is the answer until it is done"""
    key = (str(path), *stamp)
    with _lock:
        known = _digests.get(key)
        if known is None and soon and stamp[0] >= BIG:
            if key not in _reading:
                _reading.add(key)
                threading.Thread(target=_read_beside, args=(path, key), daemon=True).start()
            return ''
    return known if known is not None else _read(path, key)


def _read_beside(path, key):
    try:
        _read(path, key)
    except OSError:
        pass
    finally:
        with _lock:
            _reading.discard(key)


def finished_zip(bundle, job, *, verify=False, soon=False):
    """The ZIP of the shot's last passed check, if it is still in finished/. Its digest is read once per ZIP (size and time written);
    verify: read it again now. soon: from Blender's own thread, which must not stop for a big ZIP: one being read in a thread counts
    while its size and time are those of the check, and stops counting when it turns out other"""
    last = job.state.get('last') or {}
    if job.status != jobs.READY or not last.get('zip_sha256') or not last.get('zip'):
        return None
    if last['zip'] != job.package + ('-repair' if job.fix else '') + '.zip':
        return None
    path = bundle.finished / last['zip']
    if path.parent != bundle.finished or jobs.is_link(path) or not path.is_file():
        return None
    try:
        stamp = _stamp(path)
        if stamp[0] != last.get('zip_bytes'):
            return None
        if verify:
            digest = _read(path, (str(path), *stamp))
        else:
            digest = _digest(path, stamp, soon)
        if digest == '':
            return path                                  # being read beside the window
        if digest != last['zip_sha256'] or _stamp(path) != stamp:
            return None
        return path
    except OSError:
        return None


def handed_record(bundle, job, soon=False):
    """{'at': 'YYYY-MM-DD HH:MM', 'to': 'E:'} of the last hand-in of this shot's ZIP, or None (also when the ZIP was made again since).
    'to' is empty when the tasker said they copied it by hand. soon: as in finished_zip()"""
    path = finished_zip(bundle, job, soon=soon)
    mark = job.state.get('uploaded') or {}
    if path and mark.get('zip') == path.name and mark.get('stamp') == _stamp(path) and mark.get('at'):
        return {'at': mark['at'], 'to': mark.get('to') or ''}
    return None


def uploaded(bundle, job, soon=False):
    """When the tasker marked this shot's ZIP as uploaded, or None (also when the ZIP was made again since)"""
    path = finished_zip(bundle, job, soon=soon)
    mark = job.state.get('uploaded') or {}
    if path and mark.get('zip') == path.name and mark.get('stamp') == _stamp(path):
        return mark.get('at')
    return None


def waiting(bundle, found, soon=False):
    """[{'package', 'zip': Path}] of passed shots whose ZIP is not marked as uploaded. soon: as in finished_zip()"""
    out = []
    for job in found:
        path = finished_zip(bundle, job, soon=soon)
        if path and not uploaded(bundle, job, soon=soon):
            out.append({'package': job.package, 'zip': path})
    return out


def mark(bundle, job, done=True, to=''):
    path = finished_zip(bundle, job, verify=True)
    if done and path:
        job.save_state(uploaded={'zip': path.name, 'stamp': _stamp(path), 'at': datetime.datetime.now().strftime('%Y-%m-%d %H:%M'),
                                 'to': to})
    elif not done:
        job.save_state(uploaded=None)


def drives():
    """[{'root': 'E:\\', 'name': 'E: KINGSTON'}] of the USB sticks (removable drives) plugged in now"""
    if sys.platform != 'win32':
        return []
    kernel = ctypes.windll.kernel32
    found, mask = [], kernel.GetLogicalDrives()
    for i in range(26):
        if not mask & (1 << i):
            continue
        root = f'{chr(65 + i)}:\\'
        if kernel.GetDriveTypeW(root) != 2:                    # DRIVE_REMOVABLE
            continue
        label = ctypes.create_unicode_buffer(261)
        if not kernel.GetVolumeInformationW(root, label, 261, None, None, None, None, 0):
            continue                                          # a card reader with no card in it
        found.append({'root': root, 'name': f'{root[:2]} {label.value}'.strip()})
    return found


def _fail(exc):
    if getattr(exc, 'winerror', None) in (39, 112) or exc.errno == 28:
        return Stop('U 盘满了。请换一个 U 盘，或在 U 盘上空出空间。', 'The USB stick is full. Use another stick or free some space on it.', str(exc))
    if getattr(exc, 'winerror', None) in (19,) or exc.errno == 30:
        return Stop('U 盘不能写入（写保护）。请打开写保护开关或换一个 U 盘。', 'The USB stick cannot be written to (write-protected). Switch off the lock or use another stick.', str(exc))
    return Stop('复制到 U 盘时出错。请不要拔出 U 盘，再试一次。', 'Copying to the USB stick went wrong. Keep the stick plugged in and try again.', f'{type(exc).__name__}: {exc}')


class _Counted:
    """A file being read, telling how many bytes have gone by (for the progress line)"""

    def __init__(self, f, tell):
        self.f, self.tell = f, tell

    def read(self, n=-1):
        data = self.f.read(n)
        self.tell(len(data))
        return data


def _copy(path, target, want, tell=lambda n: None):
    """path to target through a .part file, flushed to the stick and read back: a stick pulled out too early never leaves a
    whole-looking ZIP behind. tell(n): n more bytes copied"""
    part = target.with_name(target.name + '.part')
    try:
        with path.open('rb') as src, part.open('wb') as dst:
            shutil.copyfileobj(_Counted(src, tell), dst, 1 << 20)
            dst.flush()
            os.fsync(dst.fileno())
        if jobs.sha256(part) != want:
            raise Stop('复制到 U 盘的文件不完整。请换一个 U 盘再试。', 'The copy on the USB stick is not whole. Try again with another stick.')
        os.replace(part, target)
    finally:
        part.unlink(missing_ok=True)


def to_usb(bundle, found, root, hold=lambda job: contextlib.nullcontext(), tell=lambda done, total: None):
    """Copy the passed ZIPs of these shots into root/Model3D-hand-in and mark them as handed in (hold(job): the shot's
    write lock while it is marked). Returns [(package, 'copied' | 'already')]. Raises Stop when the stick is missing, full
    or fails. Touches no Blender data, so it can run in a thread; tell(done, total): bytes copied so far, of all"""
    root = Path(root)
    items = [(job, finished_zip(bundle, job, verify=True)) for job in found]
    items = [(job, path) for job, path in items if path]
    if not items:
        raise Stop('没有已通过检查的 ZIP 可以交出。', 'There is no passed ZIP to hand in.')
    if not root.is_dir():
        raise Stop('找不到这个 U 盘。请插好 U 盘后按“再看一次”。', 'That USB stick is not there. Plug it in and press “Look again”.')
    folder = root / HAND_IN
    try:
        folder.mkdir(exist_ok=True)
        need = sum(path.stat().st_size for job, path in items)
        if shutil.disk_usage(folder).free < need + (16 << 20):
            raise Stop(f'U 盘空间不够：需要 {need / 1e6:.0f} MB。请换一个 U 盘，或空出空间。',
                       f'Not enough space on the USB stick: {need / 1e6:.0f} MB is needed. Use another stick or free some space.')
        done, moved = [], [0]
        tell(0, need)

        def went(n):
            moved[0] += n
            tell(moved[0], need)
        for job, path in items:
            want = job.state['last']['zip_sha256']
            target = folder / path.name
            if target.is_file() and target.stat().st_size == path.stat().st_size and jobs.sha256(target) == want:
                done.append((job.package, 'already'))
                went(path.stat().st_size)
            else:
                _copy(path, target, want, went)
                done.append((job.package, 'copied'))
                _listed(folder, job, path, want, bundle.version.get('tool', ''))
            with hold(job):
                mark(bundle, job, True, to=root.drive or str(root))
        return done
    except OSError as exc:
        raise _fail(exc) from exc


def _listed(folder, job, path, want, tool):
    file = folder / LIST
    new = not file.is_file()
    with file.open('a', encoding='utf-8-sig' if new else 'utf-8', newline='') as f:
        out = csv.writer(f)
        if new:
            out.writerow(('package', 'repair', 'zip', 'bytes', 'sha256', 'copied_at', 'tool'))
        out.writerow((job.package, int(bool(job.fix)), path.name, path.stat().st_size, want,
                      datetime.datetime.now().astimezone().isoformat(timespec='seconds'), tool))
        f.flush()
        os.fsync(f.fileno())


def show(path):
    """Explorer, with the file selected"""
    subprocess.Popen(['explorer', f'/select,{path}'])


def copy(path):
    """The file on the clipboard, as Explorer's Copy does: Ctrl+V in a browser's file box or a folder pastes it"""
    if sys.platform != 'win32':
        return False
    from ctypes import wintypes
    user, kernel = ctypes.windll.user32, ctypes.windll.kernel32
    kernel.GlobalAlloc.restype, kernel.GlobalAlloc.argtypes = wintypes.HGLOBAL, [wintypes.UINT, ctypes.c_size_t]
    kernel.GlobalLock.restype, kernel.GlobalLock.argtypes = ctypes.c_void_p, [wintypes.HGLOBAL]
    kernel.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    kernel.GlobalFree.argtypes = [wintypes.HGLOBAL]
    user.SetClipboardData.restype, user.SetClipboardData.argtypes = wintypes.HANDLE, [wintypes.UINT, wintypes.HANDLE]
    user.OpenClipboard.argtypes = [wintypes.HWND]
    user.RegisterClipboardFormatW.restype = wintypes.UINT

    def put(kind, data):
        handle = kernel.GlobalAlloc(0x0002, len(data))        # GMEM_MOVEABLE; the clipboard owns it afterwards
        ctypes.memmove(kernel.GlobalLock(handle), data, len(data))
        kernel.GlobalUnlock(handle)
        if not user.SetClipboardData(kind, handle):
            kernel.GlobalFree(handle)
            return False
        return True

    files = (str(path) + '\0\0').encode('utf-16-le')
    dropfiles = (20).to_bytes(4, 'little') + bytes(12) + (1).to_bytes(4, 'little')    # DROPFILES: offset, point, fNC, wide
    if not user.OpenClipboard(None):
        return False
    try:
        user.EmptyClipboard()
        ok = put(15, dropfiles + files)                                                  # CF_HDROP
        put(user.RegisterClipboardFormatW('Preferred DropEffect'), (1).to_bytes(4, 'little'))   # copy, not move
        return bool(ok)
    finally:
        user.CloseClipboard()
