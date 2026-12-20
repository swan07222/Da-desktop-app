"""The camera as seven numbers a beginner can drag: where it looks, where it stands, how much it sees."""

from __future__ import annotations

import math

import bpy
from bpy.props import FloatProperty
from mathutils import Matrix, Vector

from . import model

CAMERA = {'turn': 'deg', 'tilt': 'deg', 'lean': 'deg', 'side': 'm', 'forward': 'm', 'height': 'm', 'zoom': 'mm'}


def _level(turn):
    """(to the right, ahead), both level, of a camera turned by an angle"""
    return Vector((math.cos(turn), math.sin(turn), 0)), Vector((-math.sin(turn), math.cos(turn), 0))


def numbers():
    c = bpy.context.scene.camera
    if c is None:
        return dict.fromkeys(CAMERA, 0.0)
    m = c.matrix_world.to_3x3().normalized()
    look, right = -m.col[2], m.col[0]
    turn = math.atan2(-look.x, look.y)
    level, ahead = _level(turn)
    at = c.matrix_world.translation
    return {
        'turn': math.degrees(turn),
        'tilt': math.degrees(math.asin(max(-1, min(1, look.z)))),
        'lean': math.degrees(math.atan2(right.dot(level.cross(look)), right.dot(level))),
        'side': at.dot(level),
        'forward': at.dot(ahead),
        'height': at.z,
        'zoom': c.data.lens,
    }


def change(key, value):
    from . import work

    c = bpy.context.scene.camera
    if c is None or model.now.preview or bpy.context.window_manager.studio_lock:
        return
    work.free_camera()
    work.camera_before()
    n = numbers()
    turn = math.radians(value if key == 'turn' else n['turn'])
    level, ahead = _level(turn)
    if key == 'zoom':
        c.data.lens = value
        return
    at = c.matrix_world.translation.copy()
    if key in ('side', 'forward', 'height'):
        at += {'side': level, 'forward': ahead, 'height': Vector((0, 0, 1))}[key] * (value - n[key])
    else:
        n[key] = value
    c.matrix_world = (
        Matrix.Translation(at)
        @ Matrix.Rotation(turn, 4, 'Z')
        @ Matrix.Rotation(math.radians(90 + n['tilt']), 4, 'X')
        @ Matrix.Rotation(math.radians(n['lean']), 4, 'Z')
    )
    bpy.context.view_layer.update()


def prop(key):
    kind = CAMERA[key]
    low, high = (
        (-89, 89) if key == 'tilt' else (-360, 360) if kind == 'deg' else (8, 300) if kind == 'mm' else (-1000, 1000)
    )
    return FloatProperty(
        min=low,
        max=high,
        step=20 if kind == 'deg' else 50 if kind == 'mm' else 2,
        precision=2 if kind == 'm' else 1,
        options={'SKIP_SAVE'},
        get=lambda self: numbers()[key],
        set=lambda self, value: change(key, value),
    )
