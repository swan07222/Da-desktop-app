"""Ybtianke Offline Studio. Outside Blender (studio.py, the tests) only the modules that do not need it are used."""

import os


def register():
    import bpy
    from . import flow, icons, picture, taskbar, ui, work_buttons

    taskbar.claim_process()  # one taskbar button with the desktop app that started Studio
    icons.register()
    ui.register()
    work_buttons.register()
    picture.register()
    flow.register()
    bpy.app.handlers.exit_pre.append(bpy.app.handlers.persistent(_leave))  # it must outlive the opening of files
    if not bpy.app.background:
        # the preferences and the window exist only after start-up
        bpy.app.timers.register(_start, first_interval=0.01)


def _leave(*_):
    from . import flow, look

    try:
        flow.leave()
    finally:
        look.stop()  # Blender's own panels must be there when it takes them down
        look.restore_look()


def _start():
    """Once, when the window is there. It must not fail without a word: then the tasker would see Blender and nothing of Studio"""
    import traceback
    import bpy
    from . import flow, look, model, sample, taskbar, texts, ui

    try:
        taskbar.claim_windows()
        bpy.app.timers.register(taskbar.claim_windows_later, first_interval=2)  # windows Blender opens a little later
        look.SIZE = (flow.settings().get('text_size') if flow.settings().get('text_size') in look.SIZES else 100) / 100
        look.set_look()
        flow.bundle.temp.mkdir(parents=True, exist_ok=True)
        bpy.context.preferences.filepaths.temporary_directory = str(
            flow.bundle.temp
        )  # nothing of a shot is left elsewhere on the PC
        flow.use_language()
        ui.use_language()
        if os.environ.get('MODEL3D_SAMPLE'):
            sample.load(os.environ['MODEL3D_SAMPLE'])
            ui.set_video(bpy.context.window_manager, bpy.context)
        else:
            flow.start()
    except Exception as exc:  # noqa: BLE001 - said on the screen, with a help file to send
        traceback.print_exc()
        zh, en = texts.TEXTS['start_failed']
        do_zh, do_en = texts.TEXTS['start_failed_do']
        model.now.unfit = [
            {'text': [zh, en], 'do': [do_zh, do_en], 'details': f'{type(exc).__name__}: {exc}{flow.where(exc)}'}
        ]
    try:
        look.simple()
    except Exception:  # noqa: BLE001 - the panels are still there, only not tidied
        traceback.print_exc()
    return None


def unregister():
    import bpy
    from . import flow, icons, look, models, picture, ui, work_buttons

    models.unregister()
    if _leave in bpy.app.handlers.exit_pre:
        bpy.app.handlers.exit_pre.remove(_leave)
    if bpy.app.timers.is_registered(_start):
        bpy.app.timers.unregister(_start)
    look.stop()
    look.restore_look()
    flow.unregister()
    picture.unregister()
    work_buttons.unregister()
    ui.unregister()
    icons.unregister()
