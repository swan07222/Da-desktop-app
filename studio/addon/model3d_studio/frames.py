"""Which frames a change may reach: the cuts of the shot and the poses the tasker protected.

Apart from guard.py (which checks a finished preview) so that pose_tools, contact_fixes and editing can ask without importing each
other or the fixes. Asks only the model and the scene."""

from __future__ import annotations

import bpy

from . import model


def cuts():
    """The frames a new camera shot begins on: from the checker's report, and the camera markers of the scene"""
    m = model.now
    layers = (m.full or m.report or {}).get('layers') or {}
    found = (layers.get('pixel', {}).get('cuts') or {}).get('all_frames', []) or layers.get('geometry', {}).get(
        'cut_frames', []
    )
    return {int(x) for x in found if isinstance(x, (int, float))} | {
        x.frame for x in bpy.context.scene.timeline_markers if x.camera
    }


def bounds(frame, known=None):
    """(first, last) frame of the camera shot a frame is in. known: cuts() already asked"""
    s = bpy.context.scene
    c = cuts() if known is None else known
    return max([s.frame_start] + [v for v in c if v <= frame]), min([s.frame_end] + [v - 1 for v in c if v > frame])


def protected():
    return model.now.local.get('protected', [])


def conflict(first, last, cross=True, known=None):
    """True when first..last crosses a cut (cross) or holds a protected pose. known: cuts() already asked"""
    c = cuts() if known is None and cross else known or ()
    return (cross and any(first < f <= last for f in c)) or any(first <= f <= last for f in protected())
