"""Bootstrap-safe recovery. This module is also copied outside the replaceable add-on (app/recover.py), where it runs alone with
`python -I`: it may import nothing of the add-on, so it keeps its own small copy of fsutil's write-and-replace."""

import contextlib
import datetime
import json
import os
import shutil
import sys
import time
import uuid
from pathlib import Path

JOURNAL = '.update-journal'
NAMES = (
    'addon',
    'skills',
    'scripts',
    'sample',
    'guide',
    'studio.py',
    'version.json',
    'SOURCES.txt',
)  # update.FOLDERS and FILES
SPARE = '.update-spare'
LEFTOVER = '.update-leftover-'  # a spare that could not be deleted at once: deleted at a later start, never in the way of an update
LOG = 'recover.log'  # in app/settings: what recover.py did when it ran alone and failed
RETRY = (0.02, 0.05, 0.1, 0.2, 0.4, 0.8, 1.5)  # as fsutil.RETRY


@contextlib.contextmanager
def exclusive(app):
    with (app / 'settings' / 'update.lock').open('a+b') as f:
        f.seek(0)
        if os.name == 'nt':
            import msvcrt

            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def _replace(source, target):
    """os.replace, tried again for a few seconds while Windows says the target is in use (fsutil.replace)"""
    for delay in (*RETRY, None):
        try:
            os.replace(source, target)
            return
        except OSError as exc:
            if delay is None or not (isinstance(exc, PermissionError) or getattr(exc, 'winerror', None) in (5, 32, 33)):
                raise
            time.sleep(delay)


def record(app, moves, committed=False):
    temp = app / f'{JOURNAL}.{os.getpid()}-{uuid.uuid4().hex[:8]}.part'
    try:
        with temp.open('w', encoding='utf-8') as f:
            json.dump(dict(moves=moves, committed=committed), f)
            f.flush()
            os.fsync(f.fileno())
        _replace(temp, app / JOURNAL)
    finally:
        with contextlib.suppress(OSError):
            temp.unlink(missing_ok=True)


def tidy(app):
    """Delete what earlier swaps could not delete at once. Never an error: it is only disk space"""
    if not (app / JOURNAL).exists():
        _drop_spare(app)  # a spare a committed swap could not delete then
    for old in app.glob(LEFTOVER + '*'):
        shutil.rmtree(old, ignore_errors=True)


def _drop_spare(app):
    """After a committed swap the version before the previous one is not needed. When Windows holds one of its files, it is renamed
    out of the way and deleted at a later start: the update itself has worked"""
    spare = app / SPARE
    if not spare.exists():
        return
    shutil.rmtree(spare, ignore_errors=True)
    if spare.exists():
        with contextlib.suppress(OSError):
            spare.rename(app / f'{LEFTOVER}{uuid.uuid4().hex[:8]}')


def recover(app):
    path = app / JOURNAL
    if not path.exists():
        tidy(app)
        return
    data = json.loads(path.read_text('utf-8'))
    if not isinstance(data, dict) or not isinstance(data.get('moves'), list):
        raise ValueError('The update journal is damaged')
    moves = data['moves']
    if data.get('committed'):
        _drop_spare(
            app
        )  # best effort: the swap itself is done, and a spare left behind is dropped before the next swap
    else:
        legal = {('previous', SPARE), ('.update-old', 'previous')}
        for name in NAMES:
            legal.add((name, '.update-old/' + name))
            for src in ('previous', '.update-new'):
                legal.add((src + '/' + name, name))
        while moves:
            a, b = moves[-1]
            if (a, b) not in legal:
                raise ValueError('Unexpected update path')
            src, dst = app / a, app / b
            if src.exists() == dst.exists():
                raise OSError('Ambiguous recovery. Preserve both installations.')
            if dst.exists():
                dst.rename(src)
            moves.pop()
            record(app, moves)
        if (app / '.update-old').exists():
            (app / '.update-old').rmdir()
    path.unlink()
    tidy(app)


def main(app):
    """recover.py run alone by the start files: 0 when the tool can start, 1 (with a message and app/settings/recover.log) when not"""
    if not (app / JOURNAL).exists():
        return 0
    try:
        (app / 'settings').mkdir(parents=True, exist_ok=True)
        with exclusive(app):
            recover(app)
        return 0
    except Exception as exc:  # noqa: BLE001 - whatever stops it, the person must be told, and the details kept
        log = app / 'settings' / LOG
        with contextlib.suppress(OSError):
            with log.open('a', encoding='utf-8') as f:
                f.write(f'{datetime.datetime.now().isoformat(timespec="seconds")}  {type(exc).__name__}: {exc}\n')
        print(
            '上次的更新没有完成，工具现在不能启动。请关闭所有 Ybtianke Studio 窗口后再试一次；\n'
            f'仍然不行，请把 {log} 发给分发人员，并保留工具文件夹里的所有文件。\n'
            'The last update did not finish, so the tool cannot start now. Close every Ybtianke Studio window and try again;\n'
            f'if it still fails, send {log} to your coordinator and keep every file in the tool folder.'
        )
        return 1


if __name__ == '__main__':
    sys.exit(main(Path(__file__).resolve().parent))
