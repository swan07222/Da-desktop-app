"""What the tasker is doing now, for the Model3D desktop app: app/settings/now.json.

The app reads it and, only while the tasker is signed in to the website, tells the team leader which shot is open, the step,
whether a check runs and the last check's score. Nothing else is written: no pictures, no file contents, no keystrokes, no
names of people, no paths. The file is replaced whole (written beside it, then renamed), so a reader never sees half of it.

    {"package": "p1_t001-1" | null, "step": "choose" | "prepare" | "work" | "check", "checking": false,
     "check": {"outcome": "passed", "score": 4.5, "parts": {"fail": 0, "warn": 2}, "at": "2026-12-17T10:00:00"} | null,
     "active": true, "at": "2026-12-17T10:01:00"}

Written on a change (another shot, step or check) and every BEAT seconds while there was input in Studio in the last ACTIVE
seconds. Pure Python (no bpy): flow.py feeds it, checks.py tells it when a check starts and ends, tests use it directly.
"""
from __future__ import annotations

import datetime
import json
import os
from pathlib import Path
import re
import threading
import time

FILE = 'now.json'
OPEN = 'open.json'             # the app asks Studio to open a shot: {"package": ..., "at": ..., "card": ..., "frame": ...} (card, frame: optional)
CARD = re.compile(r'[a-z0-9_]{1,60}')    # a finding id of the checker
MOST_FRAMES = 1_000_000
STEPS = {1: 'choose', 2: 'prepare', 3: 'work', 4: 'check'}
BEAT = 60                      # seconds between writes while active
ACTIVE = 120                   # input in the last two minutes counts as working
KEYS = ('package', 'step', 'checking', 'check', 'active', 'at')
LEVELS = ('fail', 'warn')


def stamp(when=None):
    return datetime.datetime.fromtimestamp(time.time() if when is None else when).isoformat(timespec='seconds')


def check_of(result):
    """The small part of a check's result that is shared: outcome, score, how many findings of each level, when"""
    if not isinstance(result, dict) or not result.get('outcome'):
        return None
    score = result.get('score')
    parts = {level: sum(1 for f in result.get('findings') or [] if isinstance(f, dict) and f.get('level') == level) for level in LEVELS}
    return {'outcome': str(result['outcome']), 'score': score if isinstance(score, (int, float)) and not isinstance(score, bool) else None,
            'parts': parts, 'at': str(result.get('at') or result.get('started') or stamp())}


def write(folder, value):
    """now.json, whole: only the known keys"""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / FILE
    part = folder / f'{FILE}.{os.getpid()}.part'
    data = {k: value.get(k) for k in KEYS}
    try:
        part.write_text(json.dumps(data, ensure_ascii=False), 'utf-8')
        os.replace(part, target)
    finally:
        try:
            part.unlink()
        except OSError:
            pass
    return data


def read_request(folder):
    """What the app asked for in app/settings/open.json, and the request taken away: None, or
    {"package": "p1_t001-1", "card": "foot_slide" | None, "frame": 137 | None}. card is the finding id of the problem to stand on
    (the app takes it from the shot's last check), frame a frame to go to; both are only asked, Studio decides"""
    file = Path(folder) / OPEN
    try:
        value = json.loads(file.read_text('utf-8-sig'))
    except (OSError, ValueError):
        return None
    try:
        file.unlink()
    except OSError:
        pass
    if not isinstance(value, dict):
        return None
    package = value.get('package')
    if not (isinstance(package, str) and 0 < len(package) <= 120):
        return None
    card, frame = value.get('card'), value.get('frame')
    return {'package': package,
            'card': card if isinstance(card, str) and CARD.fullmatch(card) else None,
            'frame': frame if isinstance(frame, int) and not isinstance(frame, bool) and 0 <= frame <= MOST_FRAMES else None}


def read_open(folder):
    """The shot the app asked to open (and the request taken away), or ''"""
    asked = read_request(folder)
    return asked['package'] if asked else ''


class Now:
    """The state that is shared, kept here; write() happens only when it changed or a beat is due"""

    def __init__(self, folder, clock=time.time):
        self.folder = Path(folder)
        self.clock = clock
        self.lock = threading.Lock()
        self.state = {'package': None, 'step': 'choose', 'checking': False, 'check': None}
        self.input_at = None
        self.written = None
        self.written_at = 0.0
        self.enabled = True

    def touch(self):
        """There was input in Studio now"""
        self.input_at = self.clock()

    def active(self):
        return self.input_at is not None and self.clock() - self.input_at <= ACTIVE

    def set(self, **changes):
        """Change what is shared (package, step as 1-4 or a name, checking, check); written at once when it differs"""
        with self.lock:
            if 'step' in changes:
                step = changes['step']
                changes['step'] = STEPS.get(step, step) if step in STEPS or step in STEPS.values() else self.state['step']
            if 'package' in changes and changes['package'] != self.state['package'] and 'check' not in changes:
                changes['check'] = None
            self.state.update({k: v for k, v in changes.items() if k in ('package', 'step', 'checking', 'check')})
            return self._maybe(False)

    def beat(self):
        """From the timer: the active flag and the 60-second heartbeat"""
        with self.lock:
            return self._maybe(True)

    def _maybe(self, beat):
        if not self.enabled:
            return None
        now = self.clock()
        value = {**self.state, 'active': self.active()}
        due = beat and value['active'] and now - self.written_at >= BEAT
        if value == self.written and not due:
            return None
        try:
            write(self.folder, {**value, 'at': stamp(now)})
        except OSError:
            return None
        self.written, self.written_at = value, now
        return value

    def leave(self):
        """Studio closes: nobody is working in it any more"""
        with self.lock:
            self.input_at = None
            return self._maybe(False)


_last_input = None


def input_seen():
    """Windows: was there keyboard or mouse input since the last call while Studio's window was in front? Only that it
    happened is read (GetLastInputInfo), never what it was"""
    global _last_input
    if os.name != 'nt':
        return False
    import ctypes
    from ctypes import wintypes

    class LastInput(ctypes.Structure):
        _fields_ = [('cbSize', wintypes.UINT), ('dwTime', wintypes.DWORD)]

    user = ctypes.windll.user32
    info = LastInput(ctypes.sizeof(LastInput), 0)
    if not user.GetLastInputInfo(ctypes.byref(info)):
        return False
    changed = _last_input is not None and info.dwTime != _last_input
    _last_input = info.dwTime
    if not changed:
        return False
    user.GetForegroundWindow.restype = wintypes.HWND
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    pid = wintypes.DWORD(0)
    user.GetWindowThreadProcessId(user.GetForegroundWindow(), ctypes.byref(pid))
    return pid.value == os.getpid()


tracker = None                  # the one in Blender (flow.py starts it); None in studio.py and the tests of other modules


def start(folder, clock=time.time):
    global tracker
    tracker = Now(folder, clock)
    return tracker


def tell(**changes):
    """For checks.py: nothing happens outside Studio's window"""
    if tracker is not None:
        tracker.set(**changes)
