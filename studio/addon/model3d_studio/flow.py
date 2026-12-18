"""What the buttons do: open a shot, prepare it, save it, check it. Slow work runs beside the window in a thread, which never touches
Blender's data; the timer _tick takes its result over and does Blender's part in small pieces, so that the window stays alive."""
from __future__ import annotations

import contextlib
import array
import datetime
from fractions import Fraction
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import threading
import time
import traceback
import uuid
from . import storage

import bpy
from bpy.app.handlers import persistent
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

from . import cards, checks, colours, helpfile, jobs, look, model, nowfile, people, selftest, setup_scene, texts, update, upload, versions
from .bundle import Bundle
from .packcheck import Cancelled, Stop, Tools, new_folder, remove_folder

PRACTICE = 'ppractice0_t001-1'
AUTOSAVE = 60                  # seconds
VIDEO = 'M3DS original'        # the original behind the camera; never saved in the work file
STAGES = {'help': ('help',), 'update': ('update',), 'open': ('files', 'video', 'people'), 'check': ('copy', 'pack', 'render', 'check', 'deliver'), 'quick': ('export', 'measure'), 'fix': ('fix',), 'look': ('look',)}
WRONG = ('工具出错了，这一步没有完成。请再试一次。', 'Something went wrong in the tool, so this step did not finish. Try again.')

bundle = Bundle(Path(__file__).resolve().parents[3])
jobs.know_versions(bundle)
_lease = storage.Lease()
job = None                     # the open one
facts = {}                     # its video: width, height, rate, frames
_task = None
_opening = False
_names_at = 0.0                # when a name was last typed and not yet kept
_saved_at = 0.0
_same = None                   # while Blender saves: (the scene's content digest, whether a passed check's ZIP still fits it)
_operator = None               # the last operator Blender ran, to tell input in Studio from a playing animation


class Task:
    """Slow work: todo(tell, cancelled) in a thread, then then(result) in Blender, at once or as a generator step by step; fail(Stop) else.
    The thread only tells how far it is (tell); _tick alone puts that on the screen (progress), so the two never write over each other"""

    def __init__(self, kind, todo, then, fail=None, start=True):
        self.ident = uuid.uuid4().hex
        self.shot = job
        self.kind, self.then, self.fail = kind, then, fail or say
        self.stop, self.began, self.generator = threading.Event(), time.monotonic(), None
        self.result = self.error = None
        self.lock, self.told, self.stage, self.render_at = threading.Lock(), None, '', None
        self.thread = threading.Thread(target=self._run, args=(todo,), daemon=True)
        model.now.progress = {'id': self.ident, 'kind': kind, 'stage': '', 'n': 1, 'of': len(STAGES.get(kind, '1')), 'done': 0, 'total': 0, 'seconds': 0}
        if start:
            self.thread.start()

    def _run(self, todo):
        try:
            self.result = todo(self.tell, self.stop.is_set)
        except (Stop, Cancelled) as stop:
            self.error = stop
        except Exception as exc:
            self.error = Stop(*WRONG, f'{type(exc).__name__}: {exc}{where(exc)}')

    def tell(self, stage, done=0, total=0):
        """How far the work is: from the thread, or from Blender (a fix). Only kept here; progress() shows it"""
        with self.lock:
            if stage == 'render' and self.stage != 'render':
                self.render_at = time.monotonic()
            self.stage, self.told = stage, (stage, done, total)

    def progress(self, p):
        """The progress to show, from p, the one shown now: the step told last, the time passed, and the time left of a render"""
        with self.lock:
            told, render_at = self.told, self.render_at
        p = {**p, 'seconds': int(time.monotonic() - self.began)}
        if told is not None:
            stage, done, total = told
            names = STAGES.get(self.kind, ())
            p.pop('eta', None)
            if stage == 'render' and done >= 5 and total > done and render_at is not None:
                p['eta'] = round((time.monotonic() - render_at) * (total - done) / done)
            p.update(stage=stage, n=names.index(stage) + 1 if stage in names else len(names) or 1, done=done, total=total)
        return p

    def step(self):
        """Go on in Blender. False when all is done"""
        if self.error or self.stop.is_set() and self.kind != 'check':
            raise self.error or Cancelled()
        if self.generator is None and self.shot is not job:
            raise Cancelled()
        if self.generator is None:
            self.generator = self.then(self.result)
            if self.generator is None:
                return False
        until = time.monotonic() + .15
        while time.monotonic() < until:
            try:
                next(self.generator)
            except StopIteration:
                return False
        return True


def _begin(*args):
    """Start a task. One at a time: while one runs the tasker is told to wait, and False is returned"""
    global _task
    if _task is not None:
        if not _stepping[0]:              # a press while one runs; from the end of a task (its then) nothing is said, as before
            say(Stop(*texts.TEXTS['busy_wait']))
        return False
    if model.now.edit_clock:
        key, _, seconds, count = model.now.edit_clock
        model.now.edit_clock = key, None, seconds, count
    _task = Task(*args)
    return True


begin = _begin
_stepping = [False]            # True while a task's Blender part runs (Task.step)


def working():
    return _task is not None


def can_change():
    """Shared gate for Studio navigation, preview, checks and keyboard saves."""
    m = model.now
    return not (working() or m.progress is not None or m.preview or m.peek or
                m.inspecting or m.placing or m.holding or m.restart)


def before_switch():
    """Commit pending names and edits before another scene replaces this one."""
    if not can_change():
        return False
    return not job or (keep_names() and (not (bpy.data.is_dirty or model.now.unsaved) or save()))


def tell_progress(done, total, stage='fix'):
    """From a task's part in Blender (a fix, the poses looked at)"""
    if _task:
        _task.tell(stage, done, total)


_tick_error = ['', 0]               # the last error of _tick, and how often it came again


def _tick():
    """Everything that goes on by itself: the running task, names and work kept. It must never stop, whatever goes wrong:
    Blender drops a timer whose function raises, and then nothing is saved again and a progress bar never goes away"""
    global _task
    try:
        return _tick_once()
    except Exception as exc:                # noqa: BLE001 - the timer has to live on
        last = traceback.extract_tb(exc.__traceback__)[-1:]
        sign = type(exc).__name__, str(exc), [(f.filename, f.lineno) for f in last]
        if sign != _tick_error[0]:          # printed once; the same error again is only counted (it would come twice a second)
            _tick_error[:] = [sign, 0]
            traceback.print_exc()
        else:
            _tick_error[1] += 1
            if _tick_error[1] in (10, 100) or _tick_error[1] % 1000 == 0:
                print(f'Studio: the same error again ({_tick_error[1]} times)')
        if _task is not None and not _task.thread.is_alive():
            _task, model.now.progress = None, None     # the task cannot end by itself any more: let the tasker go on
        with contextlib.suppress(Exception):
            redraw()
        return .5


def _tick_once():
    from . import work, fixes
    global _task
    task = _task
    if task is None:
        if _names_at and time.monotonic() - _names_at > 1:
            keep_names()
        from . import desk
        with contextlib.suppress(OSError, RuntimeError, ReferenceError):
            desk.tick()
        work.camera_rest()
        if job and (model.now.quick or model.now.result) and not model.now.preview:
            old = model.now.stale
            with contextlib.suppress(OSError):
                _update_stale(cached=True)
            if old != model.now.stale:
                refresh()
                redraw()
        if job and bpy.data.is_dirty and time.monotonic() - _saved_at > AUTOSAVE and not _busy():
            save()
        if job and _owns(job) and _take_mark_request(job):      # asked by the desktop app while the shot is open here
            _read_upload_state(model.now)
            refresh()
            redraw()
        return .5
    p = model.now.progress
    if p is not None and p.get('id') == task.ident:
        model.now.progress = task.progress(p)
    redraw()
    if task.thread.is_alive():
        return .2
    error = None
    _stepping[0] = True
    try:
        if task.step():
            return .02
    except (Stop, Cancelled, fixes.Stuck) as stop:
        error = stop
    except Exception as exc:
        traceback.print_exc()
        error = Stop(*WRONG, f'{type(exc).__name__}: {exc}{where(exc)}')
    finally:
        _stepping[0] = False
    _task, model.now.progress = None, None
    if job is None:
        with contextlib.suppress(Exception):
            _lease.release()           # the shot was left while the task ran (another file was opened): let go of it now
    if error:
        _failed(task, error)
    redraw()
    return .2


def _failed(task, error):
    """The task's own fail handler; when that raises too, the first error is still shown, not lost"""
    if task.generator is not None:
        with contextlib.suppress(Exception):
            task.generator.close()
    try:
        task.fail(error)
    except Exception:                      # noqa: BLE001 - the original error is what the tasker must see
        traceback.print_exc()
        say(error)


def where(exc):
    """' (people.py:559 difference)': the last place in Studio's own code an error passed, for the help file"""
    mine = [f for f in traceback.extract_tb(exc.__traceback__) if os.path.dirname(os.path.abspath(f.filename)) == os.path.dirname(os.path.abspath(__file__))]
    return f' ({os.path.basename(mine[-1].filename)}:{mine[-1].lineno} {mine[-1].name})' if mine else ''


def _busy():
    """Not while the tasker plays, drags or types"""
    m = model.now
    if m.preview or m.holding:
        return True
    window = look.main_window()
    return window is not None and (window.screen.is_animation_playing or len(window.modal_operators) > 0)


def cancel():
    if _task:
        _task.stop.set()


def cancelling():
    return bool(_task) and _task.stop.is_set()


def redraw():
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            area.tag_redraw()


def say(stop):
    """Show why something did not work, in the panel"""
    model.now.trouble = None if isinstance(stop, Cancelled) else {'text': [stop.zh, stop.en], 'details': stop.details}
    redraw()


def open_file(path):
    """A file or folder in Windows' own program for it; a failure is said in the panel, not shown as Python's error"""
    try:
        os.startfile(path)
        return True
    except OSError as exc:
        say(Stop(*texts.TEXTS['cannot_open_file'], f'{path}: {exc}'))
        return False


# ---------- Help ----------

def open_help():
    m = model.now
    m.help, m.helped = True, ''
    try:
        m.help_contents = list(helpfile.contents(bundle, job, {'step':m.step})) + ['READ-ME.txt']
    except OSError:
        m.help_contents = []
    look_for_updates()


def close_help():
    model.now.help = False


def look_for_updates():
    m = model.now
    mine = update.numbers(bundle.version.get('tool'))
    m.updates = [{'name': f.file.name, 'version': f.version, 'text': [f.problem.zh, f.problem.en] if f.problem else None,
                  'new': f.usable and update.numbers(f.version) > mine} for f in update.look(bundle)]
    m.previous = update.previous(bundle)


def open_guide():
    page = bundle.app / 'guide' / f'guide-{texts.language}.html'
    if page.is_file():
        open_file(page)
    else:
        say(Stop('找不到使用指南，工具文件夹不完整。请重新复制整个文件夹。', 'The guide is missing; the tool folder is not complete. Copy the whole folder again.', str(page)))


def make_help_file(video=False, blend=False):
    """The help ZIP, in the help folder; the open shot's facts and logs go in, the video and the .blend only when ticked"""
    m = model.now
    if job and not save():
        return
    extra = {'step': m.step, 'trouble': m.trouble, 'unfit': m.unfit, 'result': m.result, 'report': m.report, 'zips': m.zips}

    def then(file):
        m.helped = file.name
    _begin('help', lambda tell, cancelled: helpfile.make(bundle, job, video, blend, extra), then)


def show_help_folder():
    folder = bundle.root / 'help'
    with contextlib.suppress(OSError):
        folder.mkdir(exist_ok=True)
    open_file(folder)


def install_update():
    m = model.now
    if job and not save():
        return
    found = update.offered(bundle)
    if found is None:
        look_for_updates()
        return

    _begin('update', lambda tell, cancelled: update.install(bundle, found), _must_restart)


def _must_restart(version):
    """Studio's files changed under the code that runs: nothing more is done (can_change is False) until it starts again"""
    m = model.now
    m.restart = version
    m.help = True
    with contextlib.suppress(Exception):
        look_for_updates()


def restart_now():
    """Save, start Studio again a moment later (Start Model3D.bat, as the desktop app does) and close this one"""
    m = model.now
    if job and not m.peek and not m.inspecting:
        if m.preview:
            with contextlib.suppress(Exception):
                m.preview.finish(False)
            m.preview = None
        keep_names()
        if (bpy.data.is_dirty or m.unsaved) and not save():
            return
    start = bundle.root / 'Start Model3D.bat'
    if start.is_file():
        with contextlib.suppress(OSError):
            # a little later, so that this Blender has let go of the shot and its files before the new one starts
            subprocess.Popen(f'cmd /d /c "ping -n 4 127.0.0.1 >nul & call "{start}""', cwd=str(bundle.root), close_fds=True,
                             creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0) | getattr(subprocess, 'DETACHED_PROCESS', 0))
    bpy.ops.wm.quit_blender()


def go_back():
    m = model.now
    if job and not save():
        return

    _begin('update', lambda tell, cancelled: update.go_back(bundle), _must_restart)


# ---------- What the tool remembers about itself ----------

_settings = [None, {}]          # (size and time of studio.json, what it holds): the panels ask on every redraw


def settings():
    """Studio's own settings (studio.json); read again only when the file changed"""
    path = bundle.settings / 'studio.json'
    try:
        info = path.stat()
        seen = info.st_size, info.st_mtime_ns
    except OSError:
        seen = None
    if seen is None or seen != _settings[0]:
        _settings[:] = [seen, jobs.read_json(path, {})]
    return dict(_settings[1])


def keep(**changes):
    with contextlib.suppress(OSError):
        jobs.write_json(bundle.settings / 'studio.json', {**settings(), **changes})


def use_language(language=None):
    if language:
        keep(language=language)
    elif settings().get('language') in texts.LANGUAGES:
        texts.choose(settings()['language'])


# ---------- 1 Choose ----------

def this_pc():
    """A short sign of this PC (a digest of its name): the settings and help files never hold the name itself"""
    return hashlib.sha256(os.environ.get('COMPUTERNAME', '').encode('utf-8')).hexdigest()[:12]


def alive(pid):
    """Is a process of this number running"""
    if pid == os.getpid():
        return True
    if os.name != 'nt':
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False
    import ctypes
    kernel = ctypes.windll.kernel32
    handle = kernel.OpenProcess(0x1000, False, pid)        # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return ctypes.GetLastError() == 5                  # access denied: it is there
    try:
        code = ctypes.c_ulong()
        return bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259     # STILL_ACTIVE
    finally:
        kernel.CloseHandle(handle)


def clear_practice(folder):
    """Practice copies of Studios that are no longer running (settings/practice/<process>): each is a whole shot"""
    for p in (folder.iterdir() if folder.is_dir() else ()):
        if p.is_dir() and p.name.isdigit() and not alive(int(p.name)):
            shutil.rmtree(p, ignore_errors=True)


def start(full=False):
    """Test the folder, clear what a crash left, list the shots. full: hash every tool file again (after the tool was found unfit:
    the tasker may have put files back), not only those not hashed at an earlier start"""
    m = model.now
    m.first = not settings().get('practised')
    _load(None)

    def todo(tell, cancelled):
        with contextlib.suppress(OSError):
            clear_practice(bundle.settings / 'practice')
        # the graphics card is slow to test: once for each PC and version of the tool. Every full check renders anyway
        here = f"{this_pc()} {bundle.version.get('tool')} {bundle.version.get('blender')}"
        done = settings().get('rendered') == here
        bad = [r for r in selftest.run(bundle, [k for k in selftest.CHECKS if not (done and k == 'render')], full=full) if not r['ok']]
        if not bad and not done:
            keep(rendered=here)
        return bad, [] if bad else checks.recover(bundle), ([], []) if bad else jobs.load_all(bundle.jobs)

    def then(result):
        bad, m.cut, found = result
        m.unfit = [{'text': [r['zh'], r['en']], 'do': [r['do_zh'], r['do_en']], 'details': r['details']} for r in bad]
        _list(found)
        m.resume = settings().get('last_shot', '')
        if m.first and not m.unfit:             # a new PC: the guided practice starts by itself, once this task has ended
            bpy.app.timers.register(_first_practice, first_interval=.3)
    _begin('start', todo, then)


def look_again():
    if model.now.unfit:
        return start(full=True)
    _begin('list', lambda tell, cancelled: jobs.load_all(bundle.jobs), _list)


def _shot(j):
    return model.Shot(j.package, _status(j), j.fix, [j.notes, j.notes], len(j.marks), [j.problem.zh, j.problem.en] if j.problem else None, j)


def _status(j):
    status = j.status
    if status == jobs.READY and (not upload.finished_zip(bundle, j, soon=True) or _pending_edit(j)):
        return jobs.WORKING
    return status


def _pending_edit(j):
    return bool(job and j.folder == job.folder and (bpy.data.is_dirty or _names_at or model.now.unsaved))


def _list(found):
    m = model.now
    chosen = m.current.name if m.current else None
    m.shots, m.zips = [_shot(j) for j in found[0]], [{'name': name, 'text': [s.zh, s.en]} for name, s in found[1]]
    m.shot = next((i for i, s in enumerate(m.shots) if s.name == chosen), 0)
    m.uploads = upload.waiting(bundle, [s.job for s in m.shots if s.job and s.status == jobs.READY], soon=True)
    m.drives = upload.drives()
    _read_upload_state(m)
    m.incoming = [jobs.Job(p) for p in bundle.jobs.glob('.incoming/*/*') if p.is_dir() and jobs.NAME_RE.fullmatch(p.name) and jobs.inside(bundle.jobs, p)]


def refresh():
    """The shots' states, after a check or when going back to the list"""
    m = model.now
    for s in m.shots:
        if s.job:
            s.status = _status(s.job)
    if bundle:
        m.uploads = upload.waiting(bundle, [s.job for s in m.shots if s.job and s.status == jobs.READY], soon=True)
        m.drives = upload.drives()
        _read_upload_state(m)


def _read_upload_state(m):
    """When each passed shot's ZIP was handed in: read here, when the list is, so that drawing the list reads no files"""
    state = {}
    for s in m.shots:
        if s.job and s.status == jobs.READY:
            with contextlib.suppress(OSError):
                state[s.job.package] = upload.uploaded(bundle, s.job, soon=True)
    m.upload_state = state


def _upload_job(package):
    return next((s.job for s in model.now.shots if s.job and s.job.package == package), None)


def _take_mark_request(j):
    """The desktop app's "mark as uploaded" for a shot this Studio holds (only a file check when there is none). True when written"""
    try:
        return upload.take_mark_request(bundle, j)
    except (OSError, Stop) as error:
        print('Studio: the mark asked by the desktop app was not written:', error)
        return False


def _owns(shot):
    return job is not None and job.folder == shot.folder and _lease.stack is not None


_handing = None                # the copy to a USB stick going on beside the window: {'thread', 'done', 'total', 'result', 'error', ...}


def handing():
    """(bytes copied, of all) while ZIPs are being copied to a USB stick, else None"""
    h = _handing
    return (h['done'], h['total']) if h else None


def hand_in(root, package=''):
    """The passed ZIPs (one shot's, or all waiting when package is '') copied onto the USB stick at root, in a thread: a big ZIP
    would stop Blender. The thread touches no Blender data; _handed() takes its result over in Blender"""
    global _handing
    if _handing:
        return
    m = model.now
    m.handed = ''
    m.trouble = None
    if package:
        found = [j for j in [_upload_job(package)] if j and not _pending_edit(j)]
    else:
        found = [x for x in (_upload_job(u['package']) for u in m.uploads) if x and not _pending_edit(x)]
    owned = {j.folder for j in found if _owns(j)}       # decided here: _owns() reads what Blender has open
    h = {'root': root, 'package': package, 'done': 0, 'total': 0, 'result': None, 'error': None}

    def tell(done, total):
        h['done'], h['total'] = done, total

    def run():
        try:
            h['result'] = upload.to_usb(bundle, found, root, hold=lambda j: contextlib.nullcontext() if j.folder in owned else storage.writer(j), tell=tell)
        except Stop as exc:
            h['error'] = exc
        except Exception as exc:                        # noqa: BLE001 - shown, not lost in the thread
            h['error'] = Stop(*WRONG, f'{type(exc).__name__}: {exc}{where(exc)}')
    h['thread'] = threading.Thread(target=run, daemon=True)
    _handing = h
    h['thread'].start()
    bpy.app.timers.register(_handed, first_interval=.2, persistent=True)     # a file opened meanwhile must not leave the buttons off
    redraw()


def _handed():
    """In Blender, while the copy to the USB stick goes on: the progress drawn, then the result shown once it is done"""
    global _handing
    h = _handing
    if h is None:
        return None
    if h['thread'].is_alive():
        redraw()
        return .2
    _handing = None
    m = model.now
    try:
        if h['error']:
            say(h['error'])
        else:
            name = next((d['name'] for d in m.drives if d['root'] == h['root']), h['root'][:2])
            m.handed = texts.t('handed', n=len(h['result']), drive=name)
        m.hand_failed = (h['package'] or '*') if m.trouble and not m.handed else None     # the button then says "Try again"
        refresh()
    finally:
        redraw()
    return None


def upload_action(what, package):
    """show: the ZIP in Explorer; copy: on the clipboard; done / undo: marked as handed in or not"""
    m = model.now
    shot = _upload_job(package)
    path = upload.finished_zip(bundle, shot, verify=True) if shot and not _pending_edit(shot) else None
    if what in ('show', 'copy', 'done') and not path:
        m.copied_zip = ''
        say(Stop('文件已更改或不存在，请重新检查。', 'The shot or ZIP changed or is missing. Run the full check again.'))
        return refresh()
    if what == 'show':
        upload.show(path)
    elif what == 'copy':
        m.copied_zip = path.name if upload.copy(path) else ''
        if not m.copied_zip:
            upload.show(path)
    elif what in ('done', 'undo') and shot:
        try:
            with contextlib.nullcontext() if _owns(shot) else storage.writer(shot):
                upload.mark(bundle, shot, what == 'done')
        except Stop as exc:
            return say(exc)
        except OSError as exc:
            return say(Stop('无法保存上传记录。', 'Could not save the upload record.', str(exc)))
        m.copied_zip = ''
    refresh()


def show_marks():
    """The reviewer's marked pictures, in Windows' own viewer"""
    shot = model.now.current
    for p in (shot.job.marks[:6] if shot and shot.job else ()):
        if not open_file(p):
            break


def show_finished():
    if job and not model.now.practice:
        upload_action('show', job.package)


def practise():
    """A fresh practice shot, kept apart from the real ones"""
    skip_practice()
    model.now.help = False
    folder = bundle.settings / 'practice' / str(os.getpid()) / PRACTICE

    def find_job():
        sample = bundle.app / 'sample'
        shutil.rmtree(folder, ignore_errors=True)
        (folder / 'target').mkdir(parents=True, exist_ok=True)
        shutil.copyfile(sample / 'start.blend', folder / 'start.blend')
        shutil.copyfile(sample / 'original.mp4', folder / 'target/original.mp4')
        return jobs.Job(folder)
    _open(find_job)


def _first_practice():
    try:
        if _task is not None:
            return .3
        if model.now.first and not job and not _open_wanted[0]:
            practise()
    except Exception as exc:                # noqa: BLE001 - a one-time timer that raises would leave nothing said
        traceback.print_exc()
        say(Stop(*WRONG, f'{type(exc).__name__}: {exc}{where(exc)}'))
    return None


def skip_practice():
    keep(practised=True)
    model.now.first = False


def open_shot():
    m, shot = model.now, model.now.current
    if job and shot.job and shot.job.folder == job.folder:      # it is open already
        m.step = min(3, m.reached)
    elif shot.job and not shot.job.problem:
        _open(lambda: shot.job)


# ---------- 2 Prepare ----------

@contextlib.contextmanager
def _tools(cancelled):
    """The programs of the folder, with a place of their own for what they leave"""
    bundle.temp.mkdir(parents=True, exist_ok=True)
    temp = new_folder(bundle.temp)
    lock = (temp / 'running').open('w')
    try:
        yield Tools(skills=bundle.skills, python=str(bundle.python), blender=str(bundle.blender), ffmpeg=str(bundle.ffmpeg), ffprobe=str(bundle.ffprobe),
                    env=bundle.env(temp), cancelled=cancelled), temp
    finally:
        lock.close()
        remove_folder(temp)


def video_facts(j, cancelled):
    """Size, speed and number of frames of the original; counted once"""
    info = j.video.stat()
    stamp = [info.st_size, info.st_mtime_ns]
    known = j.state.get('video') or {}
    if known.get('stamp') != stamp:
        with _tools(cancelled) as (tools, temp):
            found = setup_scene.probe_video(tools, j.video, temp / 'video.log')
        known = {**found, 'rate': str(found['rate']), 'stamp': stamp}
        j.save_state(video=known)
    return {**known, 'rate': Fraction(known['rate'])}


def _open(find_job):
    """Leave the open shot, its work kept, and open another"""
    global job
    if not before_switch():
        return
    _lease.release()
    job, model.now.trouble = None, None
    model.now.peek = ''
    model.now.reset_shot()          # nothing of the last shot stays on screen while the next one opens

    def todo(tell, cancelled):
        tell('files')
        j = find_job()
        if j.problem:
            raise j.problem
        _lease.acquire(j)
        _take_mark_request(j)          # the desktop app may have asked to mark the ZIP as uploaded while no Studio held the shot
        if not j.blend.exists():
            checks.check_series(bundle, j.start)      # before it is copied, so that a corrected starter file can still take its place
        checks.check_series(bundle, j.open_copy())
        keep_before_preparation(j)
        tell('video')
        return j, video_facts(j, cancelled)
    _begin('open', todo, _prepare, _not_opened)


def keep_before_preparation(j):
    """The work file as it came, before Studio prepares its people (desk: "the original"): copied whole, beside the window"""
    before = j.work_dir / 'before-preparation.blend'
    if j.state.get('people') is not None or before.exists():
        return
    part = before.with_suffix('.part')
    try:
        shutil.copyfile(j.blend, part)
        if part.stat().st_size != j.blend.stat().st_size:
            raise OSError(f'{part.name}: copied {part.stat().st_size} of {j.blend.stat().st_size} bytes')
        part.replace(before)
    except OSError as exc:
        with contextlib.suppress(OSError):
            part.unlink()
        raise Stop('没有复制成功。请检查磁盘空间。', 'The work file could not be copied. Check the free disk space.', str(exc)) from None


def _not_opened(stop):
    global job
    _lease.release()
    job = None
    model.now.step, model.now.reached = 1, 1
    _load(None)
    refresh()
    say(stop)


def _load(path):
    """Open a work file, or an empty scene"""
    global _opening
    _opening = True
    try:
        if path:
            bpy.ops.wm.open_mainfile(filepath=str(path), load_ui=False, use_scripts=False)
        else:
            bpy.ops.wm.read_homefile(use_empty=True, load_ui=False)
    except RuntimeError as exc:
        raise Stop('这个工程打不开。请向分发人员重新要一份。', 'This work file cannot be opened. Ask your coordinator for a new copy.', str(exc)) from None
    finally:
        _opening = False


def fit(scene, video):
    """Size, speed and length of the video, set in the scene. True when something changed. Frames and poses stay where they are"""
    r, changed = scene.render, False
    want = {'resolution_x': video['width'], 'resolution_y': video['height'], 'resolution_percentage': 100}
    speed = setup_scene.blender_speed(video['rate'])
    if speed:
        want.update(fps=speed[0], fps_base=speed[1])
    for k, v in want.items():
        if getattr(r, k) != v:
            setattr(r, k, v)
            changed = True
    end = scene.frame_start + max(1, video['frames']) - 1         # a video of 0 frames still gives a shot of one
    if scene.frame_end != end:
        scene.frame_end, changed = end, True
    cameras = [o for o in scene.objects if o.type == 'CAMERA']
    if scene.camera is None and len(cameras) == 1:
        scene.camera, changed = cameras[0], True
    return changed


def floor_below(scene, objects):
    """Is there a surface under the middle of these objects"""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    names = {o.name for o in objects}
    corners = [o.matrix_world @ Vector(c) for o in objects if o.type == 'MESH' for c in o.bound_box]
    if not corners:
        return True
    at = sum(corners, Vector()) / len(corners)
    for _ in range(60):
        hit, at, _, _, o, _ = scene.ray_cast(depsgraph, at, Vector((0, 0, -1)))
        if not hit or o.name not in names:
            return hit
        at = at - Vector((0, 0, .001))
    return True


def _prepare(result):
    """Generator, run by _tick: the work file opened, fitted to the video, its people made easy to pose, saved"""
    global job, facts
    j, video = result
    task = _task
    task.tell('people')
    yield
    _load(j.blend)
    scene, m = bpy.context.scene, model.now
    had = scene.frame_end - scene.frame_start + 1
    changed = fit(scene, video)
    if had != video['frames'] and 'length' not in j.state:
        j.save_state(length=[had, video['frames']])       # the movement may not fit the video: the tasker is told
    known = j.state.get('people')
    if known is None or any(p['object'] not in bpy.data.objects for p in known):
        work = people.prepare_people(people.scenedoc(bundle), scene)
        while True:
            if task.stop.is_set():
                raise Cancelled()
            try:
                done, total = next(work)
            except StopIteration as end:
                known = end.value
                break
            task.tell('people', done, total)
            yield
        changed = changed or any(p['object'] != p['from'] for p in known)
    elif any(p.get('kind') == 'kept' and not p.get('retained') for p in known):
        # a person an earlier version kept as it was could not be posed; Studio never changed it, so it is rebuilt now, under its own name.
        # Only those: everyone else stays as they are, and people the tasker chose to keep as they were (desk "retain") too
        rebuild = {p['object'] for p in known if p.get('kind') == 'kept' and not p.get('retained')}
        work = people.prepare_people(people.scenedoc(bundle), scene, only=rebuild)
        while True:
            if task.stop.is_set():
                raise Cancelled()
            try:
                done, total = next(work)
            except StopIteration as end:
                # by the name each had before (its 'from' here): a rebuilt person may have a new name
                again = {p['from']: p for p in end.value}
                break
            task.tell('people', done, total)
            yield
        mended = []
        for p in known:
            new = again.get(p['object'])
            if p.get('kind') == 'kept' and new and new['kind'] == 'rebuilt':
                mended.append({**new, 'from': p['from']})
                changed = True
            else:
                mended.append(p)
        known = mended
    scene.frame_set(scene.frame_start)
    if changed:
        try:
            if 'FINISHED' not in bpy.ops.wm.save_mainfile(filepath=str(j.blend)):
                raise RuntimeError('Save cancelled')
        except RuntimeError as exc:
            raise Stop('没有保存成功。请检查磁盘空间。', 'The work could not be saved. Check the free disk space.', str(exc)) from None
        _load(j.blend)             # Ctrl+Z must not go back to before Prepare
    j.save_state(people=known)
    job, facts = j, video
    m.practice = j.package == PRACTICE and j.folder.is_relative_to(bundle.settings)
    _opened(known, fresh=True)
    if not m.practice:
        m.resume = j.package
        keep(last_shot=j.package)


def _default_names(m, scene):
    """A person nobody has named yet gets the colour of their character ("red person"), so that nobody is asked. Without a colour
    (or with two the same) the name is "person 1", "person 2". The practice is left alone: it teaches the naming"""
    global _names_at
    todo = [p for p in m.people if not p.name]
    if not todo or m.practice:
        return ''
    try:
        found = {f.name: f for f in people.find(people.scenedoc(bundle), scene)}
        words = [colours.name_of(c) if (c := colours.dominant(found[p.object].objects) if p.object in found else None) else None for p in todo]
    except Exception:           # no colours is not a fault: the numbered names below are used
        words = [None] * len(todo)
    taken = {p.name.casefold() for p in m.people if p.name}
    names = colours.unique(words) if all(words) else []
    numbered = False
    if not names or len(set(n.casefold() for n in names)) != len(names) or taken & {n.casefold() for n in names}:
        names, numbered = [], True    # no colour, or two the same: "person 1", "person 2" by their place in the list, so that nobody is asked
        for p in todo:
            name = texts.t('person_default', n=m.people.index(p) + 1)
            while name.casefold() in taken:
                name += ' (2)'
            taken.add(name.casefold())
            names.append(name)
    for p, name in zip(todo, names):
        p.name = name
    _names_at = time.monotonic()
    return 'numbers' if numbered else 'colours'


def _opened(known, fresh=False):
    """Fill the Prepare screen from the open file"""
    global _saved_at
    m, scene = model.now, bpy.context.scene
    m.reset_shot()
    links = job.state.get('links') or {}
    m.people = [model.Person(p['object'], str(links.get(p['object'], '')), p['kind']) for p in known]
    m.known = {p.object: p for p in m.people}
    named = _default_names(m, scene)
    m.page, m.thing, m.said, m.preview, m.compare, m.lines, m.copied = '', '', None, None, None, None, None
    kept = any(p.kind == 'kept' for p in m.people)
    floor = all(floor_below(scene, p.objects) for p in people.find(people.scenedoc(bundle), scene))
    m.length = job.state.get('length')
    m.ready = {'size_speed': 'warn' if m.length else 'good', 'original': 'good', 'camera_there': 'good' if scene.camera else 'bad', 'floor_there': 'good' if floor else 'bad',
               'people_there': 'bad' if not known else 'warn' if kept else 'good'}
    m.lacks = [key for key, lacking in (('other_length', m.length), ('no_camera', not scene.camera), ('no_floor', not floor), ('no_people', not known), ('kept', kept)) if lacking]
    m.step, m.reached, m.open, m.trouble, m.unsaved = 2, 4 if m.all_named() else 2, '', None, False
    _saved_at = time.monotonic()
    tell_now()
    m.saved = datetime.datetime.fromtimestamp(job.blend.stat().st_mtime).strftime('%H:%M')
    last_result()
    from . import desk, work
    work.opened()
    desk.opened(known)
    work.warm(job)                                  # the video's digest, read beside the window for the pose comparison
    show_video()
    ask(next((i for i, p in enumerate(m.people) if not p.name), 0))
    refresh()
    bpy.app.timers.register(_look_through, first_interval=.2)
    # only when the shot is first opened (not back from the original, or after keeping people as they were), and never on
    # "person 1" names nobody confirmed: those are for the tasker to check on Identify
    if fresh and named != 'numbers':
        _skip_identify(m)


def _skip_identify(m):
    """The shot opens on its problems, as "Save and find problems" would: every person has a name already (the colour of the
    character, see _default_names) and nothing stops the work (no people, camera or floor, or a person the tool cannot read).
    Otherwise Identify stays, with what is wrong. The practice keeps its own steps."""
    global _landing
    if m.practice or m.peek or _landing is not None or not m.people or not m.all_named():
        return
    if {'no_people', 'no_camera', 'no_floor', 'kept'} & set(m.lacks) or m.unknown_people:
        return
    _landing = {'package': job.package, 'card': None, 'frame': None, 'since': time.monotonic(), 'began': False}
    _land_soon()


def ask(i):
    """Put the question about this person"""
    from . import ui
    m = model.now
    m.asked = i if i < len(m.people) else 0
    bpy.context.window_manager.m3ds_who = m.people[m.asked].name if m.people else ''
    ui.mark_person(m.step == 2)
    if m.step == 2 and m.people:
        person = m.people[m.asked]
        if person.frame is None:
            person.frame = seen_best(bpy.data.objects.get(person.object))
        bpy.context.scene.frame_set(person.frame)


_seen = {}                     # seen_best's answers: (shot, its work file, person, omit, frames) -> frame


def seen_best(root, omit=None):
    """The frame, of a dozen looked at, where most of the person is in the picture. Each answer is kept while the work file is
    the same: a dozen frames per person is slow on a heavy scene"""
    scene = bpy.context.scene
    try:
        key = (str(job.folder), job.blend.stat().st_mtime_ns, root.name, omit, scene.frame_start, scene.frame_end) if job and root else None
    except OSError:
        key = None
    if key is not None and key in _seen:
        return _seen[key]
    found = _seen_best(root, omit)
    if key is not None:
        if len(_seen) > 200:
            _seen.clear()
        _seen[key] = found
    return found


def _seen_best(root, omit=None):
    scene = bpy.context.scene
    start, end = scene.frame_start, scene.frame_end
    best = (0, start)
    meshes = [o for o in (root, *root.children_recursive) if o.type == 'MESH' and not o.hide_render][:20] if root and scene.camera else []
    for k in range(12) if meshes else ():
        frame = start + round((end - start) * k / 11)
        if omit is not None and abs(frame - omit) < max(1, (end - start) / 10):
            continue
        scene.frame_set(frame)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        spots = [world_to_camera_view(scene, scene.camera, e.matrix_world @ Vector(c)) for e in (o.evaluated_get(depsgraph) for o in meshes) for c in e.bound_box]
        share = sum(0 < p.x < 1 and 0 < p.y < 1 and p.z > 0 for p in spots) / len(spots)
        if share > best[0] + .05:
            best = (share, frame)
    return best[1]


def name_typed(text):
    global _names_at
    m = model.now
    if m.asked < len(m.people) and m.people[m.asked].name != text:
        m.people[m.asked].name = text
        _names_at = time.monotonic()
        m.reached = max(m.reached, 3) if m.all_named() else 2


def keep_names():
    global _names_at
    if job and _names_at:
        try:
            job.save_state(links=model.now.names())
            if not model.now.practice:
                storage.reconcile(bundle, job)
            _names_at = 0.0
        except OSError as exc:
            model.now.unsaved = True
            say(Stop('人物名称没有保存，请检查磁盘空间后重试。', 'Names were not saved. Check disk space and retry.', str(exc)))
            return False
    return True


# ---------- The original behind the camera ----------

def show_video():
    """Put the original behind the camera. It is taken out again whenever the file is saved"""
    from . import ui
    camera = bpy.context.scene.camera
    if not (job and camera and camera.type == 'CAMERA') or any(b.image and b.image.name.startswith(VIDEO) for b in camera.data.background_images):
        return
    image = next((i for i in bpy.data.images if i.name == VIDEO and _same_file(i.filepath, job.video)), None)    # kept over a save
    if image is None:
        image = bpy.data.images.load(str(job.video))
        image.name = VIDEO
    back = camera.data.background_images.new()
    back.image, back.display_depth, back.frame_method = image, 'FRONT', 'FIT'
    back.image_user.frame_duration, back.image_user.frame_start = facts['frames'], bpy.context.scene.frame_start
    back.image_user.use_auto_refresh = True
    ui.set_video(bpy.context.window_manager, bpy.context)
    look.link_video()


def _same_file(path, other):
    with contextlib.suppress(OSError, ValueError, TypeError):
        return os.path.normcase(os.path.abspath(bpy.path.abspath(path))) == os.path.normcase(os.path.abspath(other))
    return False


def hide_video(keep=False):
    """Take the original out from behind the camera. keep: the loaded video stays in memory, unused, so that it need not be read
    again after a save; an unused picture is not written into the file. When something still uses it, it goes all the same"""
    for camera in bpy.data.cameras:
        for back in [b for b in camera.background_images if b.image and b.image.name.startswith(VIDEO)]:
            camera.background_images.remove(back)
    if keep:
        look.unlink_video()
    for image in [i for i in bpy.data.images if i.name.startswith(VIDEO)]:
        if not keep or image.users or image.use_fake_user:
            bpy.data.images.remove(image)


# ---------- Saving ----------

def save(*, snapshot=True):
    """Write the work file. Blender writes beside it first, so a crash in between loses nothing"""
    global _saved_at
    if not job or model.now.peek or model.now.inspecting or model.now.preview or not keep_names():
        return False
    _saved_at = time.monotonic()
    if not (bpy.data.is_dirty or model.now.unsaved) and _is_work_file():
        model.now.saved = time.strftime('%H:%M')      # nothing changed: the file holds it all already. Writing it again would end a passed check
        return True
    try:
        if 'FINISHED' not in bpy.ops.wm.save_mainfile(filepath=str(job.blend)):
            raise RuntimeError('Save cancelled')
    except RuntimeError as exc:
        show_video()
        model.now.unsaved = True
        say(Stop('没有保存成功。请检查磁盘空间，再按 Ctrl+S。', 'The work could not be saved. Check the free disk space, then press Ctrl+S.', str(exc)))
        return False
    try:
        _update_stale()
        if snapshot:
            versions.keep_soon(job)                  # the copy is made beside the window; a full disk only loses the copy
    except OSError as exc:                           # the work is in the file; only what is kept about it was not written
        say(Stop('作品已保存，但检查记录没有更新。请检查磁盘空间。', 'The work is saved, but its records could not be updated. Check the free disk space.', str(exc)))
    return True


def _is_work_file():
    """Blender has the shot's work file open, and it is there"""
    try:
        return bool(bpy.data.filepath) and os.path.samefile(bpy.data.filepath, job.blend)
    except OSError:
        return False


def _content():
    """One digest of what the delivered package is made of: the objects, where they are, their poses, keys, shapes, modifiers and the
    scene's frames. Not the view, the frame shown, the selection or the video behind the camera. None when it cannot be made"""
    try:
        digest = hashlib.sha256()

        def add(*values):
            digest.update(repr(values).encode())

        def floats(items, name, size):
            values = array.array('f', bytes(4 * len(items) * size))
            items.foreach_get(name, values)
            digest.update(values.tobytes())
        scene = bpy.context.scene
        r = scene.render
        add(scene.name, scene.frame_start, scene.frame_end, r.fps, r.fps_base, r.resolution_x, r.resolution_y, scene.camera and scene.camera.name)
        add(*(len(getattr(bpy.data, k)) for k in ('objects', 'meshes', 'armatures', 'actions', 'materials', 'collections', 'shape_keys', 'cameras', 'lights')))
        for o in sorted(bpy.data.objects, key=lambda o: o.name):
            ad = o.animation_data
            add(o.name, o.type, o.parent and o.parent.name, o.parent_bone, o.data and o.data.name, o.hide_render, o.hide_viewport,
                sorted(c.name for c in o.users_collection), [tuple(v) for v in o.matrix_world],
                [(x.name, x.type, x.show_render, x.show_viewport) for x in o.modifiers], [(c.name, c.type, c.mute, c.influence) for c in o.constraints],
                ad and ad.action and ad.action.name, ad and len(ad.nla_tracks))
            if o.pose:
                add([(b.name, [tuple(v) for v in b.matrix_basis]) for b in o.pose.bones])
            if o.type == 'CAMERA':
                add(o.data.lens, o.data.sensor_width, o.data.shift_x, o.data.shift_y, o.data.clip_start, o.data.clip_end)
        for mesh in sorted(bpy.data.meshes, key=lambda m: m.name):
            add(mesh.name, len(mesh.vertices), len(mesh.polygons))
            floats(mesh.vertices, 'co', 3)
        for key in sorted(bpy.data.shape_keys, key=lambda k: k.name):
            add(key.name, [(b.name, b.value, b.mute) for b in key.key_blocks])
        for action in sorted(bpy.data.actions, key=lambda a: a.name):
            add(action.name)
            for layer in action.layers:
                for strip in layer.strips:
                    for bag in getattr(strip, 'channelbags', ()):
                        for c in bag.fcurves:
                            add(bag.slot_handle, c.data_path, c.array_index, c.mute, len(c.keyframe_points))
                            for name in ('co', 'handle_left', 'handle_right'):
                                floats(c.keyframe_points, name, 2)
        return digest.hexdigest()
    except Exception:                       # noqa: BLE001 - without a digest a save simply withdraws the ZIP, as it always did
        traceback.print_exc()
        return None


_copying = [False]             # save_copy() runs: the handlers leave the work file's records alone


def save_copy(path):
    """The work as it is in Blender now, into another file (without the original behind the camera). The work file, its records and
    the saved time are left as they are. False when it could not be written"""
    _copying[0] = True
    hide_video(keep=True)
    try:
        return 'FINISHED' in bpy.ops.wm.save_as_mainfile(filepath=str(path), copy=True, check_existing=False)
    except RuntimeError:
        return False
    finally:
        _copying[0] = False
        show_video()


@persistent
def _before_save(*_):
    global _same
    if _copying[0]:
        return
    versions.wait()                         # a version still being copied holds the file open, and Windows would refuse to replace it
    hide_video(keep=True)
    _same = None
    if job and not model.now.practice and _is_work_file():
        with contextlib.suppress(Exception):
            digest = _content()
            state = job.state
            kept, last = state.get('content') or {}, state.get('last') or {}
            _same = digest, bool(digest and job.status == jobs.READY and kept.get('digest') == digest and
                                 kept.get('scene') == (last.get('stamp') or {}).get('scene'))


@persistent
def _after_save(*_):
    global _saved_at
    if _copying[0]:
        return
    if job and (model.now.preview or model.now.inspecting):
        if model.now.preview:
            model.now.preview.saved = True       # the file now holds what may still be thrown away (preview_drop makes an Undo step)
        show_video()
        return
    if job:
        _saved_at, model.now.saved, model.now.unsaved = time.monotonic(), time.strftime('%H:%M'), False
        _keep_content()
        _update_stale()
        if not model.now.practice:
            try:
                storage.reconcile(bundle, job)
            except OSError as exc:
                say(Stop('请关闭旧 ZIP 并重试。', 'Close the older ZIP and retry saving.', str(exc)))
        show_video()


def _keep_content():
    """Remember what the file just written holds. When it holds what the passed check saw, only the file's date changed: the check
    still fits it, so its ZIP stays in finished (the desktop app may be sending it)"""
    global _same
    same, _same = _same, None
    if same is None or not _is_work_file():
        return
    digest, fits = same
    with contextlib.suppress(OSError), jobs.STATE_LOCK:
        scene = job.stamp()['scene']
        changes = {'content': {'scene': scene, 'digest': digest}}
        last = job.state.get('last') or {}
        if fits and isinstance(last.get('stamp'), dict):
            changes['last'] = {**last, 'stamp': {**last['stamp'], 'scene': scene}}
        job.save_state(**changes)


@persistent
def _after_undo(*_):
    from . import work
    p = model.now.preview
    if p is not None:                       # undone or redone past a shown fix (Ctrl+Z and Ctrl+Shift+Z drop it first): finished as not kept
        try:                                # while what it holds is still there; its files are let go of either way
            p.finish(False)
        except Exception:                   # noqa: BLE001 - after an undo its objects may be gone
            with contextlib.suppress(Exception):
                p.unlock()
        model.now.play_range = None
    model.now.preview = None
    work.sync_people()
    show_video()


@persistent
def _after_load(*_):
    """Someone opened another file in Advanced: the tool must not save that over the shot"""
    global job
    if not _opening and job:
        m = model.now
        if m.preview is not None:
            with contextlib.suppress(Exception):
                m.preview.unlock()
        if _task:
            _task.stop.set()            # the lease goes when it has ended (_tick)
        else:
            _lease.release()
        job = None
        m.reset_shot()                  # no cards or people of the shot that is not open any more
        m.step, m.reached, m.practice = 1, 1, False
        with contextlib.suppress(Exception):
            refresh()


# ---------- 4 Check ----------

def check():
    """Look at the poses that were not compared with the video yet, then the full check"""
    from . import work
    model.now.trouble = model.now.said = None
    if not can_change() or not job or not work.look_outside():
        return
    if model.now.same_names() or not model.now.all_named():
        model.now.step = 2
        return
    work.compare(True)


def full_check():
    """The full check of the saved work"""
    m = model.now
    if not can_change() or not job:
        return
    if not save():
        return
    j, links = job, m.names()
    finished = j.folder.parent / 'finished' if m.practice else None
    m.step, m.reached, m.open = 4, 4, ''
    tell_now()

    def todo(tell, cancelled):
        with contextlib.suppress(OSError):
            versions.keep(j, always=True)             # in the check's thread: a big work file is copied without stopping Blender
        return checks.full_check(bundle, j, leased=True, links=links, progress=tell, cancelled=cancelled, finished=finished)
    _begin('check', todo, _checked)


def _checked(result):
    from . import ui
    m = model.now
    last_result()
    m.cancelled = result['outcome'] == checks.CANCELLED
    refresh()
    model.now.progress = None
    if m.practice and result['outcome'] == checks.PASSED:
        ui.coach_done()
    ui.show_card()


def last_result():
    """The newest finished check of the open shot, and whether the work has changed since"""
    m = model.now
    last = job.state.get('last') or {}
    folder = job.work_dir / 'checks' / str(last.get('check', '-'))
    m.result = jobs.read_json(folder / 'result.json')
    m.report = jobs.read_json(folder / 'checker-raw.qc.json')
    m.checked_stamp = last.get('stamp')
    m.cards = cards.cards(m.report, m.names()) if m.report else []
    m.card, m.cancelled, m.quick, m.full, m.said = 0, False, None, None, None
    m.handed = ''
    m.issues = False
    _update_stale()


_stale_seen = [None]              # what _update_stale last looked at (files' sizes and times), so the tick reads them only when they change


def _stale_inputs(m):
    def stat(path):
        try:
            info = os.stat(path)
            return info.st_size, info.st_mtime_ns
        except (OSError, TypeError):
            return None
    return (str(job.folder), stat(job.blend), stat(job.state_file), stat(job.folder / 'target'), stat(bundle.finished),
            id(m.quick), id(m.result), repr(m.quick_stamp if m.quick else m.checked_stamp), m.practice, m.stale)


def _update_stale(cached=False):
    """cached: from the tick, twice a second; nothing is read again while the files it depends on are as they were"""
    m = model.now
    if cached and job and _stale_inputs(m) == _stale_seen[0]:
        return
    stamp = m.quick_stamp if m.quick else m.checked_stamp
    m.stale = bool(job and (m.quick or m.result) and stamp != job.stamp())
    if job and not m.stale and not m.practice and not m.quick and (m.result or {}).get('outcome') == checks.PASSED:
        m.stale = not upload.finished_zip(bundle, job, soon=True)
    _stale_seen[0] = _stale_inputs(m) if job else None


def changed():
    """The work is not what was checked"""
    m = model.now
    stamp = m.quick_stamp if m.quick else m.checked_stamp
    return m.stale or bool(job and (bpy.data.is_dirty or m.unsaved or
                                    isinstance(stamp, dict) and stamp.get('links') != m.names()))


def reopen():
    """The work file was replaced by an earlier version. False when it cannot be opened (said in the panel)"""
    m = model.now
    try:
        _load(job.blend)
    except Stop as stop:
        say(stop)
        return False
    names = {p.object: p for p in m.people}
    links = job.state.get('links') or {}
    found = people.find(people.scenedoc(bundle), bpy.context.scene)
    m.people = [names.get(p.name) or model.Person(p.name, str(links.get(p.name, '')), 'standard' if p.kind == 'standard' else 'kept') for p in found]
    m.known, m.asked = {p.object: p for p in m.people}, 0
    job.save_state(people=[{'object': p.object, 'kind': p.kind, 'from': p.object} for p in m.people])
    from . import desk
    desk.opened(job.state['people'])
    last_result()
    show_video()
    if not m.all_named():
        m.step, m.reached = 2, 2
    ask(0)
    refresh()
    bpy.app.timers.register(_look_through, first_interval=.2)
    return True


def _look_through():
    """Blender sets the view itself right after it has loaded a file"""
    from . import ui
    try:
        bpy.context.window_manager.m3ds_view = 'camera'
        ui.through_camera(True)
        look.show_all_frames()
    except Exception:                       # noqa: BLE001 - only the view: the work is not touched
        traceback.print_exc()
    return None


# ---------- What the tasker is doing now, for the Model3D app (nowfile.py) ----------

_open_wanted = ('', 0.0, False)        # the shot the app asked to open, since when, and whether the list was read again for it
_landing = None                        # the app's "Open at the problem": where to stand once that shot is open (see _land)


def tell_now():
    """The open shot and step, as the app may show them (a practice shot is no shot)"""
    tracker = nowfile.tracker
    if tracker is None:
        return
    m = model.now
    package = job.package if job and not m.practice else None
    changes = {'package': package, 'step': m.step}
    if package != tracker.state['package']:
        changes['check'] = nowfile.check_of(m.result) if package else None
    tracker.set(**changes)


def _take_open_request():
    """app/settings/open.json: the app's "Open in Studio" for a shot, also while Studio is open already"""
    global _open_wanted, _landing
    asked = nowfile.read_request(bundle.settings)
    if asked:
        _open_wanted = (asked['package'], time.monotonic(), False)
        _landing = None
        if asked['card'] or asked['frame'] is not None:
            _landing = {'package': asked['package'], 'card': asked['card'], 'frame': asked['frame'], 'since': time.monotonic(), 'began': False}
    package, since, listed = _open_wanted
    if not package:
        return
    if time.monotonic() - since > 120:
        _open_wanted = ('', 0.0, False)
        return
    m = model.now
    if _task is not None or not can_change() or m.unfit:
        return
    if package == 'practice':              # the app's "Practice": a fresh practice shot, as the button in Studio does
        _open_wanted, _landing = ('', 0.0, False), None
        m.first = False
        practise()
        redraw()
        return
    if job and job.package == package:
        _open_wanted = ('', 0.0, False)
        _land_soon()
        return
    if '/' in package:                     # the app's "Review": a read-only copy in jobs/.incoming/<folder>/<shot>, never a working shot
        found = next((j for j in m.incoming if j.folder.parent.name + '/' + j.package == package), None)
        if found is None:
            if not listed:
                _open_wanted = (package, since, True)
                look_again()
            return
        _open_wanted, _landing = ('', 0.0, False), None
        m.help, m.first = False, False
        from . import desk
        desk.peek(found)
        redraw()
        return
    index = next((i for i, s in enumerate(m.shots) if s.name == package), None)
    if index is None:
        if not listed:                 # a shot the app has just put into jobs: read the list again, once
            _open_wanted = (package, since, True)
            look_again()
        return
    _open_wanted = ('', 0.0, False)
    m.shot, m.help, m.first = index, False, False
    if _landing is None and goes_on(m.shots[index]):      # a begun shot with every name given: the problems, as Continue does, not Identify
        _landing = {'package': package, 'card': None, 'frame': None, 'since': time.monotonic(), 'began': False}
    open_shot()
    _land_soon()
    redraw()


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
    if _landing and not bpy.app.timers.is_registered(_land):
        bpy.app.timers.register(_land, first_interval=.3)


def _land():
    """Timer, after the app's "Open at the problem": once that shot is open, stand on its first problem (the card the app named, when
    Studio has it) and on the frame asked for. Whatever is not possible (names not given yet, another job running) is left as it is"""
    global _landing
    try:
        return _land_once()
    except Exception:                       # noqa: BLE001 - a timer that raises is dropped, and _landing would never be cleared
        traceback.print_exc()
        _landing = None
        return None


def _land_once():
    global _landing
    land, m = _landing, model.now
    if land is None:
        return None
    if time.monotonic() - land['since'] > 180 or m.practice or m.peek:
        _landing = None
        return None
    if working() or not can_change():
        return .3                       # still opening, or a check runs
    if not job or job.package != land['package']:
        _landing = None                 # it did not open (a problem with the shot, or Studio was busy)
        return None
    from . import ui
    if not land['began']:
        land['began'] = True
        m.help, m.first = False, False
        ui.begin_work()                 # the first problem: from the last full check while it holds, else a quick check
        if working():
            return .3                   # the quick check's cards come when it ends
    _landing = None
    index = next((i for i, c in enumerate(m.cards) if c.id == land['card']), None) if land['card'] and m.showing_cards else None
    if index is not None and index != m.card:
        m.card = index
        ui.show_card()
    if land['frame'] is not None:
        scene = bpy.context.scene
        scene.frame_set(min(max(land['frame'], scene.frame_start), scene.frame_end))
    redraw()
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
    global _operator
    with contextlib.suppress(Exception):
        done = bpy.context.window_manager.operators
        last = done[-1].as_pointer() if len(done) else None
        ran = last is not None and last != _operator and _operator is not None
        _operator = last
        return ran
    return False


# ---------- Start and end ----------

HANDLERS = {'save_pre': _before_save, 'save_post': _after_save, 'undo_post': _after_undo, 'redo_post': _after_undo, 'load_post': _after_load}


def register():
    for name, call in HANDLERS.items():
        getattr(bpy.app.handlers, name).append(call)
    bpy.app.timers.register(_tick, first_interval=.5, persistent=True)
    if not bpy.app.background:
        nowfile.start(bundle.settings)
        bpy.app.timers.register(_now_tick, first_interval=1, persistent=True)


def unregister():
    for timer in (_tick, _now_tick, _handed, _land, _look_through, _first_practice):
        if bpy.app.timers.is_registered(timer):
            bpy.app.timers.unregister(timer)
    for name, call in HANDLERS.items():
        if call in getattr(bpy.app.handlers, name):
            getattr(bpy.app.handlers, name).remove(call)
    if nowfile.tracker is not None:
        with contextlib.suppress(Exception):
            nowfile.tracker.leave()
        nowfile.tracker = None


def leave():
    """Blender closes: stop what runs and keep the work"""
    if nowfile.tracker is not None:
        with contextlib.suppress(Exception):
            nowfile.tracker.leave()
    if _task:
        _task.stop.set()
        if _task.kind in ('open', 'check'):      # these clean up after themselves; the start-up test changes nothing
            _task.thread.join(5)                 # not long: Windows takes a window that does not close for a hung one
    if job:
        if model.now.preview:
            try:
                model.now.preview.finish(False)
            except Exception:                    # noqa: BLE001 - the save below matters more
                traceback.print_exc()
            model.now.preview = None
        keep_names()
        if bpy.data.is_dirty and not (_task and _task.kind == 'fix'):
            save()
    _lease.release()
