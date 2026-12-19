"""flow.py's part for the Ybtianke desktop app (nowfile.py): what the tasker does now, and the app's "Open in Studio"."""
from __future__ import annotations

import contextlib
import time
import traceback

import bpy

from . import jobs, model, nowfile, status
from . import flow


# ---------- What the tasker is doing now, for the Ybtianke app (nowfile.py) ----------


def tell_now():
    """The open shot and step, as the app may show them (a practice shot is no shot)"""
    tracker = nowfile.tracker
    if tracker is None:
        return
    m = model.now
    package = flow.job.package if flow.job and not m.practice else None
    changes = {'package': package, 'step': m.step}
    if package != tracker.state['package']:
        changes['check'] = nowfile.check_of(m.result) if package else None
    tracker.set(**changes)


def _take_open_request():
    """app/settings/open.json: the app's "Open in Studio" for a shot, also while Studio is open already"""
    asked = nowfile.read_request(flow.bundle.settings)
    if asked:
        flow._open_wanted = (asked['package'], time.monotonic(), False)
        flow._landing = None
        if asked['card'] or asked['frame'] is not None:
            flow._landing = {'package': asked['package'], 'card': asked['card'], 'frame': asked['frame'], 'since': time.monotonic(), 'began': False}
    package, since, listed = flow._open_wanted
    if not package:
        return
    if time.monotonic() - since > 120:
        flow._open_wanted = ('', 0.0, False)
        return
    m = model.now
    if flow._task is not None or not flow.can_change() or m.unfit:
        return
    if package == 'practice':              # the app's "Practice": a fresh practice shot, as the button in Studio does
        flow._open_wanted, flow._landing = ('', 0.0, False), None
        m.first = False
        flow.practise()
        flow.redraw()
        return
    if flow.job and flow.job.package == package:
        flow._open_wanted = ('', 0.0, False)
        _land_soon()
        return
    if '/' in package:                     # the app's "Review": a read-only copy in jobs/.incoming/<folder>/<shot>, never a working shot
        found = next((j for j in m.incoming if j.folder.parent.name + '/' + j.package == package), None)
        if found is None:
            if not listed:
                flow._open_wanted = (package, since, True)
                flow.look_again()
            return
        flow._open_wanted, flow._landing = ('', 0.0, False), None
        m.help, m.first = False, False
        from . import desk
        desk.peek(found)
        flow.redraw()
        return
    index = next((i for i, s in enumerate(m.shots) if s.name == package), None)
    if index is None:
        if not listed:                 # a shot the app has just put into jobs: read the list again, once
            flow._open_wanted = (package, since, True)
            flow.look_again()
        return
    flow._open_wanted = ('', 0.0, False)
    m.shot, m.help, m.first = index, False, False
    if flow._landing is None and goes_on(m.shots[index]):      # a begun shot with every name given: the problems, as Continue does, not Identify
        flow._landing = {'package': package, 'card': None, 'frame': None, 'since': time.monotonic(), 'began': False}
    flow.open_shot()
    _land_soon()
    flow.redraw()


def goes_on(shot):
    """A shot that was begun and whose people all have different names: opening it goes on at its problems (the names are kept in its state)"""
    j = shot.job
    if not j or j.problem or shot.status not in (jobs.WORKING, jobs.PROBLEMS, jobs.READY):
        return False
    state = j.state
    links = state.get('links') or {}
    names = [str(links.get(p.get('object'), '')).strip().casefold() for p in state.get('people') or [] if isinstance(p, dict)]
    return bool(names) and all(names) and len(set(names)) == len(names)


def _land_soon():
    if flow._landing and not bpy.app.timers.is_registered(_land):
        bpy.app.timers.register(_land, first_interval=.3)


def _land():
    """Timer, after the app's "Open at the problem": once that shot is open, stand on its first problem (the card the app named, when
    Studio has it) and on the frame asked for. Whatever is not possible (names not given yet, another job running) is left as it is"""
    try:
        return _land_once()
    except Exception:                       # noqa: BLE001 - a timer that raises is dropped, and _landing would never be cleared
        traceback.print_exc()
        flow._landing = None
        return None


def _land_once():
    land, m = flow._landing, model.now
    if land is None:
        return None
    if time.monotonic() - land['since'] > 180 or m.practice or m.peek:
        flow._landing = None
        return None
    if flow.working() or not flow.can_change():
        return .3                       # still opening, or a check runs
    if not flow.job or flow.job.package != land['package']:
        flow._landing = None                 # it did not open (a problem with the shot, or Studio was busy)
        return None
    from . import ui
    if not land['began']:
        land['began'] = True
        m.help, m.first = False, False
        ui.begin_work()                 # the first problem: from the last full check while it holds, else a quick check
        if flow.working():
            return .3                   # the quick check's cards come when it ends
    flow._landing = None
    index = next((i for i, c in enumerate(m.cards) if c.id == land['card']), None) if land['card'] and m.showing_cards else None
    if index is not None and index != m.card:
        m.card = index
        ui.show_card()
    if land['frame'] is not None:
        scene = bpy.context.scene
        scene.frame_set(min(max(land['frame'], scene.frame_start), scene.frame_end))
    flow.redraw()
    return None


def _now_tick():
    """Every two seconds: a request to open a shot, input in Studio, and now.json. It must never stop"""
    try:
        _take_open_request()
        tracker = nowfile.tracker
        if tracker is not None:
            if nowfile.input_seen() or _operator_ran():
                tracker.touch()
            tell_now()
            tracker.beat()
    except Exception:                       # noqa: BLE001 - the timer has to live on
        traceback.print_exc()
    return 2.0


def _operator_ran():
    """Did the tasker run a Blender operator since the last call? A playing animation runs none, so it is not input"""
    with contextlib.suppress(Exception):
        done = bpy.context.window_manager.operators
        last = done[-1].as_pointer() if len(done) else None
        ran = last is not None and last != flow._operator and flow._operator is not None
        flow._operator = last
        return ran
    return False


def _status_tick():
    """Every few seconds: tmp/studio-status.json, Studio's heartbeat for the desktop app (status.py). It must never stop"""
    with contextlib.suppress(Exception):          # status.write never raises; this is for reading model.now while it changes
        m = model.now
        shot = flow.job.package if flow.job and not m.practice else None
        status.write(flow.bundle.temp, status.value(m, shot, flow.bundle.version.get('tool'), flow.handing()))
    return status.EVERY
