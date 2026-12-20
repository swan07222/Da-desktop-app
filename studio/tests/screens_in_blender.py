"""Run inside Blender by screens.py"""

import os
import traceback

import bpy

from model3d_studio import look, model, sample, texts, ui

out, only = os.environ['SCREENS_OUT'], os.environ['SCREENS_ONLY']
look.EXTRA = float(os.environ['SCREENS_SCALE'])


def shot(name):
    if name and only in name:
        with bpy.context.temp_override(window=bpy.context.window_manager.windows[0]):
            bpy.ops.screen.screenshot(filepath=os.path.join(out, name + '.png'))


def screens():
    wm = bpy.context.window_manager
    m = model.now
    for lang in ('en', 'zh'):
        if texts.language != lang:
            bpy.ops.m3ds.language(code=lang)
        m.step, m.reached, m.card, m.open, m.progress = 1, 1, 0, '', None
        wm.m3ds_who, wm.m3ds_video, wm.m3ds_tab = '', 40, 'people'
        bpy.context.scene.frame_set(1)
        ui.through_camera(True)
        ui.redraw()
        yield f'{lang}-1-choose'
        # Help: the page, a help file made from it, an update waiting, after installing
        from model3d_studio import flow

        bpy.ops.m3ds.do(what='help')
        yield f'{lang}-6-help'
        if lang == 'en':  # the biggest text size, then back
            bpy.ops.m3ds.size(n=150)
            yield 'en-6-help-150'
            bpy.ops.m3ds.size(n=100)
        bpy.ops.m3ds.do(what='help_file')
        for _ in range(40):
            if m.helped:
                break
            yield ''
        yield f'{lang}-6-help-made'
        m.updates, m.previous, m.helped = (
            [{'name': 'studio-update-0.5.1.zip', 'version': '0.5.1', 'text': None, 'new': True}],
            '0.4.0',
            '',
        )
        yield f'{lang}-6-update'
        m.restart = '0.5.1'
        yield f'{lang}-6-restart'
        m.restart, m.updates, m.previous = '', [], ''
        flow.close_help()
        bpy.ops.m3ds.step(n=2)
        yield f'{lang}-2-question'
        wm.m3ds_who = 'Man in the red coat' if lang == 'en' else '穿红大衣的男人'
        yield f'{lang}-2-answered'
        wm.m3ds_who = (
            'Person in the long red winter coat beside the service entrance'
            if lang == 'en'
            else '站在服务入口旁边穿红色长款冬季外套的人物'
        )
        yield f'{lang}-2-long-label'
        wm.m3ds_who = 'Man in the red coat' if lang == 'en' else '穿红大衣的男人'
        bpy.ops.m3ds.step(n=3)
        wm.m3ds_video = 0
        bpy.context.scene.frame_set(24)
        yield f'{lang}-3-people'
        wm.m3ds_tab = 'room'
        yield f'{lang}-3-room'
        wm.m3ds_tab = 'camera'
        yield f'{lang}-3-camera'
        from model3d_studio import ui_work

        for page in ui_work.PAGES:
            wm.m3ds_tab = {
                'lines': 'camera',
                'move_camera': 'camera',
                'camera_move': 'camera',
                'make_room': 'room',
                'more_things': 'room',
            }.get(page, 'people')
            m.page = page
            if page == 'clip':  # a cabinet the person stands in, so that the page has something to show
                from model3d_studio import work

                me = bpy.data.meshes.new('cabinet')
                me.from_pydata(
                    [(x, y, z) for x in (0.05, 0.65) for y in (-0.3, 0.3) for z in (0, 0.9)],
                    [],
                    [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)],
                )
                cabinet = bpy.data.objects.new('cabinet', me)
                bpy.context.scene.collection.objects.link(cabinet)
                bpy.context.view_layer.update()
                m.thing = 'cabinet'
                work.clip_measure()
            ui.redraw()
            yield f'{lang}-5-{page}'
            if page == 'clip':
                bpy.data.objects.remove(cabinet)
                m.thing, m.clip = '', None
        m.page = ''
        m.step = 4
        m.progress = {'kind': 'check', 'stage': 'render', 'n': 3, 'of': 5, 'done': 17, 'total': 48, 'seconds': 41}
        ui.redraw()
        yield f'{lang}-4-checking'
        m.progress = None
        m.step = 3
        sample.renew()
        bpy.ops.m3ds.step(n=4)
        yield f'{lang}-4-problem'
        bpy.ops.m3ds.card(n=0, open='how')
        yield f'{lang}-4-how-to'
        bpy.ops.m3ds.card(n=2, open='')
        wm.m3ds_video = 50
        yield f'{lang}-4-by-eye'
    # Blender's own window and back
    bpy.ops.m3ds.advanced()
    yield 'zh-advanced'
    bpy.ops.m3ds.simple()
    for _ in range(8):
        yield ''
    m.step = 3
    wm.m3ds_tab = 'people'
    wm.m3ds_view = 'free'
    yield 'zh-back-to-simple'


steps, waiting = None, None


def go():
    global steps, waiting
    try:
        if look.building():
            return 0.3
        if steps is None:
            steps = screens()
            return 1
        if waiting:
            shot(waiting)
        waiting = next(steps)
        ui.redraw()
        return 0.35
    except StopIteration:
        print('SCREENS done', [(a.type, a.width, a.height) for a in bpy.context.window_manager.windows[0].screen.areas])
    except Exception:
        traceback.print_exc()
    bpy.ops.wm.quit_blender()


bpy.app.timers.register(go, first_interval=1, persistent=True)
