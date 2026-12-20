"""Studio's heartbeat for the desktop app: <Studio folder>/tmp/studio-status.json, written every EVERY seconds while Studio runs in
Blender, and taken away when it closes. The app shows from it a long task and how far it is, the last error shown, and that Blender
stopped answering (the "at" stamp gets old).

    {"pid": 1234, "at": "2026-12-18T10:00:00Z", "version": "0.8.2", "shot": "p1_t001-1" | null,
     "step": "choose" | "prepare" | "work" | "check" | null, "busy": "check" | null, "progress": 0.4 | null,
     "error": {"zh": "...", "en": "..."} | null}

Pure Python (no bpy): flow_app.py feeds it from model.now, the tests use it directly. The file is replaced whole (written beside it,
then renamed), so a reader never sees half of it. A write or a removal that fails is let go: it never stops Studio.
"""

from __future__ import annotations

import datetime
import json
import os
from pathlib import Path

from . import fsutil

FILE = 'studio-status.json'
EVERY = 3.0  # seconds between writes
STEPS = {1: 'choose', 2: 'prepare', 3: 'work', 4: 'check'}
KEYS = ('pid', 'at', 'version', 'shot', 'step', 'busy', 'progress', 'error')


def stamp(when=None):
    """UTC, ISO 8601 with Z: 2026-12-18T10:00:00Z"""
    when = (
        datetime.datetime.now(datetime.timezone.utc)
        if when is None
        else datetime.datetime.fromtimestamp(when, datetime.timezone.utc)
    )
    return when.strftime('%Y-%m-%dT%H:%M:%SZ')


def words(value):
    """{'zh', 'en'} from what Studio shows as an error ({'text': [zh, en]}, or [zh, en]); None when there is none"""
    if isinstance(value, dict):
        value = value.get('text')
    if isinstance(value, (list, tuple)) and len(value) >= 2 and (value[0] or value[1]):
        return {'zh': str(value[0] or '')[:300], 'en': str(value[1] or '')[:300]}
    return None


def how_far(progress):
    """0..1 from model.now.progress ({'n', 'of', 'done', 'total'}: the stage of all, and how far that stage is), or None"""
    if not isinstance(progress, dict):
        return None
    try:
        n, of = int(progress.get('n') or 1), int(progress.get('of') or 1)
        done, total = float(progress.get('done') or 0), float(progress.get('total') or 0)
    except (TypeError, ValueError):
        return None
    if of < 1:
        return None
    part = min(max(done / total, 0.0), 1.0) if total > 0 else 0.0
    return round(min(max((min(max(n, 1), of) - 1 + part) / of, 0.0), 1.0), 3)


def value(m, shot=None, version=None, handing=None, pid=None, when=None):
    """What to write, from model.now (m): shot, the open shot's name (None for none or the practice); handing, (bytes, of all)
    while ZIPs are copied to a USB stick"""
    progress = getattr(m, 'progress', None)
    busy = (str(progress.get('kind') or '')[:40] or None) if isinstance(progress, dict) else None
    far = how_far(progress) if busy else None
    if busy is None and handing:
        done, total = handing
        busy, far = 'hand_in', round(min(max(done / total, 0.0), 1.0), 3) if total else None
    error = words(getattr(m, 'trouble', None))
    if error is None:
        error = next((w for w in map(words, getattr(m, 'unfit', None) or []) if w), None)
    return {
        'pid': os.getpid() if pid is None else pid,
        'at': stamp(when),
        'version': str(version) if version else None,
        'shot': shot or None,
        'step': STEPS.get(getattr(m, 'step', None)),
        'busy': busy,
        'progress': far,
        'error': error,
    }


def write(folder, data):
    """tmp/studio-status.json, whole: only the known keys. True when written; a failure is let go"""
    try:
        folder = Path(folder)
        folder.mkdir(parents=True, exist_ok=True)
        # no fsync: it is written again in a few seconds, and an old one after a power cut does no harm
        fsutil.atomic_write(folder / FILE, json.dumps({k: data.get(k) for k in KEYS}, ensure_ascii=False), sync=False)
        return True
    except Exception:  # noqa: BLE001 - a heartbeat must never stop Studio
        return False


def remove(folder, pid=None):
    """Studio closes: the file goes, but only when this Studio wrote it (a Studio started again may have written it already)"""
    try:
        file = Path(folder) / FILE
        try:
            mine = json.loads(file.read_text('utf-8')).get('pid') == (os.getpid() if pid is None else pid)
        except ValueError:
            mine = True  # half a file is nobody's
        if mine:
            file.unlink()
        return mine
    except Exception:  # noqa: BLE001 - nothing to remove, or it cannot be: never a reason to fail on closing
        return False
