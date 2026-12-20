"""Preview invariants measured from Blender's evaluated scene, not requested deltas."""

from bisect import bisect_right

import bpy
import numpy as np
from . import model
from .fixes import Stuck
from .frames import bounds, conflict, cuts  # noqa: F401  (kept here for the callers that ask guard)

MOVED = 0.001  # a coordinate that changes more than this (metres, or a matrix entry) has moved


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


class _Track:
    """What an object looked like on every frame, kept small: 32-bit numbers, and a frame that looks as the one before is not kept again"""

    def __init__(self):
        self.frames, self.rows = [], []

    def add(self, frame, row):
        row = np.asarray(row, np.float32)
        if self.rows and self.rows[-1].shape == row.shape and np.array_equal(self.rows[-1], row):
            return
        self.frames.append(frame)
        self.rows.append(row)

    def at(self, frame):
        """The row of a frame: the last one kept on or before it"""
        # self.frames is a Python list. Converting it to an array for every
        # object at every frame made the comparison quadratic on long shots.
        i = bisect_right(self.frames, frame) - 1
        return self.rows[max(i, 0)]


def run(p):
    s = bpy.context.scene
    here, frames = s.frame_current, range(s.frame_start, s.frame_end + 1)
    watch = list(watched(p))
    owner = p.owners[0] if p.owners else None
    protected = set(model.now.local.get('protected', []))
    tracks, baseline = [_Track() for _ in watch], {}
    try:
        for i, f in enumerate(frames):
            s.frame_set(f)
            for track, (o, _) in zip(tracks, watch):
                track.add(f, coordinates(o))
            if p.key == 'feet_on_floor':
                baseline[f] = level(owner)
            yield i + 1, len(frames) * 3
        s.frame_set(here)
        for n, total in p.run():
            yield len(frames) + int(len(frames) * n / max(total, 1)), len(frames) * 3
        changed = set(p.facts.get('frames', []))
        if (
            p.key in ('pin_foot', 'smooth', 'smooth_camera', 'timing', 'contact')
            and changed
            and conflict(min(changed), max(changed))
        ):
            raise Stuck('protected_motion')
        per_actor = p.facts.get('per_actor', {})
        allowed = {
            obj: per_actor[o.name] for o in p.owners if o.name in per_actor for obj in (o, *o.children_recursive)
        }
        maximum = 0
        for i, f in enumerate(frames):
            s.frame_set(f)
            for (o, own), track in zip(watch, tracks):
                if own and f in allowed.get(o, changed) and f not in protected:
                    continue
                now, original = coordinates(o), track.at(f)
                if now.shape != original.shape:
                    raise Stuck('protected_motion')
                delta = np.max(np.abs(now - original)) if now.size else 0.0
                if not np.isfinite(delta) or delta > MOVED:
                    raise Stuck('protected_motion')
            if baseline:
                maximum = max(maximum, (level(owner) - baseline[f]).length)
            yield 2 * len(frames) + i + 1, len(frames) * 3
        if baseline:
            p.facts['cm'] = maximum * 100
    finally:
        s.frame_set(here)
