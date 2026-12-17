"""Model3D Offline Studio. Outside Blender (studio.py, the tests) only the modules that do not need it are used."""
import os


def register():
    import bpy
    from . import flow, icons, picture, ui, work_buttons
    icons.register()
    ui.register()
    work_buttons.register()
    picture.register()
    flow.register()
    bpy.app.handlers.exit_pre.append(bpy.app.handlers.persistent(_leave))      # it must outlive the opening of files
    if not bpy.app.background:
        # the preferences and the window exist only after start-up
        bpy.app.timers.register(_start, first_interval=.01)


def _leave(*_):
    from . import flow, look
    flow.leave()
    look.stop()      # Blender's own panels must be there when it takes them down


def _start():
    import bpy
    from . import flow, look, sample, ui
    look.SIZE = (flow.settings().get('text_size') if flow.settings().get('text_size') in look.SIZES else 100) / 100
    look.set_look()
    flow.bundle.temp.mkdir(exist_ok=True)
    bpy.context.preferences.filepaths.temporary_directory = str(flow.bundle.temp)      # nothing of a shot is left elsewhere on the PC
    flow.use_language()
    ui.use_language()
    if os.environ.get('MODEL3D_SAMPLE'):
        sample.load(os.environ['MODEL3D_SAMPLE'])
        ui.set_video(bpy.context.window_manager, bpy.context)
    else:
        flow.start()
    look.simple()


def unregister():
    import bpy
    from . import flow, icons, look, models, picture, ui, work_buttons
    models.unregister()
    if _leave in bpy.app.handlers.exit_pre:
        bpy.app.handlers.exit_pre.remove(_leave)
    look.stop()
    flow.unregister()
    picture.unregister()
    work_buttons.unregister()
    ui.unregister()
    icons.unregister()
