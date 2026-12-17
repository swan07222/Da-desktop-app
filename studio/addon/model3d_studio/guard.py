"""Preview invariants measured from Blender's evaluated scene, not requested deltas."""

import bpy
import numpy as np
from . import model
from .fixes import Stuck


def cuts():
    m = model.now
    layers = (m.full or m.report or {}).get('layers') or {}
    found = (layers.get('pixel', {}).get('cuts') or {}).get('all_frames', []) or layers.get('geometry', {}).get('cut_frames', [])
    return {int(x) for x in found if isinstance(x, (int, float))} | {x.frame for x in bpy.context.scene.timeline_markers if x.camera}


def bounds(frame):
    s = bpy.context.scene
    return max([s.frame_start] + [v for v in cuts() if v <= frame]), min([s.frame_end] + [v - 1 for v in cuts() if v > frame])


def conflict(first, last, cross=True):
    return (cross and any(first < f <= last for f in cuts())) or any(first <= f <= last for f in model.now.local.get('protected', []))


def watched(p):
    owners = {o for o in p.owners if isinstance(o, bpy.types.Object)}
    own = owners | {c for o in owners for c in o.children_recursive}
    for o in bpy.context.scene.objects:
        if o.type in ('ARMATURE', 'CAMERA', 'MESH', 'EMPTY'):
            yield o, o in own


def coordinates(o):
    data = [np.asarray(o.matrix_world).ravel()]
    if o.type == 'ARMATURE':
        data.extend(np.asarray(b.matrix).ravel() for b in o.pose.bones)
    if o.type == 'CAMERA':
        data.append([o.data.lens, o.data.shift_x, o.data.shift_y, o.data.ortho_scale])
    return np.concatenate(data)


def level(owner):
    if owner.type == 'ARMATURE' and 'master' in owner.pose.bones:
        return owner.matrix_world @ owner.pose.bones['master'].head
    return owner.matrix_world.translation.copy()


def run(p):
    s = bpy.context.scene
    here, frames = s.frame_current, range(s.frame_start, s.frame_end + 1)
    watch = list(watched(p))
    owner = p.owners[0] if p.owners else None
    protected = set(model.now.local.get('protected', []))
    data, baseline = {}, {}
    try:
        for i, f in enumerate(frames):
            s.frame_set(f)
            data[f] = [coordinates(o) for o, _ in watch]
            if p.key == 'feet_on_floor':
                baseline[f] = level(owner)
            yield i + 1, len(frames) * 3
        s.frame_set(here)
        for n, total in p.run():
            yield len(frames) + int(len(frames) * n / max(total, 1)), len(frames) * 3
        changed = set(p.facts.get('frames', []))
        if p.key in ('pin_foot', 'smooth', 'smooth_camera', 'timing', 'contact') and changed and conflict(min(changed), max(changed)):
            raise Stuck('protected_motion')
        maximum = 0
        for i, f in enumerate(frames):
            s.frame_set(f)
            for (o, own), original in zip(watch, data.pop(f)):
                if own and f in changed and f not in protected:
                    continue
                delta = np.max(np.abs(coordinates(o) - original))
                if not np.isfinite(delta) or delta > 0.001:
                    raise Stuck('protected_motion')
            if baseline:
                maximum = max(maximum, (level(owner) - baseline[f]).length)
            yield 2 * len(frames) + i + 1, len(frames) * 3
        if baseline:
            p.facts['cm'] = maximum * 100
    finally:
        s.frame_set(here)
