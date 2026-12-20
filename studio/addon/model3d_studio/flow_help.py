"""flow.py's Help screen: the help file, the guide, updates and starting Studio again."""

from __future__ import annotations

import contextlib
import subprocess

import bpy

from . import helpfile, model, texts, update
from .packcheck import Stop
from . import flow


# ---------- Help ----------


def open_help():
    m = model.now
    m.help, m.helped = True, ''
    try:
        m.help_contents = list(helpfile.contents(flow.bundle, flow.job, {'step': m.step})) + ['READ-ME.txt']
    except OSError:
        m.help_contents = []
    look_for_updates()


def close_help():
    model.now.help = False


def look_for_updates():
    m = model.now
    mine = update.numbers(flow.bundle.version.get('tool'))
    m.updates = [
        {
            'name': f.file.name,
            'version': f.version,
            'text': [f.problem.zh, f.problem.en] if f.problem else None,
            'new': f.usable and update.numbers(f.version) > mine,
        }
        for f in update.look(flow.bundle)
    ]
    m.previous = update.previous(flow.bundle)


def open_guide():
    page = flow.bundle.app / 'guide' / f'guide-{texts.language}.html'
    if page.is_file():
        flow.open_file(page)
    else:
        flow.say(
            Stop(
                '找不到使用指南，工具文件夹不完整。请重新复制整个文件夹。',
                'The guide is missing; the tool folder is not complete. Copy the whole folder again.',
                str(page),
            )
        )


def make_help_file(video=False, blend=False):
    """The help ZIP, in the help folder; the open shot's facts and logs go in, the video and the .blend only when ticked"""
    m = model.now
    if flow.job and not flow.save():
        return
    extra = {
        'step': m.step,
        'trouble': m.trouble,
        'unfit': m.unfit,
        'result': m.result,
        'report': m.report,
        'zips': m.zips,
    }

    def then(file):
        m.helped = file.name

    flow._begin('help', lambda tell, cancelled: helpfile.make(flow.bundle, flow.job, video, blend, extra), then)


def show_help_folder():
    folder = flow.bundle.root / 'help'
    with contextlib.suppress(OSError):
        folder.mkdir(exist_ok=True)
    flow.open_file(folder)


def install_update():
    if flow.job and not flow.save():
        return
    found = update.offered(flow.bundle)
    if found is None:
        look_for_updates()
        return

    flow._begin('update', lambda tell, cancelled: update.install(flow.bundle, found), _must_restart)


def _must_restart(version):
    """Studio's files changed under the code that runs: nothing more is done (can_change is False) until it starts again"""
    m = model.now
    m.restart = version
    m.help = True
    with contextlib.suppress(Exception):
        look_for_updates()


def restart_now():
    """Save, start Studio again a moment later (Start Ybtianke.bat, or Start Model3D.bat in an older folder, as the desktop app does) and close this one"""
    m = model.now
    if flow.job and not m.peek and not m.inspecting:
        if m.preview:
            with contextlib.suppress(Exception):
                m.preview.finish(False)
            m.preview = None
        flow.keep_names()
        if (bpy.data.is_dirty or m.unsaved) and not flow.save():
            return
    start = flow.bundle.starter
    if start:
        with contextlib.suppress(OSError):
            # a little later, so that this Blender has let go of the shot and its files before the new one starts
            subprocess.Popen(
                f'cmd /d /c "ping -n 4 127.0.0.1 >nul & call "{start}""',
                cwd=str(flow.bundle.root),
                close_fds=True,
                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0) | getattr(subprocess, 'DETACHED_PROCESS', 0),
            )
    bpy.ops.wm.quit_blender()


def go_back():
    if flow.job and not flow.save():
        return

    flow._begin('update', lambda tell, cancelled: update.go_back(flow.bundle), _must_restart)
