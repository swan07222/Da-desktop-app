"""flow.py's step 2, Prepare: a shot opened, fitted to its video, its people found and named."""

from __future__ import annotations

import contextlib
import datetime
from fractions import Fraction
import shutil
import time
from . import storage

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

from . import checks, colours, model, people, setup_scene, texts
from .packcheck import Cancelled, Stop, Tools, new_folder, remove_folder
from . import flow


# ---------- 2 Prepare ----------


@contextlib.contextmanager
def _tools(cancelled):
    """The programs of the folder, with a place of their own for what they leave"""
    flow.bundle.temp.mkdir(parents=True, exist_ok=True)
    temp = new_folder(flow.bundle.temp)
    lock = (temp / 'running').open('w')
    try:
        yield (
            Tools(
                skills=flow.bundle.skills,
                python=str(flow.bundle.python),
                blender=str(flow.bundle.blender),
                ffmpeg=str(flow.bundle.ffmpeg),
                ffprobe=str(flow.bundle.ffprobe),
                env=flow.bundle.env(temp),
                cancelled=cancelled,
            ),
            temp,
        )
    finally:
        lock.close()
        remove_folder(temp)


def video_facts(j, cancelled):
    """Size, speed and number of frames of the original; counted once"""
    info = j.video.stat()
    stamp = [info.st_size, info.st_mtime_ns]
    known = j.state.get('video') or {}
    if known.get('stamp') != stamp:
        with _tools(cancelled) as (tools, temp):
            found = setup_scene.probe_video(tools, j.video, temp / 'video.log')
        known = {**found, 'rate': str(found['rate']), 'stamp': stamp}
        j.save_state(video=known)
    return {**known, 'rate': Fraction(known['rate'])}


def _open(find_job):
    """Leave the open shot, its work kept, and open another"""
    if not flow.before_switch():
        return
    flow._lease.release()
    flow.job, model.now.trouble = None, None
    model.now.peek = ''
    model.now.reset_shot()  # nothing of the last shot stays on screen while the next one opens

    def todo(tell, cancelled):
        tell('files')
        j = find_job()
        if j.problem:
            raise j.problem
        flow._lease.acquire(j)
        flow._take_mark_request(
            j
        )  # the desktop app may have asked to mark the ZIP as uploaded while no Studio held the shot
        if not j.blend.exists():
            checks.check_series(
                flow.bundle, j.start
            )  # before it is copied, so that a corrected starter file can still take its place
        checks.check_series(flow.bundle, j.open_copy())
        keep_before_preparation(j)
        tell('video')
        return j, video_facts(j, cancelled)

    flow._begin('open', todo, _prepare, _not_opened)


def keep_before_preparation(j):
    """The work file as it came, before Studio prepares its people (desk: "the original"): copied whole, beside the window"""
    before = j.work_dir / 'before-preparation.blend'
    if j.state.get('people') is not None or before.exists():
        return
    part = before.with_suffix('.part')
    try:
        shutil.copyfile(j.blend, part)
        if part.stat().st_size != j.blend.stat().st_size:
            raise OSError(f'{part.name}: copied {part.stat().st_size} of {j.blend.stat().st_size} bytes')
        part.replace(before)
    except OSError as exc:
        with contextlib.suppress(OSError):
            part.unlink()
        raise Stop(
            '没有复制成功。请检查磁盘空间。', 'The work file could not be copied. Check the free disk space.', str(exc)
        ) from None


def _not_opened(stop):
    flow._lease.release()
    flow.job = None
    model.now.step, model.now.reached = 1, 1
    _load(None)
    flow.refresh()
    flow.say(stop)


def _load(path):
    """Open a work file, or an empty scene"""
    flow._opening = True
    try:
        if path:
            bpy.ops.wm.open_mainfile(filepath=str(path), load_ui=False, use_scripts=False)
        else:
            bpy.ops.wm.read_homefile(use_empty=True, load_ui=False)
    except RuntimeError as exc:
        raise Stop(
            '这个工程打不开。请向分发人员重新要一份。',
            'This work file cannot be opened. Ask your coordinator for a new copy.',
            str(exc),
        ) from None
    finally:
        flow._opening = False


def fit(scene, video):
    """Size, speed and length of the video, set in the scene. True when something changed. Frames and poses stay where they are"""
    r, changed = scene.render, False
    want = {'resolution_x': video['width'], 'resolution_y': video['height'], 'resolution_percentage': 100}
    speed = setup_scene.blender_speed(video['rate'])
    if speed:
        want.update(fps=speed[0], fps_base=speed[1])
    for k, v in want.items():
        if getattr(r, k) != v:
            setattr(r, k, v)
            changed = True
    end = scene.frame_start + max(1, video['frames']) - 1  # a video of 0 frames still gives a shot of one
    if scene.frame_end != end:
        scene.frame_end, changed = end, True
    cameras = [o for o in scene.objects if o.type == 'CAMERA']
    if scene.camera is None and len(cameras) == 1:
        scene.camera, changed = cameras[0], True
    return changed


def floor_below(scene, objects):
    """Is there a surface under the middle of these objects"""
    depsgraph = bpy.context.evaluated_depsgraph_get()
    names = {o.name for o in objects}
    corners = [o.matrix_world @ Vector(c) for o in objects if o.type == 'MESH' for c in o.bound_box]
    if not corners:
        return True
    at = sum(corners, Vector()) / len(corners)
    for _ in range(60):
        hit, at, _, _, o, _ = scene.ray_cast(depsgraph, at, Vector((0, 0, -1)))
        if not hit or o.name not in names:
            return hit
        at = at - Vector((0, 0, 0.001))
    return True


def _prepare(result):
    """Generator, run by _tick: the work file opened, fitted to the video, its people made easy to pose, saved"""
    j, video = result
    task = flow._task
    task.tell('people')
    yield
    _load(j.blend)
    scene, m = bpy.context.scene, model.now
    had = scene.frame_end - scene.frame_start + 1
    changed = fit(scene, video)
    if had != video['frames'] and 'length' not in j.state:
        j.save_state(length=[had, video['frames']])  # the movement may not fit the video: the tasker is told
    known = j.state.get('people')
    if known is None or any(p['object'] not in bpy.data.objects for p in known):
        work = people.prepare_people(people.scenedoc(flow.bundle), scene)
        while True:
            if task.stop.is_set():
                raise Cancelled()
            try:
                done, total = next(work)
            except StopIteration as end:
                known = end.value
                break
            task.tell('people', done, total)
            yield
        changed = changed or any(p['object'] != p['from'] for p in known)
    elif any(p.get('kind') == 'kept' and not p.get('retained') for p in known):
        # a person an earlier version kept as it was could not be posed; Studio never changed it, so it is rebuilt now, under its own name.
        # Only those: everyone else stays as they are, and people the tasker chose to keep as they were (desk "retain") too
        rebuild = {p['object'] for p in known if p.get('kind') == 'kept' and not p.get('retained')}
        work = people.prepare_people(people.scenedoc(flow.bundle), scene, only=rebuild)
        while True:
            if task.stop.is_set():
                raise Cancelled()
            try:
                done, total = next(work)
            except StopIteration as end:
                # by the name each had before (its 'from' here): a rebuilt person may have a new name
                again = {p['from']: p for p in end.value}
                break
            task.tell('people', done, total)
            yield
        mended = []
        for p in known:
            new = again.get(p['object'])
            if p.get('kind') == 'kept' and new and new['kind'] == 'rebuilt':
                mended.append({**new, 'from': p['from']})
                changed = True
            else:
                mended.append(p)
        known = mended
    scene.frame_set(scene.frame_start)
    if changed:
        try:
            if 'FINISHED' not in bpy.ops.wm.save_mainfile(filepath=str(j.blend)):
                raise RuntimeError('Save cancelled')
        except RuntimeError as exc:
            raise Stop(
                '没有保存成功。请检查磁盘空间。', 'The work could not be saved. Check the free disk space.', str(exc)
            ) from None
        _load(j.blend)  # Ctrl+Z must not go back to before Prepare
    j.save_state(people=known)
    flow.job, flow.facts = j, video
    m.practice = j.package == flow.PRACTICE and j.folder.is_relative_to(flow.bundle.settings)
    _opened(known, fresh=True)
    if not m.practice:
        m.resume = j.package
        flow.keep(last_shot=j.package)


def _default_names(m, scene):
    """A person nobody has named yet gets the colour of their character ("red person"), so that nobody is asked. Without a colour
    (or with two the same) the name is "person 1", "person 2". The practice is left alone: it teaches the naming"""
    todo = [p for p in m.people if not p.name]
    if not todo or m.practice:
        return ''
    try:
        found = {f.name: f for f in people.find(people.scenedoc(flow.bundle), scene)}
    except Exception:
        found = {}
    words = []
    for p in todo:
        try:
            colour = colours.dominant(found[p.object].objects) if p.object in found else None
            words.append(colours.name_of(colour) if colour else None)
        except (AttributeError, KeyError, ReferenceError, RuntimeError, TypeError, ValueError):
            words.append(None)  # one unsupported material leaves the other matches usable
    taken = {p.name.casefold() for p in m.people if p.name}
    # Keep reliable colour matches even if just one person's colour is missing.
    # Ambiguous colours still require the artist to confirm identification.
    numbered = False
    for p, word in zip(todo, words):
        name = colours.unique([word])[0] if word and words.count(word) == 1 else ''
        if not name or name.casefold() in taken:
            numbered = True
            name = texts.t('person_default', n=m.people.index(p) + 1)
            while name.casefold() in taken:
                name += ' (2)'
        taken.add(name.casefold())
        p.name = name
    flow._names_at = time.monotonic()
    return 'numbers' if numbered else 'colours'


def _opened(known, fresh=False):
    """Fill the Prepare screen from the open file"""
    m, scene = model.now, bpy.context.scene
    m.reset_shot()
    links = flow.job.state.get('links') or {}
    m.people = [model.Person(p['object'], str(links.get(p['object'], '')), p['kind']) for p in known]
    m.known = {p.object: p for p in m.people}
    named = _default_names(m, scene)
    m.page, m.thing, m.said, m.preview, m.compare, m.lines, m.copied = '', '', None, None, None, None, None
    kept = any(p.kind == 'kept' for p in m.people)
    floor = all(floor_below(scene, p.objects) for p in people.find(people.scenedoc(flow.bundle), scene))
    m.length = flow.job.state.get('length')
    m.ready = {
        'size_speed': 'warn' if m.length else 'good',
        'original': 'good',
        'camera_there': 'good' if scene.camera else 'bad',
        'floor_there': 'good' if floor else 'bad',
        'people_there': 'bad' if not known else 'warn' if kept else 'good',
    }
    m.lacks = [
        key
        for key, lacking in (
            ('other_length', m.length),
            ('no_camera', not scene.camera),
            ('no_floor', not floor),
            ('no_people', not known),
            ('kept', kept),
        )
        if lacking
    ]
    m.step, m.reached, m.open, m.trouble, m.unsaved = 2, 4 if m.all_named() else 2, '', None, False
    flow._saved_at = time.monotonic()
    flow.tell_now()
    m.saved = datetime.datetime.fromtimestamp(flow.job.blend.stat().st_mtime).strftime('%H:%M')
    flow.last_result()
    from . import desk, work

    work.opened()
    desk.opened(known)
    work.warm(flow.job)  # the video's digest, read beside the window for the pose comparison
    flow.show_video()
    ask(next((i for i, p in enumerate(m.people) if not p.name), 0))
    flow.refresh()
    bpy.app.timers.register(flow._look_through, first_interval=0.2)
    # only when the shot is first opened (not back from the original, or after keeping people as they were), and never on
    # "person 1" names nobody confirmed: those are for the tasker to check on Identify
    if fresh and named != 'numbers':
        _skip_identify(m)


def _skip_identify(m):
    """The shot opens on its problems, as "Save and find problems" would: every person has a name already (the colour of the
    character, see _default_names) and nothing stops the work (no people, camera or floor, or a person the tool cannot read).
    Otherwise Identify stays, with what is wrong. The practice keeps its own steps."""
    if m.practice or m.peek or flow._landing is not None or not m.people or not m.all_named():
        return
    if {'no_people', 'no_camera', 'no_floor', 'kept'} & set(m.lacks) or m.unknown_people:
        return
    flow._landing = {
        'package': flow.job.package,
        'card': None,
        'frame': None,
        'since': time.monotonic(),
        'began': False,
    }
    flow._land_soon()


def ask(i):
    """Put the question about this person"""
    from . import ui

    m = model.now
    m.asked = i if i < len(m.people) else 0
    bpy.context.window_manager.m3ds_who = m.people[m.asked].name if m.people else ''
    ui.mark_person(m.step == 2)
    if m.step == 2 and m.people:
        person = m.people[m.asked]
        if person.frame is None:
            person.frame = seen_best(bpy.data.objects.get(person.object))
        bpy.context.scene.frame_set(person.frame)


_seen = {}  # seen_best's answers: (shot, its work file, person, omit, frames) -> frame


def seen_best(root, omit=None):
    """The frame, of a dozen looked at, where most of the person is in the picture. Each answer is kept while the work file is
    the same: a dozen frames per person is slow on a heavy scene"""
    scene = bpy.context.scene
    try:
        key = (
            (
                str(flow.job.folder),
                flow.job.blend.stat().st_mtime_ns,
                root.name,
                omit,
                scene.frame_start,
                scene.frame_end,
            )
            if flow.job and root
            else None
        )
    except OSError:
        key = None
    if key is not None and key in _seen:
        return _seen[key]
    found = _seen_best(root, omit)
    if key is not None:
        if len(_seen) > 200:
            _seen.clear()
        _seen[key] = found
    return found


def _seen_best(root, omit=None):
    scene = bpy.context.scene
    start, end = scene.frame_start, scene.frame_end
    best = (0, start)
    meshes = (
        [o for o in (root, *root.children_recursive) if o.type == 'MESH' and not o.hide_render][:20]
        if root and scene.camera
        else []
    )
    for k in range(12) if meshes else ():
        frame = start + round((end - start) * k / 11)
        if omit is not None and abs(frame - omit) < max(1, (end - start) / 10):
            continue
        scene.frame_set(frame)
        depsgraph = bpy.context.evaluated_depsgraph_get()
        spots = [
            world_to_camera_view(scene, scene.camera, e.matrix_world @ Vector(c))
            for e in (o.evaluated_get(depsgraph) for o in meshes)
            for c in e.bound_box
        ]
        share = sum(0 < p.x < 1 and 0 < p.y < 1 and p.z > 0 for p in spots) / len(spots)
        if share > best[0] + 0.05:
            best = (share, frame)
    return best[1]


def name_typed(text):
    m = model.now
    if m.asked < len(m.people) and m.people[m.asked].name != text:
        m.people[m.asked].name = text
        flow._names_at = time.monotonic()
        m.reached = max(m.reached, 3) if m.all_named() else 2


def keep_names():
    if flow.job and flow._names_at:
        try:
            flow.job.save_state(links=model.now.names())
            if not model.now.practice:
                storage.reconcile(flow.bundle, flow.job)
            flow._names_at = 0.0
        except OSError as exc:
            model.now.unsaved = True
            flow.say(
                Stop(
                    '人物名称没有保存，请检查磁盘空间后重试。',
                    'Names were not saved. Check disk space and retry.',
                    str(exc),
                )
            )
            return False
    return True
