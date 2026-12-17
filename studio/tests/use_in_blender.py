"""Run inside Blender by use.py: goes through the tool as a tasker does, by its own buttons, and takes a picture at every stop"""
import os
from pathlib import Path
import shutil
import time
import traceback

import bpy
from mathutils import Vector

from model3d_studio import flow, look, model, picture as pic, scene_tools as S, texts, ui, work

out, shot, stop_at = Path(os.environ['USE_OUT']), os.environ['USE_SHOT'], os.environ.get('USE_STOP', '')
began = time.monotonic()
slowest = 0


def say(*what):
    print('USE', f'{time.monotonic() - began:.1f}', *what, flush=True)


def expect(name, ok, *more):
    say('ok  ' if ok else 'FAIL', name, *more)


def picture(name):
    with bpy.context.temp_override(window=bpy.context.window_manager.windows[0]):
        bpy.ops.screen.screenshot(filepath=str(out / f'{name}.png'))


def press(operator, **options):
    module, name = operator.split('.')
    getattr(getattr(bpy.ops, module), name)(**options)


def ready():
    while model.now.progress is not None or look.building():
        yield .1


def new_pc(m):
    """A new PC: after the start-up test the practice opens by itself, with the guide; Skip leads to the list"""
    for _ in range(450):
        if m.practice and m.step >= 2 and m.progress is None and not look.building():
            break
        yield .2
    expect('the practice opened by itself', m.practice and m.step >= 2, m.practice, m.step, m.unfit)
    if texts.language != os.environ['USE_LANG']:
        press('m3ds.language', code=os.environ['USE_LANG'])
    expect('the guide shows', ui.coach_target() == 'name' and texts.t('coach_name') in ui.now_text(), ui.coach_step(), ui.coach_target())
    expect('it is not offered again', flow.settings().get('practised') is True)
    yield .6
    picture('0-first-practice')
    press('m3ds.do', what='end_practice')
    yield .6
    expect('Skip leads to the shots', m.step == 1 and not ui.coach_step(), m.step)
    picture('0-skipped')
    say('done')


def story():
    wm = bpy.context.window_manager
    yield 1
    picture('1-starting')
    yield from ready()
    m = model.now
    if stop_at == 'first':
        yield from new_pc(m)
        return
    if texts.language != os.environ.get('USE_LANG', 'en'):
        press('m3ds.language', code=os.environ.get('USE_LANG', 'en'))
    expect('start-up test', not m.unfit, m.unfit)
    flow.keep(coached=False)            # the practice guide shows, as on a new PC
    expect('what to do now on Choose', bool(ui.now_text()), ui.now_text())
    expect('progress of the shots', bool(m.shots))
    expect('shots listed', bool(m.shots), [(s.name, s.status) for s in m.shots])
    yield .6
    picture('1-choose')
    # finished ZIPs to upload by hand: copy one, mark it uploaded, take that back (Show file opens Explorer: not pressed here)
    made = None
    if not m.uploads:       # no shot has passed: for this test only, the practice shot looks passed, with a stand-in ZIP
        from model3d_studio import jobs as J
        job = next(s.job for s in m.shots if s.job and s.name.startswith('ppractice'))
        made = (job, dict(job.state), flow.bundle.finished / f'{job.package}.zip')
        made[2].parent.mkdir(exist_ok=True)
        made[2].write_bytes(b'stand-in for the test')
        job.save_state(last={'outcome': 'passed', 'stamp': job.stamp(), 'zip': made[2].name,
                             'zip_sha256': J.sha256(made[2]), 'zip_bytes': made[2].stat().st_size})
        flow.refresh()
        yield .4
        picture('1-to-upload')
    say('to upload', [u['zip'].name for u in m.uploads])
    if m.uploads:
        first = m.uploads[0]
        # a folder stands in for the USB stick: the test PC may have none, and a real one must not be written to
        import tempfile
        from model3d_studio import upload as U
        stick = Path(tempfile.mkdtemp(prefix='usb '))
        m.drives = [{'root': str(stick) + '\\', 'name': 'E: USB'}]
        yield .4
        picture('1-to-hand-in')
        press('m3ds.hand_in', root=str(stick) + '\\', package='')
        expect('the ZIP is on the stick, checked', (stick / U.HAND_IN / first['zip'].name).read_bytes() == first['zip'].read_bytes())
        expect('handed in leaves the list', all(u['package'] != first['package'] for u in m.uploads) and m.handed, m.handed)
        yield .4
        picture('1-handed-in')
        import shutil
        shutil.rmtree(stick, ignore_errors=True)
        m.handed = ''
        press('m3ds.upload', what='undo', package=first['package'])
        press('m3ds.upload', what='done', package=first['package'])
        expect('copied by hand leaves the list', all(u['package'] != first['package'] for u in m.uploads))
        press('m3ds.shot', n=next(i for i, s in enumerate(m.shots) if s.name == first['package']))
        yield .4
        picture('1-uploaded')
        press('m3ds.upload', what='undo', package=first['package'])
        expect('Not uploaded puts it back', any(u['package'] == first['package'] for u in m.uploads))
    if made:
        J.write_json(made[0].state_file, made[1])
        made[2].unlink()
        flow.refresh()
        expect('test state put back', not m.uploads and made[0].status != 'ready')
    if stop_at == 'choose':
        return
    if shot == 'practice':
        press('m3ds.do', what='practise')
    else:
        press('m3ds.shot', n=next(i for i, s in enumerate(m.shots) if s.name == shot))
        press('m3ds.do', what='open')
    yield .1 if stop_at == 'cancel-open' else .4
    picture('2-opening')
    if stop_at == 'cancel-open':
        say('still opening', m.progress)
        press('m3ds.do', what='cancel')
        yield from ready()
        yield .5
        expect('cancelled opening goes back to the list', m.step == 1 and flow.job is None)
        picture('cancelled')
        return
    yield from ready()
    yield .8
    expect('shot open', m.step == 2 and flow.job is not None, m.trouble, m.lacks)
    if flow.job is None:
        return
    s = bpy.context.scene
    say('scene', s.frame_start, s.frame_end, s.render.resolution_x, s.render.resolution_y, s.render.fps, s.render.fps_base, 'video', flow.facts)
    say('people', [(p.object, p.kind, p.name) for p in m.people], 'ready', m.ready)
    expect('nothing undone before Prepare', all(p.object in bpy.data.objects for p in m.people))
    expect('through the camera', look.areas()['view'].spaces.active.region_3d.view_perspective == 'CAMERA')
    picture('2-prepare')
    for i, p in enumerate(m.people):
        press('m3ds.ask', n=i)
        wm.m3ds_who = f'Person {i + 1}'
        yield .5
        picture(f'2-named-{i + 1}')
    yield 1.5
    expect('names kept with the job', (flow.job.state.get('links') or {}) == m.names(), m.names())
    # the main button of Prepare finds what is left to fix first (a quick check, or the last full one when it still holds)
    press('m3ds.do', what='begin_work')
    yield from ready()
    yield .6
    expect('problems shown first', m.showing_cards and (m.quick is not None or m.result is not None) and m.trouble is None, m.step, m.trouble, [(c.level, c.id) for c in m.cards])
    say('found first', [(c.level, c.id, c.who) for c in m.cards])
    picture('3-found-first')
    if m.practice:
        expect('guide points at Show me', ui.coach_target() == 'show_me', ui.coach_target(), ui.now_text())
    say('now', ui.now_text())
    if m.to_fix:
        press('m3ds.show')
        yield .5
        expect('Show me zooms and flashes', m.zoomed and m.flash is not None, m.zoomed, m.flash)
        from bpy_extras.view3d_utils import location_3d_to_region_2d
        area = look.areas()['view']
        region = next(r for r in area.regions if r.type == 'WINDOW')
        at = location_3d_to_region_2d(region, area.spaces.active.region_3d, m.flash[0])
        expect('the problem is in the middle of the view', at is not None and abs(at.x - region.width / 2) < region.width * .15 and abs(at.y - region.height / 2) < region.height * .15,
               at, region.width, region.height, tuple(area.spaces.active.region_3d.view_camera_offset), area.spaces.active.region_3d.view_camera_zoom)
        picture('3-show-me')
        yield 1.8
        expect('flash is over', m.flash is None)
        if m.practice:
            expect('guide points at the fix', ui.coach_target().startswith('fix_'), ui.coach_target())
        picture('3-show-me-after')
        press('m3ds.whole')
        expect('whole picture again', not m.zoomed)
    press('m3ds.step', n=3)
    expect('fewer tools at first', not wm.m3ds_all_tools)
    if m.to_fix:
        if m.quick:
            press('m3ds.do', what='issues')
            expect('Fix links back to the problems', m.step == 3 and m.showing_cards)
            press('m3ds.step', n=3)
            expect('manual tools reopen', not m.showing_cards)
    s.frame_set((s.frame_start + s.frame_end) // 2)
    yield .6
    picture('3-work')
    # the camera seen from outside, and the video beside the camera view
    wm.m3ds_view = 'free'
    yield .6
    picture('3-free-camera')
    wm.m3ds_view = 'camera'
    wm.m3ds_side = True
    yield .3
    yield from ready()
    yield .8
    areas = look.areas()
    video = areas.get('video')
    expect('video beside the camera', video is not None and video.spaces.active.image is not None and areas['view'].spaces.active.region_3d.view_perspective == 'CAMERA',
           sorted(areas), video and video.spaces.active.image)
    if video:
        expect('same frame on both sides', video.spaces.active.image_user.frame_start == s.frame_start and video.spaces.active.image_user.use_auto_refresh)
    picture('3-side-by-side')
    s.frame_set(s.frame_end - 5)
    yield .6
    picture('3-side-by-side-later')
    flow.save()
    yield .3
    expect('video still beside after saving', look.areas().get('video') and look.areas()['video'].spaces.active.image is not None)
    wm.m3ds_side = False
    yield .3
    yield from ready()
    yield .5
    expect('back to one view', 'video' not in look.areas())
    # a change by hand, saved by Ctrl+S; the original video must not end up in the file
    root = bpy.data.objects.get(m.people[0].object) if m.people else None
    before = flow.job.stamp()
    if root:
        with bpy.context.temp_override(window=wm.windows[0]):
            bpy.ops.ed.undo_push(message='Test')
        flow.save()
        expect('saved', flow.job.stamp() != before, m.saved)
        expect('video back after saving', any(i.name.startswith(flow.VIDEO) for i in bpy.data.images))
        copy = shutil.copyfile(flow.job.blend, out / 'copy.blend')     # Blender does not read from the open file
        with bpy.data.libraries.load(str(copy)) as (held, _):
            expect('video not in the file', not any(n.startswith(flow.VIDEO) for n in held.images), held.images)
    if stop_at == 'work':
        for tab, drawer in [('people','precision'),('people','contact'),('people','time'),('camera','framing'),('room','surface')]:
            wm.m3ds_tab = tab
            press('m3ds.desk', action='drawer', arg=drawer)
            yield .55
            picture('tools-' + drawer)
            if drawer == 'precision':
                wm.m3ds_ghosts = True
                yield 1.1
                expect('neighboring limb sampled', bool(getattr(m, 'neighbors', None)) and any(m.neighbors[1]))
                picture('tools-neighbors')
                wm.m3ds_ghosts = False
            if drawer == 'time':
                press('m3ds.desk', action='zoom', arg='issue')
                yield .5
                press('m3ds.desk', action='zoom', arg='all')
            if drawer == 'framing':
                press('m3ds.desk', action='wipe')
                yield .7
                expect('frame wipe draws', m.wipe and m.wipe_image, m.trouble)
                picture('tools-wipe')
                press('m3ds.desk', action='wipe')
            if drawer == 'contact':
                press('m3ds.desk', action='measure')
                expect('both feet measured', set(m.measure) == set('LR'), m.trouble)
        wm.m3ds_tab = 'people'
        m.drawer = ''
        if m.practice:
            press('m3ds.work', what='quick_check', arg='')
            yield from ready()
            press('m3ds.show')
            press('m3ds.work', what='fix', arg='feet_on_floor')
            yield from ready()
            expect('a preview is open', m.preview is not None)
            yield .5
            picture('3-guided-preview')
            press('m3ds.do', what='end_practice')
            expect('Skip discards the preview and exits practice', m.step == 1 and m.preview is None and not ui.coach_step())
        return
    if stop_at == 'edit':
        yield from edit(wm, s, m)
    press('m3ds.do', what='check')
    yield .6
    expect('asked to compare first', m.compare is not None, m.compare and m.compare['frames'], m.trouble)
    picture('4-compare')
    while m.compare:
        press('m3ds.work', what='compare_next', arg='')
        yield .2
    yield 4
    picture('4-checking')
    if stop_at == 'cancel-check':
        press('m3ds.do', what='cancel')
        yield .3
        at = time.monotonic()
        yield from ready()
        yield .6
        expect('cancelled check', m.cancelled, f'{time.monotonic() - at:.1f} s')
        expect('nothing left in tmp', not any(p.name[0].isdigit() for p in flow.bundle.temp.iterdir()), [p.name for p in flow.bundle.temp.iterdir()])
        picture('4-cancelled')
        return
    while m.progress is not None and m.progress['stage'] != 'render':
        yield .5
    yield 3
    picture('4-rendering')
    yield from ready()
    yield .8
    say('outcome', (m.result or {}).get('outcome'), (m.result or {}).get('en'), 'score', (m.result or {}).get('score'), 'left out', (m.result or {}).get('left_out'))
    for c in m.cards:
        say('card', c.level, c.id, c.who, c.frame, c.text[1])
    say('frame', s.frame_current, 'outlined', [o.name for o in bpy.context.selected_objects][:12], 'changed', flow.changed(), 'status', [(x.name, x.status) for x in m.shots])
    picture('4-result')
    for i in range(1, min(4, len(m.cards))):
        press('m3ds.card', n=i, open='')
        yield .4
        picture(f'4-card-{i + 1}')


def edit(wm, s, m):
    """One of everything that Work adds, so that the packer must rebuild it"""
    root, rig = pic.person()
    floor = root.matrix_world.translation.copy()
    bpy.context.view_layer.update()
    work.add_person(floor + Vector((1.2, -.8, 0)))
    yield .5
    say('people now', [p.object for p in m.people], m.said)
    wm.m3ds_who = 'The new person'
    yield .5
    press('m3ds.step', n=3)
    press('m3ds.work', what='ready_pose', arg='reach')
    for kind in ('table', 'stairs', 'car', 'tree'):
        S.make(kind, at=(floor.x + 2, floor.y + {'table': 1, 'stairs': 3, 'car': 6, 'tree': 9}[kind], floor.z))
    press('m3ds.work', what='make_room', arg='')
    press('m3ds.work', what='quick_check', arg='')
    yield from ready()
    yield .6
    say('quick', [(c.level, c.id, c.who, c.text[1]) for c in m.cards], m.trouble)
    picture('3-edited')


_story, _last = story(), time.monotonic()


def go():
    global _last, slowest
    try:
        wait = next(_story)
        ui.redraw()
        return wait
    except StopIteration:
        say('done')
    except Exception:
        traceback.print_exc()
    bpy.ops.wm.quit_blender()


bpy.app.timers.register(go, first_interval=1, persistent=True)
