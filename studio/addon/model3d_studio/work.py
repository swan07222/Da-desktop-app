"""What the buttons of Work do: poses, people, things, camera, fixes with a preview, the quick check, looking at every pose, earlier versions.

Every finished change is one step for Ctrl+Z. A fix is first shown as a preview; nothing else can be changed until it is kept or not."""

from __future__ import annotations

import contextlib
import hashlib
import threading
from . import guard
import math

import bpy
from mathutils import Matrix, Vector
import numpy as np

from . import cards, fixes, flow, look, model, people, pose_tools as P, quick, scene_tools as S, versions
from .packcheck import Cancelled, Stop

_camera = None  # (matrix, lens) before a change by hand
_camera_at = 0.0


# ---------- Help for all ----------


def window():
    return look.main_window()


def opened():
    """A shot was opened: nothing of the last one's camera move or line colours goes on"""
    global _camera, _camera_at
    _camera, _camera_at = None, 0.0
    _bright_lines(False)
    with contextlib.suppress(AttributeError, TypeError):
        bpy.context.window_manager.m3ds_span = (
            'here'  # a camera change is on this frame only until the tasker chooses the whole shot
        )


def step(name):
    """One step for Ctrl+Z"""
    with bpy.context.temp_override(window=window()):
        bpy.ops.ed.undo_push(message=name)
    model.now.neighbors = None
    model.now.motion_review = None
    flow.redraw()


def tell(key, **values):
    """A short answer in the panel, until the next press"""
    model.now.said = (key, values)


def who():
    """(root, rig) of the person being worked on; the rig is None when they cannot be posed"""
    from .picture import person

    root, rig = person()
    return root, rig if P.is_standard(rig) else None


def frame():
    return bpy.context.scene.frame_current


def span():
    wm = bpy.context.window_manager
    s = bpy.context.scene
    a, b = sorted((wm.m3ds_from, wm.m3ds_to))
    return max(s.frame_start, a), min(s.frame_end, b)


def page(name):
    m, wm = model.now, bpy.context.window_manager
    m.page = '' if m.page == name else name
    m.said = None
    if m.page in ('feet', 'pin', 'walk', 'hold', 'smooth'):
        s, f = bpy.context.scene, frame()
        a, b = (s.frame_start, s.frame_end) if m.page == 'walk' else (f, min(s.frame_end, f + 12))
        card = m.open_card if m.showing_cards else None
        if card and card.frames:
            a, b = card.frames[0], card.frames[-1]
        wm.m3ds_from, wm.m3ds_to = a, b
    if m.page == 'clip':
        clip_measure()
    if m.page == 'lines':
        start_lines()
    elif m.page != 'lines':
        m.lines = None


def needs_rig(call):
    def wrapped(*args):
        root, rig = who()
        if rig is None:
            return tell('cannot_pose')
        return call(root, rig, *args)

    return wrapped


# ---------- Poses ----------


@needs_rig
def save_pose(root, rig):
    P.commit(rig, frame(), P.values(rig))
    step('Save pose')
    tell('pose_saved', n=frame())


@needs_rig
def copy_pose(root, rig):
    model.now.copied = (P.capture(rig), frame())
    tell('pose_copied', n=frame())


def _changed(rig, before, name, reach='one'):
    from .editing import keep_pins

    bpy.context.view_layer.update()
    if not keep_pins(rig, before) or guard.conflict(frame(), frame()):
        P.put(rig, before)
        return tell('protected_motion')
    P.commit(rig, frame(), before, reach)
    step(name)


@needs_rig
def paste_pose(root, rig):
    if not model.now.copied:
        return tell('copy_first')
    before = P.values(rig)
    P.apply(rig, model.now.copied[0])
    _settle(root, rig)
    _changed(rig, before, 'Paste pose')
    tell('pose_pasted', n=frame())


@needs_rig
def mirror_pose(root, rig):
    before = P.values(rig)
    from .editing import apply_part

    P.apply(rig, P.mirrored(P.capture(rig)))
    apply_part(rig, before, bpy.context.window_manager.studio_proportion)
    _changed(rig, before, 'Mirror pose')
    tell('pose_mirrored', n=frame())


def _settle(root, rig):
    """Down, or up, to the surface under the person. True when there is one"""
    bpy.context.view_layer.update()
    off = P.gap(bpy.context.scene, root, S.people_names())
    if off is None or abs(off) > 0.6:
        return False
    P.lift(root, rig, -off)
    return True


@needs_rig
def ready_pose(root, rig, name):
    before = P.values(rig)
    from .editing import apply_part

    P.ready(rig, name)
    mode = bpy.context.window_manager.studio_proportion
    if mode == 'all':
        _settle(root, rig)
    else:
        apply_part(rig, before, mode)
    _changed(rig, before, 'Ready pose')
    tell('pose_put', n=frame())


def feet_here():
    root, rig = who()
    if root is None:
        return
    if rig is None:
        return tell('cannot_pose')
    before = P.values(rig)
    if not _settle(root, rig):
        return tell('nothing_under')
    _changed(rig, before, 'Feet on floor')
    tell('feet_put', n=frame())


def feet_range():
    root, rig = who()
    if root:
        preview('feet_on_floor', [rig or root], fixes.feet_on_floor(root, rig, *span()))


@needs_rig
def sit_here(root, rig):
    before = P.values(rig)
    if not P.sit(bpy.context.scene, root, rig, S.people_names()):
        return tell('no_seat')
    _changed(rig, before, 'Sit')
    tell('sits', n=frame())


@needs_rig
def pin(root, rig, limb):
    a, b = span()
    if b - a < 2:
        return tell('range_short')
    preview('pin_foot', [rig], fixes.keep_still(rig, limb, a, b))


@needs_rig
def hold_pose(root, rig):
    a, b = span()
    if b <= a:
        return tell('range_short')
    if guard.conflict(a, b):
        return tell('protected_motion')
    preview(
        'hold', [rig], fixes.hold(rig, min(max(frame(), a), b), a, b)
    )  # shown first, like every change of many frames


@needs_rig
def smooth_range(root, rig):
    a, b = span()
    if b - a < 2:
        return tell('range_short')
    preview('smooth', [rig], fixes.smooth_range(rig, a, b))


@needs_rig
def smooth_jitter(root, rig):
    a, b = span()
    if b - a < 2:
        return tell('range_short')
    if guard.conflict(a, b):
        return tell('protected_motion')
    preview('jitter', [rig], fixes.smooth_jitter(rig, a, b))


@needs_rig
def shift(root, rig, by):
    s = bpy.context.scene
    to = frame() + by
    if guard.conflict(min(frame(), to), max(frame(), to)):
        return tell('protected_motion')
    if not s.frame_start <= to <= s.frame_end or not P.shift_pose(rig, frame(), by):
        return tell('cannot_shift')
    s.frame_set(to)
    step('Move pose in time')


@needs_rig
def drop_pose(root, rig):
    if frame() not in P.pose_frames(rig):
        return tell('no_pose_here')
    if not P.remove_pose(rig, frame()):
        return tell('last_pose')
    bpy.context.scene.frame_set(frame())
    step('Remove pose')
    tell('pose_gone', n=frame())


def walk_to(place):
    root, rig = who()
    a, b = span()
    if rig is None:
        return tell('cannot_pose')
    if guard.conflict(a, b):
        return tell('protected_motion')
    preview(
        'walk', [rig], fixes.walk(rig, a, b, place, S.people_names())
    )  # shown first; too close or too few frames: 'walk_short'


# ---------- People ----------


def _keep_people():
    """The job remembers who is in the shot"""
    m = model.now
    if flow.job:
        old = {p['object']: p for p in flow.job.state.get('people') or []}
        flow.job.save_state(
            people=[old.get(p.object) or {'object': p.object, 'kind': p.kind, 'from': p.object} for p in m.people],
            links=m.names(),
        )


def sync_people():
    """After undo or redo: the list follows what is in the scene"""
    m = model.now
    for p in m.people:
        m.known[p.object] = p
    there = [p for name, p in m.known.items() if name in bpy.data.objects]
    if [p.object for p in there] != [p.object for p in m.people]:
        m.people = there
        m.asked = min(m.asked, max(0, len(there) - 1))
        m.reached = max(m.reached, 3)
        _keep_people()


def add_person(place):
    """A new person of the practice shot's build, standing on a place"""
    scene, m = bpy.context.scene, model.now
    if not flow.can_change():
        return
    source = str(flow.bundle.app / 'sample/start.blend')
    libraries = {x.name for x in bpy.data.libraries}
    with bpy.data.libraries.load(source, link=False) as (there, here):
        here.objects = [n for n in there.objects if n.startswith('人物_A')]
    new = [o for o in here.objects if o]
    for x in [
        x for x in bpy.data.libraries if x.name not in libraries
    ]:  # all of it is a copy; a file that still names its source cannot be packed
        if not any(
            i.library == x for i in (*bpy.data.objects, *bpy.data.meshes, *bpy.data.armatures, *bpy.data.materials)
        ):
            bpy.data.libraries.remove(x)
    for o in new:
        scene.collection.objects.link(o)
    root = next(o for o in new if o.parent is None)
    rig = next(o for o in new if o.type == 'ARMATURE')
    old, name = root.name.split('.')[0], people.free_name(scene)
    old_action = rig.animation_data.action if rig.animation_data else None
    rig.animation_data_clear()
    if old_action and not old_action.users:
        bpy.data.actions.remove(old_action)
    # keep the names apart from those of other people
    for o in new:
        tail = o.name.split('.')[0][len(old) :]
        o.name = name + tail
        if o.data:
            o.data.name = name + tail
    for pb in rig.pose.bones:
        pb.matrix_basis = Matrix()
    root.location = place
    bpy.context.view_layer.update()
    m.people.append(model.Person(root.name, '', 'standard'))
    m.known[root.name] = m.people[-1]
    m.asked = len(m.people) - 1
    P.ready(rig, 'stand')
    _settle(root, rig)
    bpy.context.view_layer.update()
    P.write(rig, {scene.frame_start: P.values(rig)}, 'LINEAR')
    _keep_people()
    step('Add person')
    m.step, m.reached, m.page = 2, 2, ''
    m.people[-1].frame = frame()
    flow.ask(m.asked)
    tell('person_added')


def remove_person():
    m = model.now
    if not flow.can_change():
        return
    root, _ = who()
    if root is None or not 0 <= m.asked < len(m.people):
        return
    m.known[root.name] = m.people[m.asked]
    people.remove([*root.children_recursive, root])
    m.people.pop(m.asked)
    m.asked, m.page = 0, ''
    _keep_people()
    step('Remove person')
    tell('person_gone')


# ---------- Things ----------


def chosen():
    """The thing being worked on"""
    m = model.now
    o = bpy.data.objects.get(m.thing) if m.thing else None
    return o if o and S.movable(o) else None


def picked():
    """What the X, Y and Z arrows move: on Camera the camera, else the thing chosen in the picture (also one that moves by itself)"""
    if bpy.context.window_manager.m3ds_tab == 'camera':
        camera = bpy.context.scene.camera
        # a locked camera is not moved by any button, the arrows included
        return camera if S.draggable(camera) and not bpy.context.window_manager.studio_lock else None
    m = model.now
    o = bpy.data.objects.get(m.thing) if m.thing else None
    return o if S.draggable(o) else None


def choose_thing(o):
    from . import ui

    model.now.thing = o.name if o else ''
    ui.mark({o} if o else set())


def _middle():
    """(where the people are, height of the floor there)"""
    scene = bpy.context.scene
    depsgraph = bpy.context.evaluated_depsgraph_get()
    spots = []
    for p in model.now.people:
        root = bpy.data.objects.get(p.object)
        low = P._low(P.body_meshes(root), depsgraph) if root else None
        if low is not None:
            under = P.surface(scene, depsgraph, low, S.people_names())
            spots.append(Vector((low.x, low.y, low.z if under is None else under)))
    if not spots:
        return Vector(), 0.0
    return sum(spots, Vector()) / len(spots), min(p.z for p in spots)


def make_room():
    wm, scene = bpy.context.window_manager, bpy.context.scene
    here = frame()
    points = []
    frames = range(scene.frame_start, scene.frame_end + 1, max(1, (scene.frame_end - scene.frame_start) // 12))
    for f in frames:
        scene.frame_set(f)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        for p in model.now.people:
            root = bpy.data.objects.get(p.object)
            low = P._low(P.body_meshes(root), depsgraph) if root else None
            points += [low] if low is not None else []
    scene.frame_set(here)
    _, floor = _middle()
    made = S.make_room(
        scene, wm.m3ds_room[0], wm.m3ds_room[1], wm.m3ds_room[2], wm.m3ds_door, wm.m3ds_window, points, floor
    )
    step('Make a room')
    choose_thing(made[0])
    model.now.page = ''
    tell('room_made')


def next_thing():
    choose_thing(None)


def turn_thing(by):
    o = chosen()
    if o:
        o.rotation_euler.z += math.radians(by)
        bpy.context.view_layer.update()
        step('Turn')


def removable():
    """The thing chosen, if it may be taken out: anything of the room but the camera, also a model of many parts or one that moves"""
    m = model.now
    o = bpy.data.objects.get(m.thing) if m.thing else None
    return o if S.draggable(o) and o.type != 'CAMERA' and o != bpy.context.scene.camera else None


def drop_thing():
    if (
        model.now.step != 3 or bpy.context.window_manager.m3ds_tab != 'room' or not look.is_simple()
    ):  # the Delete key: only on Room
        return
    o = removable()
    if o:
        for child in reversed(o.children_recursive):
            S.remove(child)
        S.remove(o)
        choose_thing(None)
        step('Remove thing')
        tell('thing_gone')


def copy_thing():
    o = chosen()
    if o:
        new = o.copy()
        new.data = o.data.copy()
        bpy.context.scene.collection.objects.link(new)
        new.location += o.matrix_world.to_3x3().col[0].normalized() * (S.size_of(o)[0] + 0.1)
        bpy.context.view_layer.update()
        choose_thing(new)
        step('Copy thing')


# ---------- Camera ----------


def camera_before():
    """Called before a change by hand"""
    global _camera, _camera_at
    import time

    c = bpy.context.scene.camera
    if c and _camera is None:
        _camera = (c.matrix_world.copy(), c.data.lens)
    _camera_at = time.monotonic()


def camera_rest(force=False):
    """A moment after the last change by hand: save it as one step"""
    global _camera
    import time

    if _camera is None or not force and time.monotonic() - _camera_at < 0.6:
        return
    before, lens = _camera
    _camera = None
    c = bpy.context.scene.camera
    if c and (
        (c.matrix_world.translation - before.translation).length > 1e-5
        or c.matrix_world.to_quaternion().rotation_difference(before.to_quaternion()).angle > 1e-5
        or c.data.lens != lens
    ):
        S.move_camera(c, before, lens, frame(), (bpy.context.window_manager.m3ds_span == 'whole'))
        step('Move camera')


def original_camera(frames):
    """{frame: (world matrix, focal length)} of the camera in the shot as it came (before-preparation.blend, else the starter file), and
    its lens settings; None when there is none. Read beside the scene: the copy is taken away again"""
    c, j = bpy.context.scene.camera, flow.job
    if c is None or j is None:
        return None
    source = j.work_dir / 'before-preparation.blend'
    source = source if source.is_file() else j.start
    if not source or not source.is_file():
        return None
    had = {k: set(getattr(bpy.data, k)) for k in ('objects', 'cameras', 'actions')}
    with bpy.data.libraries.load(str(source), link=False) as (there, here):
        name = c.name if c.name in there.objects else 'shot_camera' if 'shot_camera' in there.objects else None
        here.objects = [name] if name else []
    o = here.objects[0] if name and here.objects else None
    scene, was = bpy.context.scene, bpy.context.scene.frame_current
    out = None
    try:
        if o is not None and o.type == 'CAMERA':
            chain = [o]
            while chain[-1].parent is not None:
                chain.append(chain[-1].parent)
            linked = [x for x in chain if x.name not in scene.collection.objects]
            for x in linked:
                scene.collection.objects.link(x)
            out = {}
            for f in frames:
                scene.frame_set(f)
                out[f] = (o.matrix_world.copy(), o.data.lens)
            d = o.data
            out['lens'] = dict(
                type=d.type,
                sensor_fit=d.sensor_fit,
                sensor_width=d.sensor_width,
                sensor_height=d.sensor_height,
                shift_x=d.shift_x,
                shift_y=d.shift_y,
            )
    finally:
        # everything the load brought is taken away again, so the work file does not grow
        for kind in ('objects', 'cameras', 'actions'):
            for x in [x for x in getattr(bpy.data, kind) if x not in had[kind]]:
                with contextlib.suppress(ReferenceError, RuntimeError):
                    getattr(bpy.data, kind).remove(x)
        scene.frame_set(was)
    return out


def camera_back(which):
    """The camera as it was in the shot that came: on this frame ('here') or on every frame ('all'). One step for Ctrl+Z"""
    c, scene = bpy.context.scene.camera, bpy.context.scene
    if c is None:
        return tell('no_camera_yet')
    here = frame()
    frames = [here] if which == 'here' else list(range(scene.frame_start, scene.frame_end + 1))
    found = original_camera(frames)
    if not found:
        return tell('camera_no_original')
    lens = found.pop('lens')
    free_camera()
    camera_rest(True)
    if which == 'all':
        for k, v in lens.items():
            setattr(c.data, k, v)
        S.clear_camera_keys(c)
    places = {f: m for f, (m, _) in found.items()}
    lenses = {f: v for f, (_, v) in found.items()}
    still = (
        len(
            {
                (tuple(round(x, 6) for x in m.translation), tuple(round(x, 6) for x in m.to_quaternion()))
                for m in places.values()
            }
        )
        == 1
    )
    if which == 'all' and still or which == 'here' and not S.is_moving(c):
        c.matrix_world = places[here]
    else:
        S._camera_keys(c, places, lenses if people.curves(c.data) or len(set(lenses.values())) > 1 else {})
    if not people.curves(c.data):
        c.data.lens = lenses[here]
    scene.frame_set(here)
    step('Camera back')
    tell('camera_back_done' if which == 'all' else 'camera_back_frame', n=here)


def free_camera():
    c = bpy.context.scene.camera
    if c and (c.parent or c.constraints):
        S.free_camera(c)


def save_camera():
    c = bpy.context.scene.camera
    if c is None:
        return tell('no_camera_yet')
    camera_rest(True)
    if S.is_moving(c):
        S._camera_keys(c, {frame(): c.matrix_world.copy()}, {frame(): c.data.lens} if people.curves(c.data) else {})
        step('Save camera')
    tell('camera_saved')


def use_camera(name):
    c = bpy.data.objects.get(name)
    if c:
        flow.hide_video()
        bpy.context.scene.camera = c
        flow.show_video()
        _through()
        step('Choose camera')
        _has_camera()
        tell('camera_chosen')


def add_camera():
    """A camera where the tasker is looking from now"""
    area = look.areas().get('view')
    view = area.spaces.active.region_3d if area else None
    at = view.view_matrix.inverted() if view and view.view_perspective == 'PERSP' else None
    flow.hide_video()
    c = S.new_camera(at)
    bpy.context.scene.camera = c
    if at is not None:
        c.data.lens = area.spaces.active.lens / 2
    flow.show_video()
    _through()
    step('Add camera')
    _has_camera()
    tell('camera_chosen')


def _has_camera():
    m = model.now
    m.ready['camera_there'] = 'good'
    m.lacks = [k for k in m.lacks if k != 'no_camera']


def _through():
    from . import ui

    bpy.context.window_manager.m3ds_view = 'camera'
    ui.through_camera(True)


def start_lines():
    m, scene = model.now, bpy.context.scene
    camera = scene.camera
    if camera is None:
        m.page = 'cameras'
        return tell('no_camera_yet')
    middle, floor = _middle()
    lines = S.start_lines(scene, camera, middle, floor)
    ends = _person_ends()
    dots = [S.to_picture(scene, camera, p) for p in ends] if ends else [None, None]
    spare = [Vector((0.5, 0.2)), Vector((0.5, 0.7))]
    m.lines = {
        'lines': lines,
        'dots': [
            Vector((min(0.97, max(0.03, d.x)), min(0.97, max(0.03, d.y)))) if d else s for d, s in zip(dots, spare)
        ],
    }
    _through()


def _person_ends():
    """(lowest point, top of the head) of the person being worked on"""
    root, rig = who()
    if root is None:
        return None
    depsgraph = bpy.context.evaluated_depsgraph_get()
    best = {}
    for o in P.body_meshes(root):
        for p in P._points(o, depsgraph):
            if 'low' not in best or p[2] < best['low'][2]:
                best['low'] = p
            if 'top' not in best or p[2] > best['top'][2]:
                best['top'] = p
    return (Vector(map(float, best['low'])), Vector(map(float, best['top']))) if best else None


def use_lines():
    m, scene = model.now, bpy.context.scene
    camera, ends = scene.camera, _person_ends()
    if not (m.lines and camera) or bpy.context.window_manager.studio_lock:
        return
    if ends is None:
        return tell('lines_person')
    free_camera()
    before, lens = camera.matrix_world.copy(), camera.data.lens
    shift = camera.data.shift_x, camera.data.shift_y
    said = S.match(scene, camera, m.lines['lines'], *m.lines['dots'], *ends)
    if said is not True:
        camera.matrix_world, camera.data.lens = before, lens
        camera.data.shift_x, camera.data.shift_y = shift
        return tell(said)
    S.move_camera(camera, before, lens, frame(), (bpy.context.window_manager.m3ds_span == 'whole'))
    step('Match camera')
    m.page, m.lines = '', None
    tell('camera_matched')


# ---------- Fixes with a preview ----------


def batch_feet():
    """One guarded preview, one backup and one Undo for several independent people."""
    from .review_tools import floor_actors

    m = model.now
    if not flow.job or not flow.can_change() or flow.changed() or not m.showing_cards:
        return
    if guard.cuts():
        return tell('protected_motion')
    actors = []
    for name in floor_actors(m):
        root = bpy.data.objects.get(name)
        rig = people.rig_of(root)
        if (
            not root
            or not P.is_standard(rig)
            or (rig.animation_data and rig.animation_data.action and rig.animation_data.action.users > 1)
        ):
            return tell('protected_motion')
        actors.append((root, rig))
    if len(actors) < 2:
        return
    card = next(c for c in m.cards if c.fix == 'feet_on_floor' and c.who == actors[0][0].name)
    preview('batch_feet', [rig for _, rig in actors], fixes.floor_batch(actors), card)


def preview(key, owners, work, card=None, size=0):
    """Make a change and show it; the tasker decides"""
    m = model.now
    if not flow.can_change():
        return
    m.said = None
    before = (
        _before_fix() if card else None
    )  # the work as it is now, before anything of the fix: "Undo fix" goes back to it
    if card and flow.job and before is None:
        return flow.say(Stop('无法备份，请检查空间。', 'Cannot back up this fix. Check disk space.'))
    p = fixes.Preview(key, [o for o in owners if o], work, size)
    p.card, p.before = card, before

    def made(_):
        from . import storage

        if flow.job:
            storage.protect(p.lock, flow.job.blend)
        for done, total in guard.run(p):
            flow.tell_progress(done, total)
            yield
        m.preview = p
        near = (
            p.facts.get('shown') or p.facts.get('frames') or []
        )  # 'shown': what the tasker looks at, when more frames than that change
        if near:
            wm = bpy.context.window_manager
            wm.m3ds_from, wm.m3ds_to = min(near), max(near)
        if (
            near
            and p.key not in ('framing', 'timing')
            and len(near) < bpy.context.scene.frame_end - bpy.context.scene.frame_start
        ):
            bpy.context.scene.frame_set(card.frame if card and card.frame in near else near[len(near) // 2])

    def failed(stop):
        _drop_before(p)
        p.finish(False)
        m.preview = None
        if isinstance(stop, fixes.Stuck):
            tell(str(stop))
        elif not isinstance(stop, Cancelled):
            flow.say(stop)

    flow.begin('fix', lambda tell_, cancelled: None, made, failed)


def preview_frames(p):
    frames = sorted(p.facts.get('shown') or p.facts.get('frames') or [])
    if not frames:
        return {}
    targets = {'first': frames[0]}
    if p.card and p.card.frame is not None:
        targets['issue'] = p.card.frame
    elif p.facts.get('issue') is not None:
        targets['issue'] = p.facts['issue']
    targets['last'] = frames[-1]
    return targets


def preview_frame(which):
    p = model.now.preview
    if p and which in (targets := preview_frames(p)):
        bpy.context.scene.frame_set(targets[which])


def preview_swap():
    if model.now.preview:
        model.now.preview.swap()


def _before_fix():
    """A copy of the work as it is in Blender now (also what is not saved yet), beside the work file; None when it could not be made"""
    if not flow.job:
        return None
    part = flow.job.work_dir / 'before-fix.part.blend'
    with contextlib.suppress(OSError):
        part.unlink()
    return part if flow.save_copy(part) and part.is_file() else None


def _drop_before(p):
    if getattr(p, 'before', None):
        with contextlib.suppress(OSError):
            p.before.unlink()


def preview_keep():
    m = model.now
    p = m.preview
    if not p:
        return
    if p.card and flow.job:
        try:
            if not getattr(p, 'before', None):
                raise OSError('the copy before the fix was not made')
            path = flow.job.work_dir / 'before-fix.blend'
            p.before.replace(path)
            m.restore_fix = (path, None)
        except OSError as exc:
            return flow.say(Stop('无法备份，请检查空间。', 'Cannot back up this fix. Check disk space.', str(exc)))
    m.preview = None
    m.play_range = None
    p.finish(True)
    step('Fix')
    m.page = ''
    if p.card:
        from . import desk

        desk.accepted(p)
        quick_check(p.card)
    else:
        tell('fix_kept')


def preview_drop():
    m = model.now
    p, m.preview = m.preview, None
    if p:
        m.play_range = None
        _drop_before(p)
        p.finish(False)
        if getattr(p, 'saved', False):
            step('Fix dropped')
        tell('fix_dropped')


def preview_wider():
    """Try again with more frames on both sides"""
    p = model.now.preview
    if p:
        size = next((n for n in fixes.SIZES if n > p.size), p.size + 6)
        model.now.preview = None
        _drop_before(p)
        p.finish(False)
        preview(p.key, p.owners, p.work, p.card, size)


def fix(kind):
    """The button of a card"""
    m = model.now
    card = m.open_card if m.showing_cards else None
    if card is None:
        return
    root, rig = who()
    if kind in ('feet_on_floor', 'add_floor', 'smooth', 'pin_foot', 'smooth_camera', 'object_down') and flow.changed():
        return quick_check()
    if kind == 'clip':
        return _to_work('people', 'clip')
    if kind == 'place':
        _to_work('people', 'place')
        return looking('over')
    if kind == 'object_down':
        return thing_down()
    if kind == 'feet_on_floor' and root:
        bounds = guard.bounds(card.frame or frame()) if guard.cuts() else (None, None)
        preview(kind, [rig or root], fixes.feet_on_floor(root, rig, *bounds), card)
    elif kind == 'add_floor' and root:
        preview(kind, [], fixes.add_floor(root), card)
    elif kind == 'smooth' and rig and card.frame is not None:
        preview(kind, [rig], fixes.smooth(rig, card.frame, card.part), card)
    elif kind == 'pin_foot' and rig and card.frames:
        preview(
            kind,
            [rig],
            fixes.keep_still(
                rig, 'foot_ik.R' if (card.part or '').startswith('右') else 'foot_ik.L', card.frames[0], card.frames[-1]
            ),
            card,
        )
    elif kind == 'smooth_camera' and bpy.context.window_manager.studio_lock:
        tell('camera_locked')
    elif kind == 'smooth_camera' and bpy.context.scene.camera:
        c = bpy.context.scene.camera
        if card.frame is None:
            return _to_work('camera', 'camera')
        if c.parent or c.constraints:
            return tell('camera_locked')
        preview(kind, [c, c.data], fixes.smooth_camera(c, card.frame), card)
    elif kind == 'choose_camera':
        _to_work('camera', 'cameras')
    elif kind == 'compare':
        compare(False)
    else:
        tell('cannot_pose')


def _to_work(tab, tool):
    m = model.now
    m.step, m.page, m.issues = 3, tool, False
    bpy.context.window_manager.m3ds_tab = tab
    if tool == 'clip':
        clip_measure()


# ---------- Clipping, things in the air, people in the wrong place ----------


def _card(*ids):
    m = model.now
    card = m.cards[m.card] if m.cards and 0 <= m.card < len(m.cards) else None
    return card if card and card.id in ids else None


def clip_measure():
    """What the clipping page shows: who is inside what, on which frames, how deep at worst. From the open problem card, or else
    from the person being worked on and the chosen thing"""
    from . import contact_fixes as CF

    m = model.now
    card = _card('penetration', 'penetration_implausible')
    if card:
        root, thing, part = bpy.data.objects.get(card.who or ''), bpy.data.objects.get(card.object or ''), card.part
    else:
        root, _ = who()
        thing, part = chosen(), None
    m.clip = CF.describe(root, thing, part, card.frame if card else None) if root and thing else None
    if m.clip and m.clip['frames']:
        bpy.context.scene.frame_set(m.clip['worst'])


def clip_thing():
    from . import contact_fixes as CF

    m = model.now
    info = getattr(m, 'clip', None)
    thing = bpy.data.objects.get(info['thing']) if info else None
    if thing is None:
        return tell('clip_none')
    if not S.movable(thing):
        return tell('thing_moves')
    group = CF.thing_group(thing)
    roots = [r for p in m.people if (r := bpy.data.objects.get(p.object))]
    preview('clip_thing', group, CF.thing_out(thing, roots), _card('penetration'))


def clip_person(which):
    """which: mover (the person named by the problem), limb (only their hand or foot), other (the other person)"""
    from . import contact_fixes as CF

    m = model.now
    info = getattr(m, 'clip', None)
    if not info:
        return tell('clip_none')
    name = info['other'] if which == 'other' else info['mover']
    root = bpy.data.objects.get(name or '')
    rig = CF.rig_of(root)
    if root is None:
        return tell('clip_none')
    if which == 'other':
        colliders = P.body_meshes(bpy.data.objects[info['mover']])
    else:
        colliders = [o for n in info['colliders'] if (o := bpy.data.objects.get(n))]
    limb = info['limb'] if which == 'limb' else None
    preview('clip_person', [rig or root], CF.person_out(root, rig, colliders, None, limb), _card('penetration'))


def thing_down():
    """Put the thing of the open card, or the chosen thing, on the surface under it"""
    from . import contact_fixes as CF

    card = _card('object_floating')
    o = bpy.data.objects.get(card.object) if card and card.object else chosen()
    if o is None:
        return tell('choose_thing_first')
    if not S.movable(o):
        return tell('thing_moves')
    preview('thing_down', [o], CF.thing_down(o), card)


def goto(f):
    bpy.context.scene.frame_set(f)


def place_at(kind, p):
    """A click on the video picture: the person's feet, or the chosen thing, go to that point of the floor"""
    from . import contact_fixes as CF

    if kind == 'thing':
        o = chosen()
        if o is None:
            return tell('choose_thing_first')
        CF.thing_to(o, p)
        step('Place thing at the video')
        return tell('thing_put')
    root, rig = who()
    if root is None:
        return
    at = CF.feet_at(CF.rig_of(root))
    if at is None:
        return tell('cannot_pose')
    start = None if bpy.context.window_manager.m3ds_place == 'whole' else frame()
    preview('place_person', [rig or root], CF.person_to(root, CF.rig_of(root), p - at, start), _card('alignment_iou'))


NUDGE = 0.1  # metres a press of an arrow moves the person
TURN = 15  # degrees a press of Turn left or Turn right turns the person


def turn_person(way):
    """left, right: the whole person turns where they stand, about the upright line through the hips (one step for Ctrl+Z). The whole
    shot or from this frame on, as for the arrows; only the person changes, never the camera"""
    root, rig = who()
    if root is None or m_busy():
        return
    if not P.is_standard(rig):
        return tell('cannot_turn')
    start = None if bpy.context.window_manager.m3ds_place == 'whole' else frame()
    if guard.conflict(
        bpy.context.scene.frame_start if start is None else start, bpy.context.scene.frame_end, cross=False
    ):
        return tell('protected_motion')
    P.turn_person(rig, math.radians(TURN if way == 'left' else -TURN), start)
    bpy.context.view_layer.update()
    step('Turn person')
    tell('person_turned')


def nudge_person(way):
    """left, right, near, far as seen from the camera: the person moves along the floor at once (one step for Ctrl+Z)"""
    from . import contact_fixes as CF

    root, _ = who()
    if root is None or m_busy():
        return
    rig = CF.rig_of(root)
    c = bpy.context.scene.camera
    side = c.matrix_world.to_3x3().col[0].to_3d() if c else Vector((1, 0, 0))
    ahead = -c.matrix_world.to_3x3().col[2].to_3d() if c else Vector((0, 1, 0))
    side.z = ahead.z = 0
    by = {'left': -side, 'right': side, 'near': -ahead, 'far': ahead}[way].normalized() * NUDGE
    start = None if bpy.context.window_manager.m3ds_place == 'whole' else frame()
    if guard.conflict(
        bpy.context.scene.frame_start if start is None else start, bpy.context.scene.frame_end, cross=False
    ):
        return tell('protected_motion')
    work_ = CF.person_to(root, rig, by, start)(None)
    try:
        while True:
            next(work_)
    except StopIteration:
        pass
    except fixes.Stuck as stuck:
        return tell(str(stuck))
    step('Move person on the floor')
    tell('person_moved')


def m_busy():
    return model.now.preview is not None or model.now.progress is not None


# ---------- Quick check ----------


def quick_check(card=None):
    """card: the problem a fix was just made for, so that before and after can be told"""
    m = model.now
    if not flow.can_change() or not flow.job:
        return
    m.said = None
    if not flow.save():  # the check reads the work file: what is on the screen is saved first, or there is no check
        return
    j, report = flow.job, m.full or m.report
    was = m.cards
    stamp, saved = j.stamp(), m.saved
    if card and m.restore_fix:
        m.restore_fix = m.restore_fix[0], stamp
    size = [flow.facts.get('width'), flow.facts.get('height')]

    def then(raw):
        m.full = report if not (report or {}).get('quick') else m.full
        m.report, m.quick = (
            raw,
            {'before': None, 'after': None, 'saved': saved},
        )  # saved: the time of the save it looked at
        m.cards = cards.cards(raw, m.names())
        m.card, m.step, m.reached, m.open, m.page, m.shown = 0, 3, 4, '', '', False
        m.quick_stamp, m.issues = stamp, True
        m.stats = raw.get('timings', {})
        focus = m.resume_at
        if focus:
            m.card = next((i for i, c in enumerate(m.cards) if list(cards.identity(c)) == focus.get('identity')), 0)
            m.resume_at = None
        flow._update_stale()
        if card:
            same = next((c for c in m.cards if cards.identity(c) == cards.identity(card)), None)
            added = cards.new_findings(was, m.cards)
            m.quick.update(card=card, left=same, before=len(was), after=len(m.cards), added=added)
            from . import desk

            desk.outcome('persists' if same else 'cleared', len(added))
            if same:
                m.card = m.cards.index(same)
        from . import ui

        m.progress = None
        if m.zoomed:
            ui.through_camera(True)
        ui.show_card()
        if m.open_card and m.open_card.frame is not None and not m.practice and not m.stale:
            bpy.ops.m3ds.show()

    def failed(stop):
        if card:
            tell('fix_kept')
        flow.say(stop)

    flow.begin(
        'quick',
        lambda tell_, cancelled: quick.quick_check(flow.bundle, j, report, size, tell_, cancelled),
        then,
        failed,
    )


def full_result():
    """Back from the quick check to the last full one"""
    from . import ui

    model.now.step = 4
    flow.last_result()
    ui.show_card()


# ---------- Looking at every pose before the full check ----------


def look_frames():
    """Every distinct key pose and both boundaries, including adjacent keys."""
    from .people import rig_of

    s = bpy.context.scene
    found = {s.frame_start, s.frame_end}
    for p in model.now.people:
        root = bpy.data.objects.get(p.object)
        rig = rig_of(root)
        if root:
            found.update(P.pose_frames(root))
            found.update(P.pose_frames(rig))
            if not rig or p.kind == 'kept':
                for child in root.children_recursive:
                    found.update(P.pose_frames(child))
    c = s.camera
    for camera in [c] + [marker.camera for marker in s.timeline_markers if marker.camera]:
        if camera:
            found.update(S.camera_frames(camera))
    found.update(guard.cuts())
    return sorted(f for f in found if s.frame_start <= f <= s.frame_end)


# Mesh changes that only move points: the evaluated mesh keeps the original's corners, so they need not be read on every frame
DEFORM_ONLY = {
    'ARMATURE',
    'LATTICE',
    'CURVE',
    'HOOK',
    'SIMPLE_DEFORM',
    'CAST',
    'SMOOTH',
    'LAPLACIANSMOOTH',
    'CORRECTIVE_SMOOTH',
    'DISPLACE',
    'WARP',
    'WAVE',
    'MESH_DEFORM',
    'SURFACE_DEFORM',
    'SHRINKWRAP',
}


def _still(o):
    """Nothing can bend this mesh from frame to frame: no modifier, no shape keys, no parent that deforms it. Only its place moves,
    and that is in its matrix"""
    return (
        not o.modifiers
        and o.data.shape_keys is None
        and o.data.animation_data is None
        and o.parent_type not in ('ARMATURE', 'LATTICE', 'CURVE')
    )


def _sight(meshes=None):
    """What is to be seen on this frame, as a short sign. meshes: {(what, object name): bytes} shared by the frames of one look; a mesh nothing can
    bend is read once there, and the corners of one only bent by deforming modifiers too"""
    h = hashlib.sha1()
    meshes = {} if meshes is None else meshes
    if flow.job:
        h.update(str(flow.facts.get('stamp')).encode())
        h.update(model.now.video_identity.encode())
    depsgraph = None
    for o in sorted(bpy.context.scene.objects, key=lambda o: o.name):
        if o.type in ('MESH', 'CAMERA', 'ARMATURE') and not o.hide_render:
            h.update(o.name.encode())
            h.update((np.array(o.matrix_world).round(3) + 0.0).tobytes())
            if o.type == 'CAMERA':
                h.update(
                    str(
                        (
                            o == bpy.context.scene.camera,
                            o.data.type,
                            o.data.lens,
                            o.data.shift_x,
                            o.data.shift_y,
                            o.data.ortho_scale,
                            o.data.sensor_width,
                            o.data.sensor_height,
                        )
                    ).encode()
                )
            elif o.type == 'MESH':
                still, deform = _still(o), all(x.type in DEFORM_ONLY for x in o.modifiers)
                points, corners = (
                    meshes.get(('co', o.name)) if still else None,
                    meshes.get(('loops', o.name)) if deform else None,
                )
                if points is None or corners is None:
                    depsgraph = depsgraph or bpy.context.evaluated_depsgraph_get()
                    mesh = o.evaluated_get(depsgraph).data
                if points is None:
                    coords = np.empty(len(mesh.vertices) * 3, np.float32)
                    mesh.vertices.foreach_get('co', coords)
                    points = coords.round(5).tobytes()
                    if still:
                        meshes['co', o.name] = points
                if corners is None:
                    indices = np.empty(len(mesh.loops), np.int32)
                    mesh.loops.foreach_get('vertex_index', indices)
                    corners = indices.tobytes()
                    if deform:
                        meshes['loops', o.name] = corners
                h.update(points)
                h.update(corners)
            else:
                for b in o.pose.bones:
                    h.update((np.array(b.matrix).round(3) + 0.0).tobytes())
    return h.hexdigest()[:16]


_warming = None  # (job folder, thread) reading the open shot's video digest


def video_identity():
    """The open shot's video, as a digest read once per file (jobs.Job.video_digest). When warm() is still reading it, wait for that
    rather than read the file a second time"""
    if not flow.job:
        return ''
    if _warming and _warming[0] == flow.job.folder:
        _warming[1].join(30)  # not for ever: a stuck read of the video must not hang the window; then it is read here
    return flow.job.video_digest()


def warm(job):
    """Read the video's digest in a thread when a shot opens, so that Check does not wait for it. Never touches Blender's data"""
    global _warming

    def run():
        with contextlib.suppress(Exception):
            job.video_digest()

    _warming = job.folder, threading.Thread(target=run, daemon=True)
    _warming[1].start()


def compare(check):
    """Show the poses over the video one by one. check: go on to the full check when all were seen; poses already seen are not asked again.
    A task: the video's digest is read beside the window, the poses are looked at a few at a time, with progress and Cancel"""

    def ready(identity):
        model.now.video_identity = identity
        return _compare(check)

    flow.begin('look', lambda tell, cancelled: video_identity(), ready)


def _compare(check):
    m, s = model.now, bpy.context.scene
    here, seen = frame(), (flow.job.state.get('looked') or {}) if flow.job else {}
    todo, signs, meshes = [], {}, {}
    frames, done = look_frames(), False
    try:
        for i, f in enumerate(frames, 1):
            s.frame_set(f)
            signs[f] = _sight(meshes)
            if not check or seen.get(str(f)) != signs[f]:
                todo.append(f)
            flow.tell_progress(i, len(frames), 'look')
            yield
        done = True
    finally:
        if not done:  # cancelled: back on the frame the tasker was on
            s.frame_set(here)
    if not todo:
        s.frame_set(here)
        bpy.app.timers.register(_full_check_later, first_interval=0.05)  # once this task has ended: one task at a time
        return
    m.compare = {'frames': todo, 'signs': signs, 'i': 0, 'check': check}
    m.page, m.said = '', None
    s.frame_set(todo[0])
    _through()
    if bpy.context.window_manager.m3ds_video < 30:
        bpy.context.window_manager.m3ds_video = 50


def _full_check_later():
    flow.full_check()
    return None


def compare_next(confirmed=True):
    """This pose matches"""
    m, s = model.now, bpy.context.scene
    c = m.compare
    if not c or c['i'] >= len(c['frames']):
        return
    f = c['frames'][c['i']]
    if flow.job:
        seen = {k: v for k, v in (flow.job.state.get('looked') or {}).items() if k.isdigit() and int(k) in c['signs']}
        if confirmed:
            seen[str(f)] = c['signs'][f]
        else:
            seen.pop(str(f), None)
        flow.job.save_state(looked=seen)
    c['i'] += 1
    if c['i'] < len(c['frames']):
        s.frame_set(c['frames'][c['i']])
        return
    m.compare = None
    looking('over')
    if c['check']:
        flow.full_check()
    else:
        tell('all_seen')


def compare_back():
    m = model.now
    if m.compare and m.compare['i']:
        m.compare['i'] -= 1
        bpy.context.scene.frame_set(m.compare['frames'][m.compare['i']])


def compare_fix():
    """This one does not match: to Work, on this frame"""
    from .desk import add_note

    if not model.now.compare:
        return
    add_note(bpy.context.window_manager.studio_note, 'adjust')
    bpy.context.window_manager.studio_note = ''
    model.now.compare = None
    looking('over')
    _to_work('people', '')


def looking(how):
    """over: the video over the model; beside: next to it; lines: only the lines of the model on the video"""
    m = model.now
    m.looking = how
    area = look.areas().get('view')
    camera = bpy.context.scene.camera
    if not area or not camera:
        return
    space = area.spaces.active
    space.shading.type = 'WIREFRAME' if how == 'lines' else 'SOLID'
    space.shading.show_xray_wireframe = False
    space.shading.xray_alpha_wireframe = 1
    _bright_lines(how == 'lines')
    for b in camera.data.background_images:
        b.offset = (1.0, 0) if how == 'beside' else (0, 0)
        b.alpha = 1 if how in ('beside', 'lines') else bpy.context.window_manager.m3ds_video / 100
        b.display_depth = 'BACK' if how == 'lines' else 'FRONT'
    from . import ui

    ui.through_camera(True)
    if how == 'beside':
        _left_half(area, space.region_3d)


_wire = None


def _bright_lines(on):
    """Lines of the model that stand out on any video; Blender's own colour again afterwards (look.restore_look also puts it back when
    Studio closes in the lines view). The theme is not saved"""
    global _wire
    theme = bpy.context.preferences.themes[0].view_3d
    if on and _wire is None:
        _wire = tuple(theme.wire)
        look.change(theme, 'wire', (0.2, 0.95, 1))
    elif not on and _wire is not None:
        theme.wire, _wire = _wire, None


def _left_half(area, view):
    """The camera's picture fills the left half of the view, so that the video has the right half"""
    from .picture import camera_frame

    region = next(r for r in area.regions if r.type == 'WINDOW')

    def frame_at(offset):
        view.view_camera_offset = (offset, 0)
        view.update()
        (x0, _), (x1, _) = camera_frame(region, view)
        return (x0 + x1) / 2, x1 - x0

    view.update()
    if camera_frame(region, view) is None:
        return
    _, wide = frame_at(0)
    seen = math.sqrt(2) + view.view_camera_zoom / 50  # Blender's own measure: the picture grows with the square of it
    view.view_camera_zoom = (seen * math.sqrt(min(1, 0.48 * region.width / wide)) - math.sqrt(2)) * 50
    a, b = frame_at(0)[0], frame_at(0.1)[0]
    if abs(b - a) > 1e-6:
        frame_at((0.255 * region.width - a) / (b - a) * 0.1)


# ---------- Earlier versions ----------


def go_back(name):
    """name: the file name of the version, as the button showed it (the list may have changed since it was drawn)"""
    m = model.now
    found = versions.all_of(flow.job) if flow.job else []
    version = next((v for v in found if v.name == name), None)
    if version is None or flow.working():
        return tell('version_gone') if version is None else None
    # bring_back stages the chosen version before rotating the history.
    if not flow.save(snapshot=False):
        return
    try:
        versions.bring_back(flow.job, version)
    except OSError as exc:
        return flow.say(
            Stop(
                '没有换成以前的版本。你的工作没有变。',
                'The earlier version could not be opened. Your work is unchanged.',
                str(exc),
            )
        )
    if not flow.reopen():
        return
    m.page = ''
    tell('went_back', time=versions.when(version).strftime('%m-%d %H:%M'))


# ---------- From the Advanced view ----------


def look_outside():
    """Say what came in that the packer cannot rebuild. True when there is nothing"""
    if not flow.job:
        return True
    bad = S.outside(flow.bundle)
    if bad:
        flow.say(
            Stop(
                '场景里有不能打包的内容。请在“高级”里删掉或换成普通模型。',
                'The scene holds things that cannot be packed. Remove them in Advanced, or use plain models instead.',
                '\n'.join(bad[:12]),
            )
        )
    return not bad
