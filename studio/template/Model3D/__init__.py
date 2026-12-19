"""Blender's application template for Ybtianke Offline Studio (template ID Model3D, which the desktop app starts): it only starts the add-on that lies beside it in app/addon."""
from pathlib import Path
import sys

ADDON = Path(__file__).resolve().parents[4] / 'addon'     # app/scripts/startup/bl_app_templates_system/Model3D


def register():
    import bpy
    bpy.context.preferences.view.show_splash = False      # before Blender draws it
    if str(ADDON) not in sys.path:
        sys.path.insert(0, str(ADDON))
    import model3d_studio
    model3d_studio.register()


def unregister():
    import model3d_studio
    model3d_studio.unregister()
