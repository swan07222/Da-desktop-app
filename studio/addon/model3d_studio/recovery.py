"""Bootstrap-safe recovery. This module is also copied outside the replaceable add-on."""
import contextlib
import json
import os
import shutil
from pathlib import Path

JOURNAL = '.update-journal'
NAMES = ('addon', 'skills', 'scripts', 'sample', 'guide', 'studio.py', 'version.json', 'SOURCES.txt')    # update.FOLDERS and FILES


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


def record(app, moves, committed=False):
    temp = app / (JOURNAL + '.part')
    with temp.open('w', encoding='utf-8') as f:
        json.dump(dict(moves=moves, committed=committed), f)
        f.flush()
        os.fsync(f.fileno())
    temp.replace(app / JOURNAL)


def recover(app):
    path = app / JOURNAL
    if not path.exists():
        return
    data = json.loads(path.read_text('utf-8'))
    moves = data['moves']
    if data.get('committed'):
        if (app / '.update-spare').exists():
            shutil.rmtree(app / '.update-spare')
    else:
        legal = {('previous', '.update-spare'), ('.update-old', 'previous')}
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


if __name__ == '__main__':
    app = Path(__file__).resolve().parent
    if (app / JOURNAL).exists():
        with exclusive(app):
            recover(app)
