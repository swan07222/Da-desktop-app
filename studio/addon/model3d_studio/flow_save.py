"""flow.py's saving: the original behind the camera, the work file written, Blender's save, undo and load handlers, and the
full check with what it found."""

from __future__ import annotations

import contextlib
import os
import time
import traceback
from . import storage

import bpy
from bpy.app.handlers import persistent

from . import cards, checks, jobs, look, model, people, upload, versions
from .packcheck import Stop
from . import flow


# ---------- The original behind the camera ----------


def show_video():
    """Put the original behind the camera. It is taken out again whenever the file is saved"""
    from . import ui

    camera = bpy.context.scene.camera
    if not (flow.job and camera and camera.type == 'CAMERA') or any(
        b.image and b.image.name.startswith(flow.VIDEO) for b in camera.data.background_images
    ):
        return
    image = next(
        (i for i in bpy.data.images if i.name == flow.VIDEO and _same_file(i.filepath, flow.job.video)), None
    )  # kept over a save
    if image is None:
        image = bpy.data.images.load(str(flow.job.video))
        image.name = flow.VIDEO
    back = camera.data.background_images.new()
    back.image, back.display_depth, back.frame_method = image, 'FRONT', 'FIT'
    back.image_user.frame_duration, back.image_user.frame_start = flow.facts['frames'], bpy.context.scene.frame_start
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
        for back in [b for b in camera.background_images if b.image and b.image.name.startswith(flow.VIDEO)]:
            camera.background_images.remove(back)
    if keep:
        look.unlink_video()
    for image in [i for i in bpy.data.images if i.name.startswith(flow.VIDEO)]:
        if not keep or image.users or image.use_fake_user:
            bpy.data.images.remove(image)


# ---------- Saving ----------


def save(*, snapshot=True):
    """Write the work file. Blender writes beside it first, so a crash in between loses nothing"""
    if not flow.job or model.now.peek or model.now.inspecting or model.now.preview or not flow.keep_names():
        return False
    flow._saved_at = time.monotonic()
    if not (bpy.data.is_dirty or model.now.unsaved) and _is_work_file():
        model.now.saved = time.strftime(
            '%H:%M'
        )  # nothing changed: the file holds it all already. Writing it again would end a passed check
        return True
    try:
        if 'FINISHED' not in bpy.ops.wm.save_mainfile(filepath=str(flow.job.blend)):
            raise RuntimeError('Save cancelled')
    except RuntimeError as exc:
        show_video()
        model.now.unsaved = True
        flow.say(
            Stop(
                '没有保存成功。请检查磁盘空间，再按 Ctrl+S。',
                'The work could not be saved. Check the free disk space, then press Ctrl+S.',
                str(exc),
            )
        )
        return False
    try:
        _update_stale()
        if snapshot:
            versions.keep_soon(flow.job)  # the copy is made beside the window; a full disk only loses the copy
    except OSError as exc:  # the work is in the file; only what is kept about it was not written
        flow.say(
            Stop(
                '作品已保存，但检查记录没有更新。请检查磁盘空间。',
                'The work is saved, but its records could not be updated. Check the free disk space.',
                str(exc),
            )
        )
    return True


def _is_work_file():
    """Blender has the shot's work file open, and it is there"""
    try:
        return bool(bpy.data.filepath) and os.path.samefile(bpy.data.filepath, flow.job.blend)
    except OSError:
        return False


_copying = [False]  # save_copy() runs: the handlers leave the work file's records alone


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
    if _copying[0]:
        return
    versions.wait()  # a version still being copied holds the file open, and Windows would refuse to replace it
    hide_video(keep=True)


@persistent
def _after_save(*_):
    if _copying[0]:
        return
    if flow.job and (model.now.preview or model.now.inspecting):
        if model.now.preview:
            model.now.preview.saved = (
                True  # the file now holds what may still be thrown away (preview_drop makes an Undo step)
            )
        show_video()
        return
    if flow.job:
        model.now.motion_review = None
        flow._saved_at, model.now.saved, model.now.unsaved = time.monotonic(), time.strftime('%H:%M'), False
        # Never transfer approval to a rewritten scene. A partial digest cannot
        # represent interpolation, drivers, constraints or all modifier inputs.
        if _is_work_file() and not model.now.practice:
            try:
                last = flow.job.state.get('last') or {}
                if last.get('stamp') == flow.job.stamp():
                    # A same-size save on a coarse timestamp filesystem.
                    flow.job.save_state(last={**last, 'stamp': None}, uploaded=None)
            except (OSError, Stop) as exc:
                flow.say(Stop('请重新检查。', 'Could not update the check record. Check again.', str(exc)))
        _update_stale()
        if not model.now.practice:
            try:
                storage.reconcile(flow.bundle, flow.job)
            except OSError as exc:
                flow.say(Stop('请关闭旧 ZIP 并重试。', 'Close the older ZIP and retry saving.', str(exc)))
        show_video()


@persistent
def _after_undo(*_):
    model.now.motion_review = None
    from . import work

    p = model.now.preview
    if p is not None:  # undone or redone past a shown fix (Ctrl+Z and Ctrl+Shift+Z drop it first): finished as not kept
        try:  # while what it holds is still there; its files are let go of either way
            p.finish(False)
        except Exception:  # noqa: BLE001 - after an undo its objects may be gone
            with contextlib.suppress(Exception):
                p.unlock()
        model.now.play_range = None
    model.now.preview = None
    work.sync_people()
    show_video()


@persistent
def _after_load(*_):
    """Someone opened another file in Advanced: the tool must not save that over the shot"""
    if not flow._opening and flow.job:
        m = model.now
        if m.preview is not None:
            with contextlib.suppress(Exception):
                m.preview.unlock()
        if flow._task:
            flow._task.stop.set()  # the lease goes when it has ended (_tick)
        else:
            flow._lease.release()
        flow.job = None
        m.reset_shot()  # no cards or people of the shot that is not open any more
        m.step, m.reached, m.practice = 1, 1, False
        with contextlib.suppress(Exception):
            flow.refresh()


# ---------- 4 Check ----------


def check():
    """Look at the poses that were not compared with the video yet, then the full check"""
    from . import work

    model.now.trouble = model.now.said = None
    if not flow.can_change() or not flow.job or not work.look_outside():
        return
    if model.now.same_names() or not model.now.all_named():
        model.now.step = 2
        return
    work.compare(True)


def full_check():
    """The full check of the saved work"""
    m = model.now
    if not flow.can_change() or not flow.job:
        return
    if not save():
        return
    j, links = flow.job, m.names()
    finished = j.folder.parent / 'finished' if m.practice else None
    m.step, m.reached, m.open = 4, 4, ''
    flow.tell_now()

    def todo(tell, cancelled):
        try:
            versions.keep(j, always=True)
        except OSError as exc:
            versions.failures.put((j.blend.name, str(exc)))
        return checks.full_check(
            flow.bundle, j, leased=True, links=links, progress=tell, cancelled=cancelled, finished=finished
        )

    flow._begin('check', todo, _checked)


def _checked(result):
    from . import ui

    m = model.now
    last_result()
    m.cancelled = result['outcome'] == checks.CANCELLED
    flow.refresh()
    model.now.progress = None
    if m.practice and result['outcome'] == checks.PASSED:
        ui.coach_done()
    ui.show_card()


def last_result():
    """The newest finished check of the open shot, and whether the work has changed since"""
    m = model.now
    last = flow.job.state.get('last') or {}
    folder = flow.job.work_dir / 'checks' / str(last.get('check', '-'))
    m.result = jobs.read_json(folder / 'result.json')
    m.report = jobs.read_json(folder / 'checker-raw.qc.json')
    m.checked_stamp = last.get('stamp')
    m.cards = cards.cards(m.report, m.names()) if m.report else []
    m.card, m.cancelled, m.quick, m.full, m.said = 0, False, None, None, None
    m.handed = ''
    m.issues = False
    _update_stale()


_stale_seen = [
    None
]  # what _update_stale last looked at (files' sizes and times), so the tick reads them only when they change


def _stale_inputs(m):
    def stat(path):
        try:
            info = os.stat(path)
            return info.st_size, info.st_mtime_ns
        except (OSError, TypeError):
            return None

    return (
        str(flow.job.folder),
        stat(flow.job.blend),
        stat(flow.job.state_file),
        stat(flow.job.folder / 'target'),
        stat(flow.job.video),
        stat(flow.bundle.finished),
        id(m.quick),
        id(m.result),
        repr(m.quick_stamp if m.quick else m.checked_stamp),
        m.practice,
        m.stale,
    )


def _update_stale(cached=False):
    """cached: from the tick, twice a second; nothing is read again while the files it depends on are as they were"""
    m = model.now
    if cached and flow.job and _stale_inputs(m) == _stale_seen[0]:
        return
    stamp = m.quick_stamp if m.quick else m.checked_stamp
    m.stale = bool(flow.job and (m.quick or m.result) and stamp != flow.job.stamp())
    if flow.job and not m.stale and not m.practice and not m.quick and (m.result or {}).get('outcome') == checks.PASSED:
        m.stale = not upload.finished_zip(flow.bundle, flow.job, soon=True)
    _stale_seen[0] = _stale_inputs(m) if flow.job else None


def changed():
    """The work is not what was checked"""
    m = model.now
    stamp = m.quick_stamp if m.quick else m.checked_stamp
    return m.stale or bool(
        flow.job and (bpy.data.is_dirty or m.unsaved or isinstance(stamp, dict) and stamp.get('links') != m.names())
    )


def reopen():
    """The work file was replaced by an earlier version. False when it cannot be opened (said in the panel)"""
    m = model.now
    try:
        flow._load(flow.job.blend)
    except Stop as stop:
        flow.say(stop)
        return False
    names = {p.object: p for p in m.people}
    links = flow.job.state.get('links') or {}
    found = people.find(people.scenedoc(flow.bundle), bpy.context.scene)
    m.people = [
        names.get(p.name)
        or model.Person(p.name, str(links.get(p.name, '')), 'standard' if p.kind == 'standard' else 'kept')
        for p in found
    ]
    m.known, m.asked = {p.object: p for p in m.people}, 0
    flow.job.save_state(people=[{'object': p.object, 'kind': p.kind, 'from': p.object} for p in m.people])
    from . import desk

    desk.opened(flow.job.state['people'])
    last_result()
    show_video()
    if not m.all_named():
        m.step, m.reached = 2, 2
    flow.ask(0)
    flow.refresh()
    bpy.app.timers.register(_look_through, first_interval=0.2)
    return True


def _look_through():
    """Blender sets the view itself right after it has loaded a file"""
    from . import ui

    try:
        bpy.context.window_manager.m3ds_view = 'camera'
        ui.through_camera(True)
        look.show_all_frames()
    except Exception:  # noqa: BLE001 - only the view: the work is not touched
        traceback.print_exc()
    return None
